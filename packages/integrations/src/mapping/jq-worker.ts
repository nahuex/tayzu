/**
 * The thread that runs jq (004 design D4). It imports no other file of the repository: Node runs
 * it as it is in the tests, and through tsx in production, and only tsx resolves `./x.js` to a
 * TypeScript file. What jq says about an error has values of the tenant, so it never leaves.
 */
import { parentPort } from 'node:worker_threads';

import { loadJq } from 'jq-wasm';

export type JqRequest =
  | { readonly type: 'compile'; readonly programs: readonly string[] }
  | {
      readonly type: 'evaluate';
      readonly program: string;
      readonly objects: readonly unknown[];
      readonly maxObjectBytes: number;
      /** Of all the objects that are answered. */
      readonly maxPageBytes: number;
    };

/** What the program gave for one object, as JSON. */
export type JqObjectOutput =
  | { readonly type: 'output'; readonly text: string }
  | { readonly type: 'failed' }
  | { readonly type: 'too_large' };

export type JqReply =
  | { readonly type: 'ready' }
  /** `broken` is the first program that does not compile. */
  | { readonly type: 'compiled'; readonly broken?: number; readonly crashed: boolean }
  | { readonly type: 'evaluated'; readonly outputs: readonly JqObjectOutput[] }
  /** The module ended. This thread is not used again. */
  | { readonly type: 'crashed'; readonly outOfMemory: boolean };

type Jq = Awaited<ReturnType<typeof loadJq>>;

function compile(jq: Jq, programs: readonly string[]): JqReply {
  for (const [index, program] of programs.entries()) {
    try {
      if (jq.raw(null, program).exitCode !== 0) {
        return { type: 'compiled', broken: index, crashed: false };
      }
    } catch {
      return { type: 'compiled', broken: index, crashed: true };
    }
  }
  return { type: 'compiled', crashed: false };
}

function evaluate(
  jq: Jq,
  { program, objects, maxObjectBytes, maxPageBytes }: Extract<JqRequest, { type: 'evaluate' }>,
): JqReply {
  let left = maxPageBytes;
  const outputs = objects.map((object): JqObjectOutput => {
    const { stdout, exitCode } = jq.raw(JSON.stringify(object), program, ['-c']);
    if (exitCode !== 0 || stdout === '') return { type: 'failed' };
    const bytes = Buffer.byteLength(stdout);
    if (bytes > Math.min(maxObjectBytes, left)) return { type: 'too_large' };
    left -= bytes;
    return { type: 'output', text: stdout };
  });
  return { type: 'evaluated', outputs };
}

/** The module calls `abort()` when it has no memory left. Its other errors are of WebAssembly. */
function isOutOfMemory(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('Aborted()');
}

async function answer(request: JqRequest): Promise<JqReply> {
  try {
    // A new instance each time: nothing passes from one mapping, or one page, to another.
    const jq = await loadJq();
    if (request.type === 'compile') return compile(jq, request.programs);
    return evaluate(jq, request);
  } catch (error: unknown) {
    return { type: 'crashed', outOfMemory: isOutOfMemory(error) };
  }
}

function reply(message: JqReply): void {
  parentPort?.postMessage(message);
}

parentPort?.on('message', (request: JqRequest) => {
  void answer(request).then(reply);
});
reply({ type: 'ready' });
