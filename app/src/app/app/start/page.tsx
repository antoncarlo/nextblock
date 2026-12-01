import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Steps for each participant | NextBlock',
  description:
    'The steps a Liquidity Provider, a Reinsurer and a Syndicate follow on NextBlock, from the application to settlement.',
};

type Step = { title: string; who: string; body: string; href?: string; cta?: string };
type Journey = { id: string; role: string; oneLine: string; steps: Step[]; note?: string };

/**
 * One list of steps per role, each naming who acts and where. A step links to a screen
 * only when that screen exists; where the application has no screen yet the list says so.
 * Author: Anton Carlo Santoro
 */
const JOURNEYS: Journey[] = [
  {
    id: 'lp',
    role: 'Liquidity Provider',
    oneLine:
      'An institutional investor that deposits USDC into a vault and earns the premium its portfolios pay, net of claims and fees.',
    steps: [
      { title: 'Apply', who: 'You', body: 'Submit the Liquidity Provider application with your entity details and the wallet that will hold the shares.', href: '/app/apply', cta: 'Open the application' },
      { title: 'Review and whitelist', who: 'NextBlock compliance', body: 'The application is reviewed and screened. On approval your wallet is whitelisted on-chain. You can follow the status on the application page.' },
      { title: 'Choose a vault', who: 'You', body: 'Each vault shows its Syndicate, the portfolios it backs, its liquidity buffer and its terms.', href: '/app', cta: 'See the vaults' },
      { title: 'Deposit USDC', who: 'You', body: 'Approve and deposit from the vault page. You receive nbUSDC, a restricted share that only whitelisted wallets can hold.' },
      { title: 'Follow your position', who: 'You', body: 'Your shares, their value and your history are in Portfolio.', href: '/app/portfolio', cta: 'Open Portfolio' },
      { title: 'Exit', who: 'You', body: 'Capital in the liquidity buffer can be withdrawn directly. Capital committed to underwriting leaves through the redemption queue, which settles pro rata at the end of each period.', href: '/app/portfolio', cta: 'Request a redemption' },
    ],
  },
  {
    id: 'reinsurer',
    role: 'Reinsurer',
    oneLine:
      'A licensed reinsurer or insurer that cedes a portfolio to a vault, pays the ceded premium in USDC and collects valid claims.',
    steps: [
      { title: 'Talk to us about the structure', who: 'You and NextBlock', body: 'A portfolio is ceded through a legal vehicle. Tell us whether you need an SPV or cell, or already have one. This step happens by e-mail, not in the application.', href: '/app/contact', cta: 'Contact NextBlock' },
      { title: 'Apply', who: 'You', body: 'Submit the Reinsurer application with your licence details and the wallet that will act for the ceding entity.', href: '/app/apply', cta: 'Open the application' },
      { title: 'Review and authorisation', who: 'NextBlock compliance', body: 'After review and screening, your wallet receives the on-chain role that lets it submit portfolios, pay premium and file claims.' },
      { title: 'Submit a portfolio', who: 'You', body: 'In My Company, enter the terms (line of business, structure, coverage limit, ceded premium, dates) and attach the bordereau and treaty. The files stay confidential; only their fingerprint is written on-chain.', href: '/app/my-company', cta: 'Open My Company' },
      { title: 'Underwriting decision', who: 'Syndicate', body: 'A Syndicate reviews the portfolio, approves or rejects it, and activates it against its vault.' },
      { title: 'Pay the ceded premium', who: 'You', body: 'Premium is paid in USDC and split on-chain between the vault and fees. The vault earns it over the coverage period.' },
      { title: 'File and follow claims', who: 'You', body: 'Submit a claim with its evidence. It passes assessment, a dispute window and the Claims Committee before the vault pays.', href: '/app/claims', cta: 'Open Claims' },
    ],
  },
  {
    id: 'syndicate',
    role: 'Syndicate',
    oneLine: 'The underwriting manager of a vault. It decides which portfolios the vault backs and on what terms.',
    steps: [
      { title: 'Apply', who: 'You', body: 'Submit the Syndicate application with your licence and underwriting track record.', href: '/app/apply', cta: 'Open the application' },
      { title: 'Review and authorisation', who: 'NextBlock compliance', body: 'On approval your wallet receives the underwriting role on-chain.' },
      { title: 'Create a vault', who: 'You', body: 'Set the name, the liquidity buffer and the management fee. The vault is deployed as its own contract with you as its Syndicate.', href: '/app/create-vault', cta: 'Create a vault' },
      { title: 'Publish the offering terms', who: 'You', body: 'Strategy, risk grade and target return shown to Liquidity Providers on the vault page.', href: '/app/admin/offering-terms', cta: 'Edit offering terms' },
      { title: 'Review submitted portfolios', who: 'You', body: 'Open each submission, read the documents, then approve, reject or activate it.', href: '/app/syndicates/dashboard', cta: 'Open the dashboard' },
      { title: 'Route premium and commit capacity', who: 'You and the Allocator', body: 'On the management page of your vault, bind an approved portfolio to it so its premium flows there. The Allocator then writes the line: the capital the vault commits to that portfolio, within the concentration limits.', href: '/app/syndicates/dashboard', cta: 'Open the dashboard' },
      { title: 'Monitor', who: 'You', body: 'Exposure, reserves, claims and redemptions for every vault are on the Transparency page.', href: '/app/transparency', cta: 'Open Transparency' },
    ],
    note: 'Binding a portfolio is done by the Syndicate; writing the line is done by the Allocator, a separate role. Both work from the management page of the vault.',
  },
];

const serif = "'Playfair Display', Georgia, serif";

export default function StartPage() {
  return (
    <div className="mx-auto px-4 py-10 sm:px-6 md:py-14" style={{ maxWidth: 1000 }}>
      <header>
        <p className="section-label" style={{ marginBottom: 6 }}>
          Getting started
        </p>
        <h1
          style={{
            fontFamily: serif,
            fontSize: 'clamp(30px, 5vw, 44px)',
            fontWeight: 400,
            lineHeight: 1.15,
            color: 'var(--text-heading)',
            textWrap: 'balance',
          }}
        >
          Steps for each participant
        </h1>
        <p style={{ fontSize: 17, lineHeight: 1.6, color: 'var(--ink-soft)', maxWidth: '68ch', marginTop: 14 }}>
          A Reinsurer cedes a portfolio. A Syndicate decides whether its vault backs it. Liquidity Providers fund the vault
          in USDC and earn the premium, net of claims and fees. NextBlock is the technology that settles premium, claims
          and redemptions on Base and enforces who may take part.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          {JOURNEYS.map((j) => (
            <a key={j.id} href={`#${j.id}`} className="text-sm glass-btn glass-btn-secondary">
              I am a {j.role}
            </a>
          ))}
          <Link href="/app/contact" className="text-sm glass-btn glass-btn-primary">
            Talk to us
          </Link>
        </div>
      </header>

      <p className="mt-8 p-4 text-sm leading-6 glass-note glass-note-info">
        NextBlock runs on the Base Sepolia testnet. Amounts have no monetary value and access is by application only:
        there is no retail access.
      </p>

      <div className="mt-10 grid gap-12">
        {JOURNEYS.map((journey) => (
          <section key={journey.id} id={journey.id} aria-labelledby={`${journey.id}-title`} style={{ scrollMarginTop: 110 }}>
            <h2 id={`${journey.id}-title`} style={{ fontFamily: serif, fontSize: 28, fontWeight: 400, color: 'var(--text-heading)' }}>
              {journey.role}
            </h2>
            <p style={{ fontSize: 15, lineHeight: 1.6, color: 'var(--ink-soft)', maxWidth: '70ch', margin: '8px 0 18px' }}>
              {journey.oneLine}
            </p>
            <ol className="grid gap-3" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {journey.steps.map((step, index) => (
                <li
                  key={step.title}
                  className="grid grid-cols-[34px_1fr] gap-x-3 gap-y-3 px-4 py-4 glass-tile sm:px-5 md:grid-cols-[44px_1fr_auto] md:items-center"
                >
                  <span
                    aria-hidden="true"
                    style={{ fontFamily: serif, fontSize: 22, color: 'var(--text-label)', fontVariantNumeric: 'tabular-nums' }}
                  >
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <p style={{ fontSize: 16, fontWeight: 600, color: 'var(--ink)' }}>
                      {step.title}{' '}
                      <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-label)', marginLeft: 6 }}>
                        {step.who}
                      </span>
                    </p>
                    <p style={{ marginTop: 4, fontSize: 14, lineHeight: 1.55, color: 'var(--ink-soft)' }}>{step.body}</p>
                  </div>
                  {step.href && (
                    <Link
                      href={step.href}
                      className="col-start-2 justify-self-start text-xs glass-btn glass-btn-secondary glass-btn-sm md:col-start-3 md:justify-self-end"
                    >
                      {step.cta}
                    </Link>
                  )}
                </li>
              ))}
            </ol>
            {journey.note && (
              <p style={{ fontSize: 13, color: 'var(--text-label)', marginTop: 12 }}>{journey.note}</p>
            )}
          </section>
        ))}

        <section className="px-5 py-6 glass sm:px-6" aria-labelledby="unsure-title">
          <h2 id="unsure-title" style={{ fontFamily: serif, fontSize: 22, fontWeight: 400, color: 'var(--text-heading)' }}>
            Still unsure where you fit?
          </h2>
          <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--ink-soft)', margin: '8px 0 16px', maxWidth: '70ch' }}>
            The documentation explains the vault mechanics, fees, redemptions and risks in full. For anything specific to
            your situation, write to us.
          </p>
          <div className="flex flex-wrap gap-3">
            <Link href="/how-it-works" className="text-sm glass-btn glass-btn-secondary">
              How the protocol works
            </Link>
            <Link href="/docs" className="text-sm glass-btn glass-btn-secondary">
              Read the documentation
            </Link>
            <Link href="/app/contact" className="text-sm glass-btn glass-btn-primary">
              Contact NextBlock
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
