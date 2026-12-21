'use client';

import { coverTimeline, type CoverRow } from '@/lib/vault/timeline';
import { formatDay, formatDollars } from '@/lib/nb/format';

/**
 * The signature card of a vault: the premium still to earn, and one bar per portfolio as
 * long as its cover, gold for the part already gone. A gold line marks today.
 */
export function CoverTimeline({
  rows,
  now,
  toEarn,
  earned,
  title = 'Premium still to earn',
}: {
  rows: readonly CoverRow[];
  now: number;
  toEarn: bigint;
  earned: bigint;
  title?: string;
}) {
  const tl = coverTimeline(rows, now);
  return (
    <section className="nb-card nb-card--navy nb-on-navy nb-tl" aria-label="Cover timeline">
      <div className="nb-tl__head">
        <div>
          <p className="nb-tl__label">{title}</p>
          <p className="nb-tl__sign">{formatDollars(toEarn)}</p>
        </div>
        <dl className="nb-tl__facts">
          <div>
            <dt>Earned so far</dt>
            <dd>{formatDollars(earned)}</dd>
          </div>
          {tl && (
            <div>
              <dt>Cover runs until</dt>
              <dd>{formatDay(tl.end)}</dd>
            </div>
          )}
        </dl>
      </div>

      {tl && (
        <>
          <div className="nb-tl__rows">
            <div className="nb-tl__grid" aria-hidden="true">
              {tl.ticks.map((tick) => (
                <span key={tick.label + tick.at} className="nb-tl__line" style={{ left: `${tick.at * 100}%` }} />
              ))}
              {tl.today !== null && <span className="nb-tl__today" style={{ left: `${tl.today * 100}%` }} />}
            </div>
            {tl.bars.map((bar) => (
              <div key={bar.id} className="nb-tl__row">
                <span className="nb-tl__name">{bar.name}</span>
                <span className="nb-tl__track" aria-hidden="true">
                  <span className="nb-tl__bar" style={{ left: `${bar.left * 100}%`, width: `${Math.max(bar.width * 100, 1)}%` }}>
                    <span className="nb-tl__gone nb-grow" style={{ width: `${bar.gone * 100}%` }} />
                  </span>
                </span>
                <span className="nb-tl__amount">{formatDollars(bar.premium)}</span>
                <span className="nb-sr">
                  Cover from {formatDay(bar.inception)} to {formatDay(bar.expiry)}
                </span>
              </div>
            ))}
          </div>
          <div className="nb-tl__axis" aria-hidden="true">
            <span className="nb-tl__axis-in">
              {tl.today !== null && (
                <span className="nb-tl__tick nb-tl__tick--today" style={{ left: `${tl.today * 100}%` }} data-edge={tl.today < 0.12 ? 'start' : tl.today > 0.88 ? 'end' : undefined}>
                  Today, {formatDay(now)}
                </span>
              )}
              {tl.ticks.map((tick) => (
                <span key={tick.label + tick.at} className="nb-tl__tick" style={{ left: `${tick.at * 100}%` }} data-edge={tick.at === 1 ? 'end' : undefined}>
                  {tick.label}
                </span>
              ))}
            </span>
          </div>
          <ul className="nb-tl__legend">
            <li>
              <span className="nb-tl__key nb-tl__key--gold" aria-hidden="true" />
              Premium earned
            </li>
            <li>
              <span className="nb-tl__key" aria-hidden="true" />
              Cover still to run
            </li>
          </ul>
        </>
      )}
    </section>
  );
}
