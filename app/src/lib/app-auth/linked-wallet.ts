/**
 * SERVER-ONLY: the application roles a wallet carries because it is linked to an account.
 *
 * The admin account links its wallets in `app_user_wallets` (the signers of the protocol
 * Safe, for example). Those wallets hold no role of their own on ProtocolRoles: the role
 * belongs to the Safe. Until now a linked wallet was refused by the KYB queue and the admin
 * page unless its owner also signed in with e-mail. This module lets the wallet itself be
 * recognised, with the roles of the account it is linked to.
 *
 * It answers only "which roles": proving control of the wallet (a fresh signature) stays
 * with the caller. An account that is not active gives no roles, and anything that cannot be
 * read gives no roles either, so a storage failure never opens access.
 *
 * Relative imports only, so it runs under `node --experimental-strip-types`
 * (app/scripts/linked-wallet-smoke.ts).
 */

export const LINKED_WALLET_ROLES = ['admin', 'kyb_operator', 'reviewer', 'support'] as const;
export type LinkedWalletRole = (typeof LINKED_WALLET_ROLES)[number];

/** Roles that may read and decide the KYB queue: the same ones the e-mail path accepts. */
export const KYB_REVIEW_ROLES: readonly LinkedWalletRole[] = ['admin', 'kyb_operator', 'reviewer'];

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** One account the wallet is linked to, as storage returns it. */
export interface LinkedAccount {
  status: unknown;
  roles: readonly unknown[];
}

export interface LinkedWalletStore {
  /** Every account linked to this address, compared without regard to letter case. */
  accountsForWallet(address: `0x${string}`): Promise<LinkedAccount[]>;
}

/** The roles of the active accounts linked to the wallet; empty on any doubt. */
export async function linkedWalletRoles(address: string, store: LinkedWalletStore | null): Promise<LinkedWalletRole[]> {
  if (!store || !EVM_ADDRESS_RE.test(address)) return [];
  let accounts: LinkedAccount[];
  try {
    accounts = await store.accountsForWallet(address as `0x${string}`);
  } catch {
    return [];
  }
  const roles = new Set<LinkedWalletRole>();
  for (const account of accounts) {
    if (account.status !== 'active') continue;
    for (const role of account.roles) {
      if (LINKED_WALLET_ROLES.includes(role as LinkedWalletRole)) roles.add(role as LinkedWalletRole);
    }
  }
  return [...roles];
}

export function canReviewKybAsLinkedWallet(roles: readonly LinkedWalletRole[]): boolean {
  return KYB_REVIEW_ROLES.some((role) => roles.includes(role));
}

interface QueryResult<T> {
  data: T[] | null;
  error: unknown;
}

/** The subset of the Supabase client used here. */
export interface LinkedWalletSupabase {
  from(table: string): {
    select(columns: string): {
      ilike(column: string, value: string): PromiseLike<QueryResult<{ user_id: unknown }>>;
      in(column: string, values: unknown[]): PromiseLike<QueryResult<Record<string, unknown>>>;
    };
  };
}

/**
 * Reads the links from the database. The address is checked to be 0x plus 40 hex digits
 * before it reaches `ilike`, so it carries no pattern characters: the match is exact,
 * only without regard to letter case (addresses are stored in checksum case).
 */
export function createSupabaseLinkedWalletStore(client: LinkedWalletSupabase): LinkedWalletStore {
  return {
    async accountsForWallet(address) {
      if (!EVM_ADDRESS_RE.test(address)) return [];
      const links = await client.from('app_user_wallets').select('user_id').ilike('wallet_address', address);
      if (links.error) throw new Error('wallet link lookup failed');
      const userIds = [...new Set((links.data ?? []).map((row) => row.user_id).filter((id) => typeof id === 'string'))];
      if (userIds.length === 0) return [];

      const [users, roles] = await Promise.all([
        client.from('app_users').select('id,status').in('id', userIds),
        client.from('app_user_roles').select('user_id,role').in('user_id', userIds),
      ]);
      if (users.error || roles.error) throw new Error('linked account lookup failed');

      return (users.data ?? []).map((user) => ({
        status: user.status,
        roles: (roles.data ?? []).filter((row) => row.user_id === user.id).map((row) => row.role),
      }));
    },
  };
}
