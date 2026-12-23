/**
 * Unit test for task 2.7 of openspec/changes/archive/2026-11-27-003-catalog-ui-core (design D4,
 * "A browser-safe contract module"): `catalogContract` and its Zod schemas
 * live in `./contract-definition.ts`, which imports only `@orpc/contract` and
 * `zod`; `./contract.ts` re-exports it and keeps the document generation and
 * drift check; `package.json` gains `"./contract":
 * "./src/api/contract-definition.ts"`.
 *
 * The import walk (`../__fixtures__/import-walk.ts`) reads source text with the TypeScript compiler API, so it
 * sees every static `import`, `import type`, `export ... from`, `import x =
 * require(...)`, `import(...)` and `require(...)` of the module and of every
 * relative module it reaches, transitively. Type-only imports count too: the
 * web app typechecks this module without Node types (design D2), so a
 * type-only `node:` import breaks it just as a value import would.
 *
 * Red phase: `./contract-definition.ts` and the `"./contract"` export do not
 * exist yet.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  packageNameOf,
  PACKAGE_DIR,
  readPackageExports,
  resolveSelfReference,
  walkImports,
} from '../__fixtures__/import-walk.js';
import { catalogContract as reExportedCatalogContract } from './contract.js';

const API_DIR = join(PACKAGE_DIR, 'src', 'api');
const CONTRACT_DEFINITION_PATH = join(API_DIR, 'contract-definition.ts');

/** The only packages the browser-safe module may reach (design D4). */
const ALLOWED_PACKAGES: readonly string[] = ['@orpc/contract', 'zod'];

describe('the import walk itself (controls, so the guard below is never vacuous)', () => {
  it('finds the node: imports and the server-only packages of contract.ts', () => {
    const { external } = walkImports(join(API_DIR, 'contract.ts'));
    const specifiers = external.map((site) => site.specifier);
    expect(specifiers).toContain('node:fs/promises');
    expect(specifiers).toContain('@orpc/openapi');
  });

  it('resolves the package self-reference @tayzu/catalog through package.json exports', () => {
    expect(resolveSelfReference('@tayzu/catalog')).toBe(join(PACKAGE_DIR, 'src', 'index.ts'));
  });
});

describe('browser-safe catalog contract module (003 task 2.7, design D4)', () => {
  it('exists at packages/catalog/src/api/contract-definition.ts', () => {
    expect(existsSync(CONTRACT_DEFINITION_PATH)).toBe(true);
  });

  it('imports no node: specifier, directly or through any relative import', () => {
    const { external } = walkImports(CONTRACT_DEFINITION_PATH);
    const nodeImports = external.filter(
      (site) => site.specifier !== null && site.specifier.startsWith('node:'),
    );
    expect(nodeImports).toEqual([]);
  });

  it('imports no package other than @orpc/contract and zod, directly or transitively', () => {
    const { external } = walkImports(CONTRACT_DEFINITION_PATH);
    const disallowed = external.filter(
      (site) =>
        site.specifier === null || !ALLOWED_PACKAGES.includes(packageNameOf(site.specifier)),
    );
    expect(disallowed).toEqual([]);
  });

  it('never reaches the Node-only contract.ts through a relative import', () => {
    const { visited } = walkImports(CONTRACT_DEFINITION_PATH);
    expect(visited).not.toContain(join('src', 'api', 'contract.ts'));
  });

  it('is the target of the "./contract" entry of package.json exports', () => {
    expect(readPackageExports()['./contract']).toBe('./src/api/contract-definition.ts');
  });

  it('resolves @tayzu/catalog/contract to that module through package.json exports', () => {
    expect(resolveSelfReference('@tayzu/catalog/contract')).toBe(CONTRACT_DEFINITION_PATH);
  });

  it('exports catalogContract, and contract.ts re-exports the same object', async () => {
    const definition: Record<string, unknown> = await import('./contract-definition.js');
    expect(definition.catalogContract).toBeDefined();
    expect(reExportedCatalogContract).toBe(definition.catalogContract);
  });
});
