/**
 * The company name behind a Reinsurer's wallet, for the Syndicate that reviews its portfolio.
 *
 * The name is in the company's application, which is private. It is shown to a wallet that
 * proves it is a Syndicate: a recent signature, then the role read on chain. It is never
 * part of a public answer, and only approved applications are read.
 *
 * Pure: no network, so it runs under `node --experimental-strip-types`.
 */

/** What the Syndicate signs: that it, and no other wallet, asks for Reinsurer names. */
export function reinsurerNameAction(viewer: string): string {
  return `reinsurer:name:read:${viewer.toLowerCase()}`;
}

export interface NameProof {
  timestamp: number;
  signature: `0x${string}`;
}

/** The proof travels in headers, like the one that opens a company's own record. */
export function readNameProof(headers: { get(name: string): string | null }): NameProof | null {
  const timestamp = Number(headers.get('x-wallet-timestamp') ?? Number.NaN);
  const signature = headers.get('x-wallet-signature') ?? '';
  if (!Number.isInteger(timestamp) || !/^0x[0-9a-fA-F]+$/.test(signature)) return null;
  return { timestamp, signature: signature as `0x${string}` };
}

/** The name on the latest approved application, or nothing. */
export function approvedName(rows: ReadonlyArray<{ company_name: string | null }> | null | undefined): string | null {
  for (const row of rows ?? []) {
    const name = (row.company_name ?? '').trim();
    if (name) return name;
  }
  return null;
}
