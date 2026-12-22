'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';

/**
 * A page reached by following a link opens from its top, on the public site and in the
 * application. Going back or forward keeps the place the browser remembers, and a link to a
 * section of a page (with a #) goes to that section.
 * Author: Anton Carlo Santoro
 */
let followedAt = 0;

export function PageTop() {
  const pathname = usePathname();

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.('a');
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      const href = anchor.getAttribute('href');
      if (href && href.startsWith('/') && !href.startsWith('//') && !href.includes('#')) followedAt = Date.now();
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  useEffect(() => {
    if (Date.now() - followedAt > 8000) return;
    followedAt = 0;
    if (!window.location.hash) window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [pathname]);

  return null;
}
