'use client';

import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { Badge, Bar, Status } from '@/components/nb/ui';
import { Reveal } from '@/components/nb/Reveal';
import { WatchButton } from '@/components/ui/Watch';
import { coverForLine } from '@/lib/nb/covers';
import { formatMonth, formatShare, lineList } from '@/lib/nb/format';
import { mainLines, multipleText, type MarketCard } from '@/lib/market/cards';
import { formatUSDCCompact } from '@/lib/formatting';

/**
 * One product of the Market. The cover follows the main line of business; a line with no
 * picture gets a plain band. A block whose figure was not read is left out.
 */
export function VaultCard({ card, index, syndicate, eager }: { card: MarketCard; index: number; syndicate: string | null; eager?: boolean }) {
  const cover = coverForLine(card.lines?.[0]);
  const noun = card.kind === 'vault' ? 'portfolio' : 'vault';
  const leveraged = card.kind === 'leverage';
  const multiple = leveraged && card.leverage ? multipleText(card.leverage) : null;
  const kindLabel = card.kind === 'vault' ? 'Single vault' : leveraged ? 'Leveraged vault' : 'Strategy';
  const viewLabel = card.kind === 'vault' ? 'vault' : leveraged ? 'leveraged vault' : 'strategy';
  const holds = card.holds === null ? null : `${card.holds} ${noun}${card.holds === 1 ? '' : 's'}`;
  const sub = [card.lines && card.lines.length > 0 ? lineList(card.lines) : null, holds].filter(Boolean).join(' · ');
  const name = card.name || 'Unnamed';

  return (
    <Reveal as="article" index={index} className="nb-vcard">
      <div className="nb-vcard__cover" data-leveraged={leveraged || undefined}>
        {cover && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={cover.src} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async" style={{ objectPosition: cover.position }} />
        )}
        {leveraged && (
          <span className="nb-vcard__multiple" aria-hidden="true">
            {multiple ?? 'x'}
          </span>
        )}
        <span className="nb-vcard__watch">
          <WatchButton address={card.address} name={name} size={16} />
        </span>
      </div>
      <div className="nb-vcard__body">
        <div className="nb-vcard__badges">
          <Badge>{kindLabel}</Badge>
          <Status tone={card.status.tone}>{card.status.label}</Status>
        </div>
        <h3 className="nb-vcard__name">
          <Link href={card.href}>{name}</Link>
        </h3>
        <p className="nb-vcard__sub">{sub}</p>

        {leveraged ? (
          <p className="nb-vcard__yield">
            <strong>{multiple ?? 'Not read'}</strong>
            <span>Target leverage</span>
          </p>
        ) : (
          <p className="nb-vcard__yield">
            <strong>{card.expectedYield === null ? 'Not read' : formatShare(card.expectedYield, 2)}</strong>
            <span>Expected yield</span>
          </p>
        )}

        <dl className="nb-vcard__rows">
          <div>
            <dt>TVL</dt>
            <dd>{card.tvl === null ? 'Not read' : formatUSDCCompact(card.tvl)}</dd>
          </div>
          <div>
            <dt>Syndicate</dt>
            <dd>{syndicate ?? 'Not named'}</dd>
          </div>
          <div>
            <dt>Main lines</dt>
            <dd>{mainLines(card.lines) ?? 'None yet'}</dd>
          </div>
        </dl>

        {card.premium && (
          <div className="nb-vcard__meter">
            <p>
              <span>Premium earning</span>
              <strong>until {formatMonth(card.premium.until)}</strong>
            </p>
            <Bar value={card.premium.earned * 100} tone="gold" grow />
            <span className="nb-sr">{formatShare(card.premium.earned)} of the premium earned so far</span>
          </div>
        )}
        {leveraged && (
          <p className="nb-vcard__note">
            Gains and losses of the vault count {multiple ? `${multiple === '2x' ? 'twice' : multiple}` : 'more than once'}, less the interest on
            the loan.
          </p>
        )}
        {card.exit && (
          <div className="nb-vcard__meter">
            <p>
              <span>Exit liquidity</span>
              <strong>{formatShare(card.exit.free)} free</strong>
            </p>
            <Bar value={card.exit.free * 100} mark={card.exit.floor === null ? undefined : card.exit.floor * 100} />
            {card.exit.floor !== null && <span className="nb-sr">Floor at {formatShare(card.exit.floor, 0)}</span>}
          </div>
        )}
      </div>
      <Link href={card.href} className="nb-vcard__foot" aria-label={`View ${viewLabel} ${name}`}>
        View {viewLabel}
        <ArrowRight size={14} aria-hidden="true" />
      </Link>
    </Reveal>
  );
}

/** The shape of a card while the market loads. */
export function VaultCardSkeleton() {
  return (
    <div className="nb-vcard nb-vcard--skeleton" aria-hidden="true">
      <div className="nb-vcard__body">
        <span className="nb-skel" style={{ width: 110, height: 24 }} />
        <span className="nb-skel" style={{ width: '78%', height: 22, marginTop: 16 }} />
        <span className="nb-skel" style={{ width: '57%', height: 16, marginTop: 14 }} />
        <span className="nb-skel" style={{ width: 120, height: 40, marginTop: 16 }} />
        <span className="nb-skel" style={{ width: '100%', height: 14, marginTop: 16 }} />
        <span className="nb-skel" style={{ width: '100%', height: 14, marginTop: 16 }} />
        <span className="nb-skel" style={{ width: '100%', height: 8, marginTop: 16 }} />
      </div>
    </div>
  );
}
