/**
 * The error screens log enough to trace a failure, and reload once (not in a loop) when
 * the page belongs to a build that has been replaced.
 *
 *   node --experimental-strip-types app/scripts/error-boundary-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { boundaryLogLine, isStaleBuildError, shouldReloadForStaleBuild } from '../src/lib/error-boundary.ts';

function memory(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  };
}

// --- the log line names the failure ---
{
  const error = Object.assign(new TypeError('Cannot read properties of undefined (reading "status")'), { digest: '123456' });
  const line = JSON.parse(boundaryLogLine('route-error-boundary', error, new Date('2026-11-30T10:00:00Z')));
  assert.equal(line.scope, 'route-error-boundary');
  assert.equal(line.name, 'TypeError');
  assert.equal(line.message, 'Cannot read properties of undefined (reading "status")');
  assert.equal(line.digest, '123456');
  assert.equal(line.at, '2026-11-30T10:00:00.000Z');
}
{
  // A client error has no digest, and a long message is cut, not dropped.
  const line = JSON.parse(boundaryLogLine('global-error-boundary', new Error('x'.repeat(2_000))));
  assert.equal(line.digest, null);
  assert.equal(line.message.length, 300);
}

// --- what counts as a page from a replaced build ---
for (const stale of [
  Object.assign(new Error('whatever'), { name: 'ChunkLoadError' }),
  new Error('Loading chunk 4821 failed.\n(error: https://example.org/_next/static/chunks/4821.js)'),
  new Error('Loading CSS chunk 77 failed.'),
  new TypeError('Failed to fetch dynamically imported module: https://example.org/_next/static/chunks/a.js'),
  new TypeError('error loading dynamically imported module'),
  new TypeError('Importing a module script failed.'),
]) {
  assert.equal(isStaleBuildError(stale), true, stale.message);
}
for (const other of [
  new TypeError('Cannot read properties of undefined'),
  new Error('Failed to fetch'),
  new Error('User rejected the request.'),
]) {
  assert.equal(isStaleBuildError(other), false, other.message);
}

// --- one reload, never a loop ---
{
  const stale = Object.assign(new Error('x'), { name: 'ChunkLoadError' });
  const store = memory();
  const t0 = 1_800_000_000_000;
  assert.equal(shouldReloadForStaleBuild(stale, store, t0), true, 'the first failure reloads');
  assert.equal(shouldReloadForStaleBuild(stale, store, t0 + 5_000), false, 'a second one right after does not');
  assert.equal(shouldReloadForStaleBuild(stale, store, t0 + 59_999), false, 'still inside the minute');
  assert.equal(shouldReloadForStaleBuild(stale, store, t0 + 61_000), true, 'a later deploy may reload again');
}
{
  // Any other error never reloads, and leaves no record behind.
  const store = memory();
  assert.equal(shouldReloadForStaleBuild(new Error('boom'), store, 1), false);
  assert.equal(store.getItem('nb-stale-build-reload'), null);
}
{
  // A corrupt record does not block the reload for ever.
  const store = memory({ 'nb-stale-build-reload': 'not-a-number' });
  const stale = Object.assign(new Error('x'), { name: 'ChunkLoadError' });
  assert.equal(shouldReloadForStaleBuild(stale, store, 1_800_000_000_000), true);
}

console.log('error-boundary smoke: ok');
