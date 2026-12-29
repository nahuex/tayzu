/** Runs jq in one thread, a request at a time, with limits of time and output (004 design D4). */
import { ExpressionError, startJqThread, waitFor, type JqThread } from './jq-thread.js';
import type { JqObjectOutput, JqReply, JqRequest } from './jq-worker.js';

export interface CompileOptions {
  readonly timeoutMs: number;
  /** How long it waits for the requests before it. */
  readonly queueMs: number;
  readonly signal?: AbortSignal | undefined;
}

export interface EvaluateInput {
  readonly program: string;
  /** The program runs once for each. */
  readonly objects: readonly unknown[];
  readonly timeoutMs: number;
  /** How long it waits to start. After that it fails with `busy`, and never runs. */
  readonly queueMs?: number | undefined;
  /** The `performance.now()` when its time is over, also when it started late. */
  readonly endBy?: number | undefined;
  readonly maxObjectBytes: number;
  /** Of all the outputs together. */
  readonly maxTotalBytes: number;
  /** When it starts, after the evaluations before it. `timeoutMs` counts from there. */
  readonly onStart?: (() => void) | undefined;
}

/** The objects of one call to jq. Most of a call is to start it (056 design D3). */
const GROUP_SIZE = 50;

/**
 * Of every runner of the process together. An expression of a tenant can take the 128 MiB of its
 * module, so a few at once would end the process, with the work of every other tenant.
 */
const EVALUATIONS_AT_ONCE = 3;
/** One for each owner, so the slow evaluations of one tenant leave a place for the others. */
const evaluating = new Set<unknown>();
/** In the order in which they came. */
const waitingForPlace: { readonly owner: unknown; readonly start: () => void }[] = [];

function givePlaces(): void {
  while (evaluating.size < EVALUATIONS_AT_ONCE) {
    const at = waitingForPlace.findIndex(({ owner }) => !evaluating.has(owner));
    const [next] = at === -1 ? [] : waitingForPlace.splice(at, 1);
    if (next === undefined) return;
    evaluating.add(next.owner);
    next.start();
  }
}

async function inPlace<Value>(
  owner: unknown,
  queueMs: number | undefined,
  work: () => Promise<Value>,
): Promise<Value> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await new Promise<void>((start, reject) => {
      const waiting = { owner, start };
      waitingForPlace.push(waiting);
      givePlaces();
      if (queueMs === undefined || !waitingForPlace.includes(waiting)) return;
      timer = setTimeout(() => {
        waitingForPlace.splice(waitingForPlace.indexOf(waiting), 1);
        reject(new ExpressionError('busy'));
      }, queueMs);
    });
  } finally {
    clearTimeout(timer);
  }
  try {
    return await work();
  } finally {
    evaluating.delete(owner);
    givePlaces();
  }
}

/** Every method rejects with an `ExpressionError` when the whole request fails. */
export interface JqRunner {
  /** The position of the first program that does not compile, if any. */
  compile(programs: readonly string[], options: CompileOptions): Promise<number | undefined>;
  evaluate(input: EvaluateInput): Promise<readonly JqObjectOutput[]>;
  /** Ends the thread. A request that has not finished fails. */
  close(): Promise<void>;
}

/** Compiles `code` and runs nothing. Without `empty |`, jq drops an unused `def` unchecked. */
export function compileOnly(code: string): string {
  return `empty | (${code}\n)`;
}

function isCrash(error: unknown): boolean {
  return (
    error instanceof ExpressionError && (error.code === 'out_of_memory' || error.code === 'failed')
  );
}

/** Two runners of one `owner`, a tenant, never evaluate at the same time. */
export function createJqRunner(owner: string | symbol = Symbol('runner')): JqRunner {
  let thread: JqThread | undefined;
  let closed = false;
  /** It resolves when every request before the next one has finished. */
  let lastTurn = Promise.resolve();

  async function endThread(): Promise<void> {
    const ending = thread;
    thread = undefined;
    await ending?.end();
  }

  /** Sends a request to the thread, and discards the thread if anything goes wrong. */
  async function request(message: JqRequest, ms: number, signal?: AbortSignal): Promise<JqReply> {
    if (closed) throw new ExpressionError('failed');
    thread ??= startJqThread();
    try {
      const reply = await thread.request(message, ms, signal);
      if (reply.type === 'crashed') {
        throw new ExpressionError(reply.outOfMemory ? 'out_of_memory' : 'failed');
      }
      // The module of a crash gives wrong answers afterwards.
      if (reply.type === 'compiled' && reply.crashed) await endThread();
      // Before the next evaluation starts, so its memory and this one never add up.
      if (reply.type === 'evaluated' && reply.isHeavy) await endThread();
      return reply;
    } catch (error: unknown) {
      await endThread();
      throw error;
    }
  }

  /** Runs `work` after everything that came before it. `wait` gives up without losing the order. */
  async function inTurn<Value>(
    wait: (turn: Promise<void>) => Promise<void>,
    work: () => Promise<Value>,
  ): Promise<Value> {
    const turn = lastTurn;
    let finish: (() => void) | undefined;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    lastTurn = turn.then(() => finished);
    try {
      await wait(turn);
      return await work();
    } finally {
      finish?.();
    }
  }

  return {
    async compile(programs, { timeoutMs, queueMs, signal }) {
      const reply = await inTurn(
        (turn) => waitFor(turn, { ms: queueMs, code: 'busy', signal }),
        () => request({ type: 'compile', programs }, timeoutMs, signal),
      );
      if (reply.type !== 'compiled') throw new ExpressionError('failed');
      return reply.broken;
    },

    async evaluate({
      program,
      objects,
      timeoutMs,
      queueMs,
      endBy = Infinity,
      maxObjectBytes,
      maxTotalBytes,
      onStart,
    }) {
      const startBy = queueMs === undefined ? undefined : performance.now() + queueMs;
      const left = () => startBy && Math.max(0, startBy - performance.now());
      const reply = await inTurn(
        (turn) => (queueMs === undefined ? turn : waitFor(turn, { ms: queueMs, code: 'busy' })),
        () =>
          inPlace(owner, left(), () => {
            onStart?.();
            const until = Math.min(performance.now() + timeoutMs, endBy);
            const timeLeft = () => Math.max(0, until - performance.now());
            const run = (groupSize: number, ms: number) =>
              request(
                {
                  type: 'evaluate',
                  program,
                  objects,
                  groupSize,
                  maxObjectBytes,
                  maxPageBytes: maxTotalBytes,
                },
                ms,
              );
            return run(GROUP_SIZE, timeLeft()).catch((error: unknown) => {
              // The objects of a group share the memory of one call. The thread ended with it, so
              // this is another one, and it has only the time that is left.
              if (closed || objects.length < 2 || !isCrash(error)) throw error;
              return run(1, timeLeft());
            });
          }),
      );
      if (reply.type !== 'evaluated') throw new ExpressionError('failed');
      return reply.outputs;
    },

    async close() {
      closed = true;
      await endThread();
    },
  };
}
