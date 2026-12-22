'use client';

import { useEffect, useRef, useState } from 'react';
import type { FocusEvent, MouseEvent, PointerEvent } from 'react';
import {
  Activity,
  ArrowRight,
  BookA,
  BookOpen,
  Building2,
  BarChart3,
  CircleHelp,
  Cpu,
  Eye,
  Info,
  Layers,
  Mail,
  Newspaper,
  Route,
  Scale,
  ShieldCheck,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { SITE_NAV, type SiteIcon } from '@/lib/site/nav';
import { SiteLink } from './SiteLink';
import type { SiteSection } from '@/lib/site/pages';

const ICONS: Record<SiteIcon, LucideIcon> = {
  route: Route,
  layers: Layers,
  cpu: Cpu,
  activity: Activity,
  eye: Eye,
  shield: ShieldCheck,
  book: BookOpen,
  scale: Scale,
  chart: BarChart3,
  news: Newspaper,
  help: CircleHelp,
  glossary: BookA,
  building: Building2,
  mail: Mail,
  alert: TriangleAlert,
  info: Info,
};

/** How long a panel stays after the mouse has left it, in milliseconds. */
const CLOSE_DELAY = 180;

/**
 * Header of the public site: wordmark on the left, the four menu entries in the centre of the
 * page, the two actions on the right. A panel opens on hover, on click and from the keyboard,
 * and the next one replaces it without closing. The links are in the HTML whether or not
 * scripts run. On a phone the same four entries open as a full screen sheet.
 * Author: Anton Carlo Santoro
 */
export function SiteHeader({ current, path }: { current: SiteSection | null; path: string }) {
  const [open, setOpen] = useState<SiteSection | null>(null);
  const [sheet, setSheet] = useState(false);
  const [scripted, setScripted] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  const over = useRef<SiteSection | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    // Without scripts the panels open on hover and focus alone (CSS); with scripts this takes over.
    const frame = window.requestAnimationFrame(() => setScripted(true));
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    if (!open && !sheet) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (open) {
        const item = navRef.current?.querySelector<HTMLElement>(`[data-entry="${open}"]`);
        const hadFocus = item?.contains(document.activeElement) ?? false;
        setOpen(null);
        if (hadFocus) item?.querySelector('button')?.focus();
      }
      if (sheet) {
        setSheet(false);
        menuRef.current?.focus();
      }
    };
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (open && !navRef.current?.contains(event.target as Node)) setOpen(null);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, sheet]);

  const show = (id: SiteSection | null) => {
    window.clearTimeout(timer.current);
    setOpen(id);
  };

  const onEnter = (event: PointerEvent, id: SiteSection) => {
    if (event.pointerType !== 'mouse') return;
    over.current = id;
    show(id);
  };

  const onLeave = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    over.current = null;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(null), CLOSE_DELAY);
  };

  const onToggle = (event: MouseEvent, id: SiteSection) => {
    // A mouse click on an entry the pointer already opened must not close it again.
    if (over.current === id && event.detail) return;
    show(open === id ? null : id);
  };

  const onBlur = (event: FocusEvent<HTMLLIElement>, id: SiteSection) => {
    const next = event.relatedTarget as Node | null;
    if (next && !event.currentTarget.contains(next) && open === id) show(null);
  };

  const close = () => {
    show(null);
    setSheet(false);
  };

  return (
    <header className="hd">
      <div className="wrap">
        <SiteLink className="brand" href="/" aria-label="NextBlock, home">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/nb/wordmark.svg" alt="NextBlock" width={141} height={20} />
        </SiteLink>
        <nav ref={navRef} className={`nav${scripted ? ' js' : ''}${open ? ' any' : ''}`} aria-label="Main">
          <ul>
            {SITE_NAV.map((entry) => (
              <li
                key={entry.id}
                data-entry={entry.id}
                className={`ni${current === entry.id ? ' cur' : ''}${open === entry.id ? ' open' : ''}`}
                onPointerEnter={(event) => onEnter(event, entry.id)}
                onPointerLeave={onLeave}
                onBlur={(event) => onBlur(event, entry.id)}
              >
                <button
                  type="button"
                  aria-expanded={open === entry.id}
                  aria-controls={`m-${entry.id}`}
                  onClick={(event) => onToggle(event, entry.id)}
                >
                  {entry.label}
                </button>
                <div className="mega" id={`m-${entry.id}`}>
                  {entry.cards ? (
                    <div className="mg cards">
                      {entry.cards.map((card) => (
                        <SiteLink key={card.href} href={card.href} onClick={close} aria-current={path === card.href ? 'page' : undefined}>
                          <picture>
                            <source type="image/avif" srcSet={`/site/img/${card.image}-640.avif`} />
                            <img src={`/site/img/${card.image}-640.webp`} alt="" loading="lazy" decoding="async" />
                          </picture>
                          <span className="tx">
                            <b>{card.label}</b>
                            <span>{card.hint}</span>
                            <i>
                              Learn more
                              <ArrowRight size={18} strokeWidth={1.5} aria-hidden="true" />
                            </i>
                          </span>
                        </SiteLink>
                      ))}
                    </div>
                  ) : (
                    <div className="mg">
                      {entry.groups?.map((group) => (
                        <div className="gp" key={group.heading}>
                          <p>{group.heading}</p>
                          <ul>
                            {group.links.map((link) => {
                              const Icon = ICONS[link.icon];
                              return (
                                <li key={link.href}>
                                  <SiteLink href={link.href} onClick={close} aria-current={path === link.href ? 'page' : undefined}>
                                    <Icon size={22} strokeWidth={1.5} aria-hidden="true" />
                                    <span>
                                      <b>{link.label}</b>
                                      <span>{link.hint}</span>
                                    </span>
                                  </SiteLink>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </nav>
        <div className="acts">
          <SiteLink className="btn t" href="/app">
            Open app
          </SiteLink>
          <SiteLink className="btn w" href="/app/apply">
            Request access
          </SiteLink>
          <button
            ref={menuRef}
            type="button"
            className="menu"
            aria-label={sheet ? 'Close menu' : 'Open menu'}
            aria-expanded={sheet}
            aria-controls="sheet"
            onClick={() => setSheet((value) => !value)}
          >
            <span className="m" style={{ lineHeight: 0 }}>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                <path d="M3 7h14M3 13h14" />
              </svg>
            </span>
            <svg className="x" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M5 5l10 10M15 5L5 15" />
            </svg>
          </button>
        </div>
      </div>
      <nav className="sheet" id="sheet" aria-label="Menu" hidden={!sheet}>
        {SITE_NAV.map((entry) => (
          <details key={entry.id} name="site">
            <summary>
              {entry.label}
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </summary>
            <ul>
              {(entry.cards ?? entry.groups?.flatMap((group) => group.links) ?? []).map((link) => (
                <li key={link.href}>
                  <SiteLink href={link.href} onClick={close} aria-current={path === link.href ? 'page' : undefined}>
                    {link.label}
                  </SiteLink>
                </li>
              ))}
            </ul>
          </details>
        ))}
        <SiteLink className="btn o" href="/app" onClick={close}>
          Open app
        </SiteLink>
      </nav>
    </header>
  );
}
