'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useAccount, useReadContract, useWaitForTransactionReceipt, useWriteContract } from 'wagmi';
import { erc20Abi } from 'viem';
import {
  INSURANCE_VAULT_ABI,
  PREMIUM_DISTRIBUTOR_ABI,
} from '@/config/contracts';
import { useAddresses } from '@/hooks/useAddresses';
import { useAllPortfolios, PortfolioStatus, type PortfolioView } from '@/hooks/usePortfolioRegistry';
import { useMultiVaultInfo, useVaultAddresses } from '@/hooks/useVaultData';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { useTreasury } from '@/hooks/useTreasury';
import { useVaultDedication } from '@/hooks/useVaultDedication';
import {
  DEDICATION_REFUSAL_TEXT,
  describeDedicationError,
  payerDedicationRefusal,
  portfoliosOfferedTo,
} from '@/lib/vault/dedication';
import { premiumSplit, protocolFeeLabel, underwritingFeeLabel } from '@/lib/fees/destinations';
import { formatUSDC, shortenAddress } from '@/lib/formatting';
import { usePastPremiumPool, usePremiumStanding } from '@/hooks/usePremiumStanding';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import { PREMIUM_TEXT, coverEnded, daysSplit, mayKnowWhatIsOwed, takesPremium } from '@/lib/premium/owed';
import {
  BINDING_REFUSAL_TEXT,
  bindableVaults,
  bindingRefusal,
  describeBindingError,
  type VaultManagerEntry,
} from '@/lib/portfolio/binding';

/**
 * The premium route that keeps the split intact.
 *
 * A cedant is meant to pay through `PremiumDistributor.receivePremium`, which
 * divides the gross into the LP quota, the protocol fee and the underwriting
 * fee before forwarding anything to the vault. Neither half of that route had
 * an interface, so the only way to get a premium into a vault from the browser
 * was a direct `depositPremium` — which skips the split entirely.
 *
 * Two halves, two roles:
 *
 *  - the **Syndicate of a vault** binds a portfolio to it (`setPortfolioVault`).
 *    Only a vault the factory created can be named, only its own Syndicate can
 *    name it, and a portfolio that already has a vault is moved by governance
 *    alone. Without the binding `receivePremium` reverts with `VaultNotSet`;
 *  - the **cedant** pays the gross premium (`receivePremium`,
 *    AUTHORIZED_CEDANT_ROLE). It also requires the portfolio to be allocatable
 *    — APPROVED or ACTIVE — so a submitted-but-unapproved portfolio cannot be
 *    funded.
 *
 * The split is read from the contract, never recomputed here. Rounding is
 * deliberate on-chain (fees round up, dust shrinks the LP quota); a second
 * implementation in TypeScript would eventually disagree with the first, and
 * the number people act on should be the one the chain will use.
 *
 * Each fee leaves in the transaction that pays the premium: the protocol fee to
 * the protocol treasury, the underwriting fee to the Syndicate of the vault. A
 * vault with no Syndicate charges no underwriting fee, and that part stays with
 * the providers. `previewPortfolioSplit` is the preview that knows this; a
 * deployment made before the rule answers `previewSplit` only, and there the
 * panel shows the amounts and says nothing about where they go.
 */

function parseUSDC(value: string): bigint {
  const n = parseFloat(value);
  if (isNaN(n) || n <= 0) return 0n;
  return BigInt(Math.round(n * 1_000_000));
}

const ZERO = '0x0000000000000000000000000000000000000000';

export function PremiumRoutePanel({ mode }: { mode: 'cedant' | 'curator' }) {
  const { portfolios, isLoading, refetch } = useAllPortfolios();
  // Where the distributor names a pool, the premium of a cover that has ended
  // has somewhere to go: an expired portfolio can still be paid.
  const hasPool = Boolean(usePastPremiumPool());

  const allocatable = useMemo(
    () =>
      portfolios.filter(
        (p) => p.status === PortfolioStatus.APPROVED || p.status === PortfolioStatus.ACTIVE,
      ),
    [portfolios],
  );
  const payable = useMemo(
    () => portfolios.filter((p) => takesPremium(p.status, hasPool)),
    [portfolios, hasPool],
  );

  if (isLoading) {
    return <div className="h-32 animate-pulse rounded-xl bg-gray-100" />;
  }

  if ((mode === 'curator' ? allocatable : payable).length === 0) {
    return (
      <section className="p-5 glass">
        <h3 className="text-sm font-semibold text-gray-900">Premium routing</h3>
        <p className="mt-2 text-sm text-gray-500">
          No portfolio is approved yet. A premium can only be paid against an approved or active
          portfolio, so this opens once one clears review.
        </p>
      </section>
    );
  }

  return mode === 'curator' ? (
    <BindPortfolioToVault portfolios={allocatable} onDone={refetch} />
  ) : (
    <PayPremium portfolios={payable} />
  );
}

// ── Curator half: bind the portfolio to the vault that will carry it ─────────

function BindPortfolioToVault({
  portfolios,
  onDone,
}: {
  portfolios: PortfolioView[];
  onDone: () => void;
}) {
  const addresses = useAddresses();
  const { address } = useAccount();
  const access = useProtocolAccess();
  const { data: vaults } = useVaultAddresses();
  const { data: vaultInfos } = useMultiVaultInfo(vaults);
  const [portfolioId, setPortfolioId] = useState<string>('');
  const [vault, setVault] = useState<string>('');
  const notified = useRef<string | null>(null);

  // Each vault with the Syndicate it names. A vault whose read failed is left out:
  // without its Syndicate the page cannot say whether this wallet may bind to it.
  const managed = useMemo<VaultManagerEntry[]>(() => {
    const list = (vaults ?? []) as readonly `0x${string}`[];
    return list.flatMap((v, i) => {
      const info = vaultInfos?.[i];
      if (!info || info.status !== 'success' || !info.result) return [];
      const manager = (info.result as unknown as [string, `0x${string}`])[1];
      return [{ address: v, manager }];
    });
  }, [vaults, vaultInfos]);

  const vaultList = bindableVaults(managed, address, access.isOwner);
  const chosenVault = vault && vaultList.includes(vault) ? vault : (vaultList[0] ?? '');
  const chosenManager = managed.find((m) => m.address === chosenVault)?.manager;

  // A vault dedicated to one company is offered that company's portfolios only:
  // the distributor refuses any other, whoever asks.
  const dedication = useVaultDedication(chosenVault ? (chosenVault as `0x${string}`) : undefined);
  const offered = portfoliosOfferedTo(portfolios, dedication);
  const chosenPortfolio =
    portfolioId && offered.some((p) => p.portfolioId.toString() === portfolioId)
      ? portfolioId
      : (offered[0]?.portfolioId.toString() ?? '');

  const { data: boundRaw, refetch: refetchBound } = useReadContract({
    address: addresses.premiumDistributor as `0x${string}`,
    abi: PREMIUM_DISTRIBUTOR_ABI,
    functionName: 'portfolioVault',
    args: chosenPortfolio ? [BigInt(chosenPortfolio)] : undefined,
    query: { enabled: Boolean(chosenPortfolio) },
  });
  const bound = typeof boundRaw === 'string' ? boundRaw : ZERO;
  const alreadyBound = bound !== ZERO;

  const refusal = bindingRefusal({
    chosenVault: chosenVault || undefined,
    chosenManager,
    bound,
    wallet: address,
    isOwner: access.isOwner,
  });

  const { writeContract, data: hash, isPending, error } = useWriteContract();
  // A receipt is not a success: a reverted transaction has one too.
  const { data: receipt } = useWaitForTransactionReceipt({ hash });
  const confirmed = receipt?.status === 'success';
  const reverted = receipt?.status === 'reverted';

  useEffect(() => {
    if (!confirmed || !hash || notified.current === hash) return;
    notified.current = hash;
    void refetchBound();
    onDone();
  }, [confirmed, hash, refetchBound, onDone]);

  return (
    <section className="p-5 glass">
      <h3 className="text-sm font-semibold text-gray-900">Bind a portfolio to its vault</h3>
      <p className="mt-0.5 max-w-2xl text-xs leading-5 text-gray-500">
        The binding says which vault receives the providers&apos; share of a portfolio&apos;s premium. Only the
        Syndicate of a vault binds a portfolio to it, and until it is set a cedant paying the premium is
        refused.
      </p>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-gray-500">
            Portfolio
          </span>
          <select
            value={chosenPortfolio}
            onChange={(e) => setPortfolioId(e.target.value)}
            disabled={offered.length === 0}
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm disabled:opacity-60"
          >
            {offered.length === 0 && <option value="">No portfolio for this vault</option>}
            {offered.map((p) => (
              <option key={p.portfolioId.toString()} value={p.portfolioId.toString()}>
                #{p.portfolioId.toString()} · {p.name}
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-gray-500">
            {access.isOwner ? 'Vault' : 'Your vault'}
          </span>
          <select
            value={chosenVault}
            onChange={(e) => setVault(e.target.value)}
            disabled={vaultList.length === 0}
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm disabled:opacity-60"
          >
            {vaultList.length === 0 && <option value="">No vault of yours</option>}
            {vaultList.map((v) => (
              <option key={v} value={v}>
                {shortenAddress(v)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {dedication.kind === 'dedicated' && (
        <p className="mt-3 p-2 text-xs leading-5 glass-note glass-note-info" role="status">
          This vault is dedicated to one company (
          <span className="font-mono" title={dedication.company}>
            {shortenAddress(dedication.company as `0x${string}`)}
          </span>
          ). Only that company&apos;s approved portfolios are listed: a portfolio of another company cannot
          be bound to it.
          {offered.length === 0 && ' It has no approved portfolio yet.'}
        </p>
      )}

      <p className="mt-3 text-xs text-gray-500">
        {alreadyBound ? (
          <>
            Currently bound to <code>{shortenAddress(bound as `0x${string}`)}</code>. Once premium has been
            paid the binding is final.
          </>
        ) : (
          'Not bound yet.'
        )}
      </p>

      {refusal && (
        <p className="mt-3 p-2 text-xs glass-note glass-note-info" role="status">
          {BINDING_REFUSAL_TEXT[refusal]}
        </p>
      )}

      {(error || reverted) && (
        <p className="mt-3 p-2 text-xs glass-note glass-note-error" role="alert">
          {error ? describeBindingError(error.message) : 'The transaction was refused on-chain. Nothing was changed.'}
        </p>
      )}

      <button
        type="button"
        disabled={isPending || !chosenPortfolio || refusal !== null}
        onClick={() =>
          writeContract({
            address: addresses.premiumDistributor as `0x${string}`,
            abi: PREMIUM_DISTRIBUTOR_ABI,
            functionName: 'setPortfolioVault',
            args: [BigInt(chosenPortfolio), chosenVault as `0x${string}`],
          })
        }
        className="mt-4 rounded-full px-5 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40"
        style={{ background: '#1B3A6B' }}
      >
        {isPending ? 'Confirm in wallet…' : alreadyBound ? 'Move to this vault' : 'Bind to this vault'}
      </button>

      {confirmed && <p className="mt-2 text-xs font-medium text-emerald-700">Binding recorded.</p>}
    </section>
  );
}

// ── Cedant half: pay the gross premium through the distributor ──────────────

function PayPremium({ portfolios }: { portfolios: PortfolioView[] }) {
  const addresses = useAddresses();
  const { address } = useAccount();
  const distributor = addresses.premiumDistributor as `0x${string}`;

  const [portfolioId, setPortfolioId] = useState<string>('');
  const [amount, setAmount] = useState('');
  const paidFor = useRef<string | null>(null);

  const chosen = portfolioId || portfolios[0]?.portfolioId.toString() || '';
  const selected = portfolios.find((p) => p.portfolioId.toString() === chosen);
  const gross = parseUSDC(amount);

  const { data: boundRaw } = useReadContract({
    address: distributor,
    abi: PREMIUM_DISTRIBUTOR_ABI,
    functionName: 'portfolioVault',
    args: chosen ? [BigInt(chosen)] : undefined,
    query: { enabled: Boolean(chosen) },
  });
  const boundVault = typeof boundRaw === 'string' ? boundRaw : ZERO;
  const notBound = boundVault === ZERO;

  // A vault covers a portfolio only up to the line it holds on it, and takes premium only
  // where it holds one. Vaults deployed before that rule do not have `entryAssets`: for
  // them the check is skipped, because their contract would accept the payment.
  const vaultRead = {
    address: notBound ? undefined : (boundVault as `0x${string}`),
    abi: INSURANCE_VAULT_ABI,
  } as const;
  const { data: lineRaw } = useReadContract({
    ...vaultRead,
    functionName: 'portfolioAllocation',
    args: chosen ? [BigInt(chosen)] : undefined,
    query: { enabled: Boolean(chosen) && !notBound },
  });
  const { data: entryAssetsRaw } = useReadContract({
    ...vaultRead,
    functionName: 'entryAssets',
    query: { enabled: !notBound },
  });
  // Once the cover has ended the vault is not asked to take anything: all of
  // the premium is for days gone, and a line is no longer needed.
  const now = useNowSeconds();
  const ended = Boolean(selected) && coverEnded(selected!.expiryTime, now);
  const noLine = !ended && !notBound && typeof entryAssetsRaw === 'bigint' && lineRaw === 0n;

  // What is still owed is shown to the company that owes it, not to others.
  const mayKnow = mayKnowWhatIsOwed({ viewer: address, cedant: selected?.cedant });
  const { standing: standings, refetch: refetchStanding } = usePremiumStanding(
    chosen && mayKnow ? [BigInt(chosen)] : [],
  );
  const standing = standings.get(chosen);

  // Into a vault dedicated to one company only that company pays.
  const dedication = useVaultDedication(notBound ? undefined : (boundVault as `0x${string}`));
  const payerRefusal = payerDedicationRefusal(dedication, address);

  // The split comes from the contract. Reimplementing its rounding here would
  // eventually disagree with it, and this number is what people act on.
  const { data: plainSplitRaw } = useReadContract({
    address: distributor,
    abi: PREMIUM_DISTRIBUTOR_ABI,
    functionName: 'previewSplit',
    args: gross > 0n ? [gross] : undefined,
    query: { enabled: gross > 0n },
  });
  // The portfolio's own preview knows whether its vault has a Syndicate. A
  // deployment made before that rule does not have it: the read fails and the
  // plain preview is what is shown.
  const { data: portfolioSplitRaw, isError: noPortfolioPreview } = useReadContract({
    address: distributor,
    abi: PREMIUM_DISTRIBUTOR_ABI,
    functionName: 'previewPortfolioSplit',
    args: chosen && gross > 0n ? [BigInt(chosen), gross] : undefined,
    query: { enabled: Boolean(chosen) && gross > 0n && !notBound, retry: false },
  });
  const split = premiumSplit(noPortfolioPreview ? undefined : portfolioSplitRaw, plainSplitRaw);
  // How the LP quota divides between the days gone and the days to come. Read
  // from the contract; a deployment without the rule has no such view.
  const { data: daysRaw } = useReadContract({
    address: distributor,
    abi: PREMIUM_DISTRIBUTOR_ABI,
    functionName: 'previewDays',
    args: chosen && split ? [BigInt(chosen), split.lpQuota] : undefined,
    query: { enabled: Boolean(chosen) && Boolean(split) && !notBound, retry: false },
  });
  const days = daysSplit(daysRaw);
  const treasury = useTreasury();

  const { data: balanceRaw } = useReadContract({
    address: addresses.usdc,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const { data: allowanceRaw, refetch: refetchAllowance } = useReadContract({
    address: addresses.usdc,
    abi: erc20Abi,
    functionName: 'allowance',
    args: address ? [address, distributor] : undefined,
    query: { enabled: !!address },
  });

  const balance = typeof balanceRaw === 'bigint' ? balanceRaw : 0n;
  const allowance = typeof allowanceRaw === 'bigint' ? allowanceRaw : 0n;
  const needsApproval = gross > 0n && allowance < gross;
  const notEnough = gross > 0n && gross > balance;

  const {
    writeContract: approveWrite,
    data: approveHash,
    isPending: approvePending,
    error: approveError,
  } = useWriteContract();
  const {
    writeContract: payWrite,
    data: payHash,
    isPending: payPending,
    error: payError,
  } = useWriteContract();

  // A mined transaction is not a successful one: the receipt's status is read.
  const { data: approveReceipt } = useWaitForTransactionReceipt({ hash: approveHash });
  const { data: payReceipt } = useWaitForTransactionReceipt({ hash: payHash });
  const approveSuccess = approveReceipt?.status === 'success';
  const paySuccess = payReceipt?.status === 'success';
  const payRefused = payReceipt?.status === 'reverted' || approveReceipt?.status === 'reverted';

  // Same one-action pattern as funding a policy: the approval is plumbing, not
  // a decision, so the interface carries it rather than asking twice.
  useEffect(() => {
    if (!approveSuccess || !approveHash || !chosen || gross <= 0n) return;
    if (paidFor.current === approveHash) return;
    paidFor.current = approveHash;
    void refetchAllowance();
    payWrite({
      address: distributor,
      abi: PREMIUM_DISTRIBUTOR_ABI,
      functionName: 'receivePremium',
      args: [BigInt(chosen), gross],
    });
  }, [approveSuccess, approveHash, chosen, gross, distributor, payWrite, refetchAllowance]);

  useEffect(() => {
    if (paySuccess) void refetchStanding();
  }, [paySuccess, refetchStanding]);

  const busy = approvePending || payPending;
  const error = payError ?? approveError;
  const disabled = busy || !chosen || gross <= 0n || notEnough || notBound || noLine || payerRefusal !== null;

  function pay() {
    if (disabled) return;
    if (needsApproval) {
      paidFor.current = null;
      approveWrite({
        address: addresses.usdc,
        abi: erc20Abi,
        functionName: 'approve',
        args: [distributor, gross],
      });
      return;
    }
    payWrite({
      address: distributor,
      abi: PREMIUM_DISTRIBUTOR_ABI,
      functionName: 'receivePremium',
      args: [BigInt(chosen), gross],
    });
  }

  return (
    <section className="p-5 glass">
      <h3 className="text-sm font-semibold text-gray-900">Pay a ceded premium</h3>
      <p className="mt-0.5 max-w-2xl text-xs leading-5 text-gray-500">
        The gross premium is split by the distributor before any of it reaches the vault. The LP
        quota enters as unearned premium and is recognised over the coverage period.
      </p>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-gray-500">
            Portfolio
          </span>
          <select
            value={chosen}
            onChange={(e) => setPortfolioId(e.target.value)}
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm"
          >
            {portfolios.map((p) => (
              <option key={p.portfolioId.toString()} value={p.portfolioId.toString()}>
                #{p.portfolioId.toString()} · {p.name}
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-gray-500">
            Gross premium (USDC)
          </span>
          <div className="flex gap-2">
            <input
              type="number"
              min="0"
              step="0.000001"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="e.g. 50000"
              className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm"
            />
            {standing && standing.owed > 0n ? (
              <button
                type="button"
                onClick={() => setAmount((Number(standing.owed) / 1e6).toString())}
                className="shrink-0 text-xs glass-btn glass-btn-secondary glass-btn-sm"
              >
                Owed
              </button>
            ) : (
              !standing &&
              selected &&
              selected.cededPremium > 0n && (
                <button
                  type="button"
                  onClick={() => setAmount((Number(selected.cededPremium) / 1e6).toString())}
                  className="shrink-0 text-xs glass-btn glass-btn-secondary glass-btn-sm"
                >
                  Ceded
                </button>
              )
            )}
          </div>
        </label>
      </div>

      {standing && (
        <p className="mt-3 text-xs text-gray-600" role="status">
          Still owed on this portfolio:{' '}
          <strong className="font-mono-num text-gray-900">{formatUSDC(standing.owed)}</strong>
          {standing.offset > 0n && <> · taken out of claims so far: {formatUSDC(standing.offset)}</>}
        </p>
      )}
      {standing?.unsettled && (
        <p className="mt-2 p-3 text-xs leading-5 glass-note glass-note-warn" role="status">
          {PREMIUM_TEXT.unsettled}
        </p>
      )}
      {ended && !notBound && <p className="mt-2 p-3 text-xs leading-5 glass-note">{PREMIUM_TEXT.afterTheEnd}</p>}
      {notBound && (
        <p className="mt-3 p-3 text-xs leading-5 glass-note glass-note-warn">
          This portfolio is not bound to a vault yet, so the payment would revert with{' '}
          <code>VaultNotSet</code>. The curator binds it first.
        </p>
      )}
      {payerRefusal && (
        <p className="mt-3 p-3 text-xs leading-5 glass-note glass-note-warn" role="status">
          {DEDICATION_REFUSAL_TEXT[payerRefusal]}
        </p>
      )}
      {noLine && (
        <p className="mt-3 p-3 text-xs leading-5 glass-note glass-note-warn">
          The vault has not written a line on this portfolio yet. A vault takes premium only
          where it holds a line, so the payment would be refused. It can be paid once the vault
          has allocated capital to the portfolio.
        </p>
      )}

      {split && gross > 0n && (
        <div className="mt-4 p-3 text-xs glass-tile">
          <p className="mb-2 font-semibold text-gray-700">
            How {formatUSDC(gross)} would be split — read from the contract, not estimated
          </p>
          <dl className="space-y-1">
            {days ? (
              <>
                <Row label="To the vault, for the days of cover to come (enters UPR)" value={days.future} strong />
                <Row label="To who held the shares on the days already covered" value={days.past} strong />
              </>
            ) : (
              <Row label="To the vault (LP quota, enters UPR)" value={split.lpQuota} strong />
            )}
            <Row label={protocolFeeLabel(treasury)} value={split.protocolFee} />
            <Row label={underwritingFeeLabel(split)} value={split.underwritingFee} />
          </dl>
          {split.syndicate && (
            <p className="mt-2 text-gray-500">
              Syndicate of the vault: <span className="font-mono">{shortenAddress(split.syndicate)}</span>
            </p>
          )}
          <p className="mt-2 text-gray-400">
            Fees round up and any dust shrinks the LP quota, so the payer never gains from rounding.
          </p>
        </div>
      )}

      <p className="mt-3 text-xs text-gray-500">
        Your USDC balance: <strong className="font-mono">{formatUSDC(balance)}</strong>
        {needsApproval && ' · an approval is requested first, then the payment follows on its own'}
      </p>
      {notEnough && <p className="mt-1 text-xs text-red-600">More than your USDC balance.</p>}

      {error && (
        <p className="mt-3 p-2 text-xs glass-note glass-note-error">
          {describeDedicationError(error.message) ?? error.message.slice(0, 180)}
        </p>
      )}

      <button
        type="button"
        onClick={pay}
        disabled={disabled}
        className="mt-4 rounded-full px-5 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40"
        style={{ background: '#1B3A6B' }}
      >
        {approvePending
          ? 'Approving USDC…'
          : payPending
            ? 'Paying premium…'
            : gross <= 0n
              ? 'Enter an amount'
              : `Pay ${formatUSDC(gross)}`}
      </button>

      {paySuccess && (
        <p className="mt-2 text-xs font-medium text-emerald-700">
          Premium received and split.{' '}
          {days && days.past > 0n
            ? 'The part for days already covered is set aside for who held the shares then; the rest is unearned premium in the vault.'
            : 'The LP quota is now unearned premium in the vault.'}
        </p>
      )}
      {payRefused && (
        <p className="mt-2 p-2 text-xs glass-note glass-note-error">
          The contract refused the transaction: no premium was paid.
        </p>
      )}
    </section>
  );
}

function Row({ label, value, strong }: { label: string; value?: bigint; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-gray-600">{label}</dt>
      <dd className={strong ? 'font-mono-num font-semibold text-gray-900' : 'font-mono-num text-gray-700'}>
        {formatUSDC(value ?? 0n)}
      </dd>
    </div>
  );
}
