'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { useAccount } from 'wagmi';
import { WalletButton } from './WalletButton';
import { WalletRoleIndicator, useWalletRole, useActiveRole } from './WalletRoleIndicator';
import { EmailAuthControls } from './EmailAuthControls';
import { NotificationBell } from '@/components/notifications/NotificationBell';
import { useEmailSession } from '@/hooks/useEmailSession';
import { useLinkedWalletAccess } from '@/hooks/useLinkedWalletAccess';
import { useCedantStatus } from '@/hooks/useCedantStatus';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { useApplicantApplications } from '@/hooks/useApplicantApplications';
import { showApplyEntry } from '@/lib/kyb/applicant-journey';

const navLinkStyle = (active: boolean): React.CSSProperties => ({
  // Narrower between 1024 and 1280px, where the full menu is tight. Taller in the
  // phone menu, where each entry is a touch target (the nav sets the variable).
  padding: 'var(--nav-link-pad-y, 6px) clamp(10px, 1.4vw, 18px)',
  borderRadius: '50px',
  fontSize: '13px',
  fontWeight: active ? 600 : 500,
  fontFamily: "'Inter', sans-serif",
  color: active ? '#1B3A6B' : '#6B7280',
  textDecoration: 'none',
  letterSpacing: '0.01em',
  transition: 'background 0.2s',
  backgroundColor: active ? 'rgba(27,58,107,0.08)' : 'transparent',
  whiteSpace: 'nowrap' as const,
});

export function Header() {
  const { isConnected } = useAccount();
  const pathname = usePathname();
  const [showSyndicateInfo, setShowSyndicateInfo] = useState(false);
  // Phone only: the menu is a list behind a button, not a strip cut at the edge.
  const [menuOpen, setMenuOpen] = useState(false);
  const { activeRole } = useActiveRole();
  const emailSession = useEmailSession();
  const linkedWallet = useLinkedWalletAccess();
  // A wallet linked to an admin account counts as one here too (the Safe signers).
  const isAppAdmin = emailSession.isAppAdmin || linkedWallet.isAppAdmin;
  const canOperateKyb = emailSession.canOperateKyb || linkedWallet.canOperateKyb;
  const cedant = useCedantStatus();
  const access = useProtocolAccess();

  // On-chain role resolution (ProtocolRoles/ComplianceRegistry)
  const { role: baseRole } = useWalletRole();
  // Il ruolo effettivo è l'override manuale (se impostato) oppure il ruolo base
  const role = activeRole ?? baseRole;

  // ─── Visibilità voci di menu ────────────────────────────────────────────────
  const showSyndicates        = role === 'syndicate' || role === 'admin' || isAppAdmin;
  const showSyndicateDashboard = role === 'syndicate' || role === 'admin' || isAppAdmin;
  const showMyCompany         = role === 'insurance' || role === 'admin' || isAppAdmin;
  // Apply is the ONBOARDING entry: not for an approved LP or a wallet that holds a
  // role — asking an approved investor to "apply" again is a defect the owner
  // reported — but always there while an application has a step left to take.
  const isApprovedLp          = access.status === 'onchain' && access.isCompliantLP;
  const { pending }           = useApplicantApplications();
  const showApply             = showApplyEntry({ isAppAdmin, isApprovedLp, isConnected, role, hasPending: pending.length > 0 });
  // Portfolio (positions + withdraw) replaces the standalone Redeem entry.
  const showPortfolio         = isConnected;
  const showAdmin             = role === 'admin' || isAppAdmin || canOperateKyb;
  // Pilot is a Base Sepolia testnet ops hub (MockUSDC faucet + onboarding
  // diagnostic). ADMIN-ONLY in the nav: hidden from every other role (incl. KYC
  // operators) and from disconnected/logged-out visitors. The route stays public
  // so onboarding deep-links still resolve for invited pilot participants.
  const showPilot             = role === 'admin' || isAppAdmin;

  // ─── Active link helpers ────────────────────────────────────────────────────
  const isVaultsActive = pathname === '/app';
  const isGuideActive = (pathname?.startsWith('/app/start') || pathname?.startsWith('/app/contact')) ?? false;
  const isSyndicatesActive = pathname === '/app/syndicates';
  const isDashboardActive = pathname?.startsWith('/app/syndicates/dashboard') ?? false;
  // The strategy desk (S-1..S-4): /app/syndicate, not the directory at /app/syndicates.
  const isSyndicateDeskActive = (pathname === '/app/syndicate' || pathname?.startsWith('/app/syndicate/')) ?? false;
  const isMyCompanyActive = pathname?.startsWith('/app/my-company') ?? false;
  const isApplyActive = pathname?.startsWith('/app/apply') ?? false;
  const isAdminActive = pathname?.startsWith('/app/admin') ?? false;
  const isPilotActive = pathname?.startsWith('/app/pilot') ?? false;
  const isBorrowActive = pathname?.startsWith('/app/borrow') ?? false;
  const isMultiplyActive = pathname?.startsWith('/app/multiply') ?? false;
  const isPortfolioActive = pathname?.startsWith('/app/portfolio') ?? false;
  const isTransparencyActive = pathname?.startsWith('/app/transparency') ?? false;
  const isClaimsActive = pathname?.startsWith('/app/claims') ?? false;
  const isCedantActive = pathname?.startsWith('/app/cedant') ?? false;
  const showCedant = cedant.state === 'present';
  // The page the visitor is on, named on the phone Menu button.
  const currentSection =
    (isVaultsActive && 'Market') ||
    (isGuideActive && 'Get started') ||
    (isPortfolioActive && 'Portfolio') ||
    (isClaimsActive && 'Claims') ||
    (isBorrowActive && 'Borrow') ||
    (isMultiplyActive && 'Multiply') ||
    (isTransparencyActive && 'Transparency') ||
    (isCedantActive && 'Cedant') ||
    ((isSyndicatesActive || isDashboardActive) && 'Syndicates') ||
    (isMyCompanyActive && 'My Company') ||
    (isApplyActive && 'Apply') ||
    (isAdminActive && 'Admin') ||
    (isPilotActive && 'Testnet') ||
    '';

  return (
    <header
      className="glass-header sticky top-0 z-50"
    >
      {/* flex-wrap is for narrow screens (the nav strip drops to its own row);
          desktop must stay a single fixed-height row, otherwise the pill
          wraps under the logo and overlaps the page content. Below 1024px the
          menu and the account controls do not fit on one row. */}
      <div
        className="mx-auto flex flex-wrap items-center justify-between px-4 sm:px-8 lg:h-20 lg:flex-nowrap"
        style={{ maxWidth: '1280px' }}
      >
        {/* Logo */}
        <Link href="/" aria-label="NextBlock home" className="flex items-center" style={{ textDecoration: 'none' }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/assets/logo-black.svg"
            alt="NextBlock"
            className="h-20 w-auto lg:h-40"
          />
        </Link>

        {/* Phone only: the button that opens the menu. It takes the row the nav
            takes on a tablet, so the account controls stay beside the logo. */}
        <button
          type="button"
          className="glass-nav order-3 -mx-1 mb-2 flex w-full items-center justify-between focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1B3A6B] md:hidden"
          style={{ padding: '10px 18px', fontFamily: "'Inter', sans-serif", fontSize: '13px', fontWeight: 600, color: '#1B3A6B' }}
          aria-expanded={menuOpen}
          aria-controls="app-nav"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span>{menuOpen ? 'Close menu' : 'Menu'}</span>
          {!menuOpen && currentSection && (
            <span style={{ fontWeight: 500, color: '#6B7280' }}>{currentSection}</span>
          )}
        </button>

        {/* Nav pill — centered on desktop; on a phone, a list opened by the Menu
            button (the links are role-aware, so we reuse the SAME element instead
            of duplicating the gating logic in a separate mobile menu). */}
        <nav
          id="app-nav"
          aria-label="Application"
          className={`glass-nav order-3 -mx-1 mb-2 w-full gap-1 ${
            menuOpen ? 'flex' : 'hidden'
          } flex-col items-stretch max-md:rounded-2xl max-md:[--nav-link-pad-y:10px] md:flex md:flex-row md:items-center md:justify-center lg:order-none lg:mx-0 lg:mb-0 lg:w-auto`}
          style={{ padding: '4px 6px' }}
          onClick={(event) => {
            // Following a link closes the phone menu; the Syndicates info toggle does not.
            if ((event.target as HTMLElement).closest('a')) setMenuOpen(false);
          }}
        >
          {/* Market — the vault marketplace, always visible */}
          <Link
            href="/app"
            style={navLinkStyle(isVaultsActive)}
            className="hover:bg-black/5"
          >
            Market
          </Link>

          {/* The per-role guide, always visible */}
          <Link
            href="/app/start"
            style={navLinkStyle(isGuideActive)}
            className="hover:bg-black/5"
          >
            Get started
          </Link>

          {/* Portfolio — own positions + withdrawals (absorbs the old Redeem) */}
          {showPortfolio && (
            <Link
              href="/app/portfolio"
              style={navLinkStyle(isPortfolioActive)}
              className="hover:bg-black/5"
            >
              Portfolio
            </Link>
          )}

          {/* Claims control room — sempre visibile (coda read-only; azioni gated nel panel) */}
          <Link
            href="/app/claims"
            style={navLinkStyle(isClaimsActive)}
            className="hover:bg-black/5"
          >
            Claims
          </Link>

          {/* Borrow against nbRV collateral — sempre visibile */}
          <Link
            href="/app/borrow"
            style={navLinkStyle(isBorrowActive)}
            className="hover:bg-black/5"
          >
            Borrow
          </Link>

          {/* Multiply: the leveraged position on a vault */}
          <Link
            href="/app/multiply"
            style={navLinkStyle(isMultiplyActive)}
            className="hover:bg-black/5"
          >
            Multiply
          </Link>

          {/* Transparency — protocol-wide state: every deployed vault, global
              performance, allocation and reserves. Read-only by design. */}
          <Link
            href="/app/transparency"
            style={navLinkStyle(isTransparencyActive)}
            className="hover:bg-black/5"
          >
            Transparency
          </Link>

          {/* Cedant dashboard — visibile solo quando il wallet collegato è un cedant approvato/in onboarding */}
          {showCedant && (
            <Link
              href="/app/cedant/dashboard"
              style={navLinkStyle(isCedantActive)}
              className="hover:bg-black/5"
            >
              Cedant
            </Link>
          )}

          {/* Syndicates — solo per Syndicate e Admin */}
          {showSyndicates && (
            <div style={{ position: 'relative' }}>
              <div
                style={{
                  display: 'flex', alignItems: 'center', gap: '4px',
                  padding: '6px 10px 6px 18px',
                  borderRadius: '50px',
                  backgroundColor: isSyndicatesActive ? 'rgba(27,58,107,0.08)' : 'transparent',
                  transition: 'background 0.2s',
                }}
              >
                <Link
                  href="/app/syndicates"
                  style={{
                    fontSize: '13px',
                    fontWeight: isSyndicatesActive ? 600 : 500,
                    fontFamily: "'Inter', sans-serif",
                    color: isSyndicatesActive ? '#1B3A6B' : '#6B7280',
                    textDecoration: 'none',
                    letterSpacing: '0.01em',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Syndicates
                </Link>
                <button
                  onClick={() => setShowSyndicateInfo(!showSyndicateInfo)}
                  style={{
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                    width: '16px', height: '16px', borderRadius: '50%',
                    border: '1.5px solid #9CA3AF', backgroundColor: 'transparent',
                    color: '#9CA3AF', fontSize: '10px', fontWeight: 700,
                    cursor: 'pointer', padding: 0, lineHeight: 1, flexShrink: 0,
                    transition: 'border-color 0.2s, color 0.2s',
                  }}
                  onMouseEnter={e => {
                    (e.currentTarget as HTMLButtonElement).style.borderColor = '#1B3A6B';
                    (e.currentTarget as HTMLButtonElement).style.color = '#1B3A6B';
                  }}
                  onMouseLeave={e => {
                    (e.currentTarget as HTMLButtonElement).style.borderColor = '#9CA3AF';
                    (e.currentTarget as HTMLButtonElement).style.color = '#9CA3AF';
                  }}
                  aria-label="What is a Syndicate?"
                >
                  i
                </button>
              </div>

              {/* Info popup */}
              {showSyndicateInfo && (
                <>
                  <div
                    style={{ position: 'fixed', inset: 0, zIndex: 998 }}
                    onClick={() => setShowSyndicateInfo(false)}
                  />
                  <div className="glass-panel" style={{ position: 'absolute', top: 'calc(100% + 16px)', left: '50%', transform: 'translateX(-50%)', zIndex: 999, padding: '22px 26px', width: 'min(360px, calc(100vw - 24px))' }}>
                    <div style={{ position: 'absolute', top: '-7px', left: '50%', transform: 'translateX(-50%) rotate(45deg)', width: '12px', height: '12px', backgroundColor: '#FFFFFF', border: '1px solid #E8E4DC', borderBottom: 'none', borderRight: 'none' }} />
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '14px' }}>
                      <h4 style={{ fontFamily: '"Playfair Display", Georgia, serif', fontSize: '17px', fontWeight: 700, color: '#1B3A6B', margin: 0, lineHeight: 1.3 }}>
                        What is a Syndicate?
                      </h4>
                      <button onClick={() => setShowSyndicateInfo(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9CA3AF', fontSize: '18px', padding: '0 0 0 10px', lineHeight: 1, flexShrink: 0 }}>×</button>
                    </div>
                    <p style={{ fontSize: '13px', color: '#374151', lineHeight: '1.65', margin: '0 0 12px' }}>
                      On NextBlock, a <strong>Syndicate</strong> is the underwriting manager of a vault. It selects and prices the reinsurance portfolios the vault backs. The Reinsurer brings the risk; Liquidity Providers bring the capital.
                    </p>
                    <ul style={{ fontSize: '13px', color: '#374151', lineHeight: '1.75', margin: '0 0 16px', paddingLeft: '18px' }}>
                      <li>Deploys an <strong>ERC-4626 vault</strong> with a defined underwriting strategy</li>
                      <li>Reviews and approves <strong>ceded reinsurance portfolios</strong></li>
                      <li>Sets <strong>risk parameters</strong>: buffer ratio, fees, verification paths</li>
                      <li>Attracts <strong>USDC liquidity</strong> from whitelisted Liquidity Providers</li>
                    </ul>
                    <div style={{ backgroundColor: '#F0F4FF', borderRadius: '8px', padding: '10px 14px', marginBottom: '16px', fontSize: '12px', color: '#1D4ED8', lineHeight: '1.6' }}>
                      <strong>KYC required.</strong> Only entities holding the on-chain UNDERWRITING_CURATOR_ROLE (granted after identity and regulatory verification) may operate as Syndicates.
                    </div>
                    <div style={{ borderTop: '1px solid #F0EDE8', paddingTop: '12px', display: 'flex', justifyContent: 'flex-end' }}>
                      <Link href="/app/syndicates" onClick={() => setShowSyndicateInfo(false)} style={{ fontSize: '12px', fontWeight: 600, color: '#1B3A6B', textDecoration: 'none' }}>
                        View all Syndicates
                      </Link>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Syndicate strategy desk — for Syndicate and Admin */}
          {showSyndicateDashboard && (
            <Link
              href="/app/syndicate"
              style={navLinkStyle(isSyndicateDeskActive)}
              className="hover:bg-black/5"
            >
              Syndicate
            </Link>
          )}

          {/* My Dashboard — solo per Syndicate e Admin */}
          {showSyndicateDashboard && (
            <Link
              href="/app/syndicates/dashboard"
              style={navLinkStyle(isDashboardActive)}
              className="hover:bg-black/5"
            >
              My Dashboard
            </Link>
          )}

          {/* My Company — solo per Insurance Company e Admin */}
          {showMyCompany && (
            <Link
              href="/app/my-company"
              style={navLinkStyle(isMyCompanyActive)}
              className="hover:bg-black/5"
            >
              My Company
            </Link>
          )}

          {/* Apply — solo per non connessi o investor */}
          {showApply && (
            <Link
              href="/app/apply"
              style={navLinkStyle(isApplyActive)}
              className="hover:bg-black/5"
            >
              Apply
              {pending.length > 0 && (
                <span
                  aria-label="one step left"
                  style={{ display: 'inline-block', width: 7, height: 7, borderRadius: 4, background: '#DC2626', marginLeft: 5, verticalAlign: 'middle' }}
                />
              )}
            </Link>
          )}

          {/* Admin — solo per Admin */}
          {showAdmin && (
            <Link
              href="/app/admin"
              style={navLinkStyle(isAdminActive)}
              className="hover:bg-black/5"
            >
              Admin
            </Link>
          )}

          {/* Testnet ops hub (ex-"Pilot") — operator cluster only. Base Sepolia
              faucet + onboarding diagnostic; not institutional-facing. */}
          {showPilot && (
            <Link
              href="/app/pilot"
              style={navLinkStyle(isPilotActive)}
              className="hover:bg-black/5"
            >
              Testnet
            </Link>
          )}
        </nav>

        {/* Wallet */}
        <div className="flex items-center gap-3">
          <EmailAuthControls />
          {isConnected && <NotificationBell showOperatorAlerts={showAdmin} />}
          <WalletRoleIndicator />
          <div className="whitespace-nowrap">
            <WalletButton />
          </div>
        </div>
      </div>
    </header>
  );
}
