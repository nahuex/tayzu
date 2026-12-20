/**
 * `046` tasks 11.1 to 11.3, extended by Resolved decision Q111 (amends D13 and Q110):
 * the identity API scan sends a valid JSON body to every identity operation that
 * needs one, taken from a committed file of example bodies, so no operation
 * answers 400 for a missing body and fails the coverage check of D13.
 *
 * ## Contract (Q111)
 *
 * `scripts/ci/dast-identity-bodies.json`:
 *
 * ```json
 * { "bodies": [{ "method": "PUT", "path": "/v1/users/{user}/status", "body": { "status": "Active" } }] }
 * ```
 *
 * - `method` is an upper-case HTTP method, `path` the OpenAPI path template exactly
 *   as `openapi/identity.openapi.json` writes it, `body` a JSON object; no other key.
 * - One entry for every identity operation that is not in `dast-exclusions.json`
 *   and whose router input schema declares a `body` section, and no other entry.
 * - Every body is accepted by the router's own input parser for its operation.
 *   The router exports its input schemas as `IDENTITY_INPUT_SCHEMAS` (the object
 *   `identity-router.ts` calls `SCHEMAS`), and the parser is `parseIdentityInput`
 *   (what the router's `parseDetailedInput` calls once request headers are set aside).
 * - The status example is exactly `{ "status": "Active" }` (Q112, amending Q111):
 *   `zap-seed.ts` leaves the target user Disabled, so the scan's `PUT` re-enables
 *   it (`admin_enable` from `Disabled`, spec `043`) and answers 2xx in any order.
 * - Every email in an example is under `example.test`, and none is the scanning
 *   admin's (`ZAP_SEED_ADMIN_EMAIL`'s default in `zap-seed.ts`).
 * - The published `openapi/identity.openapi.json` keeps its "no request schema"
 *   choice: no operation declares a `requestBody` (only the DAST copy gains one).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { parseIdentityInput } from './identity/parse-input.js';
import { IDENTITY_INPUT_SCHEMAS } from './identity-router.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const BODIES_PATH = join(repoRoot, 'scripts', 'ci', 'dast-identity-bodies.json');
const EXCLUSIONS_PATH = join(repoRoot, 'scripts', 'ci', 'dast-exclusions.json');
const IDENTITY_PATH = join(repoRoot, 'openapi', 'identity.openapi.json');
const ROUTER_PATH = join(repoRoot, 'apps', 'api', 'src', 'identity-router.ts');
const ZAP_SEED_PATH = join(repoRoot, 'scripts', 'ci', 'zap-seed.ts');
const HTTP_METHODS = new Set(['GET', 'PUT', 'POST', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH', 'TRACE']);

/** A path parameter value, the way the converter sends a `{user}` (the seeded target user id). */
const PATH_VALUE = 'zapTargetUser0000000000000000001';

type SchemaKey = keyof typeof IDENTITY_INPUT_SCHEMAS;
type OpenApiDocument = { paths: Record<string, Record<string, unknown>> };

/**
 * The router input schema of every identity operation, keyed `METHOD /path`. A
 * test below checks it against the router source, and another that it names
 * every operation of the published document, so a new or moved route fails here.
 */
const OPERATION_SCHEMAS: Readonly<Record<string, SchemaKey>> = {
  'GET /v1/credentials': 'listCredentials',
  'POST /v1/credentials': 'createCredential',
  'POST /v1/credentials/{credential}/revoke': 'credential',
  'POST /v1/credentials/{credential}/rotate': 'credential',
  'DELETE /v1/organization': 'deleteOrganization',
  'POST /v1/service-accounts': 'createServiceAccount',
  'DELETE /v1/service-accounts/{user}': 'user',
  'POST /v1/users': 'createUser',
  'POST /v1/users/invitations': 'invite',
  'POST /v1/users/invitations/{invitation}/cancel': 'invitation',
  'POST /v1/users/invitations/{invitation}/resend': 'invitation',
  'POST /v1/users/{user}/mfa/reset': 'resetMfa',
  'DELETE /v1/users/{user}/sso-account': 'user',
  'POST /v1/users/{user}/sso-account': 'link',
  'PUT /v1/users/{user}/status': 'setStatus',
};

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function operationKeys(document: OpenApiDocument): string[] {
  return Object.entries(document.paths).flatMap(([path, item]) =>
    Object.keys(item)
      .filter((key) => HTTP_METHODS.has(key.toUpperCase()))
      .map((method) => `${method.toUpperCase()} ${path}`),
  );
}

function excludedIdentityKeys(): Set<string> {
  const list = readJson(EXCLUSIONS_PATH) as { exclusions: Record<string, unknown>[] };
  return new Set(
    list.exclusions
      .filter((entry) => entry['document'] === 'identity')
      .map((entry) => `${String(entry['method'])} ${String(entry['path'])}`),
  );
}

interface BodyEntry {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown>;
}

function rawBodiesFile(): unknown {
  expect(existsSync(BODIES_PATH), 'scripts/ci/dast-identity-bodies.json is committed').toBe(true);
  return readJson(BODIES_PATH);
}

function bodyEntries(): BodyEntry[] {
  const file = rawBodiesFile();
  expect(isPlainObject(file)).toBe(true);
  const entries = (file as { bodies?: unknown }).bodies;
  expect(Array.isArray(entries)).toBe(true);
  return entries as BodyEntry[];
}

/** `{ user: <target>, ... }` for the path parameters of a template. */
function paramsOf(path: string): Record<string, string> {
  return Object.fromEntries(
    [...path.matchAll(/\{([^}]+)\}/g)].map((match) => [String(match[1]), PATH_VALUE]),
  );
}

/** Every string value of a JSON value, at any depth. */
function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  if (isPlainObject(value)) return Object.values(value).flatMap(stringsOf);
  return [];
}

function scanningAdminEmail(): string {
  const source = readFileSync(ZAP_SEED_PATH, 'utf8');
  const match = /'ZAP_SEED_ADMIN_EMAIL',\s*'([^']+)'/.exec(source);
  expect(match, 'zap-seed.ts declares the scanning admin email default').not.toBeNull();
  return String(match?.[1]);
}

describe('The router input schema map of the identity operations (046 Q111)', () => {
  it('names every operation of the published identity document, and no other', () => {
    const document = readJson(IDENTITY_PATH) as OpenApiDocument;
    expect(Object.keys(OPERATION_SCHEMAS).sort()).toEqual(operationKeys(document).sort());
  });

  it('matches the router: the first schema each route parses is the mapped one', () => {
    const source = readFileSync(ROUTER_PATH, 'utf8');
    for (const [key, schema] of Object.entries(OPERATION_SCHEMAS)) {
      const [method, path] = key.split(' ');
      const at = source.indexOf(`identityRoute('${String(method)}', '${String(path)}'`);
      expect(at, `${key} is routed by identity-router.ts`).toBeGreaterThan(-1);
      const first = /SCHEMAS\.(\w+)/.exec(source.slice(at));
      expect(first?.[1], `${key} parses SCHEMAS.${schema}`).toBe(schema);
    }
  });

  it('the router exports its input schemas as IDENTITY_INPUT_SCHEMAS', () => {
    expect(isPlainObject(IDENTITY_INPUT_SCHEMAS)).toBe(true);
    for (const schema of new Set(Object.values(OPERATION_SCHEMAS))) {
      expect(isPlainObject(IDENTITY_INPUT_SCHEMAS[schema]), schema).toBe(true);
    }
  });
});

describe('Identity example bodies for the API scan (046 Q111)', () => {
  it('the file has the strict shape { bodies: [{ method, path, body }] }', () => {
    const file = rawBodiesFile();
    expect(isPlainObject(file)).toBe(true);
    expect(Object.keys(file as object)).toEqual(['bodies']);
    const entries = (file as { bodies: unknown }).bodies;
    expect(Array.isArray(entries)).toBe(true);
    expect((entries as unknown[]).length).toBeGreaterThan(0);
    for (const entry of entries as unknown[]) {
      expect(isPlainObject(entry)).toBe(true);
      expect(Object.keys(entry as object).sort()).toEqual(['body', 'method', 'path']);
      const { method, path, body } = entry as Record<string, unknown>;
      expect(typeof method === 'string' && HTTP_METHODS.has(method), String(method)).toBe(true);
      expect(typeof path === 'string' && path.startsWith('/'), String(path)).toBe(true);
      expect(isPlainObject(body), `${String(method)} ${String(path)} body is an object`).toBe(true);
    }
  });

  it('has exactly one entry for every non-excluded identity operation whose schema takes a body', () => {
    const excluded = excludedIdentityKeys();
    const expected = Object.entries(OPERATION_SCHEMAS)
      .filter(([key]) => !excluded.has(key))
      .filter(([, schema]) => {
        const body = (IDENTITY_INPUT_SCHEMAS[schema] as { body?: Record<string, unknown> }).body;
        return body !== undefined && Object.keys(body).length > 0;
      })
      .map(([key]) => key)
      .sort();
    const keys = bodyEntries().map(({ method, path }) => `${method} ${path}`);
    expect(new Set(keys).size, 'no operation has two entries').toBe(keys.length);
    expect(keys.sort()).toEqual(expected);
    // The 400s of the failed `dast.sh all` run (Q111) are all covered.
    for (const key of [
      'POST /v1/users',
      'POST /v1/users/invitations',
      'POST /v1/credentials',
      'POST /v1/service-accounts',
      'POST /v1/users/{user}/mfa/reset',
      'PUT /v1/users/{user}/status',
      'POST /v1/users/{user}/sso-account',
    ]) {
      expect(keys, key).toContain(key);
    }
  });

  it('every entry matches an operation of the published identity document and none is excluded', () => {
    const document = readJson(IDENTITY_PATH) as OpenApiDocument;
    const operations = new Set(operationKeys(document));
    const excluded = excludedIdentityKeys();
    for (const { method, path } of bodyEntries()) {
      const key = `${method} ${path}`;
      expect(operations.has(key), `${key} is an identity operation`).toBe(true);
      expect(excluded.has(key), `${key} is not excluded`).toBe(false);
    }
  });

  it("every example body is accepted by the router's own input parser for its operation", () => {
    for (const { method, path, body } of bodyEntries()) {
      const key = `${method} ${path}`;
      const schemaKey = OPERATION_SCHEMAS[key];
      expect(schemaKey, `${key} has a router schema`).toBeDefined();
      const schema = IDENTITY_INPUT_SCHEMAS[schemaKey as SchemaKey];
      expect(
        () => parseIdentityInput(schema, { params: paramsOf(path), body }),
        `${key} example is valid input`,
      ).not.toThrow();
    }
  });

  it('the status example re-enables the Disabled-seeded target user: exactly Active (Q112)', () => {
    const status = bodyEntries().find(
      ({ method, path }) => method === 'PUT' && path === '/v1/users/{user}/status',
    );
    expect(status, 'the status operation has an example').toBeDefined();
    expect(status?.body).toEqual({ status: 'Active' });
  });

  it("every email is under example.test and none is the scanning admin's", () => {
    const admin = scanningAdminEmail().toLowerCase();
    const entries = bodyEntries();
    const emails = entries.flatMap(({ body }) => stringsOf(body)).filter((s) => s.includes('@'));
    // The user creation and invitation examples carry an email.
    for (const key of ['POST /v1/users', 'POST /v1/users/invitations']) {
      const entry = entries.find(({ method, path }) => `${method} ${path}` === key);
      expect(typeof entry?.body['email'], `${key} has an email`).toBe('string');
    }
    expect(emails.length).toBeGreaterThan(0);
    for (const email of emails) {
      expect(email).toMatch(/^[^@\s]+@(?:[a-z0-9-]+\.)*example\.test$/i);
      expect(email.toLowerCase()).not.toBe(admin);
    }
  });
});

describe('The published identity contract keeps no request schema (046 Q111)', () => {
  it('no operation of openapi/identity.openapi.json declares a requestBody', () => {
    const document = readJson(IDENTITY_PATH) as OpenApiDocument;
    for (const [path, item] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(item)) {
        if (!HTTP_METHODS.has(method.toUpperCase())) continue;
        expect(
          (operation as Record<string, unknown>)['requestBody'],
          `${method.toUpperCase()} ${path}`,
        ).toBeUndefined();
      }
    }
  });
});
