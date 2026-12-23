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
import { OpenTreatyPanel } from '@/components/treaty/OpenTreatyPanel';
import { PremiumRoutePanel } from '@/components/portfolio/PremiumRoutePanel';
import { Figures, Intro } from '@/components/nb/Intro';
import { useSignIn } from '@/components/nb/SignIn';
import { BackLink, Empty } from '@/components/nb/ui';
import { formatUSDCRaw } from '@/lib/formatting';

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
  const { openSignIn } = useSignIn();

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
      <>
        <Head vaultAddress={vaultAddress} title={`Manage ${vaultName}`} />
        <div className="nb-wrap nb-body nb-narrow">
          <Empty title="Sign in with the wallet that works on this vault">
            <button type="button" className="nb-btn nb-btn--primary" onClick={() => openSignIn()}>
              Sign in
            </button>
          </Empty>
        </div>
      </>
    );
  }

  if (!mayWork) {
    return (
      <>
        <Head vaultAddress={vaultAddress} title={`Manage ${vaultName}`} />
        <div className="nb-wrap nb-body nb-narrow">
          <Empty title="This page is for those who work on the vault">
            The Syndicate of the vault, the wallet that places its capital and governance work here. The page of the
            vault shows the same lines and figures.
            {vaultManager && <span className="nb-break">Syndicate of this vault: {vaultManager}</span>}
          </Empty>
        </div>
      </>
    );
  }

  const who = isSyndicate ? 'You are the Syndicate of this vault.' : access.isAllocator ? 'You place capital for this vault.' : 'You act for governance.';

  return (
    <>
      <Head
        vaultAddress={vaultAddress}
        title={`Manage ${vaultName}`}
        lead={`The lines this vault holds on portfolios, the premium that flows to it, its fees and how concentrated its book is. ${who}`}
        figures={[
          ...(lensVaultAvailable
            ? [
                { label: 'Value of the vault', value: `${formatUSDCRaw(vaultDash.totalAssets)} USDC` },
                { label: 'Premium not yet earned', value: `${formatUSDCRaw(vaultDash.unearnedPremiums)} USDC` },
                { label: 'Claims approved, not yet paid', value: `${formatUSDCRaw(vaultDash.pendingClaims)} USDC` },
              ]
            : []),
          { label: 'Free cash kept', value: `${(Number(bufferBps) / 100).toFixed(1)}%` },
          { label: 'Yearly fee', value: `${(Number(feeBps) / 100).toFixed(1)}%` },
          { label: 'Portfolios', value: lines.isUnavailable ? 'Not read' : String(lines.held.length) },
        ]}
      />
      <div className="nb-wrap nb-body nb-stack">
        <VaultLinesPanel vaultAddress={vaultAddress} withConsole />

        {/* Binding a portfolio to its vault is the Syndicate's half of the premium route. */}
        {(isSyndicate || access.isCurator) && <PremiumRoutePanel mode="curator" />}

        {/* The desk checks the syndicate role on chain, so only its holders see the form. */}
        {access.isCurator && <OpenTreatyPanel vault={vaultAddress} />}

        {/* Fees accrue for the life of the vault; collecting them is governance's. */}
        <VaultFeesPanel vaultAddress={vaultAddress} managementFeeBps={feeBps} isOwner={access.isOwner} />

        <ConcentrationPanel vaultAddress={vaultAddress} />

        {(isSyndicate || access.isCurator) && (
          <p>
            <Link href="/app/syndicates/dashboard" className="nb-link">
              Review submitted portfolios
            </Link>
          </p>
        )}
      </div>
    </>
  );
}

function Head({
  vaultAddress,
  title,
  lead,
  figures,
}: {
  vaultAddress: string;
  title: string;
  lead?: string;
  figures?: { label: string; value: string }[];
}) {
  return (
    <Intro>
      <BackLink href={`/app/vault/${vaultAddress}`}>Back to the vault</BackLink>
      <h1 className="nb-title">{title}</h1>
      {lead && <p className="nb-lead">{lead}</p>}
      {figures && figures.length > 0 && <Figures items={figures} />}
    </Intro>
  );
}
