/** Texts with `{{ jq }}` and `{{ .secrets.NAME }}` (006 design D8, D11). */
import { ExpressionError, compileOnly, readJqTemplate, type JqRunner } from '@tayzu/expressions';

import { WORKFLOW_LIMITS } from './limits.js';
import { refuse } from './read.js';

const OPENING = '{{';
const CLOSING = '}}';

/** The whole expression is the name of a secret. */
const SECRET = /^\.secrets(?:\.([A-Za-z_]\w*)|\["([^"\\]+)"\])$/;
/** `.secrets` as the first field. The one of a node's output is a field like any other. */
const SECRETS_FIELD = /(?<![\w\])}"?])\.secrets\b/;

const COMPILE_TIMEOUT_MS = 5_000;
const COMPILE_QUEUE_MS = 10_000;

export type TemplatePart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'expression'; readonly code: string }
  | { readonly type: 'secret'; readonly name: string };

export interface Template {
  /** Where it is in the definition. */
  readonly path: string;
  readonly parts: readonly TemplatePart[];
}

export interface ExpressionAt {
  readonly path: string;
  readonly code: string;
}

export type EvaluatedExpression =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false };

/** The results of the expressions together are larger than what was allowed. */
export class OutputTooLargeError extends Error {
  constructor() {
    super('The results of the expressions are too large');
    this.name = 'OutputTooLargeError';
  }
}

/** What is refused in any expression, inside `{{ }}` or not. */
export function assertAllowed(
  { code, usesForbiddenName }: { readonly code: string; readonly usesForbiddenName: boolean },
  path: string,
): void {
  if (usesForbiddenName) refuse(path, 'Uses a function that is not allowed');
  if (SECRETS_FIELD.test(code)) {
    refuse(path, 'A secret must be alone between its braces, and only where secrets are allowed');
  }
}

export function parseTemplate(text: string, path: string): Template {
  const parts: TemplatePart[] = [];
  let position = 0;
  while (position < text.length) {
    const start = text.indexOf(OPENING, position);
    const end = start === -1 ? text.length : start;
    if (end > position) parts.push({ type: 'text', text: text.slice(position, end) });
    if (start === -1) break;

    const from = start + OPENING.length;
    // Cut at the longest one, so that no text is read again and again.
    const longest = text.slice(from, from + WORKFLOW_LIMITS.expressionLength + CLOSING.length);
    const source = readJqTemplate(longest);
    if (source.end === undefined || !source.contained) {
      refuse(path, 'Has an expression that does not end, or is too long');
    }
    const code = source.code.trim();
    if (code === '') refuse(path, 'Has an empty expression');
    const [, field, quoted] = SECRET.exec(code) ?? [];
    const name = field ?? quoted;
    if (name === undefined) {
      assertAllowed({ code, usesForbiddenName: source.usesForbiddenName }, path);
      parts.push({ type: 'expression', code });
    } else {
      parts.push({ type: 'secret', name });
    }
    position = from + source.end + CLOSING.length;
  }
  return { path, parts };
}

function toText(value: unknown): string {
  if (typeof value === 'string') return value;
  return value === null || value === undefined ? '' : JSON.stringify(value);
}

/** `values` has the result of each expression by its code. */
export function renderTemplate(
  { parts }: Template,
  values: ReadonlyMap<string, unknown>,
  secrets: ReadonlyMap<string, string> = new Map(),
): unknown {
  const [first] = parts;
  // Alone, it keeps its type.
  if (parts.length === 1 && first?.type === 'expression') return values.get(first.code);
  return parts
    .map((part) => {
      if (part.type === 'text') return part.text;
      if (part.type === 'expression') return toText(values.get(part.code));
      const secret = secrets.get(part.name);
      if (secret === undefined) throw new Error('A template was rendered without its secret');
      return secret;
    })
    .join('');
}

/** As a text, also when it is one expression alone. */
export function renderText(...args: Parameters<typeof renderTemplate>): string {
  return toText(renderTemplate(...args));
}

export async function compileExpressions(
  expressions: readonly ExpressionAt[],
  jq: JqRunner,
): Promise<void> {
  if (expressions.length === 0) return;
  const broken = await jq.compile(
    expressions.map(({ code }) => compileOnly(code)),
    { timeoutMs: COMPILE_TIMEOUT_MS, queueMs: COMPILE_QUEUE_MS },
  );
  const first = broken === undefined ? undefined : expressions[broken];
  if (first !== undefined) refuse(first.path, 'Is not a valid jq expression');
}

export interface EvaluateLimits {
  readonly timeoutMs: number;
  /** How long it waits to start, or as long as it takes. */
  readonly queueMs?: number;
  /** The `performance.now()` when its time is over, also when it started late. */
  readonly endBy?: number;
  readonly maxBytes: number;
  /** When it starts, after those of others. Its time counts from there. */
  readonly onStart?: () => void;
}

/**
 * Evaluates every expression with one request to jq. One that fails, or gives more than one
 * result, does not affect the others. No result is null.
 */
export async function evaluateExpressions(
  codes: readonly string[],
  context: unknown,
  jq: JqRunner,
  { timeoutMs, queueMs, endBy, maxBytes, onStart }: EvaluateLimits,
): Promise<ReadonlyMap<string, EvaluatedExpression>> {
  const unique = [...new Set(codes)];
  if (unique.length === 0) return new Map();
  const program = `[${unique.map((code) => `(try [limit(2; (${code}\n))] catch null)`).join(', ')}]`;
  const [output] = await jq.evaluate({
    program,
    objects: [context],
    timeoutMs,
    queueMs,
    endBy,
    maxObjectBytes: maxBytes,
    maxTotalBytes: maxBytes,
    onStart,
  });
  if (output?.type === 'too_large') throw new OutputTooLargeError();
  if (output?.type !== 'output') throw new ExpressionError('failed');
  const results = JSON.parse(output.text) as readonly (readonly unknown[] | null)[];
  return new Map(
    unique.map((code, index): [string, EvaluatedExpression] => {
      const result = results[index] ?? undefined;
      return result === undefined || result.length > 1
        ? [code, { ok: false }]
        : [code, { ok: true, value: result[0] ?? null }];
    }),
  );
}
