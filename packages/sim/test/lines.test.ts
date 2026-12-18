import { test } from 'node:test';
import assert from 'node:assert/strict';

import { LINE_RATES, annualRate, bookPremium, capitalHeadroom } from '../src/books/lines.ts';

test('every line has its own band, low below high', () => {
  for (const [line, [lo, hi]] of Object.entries(LINE_RATES)) {
    assert.ok(lo > 0 && lo < hi && hi < 1, line);
  }
  assert.ok(LINE_RATES['Property cat']![0] > LINE_RATES.Surety![1], 'catastrophe is dearer than surety');
});

test('the rate stays inside the band of its line', () => {
  assert.equal(annualRate('Surety', 0), 0.04);
  assert.equal(annualRate('Surety', 1), 0.07);
  assert.equal(annualRate('Surety', 7), 0.07);
  assert.equal(annualRate('Surety', -1), 0.04);
});

test('an unknown line is refused, not priced at a default', () => {
  assert.throws(() => annualRate('Space', 0.5), /no rate for line Space/);
});

test('a book pays the annual rate pro rata for its days', () => {
  const p = bookPremium('Property cat', 0, 1_000_000, 73);
  assert.ok(Math.abs(p - 20_000) < 1e-6);
});

test('a vault takes capital only up to what its books need over the target', () => {
  const D = 1_000_000n;
  assert.equal(capitalHeadroom(0n, 8_000_000n * D), 10_000_000n * D);
  assert.equal(capitalHeadroom(6_000_000n * D, 8_000_000n * D), 4_000_000n * D);
  assert.equal(capitalHeadroom(12_000_000n * D, 8_000_000n * D), 0n);
  assert.equal(capitalHeadroom(1n, 0n), 0n);
});
