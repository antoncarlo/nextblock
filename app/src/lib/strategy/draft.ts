/**
 * A Builder draft saved as a file and loaded back: the form as the syndicate left it, before
 * anything is written on-chain. Kept as a file the syndicate holds, not in the browser or on
 * a server. Pure, run by app/scripts/strategy-draft-smoke.ts.
 *
 * Author: Anton Carlo Santoro
 */

export const DRAFT_KIND = 'nextblock-strategy-draft';

export interface BuilderDraft {
  g: { name: string; symbol: string; softCap: string; hardCap: string; fundingDays: string; mgmt: string; perf: string; floor: string; feeRecipient: string };
  risk: { maxWeight: string; maxVaults: string };
  sheet: {
    appetite: { targetLossRatio: string; apyMin: string; apyMax: string; maxPmlPerEvent: string };
    universe: { lines: string[]; jurisdictions: string[]; perils: string; verification: string[]; minCedantRating: string };
    diversification: { maxPerPeril: string; maxPerGeography: string; maxPerCedant: string; exclusions: string };
  };
}

/** The file's content. */
export function draftFile(d: BuilderDraft, savedAt: Date): string {
  return JSON.stringify({ kind: DRAFT_KIND, version: 1, savedAt: savedAt.toISOString(), ...d }, null, 2);
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * A draft read back from a file, every field a string as the form holds it, unknown fields
 * dropped. Null when the file is not a NextBlock strategy draft.
 */
export function parseDraft(text: string): BuilderDraft | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const r = obj(raw);
  if (r.kind !== DRAFT_KIND || r.version !== 1) return null;
  const g = obj(r.g);
  const risk = obj(r.risk);
  const sheet = obj(r.sheet);
  const ap = obj(sheet.appetite);
  const un = obj(sheet.universe);
  const di = obj(sheet.diversification);
  return {
    g: {
      name: str(g.name),
      symbol: str(g.symbol),
      softCap: str(g.softCap),
      hardCap: str(g.hardCap),
      fundingDays: str(g.fundingDays),
      mgmt: str(g.mgmt),
      perf: str(g.perf),
      floor: str(g.floor),
      feeRecipient: str(g.feeRecipient),
    },
    risk: { maxWeight: str(risk.maxWeight), maxVaults: str(risk.maxVaults) },
    sheet: {
      appetite: { targetLossRatio: str(ap.targetLossRatio), apyMin: str(ap.apyMin), apyMax: str(ap.apyMax), maxPmlPerEvent: str(ap.maxPmlPerEvent) },
      universe: { lines: strs(un.lines), jurisdictions: strs(un.jurisdictions), perils: str(un.perils), verification: strs(un.verification), minCedantRating: str(un.minCedantRating) },
      diversification: { maxPerPeril: str(di.maxPerPeril), maxPerGeography: str(di.maxPerGeography), maxPerCedant: str(di.maxPerCedant), exclusions: str(di.exclusions) },
    },
  };
}
