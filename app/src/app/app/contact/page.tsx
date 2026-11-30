'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useAccount } from 'wagmi';
import { CONTACT_EMAIL, CONTACT_TOPICS, buildContactMailto } from '@/lib/contact';

const serif = "'Playfair Display', Georgia, serif";

/**
 * Contact: pick what you need, see what to include, write to NextBlock.
 * The page sends nothing itself, so it never claims a message was delivered.
 * Author: Anton Carlo Santoro
 */
export default function ContactPage() {
  const { address } = useAccount();
  const [topicId, setTopicId] = useState(CONTACT_TOPICS[0].id);
  const [copied, setCopied] = useState(false);
  const topic = CONTACT_TOPICS.find((t) => t.id === topicId) ?? CONTACT_TOPICS[0];

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(CONTACT_EMAIL);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="mx-auto grid gap-8 px-4 py-10 sm:px-6 md:py-14" style={{ maxWidth: 860 }}>
      <header>
        <p className="section-label" style={{ marginBottom: 6 }}>
          Contact
        </p>
        <h1
          style={{
            fontFamily: serif,
            fontSize: 'clamp(28px, 5vw, 40px)',
            fontWeight: 400,
            lineHeight: 1.15,
            color: 'var(--text-heading)',
          }}
        >
          Talk to NextBlock
        </h1>
        <p style={{ fontSize: 16, lineHeight: 1.6, color: 'var(--ink-soft)', maxWidth: '66ch', marginTop: 12 }}>
          Structuring a cession, discussing an SPV, becoming a Syndicate or getting help with an application all start
          with an e-mail to the team. Choose what you need and we will show what to include so we can answer in one round.
        </p>
      </header>

      <section className="px-5 py-6 glass sm:px-6" aria-labelledby="contact-topic-label">
        <label
          id="contact-topic-label"
          htmlFor="contact-topic"
          style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--ink)', marginBottom: 8 }}
        >
          What do you need?
        </label>
        <select
          id="contact-topic"
          value={topicId}
          onChange={(event) => {
            setTopicId(event.target.value);
            setCopied(false);
          }}
          className="w-full rounded-lg border border-gray-200 bg-white/70 px-3 py-2 text-sm text-gray-900 focus:border-gray-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
        >
          {CONTACT_TOPICS.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label} ({t.audience})
            </option>
          ))}
        </select>

        <p style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)', margin: '20px 0 8px' }}>Include in your message</p>
        <ul
          style={{
            listStyle: 'disc',
            margin: 0,
            paddingLeft: 20,
            display: 'grid',
            gap: 6,
            fontSize: 14,
            lineHeight: 1.5,
            color: 'var(--ink-soft)',
          }}
        >
          {topic.include.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <a href={buildContactMailto(topic, address)} className="text-sm glass-btn glass-btn-primary">
            Open an e-mail with these fields
          </a>
          <button type="button" onClick={copyAddress} className="text-sm glass-btn glass-btn-secondary">
            {copied ? 'Address copied' : 'Copy the address'}
          </button>
        </div>
        <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--ink-soft)', marginTop: 14 }} aria-live="polite">
          Or write directly to{' '}
          <span style={{ userSelect: 'all', fontWeight: 600, color: 'var(--accent-navy)' }}>{CONTACT_EMAIL}</span>. If the
          button does not open your mail program, copy the address.
        </p>
      </section>

      <p style={{ fontSize: 14, color: 'var(--ink-soft)' }}>
        Looking for the steps instead?{' '}
        <Link href="/app/start" className="hover:underline" style={{ color: 'var(--accent-navy)', fontWeight: 600 }}>
          See the steps for each participant
        </Link>
      </p>
    </div>
  );
}
