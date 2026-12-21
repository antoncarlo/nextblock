'use client';

import { useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react';

/**
 * Fades a card or section in as it scrolls into view: once, 12px, with a 40ms step between
 * neighbours (index). The gold part of a bar inside it (.nb-grow) advances at the same moment.
 */
export function Reveal({
  children,
  index = 0,
  className,
  as: Tag = 'div',
  style,
  ...rest
}: {
  children: ReactNode;
  index?: number;
  className?: string;
  as?: 'div' | 'section' | 'li' | 'article';
  style?: CSSProperties;
} & Omit<HTMLAttributes<HTMLElement>, 'className' | 'style' | 'children'>) {
  const ref = useRef<HTMLElement>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || shown) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShown(true);
          observer.disconnect();
        }
      },
      { rootMargin: '0px 0px -8% 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [shown]);

  return (
    <Tag
      {...rest}
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ref={ref as any}
      data-shown={shown}
      className={`nb-reveal${className ? ` ${className}` : ''}`}
      style={{ ...style, ['--nb-i' as string]: index % 6 }}
    >
      {children}
    </Tag>
  );
}
