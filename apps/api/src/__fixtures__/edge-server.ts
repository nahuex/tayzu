/**
 * A local stand-in for a deployed edge (`049` tasks 4.1 and 4.2), for
 * `rehearsal-edge-probe.test.ts`: `node:https` listeners on 127.0.0.1 behind the throwaway
 * test CA of `@tayzu/auth`'s SMTP relay (nothing here relaxes TLS). One listener is the public
 * host, one the Front Door default domain, one a foreign host that must never be contacted.
 *
 * It answers as the platform does: the WAF first (`403`, no app header), then the `Host`
 * routing, then the app: `isSpaPath` paths answer the page and count against the SPA
 * fallback's per-replica bucket (`x-ratelimit-*`, 300 a minute), `/v1/*` answers `401`,
 * `/healthz` answers `200`, anything else the `404`.
 */
import { readFileSync } from 'node:fs';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';

import type { TestProject } from 'vitest/node';

import setupCertificates, {
  type SmtpTestCertPaths,
} from '../../../../packages/auth/src/identity/email/__fixtures__/smtp-test-certs.global-setup.js';
import { isSpaPath } from '../spa-paths.js';

/** Generates the certificates; `remove` deletes them. */
export function edgeCertificates(): { paths: SmtpTestCertPaths; remove: () => void } {
  let paths: SmtpTestCertPaths | undefined;
  const project = {
    provide: (_key: string, value: SmtpTestCertPaths): void => {
      paths = value;
    },
  };
  const remove = setupCertificates(project as unknown as TestProject);
  if (paths === undefined) throw new Error('the certificate setup provided no paths');
  return { paths, remove };
}

/** The policy headers of `server.ts` (003 D10, 048 D9), with their exact values. */
export const POLICY_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy':
    "default-src 'self';script-src 'self';style-src 'self' 'nonce-dGVzdC1ub25jZS0xMjM0NQ==';" +
    "img-src 'self';font-src 'self';connect-src 'self';media-src 'none';object-src 'none';" +
    "frame-src 'none';worker-src 'none';manifest-src 'self';base-uri 'none';form-action 'self';" +
    "frame-ancestors 'none';report-uri /v1/csp-reports;report-to csp-endpoint",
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

/** Values the probe must never print. */
export const EDGE_CANARIES = {
  cookie: 'edge-canary-cookie-5b1e',
  header: 'edge-canary-header-77ac',
  body: 'edge-canary-body-c40d',
} as const;

export type AnswerKind = 'page' | 'api' | 'not-found';

export interface EdgeModel {
  /** Changes the headers of one kind of app answer. */
  readonly alter?: (kind: AnswerKind, headers: Record<string, string>) => void;
  /** Which bucket a page request counts in; default: the same one, forged or not. */
  readonly bucketOf?: (forwardedFor: string | undefined) => string;
  /** API replicas behind the edge, round robin, each with its own in-memory buckets. */
  readonly replicas?: number;
  /** Page requests another client behind the same address makes before each of ours. */
  readonly neighbours?: number;
  /** The page limit; `0` answers every page `429`. */
  readonly pageLimit?: number;
  readonly rateLimitHeaders?: boolean;
  /** Who answers a request whose `Host` is not the public one. */
  readonly forgedHost?: 'refused' | 'app' | 'collector' | 'dropped';
  readonly defaultDomain?: 'nothing' | 'app' | 'redirect';
  /** `app`: no rule fires, but the app itself answers `403`. */
  readonly waf?: 'on' | 'off' | 'app';
  /** `/` redirects to the foreign host. */
  readonly redirectAway?: boolean;
  /** Serve a certificate the test CA did not sign. */
  readonly untrusted?: boolean;
}

export interface SeenRequest {
  readonly path: string;
  readonly host: string;
  readonly forwardedFor: string | undefined;
}

export interface RunningEdge {
  readonly targetUrl: string;
  readonly defaultDomainUrl: string;
  readonly seen: SeenRequest[];
  readonly seenByForeignHost: string[];
  close(): Promise<void>;
}

const ATTACK = /<script|\bunion\s+select\b|\bor\s+'?1'?\s*=\s*'?1|\.\.\/|\/etc\/passwd/i;

function decoded(url: string): string {
  try {
    return decodeURIComponent(url.replaceAll('+', ' '));
  } catch {
    return url;
  }
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as AddressInfo).port);
    });
  });
}

export async function startEdge(
  certs: SmtpTestCertPaths,
  model: EdgeModel = {},
): Promise<RunningEdge> {
  const tls = {
    cert: readFileSync(model.untrusted ? certs.untrustedLocalhostCert : certs.localhostCert),
    key: readFileSync(model.untrusted ? certs.untrustedLocalhostKey : certs.localhostKey),
  };
  const limit = model.pageLimit ?? 300;
  const replicas = Array.from({ length: model.replicas ?? 1 }, () => new Map<string, number>());
  const seen: SeenRequest[] = [];
  const seenByForeignHost: string[] = [];
  let nextReplica = 0;
  let publicHost = '';
  let foreignUrl = '';
  let targetUrl = '';

  const edgeAnswer = (res: ServerResponse, status: number, headers: OutgoingHttpHeaders = {}) => {
    res.writeHead(status, { 'content-type': 'text/html', 'x-azure-ref': 'ref', ...headers });
    res.end(`<html>${EDGE_CANARIES.body}</html>`);
  };

  const appAnswer = (
    res: ServerResponse,
    kind: AnswerKind,
    status: number,
    extra: Readonly<Record<string, string>> = {},
  ): void => {
    const headers: Record<string, string> = {
      ...POLICY_HEADERS,
      'cache-control': 'no-store',
      'content-type': kind === 'page' ? 'text/html' : 'application/json',
      'set-cookie': `session=${EDGE_CANARIES.cookie}; Secure; HttpOnly`,
      'x-other': EDGE_CANARIES.header,
      ...extra,
    };
    model.alter?.(kind, headers);
    res.writeHead(status, headers);
    res.end(JSON.stringify({ body: EDGE_CANARIES.body }));
  };

  const page = (req: IncomingMessage, res: ServerResponse): void => {
    const buckets = replicas[nextReplica % replicas.length] ?? new Map<string, number>();
    nextReplica += 1;
    const key = (model.bucketOf ?? (() => 'socket'))(req.headers['x-forwarded-for']?.toString());
    const used = (buckets.get(key) ?? 0) + 1 + (model.neighbours ?? 0);
    buckets.set(key, used);
    const rate: Record<string, string> =
      model.rateLimitHeaders === false
        ? {}
        : {
            'x-ratelimit-limit': String(limit),
            'x-ratelimit-remaining': String(Math.max(0, limit - used)),
            'x-ratelimit-reset': '60',
          };
    if (used > limit) appAnswer(res, 'page', 429, { ...rate, 'retry-after': '60' });
    else if (model.redirectAway) appAnswer(res, 'page', 302, { ...rate, location: foreignUrl });
    else appAnswer(res, 'page', 200, rate);
  };

  const app = (req: IncomingMessage, res: ServerResponse): void => {
    const path = (req.url ?? '/').split('?', 1)[0] ?? '/';
    if (isSpaPath(path) && (req.method === 'GET' || req.method === 'HEAD')) page(req, res);
    else if (path.startsWith('/v1/')) appAnswer(res, 'api', 401);
    else if (path === '/healthz') appAnswer(res, 'api', 200);
    else appAnswer(res, 'not-found', 404);
  };

  /** The OTLP/HTTP receiver of the pinned collector. */
  const collector = (req: IncomingMessage, res: ServerResponse): void => {
    const signal = /^\/v1\/(?:traces|metrics|logs)$/.test((req.url ?? '').split('?', 1)[0] ?? '');
    if (signal && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json', 'x-azure-ref': 'ref' });
      res.end('{"partialSuccess":{}}');
      return;
    }
    res.writeHead(signal ? 405 : 404, { 'content-type': 'text/plain', 'x-azure-ref': 'ref' });
    res.end(signal ? '405 method not allowed, supported: [POST]' : '404 page not found');
  };

  const target = createServer(tls, (req, res) => {
    req.resume();
    const host = req.headers.host ?? '';
    const forwardedFor = req.headers['x-forwarded-for']?.toString();
    seen.push({ path: req.url ?? '', host, forwardedFor });
    if (ATTACK.test(decoded(req.url ?? '')) && model.waf !== 'off') {
      if (model.waf === 'app') appAnswer(res, 'api', 403);
      else edgeAnswer(res, 403);
      return;
    }
    if (host !== publicHost) {
      if (model.forgedHost === 'dropped') req.socket.destroy();
      else if (model.forgedHost === 'app') app(req, res);
      else if (model.forgedHost === 'collector') collector(req, res);
      else edgeAnswer(res, 404);
      return;
    }
    app(req, res);
  });
  const defaultDomain = createServer(tls, (req, res) => {
    req.resume();
    if (model.defaultDomain === 'app') app(req, res);
    else if (model.defaultDomain === 'redirect') edgeAnswer(res, 307, { location: targetUrl });
    else edgeAnswer(res, 404);
  });
  const foreign = createServer(tls, (req, res) => {
    req.resume();
    seenByForeignHost.push(req.url ?? '');
    appAnswer(res, 'page', 200);
  });

  const servers = [target, defaultDomain, foreign];
  const targetPort = await listen(target);
  const defaultPort = await listen(defaultDomain);
  foreignUrl = `https://127.0.0.1:${String(await listen(foreign))}/`;
  publicHost = `localhost:${String(targetPort)}`;
  targetUrl = `https://${publicHost}`;

  return {
    targetUrl,
    defaultDomainUrl: `https://127.0.0.1:${String(defaultPort)}`,
    seen,
    seenByForeignHost,
    async close() {
      await Promise.all(
        servers.map(
          (server) =>
            new Promise<void>((resolve) => {
              server.close(() => {
                resolve();
              });
              server.closeAllConnections();
            }),
        ),
      );
    },
  };
}
