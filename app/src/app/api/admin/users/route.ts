import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServerClient } from '@/lib/supabase-server';
import { verifyOperatorAuth } from '@/lib/kyb/auth';
import { getEmailActorFromRequest } from '@/lib/app-auth/session';
import { logApiError } from '@/lib/api-log';
import { snapshotFromRows, type RawRegistryRows, type RegistrySource } from '@/lib/admin/user-registry';

/**
 * Operator registry of users: the records the application already keeps, read-only.
 *
 *   GET  same operator authentication as the KYB queue: a fresh wallet signature of
 *        "users:list" from a wallet holding KYC_OPERATOR_ROLE or OWNER_ROLE on
 *        ProtocolRoles (or linked to an authorised account), or an e-mail session with
 *        the admin, kyb_operator or reviewer role.
 *
 * Nothing is written. Hosted verification links, provider session ids and raw provider
 * payloads are not selected. A table that cannot be read is reported as unavailable,
 * so the console can say which records are missing instead of showing them as empty.
 */

const LIMIT = 1000;

const SELECTS: Record<RegistrySource, string> = {
  kyb_applications:
    'id, applicant_type, wallet_address, company_name, legal_entity_type, jurisdiction, license_number, contact_name, contact_email, status, created_at, updated_at',
  kyb_review_events: 'id, application_id, actor_address, actor_email, actor_method, from_status, to_status, note, created_at',
  kyb_identity_verifications:
    'application_id, status, environment, observed_environment, company_name, company_registration_number, company_country_code, company_registry_status, used_for_approval_at, created_at, updated_at',
  sanctions_screening_runs: 'kyb_application_id, subject_name, provider, result_code, match_count, ts',
  app_users: 'id, email, display_name, status, created_at',
  app_user_roles: 'user_id, role',
  app_user_wallets: 'user_id, wallet_address, label, is_primary, created_at',
  notifications: 'recipient_addr, kind, message, read_at, created_at',
};

const ORDER: Partial<Record<RegistrySource, string>> = {
  kyb_applications: 'created_at',
  kyb_review_events: 'created_at',
  kyb_identity_verifications: 'created_at',
  sanctions_screening_runs: 'ts',
  app_users: 'created_at',
  notifications: 'created_at',
};

export async function GET(request: NextRequest) {
  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json({ error: 'unavailable' }, { status: 503 });
  }

  const address = request.headers.get('x-kyb-address');
  const timestamp = Number(request.headers.get('x-kyb-timestamp'));
  const signature = request.headers.get('x-kyb-signature');

  if (address && signature && Number.isInteger(timestamp)) {
    const auth = await verifyOperatorAuth('users:list', {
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

  const sources = Object.keys(SELECTS) as RegistrySource[];
  const results = await Promise.all(
    sources.map(async (source) => {
      let q = supabase.from(source).select(SELECTS[source]);
      const order = ORDER[source];
      if (order) q = q.order(order, { ascending: false });
      const { data, error } = await q.limit(LIMIT);
      if (error) {
        logApiError('admin/users', 'read_error', { code: `${source}:${error.code ?? 'unknown'}` });
        return [source, null] as const;
      }
      return [source, (data ?? []) as unknown[]] as const;
    }),
  );

  const raw: RawRegistryRows = Object.fromEntries(results);
  const truncated = results.filter(([, rows]) => rows !== null && rows.length >= LIMIT).map(([s]) => s);
  return NextResponse.json({ snapshot: snapshotFromRows(raw), truncated });
}
