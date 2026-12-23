/** The side of the caller of the thread that runs jq (004 design D4). */
import { Worker } from 'node:worker_threads';

import type { JqReply, JqRequest } from './jq-worker.js';

/** Why a whole page or a whole check fails. It is a stable code, with no text of jq. */
export type MappingErrorCode =
  | 'mapping_timeout'
  | 'mapping_out_of_memory'
  | 'mapping_failed'
  /** Its turn did not come in time. */
  | 'mapping_busy'
  | 'mapping_aborted';

export class MappingError extends Error {
  readonly code: MappingErrorCode;

  constructor(code: MappingErrorCode) {
    super('The mapping could not be evaluated');
    this.name = 'MappingError';
    this.code = code;
  }
}

/** To start, on a busy machine. It is not part of the time of an expression. */
const START_TIMEOUT_MS = 10_000;

export interface WaitOptions {
  readonly ms: number;
  readonly code: MappingErrorCode;
  readonly signal?: AbortSignal | undefined;
}

/** Waits for `promise`, but not past `ms` nor after `signal`. */
export async function waitFor<Value>(
  promise: Promise<Value>,
  { ms, code, signal }: WaitOptions,
): Promise<Value> {
  let stop: (() => void) | undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    const onAbort = () => {
      reject(new MappingError('mapping_aborted'));
    };
    const timer = setTimeout(() => {
      reject(new MappingError(code));
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    stop = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    if (signal?.aborted) onAbort();
  });
  try {
    return await Promise.race([stopped, promise]);
  } finally {
    stop?.();
  }
}

export interface JqThread {
  /** One request at a time. After an error, the thread must be ended. */
  request(message: JqRequest, ms: number, signal?: AbortSignal): Promise<JqReply>;
  end(): Promise<void>;
}

export function startJqThread(): JqThread {
  const worker = new Worker(new URL('./jq-worker.ts', import.meta.url), {
    // It needs nothing of the environment, which has the secrets of the process.
    env: {},
    // jq writes values of the tenant there when it aborts, so this process does not print them.
    // Nothing reads them: reading would keep the process alive, and the thread ends then anyway.
    stdout: true,
    stderr: true,
    // The results of a page in JavaScript. The module has its own limit, 256 MiB.
    resourceLimits: { maxOldGenerationSizeMb: 512 },
  });

  let waiting: { resolve(reply: JqReply): void; reject(error: MappingError): void } | undefined;
  const nextReply = () =>
    new Promise<JqReply>((resolve, reject) => {
      waiting = { resolve, reject };
    });
  worker.on('message', (reply: JqReply) => waiting?.resolve(reply));
  worker.on('error', (error: NodeJS.ErrnoException) => {
    const outOfMemory = error.code === 'ERR_WORKER_OUT_OF_MEMORY';
    waiting?.reject(new MappingError(outOfMemory ? 'mapping_out_of_memory' : 'mapping_failed'));
  });
  worker.on('exit', () => waiting?.reject(new MappingError('mapping_failed')));
  // The timer of a request keeps the process alive. A thread with nothing to do does not. It goes
  // after the listeners, because listening to messages undoes it.
  worker.unref();

  let ready: Promise<JqReply> | undefined = nextReply();

  return {
    async request(message, ms, signal) {
      if (ready) {
        await waitFor(ready, { ms: START_TIMEOUT_MS, code: 'mapping_failed', signal });
        ready = undefined;
      }
      const reply = nextReply();
      worker.postMessage(message);
      return await waitFor(reply, { ms, code: 'mapping_timeout', signal });
    },
    async end() {
      await worker.terminate();
    },
  };
}
