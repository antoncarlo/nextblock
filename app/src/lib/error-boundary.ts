/**
 * What the two error screens write to the log, and the one recovery they attempt on
 * their own.
 *
 * The log line used to carry the name and the digest only. A client error has no
 * digest, and a name such as "Error" identifies nothing, so a failure seen in
 * production could not be traced. The message is logged too, cut to a length that
 * keeps the line searchable.
 *
 * Author: Anton Carlo Santoro
 */

export type BoundaryError = Error & { digest?: string };

const MESSAGE_LIMIT = 300;

/** One JSON line per failure, so a log search can group them by scope and name. */
export function boundaryLogLine(scope: string, error: BoundaryError, at: Date = new Date()): string {
  return JSON.stringify({
    scope,
    name: error.name,
    message: String(error.message ?? '').slice(0, MESSAGE_LIMIT),
    digest: error.digest ?? null,
    at: at.toISOString(),
  });
}

/**
 * True when the page asks for script or style files that no longer exist: it was opened
 * before a deploy and the build it belongs to has been replaced.
 */
export function isStaleBuildError(error: Pick<Error, 'name' | 'message'>): boolean {
  if (error.name === 'ChunkLoadError') return true;
  return /Loading (CSS )?chunk [^ ]+ failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i.test(
    String(error.message ?? ''),
  );
}

const RELOAD_KEY = 'nb-stale-build-reload';
const RELOAD_GAP_MS = 60_000;

/** Minimal shape of the storage used, so the rule can be checked without a browser. */
export interface ReloadMemory {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Whether to reload for a stale build: once, and never again within a minute, so a
 * fault that a reload does not cure cannot loop the page. Records the attempt.
 */
export function shouldReloadForStaleBuild(
  error: Pick<Error, 'name' | 'message'>,
  memory: ReloadMemory,
  now: number = Date.now(),
): boolean {
  if (!isStaleBuildError(error)) return false;
  const last = Number(memory.getItem(RELOAD_KEY) ?? 0);
  if (Number.isFinite(last) && now - last < RELOAD_GAP_MS) return false;
  memory.setItem(RELOAD_KEY, String(now));
  return true;
}

/** Reloads the page when `shouldReloadForStaleBuild` says so. Returns true when it did. */
export function reloadOnceForStaleBuild(error: Pick<Error, 'name' | 'message'>): boolean {
  try {
    if (!shouldReloadForStaleBuild(error, window.sessionStorage)) return false;
  } catch {
    // Storage is unavailable: without a record of the attempt a reload could loop.
    return false;
  }
  window.location.reload();
  return true;
}
