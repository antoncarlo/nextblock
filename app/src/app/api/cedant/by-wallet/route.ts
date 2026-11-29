import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServerClient } from '@/lib/supabase-server';
import { logApiError } from '@/lib/api-log';
import { authorizeCedantRead } from '@/lib/cedant/access';
import { verifyWalletSignature } from '@/lib/auth/wallet-signature';

/**
 * Look up the cedant application that belongs to a wallet.
 *
 * Used by the /app/cedant/dashboard route to load the cedant's own profile.
 *
 * Private: the caller proves it controls the wallet with a recent signature, sent in
 * headers (lib/cedant/access). No contact details are returned. Whether a wallet has a
 * cedant application at all is in the public status lookup, which holds no personal data.
 *
 * Returns 401 without that proof, 404 when no cedant application exists for the wallet.
 */
export async function GET(request: NextRequest) {
  const supabase = getSupabaseServerClient();
  if (!supabase) return NextResponse.json({ error: 'unavailable' }, { status: 503 });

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
    .select('id, status, company_name, jurisdiction, created_at')
    .eq('applicant_type', 'cedant')
    .ilike('wallet_address', wallet)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (appErr) {
    logApiError('cedant/by-wallet', 'app_read_failed', { code: appErr.code ?? 'unknown' });
    return NextResponse.json({ error: 'storage error' }, { status: 502 });
  }
  if (!app) return NextResponse.json({ error: 'no cedant application for wallet' }, { status: 404 });

  const { data: profile } = await supabase
    .from('cedant_profiles')
    .select(
      'policy_types, geo_scope, annual_premium_band, expected_ceded_capacity_usdc, primary_vault_address, vault_provisioned_at, vault_provisioned_by, notes',
    )
    .eq('application_id', app.id)
    .maybeSingle();

  // Only runs that prove something: the fixture provider's history is excluded.
  const { data: screening } = await supabase
    .from('sanctions_screening_runs')
    .select('result_code, match_count, ts')
    .eq('kyb_application_id', app.id)
    .eq('evidential', true)
    .order('ts', { ascending: false })
    .limit(1);

  // Last 5 audit-trail rows tied to this cedant's claims — surfaced as
  // a compact recent-activity feed on the dashboard. Joining on claim_id
  // would require knowing this cedant's claim ids; for now we filter by
  // the vault address (lowercased) which the audit decoder normalizes
  // into the row's `data.vault` for ClaimSubmitted events.
  let auditFeed: Array<{
    id: string;
    event_name: string;
    block_number: number;
    tx_hash: string;
    ts: string;
  }> = [];
  if (profile?.primary_vault_address) {
    const { data: auditRows } = await supabase
      .from('claim_audit_trail')
      .select('id, event_name, block_number, tx_hash, ts, data')
      .order('block_number', { ascending: false })
      .order('log_index', { ascending: false })
      .limit(50);
    const vaultLower = profile.primary_vault_address;
    auditFeed = (auditRows ?? [])
      .filter((r) => {
        const v = (r.data as { vault?: string } | null)?.vault;
        return typeof v === 'string' && v.toLowerCase() === vaultLower;
      })
      .slice(0, 5)
      .map(({ id, event_name, block_number, tx_hash, ts }) => ({ id, event_name, block_number, tx_hash, ts }));
  }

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
    auditFeed,
    vaultProvisioned: !!profile?.primary_vault_address,
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
