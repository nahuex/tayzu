/**
 * `POST /v1/csp-reports` (048 design D9, Q10, Q26): the same-origin endpoint of the CSP
 * `report-uri` and `report-to` directives. Browsers send reports unauthenticated, so the
 * route is public and spoofable: it never reads a cookie, a session or any header but the
 * media type, counts each report by its mapped directive only, writes no log record, and
 * always answers `204` with no body, whether the report is well formed, malformed, hostile,
 * larger than its 8 KiB limit or over its sender's per-address budget.
 */
import { recordIdentityMetric } from '@tayzu/auth';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { parseCspReport } from './csp-report.js';
import { clientIpKey } from './identity/client-ip-key.js';

export const CSP_REPORTS_PATH = '/v1/csp-reports';

/** D9: the two report media types; any parameter (`; charset=utf-8`) is allowed. */
export const CSP_REPORT_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'application/csp-report',
  'application/reports+json',
]);

/** D9: the scope's `bodyLimit`, checked before any parsing. */
const CSP_REPORT_BODY_LIMIT = 8192;

const CSP_VIOLATIONS_METRIC = 'tayzu.web.csp_violations';
const CSP_DIRECTIVE = 'tayzu.web.csp.directive';

/** A per-key budget of reports in a fixed window, over a store of bounded size (D9, Q26). */
export interface CspReportBudget {
  /** Spends one report from `key`'s bucket: `true` within the budget, `false` over it. */
  take(key: string): boolean;
  /** How many keys the store holds now; never above `maxEntries`. */
  readonly size: number;
}

export interface CspReportBudgetOptions {
  /** Reports per window per key. */
  readonly max: number;
  /** The window, in milliseconds. */
  readonly windowMs: number;
  /** The cap on keys; the least recently used key is evicted past it. */
  readonly maxEntries: number;
}

/** Q26, fixed in code: 60 reports per 60 seconds per address, over at most 10 000 addresses. */
export const CSP_REPORT_BUDGET: CspReportBudgetOptions = Object.freeze({
  max: 60,
  windowMs: 60_000,
  maxEntries: 10_000,
});

interface BudgetWindow {
  readonly startedAt: number;
  count: number;
}

/**
 * An in-process LRU of per-key fixed windows (D9: "another store with an explicit cap"). A
 * `Map` keeps insertion order, so re-inserting a key on every `take`, refused or not, makes
 * its first key the least recently used one, which a new key past the cap evicts.
 */
export function createCspReportBudget(options: CspReportBudgetOptions): CspReportBudget {
  const { max, windowMs, maxEntries } = options;
  for (const value of [max, windowMs, maxEntries]) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new RangeError('CSP report budget options must be positive integers');
    }
  }
  const windows = new Map<string, BudgetWindow>();
  return {
    take(key: string): boolean {
      const now = Date.now();
      const existing = windows.get(key);
      windows.delete(key);
      const current =
        existing !== undefined && now - existing.startedAt < windowMs
          ? existing
          : { startedAt: now, count: 0 };
      windows.set(key, current);
      if (existing === undefined && windows.size > maxEntries) {
        const leastRecentlyUsed = windows.keys().next();
        if (leastRecentlyUsed.done !== true) {
          windows.delete(leastRecentlyUsed.value);
        }
      }
      if (current.count >= max) {
        return false;
      }
      current.count += 1;
      return true;
    },
    get size(): number {
      return windows.size;
    },
  };
}

/** The bare, lower-cased media type of a request, without its parameters. */
export function mediaTypeOf(request: FastifyRequest): string {
  return (request.headers['content-type'] ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
}

/**
 * Registers the route in its own encapsulated scope, so its parsers and its error handler
 * change nothing for any other route. The `/v1` media-type hook refuses every other body type
 * on this path with its `415` before the scope runs.
 */
export async function registerCspReportsRoute(
  app: FastifyInstance,
  budget: CspReportBudget,
): Promise<void> {
  await app.register((scope, _opts, done) => {
    // D9: the scope parses its two media types only; the inherited JSON and `*` parsers are
    // removed, so no other body is ever parsed here.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      [...CSP_REPORT_MEDIA_TYPES],
      { parseAs: 'string', bodyLimit: CSP_REPORT_BODY_LIMIT },
      (_request, body, parsed) => {
        parsed(null, body);
      },
    );
    // D9: the body-limit and parse errors, and any other error of the route, answer the
    // same empty `204`; nothing is counted and nothing is logged.
    scope.setErrorHandler(async (_error, _request, reply) => reply.status(204).send());
    // D9, Q26: one unit of the sender's budget per request, spent before the body is read.
    // Over the budget (or without a usable address: fail closed) the report is dropped with
    // the same empty `204`, uncounted and with no rate-limit event.
    const onRequest = async (request: FastifyRequest, reply: FastifyReply) => {
      if (!withinBudget(budget, request.ip)) {
        return reply.status(204).send();
      }
      return undefined;
    };
    scope.post(CSP_REPORTS_PATH, { onRequest }, async (request, reply) => {
      try {
        const body: unknown = request.body;
        if (typeof body === 'string') {
          for (const directive of parseCspReport(mediaTypeOf(request), body)) {
            recordIdentityMetric(CSP_VIOLATIONS_METRIC, 1, { [CSP_DIRECTIVE]: directive });
          }
        }
      } catch {
        // Swallowed on purpose: a report never changes the answer and is never logged.
      }
      return reply.status(204).send();
    });
    done();
  });
}

function withinBudget(budget: CspReportBudget, address: string): boolean {
  let key: string;
  try {
    key = clientIpKey(address);
  } catch {
    return false;
  }
  return budget.take(key);
}
