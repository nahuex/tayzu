import { useSyncExternalStore } from 'react';

const STEP_MS = 5_000;

const now = (): number => Math.floor(Date.now() / STEP_MS) * STEP_MS;

function everyStep(onChange: () => void): () => void {
  const timer = setInterval(onChange, STEP_MS);
  return () => {
    clearInterval(timer);
  };
}

/** The time, some seconds late, for what changes by itself as it passes. */
export const useNow = (): number => useSyncExternalStore(everyStep, now);
