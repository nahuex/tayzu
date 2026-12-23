/**
 * `046` task 11.1 (design D13, N17; Resolved decision Q110, open to Checkpoint 2):
 * the committed DAST exclusion list, `scripts/ci/dast-exclusions.json`, holds
 * only the operations that cannot be targeted safely, each with its reason and
 * the test that covers it instead.
 *
 * Spec `identity-lifecycle-and-org-admin`, scenario "Destructive operations are
 * excluded with a reason": WHEN the exclusions list is read, THEN every excluded
 * identity operation has a reason and names the test that covers it, and the
 * scan sends no request to it.
 *
 * Contract (Q110): every entry is `{ document, method, path, reason, coveredBy }`;
 * `document` is the base name of `openapi/<document>.openapi.json`, `coveredBy`
 * the repo-relative path of an existing test file. The operations of
 * `/v1/users/{user}/...` can be sent to the seeded target user, so none is
 * excluded. `{credential}` and `{invitation}` operations, `DELETE
 * /v1/service-accounts/{user}` and `DELETE /v1/organization` may be excluded if
 * untargetable; this file does not require that they are.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const EXCLUSIONS_PATH = join(repoRoot, 'scripts', 'ci', 'dast-exclusions.json');
const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);

type OpenApiDocument = { paths: Record<string, Record<string, unknown>> };
type RawExclusion = Record<string, unknown>;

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

function documentPath(name: string): string {
  return join(repoRoot, 'openapi', `${name}.openapi.json`);
}

function readDocument(name: string): OpenApiDocument {
  return JSON.parse(readFileSync(documentPath(name), 'utf8')) as OpenApiDocument;
}

function operationKeys(document: OpenApiDocument): string[] {
  return Object.entries(document.paths).flatMap(([path, item]) =>
    Object.keys(item)
      .filter((key) => HTTP_METHODS.has(key.toLowerCase()))
      .map((method) => `${method.toUpperCase()} ${path}`),
  );
}

function rawExclusions(): RawExclusion[] {
  const parsed = JSON.parse(readFileSync(EXCLUSIONS_PATH, 'utf8')) as Record<string, unknown>;
  const list = parsed['exclusions'];
  expect(Array.isArray(list), 'the list has an "exclusions" array').toBe(true);
  return list as RawExclusion[];
}

function label(entry: RawExclusion): string {
  return `${String(entry['document'])}: ${String(entry['method'])} ${String(entry['path'])}`;
}

function identityExclusions(): RawExclusion[] {
  return rawExclusions().filter((entry) => entry['document'] === 'identity');
}

describe('Destructive operations are excluded with a reason (046 task 11.1, design D13)', () => {
  it('every entry names a committed document: catalog, identity or integrations', () => {
    const entries = rawExclusions();
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(['catalog', 'identity', 'integrations'], label(entry)).toContain(entry['document']);
      expect(existsSync(documentPath(String(entry['document']))), label(entry)).toBe(true);
    }
  });

  it('the identity document has exclusions, and DELETE /v1/organization is one of them', () => {
    const keys = identityExclusions().map(
      (entry) => `${String(entry['method'])} ${String(entry['path'])}`,
    );
    expect(keys).toContain('DELETE /v1/organization');
  });

  it('every identity exclusion matches an operation of openapi/identity.openapi.json', () => {
    const operations = new Set(operationKeys(readDocument('identity')));
    const entries = identityExclusions();
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(
        operations.has(`${String(entry['method'])} ${String(entry['path'])}`),
        label(entry),
      ).toBe(true);
    }
  });

  it('every entry matches an operation of its own document', () => {
    for (const entry of rawExclusions()) {
      const operations = new Set(operationKeys(readDocument(String(entry['document']))));
      expect(
        operations.has(`${String(entry['method'])} ${String(entry['path'])}`),
        label(entry),
      ).toBe(true);
    }
  });

  it('every identity exclusion has a non-blank reason', () => {
    const entries = identityExclusions();
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(typeof entry['reason'], label(entry)).toBe('string');
      expect(String(entry['reason']).trim(), label(entry)).not.toBe('');
    }
  });

  it('every identity exclusion names, as coveredBy, a repo-relative test file that exists', () => {
    const entries = identityExclusions();
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      const coveredBy = entry['coveredBy'];
      expect(typeof coveredBy, label(entry)).toBe('string');
      const path = String(coveredBy);
      expect(path.trim(), label(entry)).not.toBe('');
      expect(isAbsolute(path), label(entry)).toBe(false);
      expect(normalize(path).startsWith('..'), label(entry)).toBe(false);
      expect(path, label(entry)).toMatch(/\.test\.ts$/);
      const onDisk = join(repoRoot, path);
      expect(existsSync(onDisk), `${label(entry)} -> ${path}`).toBe(true);
      expect(statSync(onDisk).isFile(), `${label(entry)} -> ${path}`).toBe(true);
    }
  });

  it('no operation that can be sent to the target user (/v1/users/{user}/...) is excluded', () => {
    const targetable = operationKeys(readDocument('identity')).filter((key) =>
      key.split(' ')[1]?.startsWith('/v1/users/{user}/'),
    );
    // status, mfa/reset and both sso-account operations: the case is not vacuous.
    expect(targetable).toEqual(
      expect.arrayContaining([
        'PUT /v1/users/{user}/status',
        'POST /v1/users/{user}/mfa/reset',
        'POST /v1/users/{user}/sso-account',
        'DELETE /v1/users/{user}/sso-account',
      ]),
    );

    for (const entry of rawExclusions()) {
      expect(String(entry['path']).startsWith('/v1/users/{user}/'), label(entry)).toBe(false);
    }
  });

  it('the scan sends no request to an excluded identity operation: the converted document drops each one and keeps the rest', async () => {
    const { excludeOperations, readDastExclusions } = await loadDastOpenApi();
    const exclusions = readDastExclusions(EXCLUSIONS_PATH).filter(
      (entry) => entry.document === 'identity',
    );
    expect(exclusions.length).toBeGreaterThan(0);
    const excluded = new Set(exclusions.map((entry) => `${entry.method} ${entry.path}`));

    const identity = readDocument('identity');
    const converted = excludeOperations(identity, exclusions) as unknown as OpenApiDocument;
    const expected = operationKeys(identity).filter((key) => !excluded.has(key));

    expect(operationKeys(converted).sort()).toEqual(expected.sort());
  });
});

/**
 * `004` task 7.7 (design D9): the scanned stack has no GitHub App, and the scan never calls GitHub, so
 * the two operations of the connection cannot succeed there. The webhook needs a signature; it is a
 * plain route in no OpenAPI document, so the scan never sends it.
 */
describe('The integrations that need GitHub are excluded with a reason (004 task 7.7)', () => {
  const entries = () => rawExclusions().filter((entry) => entry['document'] === 'integrations');

  it('the two operations of the connection are excluded, with a reason and the test that covers them', () => {
    const byKey = new Map(
      entries().map((entry) => [`${String(entry['method'])} ${String(entry['path'])}`, entry]),
    );
    for (const key of [
      'POST /v1/integrations/github/connection',
      'POST /v1/integrations/github/connection/finish',
    ]) {
      const entry = byKey.get(key);
      expect(entry, key).toBeDefined();
      expect(String(entry?.['reason']).trim(), key).not.toBe('');
      const coveredBy = String(entry?.['coveredBy']);
      expect(coveredBy, key).toMatch(/\.test\.ts$/);
      expect(existsSync(join(repoRoot, coveredBy)), `${key} -> ${coveredBy}`).toBe(true);
    }
  });

  it('the list of integrations is scanned', () => {
    expect(operationKeys(readDocument('integrations'))).toContain('GET /v1/integrations');
    expect(entries().map((entry) => entry['path'])).not.toContain('/v1/integrations');
  });

  it('the webhook is in no document', () => {
    for (const name of ['catalog', 'identity', 'integrations']) {
      expect(Object.keys(readDocument(name).paths), name).not.toContain(
        '/v1/integrations/github/webhook',
      );
    }
  });
});
