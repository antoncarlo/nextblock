'use client';

import { useState } from 'react';
import { useAccount, useChainId, usePublicClient, useWriteContract } from 'wagmi';
import { parseEventLogs } from 'viem';
import { VAULT_ALLOCATOR_ABI } from '@/config/contracts';
import { useVaultLines, type VaultLine } from '@/hooks/useVaultLines';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import { PortfolioStatus, PORTFOLIO_STATUS_LABEL, formatDate } from '@/hooks/usePortfolioRegistry';
import { formatUSDCRaw } from '@/lib/formatting';
import {
  PROPOSAL_STATE_LABEL,
  describeLineRefusal,
  lineIsReleasable,
  lineRefusal,
  maxAdditionalLine,
  parseUsdcAmount,
  proposalState,
  usdcAmountText,
  type AllocationProposalView,
  type LineRefusal,
} from '@/lib/vault/lines';

/** The institutional stack lives on Base Sepolia only. */
const REQUIRED_CHAIN_ID = 84532;

const REFUSAL_TEXT: Record<LineRefusal, string> = {
  'no-amount': 'Enter the amount of the line.',
  'over-capacity': 'More than the vault can commit after its liquidity buffer.',
  'over-cover': 'The line would be larger than the cover of the portfolio.',
};

type Step = 'idle' | 'sign-proposal' | 'confirm-proposal' | 'sign-execution' | 'confirm-execution' | 'done';

const STEP_TEXT: Record<Exclude<Step, 'idle' | 'done'>, string> = {
  'sign-proposal': 'Step 1 of 2: confirm the proposal in your wallet.',
  'confirm-proposal': 'Step 1 of 2: waiting for the proposal to be confirmed.',
  'sign-execution': 'Step 2 of 2: confirm the execution in your wallet.',
  'confirm-execution': 'Step 2 of 2: waiting for the execution to be confirmed.',
};

/**
 * The lines a vault holds on ceded portfolios, and the console that writes them.
 *
 * A line is what the vault is liable for on a portfolio. It is written through the
 * VaultAllocator, in two transactions: a holder of ALLOCATOR_ROLE proposes an amount, then
 * executes it, and the contract checks the concentration limits both times. The console
 * runs the two as one procedure, so the second starts as soon as the first is confirmed;
 * if it is left unsigned, the proposal stays below with what remains to be done.
 *
 * Every wallet sees the lines and the proposals. Only the Allocator sees the form.
 */
export function VaultLinesPanel({
  vaultAddress,
  withConsole = false,
}: {
  vaultAddress: `0x${string}`;
  /** Show the allocation console and the proposals, not only the lines. */
  withConsole?: boolean;
}) {
  const data = useVaultLines(vaultAddress, { proposals: withConsole });
  const now = useNowSeconds();

  return (
    <section className="p-5 glass sm:p-6" aria-labelledby="vault-lines-title">
      <h3 id="vault-lines-title" className="text-sm font-semibold text-gray-900">
        Lines on portfolios
      </h3>
      <p className="mt-0.5 max-w-2xl text-xs leading-5 text-gray-500">
        A line is the capital this vault has committed to a ceded portfolio, and the most it answers for on
        that portfolio&apos;s claims.
        {data.capacity !== undefined && (
          <>
            {' '}
            It can still commit <strong className="text-gray-700">{formatUSDCRaw(data.capacity)} USDC</strong>, after
            its liquidity buffer.
          </>
        )}
      </p>

      {data.isUnavailable && (
        <p className="mt-3 p-3 text-xs glass-note glass-note-warn" role="status">
          The lines could not be read. This is a connection problem, not a statement about the vault.
        </p>
      )}

      {data.isLoading && data.lines.length === 0 ? (
        <div className="mt-4 h-20 animate-pulse rounded-xl bg-gray-100" />
      ) : data.held.length === 0 ? (
        !data.isUnavailable && <p className="mt-4 text-sm text-gray-500">This vault holds no line on a portfolio yet.</p>
      ) : (
        <ul className="mt-4 grid gap-3" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {data.held.map((l) => (
            <LineRow key={l.portfolio.portfolioId.toString()} line={l} />
          ))}
        </ul>
      )}

      {withConsole && (
        <AllocationConsole vaultAddress={vaultAddress} data={data} now={now} />
      )}
    </section>
  );
}

function LineRow({ line }: { line: VaultLine }) {
  const p = line.portfolio;
  return (
    <li className="px-4 py-3 glass-tile">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="text-sm font-semibold text-gray-900">
          #{p.portfolioId.toString()} · {p.name}
        </p>
        <span className="text-xs text-gray-500">{PORTFOLIO_STATUS_LABEL[p.status]}</span>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 text-xs text-gray-600 sm:grid-cols-4">
        <Fact label="Line of this vault" value={`${formatUSDCRaw(line.line)} USDC`} />
        <Fact label="Cover of the portfolio" value={`${formatUSDCRaw(p.coverageLimit)} USDC`} />
        <Fact label="Premium received" value={`${formatUSDCRaw(line.premium)} USDC`} />
        <Fact label="Cover period" value={`${formatDate(p.inceptionTime)} to ${formatDate(p.expiryTime)}`} />
      </dl>
      {line.line === 0n && line.underwrites && (
        <p className="mt-2 text-[11px] leading-snug text-gray-500">
          No capital is committed now. The vault stays on risk for losses that happened while it held a line.
        </p>
      )}
    </li>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ minWidth: 0 }}>
      <dt className="text-gray-400">{label}</dt>
      <dd className="font-medium text-gray-800" style={{ fontVariantNumeric: 'tabular-nums' }}>
        {value}
      </dd>
    </div>
  );
}

function AllocationConsole({
  vaultAddress,
  data,
  now,
}: {
  vaultAddress: `0x${string}`;
  data: ReturnType<typeof useVaultLines>;
  now: bigint;
}) {
  const { address } = useAccount();
  const chainId = useChainId();
  const access = useProtocolAccess();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();

  const [portfolioId, setPortfolioId] = useState('');
  const [amountText, setAmountText] = useState('');
  const [step, setStep] = useState<Step>('idle');
  const [error, setError] = useState<string | null>(null);

  const allocatable = data.lines.filter(
    (l) => l.portfolio.status === PortfolioStatus.APPROVED || l.portfolio.status === PortfolioStatus.ACTIVE,
  );
  const chosen = allocatable.find((l) => l.portfolio.portfolioId.toString() === portfolioId) ?? allocatable[0];
  const amount = parseUsdcAmount(amountText);

  const capacity = data.capacity ?? 0n;
  const limits = chosen
    ? { capacity, currentLine: chosen.line, coverageLimit: chosen.portfolio.coverageLimit }
    : undefined;
  const refusal = limits && amount !== null ? lineRefusal({ ...limits, amount }) : null;
  const most = limits ? maxAdditionalLine(limits) : 0n;

  const wrongChain = chainId !== REQUIRED_CHAIN_ID;
  const busy = step !== 'idle' && step !== 'done';
  const allocator = data.allocator;

  /** Sends a transaction to the allocator and waits for it to be mined without reverting. */
  async function send(
    functionName: 'proposeAllocation' | 'proposeDeallocation' | 'executeAllocation' | 'cancelProposal',
    args: readonly unknown[],
    signing: Step,
    confirming: Step,
  ) {
    if (!allocator || !publicClient) throw new Error('The allocator contract is not available on this network.');
    setStep(signing);
    const hash = await writeContractAsync({
      address: allocator,
      abi: VAULT_ALLOCATOR_ABI,
      functionName,
      args,
    } as Parameters<typeof writeContractAsync>[0]);
    setStep(confirming);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    // A mined transaction is not a successful one: a revert is mined too.
    if (receipt.status !== 'success') throw new Error('The transaction was mined and reverted. Nothing changed.');
    return receipt;
  }

  /** Propose, then execute: the second transaction starts as soon as the first is confirmed. */
  async function proposeAndExecute(kind: 'proposeAllocation' | 'proposeDeallocation', pid: bigint, value: bigint) {
    setError(null);
    try {
      const receipt = await send(kind, [vaultAddress, pid, value], 'sign-proposal', 'confirm-proposal');
      const [proposed] = parseEventLogs({ abi: VAULT_ALLOCATOR_ABI, logs: receipt.logs, eventName: 'AllocationProposed' });
      if (!proposed) throw new Error('The proposal was confirmed but its number could not be read. Execute it from the list below.');
      data.refetch();
      const id = (proposed.args as { proposalId: bigint }).proposalId;
      await send('executeAllocation', [id], 'sign-execution', 'confirm-execution');
      setStep('done');
      setAmountText('');
    } catch (e) {
      setError(describeLineRefusal(e instanceof Error ? e.message : String(e)));
      setStep('idle');
    } finally {
      data.refetch();
    }
  }

  async function act(functionName: 'executeAllocation' | 'cancelProposal', id: bigint) {
    setError(null);
    try {
      await send(functionName, [id], 'sign-execution', 'confirm-execution');
      setStep('done');
    } catch (e) {
      setError(describeLineRefusal(e instanceof Error ? e.message : String(e)));
      setStep('idle');
    } finally {
      data.refetch();
    }
  }

  const pending = data.proposals.filter((p) => now > 0n && proposalState(p, now) === 'pending');
  const releasable = now > 0n ? data.held.filter((l) => lineIsReleasable({ line: l.line, expiryTime: l.portfolio.expiryTime }, now)) : [];

  return (
    <div className="mt-6 border-t border-gray-200/70 pt-5">
      <h4 className="text-sm font-semibold text-gray-900">Write a line</h4>

      {!allocator ? (
        <p className="mt-2 text-xs leading-5 text-gray-500">The allocator contract is not deployed on this network.</p>
      ) : !access.isAllocator ? (
        <p className="mt-2 max-w-2xl text-xs leading-5 text-gray-500">
          Lines are proposed and executed by the Allocator, within the concentration limits of the protocol.
          The connected wallet does not hold that role, so this page shows the lines and the proposals and
          offers no action.
        </p>
      ) : allocatable.length === 0 ? (
        <p className="mt-2 text-xs leading-5 text-gray-500">
          No portfolio is approved or active. A line can be written once the Syndicate has approved one.
        </p>
      ) : (
        <>
          <p className="mt-0.5 max-w-2xl text-xs leading-5 text-gray-500">
            Two transactions, run one after the other: the proposal, then its execution. The limits are
            checked on-chain both times.
          </p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-gray-600">Portfolio</span>
              <select
                value={chosen?.portfolio.portfolioId.toString() ?? ''}
                onChange={(e) => {
                  setPortfolioId(e.target.value);
                  setStep('idle');
                }}
                disabled={busy}
                className="w-full rounded-lg border border-gray-200 bg-white/70 px-3 py-2 text-sm"
              >
                {allocatable.map((l) => (
                  <option key={l.portfolio.portfolioId.toString()} value={l.portfolio.portfolioId.toString()}>
                    #{l.portfolio.portfolioId.toString()} · {l.portfolio.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-gray-600">Amount to add (USDC)</span>
              <span className="flex gap-2">
                <input
                  type="text"
                  inputMode="decimal"
                  value={amountText}
                  onChange={(e) => {
                    setAmountText(e.target.value);
                    setStep('idle');
                  }}
                  disabled={busy}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-gray-200 bg-white/70 px-3 py-2 text-sm"
                />
                <button
                  type="button"
                  disabled={busy || most === 0n}
                  onClick={() => setAmountText(usdcAmountText(most))}
                  className="shrink-0 text-xs glass-btn glass-btn-secondary glass-btn-sm"
                >
                  Max
                </button>
              </span>
            </label>
          </div>

          {chosen && (
            <p className="mt-2 text-xs text-gray-500">
              Current line {formatUSDCRaw(chosen.line)} USDC of a {formatUSDCRaw(chosen.portfolio.coverageLimit)} USDC cover.
              At most {formatUSDCRaw(most)} USDC can be added now.
            </p>
          )}
          {amountText.trim() !== '' && amount === null && (
            <p className="mt-2 text-xs text-red-700">Enter a number with at most six decimals.</p>
          )}
          {refusal && amountText.trim() !== '' && <p className="mt-2 text-xs text-red-700">{REFUSAL_TEXT[refusal]}</p>}

          {wrongChain && (
            <p className="mt-3 p-2 text-xs font-medium glass-note glass-note-warn">
              Switch to Base Sepolia (chain {REQUIRED_CHAIN_ID}) to continue.
            </p>
          )}

          <button
            type="button"
            disabled={busy || wrongChain || !chosen || amount === null || refusal !== null}
            onClick={() => chosen && amount !== null && proposeAndExecute('proposeAllocation', chosen.portfolio.portfolioId, amount)}
            className="mt-4 text-sm glass-btn glass-btn-primary"
          >
            {busy ? 'In progress…' : 'Propose and execute the line'}
          </button>
        </>
      )}

      {busy && (
        <p className="mt-3 p-2 text-xs glass-note glass-note-info" role="status">
          {STEP_TEXT[step as Exclude<Step, 'idle' | 'done'>]}
        </p>
      )}
      {step === 'done' && (
        <p className="mt-3 p-2 text-xs glass-note glass-note-ok" role="status">
          Done. The lines above show the new state.
        </p>
      )}
      {error && (
        <p className="mt-3 p-2 text-xs glass-note glass-note-error" role="alert">
          {error}
        </p>
      )}

      {/* A proposal left unexecuted is never silent: it says what remains to be done. */}
      {pending.length > 0 && (
        <p className="mt-4 p-3 text-xs leading-5 glass-note glass-note-warn" role="status">
          {pending.length === 1 ? 'One proposal is' : `${pending.length} proposals are`} awaiting execution.
          {access.isAllocator
            ? ' Execute or cancel below: a proposal lapses when its time is up.'
            : ' The Allocator has to execute before the time is up.'}
        </p>
      )}

      {access.isAllocator && releasable.length > 0 && (
        <div className="mt-5">
          <h4 className="text-sm font-semibold text-gray-900">Release a line whose cover has ended</h4>
          <p className="mt-0.5 max-w-2xl text-xs leading-5 text-gray-500">
            Once a cover has run off, its line backs nothing and can go back to the buffer. A line on a cover
            still running is not released from here.
          </p>
          <ul className="mt-3 grid gap-2" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {releasable.map((l) => (
              <li key={l.portfolio.portfolioId.toString()} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 glass-tile">
                <span className="text-xs text-gray-700">
                  #{l.portfolio.portfolioId.toString()} · {l.portfolio.name} · {formatUSDCRaw(l.line)} USDC, cover ended{' '}
                  {formatDate(l.portfolio.expiryTime)}
                </span>
                <button
                  type="button"
                  disabled={busy || wrongChain}
                  onClick={() => proposeAndExecute('proposeDeallocation', l.portfolio.portfolioId, l.line)}
                  className="text-xs glass-btn glass-btn-secondary glass-btn-sm"
                >
                  Release the line
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <h4 className="mt-6 text-sm font-semibold text-gray-900">Proposals for this vault</h4>
      {data.proposals.length === 0 ? (
        <p className="mt-2 text-xs text-gray-500">No proposal has been made for this vault.</p>
      ) : (
        <ul className="mt-3 grid gap-2" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {data.proposals.map((p) => (
            <ProposalRow
              key={p.proposalId.toString()}
              proposal={p}
              now={now}
              canExecute={access.isAllocator}
              canCancel={Boolean(address) && (p.proposer.toLowerCase() === address?.toLowerCase() || access.isSentinel)}
              disabled={busy || wrongChain}
              onExecute={() => act('executeAllocation', p.proposalId)}
              onCancel={() => act('cancelProposal', p.proposalId)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function ProposalRow({
  proposal: p,
  now,
  canExecute,
  canCancel,
  disabled,
  onExecute,
  onCancel,
}: {
  proposal: AllocationProposalView;
  now: bigint;
  canExecute: boolean;
  canCancel: boolean;
  disabled: boolean;
  onExecute: () => void;
  onCancel: () => void;
}) {
  // Until the time is known nothing is said about whether a proposal has lapsed.
  const state = now > 0n ? proposalState(p, now) : undefined;
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 glass-tile">
      <span className="text-xs leading-5 text-gray-700" style={{ fontVariantNumeric: 'tabular-nums' }}>
        <strong>#{p.proposalId.toString()}</strong> · portfolio #{p.portfolioId.toString()} ·{' '}
        {p.isDeallocation ? 'release' : 'add'} {formatUSDCRaw(p.amount)} USDC
        <span className="block text-gray-500">
          {state ? PROPOSAL_STATE_LABEL[state] : 'Reading…'}
          {state === 'pending' && ` · executable until ${new Date(Number(p.expiresAt) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`}
        </span>
      </span>
      {state === 'pending' && (canExecute || canCancel) && (
        <span className="flex gap-2">
          {canExecute && (
            <button type="button" disabled={disabled} onClick={onExecute} className="text-xs glass-btn glass-btn-primary glass-btn-sm">
              Execute
            </button>
          )}
          {canCancel && (
            <button type="button" disabled={disabled} onClick={onCancel} className="text-xs glass-btn glass-btn-secondary glass-btn-sm">
              Cancel
            </button>
          )}
        </span>
      )}
    </li>
  );
}
