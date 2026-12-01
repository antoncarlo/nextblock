'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useAccount } from 'wagmi';
import { ChevronRight, Plus, Settings, TrendingUp, BarChart2, Users, Lock, ArrowUpRight, Eye } from 'lucide-react';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { useVaultAddresses } from '@/hooks/useVaultData';
import { useLensVaultDashboards, LensDataStatus } from '@/hooks/useNextBlockLens';
import { DataSourceBadge } from '@/components/shared/DataSourceBadge';
import { PortfolioPanel } from '@/components/portfolio/PortfolioPanel';
import { PremiumRoutePanel } from '@/components/portfolio/PremiumRoutePanel';
import { CurationBook } from '@/components/syndicate/CurationBook';
import { formatUSDC } from '@/lib/formatting';

type TabId = 'overview' | 'vaults' | 'performance';

export default function CuratorDashboardPage() {
  const { address, isConnected } = useAccount();
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  // ON-CHAIN authorization (ProtocolRoles): Syndicate, Cedant or Owner.
  const access = useProtocolAccess();
  const isSyndicateManager =
    access.status === 'onchain' && (access.isCurator || access.isCedant || access.isOwner);

  // Canonical curator vaults: factory enumeration + NextBlockLens dashboards,
  // filtered by the connected manager. Nothing is filled in: when the lens has
  // nothing for this address the dashboard says so instead of inventing data.
  const { data: vaultAddresses } = useVaultAddresses();
  const { data: dashReads } = useLensVaultDashboards(vaultAddresses);
  const myVaults = (dashReads ?? [])
    .map(r => (r.status === 'success' ? r.result : undefined))
    .filter(
      (d): d is NonNullable<typeof d> =>
        d !== undefined &&
        d.status === LensDataStatus.AVAILABLE &&
        !!address &&
        d.manager.toLowerCase() === address.toLowerCase(),
    );
  const totalAum = myVaults.reduce((s, d) => s + d.totalAssets, 0n);
  const totalUpr = myVaults.reduce((s, d) => s + d.unearnedPremiums, 0n);
  const totalReserves = myVaults.reduce((s, d) => s + d.pendingClaims, 0n);
  const totalFees = myVaults.reduce((s, d) => s + d.accumulatedFees, 0n);
  const lensHasData = myVaults.length > 0;

  // Not connected
  if (!isConnected) {
    return (
      <div style={{ minHeight: '60vh', display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: '#FAFAF8' }}>
        <div style={{ textAlign: 'center', maxWidth: '400px', padding: '48px' }}>
          <Lock size={48} color="#1B3A6B" style={{ marginBottom: '20px' }} />
          <h2 style={{ fontFamily: '"Playfair Display", Georgia, serif', fontSize: '24px', color: '#1B3A6B', marginBottom: '12px' }}>Connect Your Wallet</h2>
          <p style={{ fontSize: '14px', color: '#8A8A8A', lineHeight: '1.6' }}>Connect your wallet to access the Syndicate dashboard. Authorization is verified on-chain (UNDERWRITING_CURATOR_ROLE).</p>
        </div>
      </div>
    );
  }

  // Not a syndicate manager
  if (!isSyndicateManager) {
    return (
      <div style={{ backgroundColor: '#FAFAF8', minHeight: '100vh' }}>
        <div style={{ background: 'linear-gradient(135deg, #1B3A6B 0%, #0F2447 100%)', padding: '64px 40px 56px' }}>
          <div style={{ maxWidth: '1200px', margin: '0 auto' }}>
            <h1 style={{ fontFamily: '"Playfair Display", Georgia, serif', fontSize: '42px', fontWeight: 700, color: '#FFFFFF', margin: '0 0 12px' }}>Syndicate / Syndicate Dashboard</h1>
          </div>
        </div>
        <div style={{ maxWidth: '640px', margin: '64px auto', padding: '0 40px' }}>
          <div className="glass" style={{ padding: '48px', textAlign: 'center' }}>
            <Lock size={32} color="#C2410C" style={{ marginBottom: '16px' }} />
            <h2 style={{ fontFamily: '"Playfair Display", Georgia, serif', fontSize: '22px', color: '#1B3A6B', marginBottom: '12px' }}>Syndicate Access Required</h2>
            <p style={{ fontSize: '14px', color: '#5A5A5A', lineHeight: '1.7', marginBottom: '24px' }}>
              This dashboard is reserved for KYC-verified syndicates. Apply to become a Syndicate to create vaults and review ceded portfolios.
            </p>
            <Link className="glass-btn glass-btn-primary glass-btn-sm" href="/app/apply" style={{ alignItems: 'center', gap: '8px' }}>
              Apply as Syndicate
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const tabs: { id: TabId; label: string; icon: React.ElementType }[] = [
    { id: 'overview', label: 'Overview', icon: BarChart2 },
    { id: 'vaults', label: 'My vaults', icon: TrendingUp },
    { id: 'performance', label: 'Performance', icon: TrendingUp },
  ];

  return (
    <div data-track-section="syndicate_dashboard" style={{ backgroundColor: '#FAFAF8', minHeight: '100vh' }}>

      {/* Hero */}
      <div style={{ background: 'linear-gradient(135deg, #1B3A6B 0%, #0F2447 100%)', padding: '56px 40px 48px', position: 'relative', overflow: 'hidden' }}>
        <div style={{ position: 'absolute', inset: 0, backgroundImage: 'url(/ships-illustration.jpg)', backgroundSize: 'cover', backgroundPosition: 'center 30%', opacity: 0.07 }} />
        <div style={{ position: 'relative', maxWidth: '1200px', margin: '0 auto' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '20px' }}>
            <Link href="/app/syndicates" style={{ color: 'rgba(255,255,255,0.5)', fontSize: '13px', textDecoration: 'none' }}>Syndicates</Link>
            <ChevronRight size={12} color="rgba(255,255,255,0.3)" />
            <span style={{ color: 'rgba(255,255,255,0.9)', fontSize: '13px' }}>Dashboard</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
            <div>
              <h1 style={{ fontFamily: '"Playfair Display", Georgia, serif', fontSize: '38px', fontWeight: 700, color: '#FFFFFF', margin: '0 0 8px' }}>Syndicate / Syndicate Dashboard</h1>
              <p style={{ color: 'rgba(255,255,255,0.6)', fontSize: '14px', margin: 0 }}>
                {address?.slice(0, 6)}...{address?.slice(-4)} · Verified Syndicate
              </p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '24px' }}>
              {[
                { label: 'Total AUM', value: lensHasData ? `${formatUSDC(totalAum)} USDC` : '--' },
                { label: 'Active Vaults', value: lensHasData ? myVaults.length.toString() : '--' },
                { label: 'Unearned Premiums', value: lensHasData ? `${formatUSDC(totalUpr)} USDC` : '--' },
              ].map(stat => (
                <div key={stat.label} style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: '22px', fontWeight: 700, color: '#FFFFFF', fontFamily: '"Playfair Display", Georgia, serif' }}>{stat.value}</div>
                  <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>{stat.label}</div>
                </div>
              ))}
              <DataSourceBadge source={lensHasData ? 'onchain' : 'unavailable'} />
            </div>
          </div>
        </div>
      </div>

      {/* Tab bar */}
      <div className="glass-nav" style={{ margin: '12px auto 0', maxWidth: '1200px', padding: '0', overflowX: 'auto' }}>
        <div style={{ maxWidth: '1200px', margin: '0 auto', padding: '0 40px', display: 'flex', gap: '0' }}>
          {tabs.map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '14px 20px', border: 'none', borderBottom: activeTab === tab.id ? '2px solid #1B3A6B' : '2px solid transparent', backgroundColor: 'transparent', cursor: 'pointer', fontSize: '13px', fontWeight: activeTab === tab.id ? 600 : 400, color: activeTab === tab.id ? '#1B3A6B' : '#8A8A8A', transition: 'all 0.2s', whiteSpace: 'nowrap' }}
            >
              <tab.icon size={14} />
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Content */}
      <div style={{ maxWidth: '1200px', margin: '0 auto', padding: '40px 40px' }}>

        {/* OVERVIEW TAB */}
        {activeTab === 'overview' && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
              <span style={{ fontSize: '12px', color: '#8A8A8A', fontWeight: 600 }}>Curator overview (NextBlockLens)</span>
              <DataSourceBadge source={lensHasData ? 'onchain' : 'unavailable'} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '16px', marginBottom: '32px' }}>
              {[
                { label: 'Total AUM', value: lensHasData ? `${formatUSDC(totalAum)}` : '--', delta: 'USDC, canonical accounting', color: '#1B3A6B' },
                { label: 'Active Vaults', value: lensHasData ? myVaults.length.toString() : '--', delta: 'managed by this address', color: '#1B3A6B' },
                { label: 'Unearned Premiums', value: lensHasData ? `${formatUSDC(totalUpr)}` : '--', delta: 'UPR not yet recognized', color: '#B45309' },
                { label: 'Claim Reserves', value: lensHasData ? `${formatUSDC(totalReserves)}` : '--', delta: 'reserved for pending claims', color: '#1B3A6B' },
              ].map(stat => (
                <div className="glass" key={stat.label} style={{ padding: '20px 24px' }}>
                  <div style={{ fontSize: '11px', color: '#8A8A8A', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '8px' }}>{stat.label}</div>
                  <div style={{ fontSize: '26px', fontWeight: 700, color: '#1B3A6B', fontFamily: '"Playfair Display", Georgia, serif', marginBottom: '4px' }}>{stat.value}</div>
                  <div style={{ fontSize: '12px', color: stat.color, fontWeight: 500 }}>{stat.delta}</div>
                </div>
              ))}
            </div>

            {/* Active vaults */}
            <div className="glass" style={{ overflow: 'hidden', marginBottom: '24px' }}>
              <div style={{ padding: '20px 24px', borderBottom: '1px solid #E8E4DC', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ fontSize: '15px', fontWeight: 600, color: '#1B3A6B', margin: 0 }}>Active Vaults</h3>
                <Link className="glass-btn glass-btn-primary glass-btn-sm" href="/app/create-vault" style={{ alignItems: 'center', gap: '6px' }}>
                  <Plus size={13} /> Create a vault
                </Link>
              </div>
              {myVaults.length === 0 && (
                <div style={{ padding: '24px', fontSize: '13px', color: '#8A8A8A' }}>
                  No on-chain vaults managed by this address on the connected chain.
                </div>
              )}
              {myVaults.map(vault => (
                <div key={vault.vault} style={{ padding: '20px 24px', borderBottom: '1px solid #F5F5F0', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                    <div style={{ width: '40px', height: '40px', borderRadius: '10px', backgroundColor: 'rgba(27,58,107,0.08)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <BarChart2 size={18} color="#1B3A6B" />
                    </div>
                    <div>
                      <div style={{ fontSize: '14px', fontWeight: 600, color: '#1B3A6B', fontFamily: '"Playfair Display", Georgia, serif' }}>{vault.name}</div>
                      <div style={{ fontSize: '12px', color: '#8A8A8A' }}><code>{vault.vault.slice(0, 6)}...{vault.vault.slice(-4)}</code></div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '32px', alignItems: 'center' }}>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontSize: '13px', fontWeight: 600, color: '#1B3A6B' }}>{formatUSDC(vault.totalAssets)} USDC</div>
                      <div style={{ fontSize: '11px', color: '#8A8A8A' }}>TVL</div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontSize: '13px', fontWeight: 600, color: '#B45309' }}>{formatUSDC(vault.unearnedPremiums)} USDC</div>
                      <div style={{ fontSize: '11px', color: '#8A8A8A' }}>UPR</div>
                    </div>
                    <span style={{ padding: '3px 10px', borderRadius: '50px', fontSize: '11px', fontWeight: 600, backgroundColor: 'rgba(4,120,87,0.08)', color: '#047857', border: '1px solid rgba(4,120,87,0.2)' }}>
                      Active
                    </span>
                    <Link href={`/app/vault/${vault.vault}/manage`} style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px', color: '#1B3A6B', textDecoration: 'none', fontWeight: 500 }}>
                      Manage <ArrowUpRight size={12} />
                    </Link>
                  </div>
                </div>
              ))}
            </div>

            {/* Quick actions */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '16px' }}>
              {[
                { icon: Plus, title: 'Create a vault', desc: 'Set the name, the liquidity buffer and the management fee, and deploy the vault as its own contract.', href: '/app/create-vault', cta: 'Start' },
                ...(myVaults.length > 0
                  ? [{ icon: Settings, title: 'Lines and premium route', desc: 'Bind an approved portfolio to your vault and follow the lines the Allocator writes on it.', href: `/app/vault/${myVaults[0].vault}/manage`, cta: 'Open' }]
                  : []),
                { icon: Users, title: 'View all Syndicates', desc: 'Browse the Syndicates and the vaults they curate.', href: '/app/syndicates', cta: 'Browse' },
              ].map(item => (
                <div className="glass" key={item.title} style={{ padding: '24px' }}>
                  <item.icon size={20} color="#1B3A6B" style={{ marginBottom: '12px' }} />
                  <div style={{ fontSize: '14px', fontWeight: 600, color: '#1B3A6B', marginBottom: '6px' }}>{item.title}</div>
                  <div style={{ fontSize: '12px', color: '#8A8A8A', lineHeight: '1.5', marginBottom: '16px' }}>{item.desc}</div>
                  <Link href={item.href} style={{ fontSize: '12px', fontWeight: 600, color: '#1B3A6B', textDecoration: 'underline', textUnderlineOffset: 3 }}>{item.cta}</Link>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* MY VAULTS TAB */}
        {activeTab === 'vaults' && (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
              <h2 style={{ fontFamily: '"Playfair Display", Georgia, serif', fontSize: '24px', color: '#1B3A6B', margin: 0 }}>My vaults</h2>
              <Link className="glass-btn glass-btn-primary glass-btn-sm" href="/app/create-vault" style={{ alignItems: 'center', gap: '6px' }}>
                <Plus size={14} /> Create a vault
              </Link>
            </div>
            {myVaults.length === 0 && (
              <div className="glass" style={{ padding: '24px', fontSize: '13px', color: '#8A8A8A' }}>
                No on-chain vaults managed by this address on the connected chain.
              </div>
            )}
            {myVaults.map(vault => (
              <div className="glass" key={vault.vault} style={{ padding: '24px', marginBottom: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '20px' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '4px' }}>
                      <h3 style={{ fontFamily: '"Playfair Display", Georgia, serif', fontSize: '18px', color: '#1B3A6B', margin: 0 }}>{vault.name}</h3>
                      <span style={{ padding: '2px 8px', borderRadius: '50px', fontSize: '10px', fontWeight: 600, backgroundColor: 'rgba(4,120,87,0.08)', color: '#047857', border: '1px solid rgba(4,120,87,0.2)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Active</span>
                      <DataSourceBadge source="onchain" />
                    </div>
                    <div style={{ fontSize: '12px', color: '#8A8A8A' }}>Vault: <code>{vault.vault}</code></div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <Link href={`/app/vault/${vault.vault}/manage`} style={{ display: 'flex', alignItems: 'center', gap: '5px', padding: '8px 14px', borderRadius: '8px', border: '1px solid #E8E4DC', backgroundColor: '#FAFAF8', fontSize: '12px', fontWeight: 500, color: '#1B3A6B', textDecoration: 'none' }}>
                      <Settings size={13} /> Manage
                    </Link>
                    <Link href={`/app/vault/${vault.vault}`} style={{ display: 'flex', alignItems: 'center', gap: '5px', padding: '8px 14px', borderRadius: '8px', border: '1px solid #E8E4DC', backgroundColor: '#FAFAF8', fontSize: '12px', fontWeight: 500, color: '#1B3A6B', textDecoration: 'none' }}>
                      <Eye size={13} /> View
                    </Link>
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '16px' }}>
                  {[
                    { label: 'TVL', value: `${formatUSDC(vault.totalAssets)}` },
                    { label: 'UPR', value: `${formatUSDC(vault.unearnedPremiums)}` },
                    { label: 'Claim Reserves', value: `${formatUSDC(vault.pendingClaims)}` },
                    { label: 'Buffer', value: `${(Number(vault.bufferRatioBps) / 100).toFixed(1)}%` },
                    { label: 'Mgmt Fee', value: `${(Number(vault.managementFeeBps) / 100).toFixed(1)}%` },
                  ].map(m => (
                    <div key={m.label} style={{ backgroundColor: '#FAFAF8', borderRadius: '8px', padding: '12px 16px' }}>
                      <div style={{ fontSize: '11px', color: '#8A8A8A', letterSpacing: '0.05em', textTransform: 'uppercase', marginBottom: '4px' }}>{m.label}</div>
                      <div style={{ fontSize: '16px', fontWeight: 700, color: '#1B3A6B', fontFamily: '"Playfair Display", Georgia, serif' }}>{m.value}</div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* PERFORMANCE TAB */}
        {activeTab === 'performance' && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '24px' }}>
              <h2 style={{ fontFamily: '"Playfair Display", Georgia, serif', fontSize: '24px', color: '#1B3A6B', margin: 0 }}>Performance Analytics</h2>
              <DataSourceBadge source={lensHasData ? 'onchain' : 'unavailable'} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '16px', marginBottom: '24px' }}>
              {[
                { label: 'Unearned Premiums', value: lensHasData ? `${formatUSDC(totalUpr)} USDC` : '--', sub: 'UPR across managed vaults' },
                { label: 'Claim Reserves', value: lensHasData ? `${formatUSDC(totalReserves)} USDC` : '--', sub: 'Reserved for pending claims' },
                { label: 'Management Fee Held', value: lensHasData ? `${formatUSDC(totalFees)} USDC` : '--', sub: 'Still in your vaults, owed to the protocol' },
              ].map(stat => (
                <div className="glass" key={stat.label} style={{ padding: '24px' }}>
                  <div style={{ fontSize: '11px', color: '#8A8A8A', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '8px' }}>{stat.label}</div>
                  <div style={{ fontSize: '28px', fontWeight: 700, color: '#1B3A6B', fontFamily: '"Playfair Display", Georgia, serif', marginBottom: '4px' }}>{stat.value}</div>
                  <div style={{ fontSize: '12px', color: '#8A8A8A' }}>{stat.sub}</div>
                </div>
              ))}
            </div>
            <div className="glass" style={{ padding: '32px', textAlign: 'center' }}>
              <BarChart2 size={32} color="#E8E4DC" style={{ marginBottom: '12px' }} />
              <p style={{ fontSize: '13px', color: '#8A8A8A' }}>Historical performance charts will be available once the vault has been active for 30+ days.</p>
            </div>
          </div>
        )}

        {/* Curation book: which deployed vaults this syndicate is responsible
            for, and which belong to other syndicates. A curator curates vaults
            — the book of what this wallet answers for. */}
        <div style={{ maxWidth: '1200px', margin: '24px auto 0', padding: '0 40px' }}>
          <CurationBook />
        </div>

        {/* Portfolio onboarding review queue (Syndicate) */}
        <div style={{ maxWidth: '1200px', margin: '24px auto 0', padding: '0 40px 48px' }}>
          <PortfolioPanel mode="curator" />
          <div className="mt-6">
            <PremiumRoutePanel mode="curator" />
          </div>
        </div>

      </div>
    </div>
  );
}
