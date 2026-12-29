/**
 * What the calculations of a blueprint give for a group of entities, with jq (011 design D4). One that
 * fails has no value and says so, and the others still have theirs.
 */
import { ExpressionError, type JqRunner } from '@tayzu/expressions';

import type { ParsedPropertySchema } from '../domain/blueprint-definition.js';
import type { ComputedCalculation } from '../domain/computed-resolve.js';
import {
  compileEntityValidator,
  type EntityPropertyValidator,
} from '../domain/entity-validator.js';
import { isCatalogError } from '../domain/errors.js';
import { defaultCatalogLimits } from '../domain/limits.js';
import { parseSafeInput } from '../domain/safe-parse.js';

const { maxValueBytes, maxEntityBytes } = defaultCatalogLimits.computed;
/** Of one calculation, or of all of them together, for a group. */
const TIMEOUT_MS = 2_000;
/** In the JSON of jq, where a value can be written longer than here. */
const MAX_OUTPUT_BYTES = 2 * maxValueBytes;
/** A timer can be a little early. */
const EARLY_MS = 5;

export interface EntityOfCalculation {
  /** What every expression sees. */
  readonly entity: {
    readonly identifier: string;
    readonly title: string;
    readonly properties: Readonly<Record<string, unknown>>;
    readonly relations: Readonly<Record<string, unknown>>;
    readonly team: string | null;
    readonly createdAt: string;
    readonly updatedAt: string;
  };
  /** The mirrors and the aggregations that an expression can name. */
  readonly computed: Readonly<Record<string, unknown>>;
}

export type CalculationResult =
  { readonly value: unknown } | { readonly problem: 'failed' | 'too_large' };

/** By the name of the calculation. One without a value is not there. */
export type CalculationResults = Record<string, CalculationResult>;

export interface EvaluateCalculationsOptions {
  readonly jq: Pick<JqRunner, 'evaluate'>;
  readonly calculations: readonly ComputedCalculation[];
  readonly entities: readonly EntityOfCalculation[];
  /** The `performance.now()` when the turn is over. */
  readonly endBy?: number;
  /** One that did not end a moment ago fails without running. */
  readonly isSlow?: (calculation: ComputedCalculation) => boolean;
  readonly onSlow?: (calculation: ComputedCalculation) => void;
}

/** What jq gave of one calculation: its results, `null` when it failed. */
type Raw = readonly unknown[] | typeof LARGE | null;
const LARGE = 'large';

const FAILED = { problem: 'failed' } as const;
const TOO_LARGE = { problem: 'too_large' } as const;

/**
 * The results of one expression. No variable or function of ours is in scope, and it sees the values
 * that it names and no other.
 */
function programOf({ reads, definition }: ComputedCalculation): string {
  const input = reads.map((name) => {
    const key = JSON.stringify(name);
    return `(.entity.properties[${key}] = .computed[${key}]) | `;
  });
  return `(${input.join('')}.entity | try (
    [limit(2; (${definition.calculation}
    ))] | if (tojson | utf8bytelength) > ${String(MAX_OUTPUT_BYTES)} then "${LARGE}" else . end
  ) catch null)`;
}

/** Undefined when the time of the turn is over before all of them ran. */
export async function evaluateCalculations({
  jq,
  calculations,
  entities,
  endBy = Infinity,
  isSlow = () => false,
  onSlow,
}: EvaluateCalculationsOptions): Promise<readonly CalculationResults[] | undefined> {
  const isLate = (): boolean => performance.now() >= endBy - EARLY_MS;

  /** Of each entity, and in it of each of `those`. It throws when jq did not end well. */
  async function run(those: readonly ComputedCalculation[]): Promise<readonly (readonly Raw[])[]> {
    const maxObjectBytes = those.length * (MAX_OUTPUT_BYTES + 10) + 10;
    const outputs = await jq.evaluate({
      program: `[${those.map(programOf).join(',\n')}]`,
      objects: entities,
      timeoutMs: TIMEOUT_MS,
      endBy,
      maxObjectBytes,
      maxTotalBytes: maxObjectBytes * entities.length,
    });
    return outputs.map((output) => {
      if (output.type !== 'output') throw new ExpressionError('failed');
      return JSON.parse(output.text) as Raw[];
    });
  }

  const running = calculations.filter((calculation) => !isSlow(calculation));
  const raw = new Map<ComputedCalculation, readonly Raw[]>();
  const keep = (those: typeof running, rows: readonly (readonly Raw[])[]): void => {
    for (const [index, calculation] of those.entries()) {
      raw.set(
        calculation,
        rows.map((row) => row[index] ?? null),
      );
    }
  };

  if (isLate()) return undefined;
  try {
    if (running.length > 0) keep(running, await run(running));
  } catch (error) {
    if (!(error instanceof ExpressionError)) throw error;
    if (isLate()) return undefined;
    // One of them ended it for all, so each one runs alone.
    for (const calculation of running) {
      try {
        keep([calculation], await run([calculation]));
      } catch (own) {
        if (!(own instanceof ExpressionError)) throw own;
        if (isLate()) return undefined;
        if (own.code !== 'failed') onSlow?.(calculation);
      }
      if (isLate() && calculation !== running.at(-1)) return undefined;
    }
  }
  return entities.map((_entity, index) =>
    resultsOf(calculations, (calculation) => raw.get(calculation)?.[index] ?? null),
  );
}

/** Of one entity. All of its values together have a limit too. */
function resultsOf(
  calculations: readonly ComputedCalculation[],
  rawOf: (calculation: ComputedCalculation) => Raw,
): CalculationResults {
  let left = maxEntityBytes;
  return Object.fromEntries(
    calculations.flatMap((calculation): [string, CalculationResult][] => {
      const result = read(calculation, rawOf(calculation));
      if (result === undefined) return [];
      if ('problem' in result) return [[calculation.name, result]];
      const bytes = Buffer.byteLength(JSON.stringify(result.value));
      if (bytes > maxValueBytes || bytes > left) return [[calculation.name, TOO_LARGE]];
      left -= bytes;
      return [[calculation.name, result]];
    }),
  );
}

function read({ property }: ComputedCalculation, raw: Raw): CalculationResult | undefined {
  if (raw === LARGE) return TOO_LARGE;
  if (raw === null || raw.length > 1) return FAILED;
  const [value] = raw;
  if (value === undefined || value === null) return undefined;
  if (hasNullCharacter(value)) return FAILED;
  try {
    // An unsafe key at any depth is refused here, as in what somebody writes.
    const safe = parseSafeInput(value);
    validatorOf(property).validate({ value: safe });
    return { value: safe };
  } catch (error) {
    if (isCatalogError(error)) return FAILED;
    throw error;
  }
}

/** PostgreSQL cannot store it. An escaped backslash can come before the same letters. */
const hasNullCharacter = (value: unknown): boolean =>
  /(?<!\\)(?:\\\\)*\\u0000/.test(JSON.stringify(value));

/** There are only a few types. */
const validators = new Map<string, EntityPropertyValidator>();

function validatorOf(property: ComputedCalculation['property']): EntityPropertyValidator {
  const format = 'format' in property ? property.format : undefined;
  const items = property.type === 'array' ? { type: property.items.type } : undefined;
  const definition = { type: property.type, ...(format && { format }), ...(items && { items }) };
  const key = JSON.stringify(definition);
  const known = validators.get(key);
  if (known !== undefined) return known;
  const schema = { properties: { value: definition }, required: [] };
  // Its other keywords are about what is shown.
  const validator = compileEntityValidator(schema as unknown as ParsedPropertySchema);
  validators.set(key, validator);
  return validator;
}
