/**
 * Smoke: the Didit identity-verification rules (configuration, webhook signature, status
 * handling, session reuse, approval gate and the two API requests).
 * Runs under `node --experimental-strip-types` — pure, no network.
 *
 * The HTTP checks capture the requests this code would send; they do not stand in for
 * Didit. The real round trip needs sandbox keys and is exercised after deployment.
 */
import { createHmac } from 'node:crypto';
import {
  DIDIT_BASE_URL,
  canonicalDiditJson,
  createDiditSession,
  diditConfigFromEnv,
  evaluateIdentityGate,
  getDiditDecision,
  isNewerEvent,
  sameCompanyName,
  normalizeDiditStatus,
  parseDiditEvent,
  planSession,
  verifyDiditWebhook,
  type DiditConfig,
  type IdentityRecord,
} from '../src/lib/identity/didit.ts';
import { identityAuthMessage, kybIdentityRequestSchema } from '../src/lib/kyb/schema.ts';

let failures = 0;
function check(name: string, cond: boolean): void {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  if (!cond) failures++;
}

const FULL_ENV = {
  DIDIT_API_KEY: 'test-api-key',
  DIDIT_WEBHOOK_SECRET: 'test-webhook-secret',
  DIDIT_KYB_WORKFLOW_ID: '11111111-2222-3333-4444-555555555555',
  DIDIT_ENVIRONMENT: 'sandbox',
};

// --- configuration ---
check('nothing set -> off', diditConfigFromEnv({}).state === 'off');
const ready = diditConfigFromEnv(FULL_ENV);
check('all four set -> ready', ready.state === 'ready');
const partial = diditConfigFromEnv({ DIDIT_API_KEY: 'k' });
check('partly set -> misconfigured', partial.state === 'misconfigured');
check(
  'misconfigured names what is missing',
  partial.state === 'misconfigured' && partial.problems.some((p) => p.includes('DIDIT_WEBHOOK_SECRET')),
);
const badEnvironment = diditConfigFromEnv({ ...FULL_ENV, DIDIT_ENVIRONMENT: 'production' });
check('environment must be sandbox or live', badEnvironment.state === 'misconfigured');
check(
  'a problem never repeats a secret value',
  badEnvironment.state === 'misconfigured' && !badEnvironment.problems.join(' ').includes('test-api-key'),
);

// --- statuses: Didit documents "Approved" and also shows "APPROVED" ---
check('"Approved"', normalizeDiditStatus('Approved') === 'approved');
check('"APPROVED"', normalizeDiditStatus('APPROVED') === 'approved');
check('"In Review"', normalizeDiditStatus('In Review') === 'in_review');
check('"Kyc Expired"', normalizeDiditStatus('Kyc Expired') === 'kyc_expired');
check('"Awaiting User"', normalizeDiditStatus('Awaiting User') === 'awaiting_user');
check('unknown status is not guessed', normalizeDiditStatus('Verified') === null);
check('non-string status', normalizeDiditStatus(1) === null);

// --- webhook signature ---
const SECRET = 'test-webhook-secret';
const NOW = 1_790_000_000;
const hmac = (secret: string, data: string) => createHmac('sha256', secret).update(data, 'utf8').digest('hex');
const eventBody = {
  webhook_type: 'status.updated',
  timestamp: NOW,
  created_at: NOW - 5,
  event_id: '7f3c2c1e-6a1d-4c36-9d8e-0d3b5f4e2a10',
  environment: 'sandbox',
  session_id: 'a1b2c3d4-5678-4abc-9def-1234567890ab',
  session_kind: 'business',
  status: 'Approved',
  workflow_id: FULL_ENV.DIDIT_KYB_WORKFLOW_ID,
  vendor_data: 'app-1',
  decision: {
    registry_checks: [
      {
        company: {
          company_name: 'Società Esempio S.p.A.',
          registration_number: '12345678',
          country_code: 'ITA',
          registry_status: 'active',
          is_from_registry: true,
          officers: [{ name: 'A Person' }],
        },
      },
    ],
    score: 0.5,
  },
};
const raw = JSON.stringify(eventBody);
const headers = (h: Record<string, string>) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });
const verify = (rawBody: string, h: Record<string, string>, now = NOW, secret = SECRET) =>
  verifyDiditWebhook({ rawBody, headers: headers(h), secret, now });

check('raw-body signature accepted', verify(raw, { 'x-timestamp': String(NOW), 'x-signature': hmac(SECRET, raw) }).ok);

const reordered = JSON.stringify(Object.fromEntries(Object.entries(eventBody).reverse()), null, 2);
check(
  'canonical (V2) signature survives re-encoding',
  verify(reordered, { 'x-timestamp': String(NOW), 'x-signature-v2': hmac(SECRET, canonicalDiditJson(eventBody)) }).ok,
);
check(
  'the previous secret header is accepted during a rotation',
  verify(raw, { 'x-timestamp': String(NOW), 'x-signature': hmac('new-secret', raw), 'x-signature-previous': hmac(SECRET, raw) }).ok,
);
check('wrong secret rejected', !verify(raw, { 'x-timestamp': String(NOW), 'x-signature': hmac('other', raw) }).ok);
check(
  'tampered body rejected',
  !verify(raw.replace('"Approved"', '"Declined"'), { 'x-timestamp': String(NOW), 'x-signature': hmac(SECRET, raw) }).ok,
);
check('missing signature rejected', !verify(raw, { 'x-timestamp': String(NOW) }).ok);
check('missing timestamp rejected', !verify(raw, { 'x-signature': hmac(SECRET, raw) }).ok);
check('old header timestamp rejected', !verify(raw, { 'x-timestamp': String(NOW - 301), 'x-signature': hmac(SECRET, raw) }).ok);
check(
  'a replay with a fresh header but an old signed timestamp is rejected',
  !verify(raw, { 'x-timestamp': String(NOW + 3600), 'x-signature': hmac(SECRET, raw) }, NOW + 3600).ok,
);
const simple = hmac(SECRET, `${NOW}:${eventBody.session_id}:${eventBody.status}:${eventBody.webhook_type}`);
check(
  'the deprecated envelope-only signature is never enough',
  !verify(raw, { 'x-timestamp': String(NOW), 'x-signature-simple': simple }).ok,
);
check('a signed body that is not JSON is rejected', !verify('not json', { 'x-timestamp': String(NOW), 'x-signature': hmac(SECRET, 'not json') }).ok);

// --- event parsing keeps only what is needed ---
const event = parseDiditEvent(eventBody);
check('status event parsed', event !== null && event.status === 'approved' && event.sessionId === eventBody.session_id);
check('environment read from the signed event', event?.environment === 'sandbox');
check('registry company read', event?.company?.name === 'Società Esempio S.p.A.' && event.company.fromRegistry === true);
check('no personal data is carried along', !JSON.stringify(event).includes('A Person'));
check('other event types are ignored', parseDiditEvent({ ...eventBody, webhook_type: 'user.status.updated' }) === null);
check('an unknown status is ignored', parseDiditEvent({ ...eventBody, status: 'Whatever' }) === null);

// --- events out of order, or delivered twice ---
check('first event applies', isNewerEvent({ lastEventId: null, changedAt: null }, { eventId: 'a', changedAt: 10 }));
check('a later change applies', isNewerEvent({ lastEventId: 'a', changedAt: 10 }, { eventId: 'b', changedAt: 11 }));
check('a second event in the same second applies', isNewerEvent({ lastEventId: 'a', changedAt: 10 }, { eventId: 'b', changedAt: 10 }));
check('a redelivery is ignored', !isNewerEvent({ lastEventId: 'a', changedAt: 10 }, { eventId: 'a', changedAt: 10 }));
check('an older change never overwrites a newer one', !isNewerEvent({ lastEventId: 'b', changedAt: 11 }, { eventId: 'a', changedAt: 10 }));

// --- declared name against the registry name ---
check('same name despite case, accents and punctuation', sameCompanyName('Societa Esempio SpA', 'Società Esempio S.p.A.'));
check('a different company is flagged', !sameCompanyName('Acme Re Ltd', 'Acme Holdings Ltd'));
check('a missing registry name is not a match', !sameCompanyName('Acme Re Ltd', null));
check('two empty names are not a match', !sameCompanyName('...', '   '));

// --- reusing sessions instead of paying for new ones ---
const record = (status: IdentityRecord['status'], over: Partial<IdentityRecord> = {}): IdentityRecord => ({
  sessionId: 's-1',
  sessionUrl: 'https://verify.didit.me/session/abc',
  workflowId: FULL_ENV.DIDIT_KYB_WORKFLOW_ID,
  environment: 'sandbox',
  observedEnvironment: 'sandbox',
  status,
  ...over,
});
const cfg = (ready.state === 'ready' ? ready.config : null) as DiditConfig;
check('no session yet -> create', planSession([], cfg).action === 'create');
for (const status of ['not_started', 'in_progress', 'resubmitted', 'awaiting_user'] as const) {
  check(`${status} -> resume the same link`, planSession([record(status)], cfg).action === 'resume');
}
check('in review -> wait', planSession([record('in_review')], cfg).action === 'wait');
check('approved -> done', planSession([record('approved')], cfg).action === 'done');
check('declined -> a new attempt', planSession([record('declined')], cfg).action === 'create');
check('three attempts is the limit', planSession([record('declined'), record('expired'), record('abandoned')], cfg).action === 'limit');
check(
  'sandbox attempts do not block live ones',
  planSession([record('approved')], { ...cfg, environment: 'live' }).action === 'create',
);
check(
  'the newest attempt decides',
  planSession([record('in_progress', { sessionId: 'new' }), record('declined')], cfg).action === 'resume',
);

// --- approval gate ---
const decision = {
  sessionId: 's-1',
  sessionKind: 'business',
  status: 'approved' as const,
  workflowId: FULL_ENV.DIDIT_KYB_WORKFLOW_ID,
  vendorData: 'app-1',
  sandboxScenario: null,
  company: null,
};
const gate = (over: Partial<Parameters<typeof evaluateIdentityGate>[0]> = {}) =>
  evaluateIdentityGate({
    configState: ready,
    production: false,
    applicationId: 'app-1',
    record: record('approved'),
    decision,
    ...over,
  });

check('not configured -> approval unchanged', gate({ configState: { state: 'off' } }).allowed && !gate({ configState: { state: 'off' } }).enforced);
check('misconfigured -> blocked', !gate({ configState: { state: 'misconfigured', problems: ['x'] } }).allowed);
check('approved and matching -> allowed', gate().allowed && gate().enforced);
check('no verification -> blocked', !gate({ record: null, decision: null }).allowed);
check('the live answer wins over the cached one', !gate({ decision: { ...decision, status: 'declined' } }).allowed);
check('provider unreachable -> blocked', !gate({ decision: null }).allowed);
check('another application\'s session -> blocked', !gate({ decision: { ...decision, vendorData: 'app-2' } }).allowed);
check('another workflow -> blocked', !gate({ decision: { ...decision, workflowId: 'other' } }).allowed);
check('a personal (KYC) session is not a company check', !gate({ decision: { ...decision, sessionKind: 'user' } }).allowed);

const LIVE_ENV = { ...FULL_ENV, DIDIT_ENVIRONMENT: 'live' };
// Test fixture only: never rendered.
const CONTROLLER = { legalName: 'Fixture Controller Ltd', address: '1 Fixture Street, Fixtureland' };

// --- real people are verified only under a notice that says who is responsible ---
const liveWithoutController = diditConfigFromEnv(LIVE_ENV, null);
check('live without a named data controller -> blocked', liveWithoutController.state === 'misconfigured');
check(
  'and the reason says what is missing',
  liveWithoutController.state === 'misconfigured' && /data controller/.test(liveWithoutController.problems.join(' ')),
);
check('sandbox does not need one', diditConfigFromEnv(FULL_ENV, null).state === 'ready');
check('so no approval passes in that state', !gate({ configState: liveWithoutController, production: true }).allowed);

// --- the signature covers the notice the applicant was shown ---
const signedText = identityAuthMessage('cedant', '0x' + 'a'.repeat(40), 1_700_000_000, 'ab'.repeat(16), '2026-01-31');
check('the signed message names the privacy notice version', signedText.includes('privacy notice: 2026-01-31'));
const requestBody = {
  applicantType: 'cedant', walletAddress: '0x' + 'a'.repeat(40), timestamp: 1_700_000_000,
  nonce: 'ab'.repeat(16), signature: '0x' + 'b'.repeat(130),
};
check('a request without the notice version is refused', !kybIdentityRequestSchema.safeParse(requestBody).success);
check('with it, it is accepted', kybIdentityRequestSchema.safeParse({ ...requestBody, noticeVersion: '2026-01-31' }).success);

const liveState = diditConfigFromEnv(LIVE_ENV, CONTROLLER);
check('live with a named data controller -> ready', liveState.state === 'ready');
const liveRecord = record('approved', { environment: 'live', observedEnvironment: 'live' });
check('live and confirmed live -> allowed on production', gate({ configState: liveState, production: true, record: liveRecord }).allowed);
check(
  'declared live but the signed event said sandbox -> blocked',
  !gate({ configState: liveState, production: true, record: record('approved', { environment: 'live', observedEnvironment: 'sandbox' }) }).allowed,
);
check(
  'live without a signed event yet -> blocked',
  !gate({ configState: liveState, production: true, record: record('approved', { environment: 'live', observedEnvironment: null }) }).allowed,
);
check(
  'a simulated decision never passes live',
  !gate({ configState: liveState, production: true, record: liveRecord, decision: { ...decision, sandboxScenario: 'approve' } }).allowed,
);
const sandboxOnProduction = gate({ production: true });
check('sandbox on production does not gate approvals', sandboxOnProduction.allowed && !sandboxOnProduction.enforced);
check('and says it is not evidence', /not evidence/i.test(sandboxOnProduction.reason));

// --- the two API requests ---
type Sent = { url: string; method?: string; headers: Record<string, string>; body?: string };
function capture(status: number, payload: unknown): { sent: Sent[]; fetchImpl: typeof fetch } {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), method: init?.method, headers: init?.headers as Record<string, string>, body: init?.body as string });
    return new Response(JSON.stringify(payload), { status });
  }) as typeof fetch;
  return { sent, fetchImpl };
}

{
  const { sent, fetchImpl } = capture(201, { session_id: 'bs-1', url: 'https://verify.didit.me/session/x', status: 'Not Started' });
  const created = await createDiditSession(cfg, { vendorData: 'app-1', callback: 'https://nextblock.finance/app/apply' }, fetchImpl);
  check('create: endpoint', sent[0].url === `${DIDIT_BASE_URL}/v3/session/` && sent[0].method === 'POST');
  check('create: key in the x-api-key header', sent[0].headers['x-api-key'] === 'test-api-key');
  check(
    'create: only workflow, our id and the return page are sent',
    sent[0].body === JSON.stringify({ workflow_id: cfg.kybWorkflowId, vendor_data: 'app-1', callback: 'https://nextblock.finance/app/apply' }),
  );
  check('create: result', created.sessionId === 'bs-1' && created.status === 'not_started');
}
{
  const { fetchImpl } = capture(201, { session_id: 'bs-1', url: 'javascript:alert(1)', status: 'Not Started' });
  const refused = await createDiditSession(cfg, { vendorData: 'a', callback: 'https://x.test' }, fetchImpl).then(() => false, () => true);
  check('create: a link that is not https is refused', refused);
}
{
  const { fetchImpl } = capture(401, { detail: 'bad key test-api-key' });
  const message = await createDiditSession(cfg, { vendorData: 'a', callback: 'https://x.test' }, fetchImpl).then(
    () => '',
    (e: Error) => e.message,
  );
  check('create: an error carries the status and nothing from the response', message.includes('401') && !message.includes('test-api-key'));
}
{
  const { sent, fetchImpl } = capture(200, {
    session_id: 'bs-1',
    session_kind: 'business',
    status: 'APPROVED',
    workflow_id: cfg.kybWorkflowId,
    vendor_data: 'app-1',
    registry_checks: eventBody.decision.registry_checks,
  });
  const got = await getDiditDecision(cfg, 'bs-1', fetchImpl);
  check('decision: endpoint', sent[0].url === `${DIDIT_BASE_URL}/v3/session/bs-1/decision/` && sent[0].method === 'GET');
  check('decision: parsed', got.status === 'approved' && got.sessionKind === 'business' && got.company?.countryCode === 'ITA');
}
{
  const { sent, fetchImpl } = capture(200, {});
  const refused = await getDiditDecision(cfg, '../../v3/other', fetchImpl).then(() => false, () => true);
  check('decision: a session id cannot rewrite the path', refused && sent.length === 0);
}

if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('identity smoke: ok');
