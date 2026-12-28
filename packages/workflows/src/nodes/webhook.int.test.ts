/**
 * Integration tests for tasks 6.4, 7.3 and 8.3 of 006-workflow-engine-core (design D9, D10, D11): the
 * webhook, through `executeRun` with the real PostgreSQL and jq. With a fake `send` for what it asks,
 * and with a real receiver for the scenarios of `specs/workflows/spec.md`.
 *
 * A report is written in its row: the route that receives it is of task 8.2.
 */
import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { readCallbackKeys, readCallbackToken } from '../callbacks/token.js';
import { webhook, type Json } from '../definition/__fixtures__/definition.js';
import { after, chain, gate, minutes, type RunSeed } from '../engine/__fixtures__/engine-world.js';
import { type NodeContext, NodeFailure } from '../engine/node-executor.js';
import { linksOf, logsOf } from '../logs/__fixtures__/stored-logs.js';
import { type NodeWorld, openNodeWorld } from './__fixtures__/node-world.js';
import {
  answer,
  HOST,
  neverAnswers,
  PUBLIC_ADDRESS,
  type Receiver,
  type Reply,
  startReceiver,
} from './__fixtures__/receiver.js';
import { createSendRequest, type SendRequest } from './send-request.js';
import { createSigningKey, signRequest } from './signature.js';
import { createWebhookExecutor } from './webhook.js';

type Asked = Parameters<SendRequest>[0];
type Answered = Awaited<ReturnType<SendRequest>>;

const CALLBACK_URL = 'https://api.example.com/v1/workflow-callbacks';
const KEYS = readCallbackKeys(randomBytes(32).toString('base64'));
const HOUR = minutes(60);
const ASYNC = { synchronized: false };
const CALLBACK = {
  url: '{{ .workflowNodeRun.callbackUrl }}',
  token: '{{ .workflowNodeRun.callbackToken }}',
};

/** Different as it is, in JSON, in a URL and in base64. */
const SECRET = 'a readable "value" / of the test';
const SECRETS = {
  DEPLOY_TOKEN: SECRET,
  PATH_PART: 'readable-part-of-the-path',
  BODY_PART: 'readable-part-of-the-body',
  NOT_NAMED: 'readable-and-not-named',
};
const AUTHORIZATION = { Authorization: 'Bearer {{ .secrets.DEPLOY_TOKEN }}' };
const SECRET_FORMS = [
  SECRET,
  JSON.stringify({ token: SECRET }),
  encodeURIComponent(SECRET),
  Buffer.from(SECRET).toString('base64'),
];
const MASKED_FORMS = ['***', '{"token":"***"}', '***', '***'];

let world: NodeWorld;
let receiver: Receiver;

beforeAll(async () => {
  [world, receiver] = await Promise.all([openNodeWorld(), startReceiver()]);
}, 120_000);

afterAll(async () => {
  await Promise.all([world.db.close(), receiver.close()]);
});

beforeEach(async () => {
  await world.reset();
  receiver.reset();
});

/** To the receiver, whatever the name resolves to. */
const sendsTo = (address: string): SendRequest =>
  createSendRequest({
    lookup: () => Promise.resolve([{ address, family: 4 }]),
    connection: () => receiver.connection,
  });

interface Options extends Partial<RunSeed> {
  readonly send?: SendRequest;
  readonly signingKey?: string;
}

/** A queued run, and the workers that execute its webhooks. */
async function start(
  definition: Json,
  { send = sendsTo(PUBLIC_ADDRESS), signingKey, ...seed }: Options = {},
) {
  const { tenantId, runId } = await world.queued(definition, seed);
  const opened: {
    readonly tenantId: string;
    readonly names: readonly string[];
    readonly since: Date | undefined;
  }[] = [];
  const secrets = { haveChanged: false };
  const refused: NodeContext[] = [];
  const answers: unknown[] = [];
  const executor = createWebhookExecutor({
    send,
    secrets: {
      open: (tenant: string, names: Iterable<string>, since?: Date) => {
        const asked = [...names];
        opened.push({ tenantId: tenant, names: asked, since });
        if (secrets.haveChanged && since !== undefined) {
          return Promise.reject(new NodeFailure('secret_changed'));
        }
        const all = new Map<string, string>(Object.entries(SECRETS));
        return Promise.resolve(new Map(asked.map((name) => [name, all.get(name) ?? ''])));
      },
      signingKey: () => Promise.resolve(signingKey),
    },
    callbacks: { url: CALLBACK_URL, keys: KEYS },
    now: world.clock.now,
    onAddressRefused: (context: NodeContext) => {
      refused.push(context);
    },
    onAnswer: (result: unknown) => {
      answers.push(result);
    },
  });
  return {
    tenantId,
    runId,
    opened,
    secrets,
    refused,
    answers,
    work: (worker?: 0 | 1) => world.work({ WEBHOOK: executor }, worker),
    stored: () => world.stored(runId),
  };
}

type Started = Awaited<ReturnType<typeof start>>;

/** Executes the run once. */
async function play(definition: Json, options?: Options) {
  const started = await start(definition, options);
  await started.work();
  return { ...started, ...(await started.stored()) };
}

const OK: Answered = { status: 200, contentType: 'application/json', text: '{}' };

/** What the node asks for, with a `send` that is not real. The names of the headers in small letters. */
async function asks(
  config: Json,
  { answered = OK, ...options }: Options & { answered?: Answered } = {},
) {
  const requests: Asked[] = [];
  const send: SendRequest = (request: Asked) => {
    requests.push(request);
    return Promise.resolve(answered);
  };
  const played = await play(chain(webhook('hook', config)), { ...options, send });
  const [request] = requests;
  if (request === undefined || requests.length > 1) throw new Error('it did not ask once');
  const headers = Object.entries(request.headers).map(
    ([name, value]) => [name.toLowerCase(), value] as const,
  );
  const names = headers.map(([name]) => name);
  expect(names, 'a header is there once').toEqual([...new Set(names)]);
  return { ...played, request, headers: Object.fromEntries(headers), node: played.nodes['hook'] };
}

async function reportTo({ stored }: Started, report: unknown): Promise<void> {
  await world.db.report((await stored()).nodes['hook']?.id ?? '', report);
}

/** Nothing that is stored has it, not even as JSON writes it. */
function expectHidden(stored: unknown, value: string): void {
  const text = JSON.stringify(stored);
  expect(text).not.toContain(value);
  expect(text).not.toContain(JSON.stringify(value).slice(1, -1));
}

const bodyOf = (index: number): unknown => JSON.parse(receiver.requests[index]?.body ?? '');

describe('6.4 what a webhook asks for', () => {
  it('cannot execute again', () => {
    const executor = createWebhookExecutor({
      send: sendsTo(PUBLIC_ADDRESS),
      secrets: {
        open: () => Promise.resolve(new Map<string, string>()),
        signingKey: () => Promise.resolve(undefined),
      },
      callbacks: { url: CALLBACK_URL, keys: KEYS },
    });
    expect(executor.repeatable).toBe(false);
  });

  it('the address, the method, the headers and a body as JSON, with its templates', async () => {
    const { request, headers, node } = await asks({
      url: `https://${HOST}/{{ .outputs.trigger.replicas }}?node={{ .workflowNodeRun.identifier }}`,
      method: 'PUT',
      headers: { 'X-Replicas': 'has {{ .outputs.trigger.replicas }}' },
      body: { count: '{{ .outputs.trigger.replicas }}', list: ['a', 1, null] },
    });

    expect(request).toMatchObject({
      url: `https://${HOST}/3?node=hook`,
      host: HOST,
      method: 'PUT',
      timeoutMs: 10_000,
    });
    expect(JSON.parse(request.body)).toEqual({ count: 3, list: ['a', 1, null] });
    expect(headers).toEqual({
      'user-agent': 'Tayzu',
      'content-type': 'application/json',
      'x-replicas': 'has 3',
      'webhook-id': node?.id,
      'webhook-timestamp': String(Math.floor(world.clock.at.getTime() / 1000)),
    });
  });

  it('a body that is a text goes as it is', async () => {
    const { request, headers } = await asks({ body: 'replicas: {{ .outputs.trigger.replicas }}' });

    expect(request.body).toBe('replicas: 3');
    expect(headers['content-type']).toBe('text/plain; charset=utf-8');
  });

  it('without a body it is empty, has no type, and its signature is of the empty text', async () => {
    const key = createSigningKey();

    const { request, headers, node } = await asks({ method: 'GET' }, { signingKey: key });

    expect(request.body).toBe('');
    expect(headers).not.toHaveProperty('content-type');
    const timestamp = Number(headers['webhook-timestamp']);
    expect(headers['webhook-signature']).toBe(
      signRequest({ id: node?.id ?? '', timestamp, body: '', key }),
    );
  });

  it('the headers of the definition win over those of the platform', async () => {
    const { headers } = await asks({
      headers: { 'Content-Type': 'application/vnd.example+json', 'User-Agent': 'Deployer' },
      body: { a: 1 },
    });

    expect(headers).toMatchObject({
      'content-type': 'application/vnd.example+json',
      'user-agent': 'Deployer',
    });
  });

  it('an expression that fails in it sends nothing', async () => {
    const { run, answers } = await play(
      chain(webhook('hook', { headers: { 'X-A': '{{ error("no") }}' } })),
    );

    expect(run).toMatchObject({ state: 'failed', reason: 'expression_failed' });
    expect(answers).toEqual([]);
    expect(receiver.connections()).toBe(0);
  });

  it.each([
    ['JSON', 'application/json; charset=utf-8', '{"id":7}', { id: 7 }],
    ['JSON that is not', 'application/json', '{"id":', '{"id":'],
    ['a text', 'text/plain', '{"id":7}', '{"id":7}'],
  ])('its output has the status and the body: %s', async (_name, contentType, text, body) => {
    const { node } = await asks({}, { answered: { status: 200, contentType, text } });

    expect(node?.output).toEqual({ status: 200, body });
  });
});

describe('6.4 the synchronous webhook', () => {
  it.each([200, 204, 299])('%i succeeds', async (status) => {
    receiver.answers(answer(status));

    const { run, nodes, answers } = await play(chain(webhook('hook')));

    expect(run.state).toBe('succeeded');
    expect(nodes['hook']).toMatchObject({ state: 'succeeded', output: { status, body: '' } });
    expect(nodes['hook']?.request).toEqual({ method: 'POST', host: HOST, status });
    expect(answers).toEqual([status]);
  });

  it.each([300, 400, 404, 500, 503])('%i fails, and says what it answered', async (status) => {
    receiver.answers(answer(status, { why: 'closed' }));

    const { run, nodes, answers } = await play(chain(webhook('hook')));

    const reason = 'http_status';
    expect(run).toMatchObject({ state: 'failed', reason, failed_node: 'hook' });
    expect(nodes['hook']?.output).toEqual({ status, body: { why: 'closed' }, error: { reason } });
    expect(nodes['hook']?.request).toEqual({ method: 'POST', host: HOST, status });
    expect(answers).toEqual([status]);
    expect(receiver.requests).toHaveLength(1);
  });

  it('A redirect: the node fails, and nothing is sent to the other address', async () => {
    receiver.answers(answer(302, 'moved', { location: `https://${HOST}/other` }));

    const { nodes } = await play(chain(webhook('hook')));

    expect(nodes['hook']).toMatchObject({
      state: 'failed',
      reason: 'http_status',
      output: { status: 302, body: 'moved' },
    });
    expect(receiver.requests.map(({ path }) => path)).toEqual(['/']);
  });

  it.each([
    ['request_timeout', neverAnswers],
    ['response_too_large', answer(200, 'a'.repeat(256 * 1024 + 1))],
  ] satisfies [string, Reply][])('Too slow or too large: %s', async (reason, reply) => {
    receiver.answers(reply);
    const real = sendsTo(PUBLIC_ADDRESS);
    const asked: number[] = [];
    // It asks for 10 seconds, and the test does not wait for them.
    const send: SendRequest = (request: Asked) => {
      asked.push(request.timeoutMs);
      return real({ ...request, timeoutMs: reason === 'request_timeout' ? 300 : 10_000 });
    };

    const { run, nodes, answers } = await play(chain(webhook('hook')), { send });

    expect(asked).toEqual([10_000]);
    expect(run).toMatchObject({ state: 'failed', reason, failed_node: 'hook' });
    expect(nodes['hook']?.output).toEqual({ error: { reason } });
    expect(nodes['hook']?.request).toMatchObject({ method: 'POST', host: HOST });
    expect(answers).toEqual([reason]);
  });

  it('A private address: the node fails, no connection opens, and it is told once', async () => {
    const { tenantId, run, nodes, refused } = await play(chain(webhook('hook')), {
      send: sendsTo('10.0.0.7'),
    });

    const reason = 'address_refused';
    expect(run).toMatchObject({ state: 'failed', reason, failed_node: 'hook' });
    expect(nodes['hook']?.output).toEqual({ error: { reason } });
    expect(receiver.connections()).toBe(0);
    expect(refused.map((context) => [context.run.tenantId, context.nodeRunId])).toEqual([
      [tenantId, nodes['hook']?.id],
    ]);
  });

  it('A failure that does not matter: with onFailure: continue the next node reads it', async () => {
    receiver.answers((response, received) =>
      answer(received.path === '/first' ? 500 : 200)(response, received),
    );

    const { run } = await play(
      chain(
        webhook('hook', { url: `https://${HOST}/first`, onFailure: 'continue' }),
        webhook('next', { body: { why: '{{ .outputs.hook.error.reason }}' } }),
      ),
    );

    expect(run.state).toBe('succeeded');
    expect(receiver.requests).toHaveLength(2);
    expect(bodyOf(1)).toEqual({ why: 'http_status' });
  });

  it('The signature: it is of what the receiver got', async () => {
    const key = createSigningKey();

    await play(chain(webhook('hook', { body: { name: 'señal' } })), { signingKey: key });

    const [received] = receiver.requests;
    const id = received?.headers['webhook-id'] as string;
    const timestamp = Number(received?.headers['webhook-timestamp']);
    expect(received?.headers['webhook-signature']).toBe(
      signRequest({ id, timestamp, body: received?.body ?? '', key }),
    );
  });

  it('A worker that dies during a webhook: it is interrupted, and the receiver got one', async () => {
    const held = gate();
    receiver.answers(async (response, received) => {
      await held.pass();
      await answer(200, { late: true })(response, received);
    });
    const started = await start(chain(webhook('hook'), webhook('next')));
    const dying = started.work(0);
    await Promise.race([held.reached, dying]);
    const sent = (await started.stored()).nodes['hook']?.started_at;

    world.loseTheLease();
    await started.work(1);
    const ended = await started.stored();
    held.open();
    await dying;

    // A secret that is changed in between was not the one of the request (007 design D4).
    expect(sent).toBeInstanceOf(Date);
    expect(ended.nodes['hook']?.started_at).toEqual(sent);
    const reason = 'interrupted';
    expect(ended.run).toMatchObject({ state: 'failed', reason, failed_node: 'hook' });
    expect(ended.nodes['hook']).toMatchObject({ state: 'failed', reason });
    expect(await started.stored()).toEqual(ended);
    expect(receiver.requests).toHaveLength(1);
  });
});

describe('7.3 the secrets in a webhook', () => {
  it('Use a secret: the receiver gets the value, and the run does not show it', async () => {
    const { tenantId, run, nodes, opened } = await play(
      chain(
        webhook('hook', {
          url: `https://${HOST}/{{ .secrets.PATH_PART }}`,
          headers: AUTHORIZATION,
          body: { part: '{{ .secrets.BODY_PART }}' },
        }),
      ),
    );

    expect(run.state).toBe('succeeded');
    expect(receiver.requests[0]).toMatchObject({
      path: `/${SECRETS.PATH_PART}`,
      headers: { authorization: `Bearer ${SECRET}` },
    });
    expect(bodyOf(0)).toEqual({ part: SECRETS.BODY_PART });
    for (const value of Object.values(SECRETS)) expectHidden({ run, nodes }, value);
    expect(nodes['hook']?.request).toEqual({ method: 'POST', host: HOST, status: 200 });
    expect(new Set(opened.map((one) => one.tenantId))).toEqual(new Set([tenantId]));
    expect(new Set(opened.flatMap(({ names }) => names))).toEqual(
      new Set(['DEPLOY_TOKEN', 'PATH_PART', 'BODY_PART']),
    );
  });

  it.each([
    ['JSON', 200, SECRET_FORMS, MASKED_FORMS],
    ['a text', 200, `got Bearer ${SECRET}`, 'got Bearer ***'],
    ['a failure', 500, SECRET_FORMS, MASKED_FORMS],
  ])('The receiver sends it back: %s', async (_name, status, body, masked) => {
    receiver.answers(answer(status, body));

    const { run, nodes } = await play(chain(webhook('hook', { headers: AUTHORIZATION })));

    expect(nodes['hook']?.output).toMatchObject({ status, body: masked });
    expectHidden({ run, nodes }, SECRET);
  });

  it('A report sends it back: the output has *** in each form', async () => {
    receiver.answers(answer(202));
    const started = await start(chain(webhook('hook', { ...ASYNC, headers: AUTHORIZATION })));
    await started.work();
    await reportTo(started, { status: 'SUCCESS', output: { forms: SECRET_FORMS } });

    await started.work(1);

    const { run, nodes } = await started.stored();
    expect(run.state).toBe('succeeded');
    expect(nodes['hook']?.output).toEqual({
      status: 202,
      body: '',
      report: { forms: MASKED_FORMS },
    });
    // With the one that arrived: it is not kept.
    expectHidden({ run, nodes }, SECRET);
  });
});

describe('8.3 the asynchronous webhook', () => {
  it.each([
    ['of the definition', { timeoutMinutes: 30 }, minutes(30)],
    ['of 24 hours', {}, 24 * HOUR],
  ])('waits a time %s, with a token that lives an hour more', async (_name, config, wait) => {
    const answered = { status: 202, contentType: 'application/json', text: '{"accepted":true}' };
    const { tenantId, runId, run, node, request, answers } = await asks(
      { ...ASYNC, ...config, body: CALLBACK },
      { answered },
    );

    const deadline = after(world.clock.at, wait);
    expect(request.timeoutMs).toBe(5_000);
    expect(run).toMatchObject({ state: 'waiting', wait_until: deadline });
    expect(node).toMatchObject({
      state: 'waiting',
      deadline,
      output: { status: 202, body: { accepted: true } },
      request: { method: 'POST', host: HOST, status: 202 },
    });
    expect(answers).toEqual([202]);

    const { url, token } = JSON.parse(request.body) as { url: unknown; token: string };
    expect(url).toBe(CALLBACK_URL);
    expect(readCallbackToken(token, KEYS, world.clock.at)).toEqual({
      tenantId,
      runId,
      nodeRunId: node?.id,
      expiresAt: after(deadline, HOUR),
    });
  });

  it('a synchronous one has no address and no token for a report', async () => {
    const { request } = await asks({ body: CALLBACK });

    expect(JSON.parse(request.body)).toEqual({ url: null, token: null });
  });

  it('one that is not accepted does not wait', async () => {
    receiver.answers(answer(500));

    const { run, nodes } = await play(chain(webhook('hook', ASYNC)));

    expect(run).toMatchObject({ state: 'failed', reason: 'http_status' });
    expect(nodes['hook']).toMatchObject({ state: 'failed', reason: 'http_status' });
  });

  it('a receiver that sends the token back', async () => {
    receiver.answers((response, received) =>
      answer(202, JSON.parse(received.body))(response, received),
    );

    const { run, nodes } = await play(chain(webhook('hook', { ...ASYNC, body: CALLBACK })));

    const { token } = bodyOf(0) as { token: string };
    expect(nodes['hook']?.output).toEqual({
      status: 202,
      body: { url: CALLBACK_URL, token: '***' },
    });
    expectHidden({ run, nodes }, token);
  });

  it('It reports a success: the run continues, and the next node can read it', async () => {
    receiver.answers(answer(202, { accepted: true }));
    const started = await start(
      chain(
        webhook('hook', ASYNC),
        webhook('next', { body: { link: '{{ .outputs.hook.report.link }}' } }),
      ),
    );
    await started.work();
    expect((await started.stored()).run.state).toBe('waiting');
    expect(receiver.requests).toHaveLength(1);

    const output = { link: 'https://ci.example.com/7' };
    await reportTo(started, { status: 'SUCCESS', output });
    await started.work(1);

    const { run, nodes } = await started.stored();
    expect(run.state).toBe('succeeded');
    expect(nodes['hook']).toMatchObject({ state: 'succeeded', reason: null });
    expect(nodes['hook']?.output).toEqual({
      status: 202,
      body: { accepted: true },
      report: output,
    });
    expect(nodes['hook']?.request).toEqual({ method: 'POST', host: HOST, status: 202 });
    expect(receiver.requests).toHaveLength(2);
    expect(bodyOf(1)).toEqual(output);
  });

  it.each([
    ['a success without an output', { status: 'SUCCESS' }, { report: null }],
    [
      'a failure',
      { status: 'FAILED', output: { why: 'tests' } },
      { report: { why: 'tests' }, error: { reason: 'reported_failure' } },
    ],
  ])('it reports %s', async (_name, report, expected) => {
    receiver.answers(answer(202));
    const started = await start(chain(webhook('hook', ASYNC)));
    await started.work();
    await reportTo(started, report);
    await started.work(1);

    const { run, nodes } = await started.stored();
    const hasFailed = 'error' in expected;
    expect(run).toMatchObject({
      state: hasFailed ? 'failed' : 'succeeded',
      reason: hasFailed ? 'reported_failure' : null,
    });
    expect(nodes['hook']?.output).toEqual({ status: 202, body: '', ...expected });
  });

  it.each([
    ['fail', { state: 'failed', reason: 'timeout', failed_node: 'hook' }, 1],
    ['continue', { state: 'succeeded', reason: null }, 2],
  ])('It never reports: with onTimeout: %s', async (onTimeout, end, requests) => {
    receiver.answers(answer(202));
    const started = await start(
      chain(webhook('hook', { ...ASYNC, onTimeout, timeoutMinutes: 5 }), webhook('next')),
    );
    await started.work();

    world.clock.at = after(world.clock.at, minutes(5));
    await started.work(1);

    const { run, nodes } = await started.stored();
    expect(run).toMatchObject(end);
    expect(nodes['hook']).toMatchObject({
      state: 'failed',
      reason: 'timeout',
      output: { error: { reason: 'timeout' } },
    });
    expect(receiver.requests).toHaveLength(requests);
  });

  it('One that arrives before the node waits: it is not lost', async () => {
    const report = { status: 'SUCCESS', output: { fast: true } };
    receiver.answers(async (response, received) => {
      const { token } = JSON.parse(received.body) as { token: string };
      const claims = readCallbackToken(token, KEYS, world.clock.at);
      await world.db.report(claims?.nodeRunId ?? '', report);
      await answer(202)(response, received);
    });
    const started = await start(chain(webhook('hook', { ...ASYNC, body: CALLBACK })));
    await started.work();
    expect((await started.stored()).run.state).toBe('queued');

    await started.work(1);

    const { run, nodes } = await started.stored();
    expect(run.state).toBe('succeeded');
    expect(nodes['hook']?.output).toEqual({ status: 202, body: '', report: { fast: true } });
    expect(receiver.requests).toHaveLength(1);
  });
});

describe('5.3 a secret that changed while the step waited (007 design D4)', () => {
  it('the report cannot be shown: the step fails with secret_changed', async () => {
    receiver.answers(answer(202));
    const started = await start(chain(webhook('hook', { ...ASYNC, headers: AUTHORIZATION })));
    await started.work();
    started.secrets.haveChanged = true;
    await reportTo(started, { status: 'SUCCESS', output: { forms: SECRET_FORMS } });

    await started.work(1);

    const { run, nodes } = await started.stored();
    expect(run).toMatchObject({ state: 'failed', reason: 'secret_changed', failed_node: 'hook' });
    expectHidden({ run, nodes }, SECRET);
    // The request takes the value of now, and the report that of the request.
    expect(started.opened[0]?.since).toBeUndefined();
    expect(started.opened.at(-1)?.since).toEqual(nodes['hook']?.started_at);
  });
});

describe('5.4 the links and the lines of the step (007 design D4)', () => {
  const CI = 'https://ci.example.com';
  const NOT_VALID = { level: 'WARN', message: 'A link of the step was not valid' };
  const TOO_LATE = { level: 'WARN', message: 'The report did not arrive in time' };

  /** What Tayzu says of the step: it is shown at once. */
  async function saidOf({ stored }: Pick<Started, 'stored'>) {
    const rows = await logsOf(world.db, (await stored()).nodes['hook']?.id ?? '');
    for (const { shown, content } of rows) {
      expect({ shown, source: content.source }).toEqual({ shown: true, source: 'tayzu' });
    }
    return rows.flatMap(({ content }) => content.lines);
  }
  const ownLinks = async ({ stored }: Pick<Started, 'stored'>) =>
    (await linksOf(world.db, (await stored()).nodes['hook']?.id ?? ''))?.own;

  it.each([
    ['succeeds', 'succeeded', 200, {}],
    ['fails', 'failed', 500, {}],
    ['starts to wait', 'waiting', 202, ASYNC],
  ])(
    'its links are filled in when it %s, without the token',
    async (_when, state, status, config) => {
      receiver.answers(answer(status, { id: 7 }));
      const played = await play(
        chain(
          webhook('hook', {
            ...config,
            links: [
              `${CI}/runs/{{ .result.body.id }}`,
              `${CI}/{{ .workflowNodeRun | keys | join("-") }}`,
            ],
          }),
        ),
      );

      expect(played.nodes['hook']?.state).toBe(state);
      const links = await ownLinks(played);
      expect(links).toEqual([`${CI}/runs/7`, expect.stringContaining('identifier')]);
      expect(links?.[1]).not.toContain('callbackToken');
      expect(await saidOf(played)).toEqual([]);
    },
  );

  it('they are filled in again with the report', async () => {
    receiver.answers(answer(202));
    const links = [`${CI}/runs/{{ .result.report.run }}`];
    const started = await start(chain(webhook('hook', { ...ASYNC, links })));
    await started.work();
    expect(await ownLinks(started)).toEqual([`${CI}/runs/`]);
    await reportTo(started, { status: 'FAILED', output: { run: 42 } });
    await started.work(1);

    expect(await ownLinks(started)).toEqual([`${CI}/runs/42`]);
  });

  it.each([
    ['begins with `javascript:`', '{{ .result.body.link }}', 'javascript:alert(1)'],
    [
      'has a user and a password',
      '{{ .result.body.link }}',
      ['https://', 'someone:word', '@ci.example.com'].join(''),
    ],
    ['has an expression that fails', `${CI}/{{ error("no") }}`, ''],
  ])('A link that is not one: it %s', async (_what, template, link) => {
    receiver.answers(answer(200, { link }));

    const played = await play(chain(webhook('hook', { links: [template, `${CI}/good`] })));

    expect(played.run.state).toBe('succeeded');
    expect(await ownLinks(played)).toEqual([`${CI}/good`]);
    expect(await saidOf(played)).toEqual([NOT_VALID]);
  });

  it('with `verbose` it says what it asked, and until when it waits, with no path or header', async () => {
    receiver.answers(answer(202, 'body-of-the-answer'));
    const started = await start(
      chain(
        webhook('hook', {
          ...ASYNC,
          verbose: true,
          timeoutMinutes: 5,
          url: `https://${HOST}/a-path?q=a-query`,
          headers: { 'X-Named': 'a-header', ...AUTHORIZATION },
          body: { text: 'a-body' },
        }),
      ),
    );
    await started.work();

    const until = after(world.clock.at, minutes(5));
    const asked = [
      {
        level: 'INFO',
        message: expect.stringMatching(
          new RegExp(`^The request POST to ${HOST} was answered with 202, in \\d+ ms$`),
        ) as string,
      },
      { level: 'INFO', message: `Waits for the report until ${until.toISOString()}` },
    ];
    expect(await saidOf(started)).toEqual(asked);

    world.clock.at = until;
    await started.work(1);
    expect(await saidOf(started)).toEqual([...asked, TOO_LATE]);
  });

  it('with `verbose` it says that a request had no answer', async () => {
    const played = await play(chain(webhook('hook', { verbose: true })), {
      send: sendsTo('10.0.0.7'),
    });

    const message = expect.stringMatching(
      new RegExp(`^The request POST to ${HOST} had no answer`),
    ) as string;
    expect(await saidOf(played)).toEqual([{ level: 'ERROR', message }]);
  });

  it('without it, it only says that the report did not arrive', async () => {
    receiver.answers(answer(202));
    const started = await start(chain(webhook('hook', { ...ASYNC, timeoutMinutes: 5 })));
    await started.work();
    expect(await saidOf(started)).toEqual([]);

    world.clock.at = after(world.clock.at, minutes(5));
    await started.work(1);
    expect(await saidOf(started)).toEqual([TOO_LATE]);
  });
});
