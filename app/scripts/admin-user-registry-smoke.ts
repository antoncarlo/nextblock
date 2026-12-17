/**
 * Operator user registry: grouping of records by person, the operation log, the KYC expiry
 * watch and the CSV export (formula-safe).
 *
 *   node --experimental-strip-types app/scripts/admin-user-registry-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import {
  snapshotFromRows,
  buildUserRegistry,
  matchesUser,
  backendLogEntries,
  onchainLogEntries,
  mergeLog,
  classifyKycExpiry,
  kycExpiryAlerts,
  kycExpirySummary,
  csvCell,
  userLogCsv,
  registryCsv,
  usdcString,
} from '../src/lib/admin/user-registry.ts';
import { parseWalletActivity } from '../src/lib/portfolio/activity.ts';

const A = '0x1111111111111111111111111111111111111111';
const B = '0x2222222222222222222222222222222222222222';
const C = '0x3333333333333333333333333333333333333333';
const ACTOR = '0x9999999999999999999999999999999999999999';

// ─── snapshot ───────────────────────────────────────────────────────────────
const snap = snapshotFromRows({
  kyb_applications: [
    { id: 'app-1', applicant_type: 'lp', wallet_address: A.toUpperCase().replace('0X', '0x'), company_name: 'Alpha Capital', legal_entity_type: 'Ltd', jurisdiction: 'BS', contact_name: 'Jane Roe', contact_email: 'jane@alpha.example', status: 'approved', created_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-02T10:00:00Z' },
    { id: 'app-2', applicant_type: 'cedant', wallet_address: C, company_name: '=HYPERLINK("x")', legal_entity_type: 'SA', jurisdiction: 'IT', contact_name: 'Mario', contact_email: 'm@c.example', status: 'submitted', created_at: '2026-11-05T10:00:00Z' },
    { id: 'bad', wallet_address: 'not-an-address', created_at: '2026-11-05T10:00:00Z' },
  ],
  kyb_review_events: [
    { id: 'ev-1', application_id: 'app-1', actor_address: ACTOR, actor_method: 'wallet', from_status: 'submitted', to_status: 'approved', note: 'ok, checked', created_at: '2026-11-02T10:00:00Z' },
  ],
  kyb_identity_verifications: [
    { application_id: 'app-1', status: 'approved', environment: 'live', company_name: 'ALPHA CAPITAL LTD', created_at: '2026-11-01T11:00:00Z', updated_at: '2026-11-01T12:00:00Z' },
  ],
  sanctions_screening_runs: null,
  app_users: [{ id: 'u-1', email: 'ops@alpha.example', display_name: 'Alpha operations', status: 'active', created_at: '2026-10-01T00:00:00Z' }],
  app_user_roles: [{ user_id: 'u-1', role: 'support' }],
  app_user_wallets: [
    { user_id: 'u-1', wallet_address: B, is_primary: false, created_at: '2026-10-02T00:00:00Z' },
    { user_id: 'u-1', wallet_address: A, is_primary: true, created_at: '2026-10-02T00:00:00Z' },
  ],
  notifications: [{ recipient_addr: B, kind: 'status_change', message: 'Claim #1: New to Submitted', created_at: '2026-11-03T00:00:00Z' }],
});
assert.equal(snap.applications.length, 2, 'a row without a valid wallet is dropped');
assert.equal(snap.applications[0].walletAddress, A, 'wallets are lowercased');
assert.deepEqual(snap.unavailable, ['sanctions_screening_runs'], 'a table that failed is named, not shown as empty');

// ─── people ─────────────────────────────────────────────────────────────────
const users = buildUserRegistry(snap, [C, '0x4444444444444444444444444444444444444444']);
assert.equal(users.length, 3, 'one account (two wallets), one applicant wallet, one registry-only wallet');
const alpha = users.find((u) => u.key === 'account:u-1');
assert.ok(alpha);
assert.deepEqual(alpha.wallets, [A, B], 'the primary wallet comes first');
assert.equal(alpha.applications.length, 1, 'an application attaches through the linked wallet');
assert.equal(alpha.events.length, 1);
assert.equal(alpha.identity.length, 1);
assert.equal(alpha.notifications.length, 1, 'a notification to the second wallet belongs to the same person');
const cedant = users.find((u) => u.wallets.includes(C));
assert.equal(cedant?.label, '=HYPERLINK("x")', 'a wallet with no account is named after its latest application');
assert.ok(matchesUser(alpha, 'JANE@alpha'), 'search reaches the application contact');
assert.ok(!matchesUser(alpha, 'nobody'));

// ─── log ────────────────────────────────────────────────────────────────────
const activity = parseWalletActivity({
  vaultDeposits: [{ vault: { id: '0x57dc0c76ac17949b482e5a729daeebc36e72ace2' }, assets: '250000000', shares: '249000000', timestamp: '1798000000', txHash: '0xd1' }],
  vaultWithdrawals: [],
  redemptionRequests: [{ epoch: { epochId: '4' }, shares: '1000', timestamp: '1798100000', txHash: '0xr1' }],
  redemptionClaims: [],
});
const log = mergeLog(backendLogEntries(alpha), onchainLogEntries(A, activity.items));
assert.equal(log[0].category, 'Exit request', 'newest first');
assert.equal(log[0].detail, 'Epoch 4');
const dep = log.find((e) => e.category === 'Deposit');
assert.equal(dep?.amountUsdc, '250.000000');
assert.equal(dep?.source, 'on-chain');
assert.ok(log.some((e) => e.category === 'Application review' && e.detail.includes('submitted to approved')));
assert.ok(log.some((e) => e.category === 'Wallet linked' && e.detail === 'Primary wallet'));
assert.equal(usdcString(1n), '0.000001');

// ─── expiry ─────────────────────────────────────────────────────────────────
const NOW = 1_800_000_000;
const DAY = 86_400;
assert.equal(classifyKycExpiry(0n, NOW), 'not-set');
assert.equal(classifyKycExpiry(BigInt(NOW - 1), NOW), 'expired');
assert.equal(classifyKycExpiry(BigInt(NOW), NOW), 'expiring', 'equal to now is still valid on the registry, so not expired');
assert.equal(classifyKycExpiry(BigInt(NOW + 30 * DAY), NOW), 'expiring');
assert.equal(classifyKycExpiry(BigInt(NOW + 30 * DAY + 1), NOW), 'valid');

const alerts = kycExpiryAlerts(
  [
    { wallet: A, expiry: BigInt(NOW + 10 * DAY), whitelisted: true, blocked: false },
    { wallet: B, expiry: BigInt(NOW - 3 * DAY), whitelisted: true, blocked: false },
    { wallet: C, expiry: BigInt(NOW - 3 * DAY), whitelisted: false, blocked: false },
    { wallet: '0x5555555555555555555555555555555555555555', expiry: BigInt(NOW - DAY), whitelisted: true, blocked: true },
    { wallet: '0x6666666666666666666666666666666666666666', expiry: BigInt(NOW + 90 * DAY), whitelisted: true, blocked: false },
    { wallet: '0x7777777777777777777777777777777777777777', expiry: 0n, whitelisted: true, blocked: false },
  ],
  NOW,
);
assert.deepEqual(alerts.map((a) => a.wallet), [B, A], 'only whitelisted, unblocked wallets, most urgent first');
assert.equal(alerts[0].state, 'expired');
assert.equal(alerts[0].days, -3);
assert.equal(alerts[1].days, 10);
assert.equal(kycExpiryAlerts([{ wallet: A, expiry: 1n, whitelisted: true, blocked: false }], 0).length, 0, 'no verdict before the clock is known');
assert.equal(kycExpirySummary(alerts), '1 verification has expired and 1 verification expires within 30 days.');
assert.equal(kycExpirySummary([]), 'No verification expires within the next 30 days.');

// ─── CSV ────────────────────────────────────────────────────────────────────
assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)", 'a formula is neutralised');
assert.equal(csvCell('@cmd'), "'@cmd");
assert.equal(csvCell('-12.5'), '-12.5', 'a plain negative number stays a number');
assert.equal(csvCell('a,b'), '"a,b"');
assert.equal(csvCell('say "hi"'), '"say ""hi"""');
assert.equal(csvCell(null), '');

const logCsv = userLogCsv(log);
const lines = logCsv.trimEnd().split('\r\n');
assert.equal(lines[0], 'date_utc,source,wallet,event,detail,amount_usdc,shares_base_units,reference');
assert.equal(lines.length, log.length + 1);
assert.ok(lines.some((l) => l.includes('"submitted to approved by ' + ACTOR + '. Note: ok, checked"')), 'a comma in a note is quoted');

const reg = registryCsv(users, new Map([[A, BigInt(NOW)], [B, 0n]]));
const regLines = reg.trimEnd().split('\r\n');
assert.equal(regLines.length, 1 + 4, 'one row per wallet');
assert.ok(regLines.some((l) => l.startsWith('"\'=HYPERLINK(""x"")"')), 'an applicant-typed formula is neutralised in the registry export');
assert.ok(regLines.some((l) => l.includes(',not set,')), 'a zero registry date reads as not set');

console.log('admin-user-registry-smoke: ok');
