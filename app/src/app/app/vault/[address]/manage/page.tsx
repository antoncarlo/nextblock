'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useAccount } from 'wagmi';
import { useVaultInfo } from '@/hooks/useVaultData';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { useVaultLines } from '@/hooks/useVaultLines';
import { useLensVaultDashboard, LensDataStatus } from '@/hooks/useNextBlockLens';
import { VaultLinesPanel } from '@/components/vault/VaultLinesPanel';
import { VaultFeesPanel } from '@/components/vault/VaultFeesPanel';
import { ConcentrationPanel } from '@/components/vault/ConcentrationPanel';
import { PremiumRoutePanel } from '@/components/portfolio/PremiumRoutePanel';
import { DataSourceBadge } from '@/components/shared/DataSourceBadge';
import { formatUSDCRaw } from '@/lib/formatting';

const serif = "'Playfair Display', Georgia, serif";

/**
 * The working page of a vault: the lines it holds on ceded portfolios, the premium routed
 * to it, its fees and the concentration of its book.
 *
 * Three roles work here, each on its own part. The Syndicate of the vault binds an
 * approved portfolio to it, so that its premium flows there. The Allocator writes the
 * lines, within the concentration limits. Governance collects the fees. Each sees the
 * whole page and can act only where its role allows; anyone else is sent back to the
 * public page of the vault, which shows the same lines without the controls.
 */
export default function ManageVaultPage() {
  const params = useParams();
  const vaultAddress = params.address as `0x${string}`;
  const { address, isConnected } = useAccount();
  const access = useProtocolAccess();

  const { data: vaultInfoRaw } = useVaultInfo(vaultAddress);
  const vaultInfo = vaultInfoRaw as unknown as
    | [string, `0x${string}`, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint]
    | undefined;

  // Canonical vault accounting from the NextBlockLens read model; the direct
  // vault read stays as fallback only.
  const { data: vaultDash, lensDeployed } = useLensVaultDashboard(vaultAddress);
  const lensVaultAvailable =
    lensDeployed && vaultDash !== undefined && vaultDash.status === LensDataStatus.AVAILABLE;

  const vaultName = (lensVaultAvailable ? vaultDash.name : vaultInfo?.[0]) ?? 'Vault';
  const vaultManager = lensVaultAvailable ? vaultDash.manager : vaultInfo?.[1];
  const bufferBps = (lensVaultAvailable ? BigInt(vaultDash.bufferRatioBps) : vaultInfo?.[5]) ?? 0n;
  const feeBps = (lensVaultAvailable ? BigInt(vaultDash.managementFeeBps) : vaultInfo?.[6]) ?? 0n;

  const lines = useVaultLines(vaultAddress);

  const isSyndicate =
    isConnected && address && vaultManager ? address.toLowerCase() === vaultManager.toLowerCase() : false;
  const mayWork = isSyndicate || access.isAllocator || access.isOwner;

  if (!isConnected) {
    return (
      <Notice title="Connect your wallet" body="Connect the wallet that works on this vault to open its management page.">
        <Link className="text-sm glass-btn glass-btn-secondary" href={`/app/vault/${vaultAddress}`}>
          Back to the vault
        </Link>
      </Notice>
    );
  }

  if (!mayWork) {
    return (
      <Notice
        title="This page is for those who work on the vault"
        body="The Syndicate of the vault, the wallet that places its capital and governance work here. The public page of the vault shows the same lines and figures."
      >
        {vaultManager && (
          <p className="mb-5 break-all text-xs text-gray-500">
            Syndicate of this vault: <code>{vaultManager}</code>
          </p>
        )}
        <Link className="text-sm glass-btn glass-btn-primary" href={`/app/vault/${vaultAddress}`}>
          Back to the vault
        </Link>
      </Notice>
    );
  }

  return (
    <div className="mx-auto grid gap-6 px-4 py-10 sm:px-8" style={{ maxWidth: 960 }}>
      <nav aria-label="Breadcrumb" className="text-xs text-gray-500">
        <Link href="/app" className="hover:underline">
          Vaults
        </Link>
        <span aria-hidden="true" className="mx-2">
          /
        </span>
        <Link href={`/app/vault/${vaultAddress}`} className="hover:underline">
          {vaultName}
        </Link>
        <span aria-hidden="true" className="mx-2">
          /
        </span>
        <span aria-current="page" className="font-semibold" style={{ color: 'var(--accent-navy)' }}>
          Manage
        </span>
      </nav>

      <header>
        <h1 style={{ fontFamily: serif, fontSize: 28, fontWeight: 400, color: 'var(--text-heading)' }}>
          Manage {vaultName}
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-gray-600">
          The lines this vault holds on ceded portfolios, the premium routed to it, its fees and the
          concentration of its book.
          {isSyndicate
            ? ' You are the Syndicate of this vault.'
            : access.isAllocator
              ? ' You place capital for this vault.'
              : ' You hold the governance role.'}
        </p>
      </header>

      <section className="p-5 glass sm:p-6" aria-labelledby="vault-summary-title">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 id="vault-summary-title" className="text-sm font-semibold text-gray-900">
            Vault summary
          </h2>
          <DataSourceBadge source={lensVaultAvailable ? 'onchain' : 'unavailable'} />
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-5 md:grid-cols-3">
          {lensVaultAvailable && (
            <>
              <Figure label="Net assets" value={`${formatUSDCRaw(vaultDash.totalAssets)} USDC`} note="What the shares are worth" />
              <Figure label="Unearned premium" value={`${formatUSDCRaw(vaultDash.unearnedPremiums)} USDC`} note="Collected, not yet earned" />
              <Figure label="Claim reserves" value={`${formatUSDCRaw(vaultDash.pendingClaims)} USDC`} note="Approved claims not yet paid" />
            </>
          )}
          <Figure label="Liquidity buffer" value={`${(Number(bufferBps) / 100).toFixed(1)}%`} note="Kept liquid, never committed" />
          <Figure label="Management fee" value={`${(Number(feeBps) / 100).toFixed(1)}%`} note="Per year, on net assets" />
          <Figure
            label="Portfolios"
            value={lines.isUnavailable ? 'not read' : String(lines.held.length)}
            note="On which the vault is on risk"
          />
        </dl>
      </section>

      <VaultLinesPanel vaultAddress={vaultAddress} withConsole />

      {/* Binding a portfolio to its vault is the Syndicate's half of the premium route. */}
      {(isSyndicate || access.isCurator) && <PremiumRoutePanel mode="curator" />}

      {/* Fees accrue for the life of the vault; collecting them is governance's. */}
      <VaultFeesPanel vaultAddress={vaultAddress} managementFeeBps={feeBps} isOwner={access.isOwner} />

      <ConcentrationPanel vaultAddress={vaultAddress} />

      <p className="text-sm">
        <Link href={`/app/vault/${vaultAddress}`} className="hover:underline" style={{ color: 'var(--accent-navy)' }}>
          Back to the vault
        </Link>
        {(isSyndicate || access.isCurator) && (
          <>
            <span aria-hidden="true" className="mx-2 text-gray-400">
              ·
            </span>
            <Link href="/app/syndicates/dashboard" className="hover:underline" style={{ color: 'var(--accent-navy)' }}>
              Review submitted portfolios
            </Link>
          </>
        )}
      </p>
    </div>
  );
}

function Figure({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div style={{ minWidth: 0 }}>
      <dt className="text-xs font-medium text-gray-500">{label}</dt>
      <dd
        className="mt-1"
        style={{ fontFamily: serif, fontSize: 22, color: 'var(--text-heading)', fontVariantNumeric: 'tabular-nums' }}
      >
        {value}
      </dd>
      <dd className="mt-0.5 text-xs text-gray-400">{note}</dd>
    </div>
  );
}

function Notice({ title, body, children }: { title: string; body: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto px-4 py-16 sm:px-8" style={{ maxWidth: 640 }}>
      <div className="px-6 py-8 text-center glass">
        <h1 style={{ fontFamily: serif, fontSize: 24, fontWeight: 400, color: 'var(--text-heading)' }}>{title}</h1>
        <p className="mx-auto mb-6 mt-2 max-w-md text-sm leading-6 text-gray-600">{body}</p>
        {children}
      </div>
    </div>
  );
}
