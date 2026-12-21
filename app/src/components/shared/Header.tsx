'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useAccount } from 'wagmi';
import { ArrowRight, ChevronDown, Menu, X } from 'lucide-react';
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
  /** The menu entry whose panel is open, by its href. */
  const [panel, setPanel] = useState<string | null>(null);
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

  // A panel closes on Escape and on a press anywhere outside the menu.
  useEffect(() => {
    if (!panel) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPanel(null);
    };
    const onPress = (event: MouseEvent) => {
      if (!(event.target as HTMLElement).closest('.nb-navgroup')) setPanel(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onPress);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onPress);
    };
  }, [panel]);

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
          <img src="/nb/wordmark.svg" alt="NextBlock" width={170} height={24} className="nb-wordmark__full" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/nb/mark.svg" alt="" width={26} height={26} className="nb-wordmark__mark" />
        </Link>

        <nav
          id="app-nav"
          aria-label="Application"
          className="nb-nav"
          data-open={menuOpen}
          onClick={(event) => {
            if ((event.target as HTMLElement).closest('a')) {
              setMenuOpen(false);
              setPanel(null);
            }
          }}
        >
          {menu.map((item) => {
            const active = !onConsole && isActive(item, pathname);
            if (item.children) {
              const open = panel === item.href;
              const panelId = `nav-panel-${item.label.toLowerCase()}`;
              return (
                <div key={item.href} className="nb-navgroup">
                  <button
                    type="button"
                    className="nb-navgroup__button"
                    aria-expanded={open}
                    aria-controls={panelId}
                    data-current={active}
                    onClick={() => setPanel(open ? null : item.href)}
                  >
                    {item.label}
                    <ChevronDown size={15} aria-hidden="true" />
                  </button>
                  <div id={panelId} className="nb-navpanel" hidden={!open}>
                    <ul className="nb-navpanel__list">
                      {item.children.map((child) => (
                        <li key={child.href}>
                          <Link
                            href={child.href}
                            className="nb-navpanel__item"
                            onClick={(event) => {
                              // Positions belong to a wallet: without one, the way in comes first.
                              if (child.href === '/app/portfolio' && !isConnected) {
                                event.preventDefault();
                                setPanel(null);
                                setMenuOpen(false);
                                openSignIn();
                              }
                            }}
                          >
                            <span className="nb-navpanel__title">{child.label}</span>
                            <span className="nb-navpanel__hint">{child.hint}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                    {item.overview && (
                      <Link href={item.href} className="nb-navpanel__all">
                        {item.overview}
                        <ArrowRight size={15} aria-hidden="true" />
                      </Link>
                    )}
                  </div>
                </div>
              );
            }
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
