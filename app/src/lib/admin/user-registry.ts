/**
 * Operator view of who uses the protocol: the records the application already keeps
 * (accounts, linked wallets, onboarding applications, review decisions, identity checks,
 * sanctions screenings, notifications), grouped by person, with the history of what their
 * wallets did on-chain and the state of their verification expiry on the ComplianceRegistry.
 *
 * Pure: no React, no network, no Supabase. The server route reads the tables and passes the
 * raw rows here; the console reads the subgraph and the chain and passes those here too.
 * Run by app/scripts/admin-user-registry-smoke.ts.
 *
 * Nothing is invented: a row with a missing or malformed field is dropped, and a table that
 * could not be read is named in `unavailable` rather than shown as empty.
 *
 * Author: Anton Carlo Santoro
 */
import type { ActivityItem } from '../portfolio/activity.ts';

type Row = Record<string, unknown>;

// ─── Records ────────────────────────────────────────────────────────────────

export interface RegistryApplication {
  id: string;
  applicantType: string;
  walletAddress: string;
  companyName: string;
  legalEntityType: string;
  jurisdiction: string;
  licenseNumber: string | null;
  contactName: string;
  contactEmail: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface RegistryReviewEvent {
  id: string;
  applicationId: string;
  actorAddress: string;
  actorEmail: string | null;
  actorMethod: string;
  fromStatus: string;
  toStatus: string;
  note: string | null;
  createdAt: string;
}

export interface RegistryIdentityCheck {
  applicationId: string;
  status: string;
  environment: string;
  companyName: string | null;
  companyRegistrationNumber: string | null;
  companyCountryCode: string | null;
  companyRegistryStatus: string | null;
  usedForApprovalAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RegistryScreening {
  applicationId: string;
  subjectName: string;
  provider: string;
  resultCode: string;
  matchCount: number;
  ts: string;
}

export interface RegistryAccountWallet {
  address: string;
  label: string | null;
  isPrimary: boolean;
  createdAt: string;
}

export interface RegistryAccount {
  userId: string;
  email: string;
  displayName: string | null;
  status: string;
  createdAt: string;
  roles: string[];
  wallets: RegistryAccountWallet[];
}

export interface RegistryNotification {
  recipient: string;
  kind: string;
  message: string;
  readAt: string | null;
  createdAt: string;
}

/** Every table the registry reads. */
export const REGISTRY_SOURCES = [
  'kyb_applications',
  'kyb_review_events',
  'kyb_identity_verifications',
  'sanctions_screening_runs',
  'app_users',
  'app_user_roles',
  'app_user_wallets',
  'notifications',
] as const;
export type RegistrySource = (typeof REGISTRY_SOURCES)[number];

export interface RegistrySnapshot {
  applications: RegistryApplication[];
  events: RegistryReviewEvent[];
  identity: RegistryIdentityCheck[];
  screenings: RegistryScreening[];
  accounts: RegistryAccount[];
  notifications: RegistryNotification[];
  /** Tables that could not be read: their records are missing, not absent. */
  unavailable: RegistrySource[];
}

/** Raw rows per table, as Supabase returns them; null when the read failed. */
export type RawRegistryRows = Partial<Record<RegistrySource, unknown[] | null>>;

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}
function rows(v: unknown[] | null | undefined): Row[] {
  return Array.isArray(v) ? (v.filter((r) => r && typeof r === 'object') as Row[]) : [];
}
function addr(v: unknown): string | null {
  return typeof v === 'string' && ADDRESS_RE.test(v) ? v.toLowerCase() : null;
}

/** Turns the raw table rows into typed records, dropping any row without its key fields. */
export function snapshotFromRows(raw: RawRegistryRows): RegistrySnapshot {
  const unavailable = REGISTRY_SOURCES.filter((s) => raw[s] === null || raw[s] === undefined);

  const applications: RegistryApplication[] = [];
  for (const r of rows(raw.kyb_applications)) {
    const id = str(r.id);
    const wallet = addr(r.wallet_address);
    const createdAt = str(r.created_at);
    if (!id || !wallet || !createdAt) continue;
    applications.push({
      id,
      applicantType: str(r.applicant_type) ?? 'unknown',
      walletAddress: wallet,
      companyName: str(r.company_name) ?? '',
      legalEntityType: str(r.legal_entity_type) ?? '',
      jurisdiction: str(r.jurisdiction) ?? '',
      licenseNumber: str(r.license_number),
      contactName: str(r.contact_name) ?? '',
      contactEmail: str(r.contact_email) ?? '',
      status: str(r.status) ?? 'unknown',
      createdAt,
      updatedAt: str(r.updated_at) ?? createdAt,
    });
  }

  const events: RegistryReviewEvent[] = [];
  for (const r of rows(raw.kyb_review_events)) {
    const id = str(r.id);
    const applicationId = str(r.application_id);
    const createdAt = str(r.created_at);
    const toStatus = str(r.to_status);
    if (!id || !applicationId || !createdAt || !toStatus) continue;
    events.push({
      id,
      applicationId,
      actorAddress: str(r.actor_address) ?? '',
      actorEmail: str(r.actor_email),
      actorMethod: str(r.actor_method) ?? 'wallet',
      fromStatus: str(r.from_status) ?? '',
      toStatus,
      note: str(r.note),
      createdAt,
    });
  }

  const identity: RegistryIdentityCheck[] = [];
  for (const r of rows(raw.kyb_identity_verifications)) {
    const applicationId = str(r.application_id);
    const createdAt = str(r.created_at);
    if (!applicationId || !createdAt) continue;
    identity.push({
      applicationId,
      status: str(r.status) ?? 'unknown',
      environment: str(r.observed_environment) ?? str(r.environment) ?? 'unknown',
      companyName: str(r.company_name),
      companyRegistrationNumber: str(r.company_registration_number),
      companyCountryCode: str(r.company_country_code),
      companyRegistryStatus: str(r.company_registry_status),
      usedForApprovalAt: str(r.used_for_approval_at),
      createdAt,
      updatedAt: str(r.updated_at) ?? createdAt,
    });
  }

  const screenings: RegistryScreening[] = [];
  for (const r of rows(raw.sanctions_screening_runs)) {
    const applicationId = str(r.kyb_application_id);
    const ts = str(r.ts);
    if (!applicationId || !ts) continue;
    screenings.push({
      applicationId,
      subjectName: str(r.subject_name) ?? '',
      provider: str(r.provider) ?? '',
      resultCode: str(r.result_code) ?? 'unknown',
      matchCount: typeof r.match_count === 'number' ? r.match_count : 0,
      ts,
    });
  }

  const rolesByUser = new Map<string, string[]>();
  for (const r of rows(raw.app_user_roles)) {
    const userId = str(r.user_id);
    const role = str(r.role);
    if (!userId || !role) continue;
    rolesByUser.set(userId, [...(rolesByUser.get(userId) ?? []), role]);
  }
  const walletsByUser = new Map<string, RegistryAccountWallet[]>();
  for (const r of rows(raw.app_user_wallets)) {
    const userId = str(r.user_id);
    const wallet = addr(r.wallet_address);
    if (!userId || !wallet) continue;
    walletsByUser.set(userId, [
      ...(walletsByUser.get(userId) ?? []),
      { address: wallet, label: str(r.label), isPrimary: r.is_primary === true, createdAt: str(r.created_at) ?? '' },
    ]);
  }
  const accounts: RegistryAccount[] = [];
  for (const r of rows(raw.app_users)) {
    const userId = str(r.id);
    const email = str(r.email);
    if (!userId || !email) continue;
    accounts.push({
      userId,
      email,
      displayName: str(r.display_name),
      status: str(r.status) ?? 'active',
      createdAt: str(r.created_at) ?? '',
      roles: (rolesByUser.get(userId) ?? []).sort(),
      wallets: walletsByUser.get(userId) ?? [],
    });
  }

  const notifications: RegistryNotification[] = [];
  for (const r of rows(raw.notifications)) {
    const recipient = addr(r.recipient_addr);
    const createdAt = str(r.created_at);
    const message = str(r.message);
    if (!recipient || !createdAt || !message) continue;
    notifications.push({ recipient, kind: str(r.kind) ?? '', message, readAt: str(r.read_at), createdAt });
  }

  return { applications, events, identity, screenings, accounts, notifications, unavailable };
}

// ─── People ─────────────────────────────────────────────────────────────────

export interface RegistryUser {
  /** "account:<id>" for an account, "wallet:<address>" for a wallet with no account. */
  key: string;
  label: string;
  account: RegistryAccount | null;
  /** Lowercase, the primary wallet first. */
  wallets: string[];
  applications: RegistryApplication[];
  events: RegistryReviewEvent[];
  identity: RegistryIdentityCheck[];
  screenings: RegistryScreening[];
  notifications: RegistryNotification[];
}

/**
 * One entry per person: an account with every wallet linked to it, then each wallet that
 * appears in an application, in a notification or on the ComplianceRegistry (`onchainWallets`)
 * without belonging to an account. Records attach through the wallet they name.
 */
export function buildUserRegistry(s: RegistrySnapshot, onchainWallets: readonly string[] = []): RegistryUser[] {
  const users: RegistryUser[] = [];
  const byWallet = new Map<string, RegistryUser>();

  const blank = (key: string, label: string, account: RegistryAccount | null): RegistryUser => ({
    key,
    label,
    account,
    wallets: [],
    applications: [],
    events: [],
    identity: [],
    screenings: [],
    notifications: [],
  });

  for (const a of s.accounts) {
    const u = blank(`account:${a.userId}`, a.displayName ?? a.email, a);
    const ordered = [...a.wallets].sort((x, y) => Number(y.isPrimary) - Number(x.isPrimary));
    for (const w of ordered) {
      if (byWallet.has(w.address)) continue;
      u.wallets.push(w.address);
      byWallet.set(w.address, u);
    }
    users.push(u);
  }

  const ensureWallet = (wallet: string): RegistryUser | null => {
    const w = addr(wallet);
    if (!w) return null;
    let u = byWallet.get(w);
    if (!u) {
      u = blank(`wallet:${w}`, w, null);
      u.wallets.push(w);
      byWallet.set(w, u);
      users.push(u);
    }
    return u;
  };

  const appOwner = new Map<string, RegistryUser>();
  for (const app of s.applications) {
    const u = ensureWallet(app.walletAddress);
    if (!u) continue;
    u.applications.push(app);
    appOwner.set(app.id, u);
  }
  for (const e of s.events) appOwner.get(e.applicationId)?.events.push(e);
  for (const i of s.identity) appOwner.get(i.applicationId)?.identity.push(i);
  for (const r of s.screenings) appOwner.get(r.applicationId)?.screenings.push(r);
  for (const n of s.notifications) ensureWallet(n.recipient)?.notifications.push(n);
  for (const w of onchainWallets) ensureWallet(w);

  for (const u of users) {
    if (u.account) continue;
    // The most recent application names the entity behind a wallet with no account.
    const latest = [...u.applications].sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
    if (latest?.companyName) u.label = latest.companyName;
  }
  return users;
}

/** Case-insensitive match on the label, e-mail, wallets, entity and contact. */
export function matchesUser(u: RegistryUser, term: string): boolean {
  const t = term.trim().toLowerCase();
  if (!t) return true;
  const hay = [
    u.label,
    u.account?.email ?? '',
    ...u.wallets,
    ...u.applications.flatMap((a) => [a.companyName, a.contactName, a.contactEmail]),
  ];
  return hay.some((h) => h.toLowerCase().includes(t));
}

// ─── Log ────────────────────────────────────────────────────────────────────

export type LogSource = 'on-chain' | 'backend';

export interface UserLogEntry {
  /** Unix seconds. */
  timestamp: number;
  source: LogSource;
  wallet: string;
  category: string;
  detail: string;
  /** Exact USDC amount with six decimals, empty when the event moves no money. */
  amountUsdc: string;
  /** Raw share units, empty when the event moves no shares. */
  shares: string;
  /** Transaction hash for chain events, record id for backend ones. */
  reference: string;
}

const ACTIVITY_LABEL: Record<ActivityItem['kind'], string> = {
  deposit: 'Deposit',
  withdraw: 'Withdrawal',
  request: 'Exit request',
  claim: 'Exit payment collected',
  pastPremium: 'Past premium received',
};

/** USDC base units (6 decimals) as an exact decimal string. */
export function usdcString(v: bigint): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  return `${neg ? '-' : ''}${a / 1_000_000n}.${(a % 1_000_000n).toString().padStart(6, '0')}`;
}

function seconds(iso: string): number | null {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/** A wallet's on-chain activity, as indexed by the protocol subgraph. */
export function onchainLogEntries(wallet: string, items: readonly ActivityItem[]): UserLogEntry[] {
  return items.map((i) => ({
    timestamp: i.timestamp,
    source: 'on-chain' as const,
    wallet: wallet.toLowerCase(),
    category: ACTIVITY_LABEL[i.kind],
    detail: i.epochId !== undefined ? `Epoch ${i.epochId.toString()}` : i.vault ? `Vault ${i.vault}` : '',
    amountUsdc: i.assets !== undefined ? usdcString(i.assets) : '',
    shares: i.shares !== undefined && i.shares > 0n ? i.shares.toString() : '',
    reference: i.txHash,
  }));
}

/** The records the application holds on the person, as log lines. */
export function backendLogEntries(u: RegistryUser): UserLogEntry[] {
  const out: UserLogEntry[] = [];
  const push = (iso: string, wallet: string, category: string, detail: string, reference: string) => {
    const ts = seconds(iso);
    if (ts === null) return;
    out.push({ timestamp: ts, source: 'backend', wallet, category, detail, amountUsdc: '', shares: '', reference });
  };
  const appById = new Map(u.applications.map((a) => [a.id, a]));

  if (u.account) {
    push(u.account.createdAt, '', 'Account created', `${u.account.email} (${u.account.status})`, u.account.userId);
    for (const w of u.account.wallets) {
      push(w.createdAt, w.address, 'Wallet linked', w.isPrimary ? 'Primary wallet' : (w.label ?? 'Linked wallet'), u.account.userId);
    }
  }
  for (const a of u.applications) {
    push(a.createdAt, a.walletAddress, 'Application submitted', `${a.applicantType}: ${a.companyName}, ${a.jurisdiction}`, a.id);
  }
  for (const e of u.events) {
    const app = appById.get(e.applicationId);
    const by = e.actorMethod === 'email' && e.actorEmail ? e.actorEmail : e.actorAddress;
    const note = e.note ? `. Note: ${e.note}` : '';
    push(e.createdAt, app?.walletAddress ?? '', 'Application review', `${e.fromStatus} to ${e.toStatus} by ${by}${note}`, e.applicationId);
  }
  for (const i of u.identity) {
    const app = appById.get(i.applicationId);
    const company = i.companyName ? `, registry record ${i.companyName}` : '';
    push(i.updatedAt, app?.walletAddress ?? '', 'Identity check', `${i.status} (${i.environment})${company}`, i.applicationId);
  }
  for (const r of u.screenings) {
    const app = appById.get(r.applicationId);
    push(r.ts, app?.walletAddress ?? '', 'Sanctions screening', `${r.resultCode}, ${r.matchCount} match(es), ${r.provider}`, r.applicationId);
  }
  for (const n of u.notifications) {
    push(n.createdAt, n.recipient, 'Notification', n.message, n.kind);
  }
  return out;
}

/** Newest first. */
export function mergeLog(...lists: UserLogEntry[][]): UserLogEntry[] {
  return lists.flat().sort((a, b) => b.timestamp - a.timestamp);
}

// ─── Verification expiry ────────────────────────────────────────────────────

/** Alert horizon: a verification that lapses within this many days is flagged. */
export const KYC_ALERT_WINDOW_DAYS = 30;
const DAY = 86_400;

export type KycExpiryState = 'not-set' | 'expired' | 'expiring' | 'valid';

/**
 * Where a ComplianceRegistry kycExpiry stands against `now` (unix seconds). Zero means the
 * registry holds no date. The registry treats `expiry < block.timestamp` as lapsed, so an
 * expiry equal to now is still valid.
 */
export function classifyKycExpiry(expiry: bigint, now: number, windowDays: number = KYC_ALERT_WINDOW_DAYS): KycExpiryState {
  if (expiry === 0n) return 'not-set';
  const e = Number(expiry);
  if (e < now) return 'expired';
  if (e - now <= windowDays * DAY) return 'expiring';
  return 'valid';
}

export interface KycExpiryInput {
  wallet: string;
  expiry: bigint;
  /** Only wallets still whitelisted and not blocked are alerted: for the others the date governs nothing. */
  whitelisted: boolean;
  blocked: boolean;
}

export interface KycExpiryAlert {
  wallet: string;
  expiry: number;
  state: 'expired' | 'expiring';
  /** Whole days until the date, negative once it has passed. */
  days: number;
}

/** The wallets to act on, the most urgent first. Nothing is returned before the clock is known. */
export function kycExpiryAlerts(entries: readonly KycExpiryInput[], now: number, windowDays: number = KYC_ALERT_WINDOW_DAYS): KycExpiryAlert[] {
  if (now <= 0) return [];
  const seen = new Set<string>();
  const out: KycExpiryAlert[] = [];
  for (const e of entries) {
    const w = addr(e.wallet);
    if (!w || seen.has(w) || !e.whitelisted || e.blocked) continue;
    seen.add(w);
    const state = classifyKycExpiry(e.expiry, now, windowDays);
    if (state !== 'expired' && state !== 'expiring') continue;
    const expiry = Number(e.expiry);
    out.push({ wallet: w, expiry, state, days: Math.floor((expiry - now) / DAY) });
  }
  return out.sort((a, b) => a.expiry - b.expiry);
}

/** One line for the bell and the e-mail digest. */
export function kycExpirySummary(alerts: readonly KycExpiryAlert[]): string {
  const expired = alerts.filter((a) => a.state === 'expired').length;
  const expiring = alerts.length - expired;
  const parts: string[] = [];
  if (expired > 0) parts.push(`${expired} ${expired === 1 ? 'verification has' : 'verifications have'} expired`);
  if (expiring > 0) parts.push(`${expiring} ${expiring === 1 ? 'verification expires' : 'verifications expire'} within ${KYC_ALERT_WINDOW_DAYS} days`);
  return parts.length > 0 ? `${parts.join(' and ')}.` : 'No verification expires within the next 30 days.';
}

// ─── CSV ────────────────────────────────────────────────────────────────────

/**
 * One CSV field. A value a spreadsheet would read as a formula (=, +, -, @, tab, return)
 * is prefixed with a quote mark, so an applicant-typed name cannot run in the operator's
 * spreadsheet; then the field is quoted when it holds a separator, a quote or a line break.
 */
export function csvCell(value: string | number | boolean | null | undefined): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function toCsv(header: readonly string[], body: readonly (readonly (string | number | boolean | null | undefined)[])[]): string {
  return [header, ...body].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function isoOf(ts: number): string {
  return new Date(ts * 1000).toISOString();
}

export function userLogCsv(entries: readonly UserLogEntry[]): string {
  return toCsv(
    ['date_utc', 'source', 'wallet', 'event', 'detail', 'amount_usdc', 'shares_base_units', 'reference'],
    entries.map((e) => [isoOf(e.timestamp), e.source, e.wallet, e.category, e.detail, e.amountUsdc, e.shares, e.reference]),
  );
}

/** The registry, one row per wallet (a person with no wallet gets one row with the wallet empty). */
export function registryCsv(users: readonly RegistryUser[], expiryByWallet: ReadonlyMap<string, bigint> = new Map()): string {
  const body: (string | number)[][] = [];
  for (const u of users) {
    const latest = [...u.applications].sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
    const wallets = u.wallets.length > 0 ? u.wallets : [''];
    for (const w of wallets) {
      const own = u.applications.filter((a) => a.walletAddress === w);
      const app = own.sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0] ?? latest;
      const expiry = w ? expiryByWallet.get(w) : undefined;
      body.push([
        u.label,
        u.account?.email ?? '',
        u.account?.roles.join(' ') ?? '',
        w,
        app?.applicantType ?? '',
        app?.companyName ?? '',
        app?.jurisdiction ?? '',
        app?.status ?? '',
        app?.contactName ?? '',
        app?.contactEmail ?? '',
        expiry === undefined ? '' : expiry === 0n ? 'not set' : isoOf(Number(expiry)),
        u.applications.length,
        u.notifications.length,
      ]);
    }
  }
  return toCsv(
    ['name', 'account_email', 'account_roles', 'wallet', 'applicant_type', 'entity', 'jurisdiction', 'application_status', 'contact_name', 'contact_email', 'kyc_expiry_utc', 'applications', 'notifications'],
    body,
  );
}

export function kycExpiryCsv(alerts: readonly KycExpiryAlert[], labelOf: (wallet: string) => string = () => ''): string {
  return toCsv(
    ['wallet', 'name', 'state', 'kyc_expiry_utc', 'days'],
    alerts.map((a) => [a.wallet, labelOf(a.wallet), a.state, isoOf(a.expiry), a.days]),
  );
}
