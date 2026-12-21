'use client';

import { useId, useState } from 'react';
import { useAccount, useChainId, useReadContract, useReadContracts } from 'wagmi';
import { encodeFunctionData, erc20Abi, type Abi } from 'viem';
import { NbDialog } from '@/components/nb/Dialog';
import { Bar } from '@/components/nb/ui';
import { AmountField, SequenceProgress, SheetHead, sharesText, usdcText } from '@/components/portfolio/SheetParts';
import { getLendingMarketAddress, LENDING_CHAIN_ID, LENDING_MARKET_ABI, NAV_SHARE_ORACLE_ABI } from '@/config/lending';
import { useLendingMarket } from '@/hooks/useLendingMarket';
import { useTxSequence, type SequenceCall } from '@/hooks/useTxSequence';
import type { LpPosition } from '@/hooks/useLpPositions';
import { loanFigures } from '@/lib/portfolio/sheets';
import { formatDollars } from '@/lib/nb/format';
import { parseUSDC } from '@/lib/formatting';

const ZERO = '0x0000000000000000000000000000000000000000' as const;
const ERROR_ABIS: readonly Abi[] = [LENDING_MARKET_ABI as Abi];
const NO_PRICE = 'There is no current price for these shares. Borrowing opens once one is published.';

const REASONS: Readonly<Record<string, string>> = {
  LendingMarket__NotWhitelisted: 'This wallet is not approved to borrow.',
  LendingMarket__InsufficientLiquidity: 'The market has not enough USDC to lend now.',
  LendingMarket__BorrowCapExceeded: 'The market has reached its lending limit.',
  LendingMarket__HealthFactorTooLow: 'The loan is above what your collateral allows.',
  LendingMarket__InsufficientCollateral: 'The loan is above what your collateral allows.',
  LendingMarket__Paused: 'The market is paused. Nothing was borrowed.',
  NavOracle__NoAttestation: NO_PRICE,
  NavOracle__StaleNav: NO_PRICE,
  NavOracle__FeedPaused: NO_PRICE,
};

const percent = (bps: bigint | number) => (Number(bps) / 100).toFixed(0) + '%';

/**
 * Borrow USDC against one position. The shares of the position are posted as collateral
 * and the loan is sent to the wallet. The limit and the liquidation threshold are the
 * market's own, read from it.
 */
export function BorrowSheet({ position, onClose, onDone }: { position: LpPosition | null; onClose: () => void; onDone: () => void }) {
  const titleId = useId();
  return (
    <NbDialog open={position !== null} onClose={onClose} variant="sheet" labelledBy={titleId}>
      {position && <BorrowBody key={position.address} titleId={titleId} position={position} onClose={onClose} onDone={onDone} />}
    </NbDialog>
  );
}

function BorrowBody({ titleId, position, onClose, onDone }: { titleId: string; position: LpPosition; onClose: () => void; onDone: () => void }) {
  const { address } = useAccount();
  const chainId = useChainId();
  const marketAddress = getLendingMarketAddress();
  const market = useLendingMarket(marketAddress);
  const [text, setText] = useState('');
  const [accepted, setAccepted] = useState(false);

  const mk = marketAddress ?? ZERO;
  const user = address ?? ZERO;
  const wiring = useReadContracts({
    contracts: [
      { address: mk, abi: LENDING_MARKET_ABI, functionName: 'oracle' },
      { address: position.address, abi: erc20Abi, functionName: 'allowance', args: [user, mk] },
    ],
    query: { enabled: Boolean(marketAddress && address) },
  });
  const oracle = wiring.data?.[0]?.status === 'success' ? (wiring.data[0].result as `0x${string}`) : undefined;
  const allowance = wiring.data?.[1]?.status === 'success' ? (wiring.data[1].result as bigint) : 0n;

  // Every share of the position is posted, on top of what is posted already.
  const toPost = position.shares;
  const collateral = market.userCollateral + toPost;
  const price = useReadContract({
    address: oracle ?? ZERO,
    abi: NAV_SHARE_ORACLE_ABI,
    functionName: 'tryPriceCollateralUSDC',
    args: [collateral],
    query: { enabled: Boolean(oracle) && collateral > 0n },
  });
  const priced = price.data as readonly [boolean, bigint] | undefined;
  const collateralValue = priced && priced[0] ? priced[1] : null;

  const amount = parseUSDC(text);
  const cash = market.totalSupplyAssets > market.totalBorrowAssets ? market.totalSupplyAssets - market.totalBorrowAssets : 0n;
  const loan = loanFigures({
    collateralValue: collateralValue ?? 0n,
    debt: market.userDebt,
    amount,
    lltvBps: market.lltvBps,
    liqLtvBps: market.liqLtvBps,
    cash,
  });

  const seq = useTxSequence(LENDING_CHAIN_ID, ERROR_ABIS);
  const started = seq.status !== 'idle';
  const wrongChain = chainId !== LENDING_CHAIN_ID;
  const unpriced = priced !== undefined && collateralValue === null;
  const closed = !market.available || market.paused || unpriced || wrongChain;

  const start = async () => {
    if (!address || !marketAddress || amount <= 0n || loan.over || closed || !accepted) return;
    const calls: SequenceCall[] = [];
    if (toPost > 0n) {
      if (allowance < toPost) {
        calls.push({
          label: 'Allow the market to hold your shares',
          to: position.address,
          data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [marketAddress, toPost] }),
        });
      }
      calls.push({
        label: 'Post collateral',
        to: marketAddress,
        data: encodeFunctionData({ abi: LENDING_MARKET_ABI, functionName: 'depositCollateral', args: [toPost] }),
      });
    }
    calls.push({
      label: 'Borrow',
      to: marketAddress,
      data: encodeFunctionData({ abi: LENDING_MARKET_ABI, functionName: 'borrow', args: [amount, address] }),
    });
    await seq.run(calls);
    market.refetch();
    onDone();
  };

  const limit = percent(market.lltvBps);
  const liquidation = percent(market.liqLtvBps);

  return (
    <>
      <SheetHead titleId={titleId} title={seq.status === 'done' ? 'Loan sent' : 'Borrow'} vault={position.name} onClose={onClose} />

      {!started ? (
        <>
          <AmountField
            label="Amount to borrow"
            hint={collateralValue === null ? undefined : 'Up to ' + formatDollars(loan.maxBorrow)}
            value={text}
            onChange={setText}
            onMax={collateralValue === null ? undefined : () => setText((Number(loan.maxBorrow) / 1e6).toString())}
            disabled={closed}
            error={amount > 0n && loan.over && !closed ? 'More than can be borrowed against this position now.' : null}
          />

          {market.available && (
            <div className="nb-sheet__meter">
              <p>
                <span>Loan to value</span>
                <strong>{loan.ltvBps === null ? 'Not read' : percent(loan.ltvBps)}</strong>
              </p>
              <Bar value={loan.ltvBps === null ? 0 : loan.ltvBps / 100} mark={[Number(market.lltvBps) / 100, Number(market.liqLtvBps) / 100]} />
              <p className="nb-sheet__marks">
                <span>Limit {limit}</span>
                <span>Liquidation {liquidation}</span>
              </p>
            </div>
          )}

          <dl className="nb-rows nb-sheet__rows">
            <div>
              <dt>Collateral posted</dt>
              <dd>{sharesText(collateral)} shares</dd>
            </div>
            <div>
              <dt>You receive</dt>
              <dd>{usdcText(amount)} USDC</dd>
            </div>
            {market.userDebt > 0n && (
              <div>
                <dt>Borrowed already</dt>
                <dd>{formatDollars(market.userDebt)}</dd>
              </div>
            )}
            <div>
              <dt>Liquidation if value falls below</dt>
              <dd>{loan.liquidationBelow === null ? 'Not read' : formatDollars(loan.liquidationBelow)}</dd>
            </div>
          </dl>

          {!market.available ? (
            <p className="nb-notice nb-sheet__gap" role="status">
              Borrowing is not open on this network yet.
            </p>
          ) : market.paused ? (
            <p className="nb-notice nb-sheet__gap" role="status">
              The market is paused. Nothing can be borrowed for now.
            </p>
          ) : wrongChain ? (
            <p className="nb-notice nb-sheet__gap" role="status">
              Your wallet is on another network. Switch to Base Sepolia to borrow.
            </p>
          ) : unpriced ? (
            <p className="nb-notice nb-sheet__gap" role="status">
              {NO_PRICE}
            </p>
          ) : (
            <p className="nb-sheet__note">Posted shares stay yours but cannot be withdrawn until the loan is repaid. They do not count for premium paid late on days already covered.</p>
          )}

          <label className="nb-check nb-check--boxed nb-sheet__gap">
            <input type="checkbox" checked={accepted} disabled={closed} onChange={(e) => setAccepted(e.target.checked)} />
            <span>I understand my shares can be sold if the loan to value reaches {liquidation}.</span>
          </label>
        </>
      ) : (
        <>
          <div className="nb-tile nb-dsheet__sum">
            <strong>{usdcText(amount)} USDC</strong>
            <span>borrowed against {sharesText(collateral)} shares</span>
          </div>
          <SequenceProgress seq={seq} chainId={chainId} reasons={REASONS} nothing="Nothing was borrowed." />
          {seq.status === 'done' && <p className="nb-muted">The USDC is in your wallet. The loan is in your Portfolio.</p>}
        </>
      )}

      <div className="nb-sheet__foot">
        {seq.status === 'done' || seq.status === 'failed' ? (
          <button type="button" className="nb-btn nb-btn--primary nb-btn--block" onClick={onClose}>
            {seq.status === 'done' ? 'Done' : 'Close'}
          </button>
        ) : (
          <button type="button" className="nb-btn nb-btn--primary nb-btn--block" disabled={amount <= 0n || loan.over || closed || !accepted || started} onClick={() => void start()}>
            {started ? 'Borrowing' : amount > 0n ? 'Borrow ' + usdcText(amount) + ' USDC' : 'Borrow'}
          </button>
        )}
      </div>
    </>
  );
}
