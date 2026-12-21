'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useAccount } from 'wagmi';
import { Intro } from '@/components/nb/Intro';
import { CONTACT_EMAIL, CONTACT_TOPICS, buildContactMailto } from '@/lib/contact';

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
    <>
      <Intro>
        <h1 className="nb-title">Talk to NextBlock</h1>
        <p className="nb-lead">
          Ceding a portfolio, becoming a Syndicate or getting help with an application all start with an e-mail to the
          team. Choose what you need and we show what to include, so we can answer in one round.
        </p>
      </Intro>
      <div className="nb-wrap nb-body nb-narrow nb-stack">
        <section className="nb-card">
          <div className="nb-field">
            <label className="nb-label" htmlFor="contact-topic">
              What do you need?
            </label>
            <select
              id="contact-topic"
              value={topicId}
              onChange={(event) => {
                setTopicId(event.target.value);
                setCopied(false);
              }}
              className="nb-input"
            >
              {CONTACT_TOPICS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label} ({t.audience})
                </option>
              ))}
            </select>
          </div>

          <h2 className="nb-h3 mt-6">Include in your message</h2>
          <ul className="nb-bullets">
            {topic.include.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>

          <div className="nb-actions">
            <a href={buildContactMailto(topic, address)} className="nb-btn nb-btn--primary">
              Open an e-mail with these points
            </a>
            <button type="button" onClick={copyAddress} className="nb-btn nb-btn--secondary">
              {copied ? 'Address copied' : 'Copy the address'}
            </button>
          </div>
          <p className="nb-sheet__note" aria-live="polite">
            Or write to <strong className="nb-selectable">{CONTACT_EMAIL}</strong>. If the button does not open your
            mail program, copy the address.
          </p>
        </section>

        <p>
          Looking to join instead?{' '}
          <Link href="/app/apply" className="nb-link">
            Get access
          </Link>
        </p>
      </div>
    </>
  );
}
