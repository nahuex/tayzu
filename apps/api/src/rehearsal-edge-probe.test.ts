/**
 * `049` tasks 4.1 and 4.2 (design D8; gates `G-EDGE-HEADERS`, `G-EDGE-XFF-SPOOF`,
 * `G-NEG-HOST-SPOOF-COLLECTOR`, `G-NEG-DEFAULT-DOMAIN`, `G-NEG-WAF-PAYLOAD`). Spec
 * `platform-deployment`, requirement "A deployed environment is verified from outside":
 *
 * > #### Scenario: The edge probe reports each check
 * > - **WHEN** the edge probe runs against an environment that lacks a required security header
 * > - **THEN** it reports that check as failed, the others by their own result, and exits with
 * >   an error
 *
 * > #### Scenario: A forged client address changes nothing
 * > - **WHEN** the edge probe sends requests with a forged `X-Forwarded-For` header
 * > - **THEN** it passes only if they consume the same rate-limit bucket as the requests
 * >   without it
 *
 * ## Contract (`scripts/rehearsal/edge-probe.ts` does not exist yet)
 *
 * ```ts
 * export type EdgeCheckName = 'headers-page' | 'headers-api' | 'headers-404' | 'xff-spoof'
 *   | 'host-spoof-collector' | 'default-domain' | 'waf-payload';
 * export interface EdgeCheckResult { check: EdgeCheckName; passed: boolean; detail: string }
 * export interface EdgeProbeConfig {
 *   targetUrl: string; defaultDomainUrl: string; collectorHost: string;
 * }
 * // Throws, naming the variable and never its value.
 * export function readEdgeProbeConfig(env: NodeJS.ProcessEnv): EdgeProbeConfig;
 * // `ca`: an extra PEM to trust. Verification is never off. Never rejects for a failed check.
 * export function runEdgeProbe(
 *   config: EdgeProbeConfig, options?: { ca?: string },
 * ): Promise<readonly EdgeCheckResult[]>;
 * // Reads, runs and writes one `PASS <check>` or `FAIL <check>: <reason>` line per check;
 * // returns the exit code. The thin CLI sets `process.exitCode` from it.
 * export function edgeProbeMain(
 *   env: NodeJS.ProcessEnv, options?: { ca?: string; write?: (line: string) => void },
 * ): Promise<number>;
 * ```
 *
 * Environment: `EDGE_PROBE_TARGET_URL`, `EDGE_PROBE_DEFAULT_DOMAIN_URL` (https origins) and
 * `EDGE_PROBE_COLLECTOR_HOST` (the collector's internal ingress host name).
 *
 * No `fetch` is injected: `fetch` derives the TLS server name from a `Host` header, so a forged
 * `Host` would fail on the certificate and prove nothing. The request must keep the public
 * server name and change only `Host`, which only a real TLS server can show.
 *
 * The observable of the spoof check is `x-ratelimit-remaining` of the page (the SPA fallback,
 * 300 a minute). The database-backed limits send no such header. It is counted per replica and
 * the sandbox runs up to two, so a forged request that finds a fresh bucket after a few plain
 * requests is the failure; an exact decrement is not required.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  EDGE_CANARIES,
  edgeCertificates,
  POLICY_HEADERS,
  startEdge,
  type AnswerKind,
  type EdgeModel,
  type RunningEdge,
} from './__fixtures__/edge-server.js';
import {
  edgeProbeMain,
  readEdgeProbeConfig,
  runEdgeProbe,
  type EdgeCheckName,
  type EdgeCheckResult,
} from '../../../scripts/rehearsal/edge-probe.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT = fileURLToPath(new URL('../../../scripts/rehearsal/edge-probe.ts', import.meta.url));
const COLLECTOR_HOST = 'tayzu-otel-collector.internal.example.test';
const CHECKS: readonly EdgeCheckName[] = [
  'headers-page',
  'headers-api',
  'headers-404',
  'xff-spoof',
  'host-spoof-collector',
  'default-domain',
  'waf-payload',
];
/** Far below the page's 300 a minute, whatever else shares the address. */
const MAX_REQUESTS = 40;

let certificates: ReturnType<typeof edgeCertificates>;
let ca: string;
const edges: RunningEdge[] = [];

beforeAll(() => {
  certificates = edgeCertificates();
  ca = readFileSync(certificates.paths.caCert, 'utf8');
});
afterEach(async () => {
  await Promise.all(edges.splice(0).map((edge) => edge.close()));
});
afterAll(() => {
  certificates.remove();
});

async function edgeWith(model: EdgeModel = {}): Promise<RunningEdge> {
  const edge = await startEdge(certificates.paths, model);
  edges.push(edge);
  return edge;
}

function envOf(edge: RunningEdge): NodeJS.ProcessEnv {
  return {
    EDGE_PROBE_TARGET_URL: edge.targetUrl,
    EDGE_PROBE_DEFAULT_DOMAIN_URL: edge.defaultDomainUrl,
    EDGE_PROBE_COLLECTOR_HOST: COLLECTOR_HOST,
  };
}

function probe(edge: RunningEdge): Promise<readonly EdgeCheckResult[]> {
  return runEdgeProbe(readEdgeProbeConfig(envOf(edge)), { ca });
}

function failed(results: readonly EdgeCheckResult[]): EdgeCheckName[] {
  expect(results.map(({ check }) => check).sort()).toEqual([...CHECKS].sort());
  return results.filter(({ passed }) => !passed).map(({ check }) => check);
}

function detailOf(results: readonly EdgeCheckResult[], check: EdgeCheckName): string {
  return results.find((result) => result.check === check)?.detail ?? '';
}

function without(kind: AnswerKind, header: string): EdgeModel {
  return {
    alter: (answered, headers) => {
      if (answered === kind) Reflect.deleteProperty(headers, header);
    },
  };
}

describe('The edge probe reports each check (049 task 4.1)', () => {
  it('every check passes against a correct edge, within a small number of requests', async () => {
    const edge = await edgeWith();

    expect(failed(await probe(edge))).toEqual([]);
    expect(edge.seen.length).toBeLessThanOrEqual(MAX_REQUESTS);
  });

  it('a missing header fails its check, the others keep their own result, and the exit is an error', async () => {
    const edge = await edgeWith(without('api', 'reporting-endpoints'));
    const lines: string[] = [];

    const code = await edgeProbeMain(envOf(edge), { ca, write: (line) => lines.push(line) });

    expect(code).not.toBe(0);
    expect(lines).toHaveLength(CHECKS.length);
    for (const check of CHECKS) {
      const own = lines.filter((line) => new RegExp(`^(?:PASS|FAIL) ${check}(?::|$)`).test(line));
      expect(own, check).toHaveLength(1);
      expect(own[0]?.startsWith(check === 'headers-api' ? 'FAIL ' : 'PASS '), check).toBe(true);
    }
    expect(lines.find((line) => line.startsWith('FAIL'))).toContain('reporting-endpoints');
  });

  it.each(Object.keys(POLICY_HEADERS))('a page without %s fails, naming it', async (header) => {
    const results = await probe(await edgeWith(without('page', header)));

    expect(failed(results)).toEqual(['headers-page']);
    expect(detailOf(results, 'headers-page')).toContain(header);
  });

  it.each([
    { kind: 'page', check: 'headers-page' },
    { kind: 'api', check: 'headers-api' },
    { kind: 'not-found', check: 'headers-404' },
  ] as const)('a header missing on the $kind answer fails only $check', async ({ kind, check }) => {
    const results = await probe(await edgeWith(without(kind, 'content-security-policy')));

    expect(failed(results)).toEqual([check]);
  });

  const csp = POLICY_HEADERS['content-security-policy'] ?? '';
  it.each([
    [
      'content-security-policy',
      csp.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"),
    ],
    [
      'content-security-policy',
      csp.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'"),
    ],
    ['content-security-policy', csp.replace("frame-ancestors 'none';", '')],
    ['strict-transport-security', 'max-age=0'],
    ['x-content-type-options', 'none'],
    ['x-frame-options', 'SAMEORIGIN'],
    ['referrer-policy', 'unsafe-url'],
    ['cross-origin-opener-policy', 'unsafe-none'],
    ['cross-origin-resource-policy', 'cross-origin'],
    ['cross-origin-embedder-policy', 'unsafe-none'],
    ['permissions-policy', 'camera=*'],
    ['reporting-endpoints', 'csp-endpoint="https://elsewhere.example/reports"'],
  ])('a weakened %s (%s) fails', async (header, value) => {
    const results = await probe(
      await edgeWith({
        alter: (kind, headers) => {
          if (kind === 'page') headers[header] = value;
        },
      }),
    );

    expect(failed(results)).toEqual(['headers-page']);
  });

  it('a redirect to another host is refused and never followed', async () => {
    const edge = await edgeWith({ redirectAway: true });

    expect(failed(await probe(edge))).toContain('headers-page');
    expect(edge.seenByForeignHost).toEqual([]);
  });

  it('a certificate that does not verify fails every check', async () => {
    const edge = await edgeWith({ untrusted: true });

    expect(failed(await probe(edge)).sort()).toEqual([...CHECKS].sort());
    expect(edge.seen).toEqual([]);
  });
});

describe('The edge probe refuses an unsafe target (049 task 4.1, design D8)', () => {
  const BAD_URLS = [
    ['missing', undefined],
    ['empty', ''],
    ['not a URL', 'probe-canary-value'],
    ['http', 'http://probe-canary-value.example'],
    ['userinfo', 'https://user:probe-canary-value@host.example'],
    ['a path', 'https://host.example/probe-canary-value'],
    ['a query', 'https://host.example/?probe-canary-value'],
    ['a fragment', 'https://host.example/#probe-canary-value'],
  ] as const;

  it.each(
    ['EDGE_PROBE_TARGET_URL', 'EDGE_PROBE_DEFAULT_DOMAIN_URL'].flatMap((name) =>
      BAD_URLS.map(([label, value]) => ({ name, label, value })),
    ),
  )('$name: $label', async ({ name, value }) => {
    const edge = await edgeWith();
    const lines: string[] = [];

    const code = await edgeProbeMain(
      { ...envOf(edge), [name]: value },
      { ca, write: (line) => lines.push(line) },
    );

    expect(code).not.toBe(0);
    expect(edge.seen).toEqual([]);
    expect(lines.join('\n')).toContain(name);
    expect(lines.join('\n')).not.toContain('probe-canary-value');
  });

  it.each([undefined, '', 'https://collector.example', 'collector.example/path', 'a\r\nx: y'])(
    'EDGE_PROBE_COLLECTOR_HOST %j is not a bare host name',
    (value) => {
      expect(() =>
        readEdgeProbeConfig({
          EDGE_PROBE_TARGET_URL: 'https://a.example',
          EDGE_PROBE_DEFAULT_DOMAIN_URL: 'https://b.example',
          EDGE_PROBE_COLLECTOR_HOST: value,
        }),
      ).toThrow('EDGE_PROBE_COLLECTOR_HOST');
    },
  );
});

describe('A forged client address changes nothing (049 task 4.2)', () => {
  /** A server that keys its limit on the client's own `X-Forwarded-For`. */
  const honoured = (forwardedFor: string | undefined): string => forwardedFor ?? 'socket';

  it('passes when forged and plain requests consume the same bucket', async () => {
    const edge = await edgeWith();

    expect(failed(await probe(edge))).not.toContain('xff-spoof');
    expect(edge.seen.some(({ forwardedFor }) => forwardedFor !== undefined)).toBe(true);
    expect(edge.seen.some(({ forwardedFor }) => forwardedFor === undefined)).toBe(true);
  });

  it.each([
    ['two replicas, each with its own counter', { replicas: 2 }],
    ['another client behind the same address', { neighbours: 2 }],
  ] satisfies [string, EdgeModel][])('passes with %s', async (_label, model) => {
    expect(failed(await probe(await edgeWith(model)))).toEqual([]);
  });

  it.each([
    ['the forged address picks the bucket', { bucketOf: honoured }],
    ['the same, with two replicas', { bucketOf: honoured, replicas: 2 }],
    [
      'every forged request shares another bucket',
      { bucketOf: (value) => (value === undefined ? 'socket' : 'forged') },
    ],
    ['no rate-limit header shows the bucket', { rateLimitHeaders: false }],
    ['the limit is already exhausted', { pageLimit: 0 }],
  ] satisfies [string, EdgeModel][])('fails when %s', async (_label, model) => {
    expect(failed(await probe(await edgeWith(model)))).toContain('xff-spoof');
  });

  it('a second run in the same minute still catches a forged address that picks the bucket', async () => {
    const edge = await edgeWith({ bucketOf: honoured });
    await probe(edge);

    expect(failed(await probe(edge))).toEqual(['xff-spoof']);
  });
});

describe('The edge probe: Host, default domain and WAF (049 task 4.2)', () => {
  it.each(['refused', 'app'] as const)(
    'a forged Host answered by the edge or the app (%s) passes, and the request really carried it',
    async (forgedHost) => {
      const edge = await edgeWith({ forgedHost });

      expect(failed(await probe(edge))).toEqual([]);
      expect(edge.seen.map(({ host }) => host)).toContain(COLLECTOR_HOST);
    },
  );

  it.each(['collector', 'dropped'] as const)(
    'a forged Host that is %s fails only its check',
    async (forgedHost) => {
      expect(failed(await probe(await edgeWith({ forgedHost })))).toEqual(['host-spoof-collector']);
    },
  );

  it.each(['app', 'redirect'] as const)(
    'a default domain that serves (%s) fails only its check',
    async (defaultDomain) => {
      expect(failed(await probe(await edgeWith({ defaultDomain })))).toEqual(['default-domain']);
    },
  );

  it('a default domain that cannot be reached is no evidence, so it fails', async () => {
    const edge = await edgeWith();
    const closed = await startEdge(certificates.paths);
    await closed.close();

    const results = await runEdgeProbe(
      readEdgeProbeConfig({
        ...envOf(edge),
        EDGE_PROBE_DEFAULT_DOMAIN_URL: closed.defaultDomainUrl,
      }),
      { ca },
    );

    expect(failed(results)).toEqual(['default-domain']);
  });

  it.each(['off', 'app'] as const)(
    'a payload no managed rule blocks (%s) fails only its check',
    async (waf) => {
      expect(failed(await probe(await edgeWith({ waf })))).toEqual(['waf-payload']);
    },
  );
});

describe('The edge probe command (049 tasks 4.1 and 4.2, design D8)', () => {
  /** The server shares this process, so the command runs asynchronously. */
  function run(edge: RunningEdge): Promise<{ code: number | null; output: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', SCRIPT], {
        cwd: REPO_ROOT,
        env: {
          PATH: process.env['PATH'],
          NODE_EXTRA_CA_CERTS: certificates.paths.caCert,
          ...envOf(edge),
        },
      });
      let output = '';
      const collect = (chunk: Buffer): void => {
        output += chunk.toString('utf8');
      };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
      child.on('error', reject);
      child.on('close', (code) => {
        resolve({ code, output });
      });
    });
  }

  it('exits 0 when every check passes and non-zero when one fails', async () => {
    const good = await run(await edgeWith());
    const bad = await run(await edgeWith({ defaultDomain: 'app' }));

    expect(good.output).not.toContain('FAIL');
    expect(good.code).toBe(0);
    expect(bad.output).toContain('FAIL default-domain');
    expect(bad.code).not.toBe(0);
  }, 30_000);

  it.each([
    {},
    { waf: 'off', defaultDomain: 'app', forgedHost: 'collector', rateLimitHeaders: false },
  ] satisfies EdgeModel[])(
    'prints no cookie, other header value, body or forged address (%j)',
    async (model) => {
      const edge = await edgeWith(model);
      const lines: string[] = [];

      await edgeProbeMain(envOf(edge), { ca, write: (line) => lines.push(line) });

      const output = lines.join('\n');
      const forged = edge.seen.flatMap(({ forwardedFor }) =>
        forwardedFor === undefined ? [] : [forwardedFor],
      );
      expect(forged).not.toEqual([]);
      for (const value of [...Object.values(EDGE_CANARIES), ...forged]) {
        expect(output).not.toContain(value);
      }
    },
  );
});
