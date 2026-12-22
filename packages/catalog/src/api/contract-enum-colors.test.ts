/**
 * The palette of `enumColors` is written twice (047 design D3): in the domain, and as a
 * literal in the contract, which may not import the domain. This test keeps them equal,
 * through the generated OpenAPI document that clients read.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ENUM_COLORS } from '../domain/property-schema.js';

const OPENAPI_PATH = fileURLToPath(
  new URL('../../../../openapi/catalog.openapi.json', import.meta.url),
);

/** Every `enum` found under a schema property named `enumColors`. */
function palettes(node: unknown): string[][] {
  if (typeof node !== 'object' || node === null) return [];
  return Object.entries(node).flatMap(([key, value]: [string, unknown]) => {
    if (key !== 'enumColors') return palettes(value);
    const colors = (value as { additionalProperties?: { enum?: string[] } }).additionalProperties;
    return [colors?.enum ?? []];
  });
}

describe('the palette of enumColors in the contract (047 task 2.4)', () => {
  it('is the palette of the domain, everywhere it appears', () => {
    const found = palettes(JSON.parse(readFileSync(OPENAPI_PATH, 'utf8')));

    expect(found.length).toBeGreaterThan(0);
    for (const palette of found) expect(palette).toEqual([...ENUM_COLORS]);
  });
});
