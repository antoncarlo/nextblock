import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServerClient } from '@/lib/supabase-server';
import { logApiError } from '@/lib/api-log';
import { authorizeCedantRead } from '@/lib/cedant/access';
import { verifyWalletSignature } from '@/lib/auth/wallet-signature';

/**
 * Read a cedant application + profile snapshot.
 *
 * Private: the onboarding page reads it from the cedant's own browser. The caller proves
 * it controls the wallet named in the `wallet` query param with a recent signature, sent
 * in headers (lib/cedant/access), and only the application submitted from that wallet is
 * returned. No contact details are returned.
 *
 * For the Curator-facing review of cedant applications, use the
 * existing /api/kyb/applications listing (role-gated).
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const supabase = getSupabaseServerClient();
  if (!supabase) return NextResponse.json({ error: 'unavailable' }, { status: 503 });

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: 'invalid id' }, { status: 400 });
  }

  const wallet = request.nextUrl.searchParams.get('wallet');
  if (!wallet || !/^0x[0-9a-fA-F]{40}$/.test(wallet)) {
    return NextResponse.json({ error: 'wallet required' }, { status: 400 });
  }

  // The record is private: only the wallet it belongs to may read it, by signing.
  const access = await authorizeCedantRead({
    wallet,
    headers: request.headers,
    now: Math.floor(Date.now() / 1000),
    verifySignature: verifyWalletSignature,
  });
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: 401 });

  const { data: app, error: appErr } = await supabase
    .from('kyb_applications')
    .select('id, status, wallet_address, company_name, jurisdiction, created_at')
    .eq('id', id)
    .eq('applicant_type', 'cedant')
    .single();
  if (appErr || !app) {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }
  if (app.wallet_address.toLowerCase() !== wallet.toLowerCase()) {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }

  const { data: profile, error: profErr } = await supabase
    .from('cedant_profiles')
    .select(
      'policy_types, geo_scope, annual_premium_band, expected_ceded_capacity_usdc, primary_vault_address, vault_provisioned_at, vault_provisioned_by, notes',
    )
    .eq('application_id', id)
    .maybeSingle();
  if (profErr) {
    logApiError('cedant/read', 'profile_read_failed', { code: profErr.code ?? 'unknown' });
    return NextResponse.json({ error: 'storage error' }, { status: 502 });
  }

  // Has a real screening run already completed for this application? Runs by the
  // fixture provider are history, not evidence (evidential = false), so they never count.
  const { data: screening } = await supabase
    .from('sanctions_screening_runs')
    .select('result_code, match_count, ts')
    .eq('kyb_application_id', id)
    .eq('evidential', true)
    .order('ts', { ascending: false })
    .limit(1);

  return NextResponse.json({
    application: {
      id: app.id,
      status: app.status,
      companyName: app.company_name,
      jurisdiction: app.jurisdiction,
      createdAt: app.created_at,
    },
    profile,
    sanctions: screening?.[0] ?? null,
    // Convenience flag for the orchestrator UI: ready to provision a vault?
    readyForVault: app.status === 'approved' && !profile?.primary_vault_address,
    vaultProvisioned: !!profile?.primary_vault_address,
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
