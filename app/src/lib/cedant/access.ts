/**
 * Who may read a cedant's own record: company data, underwriting profile and screening
 * result. Only the wallet the application was submitted from, proven by a recent
 * signature. A wallet address is public on-chain, so knowing it proves nothing.
 * Operators read cedant applications through the role-gated KYB queue instead.
 *
 * Pure: the signature check is a parameter, so it runs under
 * `node --experimental-strip-types` (app/scripts/cedant-access-smoke.ts).
 */

import { isTimestampWithinWindow, operatorAuthMessage } from '../kyb/schema.ts';

/** What the wallet signs: the record it asks to read, and when. */
export function cedantReadMessage(wallet: string, timestamp: number): string {
  return operatorAuthMessage(`cedant:read:${wallet.toLowerCase()}`, timestamp);
}

/** The proof travels in headers, so it is never part of a logged request address. */
export function cedantProofHeaders(timestamp: number, signature: string): Record<string, string> {
  return { 'x-wallet-timestamp': String(timestamp), 'x-wallet-signature': signature };
}

export type CedantAccess = { ok: true } | { ok: false; error: string };

export async function authorizeCedantRead(input: {
  wallet: string;
  headers: { get(name: string): string | null };
  /** Seconds since the epoch. */
  now: number;
  verifySignature: (signed: { address: `0x${string}`; message: string; signature: `0x${string}` }) => Promise<boolean>;
}): Promise<CedantAccess> {
  const timestamp = Number(input.headers.get('x-wallet-timestamp') ?? Number.NaN);
  const signature = input.headers.get('x-wallet-signature') ?? '';
  if (!Number.isInteger(timestamp) || !/^0x[0-9a-fA-F]+$/.test(signature)) {
    return { ok: false, error: 'signature required' };
  }
  if (!isTimestampWithinWindow(timestamp, input.now)) return { ok: false, error: 'expired signature' };
  try {
    const signed = await input.verifySignature({
      address: input.wallet as `0x${string}`,
      message: cedantReadMessage(input.wallet, timestamp),
      signature: signature as `0x${string}`,
    });
    return signed ? { ok: true } : { ok: false, error: 'invalid signature' };
  } catch {
    return { ok: false, error: 'invalid signature' };
  }
}
