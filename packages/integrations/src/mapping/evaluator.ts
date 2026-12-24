/**
 * Checks and evaluates mappings with jq, in a thread with limits of time and output (004 design
 * D3, D4).
 */
import {
  buildProgram,
  compileOnly,
  failedObject,
  toObjectResult,
  type ObjectResult,
} from './jq-program.js';
import { MappingError, startJqThread, waitFor, type JqThread } from './jq-thread.js';
import type { JqObjectOutput, JqReply, JqRequest } from './jq-worker.js';
import { MAPPING_LIMITS, type MappingLimits } from './limits.js';
import { expressionsOf, mappingRefusal, type Mapping, type MappingResource } from './parse.js';

export interface Evaluator {
  /**
   * Compiles a mapping and runs it on no data, one at a time. It rejects with a `CatalogError` at
   * the path of the first expression that does not compile, or with a `MappingError`.
   */
  check(mapping: Mapping, signal?: AbortSignal): Promise<void>;
  /**
   * The entities of a page of objects, in order. The mapping was checked when it was saved. It
   * rejects with a `MappingError` when the whole page fails.
   */
  evaluate(resource: MappingResource, objects: readonly unknown[]): Promise<ObjectResult[]>;
  /** Ends the thread. A request that has not finished fails. */
  close(): Promise<void>;
}

export interface EvaluatorOptions {
  readonly limits?: Partial<MappingLimits>;
}

/** Every program to compile, with the path that is wrong when it does not. */
function programsOf({ resources }: Mapping): { path: string; program: string }[] {
  return resources.flatMap((resource) => [
    ...expressionsOf(resource).map(({ path, code }) => ({ path, program: compileOnly(code) })),
    { path: resource.path, program: compileOnly(buildProgram(resource)) },
  ]);
}

function doesNotCompile(path: string) {
  return mappingRefusal(path, 'Is not a valid jq expression');
}

function readOutput(resource: MappingResource, output: JqObjectOutput): ObjectResult {
  if (output.type === 'too_large') return failedObject('output_too_large');
  if (output.type === 'failed') return failedObject('expression_failed');
  return toObjectResult(resource, output.text);
}

export function createEvaluator(options: EvaluatorOptions = {}): Evaluator {
  const limits: MappingLimits = { ...MAPPING_LIMITS, ...options.limits };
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
    if (closed) throw new MappingError('mapping_failed');
    thread ??= startJqThread();
    try {
      const reply = await thread.request(message, ms, signal);
      if (reply.type === 'crashed') {
        throw new MappingError(reply.outOfMemory ? 'mapping_out_of_memory' : 'mapping_failed');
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
    async check(mapping, signal) {
      const uncontained = mapping.resources
        .flatMap(expressionsOf)
        .find((expression) => !expression.contained);
      if (uncontained) throw doesNotCompile(uncontained.path);

      const programs = programsOf(mapping);
      const reply = await inTurn(
        (turn) => waitFor(turn, { ms: limits.compileQueueMs, code: 'mapping_busy', signal }),
        () =>
          request(
            { type: 'compile', programs: programs.map(({ program }) => program) },
            limits.compileTimeoutMs,
            signal,
          ),
      );
      if (reply.type !== 'compiled') throw new MappingError('mapping_failed');
      const broken = reply.broken === undefined ? undefined : programs[reply.broken];
      if (broken) throw doesNotCompile(broken.path);
    },

    async evaluate(resource, objects) {
      if (!expressionsOf(resource).every((expression) => expression.contained)) {
        throw new MappingError('mapping_failed');
      }
      const reply = await inTurn(
        (turn) => turn,
        () =>
          request(
            {
              type: 'evaluate',
              program: buildProgram(resource),
              objects,
              maxObjectBytes: limits.objectOutputBytes,
              maxPageBytes: limits.pageOutputBytes,
            },
            limits.pageTimeoutMs,
          ),
      );
      if (reply.type !== 'evaluated') throw new MappingError('mapping_failed');
      return reply.outputs.map((output) => readOutput(resource, output));
    },

    async close() {
      closed = true;
      await endThread();
    },
  };
}
