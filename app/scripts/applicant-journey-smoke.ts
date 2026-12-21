/**
 * Smoke: the applicant's path from the application form to the company verification.
 * Runs under `node --experimental-strip-types` — no network: the server and the wallet are
 * stand-ins, so the order of the steps and every way they can fail are exercised.
 *
 * The rule under test: an applicant never has to go looking for the next step. Sending the
 * form opens the verification, and whatever is left to do is announced across the app.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { IDENTITY_STATUSES } from '../src/lib/identity/didit.ts';
import {
  pendingVerifications,
  sameWallet,
  showApplyEntry,
  startVerification,
  submitBlocker,
  verificationAction,
  verificationReminder,
  VERIFICATION_ACTION_LABELS,
} from '../src/lib/kyb/applicant-journey.ts';
import { identityAuthMessage } from '../src/lib/kyb/schema.ts';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && detail ? ` -> ${detail}` : ''}`);
  if (!cond) failures++;
}

// --- what is left for the applicant to do ------------------------------------
const expected: Record<string, string | null> = {
  not_started: 'continue',
  in_progress: 'continue',
  awaiting_user: 'continue',
  resubmitted: 'continue',
  declined: 'retry',
  abandoned: 'retry',
  expired: 'retry',
  kyc_expired: 'retry',
  in_review: null,
  approved: null,
};
check('no verification yet: it is to be started', verificationAction(null) === 'start');
for (const status of IDENTITY_STATUSES) {
  check(`${status}: ${expected[status] ?? 'nothing to do'}`, status in expected && verificationAction(status) === expected[status]);
}
check('each action has a button label', ['start', 'continue', 'retry'].every((a) => VERIFICATION_ACTION_LABELS[a as 'start'].length > 0));

const offered = { available: true, testMode: false };
const open = (over: Record<string, unknown> = {}) => ({
  applicantType: 'curator' as const,
  status: 'submitted' as const,
  verification: null,
  ...over,
});
const one = pendingVerifications([open()], offered);
check('a new application is announced', one.length === 1 && one[0].action === 'start' && one[0].applicantType === 'curator');
for (const status of ['under_review', 'needs_info'] as const) {
  check(`and one that is ${status}`, pendingVerifications([open({ status })], offered).length === 1);
}
for (const status of ['approved', 'rejected'] as const) {
  check(`a closed application (${status}) asks nothing`, pendingVerifications([open({ status })], offered).length === 0);
}
check('a verification under review asks nothing', pendingVerifications([open({ verification: 'in_review' })], offered).length === 0);
check('nothing is asked when verification is not offered', pendingVerifications([open()], { available: false, testMode: false }).length === 0);
check('nor when the server did not say', pendingVerifications([open()], undefined).length === 0);
check(
  'several applications keep the server order (newest first)',
  pendingVerifications([open({ applicantType: 'lp' }), open({ status: 'approved' }), open({ applicantType: 'cedant' })], offered)
    .map((p) => p.applicantType)
    .join() === 'lp,cedant',
);

const reminder = (verification: string | null) => verificationReminder(pendingVerifications([open({ verification })], offered)[0]);
check('the reminder names the role', reminder(null).includes('Syndicate'));
check('and says the company must be verified', /verify your company/i.test(reminder(null)));
check('waiting for other people is said as such', /people your company listed/i.test(reminder('awaiting_user')));
check('a failed attempt is said as such', /try again/i.test(reminder('declined')));

// --- whose signature opens it -------------------------------------------------
const WALLET = '0x' + 'aB'.repeat(20);
check('the same wallet in another case is the same', sameWallet(WALLET, WALLET.toLowerCase()));
check('another wallet is not', !sameWallet(WALLET, '0x' + 'cd'.repeat(20)));
check('no wallet matches nothing', !sameWallet(undefined, undefined) && !sameWallet(WALLET, ''));

// --- when the form can be sent -----------------------------------------------
// Sending goes straight on to the verification, so everything it needs is asked before.
const ready = { identity: offered, loading: false, connectedWallet: WALLET, formWallet: WALLET.toLowerCase(), acknowledged: true };
check('with notices read and the right wallet it can be sent', submitBlocker(ready) === null);
check('not while the server has not answered', submitBlocker({ ...ready, identity: undefined, loading: true }) === 'checking');
check('not without a wallet', submitBlocker({ ...ready, connectedWallet: undefined }) === 'connect');
check('not with a wallet other than the one in the form', submitBlocker({ ...ready, formWallet: '0x' + 'cd'.repeat(20) }) === 'wallet');
check('not before the notices are read', submitBlocker({ ...ready, acknowledged: false }) === 'notices');
const bare = { loading: false, connectedWallet: undefined, formWallet: WALLET, acknowledged: false };
check('without verification the form asks for none of this', submitBlocker({ ...bare, identity: { available: false, testMode: false } }) === null);
check('and a server that cannot say does not lock the form', submitBlocker({ ...bare, identity: undefined }) === null);

// --- the steps: single-use number, signature, session, the provider's page -----
const NONCE = 'ab'.repeat(16);
const NOW_MS = 1_800_000_000_000;
const SIGNATURE = '0x' + '11'.repeat(65);
const LINK = 'https://verify.didit.me/session/example';

type Reply = { status?: number; body: unknown } | 'network';
async function run(replies: { nonce?: Reply; session?: Reply; sign?: 'reject' }) {
  const log: string[] = [];
  const bodies: Record<string, Record<string, unknown>> = {};
  let signedMessage = '';
  const result = await startVerification({
    applicantType: 'curator',
    walletAddress: WALLET,
    noticeVersion: '2026-01-31',
    now: () => NOW_MS,
    sign: async (message) => {
      log.push('sign');
      signedMessage = message;
      if (replies.sign === 'reject') throw new Error('User rejected the request.');
      return SIGNATURE;
    },
    fetchImpl: (async (url: string, init: { body: string }) => {
      const step = url.endsWith('/auth/nonce') ? 'nonce' : url.endsWith('/identity/session') ? 'session' : url;
      log.push(step);
      bodies[step] = JSON.parse(init.body);
      const reply: Reply =
        step === 'nonce'
          ? (replies.nonce ?? { body: { nonce: NONCE } })
          : (replies.session ?? { body: { action: 'redirect', url: LINK } });
      if (reply === 'network') throw new TypeError('fetch failed');
      return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
    }) as unknown as typeof fetch,
  });
  return { result, log, bodies, signedMessage };
}

const ok = await run({});
check('the steps run in order', ok.log.join() === 'nonce,sign,session', ok.log.join());
check(
  'the wallet signs the message the server checks',
  ok.signedMessage === identityAuthMessage('curator', WALLET, NOW_MS / 1000, NONCE, '2026-01-31'),
);
check(
  'the session request carries what was signed',
  JSON.stringify(ok.bodies.session) ===
    JSON.stringify({
      applicantType: 'curator',
      walletAddress: WALLET,
      timestamp: NOW_MS / 1000,
      nonce: NONCE,
      noticeVersion: '2026-01-31',
      signature: SIGNATURE,
    }),
);
check('it ends on the provider page', ok.result.kind === 'redirect' && ok.result.url === LINK);

const message = (r: Awaited<ReturnType<typeof run>>['result']) => (r.kind === 'redirect' ? '' : r.message);
const noNonce = await run({ nonce: { status: 502, body: {} } });
check('without a number nothing is signed', noNonce.result.kind === 'error' && !noNonce.log.includes('sign'));
const refused = await run({ sign: 'reject' });
check('a refused signature opens nothing', refused.result.kind === 'error' && !refused.log.includes('session'));
check('and says how to go on', /signature/i.test(message(refused.result)));
const serverNo = await run({ session: { status: 409, body: { error: 'the privacy notice has changed' } } });
check("the server's reason is shown", serverNo.result.kind === 'error' && message(serverNo.result) === 'the privacy notice has changed');
const plain = await run({ session: { status: 500, body: {} } });
check('without a reason the status is shown', message(plain.result).includes('500'));
const unsafe = await run({ session: { body: { action: 'redirect', url: 'http://example.org/' } } });
check('only an https page is opened', unsafe.result.kind === 'error');
const done = await run({ session: { body: { action: 'done' } } });
check('an already verified company is told so', done.result.kind === 'notice' && /already verified/i.test(message(done.result)));
const waiting = await run({ session: { body: { action: 'wait' } } });
check('a review in progress is told so', waiting.result.kind === 'notice' && /review/i.test(message(waiting.result)));
for (const step of ['nonce', 'session'] as const) {
  const lost = await run({ [step]: 'network' });
  check(`a network failure at the ${step} step is reported`, lost.result.kind === 'error' && /network/i.test(message(lost.result)));
}

// --- the way back is always in the menu ----------------------------------------
const visitor = { isAppAdmin: false, isApprovedLp: false, isConnected: true, role: 'none' as const, hasPending: false };
check('Apply is in the menu before connecting', showApplyEntry({ ...visitor, isConnected: false }));
check('and stays once a wallet with no role is connected', showApplyEntry(visitor));
check('an approved investor is not asked to apply again', !showApplyEntry({ ...visitor, isApprovedLp: true, role: 'investor' }));
for (const role of ['insurance', 'syndicate', 'admin'] as const) {
  check(`nor is a wallet with the ${role} role`, !showApplyEntry({ ...visitor, role }));
}
check('administrators do not see it', !showApplyEntry({ ...visitor, isAppAdmin: true, hasPending: true }));
check('with a step left it is there whatever the role', showApplyEntry({ ...visitor, isApprovedLp: true, role: 'investor', hasPending: true }));

// --- the screens are wired to it ----------------------------------------------
const source = (path: string) => readFileSync(fileURLToPath(new URL(`../src/${path}`, import.meta.url)), 'utf8');
const applyPage = source('app/app/apply/page.tsx');
const submit = applyPage.slice(applyPage.indexOf('const submitApplication'), applyPage.indexOf('const handleInsSubmit'));
check('sending the form opens the verification', submit.includes('verification.start('));
// The direct path: from the button to the provider with only the wallet's confirmation
// in between. The screen that offers to resume appears only when that did not happen.
const startsAt = submit.indexOf('await verification.start(');
const leaves = submit.indexOf("if (result?.kind === 'redirect') return;");
check('no other screen comes between the form and the provider', startsAt > 0 && leaves > startsAt && submit.indexOf("setStep('submitted')") > leaves);
check('nor does the status line reload while the wallet is asked', leaves > 0 && submit.indexOf('applicant.refetch()') > leaves);
check('and the tracker at the top stays out of the way', applyPage.includes("submitState !== 'opening'"));
check('the button says what is happening', applyPage.includes('Confirm in your wallet'));
check('each of the three forms asks for the notices first', (applyPage.match(/<VerificationBeforeSubmit\b/g) ?? []).length === 3);
check('every page of the app announces what is left', source('app/app/layout.tsx').includes('<VerificationReminder'));
// Get access is not a menu entry any more: the reminder under the header, the Sign in
// window and the bell lead there.
check('the way back to an application is not a menu entry', !source('components/shared/Header.tsx').includes('/app/apply') && source('components/nb/SignIn.tsx').includes('Get access'));
const bell = source('components/notifications/NotificationBell.tsx');
check('so does the notification bell', bell.includes('useApplicantApplications') && bell.includes('verificationReminder'));
const toggle = bell.slice(bell.indexOf('const handleToggle'), bell.indexOf('return (', bell.indexOf('const handleToggle')));
check('opening the bell asks for no signature', toggle.length > 0 && !toggle.includes('loadList'));

console.log(failures === 0 ? '\napplicant journey smoke: all checks passed' : `\napplicant journey smoke: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
