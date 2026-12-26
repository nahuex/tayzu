/** Repeats a turn until it is told to stop (004 design D7). */

const FIRST_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 30_000;

/** `worked` looks for more at once, `idle` waits, and `failed` waits longer each time. */
export type TurnResult = 'worked' | 'idle' | 'failed';

export interface LoopOptions {
  readonly waitMs: number;
  /** `beat` says that a long turn is alive. */
  readonly turn: (beat: () => void) => Promise<TurnResult>;
  readonly onError: (error: unknown) => void;
  readonly signal: AbortSignal;
}

export interface Loop {
  /** Ends its wait. During a turn, it makes the next one start at once. */
  readonly wake: () => void;
  /** Whether a turn gave no sign for this long. A loop that waits is never stalled. */
  readonly isStalled: (ms: number) => boolean;
  readonly ended: Promise<void>;
}

const nothing = (): void => {
  // Nobody waits.
};

export function startLoop({ waitMs, turn, onError, signal }: LoopOptions): Loop {
  let isWoken = false;
  let endWait = nothing;
  let lastBeat: number | undefined;

  const beat = (): void => {
    lastBeat = performance.now();
  };

  /** A failure is not wakeable, or the notifications would turn it into a busy loop. */
  const wait = (ms: number, wakeable: boolean): Promise<void> =>
    new Promise((resolve) => {
      if (signal.aborted || (wakeable && isWoken)) {
        resolve();
        return;
      }
      const end = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', end);
        endWait = nothing;
        resolve();
      };
      const timer = setTimeout(end, ms);
      signal.addEventListener('abort', end, { once: true });
      if (wakeable) endWait = end;
    });

  async function takeTurn(): Promise<TurnResult> {
    isWoken = false;
    beat();
    try {
      return await turn(beat);
    } catch (error: unknown) {
      onError(error);
      return 'failed';
    } finally {
      lastBeat = undefined;
    }
  }

  async function run(): Promise<void> {
    let backoff = FIRST_BACKOFF_MS;
    while (!signal.aborted) {
      const result = await takeTurn();
      if (result === 'failed') {
        await wait(backoff, false);
        backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
        continue;
      }
      backoff = FIRST_BACKOFF_MS;
      if (result === 'idle') await wait(waitMs, true);
    }
  }

  return {
    wake: () => {
      isWoken = true;
      endWait();
    },
    isStalled: (ms) => lastBeat !== undefined && performance.now() - lastBeat > ms,
    ended: run(),
  };
}
