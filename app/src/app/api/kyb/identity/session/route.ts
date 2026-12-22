import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServerClient } from '@/lib/supabase-server';
import { identityAuthMessage, isTimestampWithinWindow, kybIdentityRequestSchema } from '@/lib/kyb/schema';
import { consumeNonce, createSupabaseNonceStore } from '@/lib/kyb/nonces';
import { verifyWalletSignature } from '@/lib/auth/wallet-signature';
import { clientIp, createSupabaseRateLimitStore, rateLimit } from '@/lib/rate-limit';
import { createDiditSession, diditConfigFromEnv, getDiditDecision, planSession } from '@/lib/identity/didit';
import { insertIdentityRow, loadIdentityRows, saveDecision, toRecord } from '@/lib/identity/store';
import { logApiError } from '@/lib/api-log';
import { PRIVACY_NOTICE_VERSION } from '@/lib/legal/controller';

export const maxDuration = 30;

/**
 * Open (or resume) the identity verification of the caller's own KYB application.
 *
 * Only the application's wallet can do this: it signs identityAuthMessage with a
 * single-use nonce. Without that, anyone could open a session for someone else's
 * application and complete it with other documents. Sessions are reused while they can
 * still be completed, and capped per application, because each can cost a registry check.
 *
 * The response carries the hosted verification link. Nothing about the application
 * itself is returned.
 */
export async function POST(request: NextRequest) {
  const identity = diditConfigFromEnv(process.env);
  if (identity.state === 'off') {
    return NextResponse.json({ error: 'identity verification is not available' }, { status: 404 });
  }
  if (identity.state === 'misconfigured') {
    logApiError('kyb/identity/session', 'misconfigured', { code: 'DiditMisconfigured' });
    return NextResponse.json({ error: 'identity verification is not available' }, { status: 503 });
  }
  const { config } = identity;

  const supabase = getSupabaseServerClient();
  if (!supabase) return NextResponse.json({ error: 'unavailable' }, { status: 503 });

  try {
    const limited = await rateLimit('kyb-identity', clientIp(request), 10, 10 * 60 * 1000, createSupabaseRateLimitStore(supabase));
    if (!limited.allowed) {
      return NextResponse.json(
        { error: 'too many requests' },
        { status: 429, headers: { 'Retry-After': String(limited.retryAfterSeconds) } },
      );
    }
  } catch (error) {
    logApiError('kyb/identity/session', 'rate_limit_storage_error', { code: error instanceof Error ? error.name : 'unknown' });
    return NextResponse.json({ error: 'storage error' }, { status: 502 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'invalid JSON' }, { status: 400 });
  }
  const parsed = kybIdentityRequestSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'validation failed' }, { status: 400 });
  const { applicantType, walletAddress, timestamp, nonce, noticeVersion, signature } = parsed.data;

  if (noticeVersion !== PRIVACY_NOTICE_VERSION) {
    return NextResponse.json({ error: 'the privacy notice has changed: reload the page and read it again' }, { status: 409 });
  }
  if (!isTimestampWithinWindow(timestamp, Math.floor(Date.now() / 1000))) {
    return NextResponse.json({ error: 'signature expired' }, { status: 401 });
  }
  const signed = await verifyWalletSignature({
    address: walletAddress as `0x${string}`,
    message: identityAuthMessage(applicantType, walletAddress, timestamp, nonce, noticeVersion),
    signature: signature as `0x${string}`,
  });
  if (!signed) return NextResponse.json({ error: 'invalid signature' }, { status: 401 });

  try {
    if (!(await consumeNonce(walletAddress, nonce, createSupabaseNonceStore(supabase)))) {
      return NextResponse.json({ error: 'nonce invalid, expired or already used; retry' }, { status: 401 });
    }
  } catch (error) {
    logApiError('kyb/identity/session', 'nonce_storage_error', { code: error instanceof Error ? error.name : 'unknown' });
    return NextResponse.json({ error: 'storage error' }, { status: 502 });
  }

  const { data: application, error: applicationError } = await supabase
    .from('kyb_applications')
    .select('id')
    .ilike('wallet_address', walletAddress)
    .eq('applicant_type', applicantType)
    .in('status', ['submitted', 'under_review', 'needs_info'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (applicationError) {
    logApiError('kyb/identity/session', 'application_lookup_error', { code: applicationError.code });
    return NextResponse.json({ error: 'storage error' }, { status: 502 });
  }
  if (!application) {
    return NextResponse.json({ error: 'no open application for this wallet and role' }, { status: 404 });
  }
  const applicationId = application.id as string;

  try {
    const rows = await loadIdentityRows(supabase, applicationId);

    // A webhook can be lost. Before deciding what to do with the newest session, ask
    // Didit where it stands; if that fails, the stored state is used.
    const newest = rows[0];
    if (newest && !['declined', 'expired', 'abandoned', 'kyc_expired'].includes(newest.status)) {
      try {
        const decision = await getDiditDecision(config, newest.session_id);
        await saveDecision(supabase, newest.session_id, decision);
        if (decision.status) newest.status = decision.status;
      } catch (error) {
        logApiError('kyb/identity/session', 'refresh_failed', { code: error instanceof Error ? error.name : 'unknown' });
      }
    }

    const plan = planSession(rows.map(toRecord), config);
    if (plan.action === 'resume') return NextResponse.json({ action: 'redirect', url: plan.record.sessionUrl });
    if (plan.action === 'wait') return NextResponse.json({ action: 'wait', status: 'in_review' });
    if (plan.action === 'done') return NextResponse.json({ action: 'done', status: 'approved' });
    if (plan.action === 'limit') {
      return NextResponse.json(
        { error: 'no more verification attempts for this application; contact NextBlock' },
        { status: 429 },
      );
    }

    const appUrl = (process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin).replace(/\/$/, '');
    const session = await createDiditSession(config, { vendorData: applicationId, callback: `${appUrl}/app/apply` });
    await insertIdentityRow(supabase, {
      application_id: applicationId,
      session_id: session.sessionId,
      session_url: session.url,
      workflow_id: config.kybWorkflowId,
      environment: config.environment,
      status: session.status,
    });
    return NextResponse.json({ action: 'redirect', url: session.url });
  } catch (error) {
    const provider = error instanceof Error && error.name === 'DiditApiError';
    logApiError('kyb/identity/session', provider ? 'provider_error' : 'storage_error', {
      code: error instanceof Error ? error.name : 'unknown',
      context: provider ? { httpStatus: (error as unknown as { status: number }).status } : undefined,
    });
    return NextResponse.json(
      {
        error: provider
          ? `the verification provider refused the request (code ${(error as unknown as { status: number }).status}), retry later`
          : error instanceof Error && error.name === 'TimeoutError'
            ? 'the verification provider did not answer in time, retry later'
            : 'storage error',
      },
      { status: 502 },
    );
  }
}
