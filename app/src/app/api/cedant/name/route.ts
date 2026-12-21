import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServerClient } from '@/lib/supabase-server';
import { logApiError } from '@/lib/api-log';
import { verifyOfferingCurator } from '@/lib/offering/auth';
import { approvedName, readNameProof, reinsurerNameAction } from '@/lib/cedant/names';

/**
 * The company name of the Reinsurer that ceded a portfolio.
 *
 * Private: the caller signs with its wallet and must hold the Syndicate role (or the
 * owner's) on chain. Only the name of an approved application is returned, nothing else
 * of the record. A wallet with no approved application answers with no name.
 */
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export async function GET(request: NextRequest) {
  const viewer = request.nextUrl.searchParams.get('viewer') ?? '';
  const wallet = request.nextUrl.searchParams.get('wallet') ?? '';
  if (!ADDRESS.test(viewer) || !ADDRESS.test(wallet)) {
    return NextResponse.json({ error: 'viewer and wallet required' }, { status: 400 });
  }

  const proof = readNameProof(request.headers);
  if (!proof) return NextResponse.json({ error: 'signature required' }, { status: 401 });
  const access = await verifyOfferingCurator(reinsurerNameAction(viewer), {
    address: viewer as `0x${string}`,
    timestamp: proof.timestamp,
    signature: proof.signature,
  });
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  const supabase = getSupabaseServerClient();
  if (!supabase) return NextResponse.json({ error: 'unavailable' }, { status: 503 });

  const { data, error } = await supabase
    .from('kyb_applications')
    .select('company_name')
    .eq('applicant_type', 'cedant')
    .eq('status', 'approved')
    .ilike('wallet_address', wallet)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) {
    logApiError('cedant/name', 'read_failed', { code: error.code ?? 'unknown' });
    return NextResponse.json({ error: 'storage error' }, { status: 502 });
  }

  return NextResponse.json({ name: approvedName(data) }, { headers: { 'Cache-Control': 'private, no-store' } });
}
