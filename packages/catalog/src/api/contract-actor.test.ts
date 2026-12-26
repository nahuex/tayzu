/**
 * 006 task 2.5 (spec catalog-core, "A workflow in the history"): who wrote something can be a
 * workflow in every answer, in the generated OpenAPI document that clients read.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const OPENAPI_PATH = fileURLToPath(
  new URL('../../../../openapi/catalog.openapi.json', import.meta.url),
);

/** The types of every `createdBy` and `updatedBy` of the document. */
function actorTypes(node: unknown): (readonly string[])[] {
  if (typeof node !== 'object' || node === null) return [];
  return Object.entries(node).flatMap(([key, value]: [string, unknown]) => {
    if (key !== 'createdBy' && key !== 'updatedBy') return actorTypes(value);
    const actor = value as { properties?: { type?: { enum?: readonly string[] } } };
    return [actor.properties?.type?.enum ?? []];
  });
}

it('every actor of the contract can be a workflow', () => {
  const found = actorTypes(JSON.parse(readFileSync(OPENAPI_PATH, 'utf8')));

  expect(found.length).toBeGreaterThan(0);
  for (const types of found) {
    expect([...types].sort()).toEqual(['agent', 'integration', 'system', 'user', 'workflow']);
  }
});
