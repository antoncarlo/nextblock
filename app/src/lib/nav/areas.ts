/**
 * The areas of the application and the menu of each one. An investor sees four entries; a
 * workspace never more than five. A wallet sees a workspace only when it holds that role.
 * The operator console is not in any menu.
 *
 * Pure, so it runs under `node --experimental-strip-types` (app/scripts/nav-areas-smoke.ts).
 */

export type Area = 'investor' | 'syndicate' | 'reinsurer';

export interface MenuItem {
  label: string;
  href: string;
  /** Paths, other than href itself, that keep this entry lit. */
  also?: readonly string[];
  /** Lit only on href itself, not on what sits under it. */
  exact?: boolean;
  /** A page outside the application router (the static documentation). */
  external?: boolean;
  /** Where the entry opens a panel instead of a page: the places to choose from. */
  children?: readonly MenuChild[];
  /** The link under the panel that opens href itself. */
  overview?: string;
}

export interface MenuChild {
  label: string;
  href: string;
  /** One line on what is there. */
  hint: string;
}

export const AREA_LABELS: Record<Area, string> = {
  investor: 'Investor',
  syndicate: 'Syndicate',
  reinsurer: 'Reinsurer',
};

/** Where the area selector lands. */
export const AREA_HOME: Record<Area, string> = {
  investor: '/app',
  syndicate: '/app/syndicates/dashboard',
  reinsurer: '/app/my-company',
};

const MENUS: Record<Area, readonly MenuItem[]> = {
  investor: [
    {
      label: 'Market',
      href: '/app',
      exact: true,
      also: ['/app/vault', '/app/strategy', '/app/strategies', '/app/multiply'],
      overview: 'See the whole market',
      children: [
        { label: 'Vaults', href: '/app?view=vaults', hint: 'One book of reinsurance each, run by a Syndicate' },
        { label: 'Strategies', href: '/app?view=strategies', hint: 'Several vaults through one share, and vaults held with leverage' },
      ],
    },
    {
      label: 'Portfolio',
      href: '/app/portfolio',
      also: ['/app/borrow'],
      children: [
        { label: 'Your positions', href: '/app/portfolio', hint: 'What you hold, what it is worth and how to exit' },
        { label: 'Borrow', href: '/app/borrow', hint: 'USDC against the vault shares you hold' },
      ],
    },
    {
      label: 'Transparency',
      href: '/app/transparency',
      also: ['/app/claims'],
      children: [
        { label: 'Proofs and figures', href: '/app/transparency', hint: 'What the vaults hold, read on chain' },
        { label: 'Claims', href: '/app/claims', hint: 'Every claim on record and how it was decided' },
      ],
    },
    { label: 'Docs', href: '/docs', external: true },
  ],
  syndicate: [
    { label: 'Overview', href: '/app/syndicates/dashboard' },
    { label: 'Portfolios', href: '/app/syndicates/portfolios' },
    { label: 'Vaults', href: '/app/syndicates/vaults', also: ['/app/create-vault', '/app/vault'] },
    { label: 'Strategies', href: '/app/syndicate' },
    { label: 'Claims', href: '/app/syndicates/claims' },
  ],
  reinsurer: [
    { label: 'Overview', href: '/app/my-company', exact: true, also: ['/app/cedant'] },
    { label: 'Portfolios', href: '/app/my-company/portfolios' },
    { label: 'Premium', href: '/app/my-company/premium' },
    { label: 'Claims', href: '/app/my-company/claims' },
  ],
};

const under = (pathname: string, base: string) => pathname === base || pathname.startsWith(`${base}/`);

/** Which area a page belongs to. Whatever is not a workspace page is the investor's. */
export function areaForPath(pathname: string): Area {
  if (/^\/app\/vault\/[^/]+\/manage/.test(pathname)) return 'syndicate';
  if (['/app/syndicate', '/app/syndicates', '/app/create-vault'].some((base) => under(pathname, base))) return 'syndicate';
  if (['/app/reinsurer', '/app/my-company', '/app/cedant'].some((base) => under(pathname, base))) return 'reinsurer';
  return 'investor';
}

export function menuFor(area: Area): readonly MenuItem[] {
  return MENUS[area];
}

export function isActive(item: MenuItem, pathname: string): boolean {
  if (item.external) return false;
  if (item.exact ? pathname === item.href : under(pathname, item.href)) return true;
  return (item.also ?? []).some((base) => under(pathname, base));
}

export interface AreaFlags {
  /** Holds the Syndicate role on chain. */
  syndicate: boolean;
  /** Holds the Reinsurer role on chain. */
  reinsurer: boolean;
  /** An operator sees every area. */
  operator: boolean;
}

/** The areas a wallet may switch between. Investor is always there and always first. */
export function availableAreas(flags: AreaFlags): Area[] {
  const areas: Area[] = ['investor'];
  if (flags.syndicate || flags.operator) areas.push('syndicate');
  if (flags.reinsurer || flags.operator) areas.push('reinsurer');
  return areas;
}

/** The role Get access opens on when a wallet without that role asks for a workspace. */
export const AREA_APPLICANT: Record<Exclude<Area, 'investor'>, 'syndicate' | 'reinsurer'> = {
  syndicate: 'syndicate',
  reinsurer: 'reinsurer',
};
