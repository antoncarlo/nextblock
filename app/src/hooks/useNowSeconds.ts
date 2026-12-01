'use client';

import { useSyncExternalStore } from 'react';

/**
 * The time, in whole seconds, as a value a component can render from.
 *
 * Reading the clock during render makes the render impure, and setting it from an effect
 * renders twice for nothing. The clock is an external source that changes on its own, so
 * it is subscribed to as one: every reader shares a single timer, and the value moves
 * every half minute, which is fine for "has this lapsed" and "has this cover ended".
 * The server, and the first paint on the client, see zero: nothing time-dependent is
 * shown until the real time is known.
 */
const TICK_MS = 30_000;

let current = 0n;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

const read = () => BigInt(Math.floor(Date.now() / 1000));

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === undefined) {
    current = read();
    timer = setInterval(() => {
      current = read();
      listeners.forEach((l) => l());
    }, TICK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

const getSnapshot = () => current;
const getServerSnapshot = () => 0n;

/** Unix seconds, refreshed every half minute. Zero until the client has subscribed. */
export function useNowSeconds(): bigint {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
