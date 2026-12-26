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
  readonly maxObjectBytes: number;
  /** Of all the outputs together. */
  readonly maxTotalBytes: number;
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

export function createJqRunner(): JqRunner {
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

    async evaluate({ program, objects, timeoutMs, maxObjectBytes, maxTotalBytes }) {
      const reply = await inTurn(
        (turn) => turn,
        () =>
          request(
            { type: 'evaluate', program, objects, maxObjectBytes, maxPageBytes: maxTotalBytes },
            timeoutMs,
          ),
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
