/**
 * Task 8.2 of 006-workflow-engine-core: `POST /v1/workflow-callbacks` (design D10), the report of who
 * received an asynchronous webhook. It covers "Without a token" and "Too many requests" of
 * `specs/auth-and-rbac/spec.md`, "It reports twice" and "A token that is not good" of
 * `specs/workflows/spec.md`, and "An organization that is being deleted" of
 * `specs/org-deletion-and-data-retention/spec.md`. What the engine does with a report is tested in
 * `packages/workflows`.
 *
 * And task 5.2 of 007-workflow-runs-and-execution (design D4): `POST /v1/workflow-callbacks/logs`, the
 * lines of a receiver while it works.
 *
 * The database is of this file only, so nobody else takes its runs or wakes its channel.
 */
// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  answerOf,
  openIntegrationsApp,
  ORIGIN,
  randomIp,
  telemetry,
  telemetryText,
  type Answer,
  type IntegrationsApp,
} from './__fixtures__/integrations-app.js';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createCallbackToken,
  readCallbackKeys,
  type CallbackClaims,
} from '../../../packages/workflows/src/callbacks/token.js';
import {
  after,
  before,
  minutes,
  openEngineDatabase,
  type EngineDatabase,
  type NodeState,
  type Pool,
  type RunState,
  type SeededWorkflow,
} from '../../../packages/workflows/src/engine/__fixtures__/engine-world.js';
import { logsOf } from '../../../packages/workflows/src/logs/__fixtures__/stored-logs.js';
import { WAKE_CHANNEL } from '../../../packages/workflows/src/queue/channel.js';
import { callbackKeyText } from '../../../packages/workflows/src/secrets/__fixtures__/keys.js';
import { workflowKeys } from './__fixtures__/workflow-keys.js';

const PATH = '/v1/workflow-callbacks';
const LOGS_PATH = `${PATH}/logs`;
const LIMIT = 256 * 1024;
const LOGS_LIMIT = 512 * 1024;
const WARN = 13;
/** Text of the receiver that no answer and no telemetry may have. */
const MARKER = 'receiver-marker-51c8';
const SUCCESS = { status: 'SUCCESS', output: { link: MARKER } };

const keys = workflowKeys();
const { current, previous } = keys.callbacks;
if (previous === undefined) throw new Error('the keys have no previous one');

type Headers = Readonly<Record<string, string>>;

/** A node of a run, and the token that its receiver got. */
interface Waiting {
  readonly target: SeededWorkflow;
  readonly runId: string;
  readonly nodeRunId: string;
  readonly claims: CallbackClaims;
  readonly token: string;
}

let db: EngineDatabase;
/** What the application did with its pools since the last test began. */
const asked = { count: 0, fails: false };

/** A pool that counts what is asked of it, and can fail. */
function watched(pool: Pool): Pool {
  return new Proxy(pool, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      const method = value.bind(target) as (...args: unknown[]) => unknown;
      if (property !== 'query' && property !== 'connect') return method;
      return (...args: unknown[]) => {
        asked.count += 1;
        return asked.fails ? Promise.reject(new Error(MARKER)) : method(...args);
      };
    },
  });
}

async function openApp(callbackRateLimit?: { max: number; timeWindowMs: number }) {
  return openIntegrationsApp({
    withGithub: false,
    appPool: watched(db.app),
    authPool: watched(db.owner),
    // The limit of the other routes is smaller: this one has its own.
    bodyLimit: 64 * 1024,
    workflows: { keys, ...(callbackRateLimit && { callbackRateLimit }) },
  });
}

async function post(
  api: IntegrationsApp,
  headers: Headers,
  payload: string | Readable,
  url = PATH,
): Promise<Answer> {
  return answerOf(
    await api.app.app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': randomIp(),
        ...headers,
      },
      payload,
    }),
  );
}

const bearer = (token: string): Headers => ({ authorization: `Bearer ${token}` });

const report = (api: IntegrationsApp, token: string, body: unknown = SUCCESS, headers = {}) =>
  post(api, { ...bearer(token), ...headers }, JSON.stringify(body));

/** Port's body, with a text that nobody but who can see the run may see. */
const LOGS = {
  logs: [{ level: 'WARN', message: MARKER }],
  links: ['https://ci.example.com/runs/42'],
};
const tells = (api: IntegrationsApp, headers: Headers, body: unknown = LOGS) =>
  post(api, headers, typeof body === 'string' ? body : JSON.stringify(body), LOGS_PATH);

const outcome = ({ status, json }: Answer) => ({ status, code: json['code'] });
const REFUSED = { status: 409, code: 'WORKFLOW_CALLBACK_REFUSED' };

/** What a caller can tell of an answer, without what changes in each one. */
function visible({ status, body, headers }: Answer) {
  const changing = new Set(['date', 'content-security-policy']);
  const rest = Object.entries(headers).filter(([name]) => !changing.has(name));
  return { status, body, headers: Object.fromEntries(rest) };
}

/** A run whose node `a` waits for its report, unless `seed` says another thing. */
async function waiting(
  seed: {
    readonly run?: RunState;
    readonly node?: NodeState;
    /** From now. `null` when the node has none yet. */
    readonly deadlineMs?: number | null;
  } = {},
): Promise<Waiting> {
  const { run = 'waiting', node = 'waiting', deadlineMs = minutes(60) } = seed;
  const now = new Date();
  const deadline = deadlineMs === null ? undefined : after(now, deadlineMs);
  const target = await db.workflow();
  const runId = await db.run(target, {
    state: run,
    createdAt: before(now, minutes(5)),
    ...(run === 'waiting' && deadline && { waitUntil: deadline }),
    ...(run === 'running' && { leaseUntil: after(now, minutes(1)), attempts: 1 }),
  });
  const nodeRunId = await db.node(target, runId, 'a', {
    state: node,
    output: { accepted: true },
    ...(deadline && { deadline }),
  });
  const { tenantId } = target;
  // An hour more than the wait.
  const expiresAt = after(deadline ?? now, minutes(60));
  const claims = { tenantId, runId, nodeRunId, expiresAt };
  return { target, runId, nodeRunId, claims, token: createCallbackToken(claims, keys.callbacks) };
}

const stateOf = async ({ runId }: Waiting) => ({
  run: await db.runRow(runId),
  nodes: await db.nodesOf(runId),
});

/** What the channel of the workers says from now on. */
async function listening() {
  const client = await db.owner.connect();
  const heard: (string | undefined)[] = [];
  client.on('notification', ({ payload }) => {
    heard.push(payload);
  });
  await client.query(`listen ${WAKE_CHANNEL}`);
  return {
    heard,
    close: () => {
      client.release(true);
    },
  };
}

/** The outcomes of the spans of the route, in order. They have no other attribute. */
async function outcomes(): Promise<unknown[]> {
  await telemetry().forceFlush();
  return telemetry()
    .spanExporter.getFinishedSpans()
    .filter(({ name }) => name === 'workflows.callback')
    .map(({ attributes }) => attributes['tayzu.workflow.outcome']);
}

async function rejections() {
  await telemetry().forceFlush();
  return telemetry()
    .logExporter.getFinishedLogRecords()
    .filter(({ eventName }) => eventName === 'workflows.callback_rejected')
    .map(({ severityNumber, attributes }) => ({ level: severityNumber, attributes }));
}

beforeAll(async () => {
  db = await openEngineDatabase();
}, 120_000);
afterAll(async () => {
  await db.close();
}, 60_000);

describe('POST /v1/workflow-callbacks (task 8.2, design D10)', () => {
  let api: IntegrationsApp;

  beforeAll(async () => {
    api = await openApp();
  }, 120_000);
  afterAll(async () => {
    await api.close();
  }, 60_000);
  beforeEach(async () => {
    await telemetry().reset();
    Object.assign(asked, { count: 0, fails: false });
  });

  describe('a report that is accepted', () => {
    it('is stored apart, and puts the run in the queue', async () => {
      const one = await waiting();
      const start = Date.now();
      const answer = await report(api, one.token);
      expect({ status: answer.status, body: answer.body }).toEqual({ status: 202, body: '{}' });

      const { run, nodes } = await stateOf(one);
      expect(run).toMatchObject({ state: 'queued', wait_until: null, finished_at: null });
      // The worker ends the node, after it hides the secrets.
      expect(nodes['a']).toMatchObject({
        state: 'waiting',
        report: SUCCESS,
        output: { accepted: true },
        finished_at: null,
      });
      const { reported_at: reportedAt } = nodes['a'] as unknown as { reported_at: Date | null };
      expect(Math.abs((reportedAt?.getTime() ?? 0) - start)).toBeLessThan(minutes(1));
    });

    it.each([
      { status: 'FAILED' },
      { status: 'SUCCESS' },
      { status: 'SUCCESS', output: null },
      { status: 'FAILED', output: [1, 'two', { three: false }] },
    ])('can be %j', async (body) => {
      const one = await waiting();
      expect((await report(api, one.token, body)).status).toBe(202);
      expect((await stateOf(one)).nodes['a']?.report).toEqual(body);
    });

    it('can arrive before the node waits: the run stays with its worker', async () => {
      const one = await waiting({ run: 'running', node: 'started', deadlineMs: null });
      const { run: before } = await stateOf(one);
      expect((await report(api, one.token)).status).toBe(202);
      const { run, nodes } = await stateOf(one);
      expect(run).toEqual(before);
      expect(nodes['a']).toMatchObject({ state: 'started', report: SUCCESS });
    });

    it('changes only its own node and its own run', async () => {
      const [one, other] = [await waiting(), await waiting()];
      const sibling = await db.node(one.target, one.runId, 'b', {
        state: 'waiting',
        deadline: after(new Date(), minutes(60)),
      });
      const untouched = await stateOf(other);
      expect((await report(api, one.token)).status).toBe(202);
      expect(await stateOf(other)).toEqual(untouched);
      expect((await stateOf(one)).nodes['b']).toMatchObject({ id: sibling, report: null });
    });

    it('wakes the workers, with nothing in the message, and one that is refused does not', async () => {
      const [ended, one] = [await waiting({ node: 'succeeded' }), await waiting()];
      const channel = await listening();
      try {
        expect(outcome(await report(api, ended.token))).toEqual(REFUSED);
        expect((await report(api, one.token)).status).toBe(202);
        // The notifications come in the order of the commits.
        await vi.waitFor(() => {
          expect(channel.heard).not.toEqual([]);
        });
        expect(channel.heard).toEqual(['']);
      } finally {
        channel.close();
      }
    });

    it('can have a token of the previous key', async () => {
      const one = await waiting();
      const token = createCallbackToken(one.claims, { current: previous });
      expect((await report(api, token)).status).toBe(202);
      expect((await stateOf(one)).nodes['a']?.report).toEqual(SUCCESS);
    });

    it('A cookie, an origin or a header of another credential changes nothing', async () => {
      const one = await waiting();
      const answer = await report(api, one.token, SUCCESS, {
        cookie: 'better-auth.session_token=not-a-session',
        origin: 'https://another.example',
      });
      expect(answer.status).toBe(202);
      expect((await stateOf(one)).nodes['a']?.report).toEqual(SUCCESS);
    });
  });

  describe('a token that is not accepted', () => {
    async function expectUnauthorized(one: Waiting, headers: Headers): Promise<Answer> {
      const before = await stateOf(one);
      asked.count = 0;
      const answer = await post(api, headers, JSON.stringify(SUCCESS));
      expect(answer.status).toBe(401);
      expect(asked.count, 'the database was asked').toBe(0);
      expect(await stateOf(one)).toEqual(before);
      return answer;
    }

    it('Without a token: 401, and the database is not asked', async () => {
      const one = await waiting();
      const none = await expectUnauthorized(one, {});
      for (const authorization of ['', 'Bearer', 'Bearer ', one.token, `Basic ${one.token}`]) {
        expect(visible(await expectUnauthorized(one, { authorization }))).toEqual(visible(none));
      }
    });

    it('A token that is not good: 401, the database is not asked, and all look the same', async () => {
      const [one, other] = [await waiting(), await waiting()];
      const none = await expectUnauthorized(one, {});
      const [version, payload, signature] = one.token.split('.') as [string, string, string];
      const [, otherPayload] = other.token.split('.') as [string, string, string];
      const altered = `${signature.startsWith('A') ? 'B' : 'A'}${signature.slice(1)}`;
      const past = before(new Date(), 1000);

      for (const [what, token] of [
        ['altered', [version, payload, altered].join('.')],
        ['of another node', [version, otherPayload, signature].join('.')],
        ['without a signature', [version, payload].join('.')],
        [
          'of another environment',
          createCallbackToken(one.claims, readCallbackKeys(callbackKeyText())),
        ],
        ['expired', createCallbackToken({ ...one.claims, expiresAt: past }, { current })],
        ['too long', `${one.token}${'a'.repeat(5000)}`],
        ['other text', MARKER],
      ] as const) {
        const answer = await expectUnauthorized(one, bearer(token));
        expect(visible(answer), what).toEqual(visible(none));
      }
    });

    it('its body is not parsed: the answer is the same for one that is not JSON', async () => {
      const good = await post(api, {}, JSON.stringify(SUCCESS));
      const broken = await post(api, {}, '{"broken": ');
      expect(good.status).toBe(401);
      expect(visible(broken)).toEqual(visible(good));
    });
  });

  describe('a report that is late', () => {
    async function expectRefused(one: Waiting, token = one.token): Promise<Answer> {
      const before = await stateOf(one);
      const answer = await report(api, token, { status: 'FAILED', output: MARKER });
      expect(outcome(answer)).toEqual(REFUSED);
      expect(answer.body).not.toContain(MARKER);
      expect(await stateOf(one)).toEqual(before);
      return answer;
    }

    it('It reports twice: 409, and nothing changes', async () => {
      const one = await waiting();
      expect((await report(api, one.token)).status).toBe(202);
      await expectRefused(one);
      expect((await stateOf(one)).nodes['a']?.report).toEqual(SUCCESS);
    });

    it('It reports twice: one in the hour after the time ended is 409 too', async () => {
      await expectRefused(await waiting({ deadlineMs: -minutes(30) }));
    });

    it('It reports twice: of several at the same time, one is accepted', async () => {
      const one = await waiting();
      const bodies = [1, 2, 3, 4, 5].map((output) => ({ status: 'SUCCESS', output }));
      const answers = await Promise.all(bodies.map((body) => report(api, one.token, body)));
      const statuses = answers.map(({ status }) => status);
      expect([...statuses].sort()).toEqual([202, 409, 409, 409, 409]);
      const accepted = bodies[statuses.indexOf(202)];
      expect((await stateOf(one)).nodes['a']?.report).toEqual(accepted);
    });

    it.each(['succeeded', 'failed'] as const)('the node already %s: 409', async (node) => {
      await expectRefused(await waiting({ run: 'running', node }));
    });

    it('a run that does not exist is 409, as one of another organization', async () => {
      const [one, other] = [await waiting(), await waiting()];
      const tokenOf = (changes: Partial<CallbackClaims>) =>
        createCallbackToken({ ...one.claims, ...changes }, { current });

      const missing = await expectRefused(
        one,
        tokenOf({ runId: randomUUID(), nodeRunId: randomUUID() }),
      );
      for (const changes of [
        { tenantId: other.target.tenantId },
        { runId: other.runId },
        { nodeRunId: other.nodeRunId },
      ]) {
        expect(visible(await expectRefused(one, tokenOf(changes)))).toEqual(visible(missing));
      }
      expect((await stateOf(other)).nodes['a']?.report).toBeNull();
    });

    it('An organization that is being deleted: the report does not continue the run', async () => {
      const one = await waiting();
      await db.deletionMarker(one.target.tenantId, 'pending');
      await expectRefused(one);
    });

    it('an organization whose deletion was cancelled reports again', async () => {
      const one = await waiting();
      await db.deletionMarker(one.target.tenantId, 'cancelled');
      expect((await report(api, one.token)).status).toBe(202);
    });
  });

  describe('the body', () => {
    async function expectInvalid(body: string): Promise<void> {
      const one = await waiting();
      const before = await stateOf(one);
      const answer = await post(api, bearer(one.token), body);
      expect(answer.status, body.slice(0, 80)).toBe(400);
      expect(answer.body).not.toContain(MARKER);
      expect(await stateOf(one)).toEqual(before);
    }

    const nested = (levels: number): string => '['.repeat(levels) + ']'.repeat(levels);

    it.each([
      '',
      'not json',
      `{"status": "SUCCESS", "output": "${MARKER}"`,
      'null',
      '[]',
      '"SUCCESS"',
      '{}',
      `{"output": "${MARKER}"}`,
      `{"status": "${MARKER}"}`,
      '{"status": "success"}',
      '{"status": ["SUCCESS"]}',
      '{"status": "SUCCESS", "tenantId": "another"}',
      '{"status": "SUCCESS", "__proto__": {"output": 1}}',
      '{"status": "SUCCESS", "output": {"a": [{"__proto__": {"b": 1}}]}}',
      '{"status": "SUCCESS", "output": {"constructor": 1}}',
      `{"status": "SUCCESS", "output": ${nested(40)}}`,
      `{"status": "SUCCESS", "output": ${nested(50_000)}}`,
    ])('is refused with 400 (%#)', async (body) => {
      await expectInvalid(body);
    });

    it('can have many levels', async () => {
      const one = await waiting();
      const body = `{"status": "SUCCESS", "output": ${nested(28)}}`;
      expect((await post(api, bearer(one.token), body)).status).toBe(202);
    });

    it.each(['\\u0000', '\\ud800'])(
      'a text that the database cannot store is not an error of ours: %s',
      async (text) => {
        const one = await waiting();
        const body = `{"status": "SUCCESS", "output": "a${text}b"}`;
        expect((await post(api, bearer(one.token), body)).status).toBeLessThan(500);
      },
    );

    const bodyOf = (bytes: number): string => {
      const empty = JSON.stringify({ status: 'SUCCESS', output: '' });
      const body = JSON.stringify({ status: 'SUCCESS', output: 'a'.repeat(bytes - empty.length) });
      expect(Buffer.byteLength(body)).toBe(bytes);
      return body;
    };

    it('256 KiB is accepted', async () => {
      const one = await waiting();
      expect((await post(api, bearer(one.token), bodyOf(LIMIT))).status).toBe(202);
    });

    it('one byte more is 413 before the token is checked, also when it does not say its size', async () => {
      const one = await waiting();
      const before = await stateOf(one);
      const body = bodyOf(LIMIT + 1);
      const chunked = { 'transfer-encoding': 'chunked' };
      for (const headers of [bearer(one.token), {}]) {
        expect((await post(api, headers, body)).status).toBe(413);
        const stream = Readable.from([Buffer.from(body)]);
        expect((await post(api, { ...headers, ...chunked }, stream)).status).toBe(413);
      }
      expect(await stateOf(one)).toEqual(before);
    });
  });

  describe('its telemetry', () => {
    it('each answer has its outcome, each refusal its log, and nothing of the report is there', async () => {
      const [one, late] = [await waiting(), await waiting({ node: 'failed' })];
      const statuses = [
        (await report(api, one.token)).status,
        (await report(api, one.token, { status: MARKER })).status,
        (await post(api, {}, JSON.stringify(SUCCESS))).status,
        (await report(api, late.token)).status,
      ];
      expect(statuses).toEqual([202, 400, 401, 409]);

      expect(await outcomes()).toEqual(['accepted', 'invalid', 'unauthorized', 'late']);
      for (const { name, attributes } of telemetry().spanExporter.getFinishedSpans()) {
        if (name !== 'workflows.callback') continue;
        expect(Object.keys(attributes)).toEqual(['tayzu.workflow.outcome']);
      }
      const rejected = { level: WARN, attributes: {} };
      expect(await rejections()).toEqual([rejected, rejected, rejected]);
      const text = await telemetryText();
      for (const hidden of [MARKER, one.token, one.token.split('.')[2] ?? '']) {
        expect(text).not.toContain(hidden);
      }
    });

    it('a failed store answers 5xx, its span says failed, and the error text is nowhere', async () => {
      const one = await waiting();
      asked.fails = true;
      const answer = await report(api, one.token);
      asked.fails = false;

      expect(answer.status).toBeGreaterThanOrEqual(500);
      expect(answer.body).not.toContain(MARKER);
      expect(await outcomes()).toEqual(['failed']);
      expect(await rejections()).toEqual([]);
      expect(await telemetryText()).not.toContain(MARKER);
    });
  });

  describe('the lines of a receiver (007 task 5.2, design D4)', () => {
    it("Lines while it works: Port's body is stored and not shown, and the report still arrives", async () => {
      const one = await waiting();
      const before = await stateOf(one);

      const answer = await tells(api, bearer(one.token));

      expect({ status: answer.status, body: answer.body }).toEqual({ status: 202, body: '{}' });
      const { logs: lines, links } = LOGS;
      expect(await logsOf(db, one.nodeRunId)).toEqual([
        { seq: 1, shown: false, content: { source: 'receiver', lines, links } },
      ]);
      expect(await stateOf(one)).toEqual(before);
      expect((await report(api, one.token)).status).toBe(202);
      const text = await telemetryText();
      for (const hidden of [MARKER, one.token]) expect(text).not.toContain(hidden);
    });

    it('a token that is not good is 401 before its body and the database', async () => {
      const one = await waiting();
      const past = before(new Date(), 1000);
      const expired = createCallbackToken({ ...one.claims, expiresAt: past }, { current });
      asked.count = 0;
      for (const headers of [{}, bearer(MARKER), bearer(expired)]) {
        for (const body of [LOGS, '{"broken": ']) {
          expect(outcome(await tells(api, headers, body))).toEqual({
            status: 401,
            code: 'UNAUTHORIZED',
          });
        }
      }
      expect(asked.count, 'the database was asked').toBe(0);
    });

    it('After the end it is a conflict, and with 2,000 lines another one', async () => {
      const [ended, full] = [await waiting({ node: 'succeeded' }), await waiting()];
      const lines = Array.from({ length: 2000 }, () => ({ level: 'INFO', message: 'x' }));
      await db.owner.query(
        `insert into workflow_node_log (tenant_id, node_run_id, seq, received_at, content)
         values ($1, $2, 1, now(), $3)`,
        [full.target.tenantId, full.nodeRunId, JSON.stringify({ source: 'receiver', lines })],
      );

      expect(outcome(await tells(api, bearer(ended.token)))).toEqual(REFUSED);
      const refused = await tells(api, bearer(full.token));
      expect(outcome(refused)).toEqual({ status: 409, code: 'WORKFLOW_LOG_FULL' });
      expect(refused.body).not.toContain(MARKER);
      expect((await stateOf(full)).run.state).toBe('waiting');
      expect((await report(api, full.token)).status).toBe(202);
    });

    it('a body that is not good is 400, one of 512 KiB is read, and a larger one is 413', async () => {
      const one = await waiting();
      for (const body of ['not json', '{}', { logs: [{ message: MARKER, level: MARKER }] }]) {
        const answer = await tells(api, bearer(one.token), body);
        expect(answer.status).toBe(400);
        expect(answer.body).not.toContain(MARKER);
      }
      const body = JSON.stringify(LOGS);
      expect((await tells(api, {}, body.padEnd(LOGS_LIMIT + 1))).status).toBe(413);
      expect(await logsOf(db, one.nodeRunId)).toEqual([]);
      expect((await tells(api, bearer(one.token), body.padEnd(LOGS_LIMIT))).status).toBe(202);
    });
  });

  it('by default an address has 3,000 requests a minute', async () => {
    const address = { 'x-forwarded-for': randomIp() };
    for (let sent = 0; sent < 3000; sent += 1) {
      expect((await post(api, address, '{}')).status).toBe(401);
    }
    expect((await post(api, address, '{}')).status).toBe(429);
  }, 120_000);
});

describe('the limit of an address (task 8.2)', () => {
  let api: IntegrationsApp;

  beforeAll(async () => {
    api = await openApp({ max: 3, timeWindowMs: 60_000 });
  }, 120_000);
  afterAll(async () => {
    await api.close();
  }, 60_000);

  it('Too many requests: 429 before anything else, and another address goes on', async () => {
    const one = await waiting();
    const address = { 'x-forwarded-for': randomIp() };
    for (let sent = 0; sent < 3; sent += 1) {
      expect((await post(api, address, '{}')).status).toBe(401);
    }
    const before = await stateOf(one);
    await telemetry().reset();
    asked.count = 0;

    expect((await report(api, one.token, SUCCESS, address)).status).toBe(429);
    expect((await post(api, address, '{}')).status).toBe(429);
    expect((await post(api, address, 'a'.repeat(LIMIT + 1))).status).toBe(429);

    expect(asked.count).toBe(0);
    expect(await stateOf(one)).toEqual(before);
    expect(await outcomes()).toEqual(['rate_limited', 'rate_limited', 'rate_limited']);
    expect(await rejections()).toHaveLength(3);
    expect((await report(api, one.token)).status).toBe(202);
  });

  it('the lines have a limit of their own, so they never take the place of the reports (007 task 5.2)', async () => {
    const one = await waiting();
    const address = { ...bearer(one.token), 'x-forwarded-for': randomIp() };
    for (let sent = 0; sent < 3; sent += 1) {
      expect((await tells(api, address)).status).toBe(202);
    }
    asked.count = 0;
    expect(outcome(await tells(api, address))).toEqual({ status: 429, code: 'TOO_MANY_REQUESTS' });
    expect((await tells(api, address, 'a'.repeat(LOGS_LIMIT + 1))).status).toBe(429);
    expect(asked.count).toBe(0);
    expect((await post(api, address, JSON.stringify(SUCCESS))).status).toBe(202);
  });
});

describe('with the people of an organization (task 8.2)', () => {
  it('the cookie of an administrator is not a token', async () => {
    const api = await openIntegrationsApp({ withGithub: false, workflows: { keys } });
    try {
      const { cookie } = await api.newAdmin();
      const answer = await post(api, { cookie, origin: ORIGIN, 'x-csrf-token': 'orpc' }, '{}');
      expect(answer.status).toBe(401);
      expect(visible(answer)).toEqual(visible(await post(api, { origin: ORIGIN }, '{}')));
    } finally {
      await api.close();
    }
  }, 120_000);

  it('without the keys there is no route, and no secret can be set', async () => {
    const api = await openIntegrationsApp({ withGithub: false });
    try {
      const one = await waiting();
      expect((await report(api, one.token)).status).toBe(404);
      expect((await post(api, {}, '{}')).status).toBe(404);
      expect((await tells(api, bearer(one.token))).status).toBe(404);

      const admin = await api.newAdmin();
      const url = '/v1/workflow-secrets';
      const list = await api.send(admin, { method: 'GET', url });
      expect(list.json).toEqual({ items: [], signingKey: null, available: false });
      const body = { value: 'a value only for this test' };
      const refused = await api.send(admin, { method: 'PUT', url: `${url}/DEPLOY`, body });
      expect(outcome(refused)).toEqual({ status: 409, code: 'WORKFLOW_NOT_AVAILABLE' });
      expect(refused.json).toMatchObject({
        data: { details: { reason: 'secrets_not_configured' } },
      });
    } finally {
      await api.close();
    }
  }, 120_000);
});
