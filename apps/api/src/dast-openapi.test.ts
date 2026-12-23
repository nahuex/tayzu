/**
 * `046` task 11.1 (design D13, N17; Resolved decision Q110, open to Checkpoint 2):
 * the DAST converter `scripts/ci/dast-openapi.ts` writes the identity document
 * so that every operation that takes a user is sent to the seeded target user,
 * never the scanning admin, and an exclusion that matches no operation fails
 * the conversion instead of being skipped.
 *
 * Spec `identity-lifecycle-and-org-admin`, scenario "Targeted operations hit the
 * seeded user": WHEN the identity API scan runs, THEN every operation with a user
 * path parameter is sent with the seeded target user (the scanning principal
 * staying active and enrolled is checked by the `dast.sh` run of task 11.3).
 *
 * ## Contract (Q110)
 *
 * `scripts/ci/dast-exclusions.json` is one list for both documents:
 *
 * ```json
 * { "exclusions": [{ "document": "identity", "method": "DELETE", "path": "/v1/organization",
 *                    "reason": "...", "coveredBy": "apps/api/src/some.int.test.ts" }] }
 * ```
 *
 * `document` is the base name of `openapi/<document>.openapi.json` (`catalog` or
 * `identity`); `coveredBy` is the repo-relative path of the test file that covers
 * the operation instead. Both are required.
 *
 * ```sh
 * ZAP_TARGET_USER_ID=<id> tsx scripts/ci/dast-openapi.ts <exclusions.json> <dir>/<document>.openapi.json <output>
 * ```
 *
 * - The converter applies only the entries whose `document` is the input file's
 *   base name (`identity` for `.../identity.openapi.json`), and exits non-zero
 *   with a fixed `DAST ...` message, writing no output, when one of those
 *   entries matches no operation of the document.
 * - It sets `example` of every `{user}` path parameter (operation or path-item
 *   level) of the converted document to `ZAP_TARGET_USER_ID`. A document with a
 *   `{user}` path parameter and no (or a blank) `ZAP_TARGET_USER_ID` fails closed
 *   with a `DAST ...` message. A document without one (the catalog) needs none.
 * - `047` (design SEC12, task 14.3): the same for every `{view}` path parameter, from
 *   `ZAP_TARGET_VIEW_ID`, the id of the shared view the seed creates. Only the catalog
 *   document has one, so only its conversion needs the id.
 * - `excludeOperations(document, exclusions)` throws a `DAST ...` error when an
 *   entry it is given matches no operation of `document`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const CONVERTER = join(repoRoot, 'scripts', 'ci', 'dast-openapi.ts');
const EXCLUSIONS_PATH = join(repoRoot, 'scripts', 'ci', 'dast-exclusions.json');
const IDENTITY_PATH = join(repoRoot, 'openapi', 'identity.openapi.json');
const CATALOG_PATH = join(repoRoot, 'openapi', 'catalog.openapi.json');
const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);

/** A seeded target user id, distinctive so a stray copy is easy to spot. */
const TARGET_USER_ID = 'zapTargetUser0000000000000000001';
const TARGET_VIEW_ID = '0198c5a2-6f1e-7c3b-9d4a-2b7e5f8a1c60';

type Parameter = Record<string, unknown>;
type Operation = Record<string, unknown> & { parameters?: Parameter[] };
type PathItem = Record<string, unknown> & { parameters?: Parameter[] };
type OpenApiDocument = { paths: Record<string, PathItem> };

interface DastExclusion {
  readonly document: string;
  readonly method: string;
  readonly path: string;
  readonly reason: string;
  readonly coveredBy: string;
}

interface DastOpenApiModule {
  readonly readDastExclusions: (path: string) => readonly DastExclusion[];
  readonly excludeOperations: (
    document: unknown,
    exclusions: readonly DastExclusion[],
  ) => Record<string, unknown>;
}

const loadDastOpenApi = async (): Promise<DastOpenApiModule> =>
  (await import('../../../scripts/ci/dast-openapi.js')) satisfies DastOpenApiModule;

function readJson(path: string): OpenApiDocument {
  return JSON.parse(readFileSync(path, 'utf8')) as OpenApiDocument;
}

function scratchDir(): string {
  return mkdtempSync(join(tmpdir(), 'dast-openapi-'));
}

/** `METHOD /path` for every operation of a document. */
function operationKeys(document: OpenApiDocument): string[] {
  return Object.entries(document.paths).flatMap(([path, item]) =>
    Object.keys(item)
      .filter((key) => HTTP_METHODS.has(key.toLowerCase()))
      .map((method) => `${method.toUpperCase()} ${path}`),
  );
}

/** Every path parameter called `name` of the document, operation and path-item level, labelled. */
function pathParametersNamed(
  document: OpenApiDocument,
  name: string,
): { label: string; parameter: Parameter }[] {
  const found: { label: string; parameter: Parameter }[] = [];
  for (const [path, item] of Object.entries(document.paths)) {
    for (const parameter of item.parameters ?? []) {
      if (parameter['in'] === 'path' && parameter['name'] === name) {
        found.push({ label: `${path} (path item)`, parameter });
      }
    }
    for (const [method, value] of Object.entries(item)) {
      if (!HTTP_METHODS.has(method.toLowerCase())) continue;
      for (const parameter of (value as Operation).parameters ?? []) {
        if (parameter['in'] === 'path' && parameter['name'] === name) {
          found.push({ label: `${method.toUpperCase()} ${path}`, parameter });
        }
      }
    }
  }
  return found;
}

const userPathParameters = (document: OpenApiDocument) => pathParametersNamed(document, 'user');

/** Runs the converter from source, the way `dast.sh` does, with a controlled environment. */
function convert(
  exclusionsPath: string,
  inputPath: string,
  outputPath: string,
  targetUserId: string | undefined,
  targetViewId?: string,
): { status: number | null; stdout: string; stderr: string } {
  const env: Record<string, string> = { PATH: process.env['PATH'] ?? '' };
  if (targetUserId !== undefined) env['ZAP_TARGET_USER_ID'] = targetUserId;
  if (targetViewId !== undefined) env['ZAP_TARGET_VIEW_ID'] = targetViewId;
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', CONVERTER, exclusionsPath, inputPath, outputPath],
    { cwd: repoRoot, env, encoding: 'utf8', timeout: 30_000 },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** A copy of a committed document, under its own base name, in a scratch directory. */
function scratchCopy(source: string, baseName: string, dir: string): string {
  const target = join(dir, baseName);
  writeFileSync(target, readFileSync(source, 'utf8'));
  return target;
}

function writeExclusions(dir: string, entries: readonly Record<string, unknown>[]): string {
  const path = join(dir, 'exclusions.json');
  writeFileSync(path, JSON.stringify({ exclusions: entries }));
  return path;
}

const COVERED_BY = 'apps/api/src/dast-openapi.test.ts';

describe('Targeted operations hit the seeded user (046 task 11.1, design D13)', () => {
  it('every {user} path parameter of the converted identity document carries the seeded target user as its example', () => {
    const identity = readJson(IDENTITY_PATH);
    // The committed document has user-targeted operations, so the case is not vacuous.
    expect(userPathParameters(identity).length).toBeGreaterThan(0);

    const dir = scratchDir();
    const output = join(dir, 'out.openapi.json');
    const result = convert(EXCLUSIONS_PATH, IDENTITY_PATH, output, TARGET_USER_ID);

    expect(result.status, result.stderr).toBe(0);
    const converted = readJson(output);
    const parameters = userPathParameters(converted);
    expect(parameters.length).toBeGreaterThan(0);
    for (const { label, parameter } of parameters) {
      expect(parameter['example'], label).toBe(TARGET_USER_ID);
    }

    // The operations a target user can receive are still in the converted document.
    const operations = operationKeys(converted);
    for (const key of [
      'PUT /v1/users/{user}/status',
      'POST /v1/users/{user}/mfa/reset',
      'POST /v1/users/{user}/sso-account',
      'DELETE /v1/users/{user}/sso-account',
    ]) {
      expect(operations, key).toContain(key);
    }
  });

  it('a {user} parameter declared on the path item also carries the target user', () => {
    const dir = scratchDir();
    const input = join(dir, 'identity.openapi.json');
    writeFileSync(
      input,
      JSON.stringify({
        openapi: '3.1.1',
        info: { title: 'scratch', version: '0' },
        paths: {
          '/v1/users/{user}/status': {
            parameters: [{ in: 'path', name: 'user', required: true }],
            put: { operationId: 'scratch.status' },
          },
        },
      }),
    );
    const output = join(dir, 'out.openapi.json');
    const result = convert(writeExclusions(dir, []), input, output, TARGET_USER_ID);

    expect(result.status, result.stderr).toBe(0);
    const parameters = userPathParameters(readJson(output));
    expect(parameters.length).toBe(1);
    expect(parameters[0]?.parameter['example']).toBe(TARGET_USER_ID);
  });

  it('the identity conversion fails closed, with a DAST message and no output, without a target user id', () => {
    for (const targetUserId of [undefined, '', '   ']) {
      const dir = scratchDir();
      const output = join(dir, 'out.openapi.json');
      const result = convert(EXCLUSIONS_PATH, IDENTITY_PATH, output, targetUserId);

      expect(result.status, String(targetUserId)).not.toBe(0);
      expect(result.stderr.trim()).toMatch(/^DAST /);
      expect(existsSync(output)).toBe(false);
    }
  });

  it('the catalog conversion needs no target user id and is not failed by an identity exclusion', () => {
    const catalog = readJson(CATALOG_PATH);
    expect(userPathParameters(catalog)).toEqual([]);

    const dir = scratchDir();
    const input = scratchCopy(CATALOG_PATH, 'catalog.openapi.json', dir);
    const exclusions = writeExclusions(dir, [
      {
        document: 'identity',
        method: 'DELETE',
        path: '/v1/organization',
        reason: 'Destructive.',
        coveredBy: COVERED_BY,
      },
    ]);
    const output = join(dir, 'out.openapi.json');
    const result = convert(exclusions, input, output, undefined, TARGET_VIEW_ID);

    expect(result.status, result.stderr).toBe(0);
    expect(operationKeys(readJson(output)).sort()).toEqual(operationKeys(catalog).sort());
  });
});

describe('The operations of a saved view hit the seeded view (047 task 14.3, design SEC12)', () => {
  it('every {view} path parameter of the converted catalog document carries the seeded view as its example', () => {
    const declared = pathParametersNamed(readJson(CATALOG_PATH), 'view').map(({ label }) => label);
    expect(declared.sort()).toEqual([
      'DELETE /v1/views/{view}',
      'GET /v1/views/{view}',
      'PUT /v1/views/{view}',
    ]);

    const output = join(scratchDir(), 'catalog.openapi.json');
    const result = convert(EXCLUSIONS_PATH, CATALOG_PATH, output, undefined, TARGET_VIEW_ID);

    expect(result.status, result.stderr).toBe(0);
    const converted = pathParametersNamed(readJson(output), 'view');
    expect(converted.map(({ label }) => label).sort()).toEqual(declared);
    for (const { label, parameter } of converted) {
      expect(parameter['example'], label).toBe(TARGET_VIEW_ID);
    }
    for (const { label, parameter } of pathParametersNamed(readJson(output), 'blueprint')) {
      expect(parameter['example'], label).toBeUndefined();
    }
  });

  it('the catalog conversion fails closed, with a DAST message and no output, without a view id', () => {
    for (const targetViewId of [undefined, '', '   ']) {
      const output = join(scratchDir(), 'catalog.openapi.json');
      // The id of the target user does not stand in for it.
      const result = convert(EXCLUSIONS_PATH, CATALOG_PATH, output, TARGET_USER_ID, targetViewId);

      expect(result.status, String(targetViewId)).not.toBe(0);
      expect(result.stderr.trim()).toMatch(/^DAST /);
      expect(existsSync(output)).toBe(false);
    }
  });
});

describe('An exclusion that matches no operation fails the conversion (046 task 11.1, design D13)', () => {
  it('the converter exits non-zero with a fixed DAST message, and writes nothing, on an identity entry that matches no identity operation', () => {
    const dir = scratchDir();
    const input = scratchCopy(IDENTITY_PATH, 'identity.openapi.json', dir);
    const exclusions = writeExclusions(dir, [
      {
        document: 'identity',
        method: 'DELETE',
        path: '/v1/organization',
        reason: 'Destructive.',
        coveredBy: COVERED_BY,
      },
      {
        document: 'identity',
        method: 'POST',
        path: '/v1/no-such-operation',
        reason: 'reason-text-MARKER-3c1d',
        coveredBy: COVERED_BY,
      },
    ]);
    const output = join(dir, 'out.openapi.json');
    const result = convert(exclusions, input, output, TARGET_USER_ID);

    expect(result.status).not.toBe(0);
    expect(result.stderr.trim()).toMatch(/^DAST /);
    // The list itself is well-formed: the failure is the unmatched entry.
    expect(result.stderr).not.toContain('DAST exclusion list is malformed');
    // The fixed message never quotes the list.
    expect(result.stderr).not.toContain('reason-text-MARKER-3c1d');
    expect(existsSync(output)).toBe(false);
  });

  it('an entry with the right path but a method the path does not have also fails', () => {
    const dir = scratchDir();
    const input = scratchCopy(IDENTITY_PATH, 'identity.openapi.json', dir);
    const exclusions = writeExclusions(dir, [
      {
        document: 'identity',
        method: 'PATCH',
        path: '/v1/organization',
        reason: 'Destructive.',
        coveredBy: COVERED_BY,
      },
    ]);
    const output = join(dir, 'out.openapi.json');
    const result = convert(exclusions, input, output, TARGET_USER_ID);

    expect(result.status).not.toBe(0);
    expect(result.stderr.trim()).toMatch(/^DAST /);
    expect(result.stderr).not.toContain('DAST exclusion list is malformed');
    expect(existsSync(output)).toBe(false);
  });

  it('only the entries of the converted document apply: a catalog entry neither removes nor fails an identity operation', () => {
    const dir = scratchDir();
    const input = scratchCopy(IDENTITY_PATH, 'identity.openapi.json', dir);
    const exclusions = writeExclusions(dir, [
      {
        // An identity operation, filed under the catalog document.
        document: 'catalog',
        method: 'DELETE',
        path: '/v1/organization',
        reason: 'Destructive.',
        coveredBy: COVERED_BY,
      },
    ]);
    const output = join(dir, 'out.openapi.json');
    const result = convert(exclusions, input, output, TARGET_USER_ID);

    expect(result.status, result.stderr).toBe(0);
    expect(operationKeys(readJson(output))).toContain('DELETE /v1/organization');

    // The same entry, converting the catalog document, matches nothing there: it fails.
    const catalogInput = scratchCopy(CATALOG_PATH, 'catalog.openapi.json', dir);
    const catalogOutput = join(dir, 'catalog-out.openapi.json');
    const catalogResult = convert(
      exclusions,
      catalogInput,
      catalogOutput,
      undefined,
      TARGET_VIEW_ID,
    );
    expect(catalogResult.status).not.toBe(0);
    expect(catalogResult.stderr.trim()).toMatch(/^DAST /);
    expect(catalogResult.stderr).not.toContain('DAST exclusion list is malformed');
    expect(existsSync(catalogOutput)).toBe(false);
  });

  it('excludeOperations throws a DAST error on an entry that matches no operation, instead of skipping it', async () => {
    const { excludeOperations } = await loadDastOpenApi();
    const identity = readJson(IDENTITY_PATH);
    const entry: DastExclusion = {
      document: 'identity',
      method: 'POST',
      path: '/v1/no-such-operation',
      reason: 'Destructive.',
      coveredBy: COVERED_BY,
    };

    expect(() => excludeOperations(identity, [entry])).toThrow(/^DAST /);
  });
});

describe('The exclusion list names its document and its covering test (046 task 11.1, Q110)', () => {
  it('readDastExclusions returns the document and coveredBy of each entry', async () => {
    const { readDastExclusions } = await loadDastOpenApi();
    const dir = scratchDir();
    const entry = {
      document: 'identity',
      method: 'DELETE',
      path: '/v1/organization',
      reason: 'Destructive.',
      coveredBy: COVERED_BY,
    };

    expect(readDastExclusions(writeExclusions(dir, [entry]))).toEqual([entry]);
  });

  it('readDastExclusions fails closed on an entry without a document or a covering test', async () => {
    const { readDastExclusions } = await loadDastOpenApi();
    const complete = {
      document: 'identity',
      method: 'DELETE',
      path: '/v1/organization',
      reason: 'Destructive.',
      coveredBy: COVERED_BY,
    };
    // The complete entry is accepted, so each refusal below is the field's.
    expect(readDastExclusions(writeExclusions(scratchDir(), [complete]))).toHaveLength(1);
    const broken: Record<string, unknown>[] = [
      { ...complete, document: undefined },
      { ...complete, document: '' },
      { ...complete, document: '../identity' },
      { ...complete, coveredBy: undefined },
      { ...complete, coveredBy: '   ' },
    ];
    for (const entry of broken) {
      const dir = scratchDir();
      expect(
        () => readDastExclusions(writeExclusions(dir, [JSON.parse(JSON.stringify(entry))])),
        JSON.stringify(entry),
      ).toThrow(/^DAST /);
    }
  });
});
