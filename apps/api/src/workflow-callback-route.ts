/**
 * `POST /v1/workflow-callbacks` (006 design D10): the report of a webhook, and
 * `POST /v1/workflow-callbacks/logs` (007 design D4): what its receiver says before it. Both are public
 * and the token is their only credential: it reads no cookie, session or other token. In this order: the
 * limit of the address, the size, the token, and only then the body and the database. It says nothing
 * of why a token is not good, nor of the run.
 */
import { withIdentitySpan } from '@tayzu/auth';
import type { createPool } from '@tayzu/db';
import {
  type CallbackClaims,
  type CallbackKeys,
  emitCallbackRejected,
  readCallbackToken,
  readLogs,
  readReport,
  storeLogs,
  storeReport,
  WORKFLOW_CALLBACK_PATH,
  WORKFLOW_LOGS_PATH,
} from '@tayzu/workflows';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { createRequestBudget, withinAddressBudget } from './request-budget.js';

/** That of the output of a node. */
const BODY_LIMIT = 256 * 1024;
/** 100 lines of the longest ones, and some room. */
const LOGS_BODY_LIMIT = 512 * 1024;
/** The addresses that the limit remembers. */
const MAX_BUDGET_ENTRIES = 10_000;

export interface CallbackRateLimit {
  readonly max: number;
  readonly timeWindowMs: number;
}

/** That of the webhook of GitHub: a shared runner reports for many organizations. */
const DEFAULT_RATE_LIMIT: CallbackRateLimit = { max: 3000, timeWindowMs: 60_000 };

export interface WorkflowCallbackOptions {
  /** Running as `tayzu_app`. */
  readonly pool: ReturnType<typeof createPool>;
  /** `null` without them: the route is only a `404`. */
  readonly keys: CallbackKeys | null;
  /** Of each route: the lines never take the place of the reports. */
  readonly rateLimit?: CallbackRateLimit | undefined;
}

/** The status and the code of each outcome, which is also the attribute of the span. */
const ANSWERS = {
  accepted: { status: 202 },
  invalid: { status: 400, code: 'BAD_REQUEST' },
  unauthorized: { status: 401, code: 'UNAUTHORIZED' },
  /** The node ended, or somebody reported before. */
  late: { status: 409, code: 'WORKFLOW_CALLBACK_REFUSED' },
  /** The step has all the lines that it can have. It goes on. */
  full: { status: 409, code: 'WORKFLOW_LOG_FULL' },
  rate_limited: { status: 429, code: 'TOO_MANY_REQUESTS' },
} as const;

type Outcome = keyof typeof ANSWERS;

/** What it does with the body of who has a good token. */
type Receive = (claims: CallbackClaims, text: string) => Promise<Outcome>;

function tokenOf({ headers: { authorization = '' } }: FastifyRequest): string {
  return /^Bearer (\S+)$/i.exec(authorization)?.[1] ?? '';
}

/** Registers the route in its own scope, so its parser changes no other route. */
export async function registerWorkflowCallbackRoute(
  app: FastifyInstance,
  { pool, keys, rateLimit = DEFAULT_RATE_LIMIT }: WorkflowCallbackOptions,
): Promise<void> {
  if (keys === null) {
    for (const path of [WORKFLOW_CALLBACK_PATH, WORKFLOW_LOGS_PATH]) {
      // Explicit, so the `/v1/*` catch-all never answers for it.
      app.post(path, (_request, reply) =>
        reply.status(404).send({ defined: false, code: 'NOT_FOUND', status: 404 }),
      );
    }
    return;
  }

  const receiveReport: Receive = async (claims, text) => {
    const report = readReport(text);
    if (report === undefined) return 'invalid';
    return (await storeReport(pool, claims, report)) ? 'accepted' : 'late';
  };
  const receiveLogs: Receive = async (claims, text) => {
    const received = readLogs(text);
    return received ? storeLogs(pool, claims, received) : 'invalid';
  };

  /** The answer to a request, with its telemetry: an outcome, and nothing of the request. */
  async function answer(decide: () => Outcome | Promise<Outcome>) {
    const outcome = await withIdentitySpan(
      'workflows.callback',
      // `failed` stays when the report could not be stored.
      { 'tayzu.workflow.outcome': 'failed' },
      async (span) => {
        const decided = await decide();
        span.setAttributes({ 'tayzu.workflow.outcome': decided });
        return decided;
      },
    );
    const { status, ...error } = ANSWERS[outcome];
    if ('code' in error) emitCallbackRejected();
    return { status, body: 'code' in error ? { defined: false, ...error, status } : {} };
  }

  await app.register((scope, _opts, done) => {
    scope.removeAllContentTypeParsers();
    // As it came: nothing is parsed before the token is checked.
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'string' },
      (_request, body, parsed) => {
        parsed(null, body);
      },
    );
    const register = (path: string, bodyLimit: number, receive: Receive): void => {
      const addresses = createRequestBudget({
        max: rateLimit.max,
        windowMs: rateLimit.timeWindowMs,
        maxEntries: MAX_BUDGET_ENTRIES,
      });
      scope.post(
        path,
        {
          bodyLimit,
          // Before the body is read.
          onRequest: async (request, reply) => {
            if (withinAddressBudget(addresses, request.ip)) return undefined;
            const { status, body } = await answer(() => 'rate_limited');
            return reply.status(status).send(body);
          },
        },
        async (request, reply) => {
          const { status, body } = await answer(() => {
            const claims = readCallbackToken(tokenOf(request), keys, new Date());
            if (claims === undefined) return 'unauthorized';
            return receive(claims, typeof request.body === 'string' ? request.body : '');
          });
          return reply.status(status).send(body);
        },
      );
    };
    register(WORKFLOW_CALLBACK_PATH, BODY_LIMIT, receiveReport);
    register(WORKFLOW_LOGS_PATH, LOGS_BODY_LIMIT, receiveLogs);
    done();
  });
}
