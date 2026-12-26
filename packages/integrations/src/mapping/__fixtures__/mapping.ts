/** Builders of mappings with Port's structure (004 design D3), as the page sends them. */
import { expect } from 'vitest';

export const KINDS = ['repository', 'pull-request'] as const;

/** Where the expressions of the first resource are, as JSON Pointers. */
export const RESOURCE = '/resources/0';
export const ENTITY = `${RESOURCE}/port/entity/mappings`;

/** Text of the tenant that no error and no problem may repeat. */
export const MARKER = 'tenant-marker-7f3a';

export interface ResourceParts {
  readonly kind?: unknown;
  readonly query?: unknown;
  readonly itemsToParse?: unknown;
  readonly itemsToParseName?: unknown;
  readonly identifier?: unknown;
  readonly title?: unknown;
  readonly blueprint?: unknown;
  readonly properties?: Record<string, unknown>;
  readonly relations?: Record<string, unknown>;
}

/** A valid resource, with `parts` in the place of its own. */
export function resourceInput(parts: ResourceParts = {}): Record<string, unknown> {
  const { itemsToParse, itemsToParseName, title, properties, relations } = parts;
  return {
    kind: parts.kind ?? 'repository',
    selector: { query: parts.query ?? 'true' },
    port: {
      ...(itemsToParse !== undefined && { itemsToParse }),
      ...(itemsToParseName !== undefined && { itemsToParseName }),
      entity: {
        mappings: {
          identifier: parts.identifier ?? '.name',
          ...(title !== undefined && { title }),
          blueprint: parts.blueprint ?? '"service"',
          ...(properties !== undefined && { properties }),
          ...(relations !== undefined && { relations }),
        },
      },
    },
  };
}

export function mappingInput(...resources: readonly ResourceParts[]): Record<string, unknown> {
  return { resources: (resources.length === 0 ? [{}] : resources).map(resourceInput) };
}

/** `count` properties, each with `expression`. */
export function manyProperties(count: number, expression = '.name'): Record<string, string> {
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`p${String(index)}`, expression]),
  );
}

/** Checks a refusal: the code, one issue at `path`, and no text of the tenant's expressions. */
export function expectRefusal(error: unknown, path: string | RegExp): void {
  expect(error).toBeInstanceOf(Error);
  const { code, message, issues, details } = error as Error & {
    code?: unknown;
    issues?: readonly { path: string; message: string }[];
    details?: unknown;
  };
  expect(code).toBe('CATALOG_VALIDATION_FAILED');
  expect(issues).toHaveLength(1);
  if (typeof path === 'string') expect(issues?.[0]?.path).toBe(path);
  else expect(issues?.[0]?.path).toMatch(path);
  expect(JSON.stringify([message, issues, details])).not.toContain(MARKER);
}
