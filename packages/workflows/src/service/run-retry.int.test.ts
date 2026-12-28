/**
 * Integration tests for task 4.1 of 007-workflow-runs-and-execution (design D2): `retryRun`, and
 * what `getRun` says of it before and after. They cover the scenarios of "A run that failed goes on
 * from where it failed" of `specs/workflows/spec.md` that need no worker.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  answer,
  codeOf,
  openWorkflowWorld,
  person,
  securityEvent,
  simple,
  type Caller,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import {
  APPROVAL,
  approval,
  openAsks,
  outcomeOf,
  PLATFORM,
  type Asks,
  type WorkflowInputs,
} from './__fixtures__/asks.js';
import {
  ago,
  causesOf,
  daysAgo,
  FLOW,
  flow,
  openManagedRuns,
  RUN_ID,
  type ManagedRuns,
} from './__fixtures__/managed-runs.js';
import { MARKER, type Json } from '../definition/__fixtures__/definition.js';
import { createWorkflowInputService } from './workflow-inputs.js';

const CALLED = 'create-environment';
const NOT_RETRYABLE = 'WORKFLOW_RUN_NOT_RETRYABLE';
const NOT_ALLOWED = 'WORKFLOW_NOT_ALLOWED';
const MEMBER = { role: 'member' } as const;
const TOMORROW = new Date(Date.now() + 86_400_000);
const DATE = expect.any(Date) as Date;

let world: WorkflowWorld;
let asks: Asks;
let runs: ManagedRuns;
let inputs: WorkflowInputs;

beforeAll(async () => {
  world = openWorkflowWorld();
  asks = openAsks();
  runs = openManagedRuns();
  inputs = createWorkflowInputService({ pool: world.pool, authz: world.authz });
  await world.prepare();
});
beforeEach(async () => {
  await world.reset();
});
afterAll(async () => {
  await runs.close();
  await asks.close();
  await world.close();
});

async function newTenant(form: Json = {}): Promise<string> {
  const tenantId = world.newTenant();
  await world.seedWorkflows(tenantId, flow(form), approval(), simple(CALLED));
  return tenantId;
}

const launchedBy = ({ actor }: Caller): Json => ({
  launched_by_type: actor.type,
  launched_by_id: actor.id,
  caused_by: [actor],
});

const retry = (caller: unknown, run: string) => world.workflows.retryRun(caller, { run });

const refused = (reason: string) => ({
  name: 'CatalogError',
  code: NOT_RETRYABLE,
  details: { reason },
});

/** Refused for `reason`, which `getRun` says too, and nothing changes. */
async function expectRefused(admin: Caller, run: string, reason: string): Promise<void> {
  const before = await runs.stored(run);
  expect(await answer(retry(admin, run)), reason).toMatchObject(refused(reason));
  expect(await runs.stored(run)).toEqual(before);
  const detail = await world.workflows.getRun(admin, { run });
  if (reason === 'not_failed') expect(detail).toMatchObject({ retry: null });
  else expect(detail).toMatchObject({ retry: { refusal: reason } });
}

describe('trying a run again', () => {
  it('The last step fails, and it fails once more', async () => {
    const tenantId = await newTenant();
    const launcher = person(tenantId, MEMBER);
    const run = await runs.run(tenantId, FLOW, {
      ...launchedBy(launcher),
      trigger_output: { text: MARKER },
      output: { text: MARKER },
      attempts: 1,
    });
    await runs.node(tenantId, run, 'first', { output: { text: MARKER } });
    await runs.node(tenantId, run, 'hook', {
      state: 'failed',
      reason: 'http_status',
      started_at: ago(350_000),
    });
    const before = await runs.stored(run);
    const steps = [{ node: 'hook', mayRepeatRequest: false }];
    expect(await world.workflows.getRun(launcher, { run })).toMatchObject({
      retries: 0,
      canCancel: false,
      retry: { refusal: null, steps },
    });

    let given: unknown;
    const woke = await runs.wakes(async () => {
      given = await retry(launcher, run);
    });

    expect(woke).toBe(true);
    const summary = {
      id: run,
      version: 1,
      state: 'queued',
      reason: null,
      failedNode: null,
      launchedBy: launcher.actor,
      finishedAt: null,
      cancelRequestedAt: null,
      retries: 1,
    };
    expect(given).toMatchObject(summary);
    const after = await runs.stored(run);
    const firstEnd = before.run?.['finished_at'];
    // The rest of its row stays, and its steps too. Who launched it was a cause of it already.
    expect(after).toEqual({
      run: {
        ...before.run,
        state: 'queued',
        reason: null,
        failed_node: null,
        finished_at: null,
        output: null,
        wait_until: null,
        lease_id: null,
        lease_until: null,
        attempts: 0,
        not_before: DATE,
        concluded: false,
        retries: 1,
        last_retry_at: DATE,
        first_finished_at: firstEnd,
        cause_unknown: false,
      },
      nodes: before.nodes,
    });
    const isDue = (after.run?.['not_before'] as Date).getTime() <= Date.now() + 1000;
    expect(isDue).toBe(true);
    const detail = await world.workflows.getRun(launcher, { run });
    expect(detail).toMatchObject({ ...summary, canCancel: true, retry: null });
    expect(detail.nodes).toMatchObject([
      { node: 'first', attempt: 1, state: 'succeeded' },
      { node: 'hook', attempt: 1, state: 'failed' },
    ]);
    expect((await world.events()).security).toEqual([
      securityEvent('run_retried', launcher, { [RUN_ID]: run }),
    ]);
    expect(await world.telemetry()).not.toContain(MARKER);

    await runs.change(run, {
      state: 'failed',
      reason: 'node_failed',
      failed_node: 'hook',
      finished_at: ago(0),
      concluded: true,
    });
    const failed = { state: 'failed', reason: 'request_timeout', attempt: 2, started_at: ago(0) };
    await runs.node(tenantId, run, 'hook', failed);
    expect(await world.workflows.getRun(launcher, { run })).toMatchObject({
      retry: { refusal: null, steps: [{ node: 'hook', mayRepeatRequest: true }] },
      nodes: [{ attempt: 1 }, { node: 'hook', attempt: 1 }, { node: 'hook', attempt: 2 }],
    });
    expect(await retry(launcher, run)).toMatchObject({ state: 'queued', retries: 2 });
    expect((await runs.stored(run)).run).toMatchObject({ first_finished_at: firstEnd });
  });

  it('says which steps it repeats, in the order in which they started', async () => {
    const tenantId = await newTenant();
    const run = await runs.run(tenantId, FLOW);
    const open = { state: 'failed', reason: 'run_ended' };
    const at = (seconds: number) => ({ started_at: ago(seconds * 1000) });
    // Its first try failed, and the last one ended well.
    await runs.node(tenantId, run, 'first', { ...open, ...at(390) });
    await runs.node(tenantId, run, 'first', { attempt: 2, ...at(380) });
    // It let the run go on.
    await runs.node(tenantId, run, 'go', { ...open, reason: 'http_status', ...at(370) });
    await runs.node(tenantId, run, 'approve', { ...open, ...at(360) });
    // The same, but it was open when the run ended.
    await runs.node(tenantId, run, 'slow', { ...open, ...at(350) });
    await runs.node(tenantId, run, 'hook', { ...open, reason: 'reported_failure', ...at(340) });

    expect(await world.workflows.getRun(person(tenantId), { run })).toMatchObject({
      retry: {
        refusal: null,
        steps: [
          { node: 'approve', mayRepeatRequest: false },
          { node: 'slow', mayRepeatRequest: true },
          { node: 'hook', mayRepeatRequest: false },
        ],
      },
    });
  });

  it('says which requests can arrive twice', async () => {
    const tenantId = await newTenant();
    const admin = person(tenantId);
    for (const [reason, mayRepeatRequest] of [
      ['interrupted', true],
      ['request_failed', true],
      ['request_timeout', true],
      ['worker_died', true],
      ['timeout', true],
      ['http_status', false],
      ['reported_failure', false],
      // It has another id, and what the receiver did is not known.
      ['secret_changed', true],
    ] as const) {
      const run = await runs.run(tenantId, FLOW);
      await runs.node(tenantId, run, 'hook', { state: 'failed', reason });
      expect(await world.workflows.getRun(admin, { run }), reason).toMatchObject({
        retry: { steps: [{ node: 'hook', mayRepeatRequest }] },
      });
    }
  });
});

describe('a run that is not tried again', () => {
  it('each refusal, in their order, until nothing is left', async () => {
    const tenantId = await newTenant();
    const admin = person(tenantId);
    await runs.publish(tenantId, flow({ published: false }));
    const caller = await runs.run(tenantId, FLOW);
    // One that does not wait for it.
    const calling = await runs.node(tenantId, caller, 'call');
    const run = await runs.run(tenantId, FLOW, {
      id: calling,
      trigger_type: 'workflow',
      state: 'succeeded',
      reason: 'chain_too_long',
      retries: 10,
      finished_at: daysAgo(8),
      concluded: false,
    });
    const call = await runs.node(tenantId, run, 'call', { state: 'failed', reason: 'run_ended' });
    const called = { id: call, trigger_type: 'workflow', state: 'waiting', wait_until: TOMORROW };
    await runs.run(tenantId, CALLED, called);

    const repairs: readonly (readonly [string, () => Promise<unknown>])[] = [
      ['not_failed', () => runs.change(run, { state: 'failed' })],
      [
        'called_by_another',
        async () => {
          await runs.remove(calling);
          await runs.change(run, { trigger_type: 'manual' });
        },
      ],
      ['not_possible', () => runs.change(run, { reason: 'node_failed' })],
      ['old_version', () => runs.change(run, { version: 2 })],
      ['not_published', () => runs.publish(tenantId, flow())],
      ['too_many', () => runs.change(run, { retries: 9 })],
      ['too_late', () => runs.change(run, { finished_at: daysAgo(6) })],
      ['not_concluded', () => runs.change(run, { concluded: true })],
      [
        'called_run_open',
        () => runs.change(call, { state: 'succeeded', wait_until: null, finished_at: ago(0) }),
      ],
    ];
    for (const [reason, repair] of repairs) {
      await expectRefused(admin, run, reason);
      await repair();
    }

    expect((await world.events()).security).toEqual([]);
    expect(await retry(admin, run)).toMatchObject({ state: 'queued', version: 2, retries: 10 });
  });

  it.each<[string, string, Json]>([
    ['one in the queue', 'not_failed', { state: 'queued' }],
    ['one that waits', 'not_failed', { state: 'waiting', wait_until: TOMORROW }],
    [
      'a cancelled one',
      'not_failed',
      {
        state: 'cancelled',
        reason: null,
        failed_node: null,
        cancelled_by_type: 'user',
        cancelled_by_id: 'u-seed',
        cancel_requested_at: ago(0),
      },
    ],
    [
      'one that could not be read',
      'not_possible',
      { reason: 'definition_invalid', failed_node: null },
    ],
    [
      'one that ended again today, 8 days after the first time',
      'too_late',
      { retries: 1, first_finished_at: daysAgo(8) },
    ],
  ])('%s: %s', async (_which, reason, columns) => {
    const tenantId = await newTenant();
    const run = await runs.run(tenantId, FLOW, columns);
    await expectRefused(person(tenantId), run, reason);
  });

  it('Two at once', async () => {
    const tenantId = await newTenant();
    const run = await runs.run(tenantId, FLOW);

    let pending: Promise<unknown>[] = [];
    await asks.whileHeld({ run, request: '' }, async (untilBlocked) => {
      pending = [person(tenantId), person(tenantId)].map((admin) => answer(retry(admin, run)));
      await untilBlocked(2);
    });

    const outcomes = await Promise.all(pending);
    expect(outcomes).toContainEqual({ code: 'ok' });
    expect(outcomes).toContainEqual(expect.objectContaining(refused('not_failed')));
    const { run: stored } = await runs.stored(run);
    expect(stored).toMatchObject({ state: 'queued', retries: 1 });
    expect(causesOf(stored)).toHaveLength(1);
    expect((await world.events()).security).toHaveLength(1);
  });
});

describe('who tries it again', () => {
  it('somebody else, another organization, and a wrong input: it does not exist', async () => {
    const tenantId = await newTenant();
    const launcher = person(tenantId, MEMBER);
    const run = await runs.run(tenantId, FLOW, launchedBy(launcher));
    const ofNobody = await Promise.all(
      ['event', 'schedule', 'run'].map((type) => runs.run(tenantId, FLOW, { trigger_type: type })),
    );
    const missing = await answer(retry(person(tenantId), randomUUID()));

    expect(missing).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    for (const [caller, id] of [
      [person(tenantId, MEMBER), run],
      [person(await newTenant()), run],
      [launcher, 'not-a-run'],
      [person(tenantId), 'not-a-run'],
      ...ofNobody.map((one) => [launcher, one] as const),
    ] as const) {
      expect(await answer(retry(caller, id))).toEqual(missing);
    }
    expect(await codeOf(world.workflows.retryRun(launcher, { run, inputs: {} }))).toBe(
      'CATALOG_VALIDATION_FAILED',
    );
    expect((await runs.stored(run)).run).toMatchObject({ state: 'failed' });

    const admin = person(tenantId);
    for (const one of ofNobody) {
      expect(await retry(admin, one)).toMatchObject({ state: 'queued', launchedBy: null });
    }
  });

  it('Somebody who may not launch it any more', async () => {
    const tenantId = await newTenant({ permissions: { teams: ['payments'] } });
    for (const type of ['user', 'agent'] as const) {
      const launcher = person(tenantId, { ...MEMBER, type, teams: ['web'] });
      const run = await runs.run(tenantId, FLOW, launchedBy(launcher));
      const before = await runs.stored(run);

      expect(await codeOf(retry(launcher, run))).toBe(NOT_ALLOWED);
      expect(await runs.stored(run)).toEqual(before);

      const inTeam = { ...launcher, principal: { ...launcher.principal, teams: ['payments'] } };
      expect(await retry(inTeam, run)).toMatchObject({ state: 'queued' });
      const other = await runs.run(tenantId, FLOW, launchedBy(launcher));
      expect(await retry(person(tenantId), other)).toMatchObject({ state: 'queued' });
    }
  });

  it('the policy of the trigger, with the inputs that the run has', async () => {
    const property = { context: 'form', property: 'replicas' };
    const policy = { combinator: 'and', rules: [{ property, operator: '=', value: 3 }] };
    const tenantId = await newTenant({
      userInputs: { properties: { replicas: { type: 'integer' } } },
      permissions: { roles: ['member'], policy },
    });
    const launcher = person(tenantId, MEMBER);
    const [met, unmet] = await Promise.all(
      [3, 4].map((replicas) =>
        runs.run(tenantId, FLOW, { ...launchedBy(launcher), trigger_output: { replicas } }),
      ),
    );

    expect(await codeOf(retry(launcher, met ?? ''))).toBe('ok');
    expect(await codeOf(retry(launcher, unmet ?? ''))).toBe(NOT_ALLOWED);
    // As in a launch.
    expect(await codeOf(retry(person(tenantId), unmet ?? ''))).toBe('ok');
  });
});

describe('the limits of a launch', () => {
  it('60 in a minute, with the ones that were tried again', async () => {
    const tenantId = await newTenant();
    const admin = person(tenantId);
    await world.seedRuns(tenantId, FLOW, { count: 58, ageSeconds: 5 });
    const [first, second, third] = await Promise.all([1, 2, 3].map(() => runs.run(tenantId, FLOW)));

    expect(await codeOf(retry(admin, first ?? ''))).toBe('ok');
    expect(await codeOf(retry(admin, second ?? ''))).toBe('ok');
    expect(await answer(retry(admin, third ?? ''))).toMatchObject({
      code: 'CATALOG_LIMIT_EXCEEDED',
      details: { limit: 'workflows.launchesPerMinute' },
    });
    expect((await runs.stored(third ?? '')).run).toMatchObject({ state: 'failed' });
  });

  it('too many that wait, of the organization or of who tries it again', async () => {
    const [full, own] = [await newTenant(), await newTenant()];
    const admin = person(own);
    await world.seedRuns(full, FLOW, { count: 1000, state: 'queued', triggerType: 'event' });
    const seed = { count: 500, state: 'waiting', launchedBy: admin.actor } as const;
    await world.seedRuns(own, FLOW, seed);

    expect(await codeOf(retry(person(full), await runs.run(full, FLOW)))).toBe(
      'WORKFLOW_QUEUE_FULL',
    );
    const run = await runs.run(own, FLOW);
    expect(await codeOf(retry(admin, run))).toBe('WORKFLOW_QUEUE_FULL');
    expect(await codeOf(retry(person(own), run))).toBe('ok');
  });
});

describe('the causes of a run that is tried again', () => {
  const ana = { type: 'user', id: 'u-ana' };
  const agent = { type: 'agent', id: 'a-one' };
  const integration = { type: 'integration', id: 'i-one' };

  it.each<[string, Json, boolean]>([
    ['A run of a schedule', { trigger_type: 'schedule', caused_by: null }, false],
    ['Who tries it again cannot approve it', { trigger_type: 'event', caused_by: [ana] }, false],
    ['an agent for a person', { trigger_type: 'event', caused_by: [agent, ana] }, false],
    ['an agent', { trigger_type: 'event', caused_by: [agent] }, true],
    ['an integration', { trigger_type: 'event', caused_by: [integration] }, true],
  ])('%s', async (_who, columns, isUnknown) => {
    const tenantId = await newTenant();
    const inPlatform = { teams: [PLATFORM] };
    const [admin, other, forWhom] = [
      person(tenantId, inPlatform),
      person(tenantId, inPlatform),
      person(tenantId, inPlatform),
    ];
    const run = await runs.run(tenantId, APPROVAL, columns);
    const failed = { state: 'failed', reason: 'node_failed', finished_at: ago(0), concluded: true };
    const own = (columns['caused_by'] ?? []) as readonly unknown[];

    expect(await codeOf(retry(admin, run))).toBe('ok');
    const { run: once } = await runs.stored(run);
    expect(once).toMatchObject({ cause_unknown: isUnknown });
    expect(causesOf(once)).toEqual(causesOf({ caused_by: [...own, admin.actor] }));

    // The same one again, and then a program for somebody else.
    await runs.change(run, failed);
    expect(await codeOf(retry(admin, run))).toBe('ok');
    expect(causesOf((await runs.stored(run)).run)).toEqual(causesOf(once));
    await runs.change(run, failed);
    const program = person(tenantId, { type: 'agent' });
    const actor = { ...program.actor, onBehalfOf: forWhom.actor };
    expect(await codeOf(retry({ ...program, actor }, run))).toBe('ok');
    const { run: last } = await runs.stored(run);
    expect(last).toMatchObject({ cause_unknown: isUnknown });
    expect(causesOf(last)).toEqual(
      causesOf({ caused_by: [...own, admin.actor, program.actor, forWhom.actor] }),
    );

    // Now it gets to the approval.
    await runs.change(run, { state: 'waiting', wait_until: TOMORROW });
    const { request } = await asks.wait(tenantId, { run });
    expect(await world.workflows.getRun(other, { run })).toMatchObject({ unknownCause: isUnknown });
    expect(await inputs.list(other, {})).toMatchObject({
      items: [{ id: request, unknownCause: isUnknown }],
    });
    const respond = (caller: Caller) =>
      outcomeOf(inputs.respond(caller, { request, button: 'approve', inputs: { note: 'Fine' } }));
    expect(await respond(admin)).toBe('CATALOG_NOT_FOUND');
    expect(await respond(forWhom)).toBe('CATALOG_NOT_FOUND');
    expect(await respond(other)).toEqual({ decided: false });
  });
});
