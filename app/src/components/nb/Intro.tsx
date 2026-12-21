'use client';

import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { engraving, type EngravingName } from '@/lib/nb/engravings';
import { cx } from './cx';

/**
 * The navy band that opens a page: the way back, the title, then the key figures. Behind
 * them an engraving, decorative and barely visible, that moves at a third of the page's
 * speed. Only its transform changes on scroll, so nothing is laid out again.
 */
export function Intro({
  children,
  image = 'ship',
  variant,
}: {
  children: ReactNode;
  image?: EngravingName;
  variant?: 'market';
}) {
  const art = engraving(image);
  const imageRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const el = imageRef.current;
    if (!el) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0;
    const move = () => {
      frame = 0;
      el.style.transform = `translate3d(0, ${Math.round(window.scrollY * 0.3)}px, 0)`;
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(move);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <section
      className={cx('nb-intro nb-on-navy', variant === 'market' && 'nb-intro--market')}
      style={
        {
          '--nb-engraving-opacity': art.opacity,
          '--nb-engraving-shift': art.shift,
          '--nb-engraving-ratio': art.ratio,
        } as CSSProperties
      }
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={imageRef} className="nb-intro__engraving" src={art.src} alt="" aria-hidden="true" decoding="async" />
      <div className="nb-wrap nb-intro__inner">{children}</div>
    </section>
  );
}

/** The key figures under a title: label above, value below, tabular. */
export function Figures({ items }: { items: ReadonlyArray<{ label: string; value: ReactNode }> }) {
  return (
    <dl className="nb-figures">
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
