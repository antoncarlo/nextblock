import type { Address } from 'viem';
import type { AgentSpec } from '../agents/roster.ts';
import type { RoleId } from '../agents/types.ts';

/** The public key map written by gen-sim-wallets.mjs. Addresses only, never keys. */
export interface KeyMap {
  mnemonicFingerprint: string;
  accounts: { id: string; group: string; role: string | null; address: string }[];
}

/** Role name in the key map to the RoleId the roster uses. */
const ROLE_ID: Record<string, RoleId> = {
  UNDERWRITING_CURATOR_ROLE: 'UNDERWRITING_CURATOR',
  ALLOCATOR_ROLE: 'ALLOCATOR',
  SENTINEL_ROLE: 'SENTINEL',
  CLAIMS_COMMITTEE_ROLE: 'CLAIMS_COMMITTEE',
  AUTHORIZED_CEDANT_ROLE: 'AUTHORIZED_CEDANT',
  PREMIUM_DEPOSITOR_ROLE: 'PREMIUM_DEPOSITOR',
  KYC_OPERATOR_ROLE: 'KYC_OPERATOR',
  ORACLE_ROLE: 'ORACLE',
};

/** Role name to the agent family that drives it. */
const FAMILY: Record<string, string> = {
  UNDERWRITING_CURATOR_ROLE: 'A2',
  ALLOCATOR_ROLE: 'A3',
  SENTINEL_ROLE: 'A4',
  CLAIMS_COMMITTEE_ROLE: 'A5',
  AUTHORIZED_CEDANT_ROLE: 'A6',
  PREMIUM_DEPOSITOR_ROLE: 'A7',
  KYC_OPERATOR_ROLE: 'A8',
  ORACLE_ROLE: 'A9',
};

/**
 * Identities of the key map given a role the map does not list, with the agent that
 * drives them. The strategist needs a syndicate of its own: a second curator address,
 * because every agent signs with an address no other agent uses. The first Safe signer
 * of the simulation is otherwise idle, so it carries the role. The live setup grants it
 * with the others (grant-sim-roles prints it).
 */
export const EXTRA_ROLES: Record<string, { role: string; family: string }> = {
  'safe-signer-1': { role: 'UNDERWRITING_CURATOR_ROLE', family: 'A13' },
};

/** The agents of the live roster, and the role each role holder must hold. */
export function rosterFromMap(map: KeyMap): { specs: AgentSpec[]; roleOf: Map<Address, string> } {
  const specs: AgentSpec[] = [];
  const roleOf = new Map<Address, string>();
  for (const a of map.accounts) {
    const address = a.address as Address;
    const extra = EXTRA_ROLES[a.id];
    if (extra) {
      specs.push({ id: `${extra.family}-${a.id}`, role: ROLE_ID[extra.role]!, address });
      roleOf.set(address, extra.role);
    } else if (a.role && FAMILY[a.role]) {
      specs.push({ id: `${FAMILY[a.role]}-${a.id}`, role: ROLE_ID[a.role]!, address });
      roleOf.set(address, a.role);
    } else if (a.group === 'lp' || a.group === 'lp-smart') {
      specs.push({ id: `A11-${a.id}`, role: null, address });
    } else if (a.group === 'keeper') {
      specs.push({ id: `A12-${a.id}`, role: null, address });
    } else if (a.id === 'unauthorized') {
      specs.push({ id: `A14-${a.id}`, role: null, address });
    }
  }
  return { specs, roleOf };
}
