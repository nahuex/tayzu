/** Blueprints, builders and refusal checks shared by the `../filter*.test.ts` files (005 group 2). */
import { expect } from 'vitest';

import { parseBlueprintDefinition } from '../blueprint-definition.js';
import { isCatalogError, type CatalogError } from '../errors.js';
import {
  parseFilter,
  resolveFilter,
  type FilterBlueprint,
  type ResolvedGroup,
  type ResolvedRule,
} from '../filter.js';

/** Tenant text and a tenant number that no error may repeat. */
export const MARKER = 'marker_7f3a';
export const NUMBER_MARKER = 987654321;

export const NOW = new Date('2026-12-23T12:00:00Z');

const title = { en: 'Title' };
const text = { type: 'string', title };
const relation = (target: string, flags: object = {}) => ({ title, target, ...flags });

function blueprint(
  identifier: string,
  relations: Record<string, unknown> = {},
  rest: Record<string, unknown> = {},
): FilterBlueprint {
  return parseBlueprintDefinition({
    identifier,
    title,
    schema: { properties: {} },
    relations,
    ...rest,
  });
}

export const service = blueprint(
  'service',
  {
    system: relation('system'),
    lead: relation('_user'),
    teams: relation('_team', { many: true }),
    dependsOn: relation('service', { many: true }),
  },
  {
    schema: {
      properties: {
        tier: { ...text, enum: ['critical', 'high', 'low'] },
        language: text,
        url: { ...text, format: 'url' },
        replicas: { type: 'number', title },
        instances: { type: 'integer', title },
        priority: { type: 'integer', title, enum: [1, 2, 3] },
        active: { type: 'boolean', title },
        releasedAt: { ...text, format: 'date-time' },
        tags: { type: 'array', title, items: { type: 'string' } },
        ports: { type: 'array', title, items: { type: 'number' } },
        flags: { type: 'array', title, items: { type: 'boolean' } },
        config: { type: 'object', title },
      },
    },
    statusSchema: { properties: { health: text } },
  },
);

export const deployment = blueprint('deployment', { service: relation('service') });
export const system = blueprint('system', { domain: relation('domain') });
export const team = blueprint('team', { parent: relation('team') });

const all = new Map<string, FilterBlueprint>(
  [
    service,
    deployment,
    system,
    team,
    blueprint('domain'),
    blueprint('_user', { memberOf: relation('_team') }),
    blueprint('_team', { parent: relation('_team') }),
  ].map((item) => [item.identifier, item]),
);

export const findBlueprint = (identifier: string): FilterBlueprint | undefined =>
  all.get(identifier);

export interface ResolveOptions {
  blueprint?: FilterBlueprint;
  now?: Date;
  timeZone?: string;
  /** The scorecards of the blueprint (012 design D5). */
  scorecards?: (
    identifier: string,
  ) => { levels: { title: string }[]; rules?: { identifier: string }[] } | undefined;
}

export const and = (...rules: unknown[]) => ({ combinator: 'and', rules });
export const or = (...rules: unknown[]) => ({ combinator: 'or', rules });

/** Both steps, as the operation runs them. */
export function resolve(input: unknown, options: ResolveOptions = {}): ResolvedGroup {
  return resolveFilter(parseFilter(input), {
    blueprint: service,
    blueprints: findBlueprint,
    now: NOW,
    ...options,
  });
}

/** The resolution of a filter with this one rule. */
export function resolveRule(rule: unknown, options?: ResolveOptions): ResolvedRule {
  const { rules } = resolve(and(rule), options);
  expect(rules).toHaveLength(1);
  const [resolved] = rules;
  if (resolved === undefined) throw new Error('expected one resolved rule');
  return resolved;
}

/** The `CatalogError` that `run` throws, checked to hold neither marker. */
export function catchError(run: () => unknown): CatalogError {
  let thrown: unknown;
  try {
    run();
  } catch (error: unknown) {
    thrown = error;
  }
  if (!isCatalogError(thrown)) {
    throw new Error(`expected a CatalogError, got ${String(thrown)}`);
  }
  const written = JSON.stringify([
    thrown.message,
    thrown.issues,
    thrown.details,
    String(thrown.cause),
  ]);
  expect(written).not.toContain(MARKER);
  expect(written).not.toContain(String(NUMBER_MARKER));
  return thrown;
}

function invalidPath(run: () => unknown): string {
  const error = catchError(run);
  expect(error.code).toBe('CATALOG_VALIDATION_FAILED');
  expect(error.issues).toHaveLength(1);
  return error.issues?.[0]?.path ?? 'no issue';
}

/** Refused, with one issue at exactly `path`. */
export function expectInvalid(run: () => unknown, path: string): void {
  expect(invalidPath(run)).toBe(path);
}

/** Refused, with one issue at `path` or at a place inside it. */
export function expectInvalidWithin(run: () => unknown, path: string): void {
  const actual = invalidPath(run);
  expect(actual === path || actual.startsWith(`${path}/`), `${actual} is not in ${path}`).toBe(
    true,
  );
}

export function expectLimit(run: () => unknown, limit: string): void {
  const error = catchError(run);
  expect(error.code).toBe('CATALOG_LIMIT_EXCEEDED');
  expect(error.details).toEqual({ limit });
}
