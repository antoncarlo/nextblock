/**
 * Watchlist: what is read back from the browser, the toggle, the filter. Pure, no browser.
 *
 *   node --experimental-strip-types app/scripts/watchlist-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { WATCHLIST_MAX, parseWatchlist, toggleWatched, watchedRows } from '../src/lib/watchlist.ts';

const at = (n: number) => '0x' + n.toString(16).padStart(40, '0');
const A = '0x1859A25cbf6270983ce61f6c8a1b3c0baef3460C';
const a = A.toLowerCase();

assert.deepEqual(parseWatchlist(null), []);
assert.deepEqual(parseWatchlist('{oops'), [], 'damaged text is an empty list');
assert.deepEqual(parseWatchlist('{"a":1}'), []);
assert.deepEqual(parseWatchlist(JSON.stringify([A, a, 5, null, '0x12', '<b>'])), [a], 'one spelling, no repeat, addresses only');
assert.equal(parseWatchlist(JSON.stringify(Array.from({ length: 500 }, (_, i) => at(i)))).length, WATCHLIST_MAX);

assert.deepEqual(toggleWatched([], A), [a]);
assert.deepEqual(toggleWatched([a, at(1)], A), [at(1)], 'a second press removes');
assert.deepEqual(toggleWatched([at(1)], 'vault'), [at(1)], 'not an address: unchanged');
const full = Array.from({ length: WATCHLIST_MAX }, (_, i) => at(i));
assert.deepEqual(toggleWatched(full, A), full, 'full: nothing is pushed out');
assert.equal(toggleWatched(full, at(0)).length, WATCHLIST_MAX - 1, 'full: removing still works');

const rows = [{ address: at(2) }, { address: A }, { address: at(1) }];
assert.deepEqual(watchedRows(rows, [at(1), a, at(9)]), [rows[1], rows[2]], 'in the order of the rows, whatever the case');

console.log('watchlist-smoke: PASS');
