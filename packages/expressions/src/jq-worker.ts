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
      /** How many objects jq gets in one call. */
      readonly groupSize: number;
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
  /** `isHeavy`: the thread keeps much memory of modules that ended, until it ends. */
  | {
      readonly type: 'evaluated';
      readonly outputs: readonly JqObjectOutput[];
      readonly isHeavy: boolean;
    }
  /** The module ended. This thread is not used again. */
  | { readonly type: 'crashed'; readonly outOfMemory: boolean };

const PAGE_BYTES = 64 * 1024;
/** Of the module. It would take up to 256 MiB. */
const MAX_BYTES = 128 * 1024 * 1024;
/** Of what all the modules of this thread asked for. Nobody knows when their memory is collected. */
const HEAVY_BYTES = 32 * 1024 * 1024;
let grownBytes = 0;

interface Memory {
  readonly buffer: ArrayBuffer;
  grow: (this: Memory, pages: number) => number;
}

/** The module asks for more memory with `grow`, and ends when it gets none. */
function limitMemory(memory: Memory): void {
  const { grow } = memory;
  memory.grow = function growUpToLimit(pages) {
    if (this.buffer.byteLength + pages * PAGE_BYTES > MAX_BYTES) throw new RangeError('Too large');
    grownBytes += pages * PAGE_BYTES;
    return grow.call(this, pages);
  };
}

// The types of Node do not have the global.
const { WebAssembly } = globalThis as unknown as {
  readonly WebAssembly: { readonly Memory: { readonly prototype: Memory } };
};
limitMemory(WebAssembly.Memory.prototype);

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

/**
 * Of the results of one object in a group. What a group prints is in memory twice, before anybody
 * can count it, so an object with more is evaluated alone.
 */
const MAX_BYTES_IN_GROUP = 64 * 1024;

/** What a program prints in place of a result that is too large. No JSON is like it. */
const TOO_LARGE = '!';

/** `program`, but jq itself measures each result, so what is too large never leaves. */
function measured(program: string, maxBytes: number): string {
  return `(${program}\n) | tojson | if utf8bytelength > ${String(maxBytes)} then "${TOO_LARGE}" else . end`;
}

/** What `code` prints for one object, or `undefined` when it fails. */
function printed(jq: Jq, code: string, object: unknown): string | undefined {
  const { stdout, exitCode } = jq.raw(JSON.stringify(object), code, ['-r']);
  return exitCode === 0 ? stdout : undefined;
}

/**
 * The same for each of `objects`, in one call (056 design D3). A line has the results of an object,
 * `null` when it fails, or that they are too large for a group. Without a line for each one, nobody
 * knows whose they are: one by one then.
 */
function printedOfEach(
  jq: Jq,
  code: string,
  objects: readonly unknown[],
): readonly (string | undefined)[] {
  if (objects.length > 1) {
    const isLarge = `(map(utf8bytelength) | add) > ${String(MAX_BYTES_IN_GROUP)}`;
    const { stdout, exitCode } = jq.raw(
      JSON.stringify(objects),
      `.[] | try ([${code}] | if ${isLarge} then "${TOO_LARGE}" else . end) catch null`,
      ['-c'],
    );
    const lines = stdout.split('\n');
    if (exitCode === 0 && lines.length === objects.length) {
      return lines.map((line, index) => {
        const results = JSON.parse(line) as string[] | typeof TOO_LARGE | null;
        if (results === TOO_LARGE) return printed(jq, code, objects[index]);
        return results?.join('\n');
      });
    }
  }
  return objects.map((object) => printed(jq, code, object));
}

function evaluate(
  jq: Jq,
  {
    program,
    objects,
    groupSize,
    maxObjectBytes,
    maxPageBytes,
  }: Extract<JqRequest, { type: 'evaluate' }>,
): JqReply {
  let left = maxPageBytes;
  const code = measured(program, maxObjectBytes);
  const outputs: JqObjectOutput[] = [];
  for (let start = 0; start < objects.length; start += groupSize) {
    for (const text of printedOfEach(jq, code, objects.slice(start, start + groupSize))) {
      if (text === undefined || text === '') {
        outputs.push({ type: 'failed' });
        continue;
      }
      const bytes = Buffer.byteLength(text);
      if (text === TOO_LARGE || bytes > left) {
        outputs.push({ type: 'too_large' });
        continue;
      }
      left -= bytes;
      outputs.push({ type: 'output', text });
    }
  }
  return { type: 'evaluated', outputs, isHeavy: grownBytes > HEAVY_BYTES };
}

/** The module calls `abort()` when it has no memory left. Its other errors are of WebAssembly. */
function isOutOfMemory(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('Aborted()');
}

/** Loaded ahead, because it takes longer than most expressions (056 design D4). */
let nextJq = loadAhead();

function loadAhead(): Promise<Jq> {
  const loading = loadJq();
  // Whoever takes it gets the error.
  loading.catch(() => undefined);
  return loading;
}

async function answer(request: JqRequest): Promise<JqReply> {
  try {
    // A new instance each time: nothing passes from one request to another.
    const jq = await nextJq;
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
  void answer(request).then((answered) => {
    reply(answered);
    // Otherwise this thread ends now.
    if (answered.type === 'compiled' || (answered.type === 'evaluated' && !answered.isHeavy)) {
      nextJq = loadAhead();
    }
  });
});
const sayReady = (): void => {
  reply({ type: 'ready' });
};
nextJq.then(sayReady, sayReady);
