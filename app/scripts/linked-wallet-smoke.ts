/**
 * Smoke: a wallet linked to an admin account is recognised with that account's roles.
 * Runs under `node --experimental-strip-types`, no network and no database: the store is
 * an in-memory table with the same shape the Supabase store returns.
 *
 * Regression for 2026-12-10: the signers of the protocol Safe are linked to the admin
 * account in app_user_wallets, but hold no role on ProtocolRoles themselves (the Safe does),
 * so the admin page answered "Access Denied" and the KYB queue refused their signature.
 */
import {
  canReviewKybAsLinkedWallet,
  createSupabaseLinkedWalletStore,
  linkedWalletRoles,
  type LinkedAccount,
  type LinkedWalletStore,
  type LinkedWalletSupabase,
} from '../src/lib/app-auth/linked-wallet.ts';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && detail ? ` -> ${detail}` : ''}`);
  if (!cond) failures++;
}

const SIGNER = '0x810fa6726eeB6014c2F77Bb4802A5734C28b0F3e';
const STRANGER = '0x1111111111111111111111111111111111111111';

function memoryStore(links: Record<string, LinkedAccount[]>): LinkedWalletStore {
  return {
    async accountsForWallet(address) {
      return links[address.toLowerCase()] ?? [];
    },
  };
}

const store = memoryStore({
  [SIGNER.toLowerCase()]: [{ status: 'active', roles: ['admin', 'kyb_operator', 'reviewer', 'support'] }],
});

const signerRoles = await linkedWalletRoles(SIGNER, store);
check('a linked signer gets the roles of its account', signerRoles.includes('admin') && signerRoles.includes('kyb_operator'));
check('and may review the KYB queue', canReviewKybAsLinkedWallet(signerRoles));
check('in any letter case', canReviewKybAsLinkedWallet(await linkedWalletRoles(SIGNER.toLowerCase(), store)));
check('a wallet with no link gets nothing', (await linkedWalletRoles(STRANGER, store)).length === 0);

const disabled = memoryStore({ [SIGNER.toLowerCase()]: [{ status: 'disabled', roles: ['admin'] }] });
check('a disabled account gives no roles', (await linkedWalletRoles(SIGNER, disabled)).length === 0);

const support = memoryStore({ [SIGNER.toLowerCase()]: [{ status: 'active', roles: ['support'] }] });
check('support alone does not open the KYB queue', !canReviewKybAsLinkedWallet(await linkedWalletRoles(SIGNER, support)));

const forged = memoryStore({ [SIGNER.toLowerCase()]: [{ status: 'active', roles: ['owner', 'superuser', 42] }] });
check('unknown role names are dropped', (await linkedWalletRoles(SIGNER, forged)).length === 0);

const broken: LinkedWalletStore = {
  async accountsForWallet() {
    throw new Error('database down');
  },
};
check('a storage failure gives no roles', (await linkedWalletRoles(SIGNER, broken)).length === 0);
check('no database gives no roles', (await linkedWalletRoles(SIGNER, null)).length === 0);

let reached = false;
const spy: LinkedWalletStore = {
  async accountsForWallet() {
    reached = true;
    return [{ status: 'active', roles: ['admin'] }];
  },
};
check('a malformed address gives no roles', (await linkedWalletRoles('0x81%', spy)).length === 0);
check('and never reaches the database', !reached);

// The Supabase store: the queries it builds and how it joins the three tables.
const calls: string[] = [];
const tables: Record<string, Record<string, unknown>[]> = {
  app_user_wallets: [
    { user_id: 'u-admin', wallet_address: SIGNER },
    { user_id: 'u-other', wallet_address: STRANGER },
  ],
  app_users: [
    { id: 'u-admin', status: 'active' },
    { id: 'u-other', status: 'active' },
  ],
  app_user_roles: [
    { user_id: 'u-admin', role: 'admin' },
    { user_id: 'u-other', role: 'kyb_operator' },
  ],
};
const fakeClient: LinkedWalletSupabase = {
  from(table) {
    return {
      select(columns) {
        return {
          ilike(column, value) {
            calls.push(`${table}.${columns} ilike ${column}=${value}`);
            const rows = tables[table].filter((row) => String(row[column]).toLowerCase() === value.toLowerCase());
            return Promise.resolve({ data: rows as { user_id: unknown }[], error: null });
          },
          in(column, values) {
            calls.push(`${table}.${columns} in ${column}`);
            return Promise.resolve({ data: tables[table].filter((row) => values.includes(row[column])), error: null });
          },
        };
      },
    };
  },
};
const dbRoles = await linkedWalletRoles(SIGNER.toLowerCase(), createSupabaseLinkedWalletStore(fakeClient));
check('the database store finds the link whatever the case', dbRoles.length === 1 && dbRoles[0] === 'admin', JSON.stringify(dbRoles));
check("and does not mix in another account's roles", !dbRoles.includes('kyb_operator'));
check('the lookup is by the exact address', calls[0] === `app_user_wallets.user_id ilike wallet_address=${SIGNER.toLowerCase()}`, calls[0]);

const failing: LinkedWalletSupabase = {
  from() {
    return {
      select() {
        return {
          ilike: () => Promise.resolve({ data: null, error: { message: 'boom' } }),
          in: () => Promise.resolve({ data: null, error: { message: 'boom' } }),
        };
      },
    };
  },
};
check('a database error gives no roles', (await linkedWalletRoles(SIGNER, createSupabaseLinkedWalletStore(failing))).length === 0);

if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('linked-wallet smoke: all checks passed');
