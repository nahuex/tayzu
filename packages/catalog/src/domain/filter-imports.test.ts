/**
 * Unit test for task 2.9 of openspec/changes/archive/2026-12-23-005-search-and-query (design D6):
 * `./filter.ts` "imports nothing of the server, so the app uses it too through
 * `@tayzu/catalog/filter`". It reaches relative modules only: no package, no
 * `node:` module and no Node global, in itself or in any module it reaches.
 * Type-only imports count, as in `../api/contract-definition-imports.test.ts`.
 */
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  nodeGlobalsOf,
  PACKAGE_DIR,
  readPackageExports,
  resolveSelfReference,
  walkImports,
} from '../__fixtures__/import-walk.js';

const DOMAIN_DIR = join(PACKAGE_DIR, 'src', 'domain');
const FILTER_PATH = join(DOMAIN_DIR, 'filter.ts');

describe('the guard itself (controls, so the tests below are never vacuous)', () => {
  it('finds the Buffer of pagination.ts and the package that blueprint-definition.ts reaches', () => {
    expect(nodeGlobalsOf(join(DOMAIN_DIR, 'pagination.ts'))).toEqual(['Buffer']);
    const { external } = walkImports(join(DOMAIN_DIR, 'blueprint-definition.ts'));
    expect(external.map((site) => site.specifier)).toContain('re2js');
  });
});

describe('browser-safe filter module (005 task 2.9, design D6)', () => {
  it('imports relative modules only, directly and transitively', () => {
    expect(walkImports(FILTER_PATH).external).toEqual([]);
  });

  it('names no Node global, in itself or in any module it reaches', () => {
    const offenders = walkImports(FILTER_PATH)
      .visited.map((file) => ({ file, globals: nodeGlobalsOf(join(PACKAGE_DIR, file)) }))
      .filter(({ globals }) => globals.length > 0);
    expect(offenders).toEqual([]);
  });

  it('is the target of the "./filter" entry of package.json exports', () => {
    expect(readPackageExports()['./filter']).toBe('./src/domain/filter.ts');
  });

  it('resolves @tayzu/catalog/filter to that module', () => {
    expect(resolveSelfReference('@tayzu/catalog/filter')).toBe(FILTER_PATH);
  });
});
