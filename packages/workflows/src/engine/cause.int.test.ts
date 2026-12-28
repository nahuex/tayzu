/**
 * Integration tests for task 4.1 of 055-workflow-approvals-and-composition (design D1, D4): who
 * caused a run, for each thing that can start one, and the limit of the runs that wait. The cause of
 * a run that another one called is tested with its node.
 */
import { createJqRunner } from '@tayzu/expressions';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Json } from '../definition/__fixtures__/definition.js';
import { parseDefinition } from '../definition/parse.js';
import { onEvent, onSchedule, startedBy } from '../triggers/__fixtures__/trigger-world.js';
import { fireSchedules } from '../triggers/fire-schedules.js';
import { readEvents } from '../triggers/read-events.js';
import {
  type Cause,
  type ConcludedRun,
  type ConclusionWorld,
  MAX_WAITING,
  openConclusionWorld,
} from './__fixtures__/conclusion-world.js';
import type { SeededWorkflow } from './__fixtures__/engine-world.js';
import { createConclusions } from './conclusions.js';
import { workflowPrincipal } from './principal.js';

type Launcher = NonNullable<Parameters<typeof workflowPrincipal>[0]['launchedBy']>;

const DAILY = '0 8 * * *';
const DUE = new Date('2026-03-02T08:00:00.000Z');
const ANA: Cause = { type: 'user', id: 'ana' };
const AGENT: Cause = { type: 'agent', id: 'agent-1' };

let world: ConclusionWorld;

beforeAll(async () => {
  world = await openConclusionWorld();
}, 120_000);
afterAll(async () => {
  await world.close();
});
beforeEach(async () => {
  await world.db.empty();
});

/** An administrator, with another actor. */
const as = (tenantId: string, actor: Cause & { readonly onBehalfOf?: Cause }) => ({
  ...world.admin(tenantId),
  actor,
});

/** In an order of their own: the contract gives none. */
const sorted = (causes: readonly Cause[] | null | undefined) =>
  causes && [...causes].sort((a, b) => a.id.localeCompare(b.id));

const read = (tenantId: string) =>
  readEvents(tenantId, { pool: world.db.app, jqFactory: createJqRunner });

const fire = (tenantId: string) => fireSchedules(tenantId, { pool: world.db.app, now: () => DUE });

const launch = (caller: Parameters<ConclusionWorld['workflows']['run']>[0]) =>
  world.workflows.run(caller, { workflow: 'graph', trigger: 'form' });

async function onlyRun(target: SeededWorkflow): Promise<ConcludedRun> {
  const [run, ...others] = await world.runsOfWorkflow(target);
  if (run === undefined || others.length > 0) throw new Error('there is not one run');
  return run;
}

describe('4.1 who caused a run', () => {
  /** What the page of the run says: whether nobody knows for which person it was. */
  const isUnknown = async (tenantId: string, { id }: ConcludedRun): Promise<unknown> =>
    (await world.workflows.getRun(world.admin(tenantId), { run: id })).unknownCause;

  it.each([
    ['a person', ANA, [ANA], false],
    ['an agent', AGENT, [AGENT], true],
    ['an agent on behalf of a person', { ...AGENT, onBehalfOf: ANA }, [AGENT, ANA], false],
    ['a person on behalf of themselves', { ...ANA, onBehalfOf: ANA }, [ANA], false],
  ])('a launch by %s', async (_who, actor, causes, unknownCause) => {
    const target = await world.db.workflow({ tenantId: await world.tenant() });

    await launch(as(target.tenantId, actor));

    const run = await onlyRun(target);
    expect(sorted(run.caused_by)).toEqual(sorted(causes));
    expect(run).toMatchObject({ launched_by_type: actor.type, launched_by_id: actor.id });
    expect(await isUnknown(target.tenantId, run)).toBe(unknownCause);
  });

  const system: Cause = { type: 'system', id: 'sync' };
  const integration: Cause = { type: 'integration', id: 'integration-1' };
  it.each([
    ['a person', ANA, [ANA], false],
    ['a person through the system', { ...system, onBehalfOf: ANA }, [system, ANA], false],
    ['an integration', integration, [integration], true],
    ['an agent', AGENT, [AGENT], true],
    ['an agent on behalf of a person', { ...AGENT, onBehalfOf: ANA }, [AGENT, ANA], false],
  ])('a change by %s', async (_who, actor, causes, unknownCause) => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [onEvent('changed')]);
    await world.change(tenantId, { tier: 'silver' }, { by: as(tenantId, actor) });

    await read(tenantId);

    const run = await onlyRun(target);
    expect(sorted(run.caused_by)).toEqual(sorted(causes));
    // Nobody launched it, and the operations do not say who made the change.
    expect(run.launched_by_id).toBeNull();
    expect(await isUnknown(tenantId, run)).toBe(unknownCause);
  });

  it('each change of a turn has its own cause', async () => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [onEvent('changed')]);
    for (const id of ['ana', 'eva']) {
      await world.change(tenantId, { tier: id }, { by: world.admin(tenantId, id) });
    }

    await read(tenantId);

    const runs = await world.runsOf(tenantId);
    expect(runs).toHaveLength(2);
    expect((await world.runsOfWorkflow(target)).map((run) => run.caused_by)).toEqual(
      expect.arrayContaining([[{ type: 'user', id: 'ana' }], [{ type: 'user', id: 'eva' }]]),
    );
  });

  /** `writer` changes the catalog in a run with this cause. Returns the id of the run. */
  async function changeByRun(
    tenantId: string,
    causedBy?: readonly Cause[],
    launchedBy: Cause | null = AGENT,
  ): Promise<string> {
    const writer = await world.db.workflow({ tenantId, identifier: 'writer' });
    const runId = await world.ended(writer, {
      state: 'running',
      ...(launchedBy && { launchedBy }),
      ...(causedBy && { causedBy }),
    });
    const by = workflowPrincipal({
      tenantId,
      workflow: 'writer',
      runId,
      definition: parseDefinition(startedBy(onEvent('changed'))),
      ...(launchedBy && { launchedBy: launchedBy as Launcher }),
    });
    await world.change(tenantId, { tier: 'silver' }, { by });
    return runId;
  }

  it.each([
    ['a person', [ANA]],
    ['an agent and a person', [AGENT, ANA]],
    ['nobody', undefined],
  ])('a change by a run that %s caused has the cause of that run', async (_who, causedBy) => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [onEvent('changed')]);
    await changeByRun(tenantId, causedBy);

    await read(tenantId);

    const run = await onlyRun(target);
    expect(run.chain).toBe(1);
    expect(sorted(run.caused_by)).toEqual(causedBy === undefined ? null : sorted(causedBy));
  });

  it.each([
    ['nobody', null, []],
    ['an agent', AGENT, [AGENT]],
  ])(
    'a run that %s launched, and that was deleted before its change was read, is itself the cause',
    async (_who, launchedBy, others) => {
      const tenantId = await world.tenant();
      const target = await world.publish(tenantId, [onEvent('changed')]);
      const runId = await changeByRun(tenantId, [ANA], launchedBy);
      await world.db.owner.query('delete from workflow_run where id = $1', [runId]);

      await read(tenantId);

      const run = await onlyRun(target);
      const writer = { type: 'workflow', id: `writer:${runId}` };
      expect(sorted(run.caused_by)).toEqual(sorted([writer, ...others]));
      expect(await isUnknown(tenantId, run)).toBe(true);
    },
  );

  it('a person whose id looks like a run is the cause, and not that run', async () => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [onEvent('changed')]);
    const writer = await world.db.workflow({ tenantId, identifier: 'writer' });
    const runId = await world.ended(writer, { state: 'running', causedBy: [AGENT] });
    const person: Cause = { type: 'user', id: `writer:${runId}` };
    await world.change(tenantId, { tier: 'silver' }, { by: as(tenantId, person) });

    await read(tenantId);

    expect((await onlyRun(target)).caused_by).toEqual([person]);
  });

  it('a schedule has no cause', async () => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [onSchedule('daily', DAILY)], { nextAt: DUE });

    expect(await fire(tenantId)).toBe(1);

    expect((await onlyRun(target)).caused_by).toBeNull();
  });

  it.each([
    ['a person', [ANA]],
    ['an agent and a person', [AGENT, ANA]],
    ['nobody', undefined],
  ])('one at the end of a run that %s caused has the cause of that run', async (_who, causedBy) => {
    const tenantId = await world.tenant();
    const deploy = await world.db.workflow({ tenantId, identifier: 'deploy' });
    const follower = await world.follow(tenantId, 'deploy');
    const id = await world.ended(deploy, { launchedBy: ANA, ...(causedBy && { causedBy }) });

    await createConclusions({ pool: world.db.app, workerPool: world.db.workers[0] }).conclude({
      id,
      tenantId,
    });

    const run = await onlyRun(follower);
    expect(sorted(run.caused_by)).toEqual(causedBy === undefined ? null : sorted(causedBy));
    expect(run.launched_by_id).toBeNull();
  });
});

describe('5,000 runs that wait', () => {
  /** With one place left, and then with none. */
  async function tenantWith(triggers: readonly Json[]) {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, triggers, { nextAt: DUE });
    return { tenantId, target, waiters: await world.fillWaiting(tenantId) };
  }

  it('a launch gets `WORKFLOW_QUEUE_FULL`, and stores nothing', async () => {
    const tenantId = await world.tenant();
    const target = await world.db.workflow({ tenantId });
    const waiters = await world.fillWaiting(tenantId, MAX_WAITING);
    const caller = world.admin(tenantId);

    await expect(launch(caller)).rejects.toMatchObject({ code: 'WORKFLOW_QUEUE_FULL' });
    expect(await world.runsOfWorkflow(target)).toEqual([]);

    await world.endOneWaiting(waiters);
    await launch(caller);
    expect(await world.runsOfWorkflow(target)).toHaveLength(1);
  });

  it('the changes wait, and none is lost', async () => {
    const { tenantId, target, waiters } = await tenantWith([onEvent('changed')]);
    await world.change(tenantId, { tier: 'silver' });

    expect(await read(tenantId)).toMatchObject({ outcome: 'full', started: 0 });
    expect(await world.cursorOf(tenantId)).toBeUndefined();
    expect(await world.runsOfWorkflow(target)).toEqual([]);

    await world.endOneWaiting(waiters);
    expect(await read(tenantId)).toMatchObject({ outcome: 'read', started: 1 });
    expect(await world.runsOfWorkflow(target)).toHaveLength(1);
  });

  it('the schedules wait, and start when there is room', async () => {
    const { tenantId, target, waiters } = await tenantWith([onSchedule('daily', DAILY)]);

    expect(await fire(tenantId)).toBe(0);
    expect(await world.nextAtOf(target)).toEqual([DUE]);
    expect(await world.runsOfWorkflow(target)).toEqual([]);

    await world.endOneWaiting(waiters);
    expect(await fire(tenantId)).toBe(1);
    expect(await world.runsOfWorkflow(target)).toMatchObject([{ scheduled_for: DUE }]);
  });
});
