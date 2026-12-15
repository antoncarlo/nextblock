'use client';

import Link from 'next/link';
import { SHARE_SYMBOL } from '@/lib/disclosure';
import { useStrategies } from '@/hooks/useStrategies';

const CARDS = [
  {
    title: 'Vault',
    tag: 'Live',
    sub: `Curated by a syndicate · you hold ${SHARE_SYMBOL}`,
    what: 'A pool backing ceded portfolios',
    paid: 'Its own buffer',
    body: 'Whitelisted LPs deposit USDC. The syndicate commits it to reinsurance portfolios ceded by cedants, within concentration caps and above a buffer floor. Exits are paid from the free buffer; when requests exceed it they wait in a weekly queue, settled pro-rata.',
    cta: { label: 'Browse vaults', href: '/app?view=vaults' },
  },
  {
    title: 'Strategy',
    tag: 'Syndicate',
    sub: 'Curated by a syndicate · you hold nbST',
    what: 'A basket of vaults',
    paid: 'Its buffer, then its vaults',
    body: 'A mandate over the vault universe, with weights and limits fixed when it is published. Exits are paid at once from the strategy cash; beyond it they wait in the strategy queue while the syndicate reduces its vaults through their own queues.',
    cta: { label: 'About strategies', href: '/app?view=strategies' },
  },
  {
    title: 'How they relate',
    tag: 'Look-through',
    sub: 'Strategies invest in vaults',
    what: 'One exposure, two routes',
    paid: 'Each by its own buffer',
    body: 'A vault you hold directly and through a strategy is one exposure: your Portfolio reads both. Fees stack, the vault fee and the strategy fee. Each strategy page lists the vaults it holds and their weights.',
    cta: { label: 'Your portfolio', href: '/app/portfolio' },
  },
] as const;

/** "How to read this market": what each product is and who pays its exits. */
export function MarketCards() {
  const { rows } = useStrategies();
  const live = rows.filter((r) => r.status === 'live').length;
  const funding = rows.filter((r) => r.status === 'funding').length;
  // The strategy card says how many are open, read from the chain; nothing before the read.
  const strategyNote = rows.length === 0 ? null : `${live} live${funding ? `, ${funding} in funding` : ''}`;
  return (
    <section data-track-section="market_explainer">
      <p className="section-label" style={{ marginBottom: 4 }}>How to read this market</p>
      <h2 className="text-[22px] text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontWeight: 400 }}>
        A vault backs ceded portfolios; a strategy is a syndicate&apos;s basket of vaults
      </h2>
      <div className="mt-5 grid gap-4 md:grid-cols-3">
        {CARDS.map((c) => (
          <div key={c.title} className="glass-tile flex flex-col p-5">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-[18px] text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontWeight: 400 }}>
                {c.title}
              </h3>
              <span className="glass-pill text-[10px] font-semibold uppercase tracking-wider text-gray-600" style={{ padding: '2px 8px', borderRadius: 999 }}>
                {c.tag}
              </span>
            </div>
            <p className="text-xs text-gray-500">
              {c.sub}
              {c.title === 'Strategy' && strategyNote ? ` · ${strategyNote}` : ''}
            </p>
            <dl className="mt-4 grid grid-cols-2 gap-3">
              <div>
                <dt className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">What it is</dt>
                <dd className="mt-1 text-[15px] text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif" }}>{c.what}</dd>
              </div>
              <div>
                <dt className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Paid back by</dt>
                <dd className="mt-1 text-[15px] text-gray-900" style={{ fontFamily: "'Playfair Display', Georgia, serif" }}>{c.paid}</dd>
              </div>
            </dl>
            <p className="mt-3 flex-1 text-xs leading-relaxed text-gray-600">{c.body}</p>
            <Link href={c.cta.href} scroll={false} className="glass-btn glass-btn-secondary glass-btn-sm mt-4 text-center">
              {c.cta.label}
            </Link>
          </div>
        ))}
      </div>
    </section>
  );
}
