import type { SupabaseClient } from '@supabase/supabase-js';
import type { DiditDecision, IdentityRecord, IdentityStatus, IdentityEnvironment, RegistryCompany } from './didit';

/**
 * SERVER-ONLY access to kyb_identity_verifications (service role; RLS lets nobody else in).
 * Every function throws on a storage error: callers decide whether that blocks them.
 */

const TABLE = 'kyb_identity_verifications';

export interface IdentityRow {
  application_id: string;
  session_id: string;
  session_url: string;
  workflow_id: string;
  environment: IdentityEnvironment;
  observed_environment: IdentityEnvironment | null;
  status: IdentityStatus;
  provider_changed_at: number | null;
  last_event_id: string | null;
  company_name: string | null;
  company_registration_number: string | null;
  company_country_code: string | null;
  company_registry_status: string | null;
  company_from_registry: boolean | null;
  created_at: string;
  updated_at: string;
}

export function toRecord(row: IdentityRow): IdentityRecord {
  return {
    sessionId: row.session_id,
    sessionUrl: row.session_url,
    workflowId: row.workflow_id,
    environment: row.environment,
    observedEnvironment: row.observed_environment,
    status: row.status,
  };
}

export function companyColumns(company: RegistryCompany) {
  return {
    company_name: company.name,
    company_registration_number: company.registrationNumber,
    company_country_code: company.countryCode,
    company_registry_status: company.registryStatus,
    company_from_registry: company.fromRegistry,
  };
}

function fail(operation: string, code: string | undefined): never {
  const error = new Error(`identity storage: ${operation} failed (${code ?? 'unknown'})`);
  error.name = code ?? 'IdentityStorageError';
  throw error;
}

/** The sessions of one application, newest first. */
export async function loadIdentityRows(supabase: SupabaseClient, applicationId: string): Promise<IdentityRow[]> {
  const { data, error } = await supabase
    .from(TABLE)
    .select('*')
    .eq('application_id', applicationId)
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) fail('load', error.code);
  return (data ?? []) as IdentityRow[];
}

/** The newest session of each listed application. */
export async function loadLatestIdentityRows(
  supabase: SupabaseClient,
  applicationIds: string[],
): Promise<Map<string, IdentityRow>> {
  const latest = new Map<string, IdentityRow>();
  if (applicationIds.length === 0) return latest;
  const { data, error } = await supabase
    .from(TABLE)
    .select('*')
    .in('application_id', applicationIds)
    .order('created_at', { ascending: false })
    .limit(1000);
  if (error) fail('list', error.code);
  for (const row of (data ?? []) as IdentityRow[]) {
    if (!latest.has(row.application_id)) latest.set(row.application_id, row);
  }
  return latest;
}

export async function findIdentityRow(supabase: SupabaseClient, sessionId: string): Promise<IdentityRow | null> {
  const { data, error } = await supabase.from(TABLE).select('*').eq('session_id', sessionId).maybeSingle();
  if (error) fail('find', error.code);
  return (data as IdentityRow | null) ?? null;
}

export async function insertIdentityRow(
  supabase: SupabaseClient,
  row: Pick<IdentityRow, 'application_id' | 'session_id' | 'session_url' | 'workflow_id' | 'environment' | 'status'>,
): Promise<void> {
  const { error } = await supabase.from(TABLE).insert(row);
  if (error) fail('insert', error.code);
}

export async function updateIdentityRow(
  supabase: SupabaseClient,
  sessionId: string,
  changes: Partial<IdentityRow> & { used_for_approval_at?: string },
): Promise<void> {
  const { error } = await supabase.from(TABLE).update(changes).eq('session_id', sessionId);
  if (error) fail('update', error.code);
}

/** Store what the provider answered when asked directly (covers a lost webhook). */
export async function saveDecision(supabase: SupabaseClient, sessionId: string, decision: DiditDecision): Promise<void> {
  const changes: Partial<IdentityRow> = {};
  if (decision.status) changes.status = decision.status;
  if (decision.company) Object.assign(changes, companyColumns(decision.company));
  if (Object.keys(changes).length > 0) await updateIdentityRow(supabase, sessionId, changes);
}
