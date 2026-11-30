import { getDocPage, getDocPages, type DocPage } from './docs-content';

/**
 * The pages of the public site, and which published documentation page each one serves.
 *
 * A topic is a page a visitor reaches from the menu or the footer. Its body is a
 * documentation page, shown at the topic's own address, followed by the pages to read next.
 * Titles and descriptions here restate what that documentation says: they add no claim.
 */

export const SITE_URL = 'https://www.nextblock.finance';

export interface Topic {
  /** Address on the site, e.g. `/how-it-works`. */
  href: string;
  /** Short name, for menus and breadcrumbs. */
  label: string;
  /** Page heading. */
  title: string;
  /** For search results and link previews. */
  description: string;
  /** The documentation page shown as the body. */
  primary: string;
  /** Documentation pages offered after it. */
  related: string[];
}

export const TOPICS: Topic[] = [
  {
    href: '/market',
    label: 'Market',
    title: 'The reinsurance market',
    description:
      'What reinsurance is, how risk moves from insurers to reinsurers and capital providers, and where tokenized reinsurance portfolios fit.',
    primary: 'introduction/reinsurance',
    related: ['introduction/yield', 'framework/structures', 'framework/spv', 'technical/glossary'],
  },
  {
    href: '/how-it-works',
    label: 'How It Works',
    title: 'How NextBlock works',
    description:
      'How a reinsurance portfolio is registered on-chain, reviewed by a Syndicate and financed in USDC by a permissioned vault, from premium to claim to redemption.',
    primary: 'vaults/introduction',
    related: ['reinsurers/onboarding', 'liquidityproviders/deposits', 'framework/claims', 'liquidityproviders/redemptions', 'framework/nav'],
  },
  {
    href: '/protocol',
    label: 'Protocol',
    title: 'The NextBlock protocol',
    description:
      'An institutional protocol on Base for tokenizing reinsurance portfolios: its roles, its vaults, its controls, and what is live today.',
    primary: 'welcome',
    related: ['introduction/status', 'introduction/nbrv', 'security/governance', 'technical/modules', 'security/audits'],
  },
  {
    href: '/reinsurers',
    label: 'For Reinsurers',
    title: 'NextBlock for reinsurers',
    description:
      'How a reinsurer brings a portfolio to NextBlock: eligibility, the onboarding path, the documents required, and reporting.',
    primary: 'reinsurers/introduction',
    related: ['reinsurers/eligibility', 'reinsurers/onboarding', 'reinsurers/documentation', 'reinsurers/reporting', 'reinsurers/regulatory'],
  },
  {
    href: '/syndicates',
    label: 'For Syndicates',
    title: 'NextBlock for Syndicates',
    description:
      'What a Syndicate does on NextBlock: it reviews portfolios, sets risk terms and manages a vault inside the limits the protocol enforces.',
    primary: 'vaults/syndicates',
    related: ['vaults/allocation', 'vaults/wavenure', 'security/governance', 'liquidityproviders/fees'],
  },
  {
    href: '/liquidity-providers',
    label: 'For Liquidity Providers',
    title: 'NextBlock for Liquidity Providers',
    description:
      'How an institutional Liquidity Provider gains access, deposits USDC into a vault, holds nbUSDC shares and redeems, and the risks involved.',
    primary: 'liquidityproviders/introduction',
    related: ['liquidityproviders/access', 'liquidityproviders/deposits', 'liquidityproviders/redemptions', 'liquidityproviders/capitalstructure', 'legal/risks'],
  },
];

/** The three topics of the main menu, in order. */
export const MENU_TOPICS = ['/market', '/how-it-works', '/protocol'] as const;

export const FAQ_HREF = '/faq';
export const LEARN_HREF = '/learn';
const FAQ_DOC = 'technical/faq';

export function getTopic(href: string): Topic {
  const topic = TOPICS.find((t) => t.href === href);
  if (!topic) throw new Error(`unknown topic ${href}`);
  return topic;
}

/** Where a documentation page lives on the site: its topic if it is one, else under /learn. */
export function addressOf(docPath: string): string {
  if (docPath === FAQ_DOC) return FAQ_HREF;
  return TOPICS.find((t) => t.primary === docPath)?.href ?? `${LEARN_HREF}/${docPath}`;
}

/** Documentation pages served under /learn: every page that is not a topic's body or the FAQ. */
export function getLearnPages(): DocPage[] {
  return getDocPages().filter((p) => addressOf(p.path).startsWith(`${LEARN_HREF}/`));
}

/** A topic's pages to read next, skipping any the documentation no longer has. */
export function relatedPages(topic: Topic): DocPage[] {
  return topic.related.map(getDocPage).filter((p): p is DocPage => p !== undefined);
}
