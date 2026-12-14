/**
 * A vault's public activity, from the protocol subgraph (ProtocolEvent rows that name the
 * vault). Pure: query string and parser, run by app/scripts/vault-activity-smoke.ts.
 *
 * Only the events an investor may see are kept, through an allowlist: what a company still
 * owes in premium and what is held back from a claim stay on the company side, so
 * ClaimOffsetAgainstPremium is never shown, and the claim events carry no amount. An event
 * not in the list is dropped, so a new event name stays hidden until someone decides.
 *
 * Author: Anton Carlo Santoro
 */

export type VaultActivityGroup = 'capital' | 'underwriting' | 'premium' | 'claims' | 'governance';

interface Rule {
  label: string;
  group: VaultActivityGroup;
  /** whether the amount of the event is shown */
  amount: boolean;
}

export const VAULT_ACTIVITY_RULES: Readonly<Record<string, Rule>> = {
  Deposit: { label: 'Deposit', group: 'capital', amount: true },
  Withdraw: { label: 'Withdrawal', group: 'capital', amount: true },
  PortfolioUnderwritten: { label: 'Portfolio underwritten', group: 'underwriting', amount: false },
  PortfolioAllocated: { label: 'Line allocated', group: 'underwriting', amount: true },
  PortfolioDeallocated: { label: 'Line released', group: 'underwriting', amount: true },
  PortfolioPremiumRecorded: { label: 'Premium received', group: 'premium', amount: true },
  FeesCollected: { label: 'Fees collected', group: 'premium', amount: true },
  PortfolioClaimReserved: { label: 'Claim reserve set', group: 'claims', amount: true },
  PortfolioClaimReserveReleased: { label: 'Claim reserve released', group: 'claims', amount: true },
  PortfolioClaimPaid: { label: 'Claim paid by the vault', group: 'claims', amount: true },
  ClaimSubmitted: { label: 'Claim filed', group: 'claims', amount: false },
  ClaimDisputed: { label: 'Claim disputed', group: 'claims', amount: false },
  ClaimApproved: { label: 'Claim approved', group: 'claims', amount: false },
  ClaimRejected: { label: 'Claim rejected', group: 'claims', amount: false },
  VaultCreated: { label: 'Vault created', group: 'governance', amount: false },
  SyndicateAssigned: { label: 'Syndicate assigned', group: 'governance', amount: false },
};

export const VAULT_ACTIVITY_GROUP_LABEL: Record<VaultActivityGroup, string> = {
  capital: 'Deposits and withdrawals',
  underwriting: 'Lines',
  premium: 'Premiums and fees',
  claims: 'Claims',
  governance: 'Governance',
};

export interface VaultActivityRow {
  id: string;
  name: string;
  label: string;
  group: VaultActivityGroup;
  /** null when the amount is not shown or not carried by the event */
  amount: bigint | null;
  actor: string | null;
  portfolioId: bigint | null;
  claimId: bigint | null;
  timestamp: number;
  txHash: string;
}

/** Newest first, at most 500 rows: the vault's own page, not an archive. */
export const VAULT_ACTIVITY_QUERY = `query VaultActivity($vault: Bytes!) {
  _meta { block { number timestamp } hasIndexingErrors }
  protocolEvents(first: 500, orderBy: timestamp, orderDirection: desc, where: { vault: $vault }) {
    id name amount actor portfolioId claimId timestamp txHash
  }
}`;

type Raw = Record<string, unknown>;

const uint = (v: unknown): bigint | null => (typeof v === 'string' && /^\d+$/.test(v) ? BigInt(v) : null);

/** Kept rows, newest first. A row without a readable time or transaction is dropped. */
export function parseVaultActivity(raw: unknown): VaultActivityRow[] {
  const list = Array.isArray(raw) ? (raw as Raw[]) : [];
  const out: VaultActivityRow[] = [];
  for (const r of list) {
    if (!r || typeof r !== 'object' || typeof r.name !== 'string') continue;
    const rule = VAULT_ACTIVITY_RULES[r.name];
    if (!rule) continue;
    const ts = uint(r.timestamp);
    if (ts === null || typeof r.txHash !== 'string' || typeof r.id !== 'string') continue;
    out.push({
      id: r.id,
      name: r.name,
      label: rule.label,
      group: rule.group,
      amount: rule.amount ? uint(r.amount) : null,
      actor: typeof r.actor === 'string' ? r.actor : null,
      portfolioId: uint(r.portfolioId),
      claimId: uint(r.claimId),
      timestamp: Number(ts),
      txHash: r.txHash,
    });
  }
  return out.sort((a, b) => b.timestamp - a.timestamp);
}
