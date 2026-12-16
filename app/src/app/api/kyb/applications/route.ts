import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServerClient } from '@/lib/supabase-server';
import { kybApplicationPayloadSchema, KYB_APPLICANT_TYPE_LABELS } from '@/lib/kyb/schema';
import { verifyOperatorAuth } from '@/lib/kyb/auth';
import { getEmailActorFromRequest } from '@/lib/app-auth/session';
import { clientIp, createSupabaseRateLimitStore, rateLimit } from '@/lib/rate-limit';
import { getEmailProvider } from '@/lib/email/provider';
import { renderKybApplicationEmail } from '@/lib/email/templates';
import { logApiError } from '@/lib/api-log';
import { identityForQueue } from '@/lib/identity/views';

/**
 * KYB applications collection.
 *
 *   POST  public submit (zod-validated, lands in status 'submitted')
 *   GET   operator-only listing (wallet signature + on-chain role check,
 *         or authorized email session with app-level RBAC)
 *
 * Fail-closed: without the server Supabase configuration every method returns
 * 503 "unavailable" instead of pretending state exists.
 */

export async function POST(request: NextRequest) {
  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json({ error: 'unavailable' }, { status: 503 });
  }

  // 5 submissions per IP per 10 minutes, shared across serverless instances.
  try {
    const limited = await rateLimit(
      'kyb-submit',
      clientIp(request),
      5,
      10 * 60 * 1000,
      createSupabaseRateLimitStore(supabase),
    );
    if (!limited.allowed) {
      return NextResponse.json(
        { error: 'too many requests' },
        { status: 429, headers: { 'Retry-After': String(limited.retryAfterSeconds) } },
      );
    }
  } catch (error) {
    logApiError('kyb/applications', 'rate_limit_storage_error', { code: error instanceof Error ? error.name : 'unknown' });
    return NextResponse.json({ error: 'storage error' }, { status: 502 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'invalid JSON' }, { status: 400 });
  }

  const parsed = kybApplicationPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'validation failed', issues: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`) },
      { status: 400 },
    );
  }
  const p = parsed.data;

  const { data, error } = await supabase
    .from('kyb_applications')
    .insert({
      applicant_type: p.applicantType,
      wallet_address: p.walletAddress,
      company_name: p.companyName,
      legal_entity_type: p.legalEntityType,
      jurisdiction: p.jurisdiction,
      license_number: p.licenseNumber || null,
      declared_portfolio: p.declaredPortfolio || null,
      contact_name: p.contactName,
      contact_email: p.contactEmail,
      website: p.website || null,
      description: p.description || null,
      chain_id: p.chainId,
      status: 'submitted',
    })
    .select('id, status, created_at')
    .single();

  if (error) {
    // Partial unique index: one active application per wallet+type.
    if (error.code === '23505') {
      return NextResponse.json(
        { error: 'an active application already exists for this wallet and role' },
        { status: 409 },
      );
    }
    logApiError('kyb/applications', 'submit_storage_error', { code: error.code });
    return NextResponse.json({ error: 'storage error' }, { status: 502 });
  }

  // Best-effort admin alert so the reviewer learns "who is asking for what"
  // without polling the queue. The inserted row above is the durable record;
  // this send NEVER blocks or fails the submission. No-op in mock mode
  // (default); delivers real email once EMAIL_PROVIDER + KYB_NOTIFY_EMAIL
  // are configured. Fired inline (not via cron) so it works on the free tier.
  const notifyTo = process.env.KYB_NOTIFY_EMAIL;
  if (notifyTo) {
    try {
      const email = renderKybApplicationEmail({
        applicantTypeLabel: KYB_APPLICANT_TYPE_LABELS[p.applicantType],
        companyName: p.companyName,
        jurisdiction: p.jurisdiction,
        contactName: p.contactName,
        contactEmail: p.contactEmail,
        declaredPortfolio: p.declaredPortfolio || null,
        appUrl: process.env.NEXT_PUBLIC_APP_URL ?? 'https://nextblock.finance',
      });
      const sent = await getEmailProvider().send({
        to: notifyTo,
        subject: email.subject,
        text: email.text,
        html: email.html,
      });
      if (!sent.ok && sent.provider !== 'none') {
        logApiError('kyb/applications', 'admin_notify_not_sent', { code: sent.reason ?? 'unknown' });
      }
    } catch (err) {
      logApiError('kyb/applications', 'admin_notify_failed', {
        code: err instanceof Error ? err.name : 'unknown',
      });
    }
  }

  return NextResponse.json({ id: data.id, status: data.status, createdAt: data.created_at }, { status: 201 });
}

export async function GET(request: NextRequest) {
  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json({ error: 'unavailable' }, { status: 503 });
  }

  const address = request.headers.get('x-kyb-address');
  const timestamp = Number(request.headers.get('x-kyb-timestamp'));
  const signature = request.headers.get('x-kyb-signature');

  if (address && signature && Number.isInteger(timestamp)) {
    const auth = await verifyOperatorAuth('list', {
      address: address as `0x${string}`,
      timestamp,
      signature: signature as `0x${string}`,
    });
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
  } else {
    const emailAuth = await getEmailActorFromRequest(request, ['admin', 'kyb_operator', 'reviewer']);
    if (!emailAuth.ok) {
      return NextResponse.json({ error: emailAuth.error }, { status: emailAuth.status });
    }
  }

  const { data: applications, error } = await supabase
    .from('kyb_applications')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) {
    logApiError('kyb/applications', 'list_storage_error', { code: error.code });
    return NextResponse.json({ error: 'storage error' }, { status: 502 });
  }

  const { data: events } = await supabase
    .from('kyb_review_events')
    .select('*')
    .order('created_at', { ascending: true })
    .limit(1000);

  const identity = await identityForQueue(supabase, (applications ?? []).map(a => a.id as string));

  return NextResponse.json({ applications: applications ?? [], events: events ?? [], identity });
}
