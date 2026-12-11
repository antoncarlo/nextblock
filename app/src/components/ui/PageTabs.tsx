'use client';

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
 * be linked to and survives a reload.
 */
export function PageTabs({ tabs, param = 'tab' }: { tabs: readonly PageTab[]; param?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const selected = useSelectedTab(tabs, param);

  const select = (id: string) => {
    const next = new URLSearchParams(params.toString());
    next.set(param, id);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };

  return (
    <div role="tablist" className="flex gap-6 overflow-x-auto border-b" style={{ borderColor: 'rgba(15,18,24,0.08)' }}>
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
  );
}
