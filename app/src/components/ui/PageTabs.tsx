'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

export interface PageTab {
  id: string;
  label: string;
}

/** The selected tab, from the URL. The first tab when none, or an unknown one, is named. */
export function useSelectedTab(tabs: readonly PageTab[], param = 'tab'): string {
  const params = useSearchParams();
  const asked = params.get(param);
  return tabs.some((t) => t.id === asked) ? (asked as string) : tabs[0]?.id ?? '';
}

/**
 * Second-level tabs under a page hero. The selection lives in the URL (?tab=), so a tab can
 * be linked to and survives a reload. On a narrow screen the row scrolls sideways: the
 * selected tab is brought into view, and a fade marks the side where more tabs are hidden.
 */
export function PageTabs({ tabs, param = 'tab' }: { tabs: readonly PageTab[]; param?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const selected = useSelectedTab(tabs, param);
  const rowRef = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });

  const measure = () => {
    const row = rowRef.current;
    if (!row) return;
    const left = row.scrollLeft > 2;
    const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 2;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  };

  // Horizontal only: the page itself is never scrolled to reach the tab.
  useEffect(() => {
    const row = rowRef.current;
    const tab = row?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (row && tab) {
      const target = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
      row.scrollLeft = Math.max(0, target);
    }
    measure();
  }, [selected]);

  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  const select = (id: string) => {
    const next = new URLSearchParams(params.toString());
    next.set(param, id);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };

  // A transparent edge, not a painted one: the glass behind the row shows through.
  const mask =
    more.left || more.right
      ? `linear-gradient(to right, ${more.left ? 'transparent 0, #000 32px' : '#000 0'}, ${more.right ? '#000 calc(100% - 32px), transparent 100%' : '#000 100%'})`
      : undefined;

  return (
    <div className="relative">
      <div
        ref={rowRef}
        role="tablist"
        onScroll={measure}
        className="flex gap-6 overflow-x-auto border-b"
        style={{ borderColor: 'rgba(15,18,24,0.08)', scrollbarWidth: 'none', maskImage: mask, WebkitMaskImage: mask }}
      >
        {tabs.map((t) => {
          const active = t.id === selected;
          return (
            <button
              key={t.id}
              role="tab"
              type="button"
              aria-selected={active}
              onClick={() => select(t.id)}
              className="shrink-0 pb-3 text-sm"
              style={{
                fontWeight: active ? 600 : 500,
                color: active ? '#1B3A6B' : '#6B7280',
                borderBottom: active ? '2px solid #1B3A6B' : '2px solid transparent',
              }}
            >
              {t.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
