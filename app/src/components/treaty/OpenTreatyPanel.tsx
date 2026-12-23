'use client';

import { useState } from 'react';
import { Panel, TxNote } from '@/components/strategy/StrategyUi';
import { INSURANCE_VAULT_ABI, TREATY_DESK_ABI } from '@/config/contracts';
import { useAllPortfolios } from '@/hooks/usePortfolioRegistry';
import { TREATY_DESK, useTreaties } from '@/hooks/useTreaties';
import { useStrategyWrite } from '@/hooks/useStrategies';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import { useReadContract } from 'wagmi';
import { formatUSDCCompact, parseUSDC } from '@/lib/formatting';
import { formatDay } from '@/lib/nb/format';

type Addr = `0x${string}`;

/** The Syndicate opens the raise of a treaty on a vault dedicated to one company, or gives it up. */
export function OpenTreatyPanel({ vault }: { vault: Addr }) {
  const { rows, refetch } = useTreaties(vault, undefined);
  const { portfolios } = useAllPortfolios();
  const now = useNowSeconds();
  const company = useReadContract({ address: vault, abi: INSURANCE_VAULT_ABI, functionName: 'dedicatedCedant', query: { enabled: Boolean(TREATY_DESK) } });
  const [pid, setPid] = useState('');
  const [target, setTarget] = useState('');
  const [until, setUntil] = useState('');
  const act = useStrategyWrite();
  if (!TREATY_DESK) return null;
  const desk = TREATY_DESK;
  const raising = rows.find((r) => r.status === 'raising');
  const used = new Set(rows.map((r) => r.portfolioId));
  const mine = portfolios.filter(
    (p) => company.data !== undefined && p.cedant.toLowerCase() === String(company.data).toLowerCase() && BigInt(p.inceptionTime) > now && !used.has(p.portfolioId),
  );
  const chosen = mine.find((p) => p.portfolioId.toString() === pid);
  const amount = target ? parseUSDC(target) : 0n;
  // The last second of the day chosen, in UTC.
  const deadline = until ? BigInt(Math.floor(Date.parse(`${until}T23:59:59Z`) / 1000)) : 0n;
  const problem = !chosen
    ? 'Choose a portfolio.'
    : amount === 0n
      ? 'Write the line the vault takes.'
      : amount > chosen.coverageLimit
        ? 'The line is above the cover of the portfolio.'
        : deadline <= now
          ? 'Choose a date to come.'
          : deadline > BigInt(chosen.inceptionTime)
            ? 'The capital must be collected before the cover starts.'
            : null;
  const busy = act.isPending || act.pending;
  return (
    <Panel title="Treaty of this vault">
      {raising ? (
        <>
          <p className="text-sm">
            Collecting capital until {formatDay(raising.deadline)}, {formatUSDCCompact(raising.missing ?? 0n)} still missing.
          </p>
          <button
            type="button"
            className="nb-btn nb-btn--secondary nb-btn--sm mt-3"
            disabled={busy}
            onClick={() => act.writeContract({ address: desk, abi: TREATY_DESK_ABI, functionName: 'cancel', args: [raising.id] }, { onSuccess: refetch })}
          >
            Give up this raise
          </button>
          <p className="mt-2 text-[13px] text-gray-600">Everyone can then take back what they put in.</p>
        </>
      ) : mine.length === 0 ? (
        <p className="text-sm text-gray-600">No portfolio of this Reinsurer with a cover still to start.</p>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="block text-sm">
              <span className="nb-label mb-1 block">Portfolio</span>
              <select className="nb-input" value={pid} onChange={(ev) => setPid(ev.target.value)}>
                <option value="">Choose</option>
                {mine.map((p) => (
                  <option key={p.portfolioId.toString()} value={p.portfolioId.toString()}>
                    {p.name || `Portfolio ${p.portfolioId.toString()}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm">
              <span className="nb-label mb-1 block">Line of the vault, USDC</span>
              <input className="nb-input" inputMode="decimal" value={target} onChange={(ev) => setTarget(ev.target.value.replace(/[^0-9.]/g, ''))} />
            </label>
            <label className="block text-sm">
              <span className="nb-label mb-1 block">Collect until</span>
              <input className="nb-input" type="date" value={until} onChange={(ev) => setUntil(ev.target.value)} />
            </label>
          </div>
          <button
            type="button"
            className="nb-btn nb-btn--primary mt-4"
            disabled={problem !== null || busy}
            onClick={() => act.writeContract({ address: desk, abi: TREATY_DESK_ABI, functionName: 'open', args: [vault, BigInt(pid), amount, deadline] }, { onSuccess: refetch })}
          >
            Open the raise
          </button>
          {problem && <p className="mt-2 text-[13px] text-gray-600">{problem}</p>}
        </>
      )}
      <TxNote pending={act.pending} confirmed={act.confirmed} reverted={act.reverted} error={act.error ?? null} done="Done, and recorded on chain." />
    </Panel>
  );
}
