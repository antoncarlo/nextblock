'use client';

import { useState } from 'react';
import { useReadContracts } from 'wagmi';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { Donut } from '@/components/ui/Donut';
import { ModelPending } from '@/components/ui/ModelPending';
import { OriginChip } from '@/components/ui/OriginChip';
import { VAULT_ALLOCATOR_ABI } from '@/config/contracts';
import { useAddresses } from '@/hooks/useAddresses';
import { useNowSeconds } from '@/hooks/useNowSeconds';
import { useVaultFigures } from '@/hooks/useVaultFigures';
import { useVaultLines, type VaultLine } from '@/hooks/useVaultLines';
import { lookThrough, type LookThroughDimension } from '@/lib/portfolio/figures';
import { capitalSplit, hhi, isExpiring, limitUsage, type LimitStatus } from '@/lib/vault/metrics';
import { formatUSDC, formatUSDCCompact, shortenAddress } from '@/lib/formatting';

const ZERO = '0x0000000000000000000000000000000000000000';
const DIMENSIONS: { id: LookThroughDimension; label: string }[] = [
  { id: 'lineOfBusiness', label: 'Lines of business' },
  { id: 'jurisdiction', label: 'Jurisdictions' },
  { id: 'cedant', label: 'Cedants' },
];
// Mirrors PortfolioRegistry.StructureType, in order.
const STRUCTURE = ['Quota share', 'Excess of loss', 'Surplus', 'Parametric', 'Other'];

/** I-5: where the vault's capital is, against the limits that bound it, and the book it backs. */
export function AllocationTab({ vault, name }: { vault: `0x${string}`; name: string }) {
  const f = useVaultFigures(vault);
  const book = useVaultLines(vault, { proposals: false });
  const { vaultAllocator } = useAddresses();
  const now = useNowSeconds();
  const [dim, setDim] = useState<LookThroughDimension>('lineOfBusiness');
  const [onlyExpiring, setOnlyExpiring] = useState(false);

  const lines = book.held.filter((l) => l.line > 0n);
  const a = f.accounting;
  // totalAssets is net of claim reserves: the split is over gross capital (see capitalSplit).
  const split =
    a && f.totalAssets !== null
      ? capitalSplit({ totalAssets: f.totalAssets, portfolioAllocated: a.portfolioAllocated, pendingClaims: a.pendingClaims, bufferRatioBps: f.bufferRatioBps ?? 0n })
      : null;

  // Largest portfolio and largest cedant: the exposures the limits bind first.
  const largest = lines.reduce<VaultLine | null>((m, l) => (m === null || l.line > m.line ? l : m), null);
  const byCedant = new Map<string, bigint>();
  for (const l of lines) byCedant.set(l.portfolio.cedant, (byCedant.get(l.portfolio.cedant) ?? 0n) + l.line);
  const [topCedant, topCedantLine] = [...byCedant.entries()].reduce<[string, bigint]>((m, e) => (e[1] > m[1] ? e : m), ['', 0n]);

  // The contract's own verdicts: which limit is passively breached, and the cedant's exposure
  // across every vault of the factory (the absolute cedant cap is protocol-wide).
  const { data: limitReads } = useReadContracts({
    allowFailure: true,
    contracts: largest
      ? [
          { address: vaultAllocator, abi: VAULT_ALLOCATOR_ABI, functionName: 'passiveBreachStatus' as const, args: [vault, largest.portfolio.portfolioId] as const },
          { address: vaultAllocator, abi: VAULT_ALLOCATOR_ABI, functionName: 'protocolCedantExposure' as const, args: [vault, topCedant as `0x${string}`] as const },
        ]
      : [],
    query: { enabled: !!largest && !!topCedant, refetchInterval: 30_000 },
  });
  const breachTuple = limitReads?.[0]?.status === 'success' ? (limitReads[0].result as readonly [boolean, boolean, bigint, bigint]) : null;
  const portfolioBreached = breachTuple?.[0] === true;
  const cedantBreached = breachTuple?.[1] === true;
  const cedantProtocolWide = limitReads?.[1]?.status === 'success' ? (limitReads[1].result as bigint) : undefined;
  const dedicated = f.dedicatedCedant !== ZERO;
  const caps = f.caps;
  const portfolioLimit =
    caps && largest
      ? limitUsage({ used: largest.line, base: caps.investableBase, pctCapBps: caps.portfolioBps, absCap: caps.portfolioAbs, dedicated, breach: portfolioBreached })
      : null;
  const cedantLimit =
    caps && topCedantLine > 0n
      ? limitUsage({ used: topCedantLine, usedAbs: cedantProtocolWide, base: caps.investableBase, pctCapBps: caps.cedantBps, absCap: caps.cedantAbs, dedicated, breach: cedantBreached })
      : null;

  const hhiLines = hhi(lines.map((l) => l.line));
  const hhiCedants = hhi([...byCedant.values()]);
  const sumBy = (key: (l: VaultLine) => string) => {
    const m = new Map<string, bigint>();
    for (const l of lines) m.set(key(l), (m.get(key(l)) ?? 0n) + l.line);
    return [...m.values()];
  };
  const hhiLob = hhi(sumBy((l) => l.portfolio.lineOfBusiness.trim().toLowerCase() || '—'));
  const hhiJur = hhi(sumBy((l) => l.portfolio.jurisdiction.trim().toUpperCase() || '—'));
  const top = [...lines].sort((x, y) => (y.line > x.line ? 1 : y.line < x.line ? -1 : 0)).slice(0, 3);
  const rows = onlyExpiring ? lines.filter((l) => isExpiring(l.portfolio.expiryTime, now)) : lines;

  const columns: Column<VaultLine>[] = [
    {
      key: 'name',
      header: 'Portfolio',
      render: (l) => (
        <div>
          <p className="text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 15 }}>{l.portfolio.name}</p>
          <p className="text-xs text-gray-500">
            #{l.portfolio.portfolioId.toString()}
            {now > 0n && isExpiring(l.portfolio.expiryTime, now) && <span className="glass-pill ml-2" style={{ color: '#B45309', fontSize: 10 }}>EXPIRING</span>}
          </p>
        </div>
      ),
    },
    { key: 'cedant', header: 'Cedant', render: (l) => <span className="font-mono text-xs">{shortenAddress(l.portfolio.cedant)}</span> },
    { key: 'lob', header: 'Line · jurisdiction', render: (l) => `${l.portfolio.lineOfBusiness || '—'} · ${l.portfolio.jurisdiction || '—'}` },
    { key: 'structure', header: 'Structure', render: (l) => STRUCTURE[Number(l.portfolio.structureType)] ?? '—' },
    { key: 'premium', header: 'Premium', align: 'right', render: (l) => <span className="font-mono">{formatUSDC(l.premium)}</span> },
    { key: 'line', header: 'Line', align: 'right', render: (l) => <span className="font-mono font-semibold">{formatUSDC(l.line)}</span> },
    {
      key: 'cover',
      header: 'Cover',
      align: 'right',
      render: (l) =>
        `${new Date(Number(l.portfolio.inceptionTime) * 1000).toLocaleDateString()} → ${new Date(Number(l.portfolio.expiryTime) * 1000).toLocaleDateString()}`,
    },
  ];

  return (
    // One column: the deposit panel already stands beside every vault tab. The children may
    // shrink below the width of the portfolio table, which scrolls sideways inside its card:
    // otherwise the table widens the column and runs under the deposit panel on tablets.
    <div className="grid min-w-0 grid-cols-1 gap-6">
      <div className="min-w-0 space-y-6">
        <section className="glass p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="section-label">Capital allocation</p>
              <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
                {f.totalAssets === null
                  ? 'Capital not read'
                  : !split
                    ? 'No capital yet'
                    : `${(split.lines * 100).toFixed(1)}% in lines · ${(split.free * 100).toFixed(1)}% free`}
              </h2>
            </div>
            <OriginChip origin="ON-CHAIN" />
          </div>
          {split && a && (
            <div className="relative mt-4">
              <div className="flex h-3 w-full overflow-hidden rounded-full bg-gray-100">
                <div style={{ width: `${split.lines * 100}%`, background: '#1B3A6B' }} title="Lines on portfolios" />
                <div style={{ width: `${split.reserves * 100}%`, background: '#B7873A' }} title="Claim reserves" />
                <div style={{ width: `${split.free * 100}%`, background: '#2F7D6D' }} title="Free capital" />
              </div>
              {split.floorAt !== null && (
                <div className="absolute -top-1 h-5 w-0.5 bg-gray-900" style={{ left: `${split.floorAt * 100}%` }} title="Buffer floor: free capital must stay to the right of this mark" />
              )}
              <div className="mt-2 flex flex-wrap gap-4 text-xs text-gray-600">
                <span>Lines {formatUSDC(a.portfolioAllocated)}</span>
                <span>Claim reserves {formatUSDC(a.pendingClaims)}</span>
                <span>Free capital {formatUSDC(f.totalAssets !== null && f.totalAssets > a.portfolioAllocated ? f.totalAssets - a.portfolioAllocated : 0n)}</span>
                {f.bufferRatioBps !== null && <span>Buffer floor {(Number(f.bufferRatioBps) / 100).toFixed(0)}% of net assets</span>}
              </div>
            </div>
          )}

          <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
            <p className="section-label flex items-center gap-2">Exposure by dimension <OriginChip origin="ON-CHAIN" title="Lines read from the vault, descriptors from the PortfolioRegistry" /></p>
            <div className="flex flex-wrap gap-2">
              {DIMENSIONS.map((d) => (
                <button key={d.id} type="button" onClick={() => setDim(d.id)} className={`glass-btn glass-btn-sm ${d.id === dim ? 'glass-btn-primary' : 'glass-btn-secondary'}`}>
                  {d.label}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-4">
            <Donut
              slices={lookThrough([{ vault: name, shares: 1n, totalSupply: 1n, lines: lines.map((l) => ({ line: l.line, lineOfBusiness: l.portfolio.lineOfBusiness, jurisdiction: l.portfolio.jurisdiction, cedant: shortenAddress(l.portfolio.cedant) })) }], dim)}
              format={formatUSDCCompact}
              empty="This vault holds no portfolio line yet: its capital is all in the liquidity buffer."
            />
          </div>
        </section>

        <section className="glass p-5">
          <div className="flex items-start justify-between gap-2">
            <p className="section-label">Allocation limits · VaultAllocator</p>
            <OriginChip origin="COMPUTED" title="Lines and caps read from the contracts; the breach verdict is the allocator's own" />
          </div>
          <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>Limit usage</h2>
          {!caps ? (
            <p className="mt-3 text-sm text-gray-400">The allocator did not answer.</p>
          ) : (
            <div className="mt-4 space-y-5">
              {largest ? (
                <>
                  <LimitRow label={`Largest portfolio — ${largest.portfolio.name}`} usage={portfolioLimit} used={largest.line} />
                  <LimitRow label={`Largest cedant — ${shortenAddress(topCedant)}`} usage={cedantLimit} used={topCedantLine} />
                </>
              ) : (
                <p className="text-sm text-gray-400">No line yet: there is nothing to measure against the limits.</p>
              )}
              <p className="text-xs text-gray-500">
                Each limit is the stricter of the percentage of the investable base ({formatUSDC(caps.investableBase)}) and the absolute cap
                set by governance.{dedicated ? ' This vault is dedicated to one cedant, so only the absolute caps apply.' : ''} A line above a
                limit after the base shrinks is a passive breach: the contract refuses any new line until it is back within.
              </p>
            </div>
          )}
        </section>

        <section className="glass">
          <header className="flex flex-wrap items-start justify-between gap-3 px-5 pt-5">
            <div>
              <p className="section-label flex items-center gap-2">Portfolio book <OriginChip origin="ON-CHAIN" /></p>
              <h2 className="mt-1 text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22 }}>
                {lines.length === 1 ? '1 portfolio line' : `${lines.length} portfolio lines`}
              </h2>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => setOnlyExpiring(false)} className={`glass-btn glass-btn-sm ${!onlyExpiring ? 'glass-btn-primary' : 'glass-btn-secondary'}`}>All</button>
              <button type="button" onClick={() => setOnlyExpiring(true)} className={`glass-btn glass-btn-sm ${onlyExpiring ? 'glass-btn-primary' : 'glass-btn-secondary'}`}>Expiring 30d</button>
            </div>
          </header>
          <DataTable
            columns={columns}
            groups={[{ rows }]}
            rowKey={(l) => l.portfolio.portfolioId.toString()}
            loading={book.isLoading}
            empty={onlyExpiring ? 'No line expires in the next 30 days.' : 'No portfolio line yet.'}
          />
        </section>
      </div>

      <aside className="grid min-w-0 gap-6 md:grid-cols-2">
        <section className="glass p-5">
          <div className="flex items-start justify-between gap-2">
            <p className="section-label">Concentration</p>
            <OriginChip origin="COMPUTED" title="Herfindahl-Hirschman index: the sum of squared shares. 1 is a single exposure." />
          </div>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between"><dt className="text-gray-500">HHI by portfolio</dt><dd className="font-mono">{hhiLines === null ? '—' : hhiLines.toFixed(2)}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-500">HHI by cedant</dt><dd className="font-mono">{hhiCedants === null ? '—' : hhiCedants.toFixed(2)}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-500" title="Line of business as each portfolio declared it in the PortfolioRegistry">HHI by line of business</dt><dd className="font-mono">{hhiLob === null ? '—' : hhiLob.toFixed(2)}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-500" title="Jurisdiction as each portfolio declared it in the PortfolioRegistry">HHI by jurisdiction</dt><dd className="font-mono">{hhiJur === null ? '—' : hhiJur.toFixed(2)}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-500">Effective number of lines</dt><dd className="font-mono">{hhiLines === null ? '—' : (1 / hhiLines).toFixed(1)}</dd></div>
          </dl>
        </section>
        <section className="glass p-5">
          <div className="flex items-start justify-between gap-2">
            <p className="section-label">Top single exposures</p>
            <OriginChip origin="ON-CHAIN" />
          </div>
          {top.length === 0 ? (
            <p className="mt-3 text-sm text-gray-400">None yet.</p>
          ) : (
            <ul className="mt-3 space-y-2 text-sm">
              {top.map((l) => (
                <li key={l.portfolio.portfolioId.toString()} className="flex justify-between gap-3">
                  <span className="truncate text-gray-700">{l.portfolio.name}</span>
                  <span className="font-mono">{formatUSDC(l.line)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <ModelPending what="Risk accumulation graph (correlated perils, geographies and cedants)" />
      </aside>
    </div>
  );
}

function LimitRow({ label, usage, used }: { label: string; usage: ReturnType<typeof limitUsage> | null; used: bigint }) {
  const status: LimitStatus = usage?.status ?? 'none';
  const tone: Record<LimitStatus, string> = { within: '#1B3A6B', near: '#B45309', breach: '#B91C1C', none: '#9CA3AF' };
  const text: Record<LimitStatus, string> = { within: 'WITHIN LIMIT', near: 'NEAR LIMIT', breach: 'BREACH', none: 'NO CAP' };
  const ratio = usage?.ratio ?? 0;
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="text-gray-800">{label}</span>
        <span className="flex items-center gap-2">
          <span className="font-mono text-xs text-gray-500">
            {formatUSDC(used)}
            {usage?.limit != null && ` / ${formatUSDC(usage.limit)}`}
          </span>
          <span className="glass-pill" style={{ color: tone[status], fontSize: 10, fontWeight: 600 }}>{text[status]}</span>
        </span>
      </div>
      <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-gray-100">
        <div style={{ width: `${Math.min(100, ratio * 100)}%`, background: tone[status], height: '100%' }} />
      </div>
    </div>
  );
}
