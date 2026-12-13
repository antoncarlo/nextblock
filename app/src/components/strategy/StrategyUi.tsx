'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { OriginChip, type Origin } from '@/components/ui/OriginChip';
import { STRATEGY_STATUS_LABEL, type StrategyStatus } from '@/lib/strategy/figures';

export const pct = (bps: number | null | undefined) => (bps === null || bps === undefined ? '—' : `${(bps / 100).toFixed(2)}%`);

/** Dark band at the top of a strategy screen, as on the vault pages. */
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
  return (
    <div className="relative overflow-hidden" style={{ background: 'linear-gradient(135deg, #0F1218 0%, #1B3A6B 100%)', padding: '48px 32px 40px' }}>
      <div className="relative z-10 mx-auto" style={{ maxWidth: 1200 }}>
        <nav className="flex flex-wrap items-center gap-2 text-[13px]" style={{ color: 'rgba(255,255,255,0.5)' }} aria-label="Breadcrumb">
          {crumbs.map((c, i) => (
            <span key={c.label} className="flex items-center gap-2">
              {i > 0 && <span aria-hidden>/</span>}
              {c.href ? (
                <Link href={c.href} style={{ color: 'rgba(255,255,255,0.6)', textDecoration: 'none' }}>
                  {c.label}
                </Link>
              ) : (
                <span style={{ color: 'rgba(255,255,255,0.9)' }}>{c.label}</span>
              )}
            </span>
          ))}
        </nav>
        <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h1 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 'clamp(28px, 4vw, 40px)', fontWeight: 400, color: '#FFFFFF', lineHeight: 1.15 }}>{title}</h1>
              {badge}
            </div>
            {subtitle && <p className="mt-2 max-w-2xl text-sm" style={{ color: 'rgba(255,255,255,0.6)' }}>{subtitle}</p>}
          </div>
          {actions}
        </div>
        {stats.length > 0 && (
          <dl className="mt-8 grid gap-6 border-t pt-6 sm:grid-cols-3 lg:grid-cols-6" style={{ borderColor: 'rgba(255,255,255,0.12)' }}>
            {stats.map((s) => (
              <div key={s.label}>
                <dt className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider" style={{ color: 'rgba(255,255,255,0.45)' }}>
                  {s.label}
                </dt>
                <dd className="mt-1 flex items-center gap-2" style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 22, color: '#FFFFFF' }}>
                  {s.value}
                </dd>
                <div className="mt-1">
                  <OriginChip origin={s.origin} />
                </div>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}

const TONE: Record<StrategyStatus, { color: string; background: string }> = {
  live: { color: '#047857', background: 'rgba(4,120,87,0.12)' },
  funding: { color: '#1B3A6B', background: 'rgba(255,255,255,0.85)' },
  refunding: { color: '#B45309', background: 'rgba(180,83,9,0.12)' },
  draft: { color: '#4B5563', background: 'rgba(255,255,255,0.7)' },
  unknown: { color: '#4B5563', background: 'rgba(255,255,255,0.7)' },
};

export function StatusPill({ status }: { status: StrategyStatus }) {
  return (
    <span className="glass-pill" style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', padding: '3px 10px', borderRadius: 999, textTransform: 'uppercase', ...TONE[status] }}>
      {STRATEGY_STATUS_LABEL[status]}
    </span>
  );
}

/** A labelled section card. */
export function Panel({ label, title, aside, children }: { label?: string; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="card-institutional overflow-hidden">
      <div className="flex flex-wrap items-end justify-between gap-3" style={{ padding: '20px 20px 8px' }}>
        <div>
          {label && <p className="section-label" style={{ marginBottom: 4 }}>{label}</p>}
          <h2 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 20, fontWeight: 400, color: '#0F1218' }}>{title}</h2>
        </div>
        {aside}
      </div>
      <div style={{ padding: '8px 20px 20px' }}>{children}</div>
    </section>
  );
}

/** Rows of label and value. */
export function Facts({ rows }: { rows: { label: string; value: ReactNode; origin?: Origin }[] }) {
  return (
    <dl className="divide-y" style={{ borderColor: 'rgba(15,18,24,0.06)' }}>
      {rows.map((r) => (
        <div key={r.label} className="flex items-center justify-between gap-4 py-2 text-sm">
          <dt className="text-gray-500">{r.label}</dt>
          <dd className="flex items-center gap-2 text-right font-mono text-[13px] text-gray-900">
            {r.value}
            {r.origin && <OriginChip origin={r.origin} />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** What a write did, read from its receipt. */
export function TxNote({ pending, confirmed, reverted, error, done }: { pending: boolean; confirmed: boolean; reverted: boolean; error: Error | null; done: string }) {
  if (error) return <p className="glass-note glass-note-error mt-2 p-2 text-xs">{error.message.split('\n')[0]}</p>;
  if (reverted) return <p className="glass-note glass-note-error mt-2 p-2 text-xs">The transaction reverted: nothing changed on-chain.</p>;
  if (pending) return <p className="mt-2 text-xs text-gray-500">Waiting for the transaction to be mined.</p>;
  if (confirmed) return <p className="glass-note glass-note-ok mt-2 p-2 text-xs">{done}</p>;
  return null;
}
