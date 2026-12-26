/**
 * Checks and evaluates mappings with jq, in a thread with limits of time and output (004 design
 * D3, D4).
 */
import { compileOnly, createJqRunner, type JqObjectOutput } from '@tayzu/expressions';

import { buildProgram, failedObject, toObjectResult, type ObjectResult } from './jq-program.js';
import { asMappingError, MappingError } from './mapping-error.js';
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
  /** The tenant: two evaluators of one owner never evaluate at the same time (006 Q13). */
  readonly owner?: string;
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
  const jq = createJqRunner(options.owner);

  return {
    async check(mapping, signal) {
      const uncontained = mapping.resources
        .flatMap(expressionsOf)
        .find((expression) => !expression.contained);
      if (uncontained) throw doesNotCompile(uncontained.path);

      const programs = programsOf(mapping);
      const position = await asMappingError(() =>
        jq.compile(
          programs.map(({ program }) => program),
          { timeoutMs: limits.compileTimeoutMs, queueMs: limits.compileQueueMs, signal },
        ),
      );
      const broken = position === undefined ? undefined : programs[position];
      if (broken) throw doesNotCompile(broken.path);
    },

    async evaluate(resource, objects) {
      if (!expressionsOf(resource).every((expression) => expression.contained)) {
        throw new MappingError('mapping_failed');
      }
      const outputs = await asMappingError(() =>
        jq.evaluate({
          program: buildProgram(resource),
          objects,
          timeoutMs: limits.pageTimeoutMs,
          maxObjectBytes: limits.objectOutputBytes,
          maxTotalBytes: limits.pageOutputBytes,
        }),
      );
      return outputs.map((output) => readOutput(resource, output));
    },

    close: () => jq.close(),
  };
}
