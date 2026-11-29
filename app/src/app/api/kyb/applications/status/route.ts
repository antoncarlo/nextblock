import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServerClient } from '@/lib/supabase-server';
import { logApiError } from '@/lib/api-log';
import { identityForApplicant } from '@/lib/identity/views';

/**
 * Minimal public status lookup for the apply page and the app-wide reminder: given a
 * wallet, returns ONLY applicant type, status, identity-verification status and
 * timestamps. No PII (company, contacts, documents) ever leaves this endpoint; full
 * records are operator-only. Without a wallet it only says whether company verification
 * is offered, which the application form needs before anyone connects.
 */
export async function GET(request: NextRequest) {
  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json({ available: false, applications: [] }, { status: 503 });
  }

  const wallet = request.nextUrl.searchParams.get('wallet');
  if (wallet === null) {
    const { provider } = await identityForApplicant(supabase, []);
    return NextResponse.json({ available: true, identity: provider, applications: [] });
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) {
    return NextResponse.json({ error: 'invalid wallet' }, { status: 400 });
  }

  const { data, error } = await supabase
    .from('kyb_applications')
    .select('id, applicant_type, status, created_at, updated_at')
    .ilike('wallet_address', wallet)
    .order('created_at', { ascending: false })
    .limit(10);
  if (error) {
    logApiError('kyb/applications/status', 'storage_error', { code: error.code });
    return NextResponse.json({ available: false, applications: [] }, { status: 502 });
  }

  const identity = await identityForApplicant(supabase, (data ?? []).map(a => a.id as string));

  // Application ids are used server-side only; none is returned.
  return NextResponse.json({
    available: true,
    identity: identity.provider,
    applications: (data ?? []).map(a => ({
      applicantType: a.applicant_type,
      status: a.status,
      verification: identity.statusOf(a.id as string),
      createdAt: a.created_at,
      updatedAt: a.updated_at,
    })),
  });
}
