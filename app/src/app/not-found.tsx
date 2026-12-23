import type { Metadata } from 'next';
import Link from 'next/link';
import { SiteShell } from '@/components/site/SiteShell';

export const metadata: Metadata = {
  title: { absolute: 'Page not found | NextBlock' },
  description: 'This address does not lead to a page on nextblock.finance.',
  robots: { index: false, follow: true },
};

const WAYS_ON = [
  { href: '/how-it-works', label: 'How a vault works', hint: 'From portfolio to payment' },
  { href: '/learn', label: 'Learn', hint: 'Every guide in one place' },
  { href: '/faq', label: 'FAQ', hint: 'The questions we hear most' },
  { href: '/status', label: 'Network and contracts', hint: 'The network in use and where to check' },
  { href: '/app/contact', label: 'Contact', hint: 'Write to us' },
];

/** Shown for any address that is not a page. Author: Anton Carlo Santoro */
export default function NotFound() {
  return (
    <SiteShell current={null} path="/404">
      <div className="intro">
        <div className="wrap">
          <nav className="crumb" aria-label="Breadcrumb">
            <Link href="/">Home</Link> / <span aria-current="page">Page not found</span>
          </nav>
          <h1>This page does not exist</h1>
          <p className="ans">The address may be old or mistyped. These pages answer most questions.</p>
          <div className="cta">
            <Link className="btn w" href="/">
              Back to home
            </Link>
          </div>
        </div>
      </div>
      <div className="wrap nf">
        <ul>
          {WAYS_ON.map((w) => (
            <li key={w.href}>
              <a href={w.href}>
                <b>{w.label}</b>
                <span>{w.hint}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </SiteShell>
  );
}
