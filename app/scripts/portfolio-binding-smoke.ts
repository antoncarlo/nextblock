/**
 * The page that binds a portfolio to a vault offers what the distributor will accept:
 * a vault of one's own, a portfolio not yet bound, and governance for the rest.
 *
 *   node --experimental-strip-types app/scripts/portfolio-binding-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import {
  BINDING_REFUSAL_TEXT,
  bindableVaults,
  bindingRefusal,
  describeBindingError,
} from '../src/lib/portfolio/binding.ts';

const ZERO = '0x0000000000000000000000000000000000000000';
const SYNDICATE_A = '0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa';
const SYNDICATE_B = '0xBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBb';
const GOVERNANCE = '0x0000000000000000000000000000000000000099';
const VAULT_A = '0x00000000000000000000000000000000000000a1';
const VAULT_B = '0x00000000000000000000000000000000000000b1';
const VAULT_OPEN = '0x00000000000000000000000000000000000000c1';

const vaults = [
  { address: VAULT_A, manager: SYNDICATE_A },
  { address: VAULT_B, manager: SYNDICATE_B },
  { address: VAULT_OPEN, manager: ZERO },
];

// --- which vaults a wallet is offered ---
assert.deepEqual(bindableVaults(vaults, SYNDICATE_A, false), [VAULT_A], 'a Syndicate is offered its own vault only');
assert.deepEqual(
  bindableVaults(vaults, SYNDICATE_A.toLowerCase(), false),
  [VAULT_A],
  'addresses compare whatever their case',
);
assert.deepEqual(bindableVaults(vaults, GOVERNANCE, false), [], 'a wallet that manages nothing is offered nothing');
assert.deepEqual(bindableVaults(vaults, GOVERNANCE, true), [VAULT_A, VAULT_B, VAULT_OPEN], 'governance is offered all');
assert.deepEqual(bindableVaults(vaults, undefined, true), [], 'no wallet, no offer');
assert.deepEqual(
  bindableVaults([{ address: VAULT_OPEN, manager: ZERO }], SYNDICATE_A, false),
  [],
  'a vault with no Syndicate is offered to no Syndicate',
);

// --- what would be refused ---
const base = { chosenVault: VAULT_A, chosenManager: SYNDICATE_A, bound: ZERO, wallet: SYNDICATE_A, isOwner: false };
assert.equal(bindingRefusal(base), null, 'the Syndicate binds a free portfolio to its own vault');
assert.equal(bindingRefusal({ ...base, wallet: SYNDICATE_B }), 'not-syndicate', 'another curator does not');
assert.equal(bindingRefusal({ ...base, bound: VAULT_B }), 'already-bound', 'a bound portfolio is not taken');
assert.equal(bindingRefusal({ ...base, bound: VAULT_A }), 'already-bound-here');
assert.equal(bindingRefusal({ ...base, chosenVault: undefined }), 'no-vault');
assert.equal(bindingRefusal({ ...base, bound: undefined }), null, 'an unread binding is treated as none: the contract decides');

// governance: binds anywhere, moves a binding, and is told when there is nothing to change
const gov = { ...base, wallet: GOVERNANCE, isOwner: true };
assert.equal(bindingRefusal(gov), null);
assert.equal(bindingRefusal({ ...gov, bound: VAULT_B }), null, 'governance moves a binding');
assert.equal(bindingRefusal({ ...gov, chosenVault: VAULT_OPEN, chosenManager: ZERO }), null, 'and binds a vault with no Syndicate');
assert.equal(bindingRefusal({ ...gov, bound: VAULT_A }), 'already-bound-here');

// every refusal has words
for (const key of ['no-vault', 'already-bound-here', 'already-bound', 'not-syndicate'] as const) {
  assert.ok(BINDING_REFUSAL_TEXT[key].length > 20, key);
}

// --- a refusal of the contract, in words ---
assert.match(describeBindingError('PremiumDistributor__NotVaultSyndicate(0x…, 0x…)'), /Only the Syndicate/);
assert.match(describeBindingError('PremiumDistributor__AlreadyBound(3, 0x…)'), /governance/);
assert.match(describeBindingError('PremiumDistributor__VaultNotRegistered(0x…)'), /factory/);
assert.match(describeBindingError('PremiumDistributor__VaultChangeAfterFunding(3)'), /no longer be changed/);
assert.match(describeBindingError('PremiumDistributor__UnauthorizedRole(0x…, 0x…)'), /role/);
assert.match(describeBindingError('User rejected the request.'), /cancelled/);
assert.equal(describeBindingError('something else\nwith details'), 'something else');

console.log('portfolio-binding smoke: ok');
