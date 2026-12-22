import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * `050` task 3.9 (design D1, Resolved decision Q26): the ACS adapter, its tests, its exports and
 * the `@azure/communication-email` SDK are gone. `@azure/identity` stays a dependency of
 * `apps/api` only for the orphan-marker check's managed identity (`046` design D19), so that job
 * is the one file that still imports it.
 *
 * The scan reads every TypeScript or JavaScript source under `packages/auth` and `apps/api`
 * (dependencies and build output aside) and matches static imports, re-exports, dynamic imports
 * and `require` calls of a module specifier. A `vi.mock` of a module is not an import. The
 * `@azure/identity` scan covers production sources only (no `*.test.ts`, `*.int.test.ts` or
 * `__fixtures__/`), because tests mock that module to prove no credential is built; the ACS SDK
 * scan covers tests too.
 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const SCANNED_ROOTS = ['packages/auth', 'apps/api'] as const;
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'coverage', '.turbo']);
const SOURCE_FILE = /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/;
const TEST_FILE = /\.test\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/;
const FIXTURE_DIRECTORY = '__fixtures__';

const ACS_SDK = ['@azure', 'communication-email'].join('/');
const AZURE_IDENTITY = ['@azure', 'identity'].join('/');
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** Matches an import of `specifier` or of one of its subpaths. */
function importPattern(specifier: string): RegExp {
  const quoted = `['"\`]${escapeRegExp(specifier)}(?:/[^'"\`]*)?['"\`]`;
  return new RegExp(
    String.raw`(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)` + quoted,
    'm',
  );
}

function sourceFiles(directory: string, productionOnly = false): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const skipped =
        SKIPPED_DIRECTORIES.has(entry.name) || (productionOnly && entry.name === FIXTURE_DIRECTORY);
      if (!skipped) {
        files.push(...sourceFiles(join(directory, entry.name), productionOnly));
      }
    } else if (
      entry.isFile() &&
      SOURCE_FILE.test(entry.name) &&
      !(productionOnly && TEST_FILE.test(entry.name))
    ) {
      files.push(join(directory, entry.name));
    }
  }
  return files;
}

/** Repository-relative, `/`-separated paths of the scanned files that import `specifier`. */
function filesImporting(specifier: string, productionOnly = false): string[] {
  const pattern = importPattern(specifier);
  return SCANNED_ROOTS.flatMap((root) => sourceFiles(join(REPO_ROOT, root), productionOnly))
    .filter((file) => pattern.test(readFileSync(file, 'utf8')))
    .map((file) => relative(REPO_ROOT, file).split(sep).join('/'))
    .sort();
}

function declaredDependencies(root: string): string[] {
  const manifest = JSON.parse(
    readFileSync(join(REPO_ROOT, root, 'package.json'), 'utf8'),
  ) as Record<string, unknown>;
  return DEPENDENCY_FIELDS.flatMap((field) => {
    const block = manifest[field];
    return typeof block === 'object' && block !== null ? Object.keys(block) : [];
  });
}

describe('050 task 3.9: no ACS SDK remains (design D1, Q26)', () => {
  it('the scan sees the sources it claims to scan', () => {
    const scanned = SCANNED_ROOTS.flatMap((root) => sourceFiles(join(REPO_ROOT, root))).map(
      (file) => relative(REPO_ROOT, file).split(sep).join('/'),
    );

    expect(scanned).toContain('packages/auth/src/index.ts');
    expect(scanned).toContain('apps/api/scripts/orphan-marker-check-job.ts');
    expect(scanned).toContain('apps/api/src/scripts-smoke.test.ts');
    const production = SCANNED_ROOTS.flatMap((root) =>
      sourceFiles(join(REPO_ROOT, root), true),
    ).map((file) => relative(REPO_ROOT, file).split(sep).join('/'));
    expect(production).toContain('apps/api/scripts/orphan-marker-check-job.ts');
    expect(production).not.toContain('apps/api/src/scripts-smoke.test.ts');
    expect(production.some((file) => file.includes('/__fixtures__/'))).toBe(false);
    expect(importPattern(AZURE_IDENTITY).test(`import { X } from '${AZURE_IDENTITY}';`)).toBe(true);
    expect(importPattern(ACS_SDK).test(`const m = await import('${ACS_SDK}');`)).toBe(true);
  });

  it('no file under packages/auth or apps/api imports @azure/communication-email, neither package declares it, and only orphan-marker-check-job.ts imports @azure/identity', () => {
    expect(filesImporting(ACS_SDK)).toEqual([]);

    for (const root of SCANNED_ROOTS) {
      expect(declaredDependencies(root), `${root}/package.json`).not.toContain(ACS_SDK);
    }

    expect(filesImporting(AZURE_IDENTITY, true)).toEqual([
      'apps/api/scripts/orphan-marker-check-job.ts',
    ]);
  });
});
