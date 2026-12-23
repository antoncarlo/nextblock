import type { SiteSection } from './pages';

/**
 * The menu and the footer of the public site: four entries, each opening a panel.
 * Author: Anton Carlo Santoro
 */
export type SiteIcon =
  | 'route' | 'layers' | 'cpu' | 'activity' | 'eye' | 'shield' | 'book' | 'scale'
  | 'chart' | 'news' | 'help' | 'glossary' | 'building' | 'mail' | 'alert' | 'info';

export interface SiteNavLink {
  label: string;
  href: string;
  hint: string;
  icon: SiteIcon;
}

export interface SiteNavCard {
  label: string;
  href: string;
  hint: string;
  /** Name of the picture in /site/img. */
  image: string;
}

export interface SiteNavGroup {
  heading: string;
  links: SiteNavLink[];
}

export interface SiteNavEntry {
  id: SiteSection;
  label: string;
  cards?: SiteNavCard[];
  groups?: SiteNavGroup[];
}

export const SITE_NAV: SiteNavEntry[] = [
  {
    id: 'solutions',
    label: 'Solutions',
    cards: [
      { label: 'Investors', href: '/liquidity-providers', hint: 'Fund reinsurance with USDC', image: 'merchants' },
      { label: 'Reinsurers', href: '/reinsurers', hint: 'Find capacity for portfolios you already hold', image: 'quay' },
      { label: 'Syndicates', href: '/syndicates', hint: 'Run a vault and set its limits', image: 'helmsman' },
    ],
  },
  {
    id: 'protocol',
    label: 'Protocol',
    groups: [
      {
        heading: 'The product',
        links: [
          { label: 'How it works', href: '/how-it-works', hint: 'From portfolio to payment, in six steps', icon: 'route' },
          { label: 'Protocol', href: '/protocol', hint: 'Parts, powers and standards', icon: 'layers' },
          { label: 'Wavenure', href: '/learn/vaults/wavenure', hint: 'The AI risk engine behind NextBlock', icon: 'cpu' },
        ],
      },
      {
        heading: 'What you can check',
        links: [
          { label: 'Network', href: '/status', hint: 'The network in use and the contracts', icon: 'activity' },
          { label: 'Transparency', href: '/app/transparency', hint: 'Vault figures, from the contracts', icon: 'eye' },
          { label: 'Security', href: '/learn/security/overview', hint: 'How powers and limits are set', icon: 'shield' },
        ],
      },
    ],
  },
  {
    id: 'resources',
    label: 'Resources',
    groups: [
      {
        heading: 'Learn',
        links: [
          { label: 'Tokenized reinsurance', href: '/learn/introduction/tokenized-reinsurance', hint: 'What it is and how it works', icon: 'book' },
          { label: 'Vault or cat bond', href: '/learn/introduction/vault-vs-cat-bond', hint: 'The two compared', icon: 'scale' },
          { label: 'All topics', href: '/learn', hint: 'Every guide in one place', icon: 'layers' },
        ],
      },
      {
        heading: 'Research',
        links: [
          { label: 'Market', href: '/market', hint: 'How reinsurance is funded', icon: 'chart' },
          { label: 'Market notes', href: '/blog', hint: 'Capital, cat bonds and small treaties', icon: 'news' },
        ],
      },
      {
        heading: 'Quick answers',
        links: [
          { label: 'FAQ', href: '/faq', hint: 'The questions we hear most', icon: 'help' },
          { label: 'Glossary', href: '/learn/technical/glossary', hint: 'Words to know', icon: 'glossary' },
        ],
      },
    ],
  },
  {
    id: 'company',
    label: 'Company',
    groups: [
      {
        heading: 'NextBlock',
        links: [
          { label: 'About', href: '/about', hint: 'What we build and why', icon: 'building' },
          { label: 'Contact', href: '/app/contact', hint: 'Write to us', icon: 'mail' },
        ],
      },
      {
        heading: 'Legal',
        links: [
          { label: 'Risks', href: '/learn/legal/risks', hint: 'What can go wrong', icon: 'alert' },
          { label: 'Important notice', href: '/learn/legal/notice', hint: 'Please read before you act', icon: 'info' },
        ],
      },
    ],
  },
];

export interface SiteFooterColumn {
  heading: string;
  links: { label: string; href: string }[];
}

/** Where NextBlock can be followed. The handle is NextBlockRWA, with those capitals. */
export const SITE_SOCIAL = [
  { label: 'LinkedIn', href: 'https://www.linkedin.com/company/next-block' },
  { label: 'X', href: 'https://x.com/NextBlockRWA' },
] as const;

export const SITE_FOOTER: SiteFooterColumn[] = [
  {
    heading: 'Products',
    links: [
      { label: 'Vaults', href: '/app?view=vaults' },
      { label: 'Strategies', href: '/app?view=strategies' },
      { label: 'Lend', href: '/app/lend' },
      { label: 'Portfolio', href: '/app/portfolio' },
      { label: 'Transparency', href: '/app/transparency' },
    ],
  },
  {
    heading: 'Solutions',
    links: [
      { label: 'Investors', href: '/liquidity-providers' },
      { label: 'Reinsurers', href: '/reinsurers' },
      { label: 'Syndicates', href: '/syndicates' },
      { label: 'Request access', href: '/app/apply' },
    ],
  },
  {
    heading: 'Resources',
    links: [
      { label: 'How it works', href: '/how-it-works' },
      { label: 'Protocol', href: '/protocol' },
      { label: 'Learn', href: '/learn' },
      { label: 'Market', href: '/market' },
      { label: 'Market notes', href: '/blog' },
      { label: 'FAQ', href: '/faq' },
      { label: 'Glossary', href: '/learn/technical/glossary' },
      { label: 'Security', href: '/learn/security/overview' },
      { label: 'Audits', href: '/learn/security/audits' },
    ],
  },
  {
    heading: 'Company',
    links: [
      { label: 'About', href: '/about' },
      { label: 'Contact', href: '/app/contact' },
      { label: 'Network', href: '/status' },
      { label: 'Risks', href: '/learn/legal/risks' },
      { label: 'Important notice', href: '/learn/legal/notice' },
      { label: 'Privacy', href: '/privacy' },
      { label: 'Terms', href: '/terms' },
    ],
  },
];
