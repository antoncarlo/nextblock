'use client';

import { Tabs, useNbTab } from '@/components/nb/Tabs';

export interface PageTab {
  id: string;
  label: string;
}

/** The selected tab, from the address. The first tab when none, or an unknown one, is named. */
export function useSelectedTab(tabs: readonly PageTab[], param = 'tab'): string {
  return useNbTab(tabs, param);
}

/** The tabs under a page header: the application's own, with the selection kept in the address. */
export function PageTabs({ tabs, param = 'tab' }: { tabs: readonly PageTab[]; param?: string }) {
  return <Tabs tabs={tabs} param={param} label="Sections of this page" />;
}
