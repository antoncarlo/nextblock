import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServerClient } from '@/lib/supabase-server';
import { diditConfigFromEnv, isNewerEvent, parseDiditEvent, verifyDiditWebhook } from '@/lib/identity/didit';
import { companyColumns, findIdentityRow, updateIdentityRow } from '@/lib/identity/store';
import { logApiError, logApiWarn } from '@/lib/api-log';

/** A business decision with many owners is large; far beyond this it is not a webhook. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

/**
 * Didit status webhooks. The signature is the only authentication: it must cover the whole
 * body and be fresh (see verifyDiditWebhook). A signed event only updates the cached status
 * of a session we opened; it never approves an application and never touches the chain.
 *
 * Answers 200 to anything signed that we do not act on (other event types, the child
 * sessions Didit opens for the people inside a business check, duplicates), so Didit does
 * not retry it. A storage failure answers 5xx, so it does.
 */
export async function POST(request: NextRequest) {
  const identity = diditConfigFromEnv(process.env);
  if (identity.state !== 'ready') {
    return NextResponse.json({ error: 'not available' }, { status: identity.state === 'off' ? 404 : 503 });
  }

  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'payload too large' }, { status: 413 });
  }
  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'payload too large' }, { status: 413 });
  }

  const verified = verifyDiditWebhook({
    rawBody,
    headers: request.headers,
    secret: identity.config.webhookSecret,
    now: Math.floor(Date.now() / 1000),
  });
  if (!verified.ok) {
    logApiWarn('kyb/identity/webhook', 'rejected', { code: verified.reason });
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const event = parseDiditEvent(verified.body);
  if (!event) return NextResponse.json({ received: true, applied: false });

  const supabase = getSupabaseServerClient();
  if (!supabase) return NextResponse.json({ error: 'unavailable' }, { status: 503 });

  try {
    const row = await findIdentityRow(supabase, event.sessionId);
    if (!row) return NextResponse.json({ received: true, applied: false });
    if (event.vendorData !== null && event.vendorData !== row.application_id) {
      logApiWarn('kyb/identity/webhook', 'vendor_data_mismatch', { code: 'VendorDataMismatch' });
      return NextResponse.json({ received: true, applied: false });
    }
    if (!isNewerEvent({ lastEventId: row.last_event_id, changedAt: row.provider_changed_at }, event)) {
      return NextResponse.json({ received: true, applied: false });
    }

    await updateIdentityRow(supabase, event.sessionId, {
      status: event.status,
      observed_environment: event.environment ?? row.observed_environment,
      provider_changed_at: event.changedAt,
      last_event_id: event.eventId,
      ...(event.company ? companyColumns(event.company) : {}),
    });
    return NextResponse.json({ received: true, applied: true });
  } catch (error) {
    logApiError('kyb/identity/webhook', 'storage_error', { code: error instanceof Error ? error.name : 'unknown' });
    return NextResponse.json({ error: 'storage error' }, { status: 500 });
  }
}
