/**
 * `POST /v1/integrations/github/webhook` (004 design D6): the events of the GitHub App. The route is
 * public and its signature is its only credential: it reads no cookie, session or token. In this
 * order: the limit of the address, the size, the signature over the raw bytes, the delivery id, and
 * only then the body. It stores what the event points at, never the body, and no answer tells
 * whether somebody connected the installation or whether the delivery is a repeated one.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

import { withIdentitySpan } from '@tayzu/auth';
import type { createPool } from '@tayzu/db';
import { emitWebhookRejected, readGithubEvent, storeEvent } from '@tayzu/integrations';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { createRequestBudget, withinAddressBudget, type RequestBudget } from './request-budget.js';

export const GITHUB_WEBHOOK_PATH = '/v1/integrations/github/webhook';

const BODY_LIMIT = 1024 * 1024;
/** The keys that each limit remembers. */
const MAX_BUDGET_ENTRIES = 10_000;
const DELIVERY_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

interface RateLimit {
  readonly max: number;
  readonly timeWindowMs: number;
}

export interface GithubWebhookRateLimits {
  readonly address: RateLimit;
  readonly installation: RateLimit;
}

/** GitHub sends the events of every installation from the same addresses. */
const DEFAULT_RATE_LIMITS: GithubWebhookRateLimits = {
  address: { max: 3000, timeWindowMs: 60_000 },
  installation: { max: 300, timeWindowMs: 60_000 },
};

export interface GithubWebhookOptions {
  /** Running as `tayzu_app`, which can store an event and not read one. */
  readonly pool: ReturnType<typeof createPool>;
  /** One, or two while it rotates. `null` without the App: the route is only a `404`. */
  readonly secrets: readonly string[] | null;
  readonly rateLimits?: GithubWebhookRateLimits | undefined;
}

/** The status and the code of each outcome, which is also the attribute of the span. */
const ANSWERS = {
  accepted: { status: 202 },
  /** An event that nobody reads. */
  ignored: { status: 202 },
  invalid: { status: 400, code: 'BAD_REQUEST' },
  unauthorized: { status: 401, code: 'UNAUTHORIZED' },
  rate_limited: { status: 429, code: 'TOO_MANY_REQUESTS' },
} as const;

type Outcome = keyof typeof ANSWERS;

const budgetOf = ({ max, timeWindowMs }: RateLimit): RequestBudget =>
  createRequestBudget({ max, windowMs: timeWindowMs, maxEntries: MAX_BUDGET_ENTRIES });

/** A header that came more than once is not one of GitHub. */
function headerOf({ headers }: FastifyRequest, name: string): string {
  const value = headers[name];
  return typeof value === 'string' ? value : '';
}

function isSigned(body: Buffer, signature: string, secrets: readonly string[]): boolean {
  const given = Buffer.from(signature);
  return secrets.some((secret) => {
    const digest = createHmac('sha256', secret).update(body).digest('hex');
    const expected = Buffer.from(`sha256=${digest}`);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** `undefined` when it is not JSON. */
function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** Registers the route in its own scope, so its parser changes no other route. */
export async function registerGithubWebhookRoute(
  app: FastifyInstance,
  { pool, secrets, rateLimits = DEFAULT_RATE_LIMITS }: GithubWebhookOptions,
): Promise<void> {
  if (secrets === null) {
    // Explicit, so the `/v1/*` catch-all never answers for it.
    app.post(GITHUB_WEBHOOK_PATH, (_request, reply) =>
      reply.status(404).send({ defined: false, code: 'NOT_FOUND', status: 404 }),
    );
    return;
  }
  const addresses = budgetOf(rateLimits.address);
  const installations = budgetOf(rateLimits.installation);

  const receive = async (request: FastifyRequest): Promise<Outcome> => {
    const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    if (!isSigned(body, headerOf(request, 'x-hub-signature-256'), secrets)) {
      return 'unauthorized';
    }
    const deliveryId = headerOf(request, 'x-github-delivery');
    if (!DELIVERY_ID.test(deliveryId)) return 'invalid';
    const content = parseJson(body);
    if (content === undefined) return 'invalid';
    const event = readGithubEvent(headerOf(request, 'x-github-event'), content);
    if (event === null) return 'ignored';
    if (!installations.take(event.externalId)) return 'rate_limited';
    await storeEvent(pool, { ...event, kind: 'github', deliveryId });
    return 'accepted';
  };

  /** The answer to a request, with its telemetry: an outcome, and nothing of the request. */
  async function answer(decide: () => Outcome | Promise<Outcome>) {
    const outcome = await withIdentitySpan(
      'integrations.webhook',
      // `failed` stays when the event could not be stored.
      { 'tayzu.integration.kind': 'github', 'tayzu.integration.outcome': 'failed' },
      async (span) => {
        const decided = await decide();
        span.setAttributes({ 'tayzu.integration.outcome': decided });
        return decided;
      },
    );
    const { status, ...error } = ANSWERS[outcome];
    if ('code' in error) emitWebhookRejected();
    return { status, body: 'code' in error ? { defined: false, ...error, status } : {} };
  }

  await app.register((scope, _opts, done) => {
    scope.removeAllContentTypeParsers();
    // The bytes as they came: they are what GitHub signs.
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_request, body, parsed) => {
        parsed(null, body);
      },
    );
    scope.post(
      GITHUB_WEBHOOK_PATH,
      {
        bodyLimit: BODY_LIMIT,
        // Before the body is read.
        onRequest: async (request, reply) => {
          if (withinAddressBudget(addresses, request.ip)) return undefined;
          const { status, body } = await answer(() => 'rate_limited');
          return reply.status(status).send(body);
        },
      },
      async (request, reply) => {
        const { status, body } = await answer(() => receive(request));
        return reply.status(status).send(body);
      },
    );
    done();
  });
}
