/**
 * Figures of the vault page (Performance and Allocation tabs). Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/vault-metrics-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import {
  hhi,
  isExpiring,
  limitUsage,
  lossRatio,
  returnSince,
  returnsByQuarter,
  weightedExpectedLossBps,
} from '../src/lib/vault/metrics.ts';

const U = (n: number) => BigInt(n) * 1_000_000n;
const DAY = 86_400;

// realised loss ratio: nothing recorded is no ratio, not infinity
assert.equal(lossRatio(0n, 0n), null);
assert.equal(lossRatio(U(3), U(10)), 0.3);

// return since inception
{
  const r = returnSince([{ t: 1, v: 1 }, { t: 2, v: 1.1 }]);
  assert.ok(r !== null && Math.abs(r - 0.1) < 1e-9);
  assert.equal(returnSince([{ t: 1, v: 1 }]), null);
  assert.equal(returnSince([{ t: 1, v: 0 }, { t: 2, v: 1 }]), null);
}

// returns by quarter, chained to the previous quarter's last point
{
  const q4 = Date.UTC(2026, 9, 5) / 1000; // 5 Oct 2026 -> Q4 26
  const pts = [
    { t: q4, v: 1.0 },
    { t: q4 + 30 * DAY, v: 1.02 },
    { t: Date.UTC(2027, 0, 20) / 1000, v: 1.0098 }, // Q1 27, single point, chained to 1.02
  ];
  const rq = returnsByQuarter(pts);
  assert.equal(rq.length, 2);
  assert.equal(rq[0].label, 'Q4 26');
  assert.ok(Math.abs(rq[0].r - 0.02) < 1e-9);
  assert.equal(rq[1].label, 'Q1 27');
  assert.ok(rq[1].r < 0, 'a fall from the previous quarter end');
  // one isolated point with nothing before it gives nothing
  assert.deepEqual(returnsByQuarter([{ t: q4, v: 1 }]), []);
}

// concentration index
assert.equal(hhi([U(1), U(1)]), 0.5);
assert.equal(hhi([]), null);
assert.equal(hhi([0n, 0n]), null);

// expiring within 30 days, never when unset or past
{
  const now = 1_800_000_000n;
  assert.equal(isExpiring(0n, now), false);
  assert.equal(isExpiring(now - 1n, now), false);
  assert.equal(isExpiring(now + 10n * 86_400n, now), true);
  assert.equal(isExpiring(now + 40n * 86_400n, now), false);
}

// limit usage: the stricter cap; a dedicated vault skips the percentage cap
{
  const a = limitUsage({ used: 360n, base: 1000n, pctCapBps: 4000n, absCap: 0n, dedicated: false, breach: false });
  assert.equal(a.limit, 400n);
  assert.equal(a.status, 'near');
  const b = limitUsage({ used: 360n, base: 1000n, pctCapBps: 4000n, absCap: 300n, dedicated: false, breach: false });
  assert.equal(b.limit, 300n);
  assert.ok(b.ratio !== null && Math.abs(b.ratio - 1.2) < 1e-9);
  assert.equal(b.status, 'breach');
  const c = limitUsage({ used: 360n, base: 1000n, pctCapBps: 4000n, absCap: 0n, dedicated: true, breach: false });
  assert.equal(c.status, 'none');
  assert.equal(c.limit, null);
  const d = limitUsage({ used: 10n, base: 1000n, pctCapBps: 4000n, absCap: 0n, dedicated: false, breach: true });
  assert.equal(d.status, 'breach');
  const e = limitUsage({ used: 100n, base: 1000n, pctCapBps: 4000n, absCap: 0n, dedicated: false, breach: false });
  assert.equal(e.status, 'within');
}

// expected loss set at approval, weighted by line
assert.equal(weightedExpectedLossBps([{ line: U(100), expectedLossBps: 400 }, { line: U(300), expectedLossBps: 800 }]), 700);
assert.equal(weightedExpectedLossBps([]), null);

console.log('vault-metrics smoke: all checks passed');
