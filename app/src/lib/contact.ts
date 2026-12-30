import { PRIVACY_CONTACT_EMAIL } from '@/lib/legal/controller';

/**
 * How a counterparty reaches NextBlock. The address is the one published on the
 * legal pages: there is a single one, kept in one place.
 * Author: Anton Carlo Santoro
 */
export const CONTACT_EMAIL = PRIVACY_CONTACT_EMAIL;

/** The founder's direct address, published at his request on the contact page and in the footer. */
export const FOUNDER_CONTACT = { name: 'Anton Carlo Santoro', email: 'antoncarlo@nextblock.finance' } as const;

export interface ContactTopic {
  id: string;
  label: string;
  /** Who usually asks this. */
  audience: string;
  /** What NextBlock needs in the first message to answer without a second round. */
  include: string[];
}

export const CONTACT_TOPICS: ContactTopic[] = [
  {
    id: 'cede-portfolio',
    label: 'Cede a reinsurance portfolio',
    audience: 'Reinsurers',
    include: [
      'Legal name and jurisdiction of the ceding entity',
      'Line of business and structure (quota share, excess of loss, run-off)',
      'Approximate coverage limit and ceded premium in USD',
      'Inception and expiry dates',
    ],
  },
  {
    id: 'spv-new',
    label: 'I need an SPV or cell for the transaction',
    audience: 'Reinsurers',
    include: [
      'Legal name and jurisdiction of the ceding entity',
      'Preferred domicile for the vehicle, if any',
      'Size of the portfolio and target closing date',
      'Counsel or fronting carrier already involved, if any',
    ],
  },
  {
    id: 'spv-existing',
    label: 'I already have an SPV or cell',
    audience: 'Reinsurers',
    include: [
      'Name, domicile and regulator of the vehicle',
      'Who controls the wallet that will hold the Reinsurer role',
      'Trust or collateral arrangements already in place',
      'Documents you can share under NDA',
    ],
  },
  {
    id: 'syndicate',
    label: 'Operate a vault as a Syndicate',
    audience: 'Underwriting managers',
    include: [
      'Legal name, licence and regulator',
      'Lines of business you underwrite',
      'Track record you can evidence',
      'Capacity you expect to manage in the first vault',
    ],
  },
  {
    id: 'lp',
    label: 'Invest in a vault',
    audience: 'Institutional investors',
    include: [
      'Legal name, investor type and jurisdiction',
      'Indicative ticket size in USDC',
      'Custody setup (self-custody, custodian, smart account)',
    ],
  },
  {
    id: 'support',
    label: 'Help with an application or a transaction',
    audience: 'Anyone already onboarded',
    include: [
      'The wallet address you used',
      'The page you were on and what you expected to happen',
      'The transaction hash, if one was sent',
    ],
  },
];

export function buildContactMailto(topic: ContactTopic, wallet?: string): string {
  const lines = [
    `Topic: ${topic.label}`,
    wallet ? `Wallet: ${wallet}` : null,
    '',
    ...topic.include.map((item) => `${item}: `),
  ].filter((line): line is string => line !== null);
  const subject = encodeURIComponent(`[NextBlock] ${topic.label}`);
  const body = encodeURIComponent(lines.join('\n'));
  return `mailto:${CONTACT_EMAIL}?subject=${subject}&body=${body}`;
}
