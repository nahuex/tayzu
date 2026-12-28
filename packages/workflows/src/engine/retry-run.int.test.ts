/**
 * Integration tests for tasks 4.2 and 4.3 of 007-workflow-runs-and-execution (design D2): what a run
 * that is tried again repeats, and the `webhook-id` and the number of each try. The scenarios are of "A
 * run that failed goes on from where it failed" in `specs/workflows/spec.md`.
 *
 * What the operation leaves in the row of the run is written by `retry`: it is of task 4.1.
 */
import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { authz } from '../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import { storeReport } from '../callbacks/store-report.js';
import { readCallbackKeys, readCallbackToken } from '../callbacks/token.js';
import { graph, link, trigger, webhook, type Json } from '../definition/__fixtures__/definition.js';
import {
  approver,
  ask,
  type CompositionWorld,
  openCompositionWorld,
  whenApproved,
} from '../nodes/__fixtures__/composition-world.js';
import { reads } from '../nodes/__fixtures__/node-world.js';
import { createExecuteWorkflowExecutor } from '../nodes/execute-workflow.js';
import { createInputExecutor } from '../nodes/input.js';
import { RequestError, type SendRequest } from '../nodes/send-request.js';
import { createSigningKey, signRequest } from '../nodes/signature.js';
import { createWebhookExecutor } from '../nodes/webhook.js';
import { createWorkflowInputService } from '../service/workflow-inputs.js';
import { startedBy } from '../triggers/__fixtures__/trigger-world.js';
import { onRunEnd } from './__fixtures__/conclusion-world.js';
import {
  after,
  type Answer,
  chain,
  entity,
  fakeExecutors,
  gate,
  minutes,
  outputOf,
  waitsUntil,
} from './__fixtures__/engine-world.js';
import type { NodeResult } from './node-executor.js';

const FAILS: NodeResult = { state: 'failed', reason: 'http_status', output: { status: 500 } };
const FAILED = { state: 'failed', reason: 'http_status' };
const DONE = { state: 'succeeded', reason: null };
const ASYNC = { synchronized: false };
const ANA = { type: 'user', id: 'ana' };
const APPROVED = { selectedOutlet: { identifier: 'approve' }, responses: [] };

let world: CompositionWorld;

beforeAll(async () => {
  world = await openCompositionWorld();
}, 120_000);
afterAll(async () => {
  await world.db.close();
});
beforeEach(async () => {
  await world.reset();
});

const later = (ms = minutes(60)): Date => after(world.clock.at, ms);

/** One answer for each call. The last one is for the others too. */
function inTurn(...answers: readonly Answer[]): Answer {
  let count = 0;
  return (call) => {
    const answer = answers[Math.min(count, answers.length - 1)];
    count += 1;
    if (answer === undefined) throw new Error('there is no answer');
    return typeof answer === 'function' ? answer(call) : answer;
  };
}

/** A queued run, and the worker that executes it with the real node that asks. */
async function start(definition: Json, answers: Readonly<Record<string, Answer>>) {
  const queued = await world.queued(definition);
  const fakes = fakeExecutors(answers);
  const executors = {
    ...fakes.executors,
    INPUT: createInputExecutor({ now: world.clock.now }),
  };
  return {
    ...queued,
    fakes,
    executors,
    turn: () => world.turn(executors),
    run: () => world.db.runRow(queued.runId),
    tries: () => world.db.triesOf(queued.runId),
    /** Those that were called since the last time. */
    called: (() => {
      let read = 0;
      return () => {
        const names = fakes.names().slice(read);
        read += names.length;
        return names;
      };
    })(),
  };
}

/** Each try has its own number and its own id. */
function expectNumbered(tries: Awaited<ReturnType<CompositionWorld['db']['triesOf']>>): void {
  for (const rows of Object.values(tries)) {
    expect(rows.map(({ attempt }) => attempt)).toEqual(rows.map((_row, index) => index + 1));
  }
  const ids = Object.values(tries).flatMap((rows) => rows.map(({ id }) => id));
  expect(new Set(ids).size).toBe(ids.length);
}

describe('the new try (4.2)', () => {
  it('The last step fails: only it is repeated, with the outputs of the others and not its own', async () => {
    const { runId, turn, called, run, tries } = await start(
      chain(entity('a'), webhook('b'), webhook('c')),
      { c: inTurn(FAILS, reads('{ outputs, attempt: .workflowNodeRun.attempt }')) },
    );
    await turn();
    expect(await run()).toMatchObject({ state: 'failed', failed_node: 'c' });
    expect(called()).toEqual(['a', 'b', 'c']);
    const first = await tries();

    await world.db.retry(runId);
    await turn();

    expect(called()).toEqual(['c']);
    expect(await run()).toMatchObject({ state: 'succeeded', reason: null, failed_node: null });
    const now = await tries();
    expectNumbered(now);
    expect(now).toMatchObject({ a: [DONE], b: [DONE], c: [FAILED, DONE] });
    expect({ ...now, c: now['c']?.slice(0, 1) }, 'the first tries stay as they were').toEqual(
      first,
    );
    expect(now['c']?.[1]?.output).toEqual({
      outputs: { trigger: { replicas: 3 }, a: outputOf('a'), b: outputOf('b') },
      attempt: 2,
    });
  });

  it('two branches: the one that failed and the one that was open, not one that let the run go on', async () => {
    const names = ['kept', 'skips', 'open', 'last'];
    const goesOn = { onFailure: 'continue' };
    const { runId, turn, called, run, tries } = await start(
      graph(
        [
          trigger('form'),
          entity('kept'),
          webhook('skips', goesOn),
          webhook('open', { ...ASYNC, ...goesOn, onTimeout: 'continue' }),
          webhook('last'),
          webhook('end'),
        ],
        [...names.map((name) => link('form', name)), link('open', 'end'), link('last', 'end')],
      ),
      {
        skips: FAILS,
        open: () => waitsUntil(later()),
        last: FAILS,
        end: reads('.outputs'),
      },
    );
    await turn();
    expect(called()).toEqual(names);
    expect(await tries()).toMatchObject({ open: [{ state: 'failed', reason: 'run_ended' }] });

    // It fails twice, and each time the same ones are repeated.
    for (const count of [2, 3]) {
      await world.db.retry(runId);
      await turn();
      expect(called().sort()).toEqual(['last', 'open']);
      expect((await tries())['last']).toHaveLength(count);
      expect(await run()).toMatchObject({ state: 'failed', failed_node: 'last' });
    }
    const ended = await tries();
    expectNumbered(ended);
    const wasOpen = { state: 'failed', reason: 'run_ended' };
    expect(ended).toMatchObject({
      kept: [DONE],
      skips: [FAILED],
      open: [wasOpen, wasOpen, wasOpen],
      last: [FAILED, FAILED, FAILED],
    });
    expect(ended).not.toHaveProperty('end');
  });

  it('it goes on over more than one turn: what the new try did is not done again', async () => {
    const { runId, turn, called, run, tries } = await start(
      graph(
        [trigger('form'), webhook('open', ASYNC), webhook('last'), webhook('end')],
        [link('form', 'open'), link('form', 'last'), link('open', 'end'), link('last', 'end')],
      ),
      {
        open: () => waitsUntil(later()),
        last: inTurn(FAILS, { state: 'succeeded', output: 'good' }),
        end: reads('.outputs'),
      },
    );
    await turn();
    await world.db.retry(runId);
    await turn();
    expect(await run()).toMatchObject({ state: 'waiting' });
    called();

    await world.db.report((await tries())['open']?.[1]?.id ?? '', 'reported');
    await turn();

    expect(called()).toEqual(['open (resumed)', 'end']);
    expect(await run()).toMatchObject({ state: 'succeeded' });
    const ended = await tries();
    expectNumbered(ended);
    expect(ended).toMatchObject({ open: [{}, DONE], last: [FAILED, DONE], end: [DONE] });
    expect(ended['end']?.[0]?.output).toEqual({
      trigger: { replicas: 3 },
      open: 'reported',
      last: 'good',
    });
  });

  it('a worker that dies in the new try: the next one goes on with the same one', async () => {
    const step = gate();
    const slow: Answer = async () => {
      await step.pass();
      return { state: 'succeeded', output: 'of the first worker' };
    };
    const { runId, turn, executors, run, tries } = await start(chain(entity('a')), {
      a: inTurn(FAILS, slow, reads('.workflowNodeRun.attempt')),
    });
    await turn();
    await world.db.retry(runId);
    world.tick();
    const first = world.work(executors);
    await Promise.race([step.reached, first]);

    world.loseTheLease();
    await world.turn(executors, 1);
    step.open();
    await first;

    expect(await run()).toMatchObject({ state: 'succeeded' });
    const ended = await tries();
    expectNumbered(ended);
    expect(ended).toMatchObject({ a: [FAILED, { ...DONE, output: 2 }] });
  });
});

describe('an approval (4.2)', () => {
  /** `ask`, and `deploy` when they approve. */
  const asking = (config: Json = {}): Json =>
    graph(
      [trigger('form'), ask(config), webhook('deploy')],
      [link('form', 'ask'), whenApproved('deploy')],
    );

  it('After an approval: nobody is asked again, and the answer stays', async () => {
    const { runId, turn, called, run, tries } = await start(asking(), {
      deploy: inTurn(FAILS, reads('.outputs.ask')),
    });
    await turn();
    await world.db.report((await tries())['ask']?.[0]?.id ?? '', APPROVED);
    await turn();
    expect(await run()).toMatchObject({ state: 'failed', failed_node: 'deploy' });
    const { ask: decided } = await tries();
    called();

    await world.db.retry(runId);
    await turn();

    expect(called()).toEqual(['deploy']);
    expect(await run()).toMatchObject({ state: 'succeeded' });
    const ended = await tries();
    expect(ended['ask']).toEqual(decided);
    expect(ended['deploy']).toMatchObject([FAILED, { ...DONE, output: APPROVED }]);
  });

  it('One that ran out of time is asked again, with all its time', async () => {
    const { runId, turn, run, tries } = await start(asking({ timeoutMinutes: 5 }), {});
    await turn();
    world.clock.at = later(minutes(5));
    await turn();
    expect(await run()).toMatchObject({ state: 'failed', reason: 'timeout', failed_node: 'ask' });

    await world.db.retry(runId);
    await turn();

    const deadline = later(minutes(5));
    expect(await run()).toMatchObject({ state: 'waiting', wait_until: deadline });
    const ended = await tries();
    expectNumbered(ended);
    expect(ended['ask']).toMatchObject([
      { state: 'failed', reason: 'timeout' },
      { state: 'waiting', reason: null, report: null, deadline },
    ]);
  });

  it('An approval that was still open: it asks two people again, and who tried again is not one', async () => {
    const { runId, tenantId, turn, run, tries } = await start(
      graph(
        [trigger('form'), ask(), webhook('job', ASYNC), webhook('deploy')],
        [link('form', 'ask'), link('form', 'job'), whenApproved('deploy')],
      ),
      {
        job: inTurn(() => waitsUntil(later(minutes(5))), { state: 'succeeded', output: null }),
      },
    );
    const inputs = createWorkflowInputService({ pool: world.db.app, authz });
    const answers = async (attempt: number, id: string) =>
      inputs.respond(approver(tenantId, id), {
        request: (await tries())['ask']?.[attempt - 1]?.id ?? '',
        button: 'approve',
      });
    await turn();
    expect(await answers(1, ANA.id)).toEqual({ decided: false });
    world.clock.at = later(minutes(5));
    await turn();
    expect(await run()).toMatchObject({ state: 'failed', reason: 'timeout', failed_node: 'job' });

    await world.db.retry(runId, { by: ANA });
    await turn();

    expect(await run()).toMatchObject({ state: 'waiting' });
    await expect(answers(1, 'luis')).rejects.toMatchObject({ code: 'WORKFLOW_INPUT_CLOSED' });
    await expect(answers(2, ANA.id)).rejects.toHaveProperty('code');
    expect(await answers(2, 'luis'), 'the one of the first try does not count').toEqual({
      decided: false,
    });
    expect(await answers(2, 'eva')).toEqual({ decided: true });
    await turn();

    expect(await run()).toMatchObject({ state: 'succeeded' });
    const { ask: asked } = await tries();
    expect(asked).toMatchObject([{ state: 'failed', reason: 'run_ended' }, DONE]);
    const { rows } = await world.db.owner.query(
      `select node_run_id as request, responder_id as id from workflow_response
        where tenant_id = $1 order by responded_at`,
      [tenantId],
    );
    const [first, second] = (asked ?? []).map(({ id }) => id);
    expect(rows).toEqual([
      { request: first, id: 'ana' },
      { request: second, id: 'luis' },
      { request: second, id: 'eva' },
    ]);
  });
});

describe('a run that it called (4.2)', () => {
  it('it calls again: a new run from its start, and nobody knows its cause either', async () => {
    const start = { identifier: 'start', config: { type: 'WORKFLOW_TRIGGER' } };
    const call = {
      type: 'EXECUTE_WORKFLOW',
      workflowIdentifier: 'low',
      triggerIdentifier: 'start',
    };
    const tenantId = `t-${randomBytes(8).toString('hex')}`;
    await world.publish(
      tenantId,
      'low',
      graph(
        [start, entity('first'), webhook('build')],
        [link('start', 'first'), link('first', 'build')],
      ),
    );
    await world.publish(tenantId, 'follower', startedBy(onRunEnd('top')));
    const top = await world.publish(tenantId, 'top', chain({ identifier: 'call', config: call }));
    const runId = await world.launch(top);
    const fakes = fakeExecutors({ build: inTurn(FAILS, { state: 'succeeded', output: null }) });
    const executors = {
      ...fakes.executors,
      EXECUTE_WORKFLOW: createExecuteWorkflowExecutor({
        pool: world.db.app,
        now: world.clock.now,
      }),
    };
    const runsOf = async (name: string) =>
      (await world.runsOf(tenantId)).filter(({ workflow }) => workflow === name);
    await world.settle(executors);
    expect(await world.db.runRow(runId)).toMatchObject({
      state: 'failed',
      reason: 'workflow_failed',
    });

    await world.db.retry(runId, { by: ANA, isCauseUnknown: true });
    await world.settle(executors);

    expect(await world.db.runRow(runId)).toMatchObject({ state: 'succeeded' });
    const { call: calls } = await world.db.triesOf(runId);
    const [first, second] = calls ?? [];
    expect(calls).toMatchObject([{ reason: 'workflow_failed' }, DONE]);
    expect(await runsOf('low')).toMatchObject([
      { id: first?.id, state: 'failed', cause_unknown: false },
      { id: second?.id, state: 'succeeded', cause_unknown: true, caused_by: [ANA] },
    ]);
    expect(second?.output).toMatchObject({ workflowRunIdentifier: second?.id, status: 'SUCCESS' });
    expect(fakes.of('first'), 'from its start').toHaveLength(2);
    expect(await runsOf('follower')).toMatchObject([
      { cause_unknown: false, caused_by: null },
      { cause_unknown: true, caused_by: [ANA] },
    ]);
  });
});

describe('the `webhook-id` and the number of the try (4.3)', () => {
  const KEYS = readCallbackKeys(randomBytes(32).toString('base64'));
  const SIGNING_KEY = createSigningKey();
  const HOOK = {
    body: {
      attempt: '{{ .workflowNodeRun.attempt }}',
      token: '{{ .workflowNodeRun.callbackToken }}',
    },
  };

  interface Sent {
    readonly attempt: number;
    readonly token: string;
  }

  /** Executes `hook` for real. Its receiver answers with each of these statuses, or it fails so. */
  function sending(...answers: readonly (number | RequestError)[]) {
    const requests: { readonly headers: Readonly<Record<string, string>>; readonly body: Sent }[] =
      [];
    const send: SendRequest = ({ headers, body }) => {
      requests.push({ headers, body: JSON.parse(body) as Sent });
      expect(headers['webhook-signature']).toBe(
        signRequest({
          id: headers['webhook-id'] ?? '',
          timestamp: Number(headers['webhook-timestamp']),
          body,
          key: SIGNING_KEY,
        }),
      );
      const answer = answers[requests.length - 1] ?? 200;
      return answer instanceof RequestError
        ? Promise.reject(answer)
        : Promise.resolve({ status: answer, contentType: 'application/json', text: '{}' });
    };
    const executor = createWebhookExecutor({
      send,
      secrets: {
        open: () => Promise.resolve(new Map()),
        signingKey: () => Promise.resolve(SIGNING_KEY),
      },
      callbacks: { url: 'https://api.example.com/v1/workflow-callbacks', keys: KEYS },
      now: world.clock.now,
    });
    return { requests, turn: () => world.turn({ WEBHOOK: executor }) };
  }

  it.each([
    ['interrupted', true],
    ['request_failed', true],
    ['request_timeout', true],
    ['worker_died', true],
    ['run_ended', true],
    ['timeout', true],
    ['http_status', false],
    ['reported_failure', false],
    ['secret_changed', false],
  ])('after %s the new request has the same id: %s', async (reason, isSame) => {
    const { runId, tenantId, ...target } = await world.queued(
      chain(webhook('hook', { ...HOOK, ...ASYNC })),
      { state: 'failed' },
    );
    const first = await world.db.node({ tenantId, ...target }, runId, 'hook', {
      state: 'failed',
      reason,
    });
    const { requests, turn } = sending(202);

    await world.db.retry(runId);
    await turn();

    const { hook } = await world.db.triesOf(runId);
    const second = hook?.[1];
    expect(hook).toMatchObject([{ id: first }, { attempt: 2, state: 'waiting' }]);
    expect(second?.webhook_id).toBe(isSame ? first : null);
    const [request] = requests;
    expect(requests).toHaveLength(1);
    expect(request?.headers['webhook-id']).toBe(isSame ? first : second?.id);
    expect(request?.body.attempt).toBe(2);
    const claims = readCallbackToken(request?.body.token ?? '', KEYS, world.clock.at);
    expect(claims).toMatchObject({ tenantId, runId, nodeRunId: second?.id });
    if (claims === undefined) throw new Error('the token is not good');

    // The token of the first request, and the one of this one.
    const report = { status: 'SUCCESS' } as const;
    const pool = world.db.app;
    expect(await storeReport(pool, { ...claims, nodeRunId: first }, report)).toBe(isSame);
    expect(await storeReport(pool, claims, report), 'only one report is good').toBe(!isSame);
    await turn();
    expect(await world.db.runRow(runId)).toMatchObject({ state: 'succeeded' });
  });

  it('the id goes on over several tries, until an answer that is not good', async () => {
    const { runId } = await world.queued(chain(webhook('hook', { body: HOOK.body.attempt })));
    const { requests, turn } = sending(
      new RequestError('request_failed'),
      new RequestError('request_timeout'),
      500,
      200,
    );

    await turn();
    for (let count = 0; count < 3; count += 1) {
      await world.db.retry(runId);
      await turn();
    }

    expect(await world.db.runRow(runId)).toMatchObject({ state: 'succeeded' });
    const { hook = [] } = await world.db.triesOf(runId);
    expect(hook.map(({ reason }) => reason)).toEqual([
      'request_failed',
      'request_timeout',
      'http_status',
      null,
    ]);
    const [first, , , last] = hook.map(({ id }) => id);
    expect(requests.map(({ headers }) => headers['webhook-id'])).toEqual([
      first,
      first,
      first,
      last,
    ]);
    expect(hook.map(({ webhook_id: id }) => id)).toEqual([null, first, first, null]);
    expect(requests.map(({ body }) => body)).toEqual([1, 2, 3, 4]);
  });
});
