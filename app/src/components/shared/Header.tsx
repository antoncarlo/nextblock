'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useAccount } from 'wagmi';
import { ChevronDown, Menu, X } from 'lucide-react';
import { WalletButton } from './WalletButton';
import { useActiveRole, type AppRole } from './WalletRoleIndicator';
import { EmailAuthControls } from './EmailAuthControls';
import { NotificationBell } from '@/components/notifications/NotificationBell';
import { useSignIn } from '@/components/nb/SignIn';
import { useEmailSession } from '@/hooks/useEmailSession';
import { useLinkedWalletAccess } from '@/hooks/useLinkedWalletAccess';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { AREA_HOME, AREA_LABELS, areaForPath, availableAreas, isActive, menuFor, type Area } from '@/lib/nav/areas';

/** The older pages still read the chosen view from this context. */
const AREA_ROLE: Record<Area, AppRole | null> = { investor: null, syndicate: 'syndicate', reinsurer: 'insurance' };

/**
 * The application header: the wordmark, the menu of the current area, then the way in or
 * the wallet. An investor sees four entries. A wallet that holds a Syndicate or Reinsurer
 * role also gets the area selector, which changes the menu and opens that area's overview.
 * The operator console is in no menu: operators reach it from the selector.
 */
export function Header() {
  const { isConnected } = useAccount();
  const pathname = usePathname() ?? '/app';
  const router = useRouter();
  const { openSignIn } = useSignIn();
  const { setActiveRole } = useActiveRole();
  const access = useProtocolAccess();
  const emailSession = useEmailSession();
  const linkedWallet = useLinkedWalletAccess();
  const [menuOpen, setMenuOpen] = useState(false);
  const [areaOpen, setAreaOpen] = useState(false);
  const [compact, setCompact] = useState(false);

  const isAppAdmin = emailSession.isAppAdmin || linkedWallet.isAppAdmin;
  const canOperateKyb = emailSession.canOperateKyb || linkedWallet.canOperateKyb;
  const onChain = access.status === 'onchain';
  const isOperator = (onChain && (access.isOwner || access.isSentinel)) || isAppAdmin;
  const showConsole = isOperator || canOperateKyb;
  const areas = availableAreas({
    syndicate: onChain && (access.isCurator || access.isAllocator),
    reinsurer: onChain && access.isCedant,
    operator: isOperator,
  });

  const onConsole = pathname.startsWith('/app/admin');
  const pathArea = areaForPath(pathname);
  // A workspace menu is shown only to a wallet that holds the role.
  const area: Area = areas.includes(pathArea) ? pathArea : 'investor';
  const menu = menuFor(area);
  const showAreas = areas.length > 1 || showConsole;

  useEffect(() => {
    const onScroll = () => setCompact(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!areaOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAreaOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [areaOpen]);

  const chooseArea = (next: Area) => {
    setAreaOpen(false);
    setActiveRole(AREA_ROLE[next]);
    router.push(AREA_HOME[next]);
  };

  return (
    <header className="nb-header nb-on-navy" data-compact={compact}>
      <div className="nb-wrap nb-header__row">
        <Link href="/" aria-label="NextBlock home" className="nb-wordmark">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/assets/logo-white.svg" alt="NextBlock" width={142} height={142} style={{ left: -3.5, top: -55 }} />
        </Link>

        <nav
          id="app-nav"
          aria-label="Application"
          className="nb-nav"
          data-open={menuOpen}
          onClick={(event) => {
            if ((event.target as HTMLElement).closest('a')) setMenuOpen(false);
          }}
        >
          {menu.map((item) => {
            const active = !onConsole && isActive(item, pathname);
            if (item.external) {
              return (
                <a key={item.href} href={item.href}>
                  {item.label}
                </a>
              );
            }
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                onClick={(event) => {
                  // Portfolio belongs to a wallet: without one, the way in comes first.
                  if (item.href === '/app/portfolio' && !isConnected) {
                    event.preventDefault();
                    openSignIn();
                  }
                }}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="nb-header__end">
          {isConnected && <NotificationBell showOperatorAlerts={showConsole} />}
          {showAreas && (
            <div className="nb-area">
              <button
                type="button"
                className="nb-area__button"
                aria-haspopup="menu"
                aria-expanded={areaOpen}
                onClick={() => setAreaOpen((open) => !open)}
              >
                {onConsole ? 'Operator' : AREA_LABELS[area]}
                <ChevronDown size={16} aria-hidden="true" />
              </button>
              {areaOpen && (
                <>
                  <div style={{ position: 'fixed', inset: 0, zIndex: 55 }} onClick={() => setAreaOpen(false)} />
                  <div role="menu" aria-label="Area" className="nb-menu">
                    {areas.map((entry) => (
                      <button
                        key={entry}
                        type="button"
                        role="menuitemradio"
                        aria-checked={!onConsole && entry === area}
                        onClick={() => chooseArea(entry)}
                      >
                        {AREA_LABELS[entry]}
                      </button>
                    ))}
                    {showConsole && (
                      <Link href="/app/admin" role="menuitemradio" aria-checked={onConsole} onClick={() => setAreaOpen(false)}>
                        Operator console
                      </Link>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
          <EmailAuthControls />
          <WalletButton />
          <button
            type="button"
            className="nb-ondark-icon nb-menu-toggle"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            aria-controls="app-nav"
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
          </button>
        </div>
      </div>
    </header>
  );
}
