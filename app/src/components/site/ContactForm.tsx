'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { CONTACT_SUBJECTS } from '@/lib/site/contact-form';

type Status = 'idle' | 'sending' | 'sent' | 'failed' | 'limited';
type Field = 'name' | 'company' | 'email' | 'message';

const EMAIL_SHAPE = /^[^ @]+@[^ @]+[.][^ @]+$/;

/**
 * Contact form of the public site. It sends the message through the site and says plainly whether
 * it left: a confirmation when it did; when it did not, the same message ready in the visitor's own
 * mail program, and the direct address.
 * Author: Anton Carlo Santoro
 */
export function ContactForm({ email }: { email: string }) {
  const [status, setStatus] = useState<Status>('idle');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [sentTo, setSentTo] = useState('');
  // When the site could not send it, the same message is handed to the visitor's own mail program.
  const [byMail, setByMail] = useState(`mailto:${email}`);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const value = (key: string) => String(data.get(key) ?? '').trim();
    const found: Partial<Record<Field, string>> = {};
    if (value('name').length < 2) found.name = 'Enter your name.';
    if (value('company').length < 2) found.company = 'Enter your company.';
    if (!EMAIL_SHAPE.test(value('email'))) found.email = 'Enter a work email address.';
    if (value('message').length < 10) found.message = 'Write a few words about what you need.';
    setErrors(found);
    const first = (Object.keys(found) as Field[])[0];
    if (first) {
      form.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
      return;
    }

    setStatus('sending');
    setByMail(
      `mailto:${email}?subject=${encodeURIComponent(`Website contact: ${value('subject')} (${value('company')})`)}&body=${encodeURIComponent(
        [`Name: ${value('name')}`, `Company: ${value('company')}`, '', value('message')].join(String.fromCharCode(10)),
      )}`,
    );
    try {
      const response = await fetch('/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: value('name'),
          company: value('company'),
          email: value('email'),
          subject: value('subject'),
          message: value('message'),
          website: value('website'),
        }),
      });
      if (response.ok) {
        setSentTo(value('email'));
        setStatus('sent');
        form.reset();
      } else {
        setStatus(response.status === 429 ? 'limited' : 'failed');
      }
    } catch {
      setStatus('failed');
    }
  }

  const describe = (field: Field) => (errors[field] ? `contact-${field}-error` : undefined);
  const problem = (field: Field) =>
    errors[field] ? (
      <span className="e" id={`contact-${field}-error`}>
        {errors[field]}
      </span>
    ) : null;

  return (
    <form className="form" onSubmit={onSubmit} noValidate>
      <label>
        Name
        <input name="name" autoComplete="name" required aria-invalid={Boolean(errors.name)} aria-describedby={describe('name')} />
        {problem('name')}
      </label>
      <label>
        Company
        <input name="company" autoComplete="organization" required aria-invalid={Boolean(errors.company)} aria-describedby={describe('company')} />
        {problem('company')}
      </label>
      <label>
        Work email
        <input name="email" type="email" autoComplete="email" required aria-invalid={Boolean(errors.email)} aria-describedby={describe('email')} />
        {problem('email')}
      </label>
      <label>
        I am writing about
        <select name="subject" defaultValue={CONTACT_SUBJECTS[0]}>
          {CONTACT_SUBJECTS.map((subject) => (
            <option key={subject}>{subject}</option>
          ))}
        </select>
      </label>
      <label className="f">
        Message
        <textarea name="message" required aria-invalid={Boolean(errors.message)} aria-describedby={describe('message')} />
        {problem('message')}
      </label>
      <div className="hp" aria-hidden="true">
        <label>
          Website
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <div className="f">
        <button className="btn n" type="submit" disabled={status === 'sending'}>
          {status === 'sending' ? 'Sending' : 'Send message'}
        </button>
        <p className="fine">
          We use these details only to reply. <Link href="/privacy">Privacy policy</Link>
        </p>
      </div>
      <div className="f" role="status" aria-live="polite">
        {status === 'sent' && <p className="note ok">Message sent. We will reply to {sentTo}.</p>}
        {status === 'failed' && (
          <p className="note err">
            Your message was not sent from this page. <a href={byMail}>Send it from your mail program</a>, already written, or
            write to <a href={`mailto:${email}`}>{email}</a>.
          </p>
        )}
        {status === 'limited' && (
          <p className="note err">
            Too many messages from this connection. Try again in an hour, or write to <a href={`mailto:${email}`}>{email}</a>.
          </p>
        )}
      </div>
    </form>
  );
}
