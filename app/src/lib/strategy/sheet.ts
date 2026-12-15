/**
 * The strategy sheet: the document a syndicate publishes with its strategy, whose
 * keccak256 is written in the mandate at creation. The app shows a figure from a sheet
 * only when the bytes it loaded hash to that on-chain value, so what it shows is what
 * the syndicate committed to, not a page anyone could edit later. Pure; smoke-tested
 * in app/scripts/strategy-sheet-smoke.ts.
 *
 * Author: Anton Carlo Santoro
 */
import { keccak256, toBytes } from 'viem';

export interface SheetFigures {
  /** Expected yearly return, from the model; a share (0.144 = 14.4%). */
  expectedReturn: number;
  /** Probability of at least one claim on the strategy's books in a year. */
  pAnyHit: number | null;
  /** Return in the bad year the sheet states. */
  badYear: number;
  weights: Record<string, number>;
}

/** True when the loaded bytes are the sheet the mandate committed to. */
export function sheetMatches(text: string, sheetHash: string): boolean {
  return keccak256(toBytes(text)).toLowerCase() === sheetHash.toLowerCase();
}

/** The modelled figures of a sheet, or null when it states none. */
export function sheetFigures(text: string): SheetFigures | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  const er = s.expectedReturn;
  const bad = s.badYear;
  if (typeof er !== 'number' || typeof bad !== 'number' || !Number.isFinite(er) || !Number.isFinite(bad)) return null;
  const p = typeof s.pAnyHit === 'number' && Number.isFinite(s.pAnyHit) ? s.pAnyHit : null;
  const weights = s.weights && typeof s.weights === 'object' ? (s.weights as Record<string, number>) : {};
  return { expectedReturn: er, pAnyHit: p, badYear: bad, weights };
}

/**
 * Whether a sheet's model figures may be shown to the public: only when the strategy's
 * simulation was attested on-chain by a recognised risk-model attester (Wavenure). Being
 * attested is not enough: the attestation must come from an address in the list. Unknown
 * attester, unknown answer: not shown.
 */
export function publicFigures(
  f: SheetFigures | null,
  attester: string | null | undefined,
  recognised: readonly string[],
): SheetFigures | null {
  if (!f || !attester) return null;
  const a = attester.toLowerCase();
  return recognised.some((r) => r.toLowerCase() === a) ? f : null;
}

/** Both checks at once: figures only from a sheet that matches its hash. */
export function verifiedFigures(text: string, sheetHash: string): SheetFigures | null {
  return sheetMatches(text, sheetHash) ? sheetFigures(text) : null;
}
