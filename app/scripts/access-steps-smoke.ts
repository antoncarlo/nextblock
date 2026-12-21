/**
 * Smoke: the four steps of Get access.
 * Runs under `node --experimental-strip-types`, no network.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { accessProgress, accessRole, accessStepLabels, ACCESS_ROLES, roleOfType, verificationWord, type AccessApplication } from '../src/lib/access/steps.ts';

const app = (status: AccessApplication['status'], verification: AccessApplication['verification'] = null): AccessApplication => ({ status, verification });

// Nothing on record: the form.
assert.deepEqual(accessProgress({ application: null, approved: false, started: false }), { stage: 'apply', step: 1, states: ['current', 'todo', 'todo', 'todo'] });

// Sent: the company verification is the step, whatever its own state, until it is verified.
for (const v of [null, 'not_started', 'in_progress', 'awaiting_user', 'in_review', 'declined', 'expired'] as const) {
  for (const s of ['submitted', 'under_review', 'needs_info'] as const) {
    const p = accessProgress({ application: app(s, v), approved: false, started: false });
    assert.equal(p.stage, 'verify', s + ' ' + v);
    assert.deepEqual(p.states, ['done', 'current', 'todo', 'todo']);
  }
}

// Company verified, or the application approved: the wallet is what is left.
assert.equal(accessProgress({ application: app('submitted', 'approved'), approved: false, started: false }).step, 3);
assert.equal(accessProgress({ application: app('approved', 'approved'), approved: false, started: false }).stage, 'review');
assert.equal(accessProgress({ application: app('approved', null), approved: false, started: false }).stage, 'review');

// The chain has the last word, with or without an application on record.
assert.deepEqual(accessProgress({ application: null, approved: true, started: false }), { stage: 'approved', step: 4, states: ['done', 'done', 'done', 'current'] });
assert.equal(accessProgress({ application: app('rejected'), approved: true, started: false }).stage, 'approved');
assert.deepEqual(accessProgress({ application: app('approved', 'approved'), approved: true, started: true }), { stage: 'complete', step: 4, states: ['done', 'done', 'done', 'done'] });
// A first deposit never counts for a wallet that is not approved.
assert.equal(accessProgress({ application: null, approved: false, started: true }).stage, 'apply');

// Declined is said, and is not a step forward.
assert.equal(accessProgress({ application: app('rejected', 'approved'), approved: false, started: false }).stage, 'declined');

// Roles: three, in the words of the interface, each with its application type.
assert.deepEqual(ACCESS_ROLES.map((r) => [r.id, r.type, r.title]), [['investor', 'lp', 'Investor'], ['reinsurer', 'cedant', 'Reinsurer'], ['syndicate', 'curator', 'Syndicate']]);
for (const r of ACCESS_ROLES) assert.equal(roleOfType(r.type), r.id);
assert.equal(accessRole('Syndicate'), 'syndicate');
assert.equal(accessRole('curator'), null);
assert.equal(accessRole(null), null);
assert.deepEqual(accessStepLabels('investor'), ['Application', 'Company verification', 'Wallet approved', 'First deposit']);
assert.equal(accessStepLabels('reinsurer')[3], 'First portfolio');
assert.equal(accessStepLabels('syndicate')[3], 'First vault');

assert.deepEqual(verificationWord(null), { label: 'To do', tone: 'neutral' });
assert.deepEqual(verificationWord('in_review'), { label: 'In review', tone: 'neutral' });
assert.equal(verificationWord('declined').tone, 'danger');

// The page: one form, the direct path to the verification, no contract or role name.
const read = (path: string) => readFileSync(fileURLToPath(new URL('../src/' + path, import.meta.url)), 'utf8');
const page = read('app/app/apply/page.tsx');
assert.ok(page.includes("'Bahamas'"), 'the Bahamas are a jurisdiction');
assert.ok(page.includes('Submit and verify company'));
assert.ok(page.includes('More details'));
assert.equal(page.split('<VerificationBeforeSubmit').length - 1, 1, 'one form asks for the notices before sending');
const shown = page
  .split('\n')
  .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
  .join('\n');
assert.doesNotMatch(shown, /whitelist|ComplianceRegistry|ProtocolRoles|_ROLE\b|KYB backend|Institutional LP\b/, 'no contract, role or back office name on the page');
for (const dash of [String.fromCharCode(8211), String.fromCharCode(8212)]) {
  assert.ok(!shown.includes(dash), 'no en or em dash in the copy');
}
for (const old of ['app/app/start/page.tsx', 'app/app/pilot/page.tsx']) {
  assert.ok(read(old).includes("redirect('/app/apply')"), old + ' leads to Get access');
}

console.log('access-steps smoke: ok');
