/** What was done on the canvas, to undo it (008 design D4). */
export interface History<T> {
  readonly past: readonly T[];
  readonly now: T;
  readonly future: readonly T[];
  /** What the last change was about, so that the next one about the same is the same change. */
  readonly group?: string | undefined;
}

export const MAX_CHANGES = 50;

export function begin<T>(now: T): History<T> {
  return { past: [], now, future: [] };
}

export function change<T>(history: History<T>, next: T, group?: string): History<T> {
  const { past, now } = history;
  if (next === now) return history;
  const isSame = group !== undefined && group === history.group;
  return {
    past: isSame ? past : [...past, now].slice(-MAX_CHANGES),
    now: next,
    future: [],
    group,
  };
}

export function undo<T>(history: History<T>): History<T> {
  const { past, now, future } = history;
  if (past.length === 0) return history;
  return { past: past.slice(0, -1), now: past.at(-1) as T, future: [now, ...future] };
}

export function redo<T>(history: History<T>): History<T> {
  const { past, now, future } = history;
  if (future.length === 0) return history;
  return { past: [...past, now], now: future[0] as T, future: future.slice(1) };
}
