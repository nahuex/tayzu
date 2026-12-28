/** The outputs of the nodes: their limits, and what the engine puts in them (006 design D8). */
import { ExpressionError, type JqRunner } from '@tayzu/expressions';

import { isStorable } from '../definition/read.js';
import {
  evaluateExpressions,
  type EvaluatedExpression,
  OutputTooLargeError,
} from '../definition/template.js';
import { expressionsIn, renderValue, type TemplateValue } from '../definition/values.js';
import { type Evaluate, NodeFailure } from './node-executor.js';

/** Of all the expressions of a node. */
const EXPRESSIONS_MS = 5_000;
export const NODE_OUTPUT_BYTES = 256 * 1024;
export const RUN_OUTPUT_BYTES = 4 * 1024 * 1024;

const EXPRESSION_REASONS = {
  timeout: 'expression_timeout',
  out_of_memory: 'expression_out_of_memory',
  failed: 'expression_failed',
} as const;

export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

/** Fails the node when its output cannot be saved. */
export function assertOutput(output: unknown, usedBytes: number): void {
  const text = JSON.stringify(output);
  const bytes = Buffer.byteLength(text);
  if (bytes > NODE_OUTPUT_BYTES || usedBytes + bytes > RUN_OUTPUT_BYTES) {
    throw new NodeFailure('output_too_large');
  }
  if (!isStorable(text)) throw new NodeFailure('output_invalid');
}

/** For one node, or for the end of a run: its calls share its time. */
export function createEvaluate(
  jq: JqRunner,
  scope: Readonly<Record<string, unknown>> & { readonly workflowNodeRun?: object },
): Evaluate {
  let left = EXPRESSIONS_MS;
  return async (codes, { own, result } = {}) => {
    if (codes.length === 0) return new Map<string, EvaluatedExpression>();
    if (left <= 0) throw new NodeFailure('expression_timeout');
    const context = {
      ...scope,
      ...(scope.workflowNodeRun && { workflowNodeRun: { ...scope.workflowNodeRun, ...own } }),
      ...(result !== undefined && { result }),
    };
    // Not while it waits for the evaluations of others.
    let startedAt: number | undefined;
    try {
      return await evaluateExpressions(codes, context, jq, {
        timeoutMs: Math.ceil(left),
        maxBytes: NODE_OUTPUT_BYTES,
        onStart: () => {
          startedAt = performance.now();
        },
      });
    } catch (error: unknown) {
      if (error instanceof OutputTooLargeError) throw new NodeFailure('output_too_large');
      if (error instanceof ExpressionError && error.code in EXPRESSION_REASONS) {
        throw new NodeFailure(EXPRESSION_REASONS[error.code as keyof typeof EXPRESSION_REASONS]);
      }
      throw error;
    } finally {
      if (startedAt !== undefined) left -= performance.now() - startedAt;
    }
  };
}

/** The value of each expression. One that fails, fails the node. */
export function valuesOf(
  evaluated: ReadonlyMap<string, EvaluatedExpression>,
): ReadonlyMap<string, unknown> {
  return new Map(
    [...evaluated].map(([code, expression]) => {
      if (!expression.ok) throw new NodeFailure('expression_failed');
      return [code, expression.value];
    }),
  );
}

/** What the node gave, or the shape that its `variables` give to it. */
export async function shapeOutput(
  variables: Readonly<Record<string, TemplateValue>> | undefined,
  output: unknown,
  evaluate: Evaluate,
): Promise<unknown> {
  // jq has no undefined.
  const result = output ?? null;
  if (variables === undefined) return result;
  const shape: TemplateValue = { type: 'object', fields: variables };
  return renderValue(shape, valuesOf(await evaluate(expressionsIn(shape), { result })));
}
