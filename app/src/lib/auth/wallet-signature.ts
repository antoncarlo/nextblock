import { verifyMessage } from 'viem';
import { createChainClient } from '../server/chain-client.ts';

/**
 * SERVER-ONLY: does this signature over this message belong to this wallet?
 *
 * Two kinds of wallet sign differently:
 *  - an ordinary wallet (EOA, e.g. MetaMask) signs with its own key, and the address is
 *    recovered from the signature locally, without any chain access;
 *  - a smart-contract wallet (Coinbase Smart Wallet, Safe, an embedded smart account) has
 *    no key of its own: the contract itself says whether the signature is good (ERC-1271,
 *    and ERC-6492 while it is not deployed yet), which takes a read-only call to the chain.
 *
 * viem's `verifyMessage` utility covers only the first, and rejected every smart wallet.
 * The local check stays first, so an ordinary wallet can still sign in while the RPC
 * endpoint is down. Anything that cannot be verified is refused.
 *
 * Proving control of the address is all this does. Whether that address may act (a role on
 * ProtocolRoles, ownership of an application) is for the caller to check.
 */

export interface WalletSignature {
  address: `0x${string}`;
  message: string;
  signature: `0x${string}`;
}

/** Asks the chain whether a contract wallet accepts the signature. */
export type ContractSignatureCheck = (input: WalletSignature) => Promise<boolean>;

const checkOnBaseSepolia: ContractSignatureCheck = (input) => createChainClient().verifyMessage(input);

export async function verifyWalletSignature(
  input: WalletSignature,
  checkContractWallet: ContractSignatureCheck = checkOnBaseSepolia,
): Promise<boolean> {
  try {
    if (await verifyMessage(input)) return true;
  } catch {
    // Not a plain ECDSA signature: it may belong to a contract wallet.
  }
  try {
    return await checkContractWallet(input);
  } catch {
    return false;
  }
}
