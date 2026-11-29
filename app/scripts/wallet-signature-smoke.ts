/**
 * Smoke: login-by-signature accepts both kinds of wallet.
 * Runs under `node --experimental-strip-types`.
 *
 * The first part is pure (no network). The second part is a real check against Base Sepolia
 * and runs only when SIGNATURE_SMOKE_RPC is set: it signs with a counterfactual Coinbase
 * Smart Wallet (a fresh throwaway owner key, never funded, nothing deployed or sent) and
 * verifies it through the real factory contract with a read-only eth_call.
 *
 *   SIGNATURE_SMOKE_RPC=https://sepolia.base.org node --experimental-strip-types app/scripts/wallet-signature-smoke.ts
 */
import { createPublicClient, http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { toCoinbaseSmartAccount } from 'viem/account-abstraction';
import { baseSepolia } from 'viem/chains';
import { verifyWalletSignature } from '../src/lib/auth/wallet-signature.ts';

let failures = 0;
function check(name: string, cond: boolean): void {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  if (!cond) failures++;
}

const message = 'NextBlock KYB operator authentication\naction: list\ntimestamp: 1790000000';
const owner = privateKeyToAccount(generatePrivateKey());
const stranger = privateKeyToAccount(generatePrivateKey());
const signature = await owner.signMessage({ message });

// --- ordinary wallets: verified locally, the chain is never asked ---
let asked = 0;
const countingChain = async () => {
  asked++;
  return false;
};
check('EOA signature accepted', await verifyWalletSignature({ address: owner.address, message, signature }, countingChain));
check('EOA path does not touch the chain', asked === 0);

check(
  'another wallet is rejected',
  !(await verifyWalletSignature({ address: stranger.address, message, signature }, countingChain)),
);
check('a rejection did ask the chain (it may be a contract wallet)', asked === 1);

check(
  'a changed message is rejected',
  !(await verifyWalletSignature({ address: owner.address, message: `${message}x`, signature }, countingChain)),
);

// --- the chain's answer decides for contract wallets, and failures reject ---
check(
  'a contract wallet the chain accepts is accepted',
  await verifyWalletSignature({ address: stranger.address, message, signature: '0x1234' }, async () => true),
);
check(
  'an unreachable chain rejects (fail closed)',
  !(await verifyWalletSignature({ address: stranger.address, message, signature: '0x1234' }, async () => {
    throw new Error('rpc down');
  })),
);
check(
  'a malformed signature rejects without throwing',
  !(await verifyWalletSignature({ address: owner.address, message, signature: '0x00' }, countingChain)),
);

// --- real contract wallet against the deployed Coinbase Smart Wallet factory ---
const rpc = process.env.SIGNATURE_SMOKE_RPC;
if (!rpc) {
  console.log('SKIP smart-wallet check against Base Sepolia (set SIGNATURE_SMOKE_RPC to run it)');
} else {
  const client = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
  const smart = await toCoinbaseSmartAccount({ client, owners: [owner], version: '1.1' });
  const smartSignature = await smart.signMessage({ message });
  const onChain = (input: { address: `0x${string}`; message: string; signature: `0x${string}` }) =>
    client.verifyMessage(input);

  check(
    'real Coinbase Smart Wallet signature accepted',
    await verifyWalletSignature({ address: smart.address, message, signature: smartSignature }, onChain),
  );
  check(
    'the same signature over another message is rejected on-chain',
    !(await verifyWalletSignature({ address: smart.address, message: `${message}x`, signature: smartSignature }, onChain)),
  );
  check(
    'the smart wallet signature does not authenticate another address',
    !(await verifyWalletSignature({ address: stranger.address, message, signature: smartSignature }, onChain)),
  );
}

if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('wallet-signature smoke: ok');
