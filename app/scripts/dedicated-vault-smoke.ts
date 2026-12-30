/**
 * A vault is dedicated to one company or shared: what the pages offer and refuse,
 * and the operation governance runs to create a dedicated one.
 *
 *   node --experimental-strip-types app/scripts/dedicated-vault-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { decodeFunctionData, getAddress } from 'viem';
import {
  DEDICATED_EXPOSURE_NOTICE,
  DEDICATION_REFUSAL_TEXT,
  bindingDedicationRefusal,
  describeDedicationError,
  payerDedicationRefusal,
  portfoliosOfferedTo,
  readDedication,
  vaultsDedicatedTo,
} from '../src/lib/vault/dedication.ts';
import {
  buildDedicatedVaultOperation,
  buildDedicatedVaultRequest,
  dedicatedVaultConsoleHref,
  dedicatedVaultFormError,
  percentToBps,
} from '../src/lib/governance/dedicatedVault.ts';
import { describeBindingError } from '../src/lib/portfolio/binding.ts';

const ZERO = '0x0000000000000000000000000000000000000000';
const COMPANY = getAddress('0x00000000000000000000000000000000000000c0');
const OTHER = getAddress('0x00000000000000000000000000000000000000d0');
const FACTORY = getAddress('0x00000000000000000000000000000000000000f0');
const VAULT_D = '0x00000000000000000000000000000000000000a1';
const VAULT_S = '0x00000000000000000000000000000000000000b1';

// --- what the vault answered ---
assert.deepEqual(readDedication({ result: COMPANY }), { kind: 'dedicated', company: COMPANY });
assert.deepEqual(readDedication({ result: ZERO }), { kind: 'shared' }, 'the zero address is a shared vault');
assert.deepEqual(readDedication({ failed: true }), { kind: 'shared' }, 'a vault that predates the rule is shared');
assert.deepEqual(readDedication({}), { kind: 'unknown' }, 'no answer yet is not an answer');
assert.deepEqual(readDedication({ result: 'not an address' }), { kind: 'unknown' });

const dedicated = readDedication({ result: COMPANY });
const shared = readDedication({ result: ZERO });
const unknown = readDedication({});

// --- which portfolios a vault is offered ---
const portfolios = [
  { id: 1, cedant: COMPANY },
  { id: 2, cedant: OTHER },
  { id: 3, cedant: COMPANY.toLowerCase() },
];
assert.deepEqual(portfoliosOfferedTo(portfolios, dedicated).map((p) => p.id), [1, 3], 'only the company, whatever the case');
assert.deepEqual(portfoliosOfferedTo(portfolios, shared).map((p) => p.id), [1, 2, 3], 'a shared vault takes any');
assert.deepEqual(portfoliosOfferedTo(portfolios, unknown).map((p) => p.id), [1, 2, 3], 'unknown hides nothing: the contract decides');
assert.deepEqual(portfoliosOfferedTo([{ id: 2, cedant: OTHER }], dedicated), [], 'nothing to offer is an empty list');

// --- what would be refused ---
assert.equal(bindingDedicationRefusal(dedicated, COMPANY), null);
assert.equal(bindingDedicationRefusal(dedicated, OTHER), 'foreign-portfolio');
assert.equal(bindingDedicationRefusal(shared, OTHER), null);
assert.equal(bindingDedicationRefusal(dedicated, undefined), null, 'an unread portfolio is not refused here');
assert.equal(payerDedicationRefusal(dedicated, COMPANY.toLowerCase()), null, 'the company pays');
assert.equal(payerDedicationRefusal(dedicated, OTHER), 'not-the-company');
assert.equal(payerDedicationRefusal(shared, OTHER), null, 'a shared vault takes any authorised payer');
assert.equal(payerDedicationRefusal(dedicated, undefined), null);
for (const key of ['foreign-portfolio', 'not-the-company'] as const) {
  assert.ok(DEDICATION_REFUSAL_TEXT[key].length > 40, key);
}
assert.match(DEDICATED_EXPOSURE_NOTICE, /one Reinsurer/);
assert.match(DEDICATED_EXPOSURE_NOTICE, /absolute ceilings/);

// --- the vaults of a company ---
const list = [
  { address: VAULT_D, dedication: dedicated },
  { address: VAULT_S, dedication: shared },
];
assert.deepEqual(vaultsDedicatedTo(list, COMPANY), [VAULT_D]);
assert.deepEqual(vaultsDedicatedTo(list, OTHER), []);
assert.deepEqual(vaultsDedicatedTo(list, undefined), []);

// --- refusals of the contracts, in words ---
assert.match(describeDedicationError('PremiumDistributor__NotDedicatedCedant(3, 0x…, 0x…)')!, /belongs to another/);
assert.match(describeDedicationError('PremiumDistributor__NotDedicatedPayer(0x…, 0x…)')!, /only that Reinsurer pays/);
assert.match(describeDedicationError('InsuranceVault__CedantIsCurator(0x…)')!, /Curator/);
assert.match(describeDedicationError('VaultFactory__NotACedant(0x…)')!, /Reinsurer role/);
assert.equal(describeDedicationError('something else'), null);
assert.match(describeBindingError('PremiumDistributor__NotDedicatedCedant(3, 0x…, 0x…)'), /belongs to another/);

// --- the form ---
const form = {
  name: 'NextBlock Company Re',
  symbol: 'nbCO',
  vaultName: 'Company Re',
  company: COMPANY,
  bufferPercent: '20',
  managementFeePercent: '0.5',
};
assert.equal(percentToBps('20'), 2000);
assert.equal(percentToBps('0.5'), 50);
assert.equal(percentToBps('0.55'), 55);
assert.equal(percentToBps('0.555'), null, 'no more than two decimals: a basis point is the unit');
assert.equal(percentToBps('abc'), null);
assert.equal(percentToBps('-1'), null);

assert.equal(dedicatedVaultFormError(form), null);
assert.match(dedicatedVaultFormError({ ...form, name: ' ' })!, /name/);
assert.match(dedicatedVaultFormError({ ...form, company: '0x12' })!, /40 hex/);
assert.match(dedicatedVaultFormError({ ...form, company: ZERO })!, /zero address/);
assert.match(
  dedicatedVaultFormError({ ...form, company: COMPANY.slice(0, -1).toLowerCase() + 'C' })!,
  /checksum|40 hex/,
);
assert.match(dedicatedVaultFormError({ ...form, bufferPercent: '9.99' })!, /10% and 100%/);
assert.match(dedicatedVaultFormError({ ...form, bufferPercent: '101' })!, /10% and 100%/);
assert.match(dedicatedVaultFormError({ ...form, managementFeePercent: '10.01' })!, /0% and 10%/);
assert.equal(dedicatedVaultFormError({ ...form, bufferPercent: '10', managementFeePercent: '10' }), null, 'the bounds are allowed');
assert.match(dedicatedVaultFormError(form, { isCedant: false })!, /Reinsurer role/);
assert.match(dedicatedVaultFormError(form, { isCedant: true, isCurator: true })!, /Curator/);
assert.equal(dedicatedVaultFormError(form, { isCedant: true, isCurator: false }), null);
assert.equal(dedicatedVaultFormError(form, {}), null, 'roles not read yet do not block: the factory decides');

// --- the operation governance runs ---
const req = buildDedicatedVaultRequest(FACTORY, form);
assert.equal(req.factory, FACTORY);
assert.equal(req.company, COMPANY);
assert.equal(req.label, `create-dedicated-vault:${COMPANY.toLowerCase()}:nbCO`);
const decoded = decodeFunctionData({
  abi: [
    {
      type: 'function',
      name: 'createDedicatedVault',
      stateMutability: 'nonpayable',
      inputs: [
        { name: 'name', type: 'string' },
        { name: 'symbol', type: 'string' },
        { name: 'vaultName', type: 'string' },
        { name: 'cedant', type: 'address' },
        { name: 'bufferRatioBps_', type: 'uint256' },
        { name: 'managementFeeBps_', type: 'uint256' },
      ],
      outputs: [{ name: 'vault', type: 'address' }],
    },
  ] as const,
  data: req.data,
});
assert.deepEqual(decoded.args, ['NextBlock Company Re', 'nbCO', 'Company Re', COMPANY, 2000n, 50n]);
assert.throws(() => buildDedicatedVaultRequest(FACTORY, { ...form, company: '0x12' }), /40 hex/);

const op = buildDedicatedVaultOperation(FACTORY, form);
assert.equal(op.target, FACTORY);
assert.equal(op.data, req.data);
assert.deepEqual(buildDedicatedVaultOperation(FACTORY, form), op, 'the same request is the same operation');

const href = dedicatedVaultConsoleHref(FACTORY, form);
const query = new URLSearchParams(href.split('?')[1]);
assert.ok(href.startsWith('/app/admin/governance?'));
assert.equal(query.get('kind'), 'raw');
assert.equal(query.get('target'), FACTORY);
assert.equal(query.get('data'), req.data);
assert.equal(query.get('label'), req.label);

console.log('dedicated-vault smoke: ok');
