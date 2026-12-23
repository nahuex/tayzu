/**
 * `046` tasks 11.1 to 11.3, extended by Resolved decision Q111 (amends D13 and Q110):
 * the DAST converter `scripts/ci/dast-openapi.ts` gives ZAP a request body for every
 * identity operation that needs one, and a schema for every path parameter, in the
 * DAST copy only.
 *
 * ## Contract (Q111)
 *
 * ```sh
 * ZAP_TARGET_USER_ID=<id> tsx scripts/ci/dast-openapi.ts <exclusions.json> <input> <output> [<bodies.json>]
 * ```
 *
 * - The 4th argument is optional. `dast.sh` passes `scripts/ci/dast-identity-bodies.json`
 *   for the identity document only (see `dast-script.test.ts`).
 * - Each entry `{ method, path, body }` of the bodies file becomes, in the converted
 *   document, its operation's
 *   `requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' }, example: <body> } } }`:
 *   ZAP's OpenAPI import sends the media type's `example` as the request body, and an
 *   object schema without properties lets the example through unchanged. Operations
 *   without an entry get no `requestBody`.
 * - Entries are matched after the exclusions are applied. An entry that matches no
 *   operation (including an excluded one) fails closed, and so does an entry for an
 *   operation that already declares a `requestBody`: a declared body is never replaced.
 * - A malformed bodies file (unreadable, oversized above 64 KiB, invalid JSON, an
 *   unknown or unsafe key, a method that is not an upper-case HTTP method, a path that
 *   is not a template, a body that is not an object, two entries for one operation)
 *   fails closed. Every failure exits non-zero with a fixed `DAST ...` message that
 *   never echoes the file, and writes no output.
 * - Every path parameter (operation or path-item level) without a `schema` gets
 *   `schema: { type: 'string' }`; an existing schema is kept as is. The input file is
 *   never modified.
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
const BODIES_PATH = join(repoRoot, 'scripts', 'ci', 'dast-identity-bodies.json');
const IDENTITY_PATH = join(repoRoot, 'openapi', 'identity.openapi.json');
const CATALOG_PATH = join(repoRoot, 'openapi', 'catalog.openapi.json');
const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
const TARGET_USER_ID = 'zapTargetUser0000000000000000001';
/** A value that must never reach the converter's error output. */
const LEAK_MARKER = 'leakMarker7f3a9c';

type Parameter = Record<string, unknown>;
type Operation = Record<string, unknown> & { parameters?: Parameter[] };
type PathItem = Record<string, unknown> & { parameters?: Parameter[] };
type OpenApiDocument = { paths: Record<string, PathItem> };
interface BodyEntry {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown>;
}

function readDocument(path: string): OpenApiDocument {
  return JSON.parse(readFileSync(path, 'utf8')) as OpenApiDocument;
}

function readBodies(): BodyEntry[] {
  return (JSON.parse(readFileSync(BODIES_PATH, 'utf8')) as { bodies: BodyEntry[] }).bodies;
}

function scratchDir(): string {
  return mkdtempSync(join(tmpdir(), 'dast-openapi-bodies-'));
}

function scratchCopy(source: string, baseName: string, dir: string): string {
  const target = join(dir, baseName);
  writeFileSync(target, readFileSync(source, 'utf8'));
  return target;
}

function writeFile(dir: string, name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

function writeBodies(dir: string, bodies: readonly Record<string, unknown>[]): string {
  return writeFile(dir, 'bodies.json', JSON.stringify({ bodies }));
}

function emptyExclusions(dir: string): string {
  return writeFile(dir, 'exclusions.json', JSON.stringify({ exclusions: [] }));
}

/** Runs the converter from source, the way `dast.sh` does. */
function convert(
  args: readonly string[],
  targetUserId: string | null = TARGET_USER_ID,
): { status: number | null; stdout: string; stderr: string } {
  const env: Record<string, string> = {
    PATH: process.env['PATH'] ?? '',
    // 047 task 14.3: the conversion of the catalog document needs the seeded view.
    ZAP_TARGET_VIEW_ID: '0198c5a2-6f1e-7c3b-9d4a-2b7e5f8a1c60',
  };
  if (targetUserId !== null) env['ZAP_TARGET_USER_ID'] = targetUserId;
  const result = spawnSync(process.execPath, ['--import', 'tsx', CONVERTER, ...args], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
    timeout: 30_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function operations(document: OpenApiDocument): { key: string; operation: Operation }[] {
  return Object.entries(document.paths).flatMap(([path, item]) =>
    Object.entries(item)
      .filter(([method]) => HTTP_METHODS.has(method.toLowerCase()))
      .map(([method, operation]) => ({
        key: `${method.toUpperCase()} ${path}`,
        operation: operation as Operation,
      })),
  );
}

/** Every path parameter of the document, operation and path-item level, labelled. */
function pathParameters(document: OpenApiDocument): { label: string; parameter: Parameter }[] {
  const found: { label: string; parameter: Parameter }[] = [];
  for (const [path, item] of Object.entries(document.paths)) {
    for (const parameter of item.parameters ?? []) {
      if (parameter['in'] === 'path') {
        found.push({ label: `${path} (path item) {${String(parameter['name'])}}`, parameter });
      }
    }
    for (const { key, operation } of operations({ paths: { [path]: item } })) {
      for (const parameter of operation.parameters ?? []) {
        if (parameter['in'] === 'path') {
          found.push({ label: `${key} {${String(parameter['name'])}}`, parameter });
        }
      }
    }
  }
  return found;
}

function expectFailedClosed(
  result: { status: number | null; stderr: string },
  outputPath: string,
): void {
  expect(result.status).not.toBe(0);
  expect(result.stderr.trim()).toMatch(/^DAST /);
  expect(result.stderr).not.toContain(LEAK_MARKER);
  expect(existsSync(outputPath), 'no output is written').toBe(false);
}

const expectedRequestBody = (body: unknown): Record<string, unknown> => ({
  required: true,
  content: { 'application/json': { schema: { type: 'object' }, example: body } },
});

describe('The converter injects the identity example bodies (046 Q111)', () => {
  it('each committed example becomes its operation requestBody in the DAST copy, and no other operation gets one', () => {
    const dir = scratchDir();
    const input = scratchCopy(IDENTITY_PATH, 'identity.openapi.json', dir);
    const output = join(dir, 'out.openapi.json');
    const result = convert([EXCLUSIONS_PATH, input, output, BODIES_PATH]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);

    const entries = readBodies();
    const byKey = new Map(entries.map((entry) => [`${entry.method} ${entry.path}`, entry.body]));
    expect(byKey.size).toBeGreaterThan(0);
    const converted = readDocument(output);
    const seen = new Set<string>();
    for (const { key, operation } of operations(converted)) {
      if (byKey.has(key)) {
        seen.add(key);
        expect(operation['requestBody'], key).toEqual(expectedRequestBody(byKey.get(key)));
      } else {
        expect(operation['requestBody'], key).toBeUndefined();
      }
    }
    expect([...seen].sort()).toEqual([...byKey.keys()].sort());
  });

  it('injects the body of a fixture entry exactly, and leaves the input file untouched', () => {
    const dir = scratchDir();
    const input = scratchCopy(IDENTITY_PATH, 'identity.openapi.json', dir);
    const before = readFileSync(input, 'utf8');
    const output = join(dir, 'out.openapi.json');
    const body = { status: 'active' };
    const bodies = writeBodies(dir, [{ method: 'PUT', path: '/v1/users/{user}/status', body }]);
    const result = convert([emptyExclusions(dir), input, output, bodies]);
    expect(result.status).toBe(0);
    const converted = readDocument(output);
    const status = converted.paths['/v1/users/{user}/status']?.['put'] as Operation | undefined;
    expect(status?.['requestBody']).toEqual(expectedRequestBody(body));
    expect(readFileSync(input, 'utf8')).toBe(before);
  });
});

describe('Every path parameter has a schema in the DAST copy (046 Q111)', () => {
  it('a schema-less path parameter gets { type: string }, an existing schema is kept, and the input is untouched', () => {
    const dir = scratchDir();
    const fixture = readDocument(IDENTITY_PATH);
    // One parameter with a declared schema, which the converter must keep.
    const rotate = fixture.paths['/v1/credentials/{credential}/rotate']?.['post'] as Operation;
    const declared = { type: 'string', maxLength: 64 };
    const credential = rotate.parameters?.find((parameter) => parameter['name'] === 'credential');
    expect(credential).toBeDefined();
    if (credential !== undefined) credential['schema'] = declared;
    // One schema-less parameter declared on the path item.
    const cancel = fixture.paths['/v1/users/invitations/{invitation}/cancel'];
    expect(cancel).toBeDefined();
    if (cancel !== undefined) {
      const post = cancel['post'] as Operation;
      cancel.parameters = post.parameters ?? [];
      delete post.parameters;
    }
    const inputText = `${JSON.stringify(fixture, null, 2)}\n`;
    const input = writeFile(dir, 'identity.openapi.json', inputText);
    const output = join(dir, 'out.openapi.json');

    // No exclusions, so the {credential} and {invitation} operations are kept.
    const result = convert([emptyExclusions(dir), input, output]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const converted = readDocument(output);
    const parameters = pathParameters(converted);
    const names = new Set(parameters.map(({ parameter }) => parameter['name']));
    expect(names).toEqual(new Set(['user', 'credential', 'invitation']));
    for (const { label, parameter } of parameters) {
      expect(parameter['schema'], label).toBeDefined();
    }
    const convertedRotate = converted.paths['/v1/credentials/{credential}/rotate']?.[
      'post'
    ] as Operation;
    expect(
      convertedRotate.parameters?.find((parameter) => parameter['name'] === 'credential')?.[
        'schema'
      ],
    ).toEqual(declared);
    for (const { label, parameter } of parameters) {
      if (label.startsWith('POST /v1/credentials/{credential}/rotate')) continue;
      expect(parameter['schema'], label).toEqual({ type: 'string' });
    }
    expect(
      converted.paths['/v1/users/invitations/{invitation}/cancel']?.parameters?.[0]?.['schema'],
    ).toEqual({ type: 'string' });
    expect(readFileSync(input, 'utf8')).toBe(inputText);
  });
});

describe('The catalog request bodies stay untouched (046 Q111)', () => {
  it('the catalog conversion keeps every declared requestBody exactly', () => {
    const dir = scratchDir();
    const input = scratchCopy(CATALOG_PATH, 'catalog.openapi.json', dir);
    const output = join(dir, 'out.openapi.json');
    const result = convert([EXCLUSIONS_PATH, input, output], null);
    expect(result.status).toBe(0);
    const original = new Map(
      operations(readDocument(CATALOG_PATH)).map(({ key, operation }) => [
        key,
        operation['requestBody'],
      ]),
    );
    expect([...original.values()].filter((body) => body !== undefined).length).toBeGreaterThan(0);
    for (const { key, operation } of operations(readDocument(output))) {
      expect(operation['requestBody'], key).toEqual(original.get(key));
    }
  });

  it('an entry for an operation that already declares a requestBody fails closed instead of replacing it', () => {
    const dir = scratchDir();
    const input = scratchCopy(CATALOG_PATH, 'catalog.openapi.json', dir);
    const output = join(dir, 'out.openapi.json');
    const declared = operations(readDocument(CATALOG_PATH)).find(
      ({ operation }) => operation['requestBody'] !== undefined,
    );
    expect(declared).toBeDefined();
    const [method, path] = String(declared?.key).split(' ');
    const bodies = writeBodies(dir, [{ method, path, body: { marker: LEAK_MARKER } }]);
    expectFailedClosed(convert([emptyExclusions(dir), input, output, bodies], null), output);
  });
});

describe('A bad bodies file fails the conversion closed (046 Q111)', () => {
  const entry = { method: 'PUT', path: '/v1/users/{user}/status', body: { status: 'active' } };
  const malformed: [string, string][] = [
    ['invalid JSON', `{ "bodies": [ ${LEAK_MARKER} `],
    ['a top-level array', JSON.stringify([entry])],
    ['no bodies list', JSON.stringify({})],
    ['bodies that is not a list', JSON.stringify({ bodies: entry })],
    ['an unknown top-level key', JSON.stringify({ bodies: [entry], [LEAK_MARKER]: true })],
    ['an unknown entry key', JSON.stringify({ bodies: [{ ...entry, [LEAK_MARKER]: 1 }] })],
    ['a lower-case method', JSON.stringify({ bodies: [{ ...entry, method: 'put' }] })],
    ['an unknown method', JSON.stringify({ bodies: [{ ...entry, method: LEAK_MARKER }] })],
    ['a path that is not a template', JSON.stringify({ bodies: [{ ...entry, path: 'v1/x' }] })],
    ['a missing body', JSON.stringify({ bodies: [{ method: entry.method, path: entry.path }] })],
    ['a list body', JSON.stringify({ bodies: [{ ...entry, body: [LEAK_MARKER] }] })],
    ['a string body', JSON.stringify({ bodies: [{ ...entry, body: LEAK_MARKER }] })],
    ['a null body', JSON.stringify({ bodies: [{ ...entry, body: null }] })],
    [
      'a __proto__ key in a body',
      `{ "bodies": [{ "method": "PUT", "path": "/v1/users/{user}/status", "body": { "__proto__": { "${LEAK_MARKER}": 1 } } }] }`,
    ],
    [
      'a constructor key nested in a body',
      JSON.stringify({ bodies: [{ ...entry, body: { status: { constructor: LEAK_MARKER } } }] }),
    ],
    ['two entries for one operation', JSON.stringify({ bodies: [entry, entry] })],
    [
      'an oversized file',
      JSON.stringify({ bodies: [{ ...entry, body: { status: LEAK_MARKER.repeat(5000) } }] }),
    ],
  ];

  it.each(malformed)('fails closed on %s, with a fixed DAST message and no output', (_, text) => {
    const dir = scratchDir();
    const input = scratchCopy(IDENTITY_PATH, 'identity.openapi.json', dir);
    const output = join(dir, 'out.openapi.json');
    const bodies = writeFile(dir, 'bodies.json', text);
    expectFailedClosed(convert([EXCLUSIONS_PATH, input, output, bodies]), output);
  });

  it('fails closed on a bodies file that does not exist', () => {
    const dir = scratchDir();
    const input = scratchCopy(IDENTITY_PATH, 'identity.openapi.json', dir);
    const output = join(dir, 'out.openapi.json');
    expectFailedClosed(
      convert([EXCLUSIONS_PATH, input, output, join(dir, 'missing-bodies.json')]),
      output,
    );
  });

  it('fails closed on an entry that matches no operation', () => {
    const dir = scratchDir();
    const input = scratchCopy(IDENTITY_PATH, 'identity.openapi.json', dir);
    const output = join(dir, 'out.openapi.json');
    for (const stale of [
      { method: 'POST', path: '/v1/no-such-route', body: { marker: LEAK_MARKER } },
      // The path exists, the method does not.
      { method: 'PATCH', path: '/v1/users/{user}/status', body: { marker: LEAK_MARKER } },
    ]) {
      const bodies = writeBodies(dir, [entry, stale]);
      expectFailedClosed(convert([EXCLUSIONS_PATH, input, output, bodies]), output);
    }
  });

  it('fails closed on an entry for an excluded operation', () => {
    const dir = scratchDir();
    const input = scratchCopy(IDENTITY_PATH, 'identity.openapi.json', dir);
    const output = join(dir, 'out.openapi.json');
    const bodies = writeBodies(dir, [
      entry,
      { method: 'DELETE', path: '/v1/organization', body: { marker: LEAK_MARKER } },
    ]);
    expectFailedClosed(convert([EXCLUSIONS_PATH, input, output, bodies]), output);
  });
});
