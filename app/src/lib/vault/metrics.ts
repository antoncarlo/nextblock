/**
 * Figures of the vault page: performance from the share-price series, underwriting ratios,
 * concentration and limit usage. Pure (no network, no React); run by
 * app/scripts/vault-metrics-smoke.ts.
 *
 * Author: Anton Carlo Santoro
 */

export type Point = { t: number; v: number };

/** Claims paid over premiums recorded. Null when nothing was recorded. */
export function lossRatio(claimsPaid: bigint, premiums: bigint): number | null {
  if (premiums === 0n) return null;
  return Number((claimsPaid * 1_000_000n) / premiums) / 1_000_000;
}

/** Last value over first, minus one. Null with fewer than two points or no positive start. */
export function returnSince(points: readonly Point[]): number | null {
  if (points.length < 2) return null;
  const first = points[0].v;
  if (!(first > 0)) return null;
  return points[points.length - 1].v / first - 1;
}

function quarterOf(t: number): { key: number; label: string } {
  const d = new Date(t * 1000);
  const q = Math.floor(d.getUTCMonth() / 3) + 1;
  const y = d.getUTCFullYear();
  return { key: y * 10 + q, label: `Q${q} ${String(y).slice(2)}` };
}

/**
 * Return of each calendar quarter: from the previous quarter's last point (or the quarter's own
 * first point) to its last point. A quarter with nothing to measure from is skipped.
 */
export function returnsByQuarter(points: readonly Point[]): { label: string; r: number }[] {
  const sorted = [...points].sort((a, b) => a.t - b.t);
  const out: { label: string; r: number }[] = [];
  let prevEnd: number | null = null;
  let i = 0;
  while (i < sorted.length) {
    const { key, label } = quarterOf(sorted[i].t);
    const inQ: Point[] = [];
    while (i < sorted.length && quarterOf(sorted[i].t).key === key) inQ.push(sorted[i++]);
    const start: number | null = prevEnd ?? (inQ.length >= 2 ? inQ[0].v : null);
    const end = inQ[inQ.length - 1].v;
    if (start !== null && start > 0) out.push({ label, r: end / start - 1 });
    prevEnd = end;
  }
  return out;
}

/** Herfindahl-Hirschman index of the shares of a total: 1 = one exposure, near 0 = spread. */
export function hhi(values: readonly bigint[]): number | null {
  const total = values.reduce((s, v) => s + v, 0n);
  if (total === 0n) return null;
  return values.reduce((s, v) => {
    const share = Number((v * 1_000_000n) / total) / 1_000_000;
    return s + share * share;
  }, 0);
}

/** Cover ends within the window from now. Never for an unset (0) or already past expiry. */
export function isExpiring(expiry: bigint, now: bigint, windowDays = 30): boolean {
  if (expiry === 0n || expiry <= now) return false;
  return expiry - now <= BigInt(windowDays) * 86_400n;
}

export type LimitStatus = 'within' | 'near' | 'breach' | 'none';

/**
 * Usage of an allocation limit, as VaultAllocator applies it: the stricter of the percentage
 * cap on the investable base (skipped for a vault dedicated to one cedant) and the absolute cap
 * (0 = unset). `breach` is the contract's own passive-breach verdict.
 */
export function limitUsage(input: {
  used: bigint;
  /** Exposure the absolute cap is measured on, when it differs (the cedant cap is protocol-wide). */
  usedAbs?: bigint;
  base: bigint;
  pctCapBps: bigint;
  absCap: bigint;
  dedicated: boolean;
  breach: boolean;
}): { limit: bigint | null; ratio: number | null; status: LimitStatus } {
  // Each cap with the exposure it is measured on; the one closest to (or past) its limit binds.
  const checks: { used: bigint; limit: bigint }[] = [];
  if (!input.dedicated && input.pctCapBps > 0n) checks.push({ used: input.used, limit: (input.base * input.pctCapBps) / 10_000n });
  if (input.absCap > 0n) checks.push({ used: input.usedAbs ?? input.used, limit: input.absCap });
  if (checks.length === 0) return { limit: null, ratio: null, status: input.breach ? 'breach' : 'none' };
  const r = (c: { used: bigint; limit: bigint }) =>
    c.limit === 0n ? (c.used > 0n ? Infinity : 0) : Number((c.used * 1_000_000n) / c.limit) / 1_000_000;
  const binding = checks.reduce((m, c) => (r(c) > r(m) ? c : m));
  const limit = binding.limit;
  const ratio = r(binding);
  const status: LimitStatus = input.breach || ratio > 1 ? 'breach' : ratio >= 0.8 ? 'near' : 'within';
  return { limit, ratio, status };
}

/** Expected loss set by the curator at approval, weighted by each line. Null with no line. */
export function weightedExpectedLossBps(lines: readonly { line: bigint; expectedLossBps: number }[]): number | null {
  const total = lines.reduce((s, l) => s + l.line, 0n);
  if (total === 0n) return null;
  const weighted = lines.reduce((s, l) => s + l.line * BigInt(l.expectedLossBps), 0n);
  return Number(weighted / total);
}

/**
 * Where the vault's gross capital is, as fractions: lines, claim reserves, free capital.
 * `totalAssets` is already net of claim reserves, so the gross base adds them back. `floorAt`
 * is where the free part must start for the buffer to hold (bufferRatioBps of net assets).
 */
export function capitalSplit(input: {
  totalAssets: bigint;
  portfolioAllocated: bigint;
  pendingClaims: bigint;
  bufferRatioBps: bigint;
}): { gross: bigint; lines: number; reserves: number; free: number; floorAt: number | null } | null {
  const gross = input.totalAssets + input.pendingClaims;
  if (gross === 0n) return null;
  const f = (v: bigint) => Number((v * 1_000_000n) / gross) / 1_000_000;
  const freeAbs = input.totalAssets > input.portfolioAllocated ? input.totalAssets - input.portfolioAllocated : 0n;
  const lines = f(input.portfolioAllocated < gross ? input.portfolioAllocated : gross);
  const reserves = f(input.pendingClaims);
  const free = f(freeAbs);
  const floor = (input.totalAssets * input.bufferRatioBps) / 10_000n;
  return { gross, lines, reserves, free, floorAt: input.bufferRatioBps > 0n ? 1 - f(floor) : null };
}
