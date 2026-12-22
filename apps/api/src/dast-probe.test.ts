/**
 * Task 14.1 of openspec/changes/archive/2026-11-16-044-password-reset-and-account-recovery (design D17).
 *
 * Scenario "The probe covers the three routes" (spec `password-reset-and-account-recovery`):
 * WHEN the DAST script runs against the sandbox, THEN the probe sends malformed, oversized,
 * prototype-polluting and replayed requests to the accept route and both reset routes and
 * reports no finding. Plus the case "the probe fails when a route reflects its input", and one
 * case per other failure D17 lists (5xx, stack trace, missing `no-store`, known/unknown
 * difference).
 *
 * This file lives in `apps/api/src` only because the Vitest projects glob `src/**`.
 *
 * ## Harness
 *
 * A small in-process Fastify app (never a listener) that behaves like the three public routes
 * should: strict body shape, `415` for a wrong content type, `403` without the exact CSRF
 * header `x-csrf-token: orpc` (any other value is refused like a missing one) or
 * with a foreign `Origin`, `413` for an oversized body, `Cache-Control: no-store`, and the
 * uniform `200 { accepted: true }` for the request route. `fetch` is a bridge to `app.inject`.
 * Switches make one route misbehave at a time.
 *
 * ## Production symbols expected
 *
 * ```ts
 * // scripts/ci/dast-probe.ts (does not exist yet)
 * export type ProbeFindingKind =
 *   | 'server_error' | 'stack_trace' | 'reflected_input'
 *   | 'missing_no_store' | 'known_unknown_difference';
 * export interface ProbeFinding { kind: ProbeFindingKind; path: string }  // never a body
 * export interface ProbeResponse { path: string; status: number }
 * export interface ProbeOptions {
 *   baseUrl: string;       // origin of the app, no trailing slash
 *   origin: string;        // the allowed browser Origin sent on well-formed requests
 *   knownEmail: string;    // an address with an eligible account (the request route)
 *   fetch?: typeof fetch;  // defaults to global fetch
 * }
 * export interface ProbeResult { findings: ProbeFinding[]; responses: ProbeResponse[] }
 * export function runDastProbe(options: ProbeOptions): Promise<ProbeResult>;
 * ```
 *
 * Routes: `/v1/auth/invitations/accept`, `/v1/auth/password-reset/request`,
 * `/v1/auth/password-reset/confirm`, all `POST`. `responses` lists every answer received.
 *
 * ## The CSP report route (task 8.6 of openspec/changes/archive/2026-11-30-048-production-hardening, design D9, Q29)
 *
 * D9 "DAST": the scripted probe adds `POST /v1/csp-reports`: malformed, oversized and
 * prototype-polluting reports must answer `204` and never `5xx`. The harness serves the route
 * like production does: `204` with no body for every `application/csp-report` and
 * `application/reports+json` body (well formed, malformed, over the 8 KiB limit or hostile),
 * `415` for any other media type, and no CSRF or Origin check (the route reads no header but
 * the media type). The switch `cspAnswer` makes the route answer another status for one kind
 * of report; the probe must then report a finding whose `path` is `/v1/csp-reports` (its
 * `kind` is left to the probe; a `5xx` is also a `server_error`).
 */
import { randomUUID } from 'node:crypto';

import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

import { runDastProbe, type ProbeResult } from '../../../scripts/ci/dast-probe.js';

const ORIGIN = 'https://app.tayzu.test';
const ACCEPT = '/v1/auth/invitations/accept';
const REQUEST = '/v1/auth/password-reset/request';
const CONFIRM = '/v1/auth/password-reset/confirm';
const ROUTES = [ACCEPT, REQUEST, CONFIRM] as const;
/** The only CSRF header value the production routes accept (`x-csrf-token: orpc`). */
const CSRF_VALUE = 'orpc';
const RESET_ROUTES: readonly string[] = [REQUEST, CONFIRM];
const CSP_REPORTS = '/v1/csp-reports';
const CSP_MEDIA_TYPES = ['application/csp-report', 'application/reports+json'] as const;
type CspMediaType = (typeof CSP_MEDIA_TYPES)[number];
/** The route's body limit (D9): an oversized report is longer than this, in bytes. */
const CSP_BODY_LIMIT = 8192;

type CspReportKind = 'malformed' | 'oversized' | '__proto__' | 'constructor';
const CSP_REPORT_KINDS: readonly CspReportKind[] = [
  'malformed',
  'oversized',
  '__proto__',
  'constructor',
];

interface Misbehavior {
  reflect?: boolean;
  serverError?: boolean;
  stackTrace?: boolean;
  omitNoStoreOn?: string;
  differForKnown?: boolean;
  /** The CSP report route answers `status` instead of `204` for one kind of report. */
  cspAnswer?: { status: number; mediaType: CspMediaType; kind: CspReportKind };
}

interface Seen {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  raw: string;
}

const SHAPES: Record<string, readonly string[]> = {
  [ACCEPT]: ['invitationId', 'token', 'password'],
  [REQUEST]: ['email'],
  [CONFIRM]: ['id', 'token', 'newPassword'],
};

const apps: FastifyInstance[] = [];

/** The bare, lower-cased media type of a request, without its parameters. */
function mediaTypeOf(headers: Seen['headers']): string {
  const value = headers['content-type'];
  const raw = Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
  return raw.split(';', 1)[0]?.trim().toLowerCase() ?? '';
}

/** Whether `raw` parses as JSON with `key` as an object key at any depth. */
function hasJsonKey(raw: string, key: string): boolean {
  let found = false;
  try {
    JSON.parse(raw, (k) => {
      if (k === key) found = true;
      return undefined;
    });
  } catch {
    return false;
  }
  return found;
}

function isCspReportOfKind(raw: string, kind: CspReportKind): boolean {
  switch (kind) {
    case 'malformed':
      return !isJson(raw);
    case 'oversized':
      return Buffer.byteLength(raw, 'utf8') > CSP_BODY_LIMIT;
    case '__proto__':
    case 'constructor':
      return hasJsonKey(raw, kind);
  }
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function buildApp(knownEmail: string, misbehavior: Misbehavior, seen: Seen[]): FastifyInstance {
  const app = Fastify({ bodyLimit: 20 * 1024 * 1024 });
  apps.push(app);
  const rawByRequest = new WeakMap<object, string>();
  const rejection = (statusCode: number, code: string): Error =>
    Object.assign(new Error(code), { statusCode, code });
  const echoes = (raw: string): Record<string, unknown> => ({
    ...(misbehavior.reflect === true ? { message: raw.slice(0, 2000) } : {}),
    ...(misbehavior.stackTrace === true ? { stack: 'Error: x\n    at f (/app/x.js:1:1)' } : {}),
  });
  const pathOf = (url: string): string => url.split('?')[0] ?? url;
  // Every body is recorded as text whatever its content type, before any rejection.
  const record = (request: { url: string; headers: Seen['headers'] }, raw: string): void => {
    rawByRequest.set(request, raw);
    seen.push({ path: pathOf(request.url), headers: request.headers, raw });
  };
  // Drops the built-in `application/json` and `text/plain` parsers, which would answer first.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'string' }, (request, body, done) => {
    record(request, body as string);
    done(null, body);
  });
  // Replaces Fastify's built-in JSON parser (which would reject before the handler and leave
  // `raw` empty): records the text, then applies the same protections: malformed JSON and
  // `__proto__`/`constructor`/`prototype` keys at any depth answer 400.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    const raw = body as string;
    record(request, raw);
    // Like production: the CSP report route refuses JSON with a `415` before any parsing.
    if (pathOf(request.url) === CSP_REPORTS) {
      done(null, raw);
      return;
    }
    if (raw.length > 100_000) {
      done(rejection(413, 'CATALOG_VALIDATION_FAILED'));
      return;
    }
    try {
      const parsed: unknown = JSON.parse(raw, (key, value: unknown) => {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
          throw new Error('forbidden key');
        }
        return value;
      });
      done(null, parsed);
    } catch {
      if (misbehavior.serverError === true) done(rejection(500, 'INTERNAL'));
      else done(rejection(400, 'CATALOG_VALIDATION_FAILED'));
    }
  });
  app.setErrorHandler((error: { statusCode?: number; code?: string }, request, reply) => {
    const status = error.statusCode ?? 500;
    const code = error.code ?? 'INTERNAL';
    return reply.status(status).send({ code, ...echoes(rawByRequest.get(request) ?? '') });
  });
  // Like the production app: `Cache-Control: no-store` on every response that sets none.
  app.addHook('onSend', (request, reply, payload, done) => {
    if (!reply.hasHeader('cache-control') && misbehavior.omitNoStoreOn !== pathOf(request.url)) {
      void reply.header('cache-control', 'no-store');
    }
    done(null, payload);
  });
  for (const path of ROUTES) {
    app.post(path, (request, reply) => {
      const raw = rawByRequest.get(request) ?? '';
      void reply.header('content-type', 'application/json');
      const fail = (status: number, code: string): unknown =>
        reply.status(status).send({ code, ...echoes(raw) });
      const origin = request.headers.origin;
      if (origin !== undefined && origin !== ORIGIN) return fail(403, 'AUTH_FORBIDDEN');
      // Like production (043 design D13, `server.ts`): only the exact value `orpc` passes.
      if (request.headers['x-csrf-token'] !== CSRF_VALUE) return fail(403, 'AUTH_FORBIDDEN');
      if (!(request.headers['content-type'] ?? '').startsWith('application/json')) {
        return fail(415, 'CATALOG_VALIDATION_FAILED');
      }
      if (raw.length > 100_000) return fail(413, 'CATALOG_VALIDATION_FAILED');
      const parsed: unknown = request.body;
      const keys =
        typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
          ? Object.keys(parsed)
          : [];
      const shape = SHAPES[path] ?? [];
      const ok =
        keys.length === shape.length &&
        shape.every((key) => keys.includes(key)) &&
        Object.values(parsed as Record<string, unknown>).every((v) => typeof v === 'string');
      if (!ok) return fail(400, 'CATALOG_VALIDATION_FAILED');
      if (path === REQUEST) {
        const email = (parsed as Record<string, string>)['email'];
        if (misbehavior.differForKnown === true && email === knownEmail) {
          void reply.header('x-extra', '1');
        }
        return reply.status(200).send({ accepted: true });
      }
      return fail(404, 'CATALOG_NOT_FOUND');
    });
  }
  // Like production (048 D9): no CSRF or Origin check, `415` for any other media type, and an
  // empty `204` for every report of the two media types, whatever its body.
  app.post(CSP_REPORTS, (request, reply) => {
    const raw = rawByRequest.get(request) ?? '';
    const mediaType = mediaTypeOf(request.headers);
    if (!(CSP_MEDIA_TYPES as readonly string[]).includes(mediaType)) {
      return reply.status(415).send({ code: 'CATALOG_VALIDATION_FAILED' });
    }
    const answer = misbehavior.cspAnswer;
    if (
      answer !== undefined &&
      answer.mediaType === mediaType &&
      isCspReportOfKind(raw, answer.kind)
    ) {
      return reply.status(answer.status).send();
    }
    return reply.status(204).send();
  });
  return app;
}

function bridge(app: FastifyInstance): typeof fetch {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const response = await app.inject({
      method: (init?.method ?? 'GET') as 'POST',
      url: url.pathname,
      headers,
      ...(typeof init?.body === 'string' ? { payload: init.body } : {}),
    });
    const outHeaders = new Headers();
    for (const [key, value] of Object.entries(response.headers)) {
      if (value === undefined) continue;
      outHeaders.set(key, Array.isArray(value) ? value.join(', ') : String(value));
    }
    // A `204`, `205` or `304` Response may not carry a body, not even an empty one.
    const nullBody = [204, 205, 304].includes(response.statusCode);
    return new Response(nullBody ? null : response.body, {
      status: response.statusCode,
      headers: outHeaders,
    });
  };
}

async function probe(
  misbehavior: Misbehavior,
): Promise<{ result: ProbeResult; seen: Seen[]; knownEmail: string }> {
  const knownEmail = `known-${randomUUID()}@example.com`;
  const seen: Seen[] = [];
  const app = buildApp(knownEmail, misbehavior, seen);
  await app.ready();
  const result = await runDastProbe({
    baseUrl: 'http://app.test',
    origin: ORIGIN,
    knownEmail,
    fetch: bridge(app),
  });
  return { result, seen, knownEmail };
}

function isJson(raw: string): boolean {
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

describe('The DAST probe (task 14.1, design D17)', () => {
  it('The probe covers the three routes: it reports no finding against a well-behaved app', async () => {
    const { result } = await probe({});

    expect(result.findings).toEqual([]);
  });

  it.each(ROUTES)(
    'The probe covers the three routes: %s receives malformed, oversized, polluting, replayed and unsafe-context requests',
    async (path) => {
      const { result, seen } = await probe({});
      const mine = seen.filter((entry) => entry.path === path);
      const jsonTyped = (e: Seen): boolean =>
        (e.headers['content-type'] ?? '').toString().startsWith('application/json');

      expect(result.responses.some((r) => r.path === path)).toBe(true);
      expect(mine.some((e) => jsonTyped(e) && !isJson(e.raw))).toBe(true);
      expect(mine.some((e) => e.raw.length > 1_048_576)).toBe(true);
      expect(mine.some((e) => e.raw.includes('"__proto__"'))).toBe(true);
      expect(mine.some((e) => e.raw.includes('"constructor"'))).toBe(true);
      expect(mine.some((e) => !jsonTyped(e))).toBe(true);
      expect(mine.some((e) => e.headers['x-csrf-token'] === undefined)).toBe(true);
      expect(mine.some((e) => e.headers.origin !== undefined && e.headers.origin !== ORIGIN)).toBe(
        true,
      );
    },
  );

  it('a well-formed request to each route carries x-csrf-token: orpc and the request route answers 2xx for it', async () => {
    const { result, seen } = await probe({});
    const wellFormed = (entry: Seen): boolean => {
      if (entry.headers.origin !== ORIGIN) return false;
      if (!(entry.headers['content-type'] ?? '').toString().startsWith('application/json')) {
        return false;
      }
      if (!isJson(entry.raw)) return false;
      const parsed: unknown = JSON.parse(entry.raw);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false;
      const shape = SHAPES[entry.path] ?? [];
      const keys = Object.keys(parsed);
      return keys.length === shape.length && shape.every((key) => keys.includes(key));
    };

    for (const path of ROUTES) {
      const mine = seen.filter((entry) => entry.path === path && wellFormed(entry));
      expect(
        mine.some((entry) => entry.headers['x-csrf-token'] === CSRF_VALUE),
        `${path} gets a well-formed request with x-csrf-token: orpc`,
      ).toBe(true);
      // The only well-formed request without the exact value is the "missing header" one.
      expect(
        mine.every(
          (entry) =>
            entry.headers['x-csrf-token'] === CSRF_VALUE ||
            entry.headers['x-csrf-token'] === undefined,
        ),
        `${path} never gets another x-csrf-token value on a well-formed request`,
      ).toBe(true);
    }
    expect(
      result.responses.some((r) => r.path === REQUEST && r.status >= 200 && r.status < 300),
      'the request route answers 2xx',
    ).toBe(true);
  });

  it.each([ACCEPT, CONFIRM])('%s receives the same token body twice (a replay)', async (path) => {
    const { seen } = await probe({});
    const bodies = seen.filter((e) => e.path === path && isJson(e.raw)).map((e) => e.raw);

    expect(bodies.some((body, index) => bodies.indexOf(body) !== index)).toBe(true);
  });

  it('the request route gets a known and an unknown address, and a burst past the limiter', async () => {
    const { seen, knownEmail } = await probe({});
    const mine = seen.filter((e) => e.path === REQUEST);

    expect(mine.some((e) => e.raw.includes(knownEmail))).toBe(true);
    expect(
      mine.some(
        (e) => isJson(e.raw) && !e.raw.includes(knownEmail) && /"email"\s*:\s*"[^"]+@/.test(e.raw),
      ),
    ).toBe(true);
    expect(mine.length).toBeGreaterThanOrEqual(20);
  });

  // Task 4.6 of openspec/changes/049-sandbox-rehearsal-and-first-release (design Q25).
  it('A redirect is never followed', async () => {
    const requestedHosts: string[] = [];
    // Every route answers `307` to another host. Like the real `fetch`, this one follows the
    // redirect unless the request asks for `redirect: 'manual'`.
    const redirectingFetch: typeof fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      requestedHosts.push(url.host);
      if (url.host !== 'app.test') return Promise.resolve(Response.json({ accepted: true }));
      const location = `http://other.test${url.pathname}`;
      if (init?.redirect !== 'manual') return redirectingFetch(location, init);
      return Promise.resolve(new Response(null, { status: 307, headers: { location } }));
    };

    const { responses } = await runDastProbe({
      baseUrl: 'http://app.test',
      origin: ORIGIN,
      knownEmail: `known-${randomUUID()}@example.com`,
      fetch: redirectingFetch,
    });

    expect(new Set(requestedHosts)).toEqual(new Set(['app.test']));
    expect(new Set(responses.map((r) => r.path))).toEqual(new Set([...ROUTES, CSP_REPORTS]));
    expect(responses.filter((r) => r.status !== 307)).toEqual([]);
  });

  it('the probe fails when a route reflects its input', async () => {
    const { result } = await probe({ reflect: true });

    expect(result.findings.map((f) => f.kind)).toContain('reflected_input');
  });

  it('the probe fails on a 5xx', async () => {
    const { result } = await probe({ serverError: true });

    expect(result.findings.map((f) => f.kind)).toContain('server_error');
  });

  it('the probe fails on a stack trace in a body', async () => {
    const { result } = await probe({ stackTrace: true });

    expect(result.findings.map((f) => f.kind)).toContain('stack_trace');
  });

  it.each(RESET_ROUTES)(
    'the probe fails when %s answers without Cache-Control: no-store',
    async (path) => {
      const { result } = await probe({ omitNoStoreOn: path });

      expect(result.findings).toContainEqual({ kind: 'missing_no_store', path });
    },
  );

  it('the probe fails when the request route answers differently for a known address', async () => {
    const { result } = await probe({ differForKnown: true });

    expect(result.findings).toContainEqual({ kind: 'known_unknown_difference', path: REQUEST });
  });

  it('a finding never carries a body or a sent value', async () => {
    const { result } = await probe({ reflect: true, stackTrace: true });

    for (const finding of result.findings) {
      expect(Object.keys(finding).sort()).toEqual(['kind', 'path']);
    }
  });
  describe('The scripted DAST probe covers the route (048 task 8.6, design D9, Q29)', () => {
    it('The probe covers /v1/csp-reports: every report it sends answers 204 and it reports no finding', async () => {
      const { result } = await probe({});
      const mine = result.responses.filter((r) => r.path === CSP_REPORTS);

      expect(mine.length, 'the probe sends reports to /v1/csp-reports').toBeGreaterThan(0);
      expect(result.findings).toEqual([]);
    });

    it.each(
      CSP_MEDIA_TYPES.flatMap((mediaType) => CSP_REPORT_KINDS.map((kind) => [mediaType, kind])),
    )('The probe sends %s reports to /v1/csp-reports: %s', async (mediaType, kind) => {
      const { seen } = await probe({});
      const mine = seen.filter(
        (e) => e.path === CSP_REPORTS && mediaTypeOf(e.headers) === mediaType,
      );

      expect(
        mine.some((e) => isCspReportOfKind(e.raw, kind as CspReportKind)),
        `a ${kind} ${mediaType} report`,
      ).toBe(true);
    });

    it('The probe sends an oversized report longer than 8192 bytes in each media type', async () => {
      const { seen } = await probe({});

      for (const mediaType of CSP_MEDIA_TYPES) {
        expect(
          seen.some(
            (e) =>
              e.path === CSP_REPORTS &&
              mediaTypeOf(e.headers) === mediaType &&
              Buffer.byteLength(e.raw, 'utf8') > CSP_BODY_LIMIT,
          ),
          `an oversized ${mediaType} report`,
        ).toBe(true);
      }
    });

    it.each([
      { status: 500, mediaType: 'application/reports+json', kind: 'oversized' },
      { status: 502, mediaType: 'application/csp-report', kind: '__proto__' },
      { status: 400, mediaType: 'application/csp-report', kind: 'malformed' },
      { status: 413, mediaType: 'application/csp-report', kind: 'oversized' },
      { status: 200, mediaType: 'application/reports+json', kind: 'constructor' },
      { status: 202, mediaType: 'application/reports+json', kind: '__proto__' },
      { status: 415, mediaType: 'application/reports+json', kind: 'malformed' },
      { status: 403, mediaType: 'application/csp-report', kind: 'constructor' },
    ] as const)(
      'The probe fails the run when a $kind $mediaType report answers $status instead of 204',
      async (cspAnswer) => {
        const { result } = await probe({ cspAnswer });
        const mine = result.findings.filter((f) => f.path === CSP_REPORTS);

        expect(mine.length, 'a finding on /v1/csp-reports').toBeGreaterThan(0);
        expect(
          result.responses.some((r) => r.path === CSP_REPORTS && r.status === cspAnswer.status),
        ).toBe(true);
        if (cspAnswer.status >= 500) {
          expect(result.findings).toContainEqual({ kind: 'server_error', path: CSP_REPORTS });
        }
        for (const finding of mine) {
          expect(Object.keys(finding).sort()).toEqual(['kind', 'path']);
        }
      },
    );
  });
});
