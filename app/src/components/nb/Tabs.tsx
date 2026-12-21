'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

export interface NbTab {
  id: string;
  label: string;
}

/** The selected tab, from the address. The first one when none, or an unknown one, is named. */
export function useNbTab(tabs: readonly NbTab[], param = 'tab'): string {
  const asked = useSearchParams().get(param);
  return tabs.some((tab) => tab.id === asked) ? (asked as string) : tabs[0]?.id ?? '';
}

/**
 * The tabs under a page header. The selection lives in the address (?tab=), so a tab can be
 * linked to and survives a reload. One gold line marks it and slides to the next one.
 */
export function Tabs({ tabs, param = 'tab', label }: { tabs: readonly NbTab[]; param?: string; label: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const selected = useNbTab(tabs, param);
  const rowRef = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState<{ left: number; width: number } | null>(null);

  useEffect(() => {
    const measure = () => {
      const tab = rowRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
      if (tab) setLine({ left: tab.offsetLeft, width: tab.offsetWidth });
    };
    measure();
    window.addEventListener('resize', measure);
    document.fonts?.ready.then(measure).catch(() => {});
    return () => window.removeEventListener('resize', measure);
  }, [selected]);

  const select = (id: string) => {
    const next = new URLSearchParams(params.toString());
    next.set(param, id);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const at = tabs.findIndex((tab) => tab.id === selected);
    const next = tabs[(at + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    select(next.id);
    rowRef.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
  };

  return (
    <div className="nb-tabs">
      <div className="nb-wrap">
        <div ref={rowRef} role="tablist" aria-label={label} className="nb-tabs__row" onKeyDown={onKeyDown}>
          {tabs.map((tab) => {
            const active = tab.id === selected;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                data-tab={tab.id}
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => select(tab.id)}
              >
                {tab.label}
              </button>
            );
          })}
          {line && (
            <span
              aria-hidden="true"
              className="nb-tabs__indicator"
              style={{ width: line.width, transform: `translateX(${line.left}px)` }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
