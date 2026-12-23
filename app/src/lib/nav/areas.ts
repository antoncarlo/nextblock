/**
 * The areas of the application and the menu of each one. An investor sees five entries; a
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
  /** What the entry's panel holds. A press on the entry itself still opens href. */
  groups?: readonly MenuGroup[];
}

export interface MenuGroup {
  /** The heading of a column. A panel with a single column has none. */
  title?: string;
  items: readonly MenuChild[];
}

/** The drawings of the menu, mapped to icons by the header. */
export type MenuIcon =
  | 'positions' | 'exits' | 'lend' | 'borrow' | 'statements' | 'access' | 'vaults' | 'claims' | 'proofs' | 'labels'
  | 'how' | 'faq' | 'docs' | 'risks' | 'redemptions' | 'fees' | 'review' | 'decided' | 'new' | 'strategies'
  | 'investor' | 'syndicate' | 'reinsurer' | 'operator';

export interface MenuChild {
  label: string;
  href: string;
  /** One line on what is there. */
  hint: string;
  icon?: MenuIcon;
  /** A card with a picture, for the panel that opens the market. The three are one scene cut in three. */
  image?: string;
  action?: string;
  /** Belongs to a wallet: without one, the way in comes first. */
  wallet?: boolean;
  /** A page outside the application router (the static documentation). */
  external?: boolean;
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
      groups: [
        {
          items: [
            { label: 'Vaults', href: '/app?view=vaults', hint: 'One book of reinsurance each.', image: '/nb/menu/vaults.webp', action: 'Browse vaults' },
            { label: 'Strategies', href: '/app?view=strategies', hint: 'Several vaults through one share.', image: '/nb/menu/strategies.webp', action: 'Browse strategies' },
            { label: 'Get access', href: '/app/apply', hint: 'Four steps to your first deposit.', image: '/nb/menu/get-access.webp', action: 'Start here' },
          ],
        },
      ],
    },
    {
      label: 'Lend',
      href: '/app/lend',
      groups: [
        {
          items: [
            { label: 'Lend', href: '/app/lend', hint: 'Supply USDC and earn interest', icon: 'lend' },
            { label: 'Borrow', href: '/app/lend?tab=borrow', hint: 'USDC against the shares you hold', icon: 'borrow' },
            { label: 'How Lend works', href: '/learn/vaults/lending', hint: 'The market, its rules and its risks', icon: 'how' },
          ],
        },
      ],
    },
    {
      label: 'Portfolio',
      href: '/app/portfolio',
      groups: [
        {
          title: 'Your capital',
          items: [
            { label: 'Your positions', href: '/app/portfolio#positions', hint: 'Value, yield and actions', icon: 'positions', wallet: true },
            { label: 'Exit requests', href: '/app/portfolio#exit-requests', hint: 'The queue and the next settlement', icon: 'exits', wallet: true },
          ],
        },
        {
          title: 'Your records',
          items: [
            { label: 'Statements', href: '/app/portfolio#statements', hint: 'Every movement, with CSV', icon: 'statements', wallet: true },
            { label: 'Your access', href: '/app/portfolio#your-access', hint: 'Status and verification date', icon: 'access', wallet: true },
          ],
        },
      ],
    },
    {
      label: 'Transparency',
      href: '/app/transparency',
      also: ['/app/claims'],
      groups: [
        {
          title: 'Records',
          items: [
            { label: 'Vaults', href: '/app/transparency#largest-vaults', hint: 'Capital, free cash and floor', icon: 'vaults' },
            { label: 'Claims', href: '/app/claims', hint: 'Every claim and its status', icon: 'claims' },
          ],
        },
        {
          title: 'Proofs',
          items: [
            { label: 'Contracts and audits', href: '/app/transparency#proofs', hint: 'Addresses on Base and what is missing', icon: 'proofs' },
            { label: 'How to read the labels', href: '/app/transparency#labels', hint: 'On chain, computed or estimate', icon: 'labels' },
          ],
        },
      ],
    },
    {
      label: 'Docs',
      href: '/learn',
      external: true,
      groups: [
        {
          title: 'Learn',
          items: [
            { label: 'How it works', href: '/how-it-works', hint: 'From portfolio to payment', icon: 'how' },
            { label: 'FAQ', href: '/faq', hint: 'The questions we hear most', icon: 'faq' },
            { label: 'Documentation', href: '/learn', hint: 'Every guide in one place', icon: 'docs', external: true },
          ],
        },
        {
          title: 'Before you deposit',
          items: [
            { label: 'Risks', href: '/learn/legal/risks', hint: 'What can go wrong', icon: 'risks' },
            { label: 'Exits', href: '/learn/liquidityproviders/redemptions', hint: 'How redemptions work', icon: 'redemptions' },
            { label: 'Fees', href: '/learn/liquidityproviders/fees', hint: 'What is charged, and on what', icon: 'fees' },
          ],
        },
      ],
    },
  ],
  // In a workspace an entry has a panel only where there is more than one place to go.
  syndicate: [
    { label: 'Overview', href: '/app/syndicates/dashboard' },
    {
      label: 'Portfolios',
      href: '/app/syndicates/portfolios',
      groups: [
        {
          items: [
            { label: 'To review', href: '/app/syndicates/portfolios#to-review', hint: 'Terms and documents to decide on', icon: 'review' },
            { label: 'Decided', href: '/app/syndicates/portfolios#decided', hint: 'What you approved or turned down', icon: 'decided' },
          ],
        },
      ],
    },
    {
      label: 'Vaults',
      href: '/app/syndicates/vaults',
      also: ['/app/create-vault', '/app/vault'],
      groups: [
        {
          items: [
            { label: 'Your vaults', href: '/app/syndicates/vaults', hint: 'Capital, free cash and floor', icon: 'vaults' },
            { label: 'Create vault', href: '/app/create-vault', hint: 'Set its name, floor and fee', icon: 'new' },
          ],
        },
      ],
    },
    {
      label: 'Strategies',
      href: '/app/syndicate',
      groups: [
        {
          items: [
            { label: 'Your strategies', href: '/app/syndicate', hint: 'What each one holds and its state', icon: 'strategies' },
            { label: 'New strategy', href: '/app/syndicate/strategy/new', hint: 'Choose the vaults and the terms', icon: 'new' },
          ],
        },
      ],
    },
    { label: 'Claims', href: '/app/syndicates/claims' },
  ],
  reinsurer: [
    { label: 'Overview', href: '/app/my-company', exact: true, also: ['/app/cedant'] },
    {
      label: 'Portfolios',
      href: '/app/my-company/portfolios',
      groups: [
        {
          items: [
            { label: 'Your portfolios', href: '/app/my-company/portfolios', hint: 'Status, cover and premium', icon: 'vaults' },
            { label: 'New portfolio', href: '/app/my-company/portfolios/new', hint: 'Submit terms and documents', icon: 'new' },
          ],
        },
      ],
    },
    { label: 'Premium', href: '/app/my-company/premium' },
    { label: 'Claims', href: '/app/my-company/claims' },
  ],
};

/** The panel of the area selector. */
export const AREA_HINTS: Record<Area, string> = {
  investor: 'Deposit and follow your capital',
  syndicate: 'Run your vaults',
  reinsurer: 'Cede portfolios and file claims',
};

/** Every place an entry's panel leads to. */
export const childrenOf = (item: MenuItem): readonly MenuChild[] => (item.groups ?? []).flatMap((group) => group.items);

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
