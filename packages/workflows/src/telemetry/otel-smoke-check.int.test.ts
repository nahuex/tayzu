/**
 * `otel-smoke-check` of `@tayzu/workflows` (task 10.3 of 006-workflow-engine-core): what the worker
 * emits is what `./contract.ts` declares, one trace has a run, and no value of a tenant is in any
 * signal (design, "Observability contract"). The span of a report is tested in `apps/api`. The end of
 * a run and the answers of the people are of 055.
 *
 * Everything goes through `createWorkflowProcess`, with the real queue, catalog, Cerbos and jq, and a
 * local receiver. Each test has its own tenants and starts with nothing exported.
 */
import {
  expectOnlyDeclared,
  exportedNames,
  exportedText,
  finished,
  harness,
  logs,
  points,
  spans,
  sumBy,
} from './__fixtures__/exported.js';

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  condition,
  graph,
  link,
  oneWebhook,
  trigger,
  webhook,
  type Json,
} from '../definition/__fixtures__/definition.js';
import { storeLogs } from '../callbacks/store-logs.js';
import { before, chain, entity, gate, minutes } from '../engine/__fixtures__/engine-world.js';
import { logsOf, waitingStep } from '../logs/__fixtures__/stored-logs.js';
import { answer, HOST } from '../nodes/__fixtures__/receiver.js';
import {
  type ReceivedAnswer,
  RequestError,
  type RequestFailure,
  type SendRequest,
} from '../nodes/send-request.js';
import { createWorkflowInputService } from '../service/workflow-inputs.js';
import { failingPool, HOUR, onEvent, onSchedule } from '../triggers/__fixtures__/trigger-world.js';
import {
  hookThenWrite,
  openProcessWorld,
  type ProcessWorld,
} from '../worker/__fixtures__/process-world.js';
import { LOG_EVENTS, METRICS, SPANS } from './contract.js';

const RUN = 'workflows.run.execute';
const NODE = 'workflows.node';
const EVENTS = 'workflows.events';
const CONCLUDE = 'workflows.conclude';
const RESPOND = 'workflowInputs.respond';
/** Those that have attributes or metrics of their own. */
const OF_API: ReadonlySet<string> = new Set([RESPOND, 'workflows.getForm', 'workflows.run']);
const RUNS = 'tayzu.workflows.runs';
const DURATION = 'tayzu.workflows.run.duration';
const NODES = 'tayzu.workflows.nodes';
const REQUESTS = 'tayzu.workflows.webhook.requests';
const RESPONSES = 'tayzu.workflows.responses';
const ANSWERED = 'catalog.security.workflow_input_answered';
const QUEUE_AGE = 'tayzu.workflows.queue.age';
const TENANT = 'tayzu.tenant.id';
const RUN_ID = 'tayzu.workflow.run.id';
const NODE_RUN_ID = 'tayzu.workflow.node_run.id';
const TRIGGER_TYPE = 'tayzu.workflow.trigger_type';
const NODE_TYPE = 'tayzu.workflow.node_type';
const OUTCOME = 'tayzu.workflow.outcome';
const REASON = 'tayzu.workflow.reason';
const COUNT = 'tayzu.workflow.count';

const MARKER = 'tenant-marker-51c8';
const WAIT = { timeout: 15_000, interval: 20 };
/** An address that no webhook can reach. */
const PRIVATE_ADDRESS = '10.0.0.1';
const DAILY = '0 8 * * *';
const ago = (count: number): Date => before(new Date(), minutes(count));

let world: ProcessWorld;

beforeAll(async () => {
  world = await openProcessWorld();
}, 120_000);
afterAll(async () => {
  await world.close();
});
beforeEach(async () => {
  await world.db.empty();
  world.receiver.reset();
  await harness().reset();
});
afterEach(async () => {
  await world.stopAll();
});

const eventually = (check: () => unknown): Promise<unknown> => vi.waitFor(check, WAIT);

const reaches = (runId: string, state: string): Promise<unknown> =>
  eventually(async () => {
    expect(await world.db.runRow(runId)).toMatchObject({ state });
  });

interface Target {
  readonly tenantId: string;
  readonly runId: string;
}

const runSpan = ({ tenantId, runId }: Target, outcome: string, type = 'manual') => ({
  [TENANT]: tenantId,
  [RUN_ID]: runId,
  [TRIGGER_TYPE]: type,
  [OUTCOME]: outcome,
});

const failure = ({ tenantId, runId }: Target, reason: string) => ({
  [TENANT]: tenantId,
  [RUN_ID]: runId,
  [TRIGGER_TYPE]: 'manual',
  [REASON]: reason,
});

/** Its type, in small letters, and how it ended. */
const nodeOf = (attributes: Json): string =>
  `${String(attributes[NODE_TYPE]).toLowerCase()} ${String(attributes[OUTCOME])}`;

const nodes = (): string[] => spans(NODE).map(nodeOf);

/** Each node that was saved, as `nodes` gives them. */
const savedNodes = async (): Promise<Record<string, number>> =>
  Object.fromEntries(
    Object.entries(await sumBy(NODES, NODE_TYPE, OUTCOME)).map(([group, count]) => [
      group.toLowerCase(),
      count,
    ]),
  );

/** The real services, that fail for one organization with a text that nobody may see. */
function brokenFor(tenantId: string): ProcessWorld['entities'] {
  const { entities } = world;
  const guard = (context: unknown): void => {
    if ((context as { readonly tenantId: string }).tenantId !== tenantId) return;
    throw new RangeError(`${MARKER}-message`, { cause: `${MARKER}-cause` });
  };
  return {
    ...entities,
    get: async (context, input) => {
      guard(context);
      return entities.get(context, input);
    },
    create: async (context, input) => {
      guard(context);
      return entities.create(context, input);
    },
    upsert: async (context, input) => {
      guard(context);
      return entities.upsert(context, input);
    },
  };
}

/** `form` leads to `ask`, where two members have to press the button `yes`. */
const asking = (): Json =>
  graph(
    [
      trigger('form'),
      {
        identifier: 'ask',
        config: {
          type: 'INPUT',
          description: `${MARKER}-question`,
          userInputs: {
            properties: { why: { type: 'string', title: `${MARKER}-label` } },
            buttons: [{ identifier: `${MARKER}-yes`, label: `${MARKER}-button` }],
          },
          outlets: [
            { evaluationMethod: 'button', identifier: `${MARKER}-yes`, numOfResponders: 2 },
          ],
          responders: { roles: ['member'] },
        },
      },
    ],
    [link('form', 'ask')],
  );

/** Two members answer the run, that waits for them. Returns the attributes of their log events. */
async function answerTwice({ tenantId, runId }: Target): Promise<Json[]> {
  const inputs = createWorkflowInputService({ pool: world.db.app, authz: world.authz });
  const request = String((await world.db.nodesOf(runId))['ask']?.['id']);
  const answered: Json[] = [];
  for (const id of ['member-1', 'member-2']) {
    const member = {
      tenantId,
      actor: { type: 'user', id } as const,
      principal: { roles: ['member'], teams: [] },
    };
    const input = { request, button: `${MARKER}-yes`, inputs: { why: `${MARKER}-answer` } };
    expect(await inputs.respond(member, input)).toEqual({ decided: id === 'member-2' });
    answered.push({
      [TENANT]: tenantId,
      'tayzu.actor.type': 'user',
      'tayzu.actor.id': id,
      [RUN_ID]: runId,
      [NODE_RUN_ID]: request,
    });
  }
  return answered;
}

/** Changes that an old run of the workflow `graph` made, the last one of a chain. */
async function changeAtTheEndOfAChain(tenantId: string): Promise<void> {
  const target = await world.db.workflow({ tenantId, identifier: 'writer' });
  const runId = await world.db.run(target, { state: 'succeeded', createdAt: ago(5) });
  await world.db.owner.query('update workflow_run set chain = 4 where id = $1', [runId]);
  await world.change(
    tenantId,
    { tier: 'silver' },
    {
      by: {
        tenantId,
        actor: { type: 'workflow', id: `writer:${runId}` },
        principal: { roles: ['workflow'], teams: [], moderatedBlueprints: ['service'] },
      },
    },
  );
}

describe('what a run emits is what the contract declares (10.3)', () => {
  it('a run that succeeds, with a node of each type', async () => {
    const definition = graph(
      [trigger('form'), condition('check', 'yes'), webhook('hook'), entity('write')],
      [
        link('form', 'check'),
        link('check', 'hook', { sourceOutletIdentifier: 'yes' }),
        link('hook', 'write'),
      ],
    );
    const waited = 100;
    const since = performance.now();
    const run = await world.queued(definition, { createdAt: before(new Date(), waited * 1000) });
    const { stop } = await world.start();
    await reaches(run.runId, 'succeeded');
    await stop();
    const seconds = waited + (performance.now() - since) / 1000 + 1;

    expect(spans(RUN)).toEqual([runSpan(run, 'succeeded')]);
    expect(spans(CONCLUDE)).toEqual([{ [TENANT]: run.tenantId, [OUTCOME]: 'concluded' }]);
    const each = ['condition succeeded', 'webhook succeeded', 'upsert_entity succeeded'];
    expect(nodes()).toEqual(each);
    expect(await savedNodes()).toEqual(Object.fromEntries(each.map((node) => [node, 1])));
    expect(await sumBy(RUNS, TRIGGER_TYPE, OUTCOME)).toEqual({ 'manual succeeded': 1 });
    const [duration, ...others] = await points(DURATION);
    expect(others).toEqual([]);
    expect(duration?.attributes).toEqual({ [TRIGGER_TYPE]: 'manual', [OUTCOME]: 'succeeded' });
    // From its creation, and in seconds.
    const { count, sum } = duration?.value as { count: number; sum: number };
    expect(count).toBe(1);
    expect(sum).toBeGreaterThanOrEqual(waited);
    expect(sum).toBeLessThan(seconds);
    expect(await sumBy(REQUESTS, OUTCOME)).toEqual({ '2xx': 1 });
    expect((await exportedNames()).logs).toEqual([]);
    await expectOnlyDeclared();
  });

  it('a run that fails', async () => {
    world.receiver.answers(answer(503));
    const run = await world.queued(hookThenWrite());
    const { stop } = await world.start();
    await reaches(run.runId, 'failed');
    await stop();

    expect(spans(RUN)).toEqual([runSpan(run, 'failed')]);
    expect(nodes()).toEqual(['webhook failed']);
    expect(await savedNodes()).toEqual({ 'webhook failed': 1 });
    expect(await sumBy(RUNS, OUTCOME)).toEqual({ failed: 1 });
    expect((await points(DURATION)).map(({ attributes }) => attributes[OUTCOME])).toEqual([
      'failed',
    ]);
    expect(logs('workflows.run_failed')).toEqual([failure(run, 'http_status')]);
    await expectOnlyDeclared();
  });

  it('a workflow that runs another one, whose form has something to work out (010)', async () => {
    const tenantId = await world.tenant();
    const admin = world.admin(tenantId);
    const userInputs = { properties: { note: { type: 'string', default: { jqQuery: '"x"' } } } };
    const start = { identifier: 'start', config: { type: 'WORKFLOW_TRIGGER', userInputs } };
    const call = {
      identifier: 'call',
      config: {
        type: 'EXECUTE_WORKFLOW',
        workflowIdentifier: 'called',
        triggerIdentifier: 'start',
        wait: false,
      },
    };
    for (const definition of [
      { ...graph([start], []), identifier: 'called' },
      { ...graph([trigger('form'), call], [link('form', 'call')]), identifier: 'caller' },
    ]) {
      await world.workflows.create(admin, { definition });
    }
    const run = await world.workflows.run(admin, { workflow: 'caller', trigger: 'form' });
    await harness().reset();

    const { stop } = await world.start();
    await reaches(run.id, 'succeeded');
    await stop();

    expect(nodes()).toEqual(['execute_workflow succeeded']);
    await expectOnlyDeclared();
  });

  it('what started it: an event and a schedule', async () => {
    const definition = chain(entity('write'));
    const byEvent = await world.queued(definition, { triggerType: 'event' });
    const bySchedule = await world.queued(definition, { triggerType: 'schedule' });
    const { stop } = await world.start();
    await reaches(byEvent.runId, 'succeeded');
    await reaches(bySchedule.runId, 'succeeded');
    await stop();

    const ended = spans(RUN);
    expect(ended).toHaveLength(2);
    expect(ended).toEqual(
      expect.arrayContaining([
        runSpan(byEvent, 'succeeded', 'event'),
        runSpan(bySchedule, 'succeeded', 'schedule'),
      ]),
    );
    expect(await sumBy(RUNS, TRIGGER_TYPE)).toEqual({ event: 1, schedule: 1 });
    await expectOnlyDeclared();
  });

  it('a stop in the middle: the node ends, and the run did not', async () => {
    const held = gate();
    world.receiver.answers(async (response, received) => {
      await held.pass();
      await answer(200, {})(response, received);
    });
    const run = await world.queued(hookThenWrite());
    const { stop } = await world.start();
    await held.reached;
    const stopped = stop();
    held.open();
    await stopped;

    expect(spans(RUN)).toEqual([runSpan(run, 'released')]);
    expect(nodes()).toEqual(['webhook succeeded']);
    expect(await points(RUNS)).toEqual([]);
    expect(await points(DURATION)).toEqual([]);

    await harness().reset();
    const next = await world.start();
    await reaches(run.runId, 'succeeded');
    await next.stop();
    expect(spans(RUN)).toEqual([runSpan(run, 'succeeded')]);
    expect(nodes()).toEqual(['upsert_entity succeeded']);
    expect(await sumBy(RUNS, OUTCOME)).toEqual({ succeeded: 1 });
    await expectOnlyDeclared();
  });

  it('a run that another worker took: this one saved nothing', async () => {
    const run = await world.queued(hookThenWrite());
    world.receiver.answers(async (response, received) => {
      await world.db.owner.query(
        `update workflow_run set lease_id = $2, lease_until = now() + interval '1 hour'
          where id = $1`,
        [run.runId, randomUUID()],
      );
      await answer(200, {})(response, received);
    });
    const { stop } = await world.start();
    await eventually(() => {
      expect(spans(RUN)).toEqual([runSpan(run, 'interrupted')]);
    });
    await stop();

    expect(nodes()).toEqual(['webhook interrupted']);
    expect(await points(NODES)).toEqual([]);
    expect(await points(RUNS)).toEqual([]);
    expect(logs('workflows.run_failed')).toEqual([]);
    await expectOnlyDeclared();
  });

  it('A run that ends the worker: it counts once as failed', async () => {
    const run = await world.queued(hookThenWrite(), {
      state: 'running',
      createdAt: ago(20),
      attempts: 2,
      leaseUntil: ago(10),
    });
    const { stop } = await world.start();
    await reaches(run.runId, 'failed');
    await stop();

    expect(await sumBy(RUNS, TRIGGER_TYPE, OUTCOME)).toEqual({ 'manual failed': 1 });
    expect(logs('workflows.run_failed')).toEqual([failure(run, 'worker_died')]);
    expect(spans(RUN)).toEqual([]);
    await expectOnlyDeclared();
  });

  it('an unexpected error has only its type', async () => {
    const run = await world.queued(chain(entity('write')));
    const { stop } = await world.start({ entities: brokenFor(run.tenantId) });
    await reaches(run.runId, 'failed');
    await stop();

    expect(logs('workflows.internal_error')).toEqual([{ 'exception.type': 'RangeError' }]);
    expect(logs('workflows.run_failed')).toEqual([failure(run, 'internal_error')]);
    expect(nodes()).toEqual(['upsert_entity failed']);
    expect(await exportedText()).not.toContain(MARKER);
    await expectOnlyDeclared();
  });
});

describe('the requests of the webhooks (10.3)', () => {
  const answers = (status: number): Promise<ReceivedAnswer> =>
    Promise.resolve({ status, contentType: 'application/json', text: '{}' });
  const fails = (reason: RequestFailure) => (): Promise<never> =>
    Promise.reject(new RequestError(reason));

  it.each<[string, string, SendRequest]>([
    ['204', '2xx', () => answers(204)],
    ['302', '3xx', () => answers(302)],
    ['404', '4xx', () => answers(404)],
    ['503', '5xx', () => answers(503)],
    ['no answer in time', 'timeout', fails('request_timeout')],
    ['no connection', 'network', fails('request_failed')],
    ['an answer that is too large', 'too_large', fails('response_too_large')],
  ])('%s counts as %s', async (_what, outcome, send) => {
    const run = await world.queued(chain(webhook('hook')));
    const { stop } = await world.start({ send });
    await eventually(async () => {
      expect((await world.db.runRow(run.runId)).finished_at).not.toBeNull();
    });
    await stop();

    expect(await sumBy(REQUESTS, OUTCOME)).toEqual({ [outcome]: 1 });
    expect(logs('catalog.security.workflow_address_refused')).toEqual([]);
    await expectOnlyDeclared();
  });

  it('an address that is refused is also a security event', async () => {
    const run = await world.queued(chain(webhook('hook')));
    const { stop } = await world.start({ send: world.sendsTo(PRIVATE_ADDRESS) });
    await reaches(run.runId, 'failed');
    await stop();

    expect(world.receiver.connections()).toBe(0);
    expect(await sumBy(REQUESTS, OUTCOME)).toEqual({ refused_address: 1 });
    expect(logs('catalog.security.workflow_address_refused')).toEqual([
      { [TENANT]: run.tenantId, [RUN_ID]: run.runId },
    ]);
    expect(await exportedText()).not.toContain(PRIVATE_ADDRESS);
    await expectOnlyDeclared();
  });
});

describe('the answers of the people (055)', () => {
  it('each one counts and says who answered what, and nothing of what they wrote', async () => {
    const run = await world.queued(asking());
    const { stop } = await world.start();
    await reaches(run.runId, 'waiting');
    const answered = await answerTwice(run);
    await reaches(run.runId, 'succeeded');
    await stop();

    expect(spans(RESPOND)).toHaveLength(2);
    expect(await sumBy(RESPONSES, OUTCOME)).toEqual({ counted: 1, decided: 1 });
    expect(logs(ANSWERED)).toEqual(answered);
    expect(nodes()).toEqual(['input waiting', 'input succeeded']);
    expect(await exportedText()).not.toContain(MARKER);
    await expectOnlyDeclared();
  });
});

describe('one trace for a run (10.3)', () => {
  it('has the launch, each time that a worker takes it, and its nodes', async () => {
    const tenantId = await world.tenant();
    const admin = world.admin(tenantId);
    const definition = hookThenWrite({ synchronized: false, timeoutMinutes: 5 });
    await world.workflows.create(admin, { definition });
    await harness().reset();
    const { id: runId } = await world.workflows.run(admin, { workflow: 'graph', trigger: 'form' });
    const run = { tenantId, runId };

    const first = await world.start();
    await reaches(runId, 'waiting');
    await first.stop();
    const [request] = world.receiver.requests;
    await world.db.report(String(request?.headers['webhook-id']), { status: 'SUCCESS' });
    const second = await world.start();
    await reaches(runId, 'succeeded');
    await second.stop();

    const [launch, ...others] = finished('workflows.run');
    expect(others).toEqual([]);
    const takes = finished(RUN);
    expect(takes.map(({ attributes }) => attributes)).toEqual([
      runSpan(run, 'waiting'),
      runSpan(run, 'succeeded'),
    ]);
    const ofNodes = finished(NODE);
    expect(ofNodes.map(({ attributes }) => nodeOf(attributes))).toEqual([
      'webhook waiting',
      'webhook succeeded',
      'upsert_entity succeeded',
    ]);

    const idOf = (span: (typeof takes)[number] | undefined) => span?.spanContext().spanId;
    const parents = (all: typeof takes) => all.map((span) => span.parentSpanContext?.spanId);
    expect(parents(takes)).toEqual([idOf(launch), idOf(launch)]);
    expect(parents(ofNodes)).toEqual([idOf(takes[0]), idOf(takes[1]), idOf(takes[1])]);
    const traceId = launch?.spanContext().traceId ?? '';
    expect(new Set([...takes, ...ofNodes].map((span) => span.spanContext().traceId))).toEqual(
      new Set([traceId]),
    );
    expect(request?.headers['traceparent']).toBe(`00-${traceId}-${String(idOf(ofNodes[0]))}-01`);

    // It ended once, and each time that a node was saved counts.
    expect(await sumBy(RUNS, OUTCOME)).toEqual({ succeeded: 1 });
    expect(await savedNodes()).toEqual({
      'webhook waiting': 1,
      'webhook succeeded': 1,
      'upsert_entity succeeded': 1,
    });
    await expectOnlyDeclared();
  });
});

describe('the turns of the events (10.3)', () => {
  const turn = (tenantId: string, outcome: string) => ({ [TENANT]: tenantId, [OUTCOME]: outcome });

  it('one span for each turn of an organization, with how it was', async () => {
    const [read, idle, full, broken] = [
      await world.tenant(),
      await world.tenant(),
      await world.tenant(),
      await world.tenant(),
    ];
    for (const tenantId of [read, idle, full, broken]) {
      await world.publish(tenantId, [onEvent('changed')]);
      if (tenantId !== idle) await world.seedChanges(tenantId);
    }
    // They are for later, so the worker leaves them there.
    const filler = await world.db.workflow({ tenantId: full, identifier: 'filler' });
    const later = before(new Date(), -HOUR);
    await world.db.runs(filler, 1_000, { createdAt: new Date(), notBefore: later });

    const error = new TypeError(`${MARKER}-database`);
    await world.start({ appPool: failingPool(world.db.app, broken, error) });

    // A turn that read something is not the last one.
    await eventually(() => {
      expect(spans(EVENTS)).toEqual(
        expect.arrayContaining([
          turn(read, 'read'),
          turn(idle, 'idle'),
          turn(full, 'full'),
          turn(broken, 'interrupted'),
        ]),
      );
    });
    await world.stopAll();
    for (const attributes of logs('workflows.internal_error')) {
      expect(attributes).toEqual({ 'exception.type': 'TypeError' });
    }
    expect(logs('workflows.internal_error').length).toBeGreaterThan(0);
    expect(logs('workflows.events_skipped')).toEqual([]);
    expect(logs('workflows.chain_too_long')).toEqual([]);
    expect(await exportedText()).not.toContain(MARKER);
    await expectOnlyDeclared();
  });

  it('the changes that were too old, and the chain that was too long, with how many', async () => {
    const [late, chained] = [await world.tenant(), await world.tenant()];
    for (const tenantId of [late, chained]) await world.publish(tenantId, [onEvent('changed')]);
    await world.seedChanges(late, { count: 3, occurredAt: ago(48 * 60) });
    await changeAtTheEndOfAChain(chained);

    await world.start();
    await eventually(() => {
      expect(logs('workflows.events_skipped')).toEqual([{ [TENANT]: late, [COUNT]: 3 }]);
      expect(logs('workflows.chain_too_long')).toEqual([{ [TENANT]: chained, [COUNT]: 1 }]);
    });
    await world.stopAll();
    await expectOnlyDeclared();
  });
});

describe('the age of the queues (10.3)', () => {
  const ages = async (): Promise<Record<string, unknown>> =>
    Object.fromEntries(
      (await points(QUEUE_AGE)).map(({ attributes, value }) => [
        String(attributes['tayzu.workflow.queue']),
        value,
      ]),
    );

  it('is 0 for the three when nothing waits', async () => {
    await world.start();

    expect(await ages()).toEqual({ runs: 0, events: 0, schedules: 0 });
    await expectOnlyDeclared();
  });

  it('is that of a schedule that cannot start', async () => {
    const tenantId = await world.tenant();
    await world.publish(tenantId, [onSchedule('daily', DAILY)], { nextAt: ago(20) });
    const filler = await world.db.workflow({ tenantId, identifier: 'filler' });
    const later = before(new Date(), -HOUR);
    await world.db.runs(filler, 1_000, { createdAt: new Date(), notBefore: later });
    await world.start();

    const found = await ages();
    expect(found).toMatchObject({ runs: 0, events: 0 });
    expect(found['schedules']).toBeGreaterThanOrEqual(1_200);
    expect(found['schedules']).toBeLessThan(1_260);
  });
});

it('all of it together: every signal of the worker and of an answer, and no other', async () => {
  const withForms = await world.tenant();
  await createForms(withForms);
  await harness().reset();
  const [late, chained] = [await world.tenant(), await world.tenant()];
  for (const tenantId of [late, chained]) await world.publish(tenantId, [onEvent('changed')]);
  await world.seedChanges(late, { occurredAt: ago(48 * 60) });
  await changeAtTheEndOfAChain(chained);
  const refused = await world.queued(chain(webhook('hook')));
  const broken = await world.queued(chain(entity('write')));
  const asked = await world.queued(asking());
  // The lines of a job (007 task 5.3): some are shown, and those of a secret that is gone are not.
  const missing = { headers: { Authorization: '{{ .secrets.GONE }}' } };
  const jobs = [
    { step: await waitingStep(world.db), source: 'receiver' },
    { step: await waitingStep(world.db, { config: missing }), source: 'tayzu' },
  ];
  for (const { step } of jobs) {
    const logs = [{ level: 'INFO' as const, message: MARKER }];
    await storeLogs(world.db.app, step.claims, { logs, links: [`https://${HOST}/${MARKER}`] });
  }
  const { stop } = await world.start({
    intervals: { logsMs: 40 },
    entities: brokenFor(broken.tenantId),
    send: world.sendsTo(PRIVATE_ADDRESS),
  });
  await reaches(refused.runId, 'failed');
  await reaches(broken.runId, 'failed');
  await reaches(asked.runId, 'waiting');
  await answerTwice(asked);
  await reaches(asked.runId, 'succeeded');
  await askForms(withForms);
  for (const { step, source } of jobs) {
    await eventually(async () => {
      expect(await logsOf(world.db, step.nodeRunId)).toMatchObject([
        { shown: true, content: { source } },
      ]);
    });
  }

  const ofApi =
    /^catalog\.security\.workflow_(?!address_refused|input_answered)|^workflows\.callback_rejected$/;
  await eventually(async () => {
    expect(await exportedNames()).toEqual({
      spans: SPANS.filter(({ name, kind }) => kind === 'worker' || OF_API.has(name))
        .map(({ name }) => name)
        .sort(),
      metrics: METRICS.map(({ name }) => name).sort(),
      logs: LOG_EVENTS.map(({ name }) => name)
        .filter((name) => !ofApi.test(name))
        .sort(),
    });
  });
  await stop();
  await expectOnlyDeclared();
  expect(await exportedText()).not.toContain(MARKER);
});

/** A form that cannot be worked out, and another one with a rule that is never met (010). */
async function createForms(tenantId: string): Promise<void> {
  const admin = world.admin(tenantId);
  const note = (option: Json): Json => ({ note: { type: 'string', ...option } });
  const failing = note({ visible: { jqQuery: `error("${MARKER}")` } });
  const rule = { constraint: 'false', message: MARKER };
  for (const [identifier, userInputs] of [
    ['failing', { properties: failing }],
    ['strict', { properties: note({}), validations: [rule] }],
  ] as const) {
    const definition = { ...(oneWebhook() as { nodes: Json[] }), identifier };
    definition.nodes[0] = {
      ...trigger('form'),
      config: { type: 'SELF_SERVE_TRIGGER', userInputs },
    };
    await world.workflows.create(admin, { definition });
  }
}

async function askForms(tenantId: string): Promise<void> {
  const admin = world.admin(tenantId);
  const asked = { trigger: 'form', inputs: { note: MARKER } };
  const { fields } = await world.workflows.getForm(admin, { workflow: 'failing', ...asked });
  expect(fields).toMatchObject([{ failed: true }]);
  await expect(world.workflows.run(admin, { workflow: 'strict', ...asked })).rejects.toThrow();
}

describe('no value of a tenant reaches a signal (10.3)', () => {
  /** One for each free text, so a failure says which one it was. */
  const mark = (name: string): string => `${MARKER}-${name}`;

  it('the inputs, the titles, the expressions, the entity, the answer, and a secret in the path of a webhook', async () => {
    const tenantId = await world.tenant();
    const admin = world.admin(tenantId);
    const names = { path: 'marker_51c8_PATH', header: 'marker_51c8_HEADER' };
    await world.secrets.set(admin, { name: names.path, value: mark('secret-path') });
    await world.secrets.set(admin, { name: names.header, value: mark('secret-header') });
    const form = {
      identifier: 'form',
      title: mark('form'),
      config: {
        type: 'SELF_SERVE_TRIGGER',
        userInputs: { properties: { note: { type: 'string', title: mark('label') } } },
      },
    };
    const hook = webhook('hook', {
      url: `https://${HOST}/${mark('path')}/{{ .secrets.${names.path} }}?q={{ .outputs.trigger.note }}`,
      headers: { Authorization: `Bearer {{ .secrets.${names.header} }}` },
      body: { note: '{{ .outputs.trigger.note }}', own: mark('body') },
    });
    const written = entity('write', {
      mapping: {
        identifier: mark('entity'),
        title: mark('entity-title'),
        properties: { tier: '{{ .outputs.hook.body.text }}' },
      },
    });
    const failing = entity('fails', {
      mapping: { identifier: 'api', title: `{{ error("${mark('expression')}") }}` },
    });
    const refused = entity('refused', {
      mapping: { identifier: 'api', relations: { dependsOn: [mark('target')] } },
    });
    const definitions = [
      { identifier: 'whole', nodes: [form, hook, written, failing] },
      { identifier: 'invalid', nodes: [form, refused] },
    ].map(({ identifier, nodes: all }) => {
      const order = all.map((node) => String(node['identifier']));
      return {
        identifier,
        title: mark('workflow'),
        description: mark('description'),
        nodes: all,
        connections: order.slice(1).map((name, index) => link(order[index] ?? '', name)),
      };
    });
    for (const definition of definitions) await world.workflows.create(admin, { definition });
    // Its condition fails for a change with the text of the tenant.
    const failingCondition = [`error("${mark('condition')}" + .diff.after.title)`];
    await world.publish(tenantId, [onEvent('changed', { condition: failingCondition })]);
    await world.change(tenantId, { tier: mark('property') });
    world.receiver.answers(answer(200, { text: mark('answer') }));
    await harness().reset();

    const inputs = { note: mark('input') };
    const runs = [];
    for (const { identifier: workflow } of definitions) {
      runs.push(await world.workflows.run(admin, { workflow, trigger: 'form', inputs }));
    }
    await world.start();
    for (const { id } of runs) await reaches(id, 'failed');
    await eventually(() => {
      expect(spans(EVENTS)).toContainEqual({ [TENANT]: tenantId, [OUTCOME]: 'read' });
    });
    await world.stopAll();

    // Everything was really there.
    expect(await world.db.nodesOf(runs[0]?.id ?? '')).toMatchObject({
      hook: { state: 'succeeded' },
      write: { state: 'succeeded' },
      fails: { state: 'failed', reason: 'expression_failed' },
    });
    const [request] = world.receiver.requests;
    expect(request?.path).toContain(`${mark('path')}/${mark('secret-path')}`);
    expect(request?.path).toContain(mark('input'));
    expect(request?.headers.authorization).toBe(`Bearer ${mark('secret-header')}`);
    const ref = { blueprint: 'service', identifier: mark('entity') };
    expect(await world.entities.get(admin, ref)).toMatchObject({
      title: mark('entity-title'),
      spec: { properties: { tier: mark('answer') } },
    });

    const text = await exportedText();
    for (const value of [MARKER, 'marker_51c8', HOST]) expect(text).not.toContain(value);
    expect(logs('workflows.run_failed')).toHaveLength(2);
    await expectOnlyDeclared();
  });
});
