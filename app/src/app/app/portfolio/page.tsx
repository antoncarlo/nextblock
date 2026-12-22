'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useAccount, useChainId, useReadContract, useReadContracts } from 'wagmi';
import { Intro, Figures } from '@/components/nb/Intro';
import { Bar, Empty, Status } from '@/components/nb/ui';
import { Reveal } from '@/components/nb/Reveal';
import { useSignIn } from '@/components/nb/SignIn';
import { BorrowSheet } from '@/components/portfolio/BorrowSheet';
import { ExitRequests } from '@/components/portfolio/ExitRequests';
import { MultiplySheet } from '@/components/portfolio/MultiplySheet';
import { PastPremiumPanel } from '@/components/portfolio/PastPremiumPanel';
import { sharesText } from '@/components/portfolio/SheetParts';
import { Statements } from '@/components/portfolio/Statements';
import { WithdrawSheet, type WithdrawTarget } from '@/components/portfolio/WithdrawSheet';
import { getLendingMarketAddress } from '@/config/lending';
import { getMultiplyAddress, MULTIPLY_ABI, MULTIPLY_SHARE_DECIMALS } from '@/config/multiply';
import { useBorrowCapacity } from '@/hooks/useBorrowCapacity';
import { useComplianceStatus } from '@/hooks/useComplianceStatus';
import { useHoldings, type HeldVault } from '@/hooks/useHoldings';
import { useLendingMarket } from '@/hooks/useLendingMarket';
import { useLpPositions, type LpPosition } from '@/hooks/useLpPositions';
import { useMarketVaults } from '@/hooks/useMarketVaults';
import { usePortfolioSummary } from '@/hooks/usePortfolioSummary';
import { useStrategyHoldings } from '@/hooks/useStrategies';
import { useStrategyLookThrough } from '@/hooks/useStrategyLookThrough';
import { useWalletActivity } from '@/hooks/useWalletActivity';
import type { MarketRow } from '@/lib/market/figures';
import { lookThrough } from '@/lib/portfolio/figures';
import { formatDay, formatDollars, formatShare } from '@/lib/nb/format';

const ZERO = '0x0000000000000000000000000000000000000000' as const;
const NETWORKS: Record<number, string> = { 84532: 'Base Sepolia', 8453: 'Base' };
const same = (a?: string | null, b?: string | null) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

/** The investor's own page: what is held, what it earns, what waits to leave, and the movements. */
export default function PortfolioPage() {
  const { address, isConnected } = useAccount();
  if (!isConnected || !address) return <Visitor />;
  return <Portfolio wallet={address} />;
}

function Visitor() {
  const { openSignIn } = useSignIn();
  return (
    <>
      <Intro image="portfolio">
        <h1 className="nb-title">Your positions</h1>
      </Intro>
      <div className="nb-wrap nb-body">
        <Empty title="Sign in to see your positions">
          <div className="nb-actions" style={{ marginTop: 0 }}>
            <button type="button" className="nb-btn nb-btn--primary" onClick={openSignIn}>
              Sign in
            </button>
            <Link href="/app" className="nb-btn nb-btn--secondary">
              Browse the market
            </Link>
          </div>
        </Empty>
      </div>
    </>
  );
}

/** The leveraged position of the wallet, when the deployment has one. */
function useMultiplyPosition(wallet: `0x${string}`) {
  const multiply = getMultiplyAddress();
  const mv = multiply ?? ZERO;
  const first = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: mv, abi: MULTIPLY_ABI, functionName: 'insuranceVault' },
      { address: mv, abi: MULTIPLY_ABI, functionName: 'balanceOf', args: [wallet] },
    ],
    query: { enabled: Boolean(multiply), refetchInterval: 60_000 },
  });
  const vault = first.data?.[0]?.status === 'success' ? (first.data[0].result as `0x${string}`) : undefined;
  const shares = first.data?.[1]?.status === 'success' ? (first.data[1].result as bigint) : 0n;
  const worth = useReadContract({
    address: mv,
    abi: MULTIPLY_ABI,
    functionName: 'convertToAssets',
    args: [shares],
    query: { enabled: Boolean(multiply) && shares > 0n, refetchInterval: 60_000 },
  });
  const worthNow = worth.data as unknown;
  return { open: Boolean(multiply), vault, shares, value: typeof worthNow === 'bigint' ? worthNow : null, refetch: () => void first.refetch() };
}

function Portfolio({ wallet }: { wallet: `0x${string}` }) {
  const chainId = useChainId();
  const summary = usePortfolioSummary();
  const positions = useLpPositions();
  const { loading, vaults, holdings } = useHoldings();
  const viaStrategies = useStrategyLookThrough(wallet);
  const strategies = useStrategyHoldings(wallet);
  const market = useMarketVaults(vaults.map((v) => v.position.address));
  const access = useComplianceStatus();
  const borrow = useBorrowCapacity();
  const lending = useLendingMarket(getLendingMarketAddress());
  const multiply = useMultiplyPosition(wallet);
  const { activity } = useWalletActivity();

  const [withdrawing, setWithdrawing] = useState<WithdrawTarget | null>(null);
  const [borrowing, setBorrowing] = useState<LpPosition | null>(null);
  const [multiplying, setMultiplying] = useState<LpPosition | null>(null);

  const rowOf = (address: string): MarketRow | undefined => market.rows.find((r) => same(r.address, address));
  const since = (address: string): number | null => {
    const first = activity.items.filter((i) => i.kind === 'deposit' && same(i.vault, address)).reduce<number | null>((min, i) => (min === null || i.timestamp < min ? i.timestamp : min), null);
    return first;
  };
  const refresh = () => {
    positions.refetch();
    lending.refetch();
    multiply.refetch();
  };

  const loan = borrow.available && (borrow.collateralShares > 0n || borrow.borrowed > 0n);
  const leveraged = multiply.shares > 0n;
  const unreadable = positions.all.filter((p) => p.unreadable).length;
  const nothingHeld = !loading && !strategies.loading && vaults.length === 0 && strategies.holdings.length === 0 && !loan && !leveraged;

  const exposure = lookThrough([...holdings, ...viaStrategies.holdings], 'lineOfBusiness');
  const onRisk = exposure.reduce((sum, e) => sum + e.value, 0n);

  const figures = [
    { label: 'Total value', value: summary.loading ? 'Reading' : formatDollars(summary.totalValue) },
    { label: 'Earned since first deposit', value: summary.gain === null ? 'Not available' : formatDollars(summary.gain) },
    { label: 'In exit queue', value: formatDollars(summary.inQueueValue) },
    ...(borrow.available ? [{ label: 'Borrowed', value: formatDollars(borrow.borrowed) }] : []),
  ];

  return (
    <>
      <Intro image="portfolio">
        <h1 className="nb-title">Your positions</h1>
        <div className="nb-intro__meta">
          {access.canReceive === true ? (
            <Status>Approved investor</Status>
          ) : access.canReceive === false ? (
            <>
              <Status tone="neutral">Not approved yet</Status>
              <Link href="/app/apply" className="nb-link">
                Get access
              </Link>
            </>
          ) : null}
        </div>
        <Figures items={figures} />
      </Intro>

      <div className="nb-wrap nb-body nb-cols">
        <div className="nb-stack">
          {nothingHeld ? (
            <section className="nb-card">
              <Empty title="No positions yet">
                <Link href="/app" className="nb-btn nb-btn--primary">
                  Browse the market
                </Link>
              </Empty>
            </section>
          ) : (
            <>
              <Reveal>
                <PremiumToEarn vaults={vaults} rowOf={rowOf} />
              </Reveal>

              <section className="nb-card" aria-labelledby="positions">
                <div className="nb-card__head">
                  <h2 id="positions" className="nb-h2">
                    Positions
                  </h2>
                </div>
                {loading ? (
                  <span className="nb-skel" style={{ height: 168 }} aria-hidden="true" />
                ) : (
                  <ul className="nb-pos-list">
                    {vaults.map((v) => {
                      const row = rowOf(v.position.address);
                      const from = since(v.position.address);
                      const freeShare = row && row.freeBuffer !== null && row.tvl !== null && row.tvl > 0n ? Number((row.freeBuffer * 10_000n) / row.tvl) / 10_000 : null;
                      return (
                        <li key={v.position.address} className="nb-pos">
                          <div>
                            <h3 className="nb-pos__name">
                              <Link href={'/app/vault/' + v.position.address}>{v.position.name}</Link>
                            </h3>
                            <p className="nb-hint nb-num">
                              {sharesText(v.position.shares, v.decimals || 18)} shares{from !== null ? ' · since ' + formatDay(from) : ''}
                            </p>
                          </div>
                          <dl className="nb-pos__figs">
                            <div>
                              <dt>Value</dt>
                              <dd>{formatDollars(v.position.valueUsdc)}</dd>
                            </div>
                            <div>
                              <dt>Expected yield</dt>
                              <dd>{row?.expectedYield == null ? 'Not read' : formatShare(row.expectedYield, 2) + ' a year'}</dd>
                            </div>
                            <div>
                              <dt>Exit liquidity</dt>
                              <dd>{freeShare === null ? 'Not read' : formatShare(freeShare) + ' free'}</dd>
                            </div>
                          </dl>
                          <div className="nb-pos__actions">
                            <Link href={'/app/vault/' + v.position.address} className="nb-btn nb-btn--primary nb-btn--sm">
                              Deposit
                            </Link>
                            <button type="button" className="nb-btn nb-btn--secondary nb-btn--sm" onClick={() => setWithdrawing({ position: v.position, free: row?.freeBuffer ?? null, tvl: row?.tvl ?? null })}>
                              Withdraw
                            </button>
                            {lending.available && same(lending.collateralToken, v.position.address) && (
                              <button type="button" className="nb-btn nb-btn--secondary nb-btn--sm" onClick={() => setBorrowing(v.position)}>
                                Borrow
                              </button>
                            )}
                            {multiply.open && same(multiply.vault, v.position.address) && (
                              <button type="button" className="nb-btn nb-btn--secondary nb-btn--sm" onClick={() => setMultiplying(v.position)}>
                                Multiply
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}

                    {strategies.holdings.map((h) => (
                      <li key={h.row.address} className="nb-pos">
                        <div>
                          <h3 className="nb-pos__name">
                            <Link href={'/app/strategy/' + h.row.address}>{h.row.name ?? 'Strategy'}</Link>
                          </h3>
                          <p className="nb-hint nb-num">
                            Strategy · {sharesText(h.shares, h.decimals || 18)} shares
                          </p>
                        </div>
                        <dl className="nb-pos__figs">
                          <div>
                            <dt>Value</dt>
                            <dd>{h.value === null ? 'Not read' : formatDollars(h.value)}</dd>
                          </div>
                        </dl>
                        <div className="nb-pos__actions">
                          <Link href={'/app/strategy/' + h.row.address} className="nb-btn nb-btn--secondary nb-btn--sm">
                            Open strategy
                          </Link>
                        </div>
                      </li>
                    ))}

                    {loan && (
                      <li className="nb-pos">
                        <div>
                          <h3 className="nb-pos__name">Loan</h3>
                          <p className="nb-hint nb-num">Against {sharesText(borrow.collateralShares)} shares posted as collateral</p>
                        </div>
                        <dl className="nb-pos__figs">
                          <div>
                            <dt>Borrowed</dt>
                            <dd>{formatDollars(borrow.borrowed)}</dd>
                          </div>
                          <div>
                            <dt>Collateral value</dt>
                            <dd>{borrow.collateralValue == null ? 'Not read' : formatDollars(borrow.collateralValue)}</dd>
                          </div>
                          <div>
                            <dt>Loan to value</dt>
                            <dd>{borrow.collateralValue != null && borrow.collateralValue > 0n ? formatShare(Number((borrow.borrowed * 10_000n) / borrow.collateralValue) / 10_000) : 'Not read'}</dd>
                          </div>
                        </dl>
                        {borrow.collateralValue != null && borrow.collateralValue > 0n && (
                          <div className="nb-sheet__meter" style={{ marginTop: 0 }}>
                            <Bar
                              value={Number((borrow.borrowed * 10_000n) / borrow.collateralValue) / 100}
                              mark={[Number(borrow.lltvBps) / 100, Number(borrow.liqLtvBps) / 100]}
                              tone={borrow.isHealthy === false ? 'gold' : 'navy'}
                            />
                            <p className="nb-sheet__marks">
                              <span>Limit {(Number(borrow.lltvBps) / 100).toFixed(0)}%</span>
                              <span>Liquidation {(Number(borrow.liqLtvBps) / 100).toFixed(0)}%</span>
                            </p>
                          </div>
                        )}
                        <div className="nb-pos__actions">
                          <Link href="/app/borrow" className="nb-btn nb-btn--secondary nb-btn--sm">
                            Manage loan
                          </Link>
                        </div>
                      </li>
                    )}

                    {leveraged && (
                      <li className="nb-pos">
                        <div>
                          <h3 className="nb-pos__name">Multiply position</h3>
                          <p className="nb-hint nb-num">{sharesText(multiply.shares, MULTIPLY_SHARE_DECIMALS)} shares</p>
                        </div>
                        <dl className="nb-pos__figs">
                          <div>
                            <dt>Value</dt>
                            <dd>{multiply.value === null ? 'Not read' : formatDollars(multiply.value)}</dd>
                          </div>
                        </dl>
                        <div className="nb-pos__actions">
                          <Link href="/app/multiply" className="nb-btn nb-btn--secondary nb-btn--sm">
                            Manage position
                          </Link>
                        </div>
                      </li>
                    )}
                  </ul>
                )}
                {unreadable > 0 && (
                  <p className="nb-notice" role="status" style={{ marginTop: 16 }}>
                    {unreadable === 1 ? 'One vault did not answer. Your position there is not shown.' : unreadable + ' vaults did not answer. Your positions there are not shown.'}
                  </p>
                )}
              </section>
            </>
          )}

          <ExitRequests hideWhenEmpty={nothingHeld} onCollected={refresh} />
          <Statements hideWhenEmpty={nothingHeld} />
        </div>

        <aside className="nb-stack nb-side">
          {exposure.length > 0 && onRisk > 0n && (
            <section className="nb-card">
              <h2 className="nb-h2 nb-h2--side" style={{ marginBottom: 16 }}>
                Where your capital is on risk
              </h2>
              <ul className="nb-exposure">
                {exposure.map((e) => {
                  const share = Number((e.value * 10_000n) / onRisk) / 10_000;
                  return (
                    <li key={e.label}>
                      <p>
                        <span>{e.label}</span>
                        <strong>{formatShare(share)}</strong>
                      </p>
                      <Bar value={share * 100} thin />
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <section className="nb-card">
            <h2 id="your-access" className="nb-h2 nb-h2--side" style={{ marginBottom: 8 }}>
              Your access
            </h2>
            <dl className="nb-rows">
              <div>
                <dt>Status</dt>
                <dd>{access.canReceive === null ? 'Reading' : access.canReceive ? 'Approved investor' : 'Not approved yet'}</dd>
              </div>
              {access.kycExpiry > 0 && (
                <div>
                  <dt>Verification valid until</dt>
                  <dd>{formatDay(access.kycExpiry)}</dd>
                </div>
              )}
              <div>
                <dt>Network</dt>
                <dd>{NETWORKS[chainId] ?? 'Another network'}</dd>
              </div>
            </dl>
            {(access.notice === 'soon' || access.notice === 'expired') && (
              <p className="nb-notice" role="status" style={{ marginTop: 16 }}>
                <span>{access.notice === 'expired' ? 'Your verification has expired. You can withdraw, not deposit.' : 'Your verification expires soon.'}</span>
                <Link href="/app/apply" className="nb-link">
                  Renew it
                </Link>
              </p>
            )}
          </section>

          <PastPremiumPanel />
        </aside>
      </div>

      <WithdrawSheet target={withdrawing} onClose={() => setWithdrawing(null)} onDone={refresh} />
      <BorrowSheet position={borrowing} onClose={() => setBorrowing(null)} onDone={refresh} />
      <MultiplySheet position={multiplying} onClose={() => setMultiplying(null)} onDone={refresh} />
    </>
  );
}

/**
 * The signature card of the page: the investor's part of the premium its vaults have
 * received and not yet earned, one bar per position, gold for the part already earned.
 */
function PremiumToEarn({ vaults, rowOf }: { vaults: readonly HeldVault[]; rowOf: (address: string) => MarketRow | undefined }) {
  const rows = vaults.flatMap((v) => {
    const row = rowOf(v.position.address);
    if (!row || row.premiumReceived === null || row.premiumEarned === null || row.premiumReceived <= 0n || v.totalSupply <= 0n) return [];
    const part = (x: bigint) => (x * v.position.shares) / v.totalSupply;
    const earned = row.premiumEarned > row.premiumReceived ? row.premiumReceived : row.premiumEarned;
    return [
      {
        id: v.position.address,
        name: v.position.name,
        toEarn: part(row.premiumReceived - earned),
        earned: part(earned),
        gone: Number((earned * 10_000n) / row.premiumReceived) / 100,
        until: row.coverUntil,
      },
    ];
  });
  if (rows.length === 0) return null;
  const toEarn = rows.reduce((sum, r) => sum + r.toEarn, 0n);
  const earned = rows.reduce((sum, r) => sum + r.earned, 0n);
  const until = rows.reduce<number | null>((max, r) => (r.until !== null && (max === null || r.until > max) ? r.until : max), null);
  return (
    <section className="nb-card nb-card--navy nb-on-navy nb-tl" aria-label="Premium still to earn on your positions">
      <div className="nb-tl__head">
        <div>
          <p className="nb-tl__label">Premium still to earn on your positions</p>
          <p className="nb-tl__sign">{formatDollars(toEarn)}</p>
        </div>
        <dl className="nb-tl__facts">
          <div>
            <dt>Earned so far</dt>
            <dd>{formatDollars(earned)}</dd>
          </div>
          {until !== null && (
            <div>
              <dt>Cover runs until</dt>
              <dd>{formatDay(until)}</dd>
            </div>
          )}
        </dl>
      </div>
      <div className="nb-tl__rows">
        {rows.map((r) => (
          <div key={r.id} className="nb-tl__row">
            <span className="nb-tl__name">{r.name}</span>
            <span className="nb-tl__track" aria-hidden="true">
              <span className="nb-tl__bar" style={{ left: 0, width: '100%' }}>
                <span className="nb-tl__gone nb-grow" style={{ width: r.gone + '%' }} />
              </span>
            </span>
            <span className="nb-tl__amount">{formatDollars(r.toEarn)}</span>
            {r.until !== null && <span className="nb-sr">Cover until {formatDay(r.until)}</span>}
          </div>
        ))}
      </div>
      <ul className="nb-tl__legend">
        <li>
          <span className="nb-tl__key nb-tl__key--gold" aria-hidden="true" />
          Premium earned
        </li>
        <li>
          <span className="nb-tl__key" aria-hidden="true" />
          Still to earn
        </li>
      </ul>
    </section>
  );
}
