import Link from 'next/link';
import { CONTACT_EMAIL, FOUNDER_CONTACT } from '@/lib/contact';
import type { SitePageEntry } from '@/lib/site/pages';
import { ContactForm } from './ContactForm';
import { SiteShell } from './SiteShell';

/**
 * Contact: a form that sends the message, and the direct address.
 * Author: Anton Carlo Santoro
 */
export function ContactPage({ page }: { page: SitePageEntry }) {
  return (
    <SiteShell current={page.nav} path={page.path}>
      <div className="intro">
        <picture>
          <source type="image/avif" srcSet="/site/img/letter-640.avif 640w, /site/img/letter-720.avif 720w, /site/img/letter-828.avif 828w, /site/img/letter-1080.avif 1080w, /site/img/letter-1440.avif 1440w" sizes="(max-width:900px) 64vw, 48vw" />
          <img
            className="pic"
            alt=""
            src="/site/img/letter-1080.webp"
            srcSet="/site/img/letter-640.webp 640w, /site/img/letter-1080.webp 1080w"
            sizes="(max-width:900px) 64vw, 48vw"
            width={3000}
            height={3000}
            fetchPriority="high"
            decoding="async"
          />
        </picture>
        <div className="wrap">
          <nav className="crumb" aria-label="Breadcrumb">
            <Link href="/">Home</Link> / <span aria-current="page">Contact</span>
          </nav>
          <h1>{page.h1}</h1>
        </div>
      </div>
      <div className="wrap body">
        <section className="blk">
          <h2>Write to us</h2>
          <ContactForm email={CONTACT_EMAIL} />
        </section>
        <section className="blk">
          <h2>Email</h2>
          <p>
            <a className="lk" href={`mailto:${CONTACT_EMAIL}`}>
              {CONTACT_EMAIL}
            </a>
          </p>
        </section>
        <section className="blk">
          <h2>{FOUNDER_CONTACT.name}</h2>
          <p>
            <a className="lk" href={`mailto:${FOUNDER_CONTACT.email}`}>
              {FOUNDER_CONTACT.email}
            </a>
          </p>
        </section>
      </div>
    </SiteShell>
  );
}
