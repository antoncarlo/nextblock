'use client';

import type { ReactNode } from 'react';
import { OriginChip, type Origin } from '@/components/ui/OriginChip';
import { Figures, Intro } from '@/components/nb/Intro';
import { BackLink, Status } from '@/components/nb/ui';
import { plainTxError } from '@/lib/nb/tx';
import { STRATEGY_STATUS_LABEL, type StrategyStatus } from '@/lib/strategy/figures';

export const pct = (bps: number | null | undefined) => (bps === null || bps === undefined ? 'Not read' : `${(bps / 100).toFixed(2)}%`);

/** The top of a strategy screen: the way back, the name, what it is, its key figures. */
export function StrategyHero({
  crumbs,
  title,
  subtitle,
  badge,
  stats,
  actions,
}: {
  crumbs: { label: string; href?: string }[];
  title: string;
  subtitle?: string;
  badge?: ReactNode;
  stats: { label: string; value: ReactNode; origin: Origin }[];
  actions?: ReactNode;
}) {
  // The nearest page above this one, named: one step back, never a trail.
  const back = [...crumbs].reverse().find((c) => c.href);
  return (
    <Intro>
      {back?.href && <BackLink href={back.href}>Back to {back.label}</BackLink>}
      <div className="nb-intro__titlerow">
        <h1 className="nb-title">{title}</h1>
        {badge}
      </div>
      {subtitle && <p className="nb-lead">{subtitle}</p>}
      {stats.length > 0 && <Figures items={stats.map((s) => ({ label: s.label, value: s.value }))} />}
      {actions && <div className="nb-intro__actions">{actions}</div>}
    </Intro>
  );
}

const TONE: Record<StrategyStatus, 'positive' | 'neutral' | 'danger'> = {
  live: 'positive',
  funding: 'neutral',
  refunding: 'danger',
  draft: 'neutral',
  unknown: 'neutral',
};

export function StatusPill({ status }: { status: StrategyStatus }) {
  return <Status tone={TONE[status]}>{STRATEGY_STATUS_LABEL[status]}</Status>;
}

/**
 * A section card. When a section has both a name and a sentence about it, the name is the
 * title and the sentence follows it; a step number sits beside the title.
 */
export function Panel({ label, title, aside, children }: { label?: string; title: string; aside?: ReactNode; children: ReactNode }) {
  const step = label?.startsWith('Step ') ? label : undefined;
  const name = label && !step ? label : title;
  const lead = label && !step ? title : undefined;
  return (
    <section className="nb-card">
      <div className="nb-card__head nb-card__head--wrap">
        <h2 className="nb-h2">{name}</h2>
        <span className="nb-card__aside">
          {step && <span className="nb-sub">{step}</span>}
          {aside}
        </span>
      </div>
      {lead && <p className="nb-card__lead">{lead}</p>}
      {children}
    </section>
  );
}

/** Rows of label and value. */
export function Facts({ rows }: { rows: { label: string; value: ReactNode; origin?: Origin }[] }) {
  return (
    <dl className="nb-rows nb-rows--split">
      {rows.map((r) => (
        <div key={r.label}>
          <dt>{r.label}</dt>
          <dd>
            {r.value}
            {r.origin && (
              <>
                {' '}
                <OriginChip origin={r.origin} />
              </>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** What a write did, read from its receipt. */
export function TxNote({ pending, confirmed, reverted, error, done }: { pending: boolean; confirmed: boolean; reverted: boolean; error: Error | null; done: string }) {
  if (error) {
    return (
      <p className="nb-notice nb-notice--danger" role="alert">
        {plainTxError(error.message, 'Nothing changed.')}
      </p>
    );
  }
  if (reverted) {
    return (
      <p className="nb-notice nb-notice--danger" role="alert">
        The transaction was refused on chain. Nothing changed.
      </p>
    );
  }
  if (pending) {
    return (
      <p className="nb-notice" role="status">
        Waiting for confirmation.
      </p>
    );
  }
  if (confirmed) {
    return (
      <p className="nb-notice" role="status">
        {done}
      </p>
    );
  }
  return null;
}
