'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useAccount } from 'wagmi';
import { ChevronDown, Menu, X } from 'lucide-react';
import { AreaPanel, NavPanel } from './NavPanel';
import { WalletButton } from './WalletButton';
import { useActiveRole, type AppRole } from './WalletRoleIndicator';
import { EmailAuthControls } from './EmailAuthControls';
import { NotificationBell } from '@/components/notifications/NotificationBell';
import { useSignIn } from '@/components/nb/SignIn';
import { useEmailSession } from '@/hooks/useEmailSession';
import { useLinkedWalletAccess } from '@/hooks/useLinkedWalletAccess';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { AREA_HOME, AREA_LABELS, areaForPath, availableAreas, isActive, menuFor, type Area, type MenuChild, type MenuItem } from '@/lib/nav/areas';

/** The key of the area selector among the panels. */
const AREA_PANEL = 'area';

/** A section may still be reading its figures when its page opens: wait for it, then go to it. */
function scrollWhenReady(id: string, tries = 40) {
  const target = document.getElementById(id);
  if (target) {
    target.scrollIntoView({ block: 'start' });
    // The section may already be on screen: mark it for a moment so the click is seen to land.
    const card = (target.closest('.nb-card') as HTMLElement | null) ?? target;
    card.classList.remove('nb-flash');
    void card.offsetWidth;
    card.classList.add('nb-flash');
    setTimeout(() => card.classList.remove('nb-flash'), 1800);
  }
  else if (tries > 0) setTimeout(() => scrollWhenReady(id, tries - 1), 100);
}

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
    // The compact header is 16px shorter, and the browser moves the page by as much to keep its
    // place. With one threshold that move crosses it back, and the page shakes without end.
    const onScroll = () => setCompact((now) => (now ? window.scrollY > 4 : window.scrollY > 24));
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // A panel closes on Escape, giving the focus back to its entry, and on a press outside.
  useEffect(() => {
    if (!panel) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const group = document.querySelector<HTMLElement>('.nb-navgroup[data-open="true"]');
      if (group?.contains(document.activeElement)) group.querySelector('button')?.focus();
      setPanel(null);
    };
    const onPress = (event: PointerEvent) => {
      if (!(event.target as HTMLElement).closest('.nb-navgroup')) setPanel(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPress);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPress);
    };
  }, [panel]);

  // On a wide screen a mouse opens the panels by passing over them, and the next one takes
  // the place of the open one. Leaving gives a moment to come back. Touch and keyboard press.
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hovering = useRef(false);
  useEffect(() => () => clearTimeout(closing.current), []);
  const isWide = () => window.matchMedia('(min-width: 1024px)').matches;
  const hover = (key: string | null) => ({
    onPointerEnter: (event: React.PointerEvent) => {
      if (event.pointerType !== 'mouse' || !isWide()) return;
      clearTimeout(closing.current);
      hovering.current = key !== null;
      setPanel(key);
    },
    onPointerLeave: (event: React.PointerEvent) => {
      if (event.pointerType !== 'mouse' || !isWide()) return;
      hovering.current = false;
      clearTimeout(closing.current);
      closing.current = setTimeout(() => setPanel(null), 180);
    },
    onBlur: (event: React.FocusEvent) => {
      // In the phone list an open entry stays open until another is pressed: closing it as the
      // focus leaves would move the list under the finger, and the press would land elsewhere.
      if (!isWide()) return;
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setPanel((open) => (open === key ? null : open));
    },
  });

  const closeAll = () => {
    setPanel(null);
    setMenuOpen(false);
  };

  /** Opens the page of an entry. Portfolio belongs to a wallet: without one, the way in comes first. */
  const openEntry = (item: MenuItem) => {
    closeAll();
    if (item.external) window.location.assign(item.href);
    else if (item.href === '/app/portfolio' && !isConnected) openSignIn();
    else router.push(item.href);
  };

  const press = (item: MenuItem) => (event: React.MouseEvent) => {
    // detail is 0 when the press comes from the keyboard.
    if (hovering.current && event.detail > 0) openEntry(item);
    else setPanel(panel === item.href ? null : item.href);
  };

  const pick = (child: MenuChild) => (event: React.MouseEvent) => {
    closeAll();
    if (child.wallet && !isConnected) {
      event.preventDefault();
      openSignIn();
      return;
    }
    const id = child.href.split('#')[1];
    if (id) scrollWhenReady(id);
  };

  const chooseArea = (next: Area) => {
    closeAll();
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
          data-any={panel !== null && panel !== AREA_PANEL}
        >
          {menu.map((item) => {
            const active = !onConsole && isActive(item, pathname);
            if (item.groups) {
              const open = panel === item.href;
              const panelId = `nav-panel-${item.label.toLowerCase()}`;
              return (
                <div key={item.href} className="nb-navgroup" data-open={open} data-near={item.groups.length === 1 && !item.groups[0].items[0].image} {...hover(item.href)}>
                  <button
                    type="button"
                    className="nb-navgroup__button"
                    aria-expanded={open}
                    aria-controls={panelId}
                    data-current={active}
                    onClick={press(item)}
                  >
                    {item.label}
                    <span className="nb-navgroup__plus" aria-hidden="true" />
                  </button>
                  <NavPanel id={panelId} groups={item.groups} onPick={pick} pathname={pathname} />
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
                onPointerEnter={hover(null).onPointerEnter}
                onClick={(event) => {
                  closeAll();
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
            <div className="nb-navgroup nb-area" data-open={panel === AREA_PANEL} data-near="true" {...hover(AREA_PANEL)}>
              <button
                type="button"
                className="nb-area__button"
                aria-label={`Workspace: ${onConsole ? 'Operator' : AREA_LABELS[area]}`}
                aria-expanded={panel === AREA_PANEL}
                aria-controls="nav-panel-area"
                onClick={(event) => {
                  if (hovering.current && event.detail > 0) return;
                  setPanel(panel === AREA_PANEL ? null : AREA_PANEL);
                }}
              >
                {onConsole ? 'Operator' : AREA_LABELS[area]}
                <ChevronDown size={16} aria-hidden="true" />
              </button>
              <AreaPanel id="nav-panel-area" areas={areas} current={onConsole ? null : area} console={showConsole} onChoose={chooseArea} onConsole={closeAll} />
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
