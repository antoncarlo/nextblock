/**
 * Didit business verification (KYB): the rules, SERVER-ONLY.
 *
 * Every NextBlock applicant is an institution, so one Didit business workflow covers them;
 * the people behind the company are verified inside that workflow. This module holds what
 * has to be right: configuration, the webhook signature, which session to reuse, and when a
 * verification is good enough to approve an application.
 *
 * What is kept: the session, its status and the company's public registry record. No
 * officer or owner names, no documents, no faces: those stay at the provider.
 *
 * Pure apart from the two API calls, whose `fetch` is a parameter, so it runs under
 * `node --experimental-strip-types`. Contract source: docs.didit.me (create session,
 * retrieve session, webhooks, verification statuses).
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { DATA_CONTROLLER, type DataController } from '../legal/controller.ts';

export const DIDIT_BASE_URL = 'https://verification.didit.me';
/** A webhook older or newer than this is refused (Didit's own rule). */
export const DIDIT_WEBHOOK_TOLERANCE_SECONDS = 300;
/** Attempts one application may open. Each one can cost a billed registry check. */
export const MAX_SESSIONS_PER_APPLICATION = 3;
const REQUEST_TIMEOUT_MS = 10_000;

export type IdentityEnvironment = 'sandbox' | 'live';

export interface DiditConfig {
  apiKey: string;
  webhookSecret: string;
  kybWorkflowId: string;
  environment: IdentityEnvironment;
}

export type DiditConfigState =
  | { state: 'off' }
  | { state: 'misconfigured'; problems: string[] }
  | { state: 'ready'; config: DiditConfig };

export const DIDIT_ENV_VARS = [
  'DIDIT_API_KEY',
  'DIDIT_WEBHOOK_SECRET',
  'DIDIT_KYB_WORKFLOW_ID',
  'DIDIT_ENVIRONMENT',
] as const;

/**
 * Live means real people's documents and faces, so it also needs a privacy notice that
 * names who is responsible. `controller` is a parameter only so the rule can be tested.
 */
export function diditConfigFromEnv(
  env: Record<string, string | undefined>,
  controller: DataController | null = DATA_CONTROLLER,
): DiditConfigState {
  const value = (name: (typeof DIDIT_ENV_VARS)[number]) => (env[name] ?? '').trim();
  if (DIDIT_ENV_VARS.every((name) => value(name) === '')) return { state: 'off' };

  const problems: string[] = DIDIT_ENV_VARS.filter((name) => value(name) === '').map((name) => `${name} is not set`);
  const environment = value('DIDIT_ENVIRONMENT');
  if (environment !== '' && environment !== 'sandbox' && environment !== 'live') {
    problems.push('DIDIT_ENVIRONMENT must be "sandbox" or "live"');
  }
  if (environment === 'live' && controller === null) {
    problems.push('live needs a privacy notice that names the data controller (app/src/lib/legal/controller.ts)');
  }
  if (problems.length > 0) return { state: 'misconfigured', problems };

  return {
    state: 'ready',
    config: {
      apiKey: value('DIDIT_API_KEY'),
      webhookSecret: value('DIDIT_WEBHOOK_SECRET'),
      kybWorkflowId: value('DIDIT_KYB_WORKFLOW_ID'),
      environment: environment as IdentityEnvironment,
    },
  };
}

// --- Statuses ----------------------------------------------------------------

export const IDENTITY_STATUSES = [
  'not_started',
  'in_progress',
  'awaiting_user',
  'in_review',
  'approved',
  'declined',
  'resubmitted',
  'abandoned',
  'expired',
  'kyc_expired',
] as const;

export type IdentityStatus = (typeof IDENTITY_STATUSES)[number];

/** Didit documents "In Review" and also shows "APPROVED"; both are read. Anything else is unknown. */
export function normalizeDiditStatus(raw: unknown): IdentityStatus | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase().replace(/\s+/g, '_');
  return (IDENTITY_STATUSES as readonly string[]).includes(key) ? (key as IdentityStatus) : null;
}

// --- Reading provider payloads -----------------------------------------------

export interface RegistryCompany {
  name: string | null;
  registrationNumber: string | null;
  countryCode: string | null;
  registryStatus: string | null;
  /** False when the data was typed in by the applicant instead of read from a register. */
  fromRegistry: boolean;
}

type Json = Record<string, unknown>;

const asObject = (v: unknown): Json | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const asText = (v: unknown, max = 300): string | null => (typeof v === 'string' && v.length > 0 ? v.slice(0, max) : null);

function registryCompany(container: unknown): RegistryCompany | null {
  const checks = asObject(container)?.registry_checks;
  if (!Array.isArray(checks)) return null;
  const company = asObject(asObject(checks[0])?.company);
  if (!company) return null;
  return {
    name: asText(company.company_name),
    registrationNumber: asText(company.registration_number, 100),
    countryCode: asText(company.country_code, 8),
    registryStatus: asText(company.registry_status, 60),
    fromRegistry: company.is_from_registry === true,
  };
}

export interface DiditEvent {
  eventId: string;
  sessionId: string;
  status: IdentityStatus;
  vendorData: string | null;
  environment: IdentityEnvironment | null;
  /** When Didit last changed the record: orders events that arrive out of order. */
  changedAt: number;
  company: RegistryCompany | null;
}

/** The two session events that change a verification; every other event is ignored (null). */
export function parseDiditEvent(body: unknown): DiditEvent | null {
  const event = asObject(body);
  if (!event) return null;
  if (event.webhook_type !== 'status.updated' && event.webhook_type !== 'data.updated') return null;
  const eventId = asText(event.event_id, 100);
  const sessionId = asText(event.session_id, 100);
  const status = normalizeDiditStatus(event.status);
  const changedAt = typeof event.created_at === 'number' ? event.created_at : event.timestamp;
  if (!eventId || !sessionId || !status || typeof changedAt !== 'number') return null;
  return {
    eventId,
    sessionId,
    status,
    vendorData: asText(event.vendor_data, 100),
    environment: event.environment === 'live' || event.environment === 'sandbox' ? event.environment : null,
    changedAt,
    company: registryCompany(event.decision),
  };
}

// --- Webhook signature -------------------------------------------------------

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  const object = asObject(value);
  if (!object) return value;
  return Object.fromEntries(
    Object.keys(object)
      .sort()
      .map((key) => [key, sortKeys(object[key])]),
  );
}

/**
 * Didit's "V2" canonical form: keys sorted, compact, Unicode kept. Their float rule
 * (whole floats written as integers) is what JSON.parse and JSON.stringify already do.
 */
export function canonicalDiditJson(body: unknown): string {
  return JSON.stringify(sortKeys(body));
}

function sameSignature(secret: string, data: string, received: string): boolean {
  const expected = Buffer.from(createHmac('sha256', secret).update(data, 'utf8').digest('hex'), 'utf8');
  const given = Buffer.from(received, 'utf8');
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export type WebhookVerification = { ok: true; body: unknown } | { ok: false; reason: string };

export function verifyDiditWebhook(input: {
  rawBody: string;
  headers: { get(name: string): string | null };
  secret: string;
  now: number;
}): WebhookVerification {
  const { rawBody, headers, secret, now } = input;
  const fresh = (at: number) => Number.isFinite(at) && Math.abs(now - at) <= DIDIT_WEBHOOK_TOLERANCE_SECONDS;

  if (!secret) return { ok: false, reason: 'no webhook secret' };
  if (!fresh(Number(headers.get('x-timestamp') ?? Number.NaN))) return { ok: false, reason: 'stale or missing timestamp' };

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return { ok: false, reason: 'body is not JSON' };
  }

  // Both accepted signatures cover the whole payload. "X-Signature-Simple" covers only four
  // fields, so a rewritten decision would pass it: it is never looked at.
  // Each has a "-previous" twin for 24 hours after the secret is rotated.
  const received = (name: string) => [headers.get(name), headers.get(`${name}-previous`)].filter((s): s is string => !!s);
  const signed =
    received('x-signature').some((s) => sameSignature(secret, rawBody, s)) ||
    received('x-signature-v2').some((s) => sameSignature(secret, canonicalDiditJson(body), s));
  if (!signed) return { ok: false, reason: 'invalid signature' };

  // X-Timestamp is not covered by the signature, so on its own it does not stop a replay.
  // The dispatch time inside the body is covered.
  if (!fresh(Number(asObject(body)?.timestamp ?? Number.NaN))) return { ok: false, reason: 'stale signed timestamp' };

  return { ok: true, body };
}

// --- Sessions ----------------------------------------------------------------

export interface IdentityRecord {
  sessionId: string;
  sessionUrl: string;
  workflowId: string;
  /** The environment configured when the session was opened. */
  environment: IdentityEnvironment;
  /** The environment Didit's signed events report; null until the first one arrives. */
  observedEnvironment: IdentityEnvironment | null;
  status: IdentityStatus;
}

export type SessionPlan =
  | { action: 'create' }
  | { action: 'resume'; record: IdentityRecord }
  | { action: 'wait' }
  | { action: 'done' }
  | { action: 'limit' };

const sameSetup = (record: IdentityRecord, config: DiditConfig) =>
  record.environment === config.environment && record.workflowId === config.kybWorkflowId;

/** What a new request to verify should do, given the application's sessions, newest first. */
export function planSession(records: IdentityRecord[], config: DiditConfig): SessionPlan {
  const relevant = records.filter((r) => sameSetup(r, config));
  const latest = relevant[0];
  if (latest) {
    if (latest.status === 'approved') return { action: 'done' };
    if (latest.status === 'in_review') return { action: 'wait' };
    if (['not_started', 'in_progress', 'awaiting_user', 'resubmitted'].includes(latest.status)) {
      return { action: 'resume', record: latest };
    }
  }
  return relevant.length >= MAX_SESSIONS_PER_APPLICATION ? { action: 'limit' } : { action: 'create' };
}

export interface DiditDecision {
  sessionId: string;
  sessionKind: string;
  status: IdentityStatus | null;
  workflowId: string | null;
  vendorData: string | null;
  /** Set only on sandbox sessions that were told which outcome to simulate. */
  sandboxScenario: string | null;
  company: RegistryCompany | null;
}

/** The status code and nothing else: provider responses are not ours to log or forward. */
export class DiditApiError extends Error {
  readonly status: number;
  constructor(operation: string, status: number) {
    super(`Didit ${operation} failed with HTTP ${status}`);
    this.name = 'DiditApiError';
    this.status = status;
  }
}

export async function createDiditSession(
  config: DiditConfig,
  input: { vendorData: string; callback: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ sessionId: string; url: string; status: IdentityStatus }> {
  const response = await fetchImpl(`${DIDIT_BASE_URL}/v3/session/`, {
    method: 'POST',
    headers: { 'x-api-key': config.apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ workflow_id: config.kybWorkflowId, vendor_data: input.vendorData, callback: input.callback }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new DiditApiError('create session', response.status);
  const data = asObject(await response.json().catch(() => null));
  const sessionId = asText(data?.session_id, 100);
  const url = asText(data?.url, 2000);
  // The applicant is sent to this link, so only an https one is accepted.
  if (!sessionId || !url || !url.startsWith('https://')) throw new DiditApiError('create session', response.status);
  return { sessionId, url, status: normalizeDiditStatus(data?.status) ?? 'not_started' };
}

const SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/;

export async function getDiditDecision(
  config: DiditConfig,
  sessionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DiditDecision> {
  if (!SESSION_ID.test(sessionId)) throw new Error('invalid session id');
  const response = await fetchImpl(`${DIDIT_BASE_URL}/v3/session/${sessionId}/decision/`, {
    method: 'GET',
    headers: { 'x-api-key': config.apiKey },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new DiditApiError('retrieve decision', response.status);
  const data = asObject(await response.json().catch(() => null));
  if (!data) throw new DiditApiError('retrieve decision', response.status);
  return {
    sessionId: asText(data.session_id, 100) ?? sessionId,
    sessionKind: asText(data.session_kind, 20) ?? '',
    status: normalizeDiditStatus(data.status),
    workflowId: asText(data.workflow_id, 100),
    vendorData: asText(data.vendor_data, 100),
    sandboxScenario: asText(data.sandbox_scenario, 100),
    company: registryCompany(data),
  };
}

// --- Approval gate -----------------------------------------------------------

export interface IdentityGate {
  allowed: boolean;
  /** False when the verification does not decide this approval (off, or sandbox on production). */
  enforced: boolean;
  reason: string;
}

/**
 * May this application be approved? `decision` is Didit's answer fetched at the moment of
 * approval, so a lost, late or stale webhook cannot decide it; pass null when it could not
 * be fetched. `record` is the application's newest session.
 *
 * Sandbox outcomes are simulated. On production they therefore decide nothing: approval
 * works as it did without the provider, and is told so. Elsewhere the gate applies to them,
 * so the flow can be exercised end to end.
 */
export function evaluateIdentityGate(input: {
  configState: DiditConfigState;
  production: boolean;
  applicationId: string;
  record: IdentityRecord | null;
  decision: DiditDecision | null;
}): IdentityGate {
  const { configState, production, applicationId, record, decision } = input;
  if (configState.state === 'off') {
    return { allowed: true, enforced: false, reason: 'identity verification is not configured' };
  }
  if (configState.state === 'misconfigured') {
    return { allowed: false, enforced: true, reason: `identity verification is misconfigured: ${configState.problems.join('; ')}` };
  }
  const { config } = configState;
  if (config.environment === 'sandbox' && production) {
    return { allowed: true, enforced: false, reason: 'Didit is in sandbox mode: its outcomes are simulated and are not evidence' };
  }

  const block = (reason: string): IdentityGate => ({ allowed: false, enforced: true, reason });
  if (!record || !sameSetup(record, config)) return block('the applicant has not completed identity verification');
  if (!decision) return block('the current verification result could not be read from Didit; retry');
  if (decision.sessionId !== record.sessionId) return block('Didit answered for a different session');
  if (decision.sessionKind !== 'business') return block('the session is not a business verification');
  if (decision.workflowId !== config.kybWorkflowId) return block('the session used a different verification workflow');
  if (decision.vendorData !== applicationId) return block('the session belongs to a different application');
  if (decision.status !== 'approved') {
    return block(`identity verification is ${decision.status ?? 'in an unknown state'}, not approved`);
  }
  if (config.environment === 'live') {
    if (decision.sandboxScenario) return block('the result is a sandbox simulation');
    if (record.observedEnvironment !== 'live') {
      return block('no signed live event has confirmed this session; resend the webhook from the Didit console');
    }
  }
  return { allowed: true, enforced: true, reason: 'identity verification approved by Didit' };
}

// --- Small rules the routes and the review screen share -----------------------

/**
 * Webhooks are retried and can arrive out of order: apply an event only if it is not a
 * redelivery and does not describe an older state than the one already stored.
 */
export function isNewerEvent(
  stored: { lastEventId: string | null; changedAt: number | null },
  event: { eventId: string; changedAt: number },
): boolean {
  if (stored.lastEventId === event.eventId) return false;
  return stored.changedAt === null || event.changedAt >= stored.changedAt;
}

export { sameCompanyName } from './names.ts';
