'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useChainId, useReadContracts } from 'wagmi';
import { ChevronRight } from 'lucide-react';
import { Reveal } from '@/components/nb/Reveal';
import { Intro, Figures } from '@/components/nb/Intro';
import { NbTable, TableSkeleton, type NbColumn } from '@/components/nb/Table';
import { Empty, LoadError } from '@/components/nb/ui';
import { NAV_ORACLE_ABI } from '@/config/contracts';
import { useAddresses } from '@/hooks/useAddresses';
import { CLAIM_STATUS_LABEL, useAllClaims, useClaimCount, type ClaimView } from '@/hooks/useClaimLifecycle';
import { useMarketVaults } from '@/hooks/useMarketVaults';
import { PortfolioStatus, useAllPortfolios } from '@/hooks/usePortfolioRegistry';
import { useVaultAddresses } from '@/hooks/useVaultData';
import { marketTotals, type MarketRow } from '@/lib/market/figures';
import { freeCashShare, largestVaults, vaultsCsv } from '@/lib/transparency/record';
import { formatDollars, formatShare, shortAddress } from '@/lib/nb/format';
import { explorerAddress } from '@/lib/nb/tx';
import { formatUSDCCompact } from '@/lib/formatting';

const TOP_VAULTS = 5;
const TOP_CLAIMS = 3;
const CLAIMS_PAGE = 20;
const NETWORKS: Record<number, string> = { 84532: 'Base Sepolia testnet', 8453: 'Base' };
const HOME_CHAIN = 84532;

const LABELS = [
  { kind: 'ON CHAIN', meaning: 'Read from a contract' },
  { kind: 'COMPUTED', meaning: 'Calculated by NextBlock' },
  { kind: 'ESTIMATE', meaning: 'Changes until settlement' },
] as const;

/**
 * The protocol seen from outside. The vaults and their total are the Market's own rows,
 * read through the same hooks, so the two pages always state the same figure.
 */
export default function TransparencyPage() {
  const chainId = useChainId();
  const addresses = useVaultAddresses();
  const vaults = useMemo(() => ((addresses.data ?? []) as readonly `0x${string}`[]).slice(), [addresses.data]);
  const { rows, isLoading: rowsLoading } = useMarketVaults(vaults);
  const { portfolios } = useAllPortfolios();
  const claimCount = useClaimCount();
  const { navOracle, vaultFactory, claimManager } = useAddresses();

  const loading = addresses.isLoading || rowsLoading;
  const failed = Boolean(addresses.error);
  const totals = marketTotals(rows);
  // As on the Market: a sum that leaves a vault out is not the total, so it is not shown.
  const complete = totals.total > 0 && totals.read === totals.total;
  const ranked = useMemo(() => largestVaults(rows), [rows]);
  const onCover = portfolios.filter((p) => p.status === PortfolioStatus.ACTIVE).length;
  const claimsOnRecord = typeof claimCount.data === 'bigint' ? Number(claimCount.data) : null;
  const nameOf = (vault: string) => rows.find((r) => r.address.toLowerCase() === vault.toLowerCase())?.name || shortAddress(vault);

  // A vault has an attestation when the oracle answers for it; a refusal is "none", never zero.
  const attestations = useReadContracts({
    allowFailure: true,
    contracts: vaults.map((v) => ({ address: navOracle, abi: NAV_ORACLE_ABI, functionName: 'getNav' as const, args: [v] as const })),
    query: { enabled: Boolean(navOracle) && vaults.length > 0, refetchInterval: 60_000 },
  });
  const attested = (attestations.data ?? []).filter((r) => r.status === 'success').length;

  const chain = NETWORKS[chainId] ? chainId : HOME_CHAIN;
  const proofs = [
    { title: 'Contracts', note: 'Addresses on ' + (chain === 8453 ? 'Base' : 'Base Sepolia'), href: vaultFactory ? explorerAddress(chain, vaultFactory) : null, external: true },
    {
      // With no attestation the honest statement is where the share value comes from.
      title: !attestations.isLoading && attested === 0 ? 'Share value' : 'NAV attestations',
      note: attestations.isLoading
        ? 'Reading'
        : attested === 0
          ? "Computed from the vault's own accounts. No independent attestation yet."
          : attested + ' of ' + vaults.length + ' vaults attested',
      href: navOracle ? explorerAddress(chain, navOracle) : null,
      external: true,
    },
    { title: 'Security audits', note: 'Reports and testing', href: '/learn/security/audits', external: false },
    { title: 'Network', note: NETWORKS[chain]!, href: claimManager ? explorerAddress(chain, claimManager)?.replace(/\/address\/.*$/, '') ?? null : null, external: true },
    { title: 'Network and contracts', note: 'The network in use and where to check', href: '/status', external: false },
    { title: 'NAV methodology', note: 'How the share value is computed', href: '/learn/framework/nav', external: false },
  ];

  return (
    <>
      <Intro image="transparency">
        <h1 className="nb-title">Transparency</h1>
        <Figures
          items={[
            { label: 'In vaults', value: loading ? 'Reading' : totals.tvl === null || !complete ? 'Not read' : formatUSDCCompact(totals.tvl) },
            { label: 'Vaults', value: loading ? 'Reading' : String(vaults.length) },
            { label: 'Portfolios on cover', value: String(onCover) },
            { label: 'Claims on record', value: claimsOnRecord === null ? 'Not read' : String(claimsOnRecord) },
          ]}
        />
      </Intro>

      <div className="nb-wrap nb-body nb-cols" data-track-section="transparency">
        <div className="nb-stack">
          <VaultsCard rows={ranked} unread={rows.length - ranked.length} loading={loading} failed={failed} />
          <ClaimsCard nameOf={nameOf} total={claimsOnRecord} />
        </div>

        <aside className="nb-stack">
          <Reveal as="section" index={0} className="nb-card" aria-labelledby="proofs">
            <h2 id="proofs" className="nb-h2 nb-h2--side">
              Proofs
            </h2>
            <ul className="nb-proofs">
              {proofs.map((p) => {
                const body = (
                  <>
                    <span>
                      <strong>{p.title}</strong>
                      <span>{p.note}</span>
                    </span>
                    {p.href && <ChevronRight size={18} aria-hidden="true" />}
                  </>
                );
                return (
                  <li key={p.title}>
                    {!p.href ? (
                      <div>{body}</div>
                    ) : p.external ? (
                      <a href={p.href} target="_blank" rel="noopener noreferrer">
                        {body}
                      </a>
                    ) : (
                      <Link href={p.href}>{body}</Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </Reveal>

          <Reveal as="section" index={1} className="nb-card" aria-labelledby="labels">
            <h2 id="labels" className="nb-h2 nb-h2--side" style={{ marginBottom: 8 }}>
              How to read the labels
            </h2>
            <dl className="nb-rows">
              {LABELS.map((l) => (
                <div key={l.kind}>
                  <dt>{l.kind}</dt>
                  <dd>{l.meaning}</dd>
                </div>
              ))}
            </dl>
          </Reveal>
        </aside>
      </div>
    </>
  );
}

function VaultsCard({ rows, unread, loading, failed }: { rows: readonly MarketRow[]; unread: number; loading: boolean; failed: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, TOP_VAULTS);

  const download = () => {
    const blob = new Blob([vaultsCsv(rows)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nextblock-vaults.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const columns: NbColumn<MarketRow>[] = [
    {
      key: 'vault',
      label: 'Vault',
      cell: (r) => (
        <Link href={'/app/vault/' + r.address} className="nb-table__link">
          {r.name || shortAddress(r.address)}
        </Link>
      ),
    },
    { key: 'tvl', label: 'TVL', align: 'right', cell: (r) => (r.tvl === null ? 'Not read' : formatUSDCCompact(r.tvl)) },
    {
      key: 'free',
      label: 'Free cash',
      align: 'right',
      cell: (r) => {
        const share = freeCashShare(r);
        return share === null ? 'Not read' : formatShare(share);
      },
    },
    { key: 'floor', label: 'Floor', align: 'right', cell: (r) => (r.bufferBps === null ? 'Not read' : (Number(r.bufferBps) / 100).toFixed(0) + '%') },
    { key: 'portfolios', label: 'Portfolios', align: 'right', cell: (r) => (r.portfolios === null ? 'Not read' : String(r.portfolios)) },
  ];

  return (
    <Reveal as="section" index={2} className="nb-card" aria-labelledby="largest-vaults">
      <div className="nb-card__head nb-card__head--wrap">
        <h2 id="largest-vaults" className="nb-h2">
          {all ? 'All vaults' : 'Largest vaults'}
        </h2>
        <button type="button" className="nb-btn nb-btn--secondary nb-btn--sm" onClick={download} disabled={rows.length === 0}>
          Export CSV
        </button>
      </div>

      {failed ? (
        <LoadError />
      ) : loading ? (
        <TableSkeleton rows={TOP_VAULTS} />
      ) : rows.length === 0 ? (
        <Empty title="No vault yet" />
      ) : (
        <>
          <NbTable columns={columns} rows={shown} rowKey={(r) => r.address} caption={all ? 'All vaults by size' : 'The largest vaults by size'} />
          {unread > 0 && (
            <p className="nb-notice" role="status" style={{ marginTop: 16 }}>
              {unread === 1 ? 'One vault did not answer and is not in the total.' : unread + ' vaults did not answer and are not in the total.'}
            </p>
          )}
          {rows.length > TOP_VAULTS && (
            <button type="button" className="nb-link nb-card__more" onClick={() => setAll((v) => !v)} aria-expanded={all}>
              {all ? 'Show the largest only' : 'Show all ' + rows.length + ' vaults'}
            </button>
          )}
        </>
      )}
    </Reveal>
  );
}

function ClaimsCard({ nameOf, total }: { nameOf: (vault: string) => string; total: number | null }) {
  const { claims, isLoading, isError, lensDeployed } = useAllClaims();
  const [limit, setLimit] = useState(TOP_CLAIMS);
  const shown = claims.slice(0, limit);

  const columns: NbColumn<ClaimView>[] = [
    { key: 'claim', label: 'Claim', cell: (c) => <span className="nb-num">#{c.claimId.toString()}</span> },
    {
      key: 'vault',
      label: 'Vault',
      cell: (c) => (
        <Link href={'/app/vault/' + c.vault} className="nb-table__link">
          {nameOf(c.vault)}
        </Link>
      ),
    },
    { key: 'amount', label: 'Amount', align: 'right', cell: (c) => formatDollars(c.requestedAmount) },
    { key: 'status', label: 'Status', align: 'right', cell: (c) => CLAIM_STATUS_LABEL[c.status] ?? 'Not read' },
  ];

  return (
    <Reveal as="section" index={3} className="nb-card" aria-labelledby="claims-record">
      <div className="nb-card__head">
        <h2 id="claims-record" className="nb-h2">
          Claims record
        </h2>
      </div>

      {isError || !lensDeployed ? (
        <LoadError />
      ) : isLoading || (total === null && claims.length === 0) ? (
        <TableSkeleton rows={TOP_CLAIMS} />
      ) : claims.length === 0 ? (
        <Empty title="No claim on record" />
      ) : (
        <>
          <NbTable columns={columns} rows={shown} rowKey={(c) => c.claimId.toString()} caption="Claims, newest first" />
          {claims.length > limit && (
            <button type="button" className="nb-link nb-card__more" onClick={() => setLimit((n) => (n === TOP_CLAIMS ? CLAIMS_PAGE : n + CLAIMS_PAGE))}>
              {limit === TOP_CLAIMS ? 'Show all ' + claims.length + ' claims' : 'Show more'}
            </button>
          )}
        </>
      )}
    </Reveal>
  );
}
