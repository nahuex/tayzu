/**
 * The edge probe of change 049 (design D8): a small fixed set of requests from outside against a
 * deployed environment, for `G-EDGE-HEADERS`, `G-EDGE-XFF-SPOOF`, `G-NEG-HOST-SPOOF-COLLECTOR`,
 * `G-NEG-DEFAULT-DOMAIN` and `G-NEG-WAF-PAYLOAD`. It prints one line per check with header names,
 * status codes and error codes only, never a header value, a body or an address.
 */
import { randomBytes } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { rootCertificates } from 'node:tls';
import { pathToFileURL } from 'node:url';

import { readHttpsOrigin } from './https-origin.js';

export type EdgeCheckName =
  | 'headers-page'
  | 'headers-api'
  | 'headers-404'
  | 'xff-spoof'
  | 'host-spoof-collector'
  | 'default-domain'
  | 'waf-payload';

export interface EdgeCheckResult {
  check: EdgeCheckName;
  passed: boolean;
  /** Why the check failed; empty when it passed. */
  detail: string;
}

export interface EdgeProbeConfig {
  /** Origin of the public host. */
  targetUrl: string;
  /** Origin of the Front Door endpoint's own `*.azurefd.net` host. */
  defaultDomainUrl: string;
  /** The collector's internal ingress host name. */
  collectorHost: string;
}

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
}

interface Send {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
}

const PAGE = '/';
/** An authenticated route: `401` without a session. */
const API_ROUTE = '/v1/blueprints';
/** Under `/assets/`, which the SPA fallback never answers. */
const NOT_FOUND = '/assets/rehearsal-not-found';
/** The collector's OTLP/HTTP trace receiver, which answers an empty export with `200`. */
const OTLP_TRACES = '/v1/traces';
/** Harmless, and blocked by the XSS rules of the managed rule set. */
const WAF_PAYLOAD = '/?rehearsal=%3Cscript%3Ealert(1)%3C%2Fscript%3E';

const REQUEST_TIMEOUT_MS = 15_000;
/** Enough for each of the sandbox's two replicas to count some before the forged ones. */
const PLAIN_REQUESTS = 12;
const FORGED_REQUESTS = 6;

/** What Front Door or the app answers to a `Host` that is not routed to the collector. */
const HOST_REFUSED: ReadonlySet<number> = new Set([400, 401, 403, 404, 421]);
const NOT_SERVED: ReadonlySet<number> = new Set([400, 404, 421]);

const CSP = 'content-security-policy';
/** The policy headers of `apps/api/src/server.ts` (003 D10, 048 D9). The nonce is per response. */
const EXPECTED_HEADERS: Readonly<Record<string, string>> = {
  [CSP]: normalizeCsp(
    "default-src 'self'; script-src 'self'; style-src 'self' 'nonce-any'; img-src 'self'; " +
      "font-src 'self'; connect-src 'self'; media-src 'none'; object-src 'none'; " +
      "frame-src 'none'; worker-src 'none'; manifest-src 'self'; base-uri 'none'; " +
      "form-action 'self'; frame-ancestors 'none'; report-uri /v1/csp-reports; " +
      'report-to csp-endpoint',
  ),
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'reporting-endpoints': 'csp-endpoint="/v1/csp-reports"',
};

/** The directives in a fixed order, with the nonce's value left out. */
function normalizeCsp(value: string): string {
  return value
    .split(';')
    .map((directive) =>
      directive
        .trim()
        .replace(/\s+/g, ' ')
        .replace(/'nonce-[A-Za-z0-9+/_=-]+'/g, "'nonce'"),
    )
    .filter((directive) => directive !== '')
    .sort()
    .join(';');
}

/** Throws, naming the variable and never its value. */
export function readEdgeProbeConfig(env: NodeJS.ProcessEnv): EdgeProbeConfig {
  const targetUrl = readHttpsOrigin(env, 'EDGE_PROBE_TARGET_URL');
  const defaultDomainUrl = readHttpsOrigin(env, 'EDGE_PROBE_DEFAULT_DOMAIN_URL');
  const collectorHost = env['EDGE_PROBE_COLLECTOR_HOST'] ?? '';
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(collectorHost)) {
    throw new Error('EDGE_PROBE_COLLECTOR_HOST must be a bare host name');
  }
  return { targetUrl, defaultDomainUrl, collectorHost };
}

/**
 * One request on its own connection. The TLS server name is always the origin's own, whatever
 * `Host` says, and redirects are never followed. The body is discarded unread.
 */
function send(origin: string, path: string, ca: string | undefined, options: Send = {}) {
  return new Promise<Answer>((resolve, reject) => {
    const url = new URL(path, origin);
    const request = httpsRequest(
      url,
      {
        method: options.method ?? 'GET',
        headers: { 'user-agent': 'tayzu-edge-probe', accept: '*/*', ...options.headers },
        agent: false,
        // An IP address is not a valid server name; the certificate is then checked against it.
        servername: isIP(url.hostname) === 0 ? url.hostname : '',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        ...(ca === undefined ? {} : { ca: [...rootCertificates, ca] }),
      },
      (response) => {
        response.on('error', reject);
        response.on('end', () => {
          resolve({ status: response.statusCode ?? 0, headers: response.headers });
        });
        response.resume();
      },
    );
    request.on('error', reject);
    request.end(options.body);
  });
}

/** The error's code (`ECONNREFUSED`), never its message, which names the address. */
function errorCode(error: unknown): string {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : 'unknown error';
}

/** A check's own reason, as opposed to a request that got no answer. */
class CheckFailure extends Error {}

/** In `2001:db8::/32`; random, so that no run reuses the bucket of another. */
function randomDocumentationAddress(): string {
  const hex = randomBytes(4).toString('hex');
  return `2001:db8:${hex.slice(0, 4)}:${hex.slice(4)}::1`;
}

const statusIs = (status: number): string => `status ${String(status)}`;

/** Why the answer is not `status` with the whole policy header set, or `undefined`. */
function headerProblem(answer: Answer, status: number): string | undefined {
  if (answer.status !== status) return `${statusIs(answer.status)}, not ${String(status)}`;
  const wrong = Object.entries(EXPECTED_HEADERS).flatMap(([name, expected]) => {
    const value = answer.headers[name];
    if (typeof value !== 'string') return [`${name} is missing`];
    return (name === CSP ? normalizeCsp(value) : value) === expected ? [] : [`${name} differs`];
  });
  return wrong.length === 0 ? undefined : wrong.join(', ');
}

/** Whether the app answered, and not the edge: only the app sends the policy. */
const fromApp = (answer: Answer): boolean => answer.headers[CSP] !== undefined;
/** Whether the answer came through Front Door. */
const throughFrontDoor = (answer: Answer): boolean => answer.headers['x-azure-ref'] !== undefined;

/**
 * Never rejects for a failed check. `ca` is an extra PEM to trust; verification is never off.
 */
export async function runEdgeProbe(
  config: EdgeProbeConfig,
  options: { ca?: string } = {},
): Promise<readonly EdgeCheckResult[]> {
  const toTarget = (path: string, request?: Send): Promise<Answer> =>
    send(config.targetUrl, path, options.ca, request);

  /** What a page request leaves in its rate-limit bucket. Throws when the answer does not say. */
  function remaining(answer: Answer): number {
    if (answer.status !== 200) throw new CheckFailure(`${statusIs(answer.status)}, not 200`);
    const value = answer.headers['x-ratelimit-remaining'];
    if (typeof value !== 'string' || !/^\d+$/.test(value)) {
      throw new CheckFailure('x-ratelimit-remaining is missing');
    }
    return Number(value);
  }

  /**
   * Each replica counts on its own, so the plain requests go first. A forged request that then
   * finds at least as much left as the plain ones ever saw consumed another bucket. A window
   * that ends during the check looks the same: it fails, and the probe is run again.
   */
  async function xffSpoof(): Promise<string | undefined> {
    const plain: Answer[] = [];
    for (let i = 0; i < PLAIN_REQUESTS; i += 1) plain.push(await toTarget(PAGE));
    const forged: Answer[] = [];
    for (let i = 0; i < FORGED_REQUESTS; i += 1) {
      forged.push(
        await toTarget(PAGE, { headers: { 'x-forwarded-for': randomDocumentationAddress() } }),
      );
    }
    const mostLeft = Math.max(...plain.map(remaining));
    return forged.map(remaining).some((left) => left >= mostLeft)
      ? 'a forged X-Forwarded-For found another rate-limit bucket'
      : undefined;
  }

  async function hostSpoof(): Promise<string | undefined> {
    const { status } = await toTarget(OTLP_TRACES, {
      method: 'POST',
      headers: { host: config.collectorHost, 'content-type': 'application/json' },
      body: '{"resourceSpans":[]}',
    });
    return HOST_REFUSED.has(status) ? undefined : `${statusIs(status)} is not a refusal`;
  }

  async function defaultDomain(): Promise<string | undefined> {
    const answer = await send(config.defaultDomainUrl, PAGE, options.ca);
    if (!NOT_SERVED.has(answer.status) || fromApp(answer)) {
      return `${statusIs(answer.status)}: the default domain serves`;
    }
    return throughFrontDoor(answer) ? undefined : 'the answer is not from Front Door';
  }

  async function wafPayload(): Promise<string | undefined> {
    const answer = await toTarget(WAF_PAYLOAD);
    if (answer.status !== 403) return `${statusIs(answer.status)}, not 403`;
    return fromApp(answer) || !throughFrontDoor(answer)
      ? 'the 403 is not from the edge'
      : undefined;
  }

  const checks: readonly (readonly [EdgeCheckName, () => Promise<string | undefined>])[] = [
    ['headers-page', async () => headerProblem(await toTarget(PAGE), 200)],
    ['headers-api', async () => headerProblem(await toTarget(API_ROUTE), 401)],
    ['headers-404', async () => headerProblem(await toTarget(NOT_FOUND), 404)],
    ['xff-spoof', xffSpoof],
    ['host-spoof-collector', hostSpoof],
    ['default-domain', defaultDomain],
    ['waf-payload', wafPayload],
  ];

  const results: EdgeCheckResult[] = [];
  for (const [check, run] of checks) {
    let problem: string | undefined;
    try {
      problem = await run();
    } catch (error) {
      problem =
        error instanceof CheckFailure ? error.message : `no verified answer (${errorCode(error)})`;
    }
    results.push({ check, passed: problem === undefined, detail: problem ?? '' });
  }
  return results;
}

/** Writes one line per check and returns the exit code: 0, 1 on a failed check, 2 on bad input. */
export async function edgeProbeMain(
  env: NodeJS.ProcessEnv,
  options: { ca?: string; write?: (line: string) => void } = {},
): Promise<number> {
  const write = options.write ?? console.log;
  let config: EdgeProbeConfig;
  try {
    config = readEdgeProbeConfig(env);
  } catch (error) {
    write(`edge probe: ${error instanceof Error ? error.message : 'invalid configuration'}`);
    return 2;
  }
  const results = await runEdgeProbe(config, options);
  for (const { check, passed, detail } of results) {
    write(passed ? `PASS ${check}` : `FAIL ${check}: ${detail}`);
  }
  return results.every(({ passed }) => passed) ? 0 : 1;
}

const isDirectlyExecuted =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectlyExecuted) {
  process.exitCode = await edgeProbeMain(process.env);
}
