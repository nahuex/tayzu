/**
 * Unit test for `043` task 13.13 (spec requirement "The hand-offs from the
 * authentication baseline hold", `002` VCDM M18): the DAST API scan MUST fail
 * when it sees no 2xx operation response, so a scan that only ever received
 * 401 or 415 cannot pass silently. The SSO, back-channel and re-auth surfaces
 * are deferred to the first deployment (`049`) (design Risks).
 *
 * This file lives in `apps/api/src` only because the Vitest projects glob
 * `src/**`; `scripts/ci` is outside every package (like `zap-seed.test.ts`).
 *
 * ## Production symbols expected
 *
 * ```ts
 * // scripts/ci/dast-coverage.ts (does not exist yet)
 * export interface DastCoverage {
 *   operationResponses: number; // responses to `/v1/*` operation requests in the report
 *   successResponses: number;   // of those, the ones with a 2xx status
 * }
 * // Reads `api_messages.json`, which scripts/ci/zap-api-hook.py writes from
 * // ZAP's history (`core.messages`): `{ messages: [{ requestHeader,
 * // responseHeader }] }`, each the first line of the raw header (the request
 * // line `GET http://host/v1/x HTTP/1.1`, the status line). The `-J` report
 * // has no headers and ZAP's alert reports never list a 2xx. Only messages
 * // whose request path starts with `/v1/` are operations.
 * export function measureDastCoverage(report: unknown): DastCoverage;
 * // Throws an Error when `successResponses` is 0 (including an empty or
 * // malformed report, or one with no `responseHeader` field at all: fail
 * // closed). The message carries counts only, never a
 * // URI, header or body.
 * export function assertDastCoverage(report: unknown): DastCoverage;
 * ```
 *
 * `main` (guarded like zap-seed.ts) reads the file named by argv[2], exits
 * non-zero when `assertDastCoverage` throws, and `dast.sh api-scan` runs it
 * on `api_report_json.json`.
 *
 * ## Why this fails right now
 *
 * `../../../scripts/ci/dast-coverage.js` does not exist ("Cannot find module"
 * is the only cause).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// The module under test. Does not exist yet.
import {
  assertDastCoverage,
  assertProbeCoverage,
  measureDastCoverage,
} from '../../../scripts/ci/dast-coverage.js';

const ORIGIN = 'http://localhost:3000';

function instance(method: string, path: string, status: number, reason: string): Message {
  return {
    requestHeader: `${method} ${ORIGIN}${path} HTTP/1.1`,
    responseHeader: `HTTP/1.1 ${String(status)} ${reason}`,
  };
}

/** The shape of a trimmed real `api_messages.json` (ZAP 2.17 `core.messages`). */
type Message = Record<string, string>;

/** A site-tree node ZAP lists without ever having sent it: status `0`. */
const unsent: Message = {
  requestHeader: `GET ${ORIGIN}/v1/blueprints HTTP/1.1`,
  responseHeader: 'HTTP/1.0 0',
};

function report(messages: Message[]): unknown {
  return { messages };
}

const onlyRefusals = report([
  unsent,
  instance('GET', '/v1/entities', 401, 'Unauthorized'),
  instance('POST', '/v1/entities', 415, 'Unsupported Media Type'),
  instance('DELETE', '/v1/entities/abc', 401, 'Unauthorized'),
]);

const withSuccess = report([
  instance('GET', '/v1/entities', 401, 'Unauthorized'),
  instance('GET', '/v1/entities', 200, 'OK'),
  instance('POST', '/v1/entities', 201, 'Created'),
]);

describe('DAST API scan: 2xx coverage check (task 13.13)', () => {
  it('fails a report whose operation responses are all 401 or 415', () => {
    expect(() => assertDastCoverage(onlyRefusals)).toThrow();
    const coverage = measureDastCoverage(onlyRefusals);
    expect(coverage.operationResponses).toBe(3);
    expect(coverage.successResponses).toBe(0);
  });

  it('passes a report with 2xx operation responses', () => {
    const coverage = assertDastCoverage(withSuccess);
    expect(coverage.operationResponses).toBe(3);
    expect(coverage.successResponses).toBe(2);
  });

  it('does not count a 2xx on a non-operation URL (health check, static page)', () => {
    const nonOperation = report([
      instance('GET', '/healthz', 200, 'OK'),
      instance('GET', '/', 200, 'OK'),
      instance('GET', '/v1/entities', 401, 'Unauthorized'),
    ]);
    expect(measureDastCoverage(nonOperation).successResponses).toBe(0);
    expect(() => assertDastCoverage(nonOperation)).toThrow();
  });

  it('does not count 3xx, 4xx or 5xx as success', () => {
    const noSuccess = report([
      instance('GET', '/v1/a', 301, 'Moved Permanently'),
      instance('GET', '/v1/b', 404, 'Not Found'),
      instance('GET', '/v1/c', 500, 'Internal Server Error'),
    ]);
    expect(() => assertDastCoverage(noSuccess)).toThrow();
  });

  it('fails closed on an empty or malformed report', () => {
    for (const bad of [{}, { site: [] }, report([]), null, 'oops', 42, { site: 'x' }]) {
      expect(() => assertDastCoverage(bad)).toThrow();
    }
  });

  it('fails closed on a 2xx-looking response that is not a status line', () => {
    const forged = report([
      {
        requestHeader: `GET ${ORIGIN}/v1/entities HTTP/1.1`,
        responseHeader: 'x-note: HTTP/1.1 200 OK',
      },
    ]);
    expect(() => assertDastCoverage(forged)).toThrow();
  });

  it('fails closed when the report has no header fields at all', () => {
    // The shape of ZAP's `-J` report: alert instances without any header.
    const noHeaders = {
      site: [
        {
          alerts: [
            { instances: [{ uri: `${ORIGIN}/v1/entities`, method: 'GET', attack: '', param: '' }] },
          ],
        },
      ],
    };
    expect(() => assertDastCoverage(noHeaders)).toThrow('no response header fields');
    expect(() => assertDastCoverage(report([{ uri: `${ORIGIN}/v1/entities` }]))).toThrow(
      'no response header fields',
    );
  });

  it('the failure message carries counts only, never a URI or header', () => {
    let message = '';
    try {
      assertDastCoverage(onlyRefusals);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toBe('');
    expect(message).not.toContain('/v1/');
    expect(message).not.toContain('localhost');
    expect(message).not.toContain('content-type');
  });
});

/**
 * 044 task 14.2 (design D17): `dast-coverage.ts`'s rule counts the probe's
 * responses. Expected production symbol, in `scripts/ci/dast-coverage.ts`:
 *
 * ```ts
 * export interface ProbeCoverage {
 *   responses: number;                // every response in the probe result
 *   requestRouteSuccesses: number;    // of those, 2xx on /v1/auth/password-reset/request
 * }
 * // Input: the probe result `{ findings, responses: [{ path, status }] }`.
 * // Throws when requestRouteSuccesses is 0 (fail closed on a malformed input);
 * // the message starts with `DAST probe` (`DAST probe saw no 2xx ...` for the
 * // rule) and carries counts only.
 * export function assertProbeCoverage(result: unknown): ProbeCoverage;
 * ```
 *
 * `main` accepts `--probe <file>` to check a probe result file with it.
 */
describe('probe coverage (044 task 14.2)', () => {
  const REQUEST = '/v1/auth/password-reset/request';
  const probeResult = (responses: { path: string; status: number }[]): unknown => ({
    findings: [],
    responses,
  });

  it('counts the probe responses and passes with a 2xx on the request route', () => {
    const coverage = assertProbeCoverage(
      probeResult([
        { path: '/v1/auth/invitations/accept', status: 400 },
        { path: REQUEST, status: 202 },
        { path: REQUEST, status: 429 },
        { path: '/v1/auth/password-reset/confirm', status: 400 },
      ]),
    );
    expect(coverage.responses).toBe(4);
    expect(coverage.requestRouteSuccesses).toBe(1);
  });

  it('coverage fails when the probe saw no 2xx on the request route', () => {
    const refusals = probeResult([
      { path: '/v1/auth/invitations/accept', status: 200 },
      { path: '/v1/auth/password-reset/confirm', status: 200 },
      { path: REQUEST, status: 403 },
      { path: REQUEST, status: 429 },
    ]);
    expect(() => assertProbeCoverage(refusals)).toThrow(/^DAST probe saw no 2xx/);
  });

  it('fails closed on an empty or malformed probe result', () => {
    for (const bad of [{}, null, 'oops', 42, probeResult([]), { responses: 'x' }]) {
      expect(() => assertProbeCoverage(bad)).toThrow(/^DAST probe/);
    }
  });

  it('the failure message carries counts only, never a path or value', () => {
    let message = '';
    try {
      assertProbeCoverage(probeResult([{ path: REQUEST, status: 429 }]));
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/^DAST probe/);
    expect(message).not.toContain('/v1/');
    expect(message).not.toContain('password-reset');
  });
});

describe('dast.sh api-scan runs the check on its report (task 13.13)', () => {
  const script = readFileSync(
    fileURLToPath(new URL('../../../scripts/ci/dast.sh', import.meta.url)),
    'utf8',
  );
  const start = script.indexOf('api_scan() {');
  const end = script.indexOf('\ndown() {');
  const body = start >= 0 && end > start ? script.slice(start, end) : '';

  it('invokes scripts/ci/dast-coverage.ts on api_messages.json inside api_scan', () => {
    expect(body).not.toBe('');
    expect(body).toContain('scripts/ci/dast-coverage.ts');
    expect(body).toContain('api_messages.json');
    expect(body).toContain('--hook');
  });
});

/**
 * 045 task 8.2: `DELETE /v1/organization` is on the scan's exclusion list,
 * `scripts/ci/dast-exclusions.json` (`{ exclusions: [{ method, path, reason }] }`,
 * see `dast-script.test.ts`), so ZAP never requests it. A report of a scan
 * that requested every other operation of the committed OpenAPI documents, and
 * never the excluded ones, passes the coverage check: the exclusion does not
 * count as a missing 2xx operation.
 */
describe('DAST API scan coverage and the exclusion list (045 task 8.2)', () => {
  const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
  const httpMethods = new Set([
    'get',
    'put',
    'post',
    'delete',
    'options',
    'head',
    'patch',
    'trace',
  ]);

  it('an excluded operation does not count as a missing 2xx operation', () => {
    const list = (
      JSON.parse(readFileSync(join(repoRoot, 'scripts', 'ci', 'dast-exclusions.json'), 'utf8')) as {
        exclusions: { method: string; path: string }[];
      }
    ).exclusions;
    const excluded = new Set(list.map((entry) => `${entry.method} ${entry.path}`));
    expect(excluded.has('DELETE /v1/organization')).toBe(true);

    const scanned: Message[] = [];
    for (const name of readdirSync(join(repoRoot, 'openapi'))) {
      if (!name.endsWith('.openapi.json')) continue;
      const document = JSON.parse(readFileSync(join(repoRoot, 'openapi', name), 'utf8')) as {
        paths: Record<string, Record<string, unknown>>;
      };
      for (const [path, item] of Object.entries(document.paths)) {
        for (const method of Object.keys(item)) {
          if (!httpMethods.has(method.toLowerCase())) continue;
          if (excluded.has(`${method.toUpperCase()} ${path}`)) continue;
          // ZAP fills a path parameter with a placeholder value.
          const concrete = path.replace(/\{[^}]+\}/g, 'placeholder');
          scanned.push(instance(method.toUpperCase(), concrete, 200, 'OK'));
        }
      }
    }
    expect(scanned.length).toBeGreaterThan(0);
    expect(scanned.some((message) => message['requestHeader']?.includes('/v1/organization '))).toBe(
      false,
    );

    const coverage = assertDastCoverage(report(scanned));
    expect(coverage.operationResponses).toBe(scanned.length);
    expect(coverage.successResponses).toBe(scanned.length);
  });
});

/**
 * `046` task 11.3 (design D13; Resolved decision Q110, open to Checkpoint 2): the
 * coverage check covers the identity operations one by one.
 *
 * Spec `identity-lifecycle-and-org-admin`: the scan MUST fail when an identity
 * operation that is not excluded receives no 2xx response, or when a new
 * operation of the document is neither scanned nor excluded. Scenario "An
 * unlisted new operation fails the scan": WHEN the identity document gains an
 * operation that is neither scanned with a 2xx response nor in the exclusions
 * list, THEN the coverage check fails and names the operation.
 *
 * ## Production symbol expected
 *
 * ```ts
 * // scripts/ci/dast-coverage.ts
 * // Every operation of `document` that is not in `exclusions` (matched by
 * // method and path template) must have at least one 2xx response in `report`
 * // (the `api_messages.json` shape above), matched by method and by the request
 * // path against the template (`{name}` is one path segment). Throws an Error
 * // whose message starts with `DAST ` and names each uncovered operation as
 * // `METHOD /template`; the message never carries a concrete URI or value.
 * export function assertOperationCoverage(
 *   document: unknown,
 *   exclusions: readonly { readonly method: string; readonly path: string }[],
 *   report: unknown,
 * ): void;
 * ```
 */
describe('DAST identity scan: per-operation 2xx coverage (046 task 11.3, design D13)', () => {
  const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
  const methods = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
  const TARGET = 'zapTargetUser0000000000000000001';

  type Document = { paths: Record<string, Record<string, unknown>> };
  type Exclusion = { readonly method: string; readonly path: string };

  interface OperationCoverageModule {
    readonly assertOperationCoverage: (
      document: unknown,
      exclusions: readonly Exclusion[],
      report: unknown,
    ) => void;
  }
  const load = async (): Promise<OperationCoverageModule> =>
    (await import('../../../scripts/ci/dast-coverage.js')) satisfies OperationCoverageModule;

  function identityDocument(): Document {
    return JSON.parse(
      readFileSync(join(repoRoot, 'openapi', 'identity.openapi.json'), 'utf8'),
    ) as Document;
  }

  function operations(document: Document): { method: string; path: string }[] {
    return Object.entries(document.paths).flatMap(([path, item]) =>
      Object.keys(item)
        .filter((key) => methods.has(key.toLowerCase()))
        .map((method) => ({ method: method.toUpperCase(), path })),
    );
  }

  /** A concrete request path for a template: `{user}` is the target, any other parameter a placeholder. */
  function concrete(path: string): string {
    return path.replace(/\{user\}/g, TARGET).replace(/\{[^}]+\}/g, 'placeholder');
  }

  /** The one exclusion this file relies on: it is in the committed list (045 task 8.2). */
  const exclusions: readonly Exclusion[] = [{ method: 'DELETE', path: '/v1/organization' }];
  const isExcluded = (op: { method: string; path: string }): boolean =>
    exclusions.some((entry) => entry.method === op.method && entry.path === op.path);

  /** Every non-excluded operation once with a 401, then with a 2xx, except `skip`. */
  function scanOf(document: Document, skip: readonly string[] = []): unknown {
    const messages: Message[] = [];
    for (const op of operations(document)) {
      if (isExcluded(op)) continue;
      messages.push(instance(op.method, concrete(op.path), 401, 'Unauthorized'));
      if (skip.includes(`${op.method} ${op.path}`)) continue;
      messages.push(instance(op.method, concrete(op.path), 200, 'OK'));
    }
    return report(messages);
  }

  it('passes when every non-excluded identity operation has a 2xx response and the excluded one none', async () => {
    const { assertOperationCoverage } = await load();
    const document = identityDocument();
    expect(operations(document).some(isExcluded)).toBe(true);

    expect(() => {
      assertOperationCoverage(document, exclusions, scanOf(document));
    }).not.toThrow();
  });

  it('a non-excluded identity operation with no 2xx fails, naming it', async () => {
    const { assertOperationCoverage } = await load();
    const document = identityDocument();
    // POST on the same path answers 2xx: the method is part of the operation.
    const missing = 'DELETE /v1/users/{user}/sso-account';
    expect(operations(document).map((op) => `${op.method} ${op.path}`)).toContain(missing);

    let message = '';
    try {
      assertOperationCoverage(document, exclusions, scanOf(document, [missing]));
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/^DAST /);
    expect(message).toContain(missing);
    expect(message).not.toContain('POST /v1/users/{user}/sso-account');
    // Counts and templates only: never the concrete URI.
    expect(message).not.toContain(TARGET);
    expect(message).not.toContain(ORIGIN);
  });

  it('a 2xx on an unsent site-tree node (status 0) or on another operation does not cover an operation', async () => {
    const { assertOperationCoverage } = await load();
    const document = identityDocument();
    const missing = 'PUT /v1/users/{user}/status';
    const scan = scanOf(document, [missing]) as { messages: Message[] };
    scan.messages.push({
      requestHeader: `PUT ${ORIGIN}${concrete('/v1/users/{user}/status')} HTTP/1.1`,
      responseHeader: 'HTTP/1.0 0',
    });

    expect(() => {
      assertOperationCoverage(document, exclusions, scan);
    }).toThrow(missing);
  });

  it('An unlisted new operation fails the scan: a scratch document with an extra operation fails, naming it', async () => {
    const { assertOperationCoverage } = await load();
    const committed = identityDocument();
    const scan = scanOf(committed);
    const scratch: Document = {
      paths: {
        ...committed.paths,
        '/v1/users/{user}/scratch-new-operation': { post: { operationId: 'scratch.new' } },
      },
    };

    // The committed document passes with this scan; the extra operation alone fails it.
    expect(() => {
      assertOperationCoverage(committed, exclusions, scan);
    }).not.toThrow();
    let message = '';
    try {
      assertOperationCoverage(scratch, exclusions, scan);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/^DAST /);
    expect(message).toContain('POST /v1/users/{user}/scratch-new-operation');
  });
});
