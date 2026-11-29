import type { SupabaseClient } from '@supabase/supabase-js';
import { isProduction } from '@/lib/providers/production';
import { logApiError } from '@/lib/api-log';
import { diditConfigFromEnv, evaluateIdentityGate, type IdentityStatus } from './didit';
import { loadLatestIdentityRows, type IdentityRow } from './store';
import type { QueueIdentity, ApplicantIdentityProvider } from './types';

/**
 * SERVER-ONLY read views of identity verification for the two screens that show it.
 * Both degrade to "no data" on a storage error: showing the KYB queue or an applicant's
 * status must never depend on this table.
 */

async function latestRows(supabase: SupabaseClient, ids: string[], context: string): Promise<Map<string, IdentityRow> | null> {
  try {
    return await loadLatestIdentityRows(supabase, ids);
  } catch (error) {
    logApiError(context, 'identity_storage_error', { code: error instanceof Error ? error.name : 'unknown' });
    return null;
  }
}

/** For the operator queue. The hosted session link is not included: it is a capability. */
export async function identityForQueue(supabase: SupabaseClient, applicationIds: string[]): Promise<QueueIdentity> {
  const configState = diditConfigFromEnv(process.env);
  const gate = evaluateIdentityGate({
    configState,
    production: isProduction(process.env),
    applicationId: '',
    record: null,
    decision: null,
  });
  const view: QueueIdentity = {
    state: configState.state,
    environment: configState.state === 'ready' ? configState.config.environment : null,
    enforced: gate.enforced,
    available: true,
    byApplication: {},
  };
  if (configState.state === 'off') return view;

  const rows = await latestRows(supabase, applicationIds, 'kyb/applications');
  if (!rows) return { ...view, available: false };
  for (const [applicationId, row] of rows) {
    view.byApplication[applicationId] = {
      status: row.status,
      environment: row.observed_environment ?? row.environment,
      updatedAt: row.updated_at,
      company: {
        name: row.company_name,
        registrationNumber: row.company_registration_number,
        countryCode: row.company_country_code,
        registryStatus: row.company_registry_status,
        fromRegistry: row.company_from_registry,
      },
    };
  }
  return view;
}

/** For the applicant's own status line: whether verification is offered, and where it stands. */
export async function identityForApplicant(
  supabase: SupabaseClient,
  applicationIds: string[],
): Promise<{ provider: ApplicantIdentityProvider; statusOf: (applicationId: string) => IdentityStatus | null }> {
  const configState = diditConfigFromEnv(process.env);
  if (configState.state !== 'ready') {
    return { provider: { available: false, testMode: false }, statusOf: () => null };
  }
  const { config } = configState;
  const rows = await latestRows(supabase, applicationIds, 'kyb/applications/status');
  if (!rows) return { provider: { available: false, testMode: false }, statusOf: () => null };
  return {
    provider: { available: true, testMode: config.environment === 'sandbox' },
    statusOf: (applicationId) => {
      const row = rows.get(applicationId);
      return row && row.environment === config.environment && row.workflow_id === config.kybWorkflowId ? row.status : null;
    },
  };
}
