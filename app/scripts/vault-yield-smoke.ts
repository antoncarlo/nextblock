/**
 * How much a vault yields: premium still to earn, by line and annualized, and the return the
 * share price has shown. Pure, no network.
 *
 *   node --experimental-strip-types app/scripts/vault-yield-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { DAY, realizedReturn, sharePriceText, unearnedAt, vaultYield } from '../src/lib/vault/yield.ts';

const U = (n: number) => BigInt(Math.round(n * 1e6));
const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

// --- what is left to earn, as the vault computes it ---
{
  const inception = 1_000 * DAY;
  const expiry = inception + 100 * DAY;
  const paid = [{ t: inception, amount: U(1_000) }];
  assert.equal(unearnedAt(paid, inception, expiry, inception), U(1_000), 'nothing earned at the payment');
  assert.equal(unearnedAt(paid, inception, expiry, inception + 25 * DAY), U(750), 'a quarter of the cover, a quarter earned');
  assert.equal(unearnedAt(paid, inception, expiry, expiry), 0n, 'all earned when the cover ends');
  // paid before the cover starts: nothing earned until it starts
  assert.equal(unearnedAt([{ t: inception - 10 * DAY, amount: U(1_000) }], inception, expiry, inception - DAY), U(1_000));
  // paid half way: earned from the payment, not from the start of the cover (review N-08)
  const mid = [{ t: inception + 50 * DAY, amount: U(1_000) }];
  assert.equal(unearnedAt(mid, inception, expiry, inception + 75 * DAY), U(500));
  // a second payment adds to what was left and restarts the clock
  const two = [{ t: inception, amount: U(1_000) }, { t: inception + 50 * DAY, amount: U(500) }];
  assert.equal(unearnedAt(two, inception, expiry, inception + 50 * DAY), U(1_000));
  assert.equal(unearnedAt(two, inception, expiry, inception + 75 * DAY), U(500));
  // a payment in the future is not counted yet
  assert.equal(unearnedAt(two, inception, expiry, inception + 10 * DAY), U(900));
}

// --- the yield of the vault ---
{
  const now = 2_000 * DAY;
  const y = vaultYield({
    now,
    capital: U(100_000),
    // the vault's own figure: the two live lines have 3,000 left to earn
    unearnedOnChain: U(3_000),
    lines: [
      // 2,000 left over 73 days: 2% of capital over a fifth of a year, 10% a year
      { portfolioId: 1n, line: U(40_000), premiumReceived: U(4_000), inception: now - 73 * DAY, expiry: now + 73 * DAY, collections: [{ t: now - 73 * DAY, amount: U(4_000) }] },
      // 1,000 left over 365 days: 1% a year
      { portfolioId: 2n, line: U(20_000), premiumReceived: U(1_000), inception: now, expiry: now + 365 * DAY, collections: [{ t: now - DAY, amount: U(1_000) }] },
      // a cover that has ended earns nothing more
      { portfolioId: 3n, line: 0n, premiumReceived: U(600), inception: now - 200 * DAY, expiry: now - DAY, collections: [{ t: now - 200 * DAY, amount: U(600) }] },
    ],
  });
  assert.equal(y.premiumReceived, U(5_600));
  assert.equal(y.premiumToEarn, U(3_000));
  assert.equal(y.premiumEarned, U(2_600));
  assert.equal(y.lines[0].toEarn, U(2_000));
  assert.equal(y.lines[1].toEarn, U(1_000));
  assert.equal(y.lines[2].toEarn, 0n);
  assert.equal(y.lines.reduce((s, l) => s + l.toEarn, 0n), y.premiumToEarn, 'the lines add up to the vault');
  close(y.lines[0].annualizedContribution, 0.1);
  close(y.lines[1].annualizedContribution, 0.01);
  close(y.expectedAnnualized!, 0.11);
  close(y.horizonDays, 365);
  assert.equal(y.timingFromPayments, true);
}

// a claim earned part of a line early: the vault's figure is lower, and the lines follow it
{
  const now = 2_000 * DAY;
  const y = vaultYield({
    now,
    capital: U(10_000),
    unearnedOnChain: U(500),
    lines: [{ portfolioId: 7n, line: U(5_000), premiumReceived: U(1_000), inception: now, expiry: now + 100 * DAY, collections: [{ t: now, amount: U(1_000) }] }],
  });
  assert.equal(y.lines[0].toEarn, U(500));
  assert.equal(y.premiumEarned, U(500));
}

// without the indexer the premium is taken as paid at the start of the cover
{
  const now = 2_000 * DAY;
  const y = vaultYield({
    now,
    capital: U(10_000),
    unearnedOnChain: U(1_000),
    lines: [
      { portfolioId: 1n, line: U(1), premiumReceived: U(1_000), inception: now - 10 * DAY, expiry: now + 30 * DAY, collections: null },
      { portfolioId: 2n, line: U(1), premiumReceived: U(1_000), inception: now - 10 * DAY, expiry: now + 90 * DAY, collections: null },
    ],
  });
  assert.equal(y.timingFromPayments, false);
  assert.equal(y.lines[0].toEarn + y.lines[1].toEarn, U(1_000));
  assert.ok(y.lines[1].toEarn > y.lines[0].toEarn, 'the longer cover has more left');
}

// nothing paid, no capital: no figure is made up
{
  const y = vaultYield({ now: 1, capital: 0n, unearnedOnChain: 0n, lines: [] });
  assert.equal(y.expectedAnnualized, null);
  assert.equal(y.premiumReceived, 0n);
  assert.equal(y.horizonDays, 0);
  const z = vaultYield({ now: 1, capital: U(1_000), unearnedOnChain: 0n, lines: [] });
  assert.equal(z.expectedAnnualized, 0, 'capital with no premium yields nothing, and says so');
}

// --- the return the share price has shown ---
{
  const r = realizedReturn({ startPrice: 1, startTime: 0, priceNow: 1.05, now: 365 * DAY })!;
  assert.equal(r, null, 'no start time, no figure');
  const a = realizedReturn({ startPrice: 1, startTime: DAY, priceNow: 1.05, now: DAY + 365 * DAY })!;
  close(a.total, 0.05);
  close(a.annualized!, 0.05);
  const h = realizedReturn({ startPrice: 1, startTime: DAY, priceNow: 1.01, now: DAY + 73 * DAY })!;
  close(h.annualized!, Math.pow(1.01, 5) - 1);
  const short = realizedReturn({ startPrice: 1, startTime: DAY, priceNow: 1.001, now: DAY + 3_600 })!;
  assert.equal(short.annualized, null, 'under a day is not annualized');
}

// --- six decimals, exact ---
assert.equal(sharePriceText(1_000_000n), '$1.000000');
assert.equal(sharePriceText(1_000_123n), '$1.000123');
assert.equal(sharePriceText(12_345_678_901n), '$12,345.678901');

console.log('vault-yield-smoke: ok');
