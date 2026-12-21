import Link from 'next/link';
import type { ReactNode } from 'react';
import { ArrowLeft, Minus, Plus } from 'lucide-react';
import { cx } from './cx';

/** What a figure is: read from a contract, calculated, or an estimate. */
export type SourceKind = 'ON CHAIN' | 'COMPUTED' | 'ESTIMATE';

export function SourceLabel({ kind }: { kind: SourceKind }) {
  return <span className="nb-source">{kind}</span>;
}

export function Badge({ children }: { children: ReactNode }) {
  return <span className="nb-badge">{children}</span>;
}

/** A state is never colour alone: a dot and a word. */
export function Status({ children, tone = 'positive' }: { children: ReactNode; tone?: 'positive' | 'neutral' | 'danger' }) {
  return <span className={cx('nb-status', tone === 'neutral' && 'nb-status--neutral', tone === 'danger' && 'nb-status--danger')}>{children}</span>;
}

/** The way back, at the top of an inner page. */
export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="nb-back">
      <ArrowLeft size={18} aria-hidden="true" />
      {children}
    </Link>
  );
}

/** "Market / Vault name": the way back with the page named after it. */
export function Crumb({ href, parent, current }: { href: string; parent: string; current: string }) {
  return (
    <nav aria-label="Breadcrumb" className="nb-back nb-back--crumb" style={{ textDecoration: 'none' }}>
      <Link href={href} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: 'inherit', textDecoration: 'none' }}>
        <ArrowLeft size={18} aria-hidden="true" />
        {parent}
      </Link>
      <span aria-hidden="true">/</span>
      <span aria-current="page">{current}</span>
    </nav>
  );
}

/**
 * A thin bar. The value is always said in words next to it by the caller; the bar itself is
 * hidden from assistive technology. `mark` is a gold notch (a floor, a limit), in percent.
 */
export function Bar({
  value,
  tone = 'navy',
  mark,
  thin,
  grow,
}: {
  value: number;
  tone?: 'navy' | 'gold';
  mark?: number | readonly number[];
  thin?: boolean;
  grow?: boolean;
}) {
  const width = Math.max(0, Math.min(100, value));
  const marks = mark === undefined ? [] : typeof mark === 'number' ? [mark] : mark;
  return (
    <div className={cx('nb-bar', thin && 'nb-bar--thin')} aria-hidden="true">
      <span className={cx('nb-bar__fill', tone === 'gold' && 'nb-bar__fill--gold', grow && 'nb-grow')} style={{ width: `${width}%` }} />
      {marks.map((at) => (
        <span key={at} className="nb-bar__mark" style={{ left: `${Math.max(0, Math.min(100, at))}%` }} />
      ))}
    </div>
  );
}

/** A read that failed: said in the box it belongs to, with the way to try again. */
export function LoadError({ onRetry }: { onRetry?: () => void }) {
  return (
    <div role="alert" className="nb-notice">
      <span>We could not load this.</span>
      {onRetry && (
        <button type="button" className="nb-btn nb-btn--secondary nb-btn--sm" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** Nothing here yet: a short title and one action. */
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="nb-empty">
      <strong>{title}</strong>
      {children}
    </div>
  );
}

/** Questions that open on demand: the explanation stays out of the way of the product. */
export function Accordion({ items }: { items: ReadonlyArray<{ question: string; answer: string }> }) {
  return (
    <div className="nb-accordion">
      {items.map((item) => (
        <details key={item.question}>
          <summary>
            {item.question}
            <Plus size={18} aria-hidden="true" className="nb-accordion__plus" />
            <Minus size={18} aria-hidden="true" className="nb-accordion__minus" />
          </summary>
          <p>{item.answer}</p>
        </details>
      ))}
    </div>
  );
}
