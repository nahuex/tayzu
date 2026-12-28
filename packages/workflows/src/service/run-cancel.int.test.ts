/**
 * Integration tests for task 3.1 of 007-workflow-runs-and-execution (design D1): `cancelRun`, and
 * what `getRun` says of it. They cover the scenarios of "A run can be cancelled" of
 * `specs/workflows/spec.md` that need no worker.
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
  type Caller,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import {
  APPROVAL,
  approval,
  openAsks,
  outcomeOf,
  responder,
  type Asks,
  type WorkflowInputs,
} from './__fixtures__/asks.js';
import {
  causesOf,
  openManagedRuns,
  RUN_ID,
  type ManagedRuns,
} from './__fixtures__/managed-runs.js';
import { storeReport } from '../callbacks/store-report.js';
import { MARKER } from '../definition/__fixtures__/definition.js';
import { createWorkflowInputService } from './workflow-inputs.js';

const CLOSED = 'WORKFLOW_INPUT_CLOSED';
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

async function newTenant(): Promise<string> {
  const tenantId = world.newTenant();
  await world.seedWorkflows(tenantId, approval());
  return tenantId;
}

const cancel = (caller: unknown, run: string) => world.workflows.cancelRun(caller, { run });

const respond = (caller: Caller, request: string) =>
  inputs.respond(caller, { request, button: 'approve', inputs: { note: 'Fine' } });

const report = (tenantId: string, runId: string, nodeRunId: string) =>
  storeReport(
    world.pool,
    { tenantId, runId, nodeRunId, expiresAt: TOMORROW },
    { status: 'SUCCESS', output: { text: MARKER } },
  );

const isoOf = (value: unknown) => (value as Date).toISOString();

/** What the row of a run gets when `by` cancels it. */
const askedBy = ({ actor }: Caller) => ({
  cancelled_by_type: actor.type,
  cancelled_by_id: actor.id,
  cancel_requested_at: DATE,
});
const ENDED = { state: 'cancelled', finished_at: DATE, wait_until: null, concluded: false };
const CLOSED_NODE = { state: 'failed', reason: 'run_cancelled', report: null, finished_at: DATE };

describe('cancelling a run', () => {
  it('One that waits for people', async () => {
    const tenantId = await newTenant();
    const launcher = person(tenantId, MEMBER);
    const people = responder(tenantId);
    const { run, request } = await asks.wait(tenantId, {
      launchedBy: launcher.actor,
      causedBy: [launcher.actor],
      answers: [{ by: responder(tenantId).actor, button: 'approve' }],
    });
    const before = await asks.stored({ run, request });
    expect(await world.workflows.getRun(launcher, { run })).toMatchObject({
      canCancel: true,
      cancelledBy: null,
      cancelRequestedAt: null,
      retries: 0,
      retry: null,
    });

    const given = await cancel(launcher, run);

    const after = await asks.stored({ run, request });
    // Who launched it was a cause of it already.
    expect(after).toEqual({
      run: { ...before.run, ...ENDED, ...askedBy(launcher) },
      node: { ...before.node, ...CLOSED_NODE },
      responses: before.responses,
    });
    const summary = {
      id: run,
      workflow: APPROVAL,
      state: 'cancelled',
      reason: null,
      failedNode: null,
      launchedBy: launcher.actor,
      finishedAt: isoOf(after.run?.['finished_at']),
      cancelRequestedAt: isoOf(after.run?.['cancel_requested_at']),
      retries: 0,
    };
    expect(given).toMatchObject(summary);
    const readNames = () => Promise.resolve(new Map([[launcher.actor.id, 'Ana Known']]));
    expect(await world.service({ readNames }).getRun(launcher, { run })).toMatchObject({
      ...summary,
      cancelledBy: { ...launcher.actor, name: 'Ana Known' },
      canCancel: false,
      retry: null,
    });

    expect(await outcomeOf(respond(people, request))).toBe(CLOSED);
    expect(await inputs.list(people, {})).toEqual({ items: [] });
    expect(await asks.stored({ run, request })).toEqual(after);
    expect((await world.events()).security).toEqual([
      securityEvent('run_cancelled', launcher, { [RUN_ID]: run }),
    ]);
    expect(await world.telemetry()).not.toContain(MARKER);
  });

  it('one in the queue, with a report that nobody read, and A report that comes late', async () => {
    const tenantId = await newTenant();
    const launcher = person(tenantId, MEMBER);
    const run = await runs.run(tenantId, APPROVAL, {
      state: 'queued',
      launched_by_type: launcher.actor.type,
      launched_by_id: launcher.actor.id,
      caused_by: [launcher.actor],
    });
    const open = { state: 'waiting', deadline: TOMORROW };
    await runs.node(tenantId, run, 'approve', { outlet: 'approve', output: { responses: [] } });
    await runs.node(tenantId, run, 'confirm', { ...open, report: { text: MARKER } });
    const hook = await runs.node(tenantId, run, 'hook', open);
    const before = await runs.stored(run);
    const forWhom = person(tenantId).actor;
    const agent = person(tenantId, { type: 'agent' });

    const given = await cancel({ ...agent, actor: { ...agent.actor, onBehalfOf: forWhom } }, run);

    expect(given).toMatchObject({ state: 'cancelled', launchedBy: launcher.actor });
    const after = await runs.stored(run);
    expect(after.run).toEqual({
      ...before.run,
      ...ENDED,
      ...askedBy(agent),
      caused_by: expect.anything() as unknown,
    });
    expect(causesOf(after.run)).toEqual(
      causesOf({ caused_by: [launcher.actor, agent.actor, forWhom] }),
    );
    // What ended well stays.
    expect(after.nodes).toEqual(
      before.nodes.map((node) =>
        node['state'] === 'succeeded' ? node : { ...node, ...CLOSED_NODE },
      ),
    );

    expect(await report(tenantId, run, hook)).toBe(false);
    expect(await runs.stored(run)).toEqual(after);
  });

  it('one under way is only asked for, and the first who asked stays', async () => {
    const tenantId = await newTenant();
    const admin = person(tenantId);
    // Of a schedule: nobody caused it.
    const run = await runs.run(tenantId, APPROVAL, {
      state: 'running',
      trigger_type: 'schedule',
      attempts: 1,
      lease_id: randomUUID(),
      lease_until: TOMORROW,
    });
    await runs.node(tenantId, run, 'hook', { state: 'started' });
    const before = await runs.stored(run);

    const given = await cancel(admin, run);

    const after = await runs.stored(run);
    expect(after).toEqual({
      run: { ...before.run, ...askedBy(admin), caused_by: [admin.actor] },
      nodes: before.nodes,
    });
    const cancelRequestedAt = isoOf(after.run?.['cancel_requested_at']);
    expect(given).toMatchObject({ state: 'running', finishedAt: null, cancelRequestedAt });
    expect(await world.workflows.getRun(admin, { run })).toMatchObject({
      state: 'running',
      cancelRequestedAt,
      cancelledBy: { ...admin.actor, name: null },
      canCancel: false,
    });

    expect(await cancel(person(tenantId), run)).toEqual(given);
    expect(await runs.stored(run)).toEqual(after);
  });

  it('twice gives the same answer, and nothing changes', async () => {
    const tenantId = await newTenant();
    const ask = await asks.wait(tenantId);
    const given = await cancel(person(tenantId), ask.run);
    const after = await runs.stored(ask.run);

    expect(await cancel(person(tenantId), ask.run)).toEqual(given);
    expect(await runs.stored(ask.run)).toEqual(after);
  });

  it.each([
    ['succeeded', { state: 'succeeded', reason: null, failed_node: null }],
    ['failed', {}],
  ])('One that ended: %s', async (_state, columns) => {
    const tenantId = await newTenant();
    const admin = person(tenantId);
    const run = await runs.run(tenantId, APPROVAL, columns);
    const before = await runs.stored(run);

    expect(await answer(cancel(admin, run))).toMatchObject({
      name: 'CatalogError',
      code: 'WORKFLOW_RUN_ENDED',
    });

    expect(await runs.stored(run)).toEqual(before);
    expect(await world.workflows.getRun(admin, { run })).toMatchObject({
      canCancel: false,
      cancelledBy: null,
    });
    expect((await world.events()).security).toEqual([]);
  });
});

describe('who cancels', () => {
  it('who launched it, a person or an agent, and an administrator', async () => {
    const tenantId = await newTenant();
    for (const type of ['user', 'agent'] as const) {
      const launcher = person(tenantId, { ...MEMBER, type });
      const admin = person(tenantId, { type });
      for (const caller of [launcher, admin]) {
        const { run } = await asks.wait(tenantId, { launchedBy: launcher.actor });
        expect(await world.workflows.getRun(caller, { run })).toMatchObject({ canCancel: true });
        expect(await cancel(caller, run)).toMatchObject({ state: 'cancelled' });
      }
    }
  });

  it('Somebody else, another organization, and a wrong input', async () => {
    const tenantId = await newTenant();
    const launcher = person(tenantId, MEMBER);
    const { run } = await asks.wait(tenantId, { launchedBy: launcher.actor });
    const ofNobody = await asks.wait(tenantId, { triggerType: 'event' });
    const before = await Promise.all([runs.stored(run), runs.stored(ofNobody.run)]);
    const missing = await answer(cancel(person(tenantId), randomUUID()));

    expect(missing).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    for (const [caller, id] of [
      [person(tenantId, MEMBER), run],
      [person(tenantId, { ...MEMBER, type: 'agent' }), run],
      [launcher, ofNobody.run],
      [person(await newTenant()), run],
      [launcher, 'not-a-run'],
      // Cerbos lets an administrator, so the id gets to the database.
      [person(tenantId), 'not-a-run'],
    ] as const) {
      expect(await answer(cancel(caller, id))).toEqual(missing);
    }
    expect(await codeOf(world.workflows.cancelRun(launcher, { run, reason: MARKER }))).toBe(
      'CATALOG_VALIDATION_FAILED',
    );

    expect(await Promise.all([runs.stored(run), runs.stored(ofNobody.run)])).toEqual(before);
    expect((await world.events()).security).toEqual([]);
  });
});

describe('at the same time', () => {
  it('two people: the first one stays, and both get the same answer', async () => {
    const tenantId = await newTenant();
    const ask = await asks.wait(tenantId);
    const both = [person(tenantId), person(tenantId)];

    let pending: Promise<unknown>[] = [];
    await asks.whileHeld(ask, async (untilBlocked) => {
      pending = both.map((caller) => outcomeOf(cancel(caller, ask.run)));
      await untilBlocked(2);
    });

    const [first, second] = await Promise.all(pending);
    expect(first).toMatchObject({ state: 'cancelled' });
    expect(second).toEqual(first);
    const { run } = await asks.stored(ask);
    const winner = both.find(({ actor }) => actor.id === run?.['cancelled_by_id']);
    expect(causesOf(run)).toEqual(causesOf({ caused_by: [winner?.actor] }));
  });

  it.each(['answer', 'report'] as const)(
    'the %s comes in time or late, and it is cancelled',
    async (kind) => {
      const tenantId = await newTenant();
      const admin = person(tenantId);
      const people = responder(tenantId);
      const ask = await asks.wait(tenantId, {
        answers: [{ by: responder(tenantId).actor, button: 'approve' }],
      });
      const open = await runs.node(tenantId, ask.run, 'call', {
        state: 'waiting',
        deadline: TOMORROW,
      });
      const send = () =>
        outcomeOf(
          kind === 'answer' ? respond(people, ask.request) : report(tenantId, ask.run, open),
        );
      const late = kind === 'answer' ? CLOSED : false;

      let sent: Promise<unknown> | undefined;
      let cancelled: Promise<unknown> | undefined;
      await asks.whileHeld(ask, async (untilBlocked) => {
        sent = send();
        cancelled = outcomeOf(cancel(admin, ask.run));
        await untilBlocked(2);
      });

      expect(await cancelled).toMatchObject({ state: 'cancelled' });
      expect([kind === 'answer' ? { decided: true } : true, late]).toContainEqual(await sent);
      const after = await runs.stored(ask.run);
      expect(after.run).toMatchObject({ ...ENDED, ...askedBy(admin) });
      expect(after.nodes.filter(({ node }) => node !== 'hook')).toMatchObject([
        CLOSED_NODE,
        CLOSED_NODE,
      ]);
      expect(await send()).toBe(late);
      expect(await runs.stored(ask.run)).toEqual(after);
    },
  );
});
