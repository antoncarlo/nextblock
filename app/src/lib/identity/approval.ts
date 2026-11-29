import type { SupabaseClient } from '@supabase/supabase-js';
import { isProduction } from '@/lib/providers/production';
import { logApiError } from '@/lib/api-log';
import { diditConfigFromEnv, evaluateIdentityGate, getDiditDecision, type DiditDecision, type IdentityGate } from './didit';
import { loadIdentityRows, saveDecision, toRecord } from './store';

/**
 * SERVER-ONLY: may this application be approved, as far as identity goes?
 *
 * When the gate does not decide (provider off, or sandbox on production) it answers
 * without touching storage or the provider. Otherwise the application's newest session is
 * re-read from Didit. Throws only on a storage error: the caller must then refuse.
 */
export async function checkIdentityForApproval(
  supabase: SupabaseClient,
  applicationId: string,
): Promise<{ gate: IdentityGate; sessionId: string | null }> {
  const configState = diditConfigFromEnv(process.env);
  const production = isProduction(process.env);
  const decide = (record: Parameters<typeof evaluateIdentityGate>[0]['record'], decision: DiditDecision | null) =>
    evaluateIdentityGate({ configState, production, applicationId, record, decision });

  const preliminary = decide(null, null);
  if (!preliminary.enforced || configState.state !== 'ready') return { gate: preliminary, sessionId: null };

  const { config } = configState;
  const row = (await loadIdentityRows(supabase, applicationId)).find(
    (r) => r.environment === config.environment && r.workflow_id === config.kybWorkflowId,
  );
  if (!row) return { gate: preliminary, sessionId: null };

  let decision: DiditDecision | null = null;
  try {
    decision = await getDiditDecision(config, row.session_id);
    await saveDecision(supabase, row.session_id, decision);
  } catch (error) {
    logApiError('kyb/identity/approval', 'refresh_failed', { code: error instanceof Error ? error.name : 'unknown' });
  }

  const gate = decide(toRecord(row), decision);
  return { gate, sessionId: gate.allowed ? row.session_id : null };
}
