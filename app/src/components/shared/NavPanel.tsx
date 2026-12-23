'use client';

import type { MouseEvent } from 'react';
import Link from 'next/link';
import {
  ArrowRight, BookOpen, CalendarClock, CircleHelp, ClipboardCheck, Coins, FileCheck, FileText, HandCoins, Landmark, Layers, ListChecks,
  LogOut, PiggyBank, Plus, Receipt, Route, Shapes, ShieldCheck, SlidersHorizontal, Tags, TriangleAlert, Wallet, Wrench, type LucideIcon,
} from 'lucide-react';
import { AREA_HINTS, AREA_LABELS, type Area, type MenuChild, type MenuGroup, type MenuIcon } from '@/lib/nav/areas';

const ICONS: Record<MenuIcon, LucideIcon> = {
  positions: Wallet, exits: CalendarClock, lend: PiggyBank, borrow: HandCoins, statements: FileText, access: ShieldCheck, vaults: Layers, claims: FileCheck,
  proofs: ShieldCheck, labels: Tags, how: Route, faq: CircleHelp, docs: BookOpen, risks: TriangleAlert, redemptions: LogOut, fees: Receipt,
  review: ClipboardCheck, decided: ListChecks, new: Plus, strategies: Shapes, investor: Coins, syndicate: SlidersHorizontal, reinsurer: Landmark,
  operator: Wrench,
};

function Entry({ icon, label, hint }: { icon: MenuIcon; label: string; hint: string }) {
  const Icon = ICONS[icon];
  return (
    <>
      <Icon size={22} strokeWidth={1.5} aria-hidden="true" />
      <span>
        <span className="nb-navpanel__title">{label}</span>
        <span className="nb-navpanel__hint">{hint}</span>
      </span>
    </>
  );
}

/**
 * The panel under an entry of the menu: a white frame with either picture cards or columns
 * of links. Its links are always in the page; the header decides when it is shown.
 */
export function NavPanel({
  id,
  groups,
  pathname,
  onPick,
}: {
  id: string;
  groups: readonly MenuGroup[];
  pathname: string;
  onPick: (child: MenuChild) => (event: MouseEvent) => void;
}) {
  const cards = groups[0].items.every((item) => item.image);
  return (
    <div id={id} className="nb-navpanel">
      <div className="nb-navpanel__frame" data-cards={cards}>
        {cards
          ? groups[0].items.map((item) => (
              <Link key={item.href} href={item.href} className="nb-navcard" onClick={onPick(item)}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={item.image} alt="" loading="lazy" width={340} height={220} />
                <span className="nb-navcard__text">
                  <span className="nb-navcard__title">{item.label}</span>
                  <span className="nb-navcard__hint">{item.hint}</span>
                  <span className="nb-navcard__action">
                    {item.action}
                    <ArrowRight size={18} strokeWidth={1.5} aria-hidden="true" />
                  </span>
                </span>
              </Link>
            ))
          : groups.map((group, index) => (
              <div key={group.title ?? index} className="nb-navcol">
                {group.title && <p>{group.title}</p>}
                <ul>
                  {group.items.map((item) => (
                    <li key={item.href}>
                      {item.external ? (
                        <a href={item.href} className="nb-navpanel__item" onClick={onPick(item)}>
                          <Entry icon={item.icon ?? 'docs'} label={item.label} hint={item.hint} />
                        </a>
                      ) : (
                        <Link href={item.href} className="nb-navpanel__item" aria-current={item.href === pathname ? 'page' : undefined} onClick={onPick(item)}>
                          <Entry icon={item.icon ?? 'docs'} label={item.label} hint={item.hint} />
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
      </div>
    </div>
  );
}

/** The panel of the area selector: only the workspaces this wallet holds. */
export function AreaPanel({
  id,
  areas,
  current,
  console: showConsole,
  onChoose,
  onConsole,
}: {
  id: string;
  areas: readonly Area[];
  current: Area | null;
  console: boolean;
  onChoose: (area: Area) => void;
  onConsole: () => void;
}) {
  return (
    <div id={id} className="nb-navpanel">
      <div className="nb-navpanel__frame" data-cards={false}>
        <div className="nb-navcol">
          <ul>
            {areas.map((area) => (
              <li key={area}>
                <button type="button" className="nb-navpanel__item" aria-current={area === current ? 'true' : undefined} onClick={() => onChoose(area)}>
                  <Entry icon={area} label={AREA_LABELS[area]} hint={AREA_HINTS[area]} />
                </button>
              </li>
            ))}
            {showConsole && (
              <li>
                <Link href="/app/admin" className="nb-navpanel__item" aria-current={current === null ? 'true' : undefined} onClick={onConsole}>
                  <Entry icon="operator" label="Operator console" hint="Access, terms and system state" />
                </Link>
              </li>
            )}
          </ul>
        </div>
      </div>
    </div>
  );
}
