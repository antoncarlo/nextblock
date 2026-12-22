import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logApiError } from '@/lib/api-log';
import { CONTACT_EMAIL } from '@/lib/contact';
import { getEmailProvider } from '@/lib/email/provider';
import { clientIp, createSupabaseRateLimitStore, rateLimit } from '@/lib/rate-limit';
import { CONTACT_SUBJECTS } from '@/lib/site/contact-form';
import { getSupabaseServerClient } from '@/lib/supabase-server';

/**
 * The contact form of the public site. The message is sent to the published address with the
 * visitor's address as reply-to. If no mail provider is configured the answer says so: the form
 * never reports a message as sent when it was not.
 * Author: Anton Carlo Santoro
 */
const bodySchema = z.object({
  name: z.string().trim().min(2).max(120),
  company: z.string().trim().min(2).max(160),
  email: z.string().trim().email().max(200),
  subject: z.enum(CONTACT_SUBJECTS),
  message: z.string().trim().min(10).max(5000),
  // Left empty by people; filled in by scripts that complete every field.
  website: z.string().max(0).optional(),
});

/** Five messages an hour from one address. */
const LIMIT = 5;
const WINDOW_MS = 60 * 60 * 1000;

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'invalid' }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'invalid' }, { status: 400 });
  const { name, company, email, subject, message } = parsed.data;

  try {
    const supabase = getSupabaseServerClient();
    const limited = await rateLimit(
      'site-contact',
      clientIp(request),
      LIMIT,
      WINDOW_MS,
      supabase ? createSupabaseRateLimitStore(supabase) : undefined,
    );
    if (!limited.allowed) {
      return NextResponse.json(
        { error: 'rate_limited' },
        { status: 429, headers: { 'Retry-After': String(limited.retryAfterSeconds) } },
      );
    }

    const result = await getEmailProvider().send({
      to: CONTACT_EMAIL,
      replyTo: email,
      subject: `Website contact: ${subject} (${company})`,
      text: [`Name: ${name}`, `Company: ${company}`, `Email: ${email}`, `About: ${subject}`, '', message].join(String.fromCharCode(10)),
    });
    if (!result.ok) {
      logApiError('site-contact', 'not_sent', { context: { provider: result.provider, reason: result.reason ?? 'unknown' } });
      return NextResponse.json({ error: 'not_sent' }, { status: 503 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    logApiError('site-contact', 'send_failed', { context: { reason: error instanceof Error ? error.message : 'unknown' } });
    return NextResponse.json({ error: 'not_sent' }, { status: 503 });
  }
}
