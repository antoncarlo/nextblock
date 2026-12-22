'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/** Pages of the old documentation that now live elsewhere. */
const MOVED: Record<string, string> = {
  'introduction/status': '/status',
  'introduction/gettingstarted': '/learn',
  'legal/terms': '/terms',
  'legal/privacy': '/privacy',
  'technical/faq': '/faq',
};

/**
 * The old documentation addressed its pages as /docs#/group/page. The part after the # never
 * reaches the server, so the redirect from /docs lands here and this sends the visitor on.
 * Author: Anton Carlo Santoro
 */
export function DocsHashRedirect({ paths }: { paths: string[] }) {
  const router = useRouter();

  useEffect(() => {
    const hash = window.location.hash;
    if (!hash.startsWith('#/')) return;
    const old = hash.slice(2).replace(/[/]+$/, '');
    const target = MOVED[old] ?? `/learn/${old}`;
    if (target === '/learn') {
      window.history.replaceState(null, '', '/learn');
    } else if (MOVED[old] || paths.includes(target)) {
      router.replace(target);
    }
  }, [paths, router]);

  return null;
}
