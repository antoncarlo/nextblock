'use client';

import Link from 'next/link';
import { useAccount } from 'wagmi';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { LensProtocolStatus } from '@/components/admin/LensProtocolStatus';
import { KybReviewQueue } from '@/components/admin/KybReviewQueue';
import { RoleHandoffPanel } from '@/components/admin/RoleHandoffPanel';
import { WhitelistPanel } from '@/components/admin/WhitelistPanel';
import { DedicatedVaultPanel } from '@/components/admin/DedicatedVaultPanel';
import { NavOracleStatus } from '@/components/admin/NavOracleStatus';
import { ClaimReceipts } from '@/components/admin/ClaimReceipts';
import { ClaimLifecyclePanel } from '@/components/claims/ClaimLifecyclePanel';
import { usePlatformSnapshot } from '@/hooks/usePlatformSnapshot';
import { sharePrice as sharePriceOf } from '@/lib/platform-metrics';
import { formatUSDC } from '@/lib/formatting';
import { useEmailSession } from '@/hooks/useEmailSession';
import { useLinkedWalletAccess } from '@/hooks/useLinkedWalletAccess';

export default function AdminPage() {
  const { address, isConnected } = useAccount();
  const emailSession = useEmailSession();
  const linkedWallet = useLinkedWalletAccess();

  // The gate is the on-chain protocol roles read from ProtocolRoles (canonical
  // RBAC), a wallet linked to an authorised admin account (the Safe signers,
  // which hold no role of their own), or an authorised admin e-mail session.
  // The server checks the wallet link again, with a fresh signature, before
  // any KYB action. No address is written into
  // this bundle. It decides only what this page shows: every privileged action
  // behind it is enforced on-chain (role-gated contracts) or server-side
  // (signed KYB APIs), never by this client-side check.
  const access = useProtocolAccess();
  const hasOnchainAdminRole =
    access.status === 'onchain' && (access.isOwner || access.isSentinel || access.isCommittee);
  const isEmailAdmin = emailSession.isEmailAuthenticated && emailSession.isAppAdmin;
  const isLinkedAdminWallet = linkedWallet.isAppAdmin || linkedWallet.canOperateKyb;
  const isAdmin = hasOnchainAdminRole || isEmailAdmin || isLinkedAdminWallet;

  // Every vault whose figures were all read; one that was not is counted, not shown as zero.
  const { vaults, totals } = usePlatformSnapshot();

  if (!isConnected && !isEmailAdmin) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-gray-900">Admin Panel</h1>
          <p className="mt-2 text-sm text-gray-500">
            Connect an authorized wallet or sign in with an authorized admin email to access admin controls.
          </p>
          {emailSession.error && (
            <p className="mt-2 text-xs text-red-600">Email session: {emailSession.error}</p>
          )}
        </div>
      </div>
    );
  }

  if (!isAdmin && linkedWallet.loading) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
        <p className="text-center text-sm text-gray-500">Checking access…</p>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-gray-900">Access Denied</h1>
          <p className="mt-2 text-sm text-gray-500">
            This dashboard renders only for wallets holding an on-chain protocol
            role (Owner, Sentinel or Claims Committee on ProtocolRoles), for
            wallets linked to an account with the application admin role, or for
            email sessions with that role.
          </p>
          <p className="mt-1 text-xs text-gray-400">
            Connected wallet: {address ?? 'none'} · Email admin: {isEmailAdmin ? emailSession.profile?.user.email : 'none'}
          </p>
          <p className="mt-1 text-xs text-gray-400">
            Note: this is a UI gate only. Real authorization is enforced
            on-chain and by the server-side signed APIs.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Header */}
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-gray-900">
          Admin / Syndicate Panel
        </h1>
        <p className="mt-1 text-sm text-gray-500">
          Protocol operations: onboarding and compliance, claims, offering terms
          and the status of the on-chain modules.
        </p>
        <p className="mt-1 text-xs text-gray-400">
          This page is a UI surface, not a security boundary: every privileged
          action is authorized on-chain (ProtocolRoles) or server-side (signed
          wallet APIs or verified email RBAC). Email access can operate off-chain
          admin/KYB workflows, while on-chain writes still require a wallet signature.
        </p>
      </div>

      {/* Operator consoles — every admin sub-surface is reachable from here
          (discoverability: no console should require typing a URL by hand). */}
      <div className="mb-8">
        <h3 className="mb-3 text-sm font-semibold uppercase tracking-wider text-gray-500">Consoles</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { href: '/app/admin/offering-terms', title: 'Offering terms', desc: 'Publish curator terms per vault (manager, strategy, target APY)' },
            { href: '/app/admin/governance', title: 'Governance', desc: 'Safe → timelock batches for owner-gated actions' },
            { href: '/app/admin/ai-assessments', title: 'AI assessments', desc: 'Sentinel queue: publish pending assessments on-chain' },
            { href: '/app/admin/bordereau', title: 'Bordereau', desc: 'Review and propose bordereau assertions' },
            { href: '/app/admin/sanctions', title: 'Sanctions', desc: 'Screening matches review' },
            { href: '/app/admin/users', title: 'Users', desc: 'User registry, operation log with CSV export, verification expiry' },
            { href: '/app/admin/system-status', title: 'System status', desc: 'Providers, env readiness, RPC and DB probes' },
            { href: '/admin/analytics', title: 'Site analytics', desc: 'Visits, cities, behavioral events (internal)' },
          ].map((c) => (
            <Link
              key={c.href}
              href={c.href}
              className="p-4 glass glass-hover"
              style={{ textDecoration: 'none' }}
            >
              <p className="text-sm font-semibold text-gray-900">{c.title}</p>
              <p className="mt-1 text-xs leading-5 text-gray-500">{c.desc}</p>
            </Link>
          ))}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Left column */}
        <div className="space-y-6">
          <LensProtocolStatus />
          <KybReviewQueue />
          <RoleHandoffPanel />
          <WhitelistPanel />
          <NavOracleStatus />
        </div>

        {/* Right column */}
        <div className="space-y-6">
          <ClaimLifecyclePanel />
          <ClaimReceipts />
          <DedicatedVaultPanel />
        </div>
      </div>

      {/* Role Management (on-chain) */}
      <div className="mt-6">
        <div className="glass" style={{ padding: '28px' }}>
          <h3 style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#1B3A6B', marginBottom: '12px' }}>
            Role &amp; Compliance Management — On-chain
          </h3>
          <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', color: '#5A5A5A', lineHeight: 1.7, margin: 0 }}>
            Phase 9: frontend whitelists were removed. Authorization is managed exclusively
            on-chain via <code style={{ background: '#F3F4F6', padding: '1px 4px', borderRadius: '3px' }}>ProtocolRoles</code> (Underwriting
            Curator, Cedant/Reinsurer, Claims Committee, Sentinel, Allocator, Oracle, KYC Operator)
            and <code style={{ background: '#F3F4F6', padding: '1px 4px', borderRadius: '3px' }}>ComplianceRegistry</code> (LP
            whitelist, KYC expiry, jurisdiction, block flags). Grant or revoke roles with the
            protocol owner wallet through the contracts; this dashboard reflects on-chain state only.
          </p>
        </div>
      </div>

      {/* Vault overview (compact) */}
      {(vaults.length > 0 || totals.unreadableCount > 0) && (
        <div className="mt-6">
          <div className="p-6 glass">
            <h3 className="mb-4 text-sm font-semibold text-gray-900">Vault Overview</h3>
            {totals.unreadableCount > 0 && (
              <p className="mb-4 p-3 text-xs glass-note glass-note-warn">
                {totals.unreadableCount} vault{totals.unreadableCount === 1 ? '' : 's'} could not be read and{' '}
                {totals.unreadableCount === 1 ? 'is' : 'are'} not shown.
              </p>
            )}
            <div className="grid gap-4 md:grid-cols-2">
              {vaults.map((v) => (
                <Link
                  key={v.address}
                  href={`/app/vault/${v.address}/manage`}
                  className="block rounded-lg border border-gray-100 p-4 hover:border-gray-300"
                  style={{ textDecoration: 'none' }}
                >
                  <h4 className="mb-2 text-sm font-medium text-gray-900">{v.name}</h4>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    {[
                      { label: 'Net assets', value: formatUSDC(v.totalAssets) },
                      { label: 'Share price', value: `$${sharePriceOf(v.totalAssets, v.totalSupply).toFixed(4)}` },
                      { label: 'Portfolios', value: String(v.portfolioCount) },
                      { label: 'Buffer', value: formatUSDC(v.availableBuffer) },
                      { label: 'Committed', value: formatUSDC(v.deployedCapital) },
                      { label: 'Buffer floor', value: `${(v.bufferRatioBps / 100).toFixed(1)}%` },
                    ].map((m) => (
                      <div key={m.label}>
                        <span className="text-gray-400">{m.label}</span>
                        <p className="font-mono-num font-medium text-gray-900">{m.value}</p>
                      </div>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-gray-400">
                    {v.address.slice(0, 10)}...{v.address.slice(-6)}
                  </p>
                </Link>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
