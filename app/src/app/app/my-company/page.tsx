'use client';
import Link from 'next/link';
import { useAccount } from 'wagmi';
import { useWalletRole, useActiveRole } from '@/components/shared/WalletRoleIndicator';
import { ClaimLifecyclePanel } from '@/components/claims/ClaimLifecyclePanel';
import { PortfolioPanel } from '@/components/portfolio/PortfolioPanel';
import { PremiumRoutePanel } from '@/components/portfolio/PremiumRoutePanel';
import { CedantDedicatedVaults } from '@/components/portfolio/CedantDedicatedVaults';
import { CedantPathSteps } from '@/components/shared/CedantPathSteps';
// ─── Pagina principale ────────────────────────────────────────────────────────
export default function MyCompanyPage() {
  const { address, isConnected } = useAccount();
  const { activeRole } = useActiveRole();
  // On-chain role resolution (ProtocolRoles/ComplianceRegistry)
  const { role: baseRole } = useWalletRole();
  const role = activeRole ?? baseRole;

  if (!isConnected) {
    return (
      <div style={{ minHeight: '60vh', display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: '#FAFAF8' }}>
        <div style={{ textAlign: 'center', maxWidth: '400px', padding: '40px' }}>
          <h2 style={{ fontFamily: '"Playfair Display", Georgia, serif', fontSize: '28px', fontWeight: 400, color: '#1B3A6B', marginBottom: '12px' }}>
            Connect Your Wallet
          </h2>
          <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '15px', color: '#6B7280', lineHeight: 1.6 }}>
            Connect your authorized Cedant / Reinsurer wallet to access the cedant dashboard.
          </p>
        </div>
      </div>
    );
  }

  if (role !== 'insurance' && role !== 'admin') {
    return (
      <div style={{ minHeight: '60vh', display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: '#FAFAF8' }}>
        <div style={{ textAlign: 'center', maxWidth: '480px', padding: '40px' }}>
          <h2 style={{ fontFamily: '"Playfair Display", Georgia, serif', fontSize: '28px', fontWeight: 400, color: '#1B3A6B', marginBottom: '12px' }}>
            Cedant / Reinsurer Authorization Required
          </h2>
          <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '15px', color: '#6B7280', lineHeight: 1.6, marginBottom: '28px' }}>
            This section is reserved for approved Reinsurers. Apply to cede a reinsurance portfolio on NextBlock.
          </p>
          <Link className="glass-btn glass-btn-primary"
            href="/app/apply"
          >
            Apply as Cedant / Reinsurer
          </Link>
        </div>
      </div>
    );
  }

  const displayName = 'Cedant / Reinsurer';

  return (
    <div data-track-section="company_overview" style={{ minHeight: '100vh', backgroundColor: '#FAFAF8' }}>
      {/* Hero banner */}
      <div
        style={{
          position: 'relative', overflow: 'hidden',
          background: 'linear-gradient(135deg, #0F2444 0%, #1B3A6B 60%, #2C5282 100%)',
          padding: '64px 40px',
        }}
      >
        <div
          style={{
            position: 'absolute', inset: 0, opacity: 0.06,
            backgroundImage: 'url(/ships-illustration.jpg)',
            backgroundSize: 'cover', backgroundPosition: 'center',
          }}
        />
        <div style={{ position: 'relative', maxWidth: '1200px', margin: '0 auto' }}>
          <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '11px', fontWeight: 600, color: 'rgba(201,168,76,0.9)', letterSpacing: '0.12em', textTransform: 'uppercase', marginBottom: '12px' }}>
            Cedant / Reinsurer Dashboard
          </p>
          <h1 style={{ fontFamily: '"Playfair Display", Georgia, serif', fontSize: '38px', fontWeight: 400, color: '#FFFFFF', marginBottom: '10px', lineHeight: 1.2 }}>
            Welcome back, {displayName}
          </h1>
          <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '16px', color: 'rgba(255,255,255,0.7)', lineHeight: 1.6, maxWidth: '560px', marginBottom: '32px' }}>
Submit a ceded portfolio, pay its premium once it is approved, and file claims against it.
          </p>
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
            <Link href="/app/cedant/dashboard" style={{ padding: '12px 24px', borderRadius: '8px', background: '#C9A84C', color: '#1B3A6B', fontFamily: "'Inter', sans-serif", fontSize: '14px', fontWeight: 700, textDecoration: 'none' }}>
              Cedant dashboard
            </Link>
            <Link href="/app/apply" style={{ padding: '12px 24px', borderRadius: '8px', background: 'rgba(255,255,255,0.1)', color: '#FFFFFF', border: '1px solid rgba(255,255,255,0.2)', fontFamily: "'Inter', sans-serif", fontSize: '14px', fontWeight: 500, textDecoration: 'none' }}>
              Company Profile
            </Link>
          </div>
        </div>
      </div>

      <div style={{ maxWidth: '1200px', margin: '0 auto', padding: '48px 32px 0' }}>
        {/* Portfolio onboarding (cedant submit and tracking; role-aware) */}
        <div data-track-section="portfolio_onboarding" style={{ paddingBottom: '32px' }}>
          <div style={{ marginBottom: '12px' }}>
            <CedantPathSteps active={3} />
          </div>
          <PortfolioPanel mode="cedant" />
          <div className="mt-6 empty:hidden">
            <CedantDedicatedVaults />
          </div>
          <div className="mt-6">
            <PremiumRoutePanel mode="cedant" />
          </div>
        </div>

        {/* Claim lifecycle (cedant submit and tracking; role-aware) */}
        <div style={{ paddingBottom: '32px' }}>
          <ClaimLifecyclePanel />
        </div>

        {/* Risk disclosures */}
        <div style={{ borderTop: '1px solid #E8E4DC', paddingTop: '32px', paddingBottom: '48px' }}>
          <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', color: '#9CA3AF', lineHeight: 1.7, maxWidth: '800px' }}>
            <strong style={{ color: '#6B7280' }}>Risk Disclosure:</strong> Insurance vaults on NextBlock involve smart contract risk, liquidity risk, and underwriting risk. Past performance of insurance portfolios is not indicative of future results. All on-chain transactions are irreversible. Ensure you understand the protocol mechanics before deploying capital.
          </p>
        </div>
      </div>
    </div>
  );
}
