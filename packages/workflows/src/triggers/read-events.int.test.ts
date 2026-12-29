/**
 * Integration tests for tasks 9.1, 9.2 and 9.3 of 006-workflow-engine-core (design D5): the changes
 * of the catalog that start workflows, as `tayzu_app`, with the real entity service, the real
 * PostgreSQL and the real jq. The scenarios are of "A change in the catalog starts a workflow" of
 * `specs/workflows/spec.md`.
 *
 * Rows of `catalog_change_event` are seeded only for volume, for age, and for a change of a
 * blueprint.
 */
import { createJqRunner } from '@tayzu/expressions';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { MARKER, type Json } from '../definition/__fixtures__/definition.js';
import { parseDefinition } from '../definition/parse.js';
import {
  after,
  before,
  fakeExecutors,
  minutes,
  type SeededWorkflow,
} from '../engine/__fixtures__/engine-world.js';
import { executeRun } from '../engine/execute-run.js';
import { workflowPrincipal } from '../engine/principal.js';
import { createRunStore } from '../engine/run-store.js';
import { createRunQueue } from '../queue/run-queue.js';
import { createFormRunners } from '../service/form-runners.js';
import { createWorkflowService } from '../service/workflows.js';
import {
  DEATHS,
  DIED,
  dyingPool,
  ENDLESS,
  heldJq,
  HOUR,
  MAX_QUEUED,
  onEvent,
  openTriggerWorld,
  recordingJq,
  startedBy,
  type TriggerWorld,
} from './__fixtures__/trigger-world.js';
import { readEvents } from './read-events.js';

type ReadOptions = Parameters<typeof readEvents>[1];

const TURN_CHANGES = 50;
const TIER_CHANGED = '.diff.before.properties.tier != .diff.after.properties.tier';
const NOTHING = { started: 0, skipped: 0, tooLong: 0 };

let world: TriggerWorld;

beforeAll(async () => {
  world = await openTriggerWorld();
}, 120_000);

afterAll(async () => {
  await world.close();
});

beforeEach(async () => {
  await world.db.empty();
});

const read = (tenantId: string, options: Partial<ReadOptions> = {}) =>
  readEvents(tenantId, { pool: world.db.app, jqFactory: createJqRunner, ...options });

/** Turns until there is nothing to read. */
async function readAll(tenantId: string, options: Partial<ReadOptions> = {}) {
  const turns = [];
  for (let count = 0; count < 20; count += 1) {
    const turn = await read(tenantId, options);
    if (turn.outcome === 'idle') return turns;
    turns.push(turn);
  }
  throw new Error('the turns do not end');
}

/** The numbers of the changes that started a run, of one trigger or of all. */
async function startedSeqs(tenantId: string, trigger?: string): Promise<(string | null)[]> {
  return (await world.runsOf(tenantId))
    .filter((run) => trigger === undefined || run.trigger === trigger)
    .map((run) => run.event_seq);
}

/** The numbers after `seq`, `count` of them. */
const seqsAfter = (seq: string, count: number): string[] =>
  Array.from({ length: count }, (_, index) => String(BigInt(seq) + BigInt(index + 1)));

describe('9.1 reading the events once', () => {
  it.each(DEATHS)(
    'A worker that dies while it reads events, %s: ten runs, one for each event',
    async (death) => {
      const tenantId = await world.tenant();
      await world.publish(tenantId, [onEvent('changed', { condition: [TIER_CHANGED] })]);
      const start = await world.lastSeq(tenantId);
      for (let count = 0; count < 10; count += 1) {
        await world.change(tenantId, { tier: `tier-${String(count)}` });
      }

      await expect(read(tenantId, { pool: dyingPool(world.db.app, death) })).rejects.toThrow(DIED);
      const isSaved = death === 'after the commit';
      expect(await world.runsOf(tenantId)).toHaveLength(isSaved ? 10 : 0);

      await readAll(tenantId);

      expect(await startedSeqs(tenantId)).toEqual(seqsAfter(start, 10));
      expect(await world.cursorOf(tenantId)).toBe(await world.lastSeq(tenantId));
    },
  );

  it('two turns at the same time: the second one that saves starts nothing, and nothing is lost', async () => {
    const tenantId = await world.tenant();
    await world.publish(tenantId, [onEvent('changed', { condition: [TIER_CHANGED] })]);
    const start = await world.lastSeq(tenantId);
    await world.change(tenantId, { tier: 'silver' });
    await world.change(tenantId, { tier: 'bronze' });
    const held = heldJq();

    const slow = read(tenantId, { jqFactory: held.jqFactory });
    await Promise.race([held.reached, slow]);
    expect(await read(tenantId)).toEqual({ outcome: 'read', ...NOTHING, started: 2 });
    // A change that the slow one did not read must wait for the next turn.
    await world.change(tenantId, { tier: 'gold' });
    held.open();

    expect(await slow).toEqual({ outcome: 'read', ...NOTHING });
    expect(await startedSeqs(tenantId)).toEqual(seqsAfter(start, 2));
    await readAll(tenantId);
    expect(await startedSeqs(tenantId)).toEqual(seqsAfter(start, 3));
  });

  it('a workflow saved during a turn: that turn starts nothing, and the next one reads the same', async () => {
    const tenantId = await world.tenant();
    const { app } = world.db;
    const jq = createJqRunner();
    const workflows = createWorkflowService({
      pool: app,
      authz: world.authz,
      blueprints: world.blueprints,
      jq,
      forms: createFormRunners(),
    });
    const admin = world.admin(tenantId);
    const definition = startedBy(onEvent('changed', { condition: [TIER_CHANGED] }));
    const held = heldJq();
    try {
      await workflows.create(admin, { definition });
      await world.change(tenantId, { tier: 'silver' });
      const seq = await world.lastSeq(tenantId);

      const slow = read(tenantId, { jqFactory: held.jqFactory });
      await Promise.race([held.reached, slow]);
      await workflows.update(admin, {
        workflow: 'graph',
        definition: { ...definition, title: 'Another title' },
        expectedVersion: 1,
      });
      held.open();

      expect(await slow).toEqual({ outcome: 'read', ...NOTHING });
      expect(await world.runsOf(tenantId)).toEqual([]);

      await readAll(tenantId);
      expect(await world.runsOf(tenantId)).toMatchObject([{ event_seq: seq, version: 2 }]);
    } finally {
      await jq.close();
    }
  });

  it('a trigger sees nothing from before it was published', async () => {
    const tenantId = await world.tenant();
    const start = await world.lastSeq(tenantId);
    await world.publish(tenantId, [onEvent('changed')], { identifier: 'first' });
    await world.change(tenantId, { tier: 'silver' });
    const later = await world.publish(tenantId, [onEvent('changed')], { identifier: 'later' });
    await world.change(tenantId, { tier: 'bronze' });

    await readAll(tenantId);

    const runs = await world.runsOf(tenantId);
    const seqsOf = (isLater: boolean) =>
      runs
        .filter(({ workflow_id }) => (workflow_id === later.workflowId) === isLater)
        .map(({ event_seq }) => event_seq);
    expect(seqsOf(false)).toEqual(seqsAfter(start, 2));
    expect(seqsOf(true)).toEqual(seqsAfter(start, 2).slice(1));
  });

  it('with no change after it was published, there is nothing to read', async () => {
    const tenantId = await world.tenant();
    await world.publish(tenantId, [onEvent('created', { type: 'ENTITY_CREATED' })]);

    expect(await read(tenantId)).toEqual({ outcome: 'idle', ...NOTHING });
    expect(await world.runsOf(tenantId)).toEqual([]);
  });

  it('a trigger that is not published does not fire', async () => {
    const tenantId = await world.tenant();
    await world.publish(tenantId, [onEvent('changed'), onEvent('draft', { published: false })]);
    await world.change(tenantId, { tier: 'silver' });

    await readAll(tenantId);

    expect((await world.runsOf(tenantId)).map(({ trigger }) => trigger)).toEqual(['changed']);
  });

  it('the cursor reaches the last change also when none matched', async () => {
    const tenantId = await world.tenant();
    await world.publish(tenantId, [onEvent('changed')]);
    await world.change(tenantId, { tier: 'silver' }, { blueprint: 'release' });

    expect(await read(tenantId)).toEqual({ outcome: 'read', ...NOTHING });

    expect(await world.runsOf(tenantId)).toEqual([]);
    expect(await world.cursorOf(tenantId)).toBe(await world.lastSeq(tenantId));
    expect(await read(tenantId)).toEqual({ outcome: 'idle', ...NOTHING });
  });

  it('many changes take several turns, of up to 50 changes each', async () => {
    const tenantId = await world.tenant();
    await world.publish(tenantId, [onEvent('changed')]);
    const start = await world.lastSeq(tenantId);
    const count = 2 * TURN_CHANGES + 20;
    await world.seedChanges(tenantId, { count });

    const turns = await readAll(tenantId);

    expect(Math.max(...turns.map(({ started }) => started))).toBeLessThanOrEqual(TURN_CHANGES);
    expect(turns.reduce((sum, { started }) => sum + started, 0)).toBe(count);
    expect(await startedSeqs(tenantId)).toEqual(seqsAfter(start, count));
  });

  it('reads nothing of another tenant', async () => {
    const [tenantId, other] = [await world.tenant(), await world.tenant()];
    for (const tenant of [tenantId, other]) {
      await world.publish(tenant, [onEvent('changed')]);
      await world.change(tenant, { tier: 'silver' });
    }

    await readAll(tenantId);

    expect(await world.runsOf(tenantId)).toHaveLength(1);
    expect(await world.runsOf(other)).toEqual([]);
    expect(await world.cursorOf(other)).toBeUndefined();
  });
});

describe('9.2 matching', () => {
  it('An entity changes: one run starts, with the entity before and after the change', async () => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [
      onEvent('changed', { condition: [TIER_CHANGED] }),
    ]);
    await world.db.addVersion(target, 2, {
      ...startedBy(onEvent('changed', { condition: [TIER_CHANGED] })),
      title: 'Second',
    });
    await world.change(tenantId, { tier: 'silver' });
    const seq = await world.lastSeq(tenantId);

    expect(await read(tenantId)).toEqual({ outcome: 'read', ...NOTHING, started: 1 });

    const runs = await world.runsOf(tenantId);
    expect(runs).toMatchObject([
      {
        workflow_id: target.workflowId,
        version: 2,
        trigger: 'changed',
        trigger_type: 'event',
        state: 'queued',
        reason: null,
        launched_by_type: null,
        launched_by_id: null,
        chain: 0,
        event_seq: seq,
        scheduled_for: null,
        attempts: 0,
        finished_at: null,
      },
    ]);
    const service = { identifier: 'api', blueprint: 'service', title: 'Api', icon: null };
    const rest = { relations: {}, status: null };
    // All of it: nothing says who made the change.
    expect(runs[0]?.trigger_output).toEqual({
      event: {
        type: 'ENTITY_UPDATED',
        blueprint: 'service',
        identifier: 'api',
        occurredAt: (await world.timesOfChanges(tenantId)).get(seq),
      },
      diff: {
        before: { ...service, ...rest, properties: { tier: 'gold', language: 'go' } },
        after: { ...service, ...rest, properties: { tier: 'silver', language: 'go' } },
      },
    });
  });

  it('The condition is not met: another property changes, and no run starts', async () => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [
      onEvent('changed', { condition: [TIER_CHANGED] }),
    ]);
    await world.change(tenantId, { language: 'rust' });

    expect(await read(tenantId)).toEqual({ outcome: 'read', ...NOTHING });

    expect(await world.runsOf(tenantId)).toEqual([]);
    expect(await world.workflowRow(target)).toEqual({ last_problem: null, skipped_events: 0 });
  });

  it('each kind of change starts only its triggers, with what was there before and after', async () => {
    const tenantId = await world.tenant();
    const { entities, admin } = world;
    const name = { blueprint: 'service', identifier: 'web' };
    await world.publish(tenantId, [
      onEvent('created', { type: 'ENTITY_CREATED' }),
      onEvent('updated', { type: 'ENTITY_UPDATED' }),
      onEvent('deleted', { type: 'ENTITY_DELETED' }),
      onEvent('any', { type: 'ANY_ENTITY_CHANGE' }),
    ]);
    const start = await world.lastSeq(tenantId);

    await world.change(tenantId, { tier: 'one' }, name);
    await entities.upsert(admin(tenantId), {
      ...name,
      title: 'Web',
      icon: 'Rocket',
      spec: { properties: { tier: 'two' }, relations: { dependsOn: ['api'] } },
      mode: 'merge',
    });
    await entities.writeStatus(admin(tenantId), {
      ...name,
      properties: { health: 'good' },
      observedGeneration: 2,
      source: 'monitor',
    });
    await entities.delete(admin(tenantId), name);
    await world.change(tenantId, { tier: 'three' }, name);

    await readAll(tenantId);

    const [first = '', second = '', third = '', fourth = '', fifth = ''] = seqsAfter(start, 5);
    expect(await startedSeqs(tenantId, 'created')).toEqual([first, fifth]);
    expect(await startedSeqs(tenantId, 'updated')).toEqual([second, third]);
    expect(await startedSeqs(tenantId, 'deleted')).toEqual([fourth]);
    expect(await startedSeqs(tenantId, 'any')).toEqual([first, second, third, fourth, fifth]);

    const one = { ...name, title: 'Api', properties: { tier: 'one' }, status: null };
    const two = {
      ...name,
      title: 'Web',
      icon: 'Rocket',
      properties: { tier: 'two' },
      relations: { dependsOn: ['api'] },
      status: null,
    };
    const good = { ...two, status: { properties: { health: 'good' } } };
    const again = { ...name, title: 'Api', properties: { tier: 'three' }, status: null };
    const outputs = (await world.runsOf(tenantId))
      .filter(({ trigger }) => trigger === 'any')
      .map(({ trigger_output }) => trigger_output);
    expect(outputs).toMatchObject([
      { event: { type: 'ENTITY_CREATED' }, diff: { before: null, after: one } },
      { event: { type: 'ENTITY_UPDATED' }, diff: { before: one, after: two } },
      { event: { type: 'ENTITY_UPDATED' }, diff: { before: two, after: good } },
      { event: { type: 'ENTITY_DELETED' }, diff: { before: good, after: null } },
      { event: { type: 'ENTITY_CREATED' }, diff: { before: null, after: again } },
    ]);
  });

  it('a change of a blueprint is not one of the entity with its name', async () => {
    const tenantId = await world.tenant();
    await world.change(tenantId, { tier: 'one' }, { identifier: 'service' });
    await world.publish(tenantId, [onEvent('any', { type: 'ANY_ENTITY_CHANGE' })]);
    await world.seedChanges(tenantId, { kind: 'blueprint', identifier: 'service' });
    await world.change(tenantId, { tier: 'two' }, { identifier: 'service' });

    await readAll(tenantId);

    expect(await world.runsOf(tenantId)).toMatchObject([
      {
        event_seq: await world.lastSeq(tenantId),
        trigger_output: { diff: { before: { properties: { tier: 'one' } } } },
      },
    ]);
  });

  it('all the expressions must give exactly true, or one with `or`, and none always matches', async () => {
    const tenantId = await world.tenant();
    const jq = (expressions: readonly string[], combinator?: string): Json => ({
      type: 'JQ',
      expressions,
      ...(combinator !== undefined && { combinator }),
    });
    const cases: readonly [name: string, condition: Json | undefined, matches: boolean][] = [
      ['no-condition', undefined, true],
      ['no-expressions', jq([]), true],
      ['no-expressions-or', jq([], 'or'), true],
      ['both', jq(['true', '.diff.after.properties.tier == "silver"'], 'and'), true],
      ['one-of-both', jq(['true', 'false'], 'and'), false],
      ['one-by-default', jq(['true', 'false']), false],
      ['either', jq(['false', 'true'], 'or'), true],
      ['neither', jq(['false', 'null'], 'or'), false],
      ['a-number', jq(['1']), false],
      ['a-text', jq(['"true"']), false],
      ['a-number-or', jq(['1', '"true"'], 'or'), false],
      ['the-event', jq(['.event.type == "ENTITY_UPDATED" and .event.identifier == "api"']), true],
    ];
    const targets = new Map<string, SeededWorkflow>();
    for (const [identifier, condition] of cases) {
      const trigger = onEvent('changed', condition === undefined ? {} : { condition });
      targets.set(identifier, await world.publish(tenantId, [trigger], { identifier }));
    }
    await world.change(tenantId, { tier: 'silver' });

    await readAll(tenantId);

    const started = new Set((await world.runsOf(tenantId)).map(({ workflow_id }) => workflow_id));
    const answers = [...targets].map(([name, { workflowId }]) => [name, started.has(workflowId)]);
    expect(answers).toEqual(cases.map(([name, , matches]) => [name, matches]));
    for (const target of targets.values()) {
      expect((await world.workflowRow(target)).last_problem).toBeNull();
    }
  });

  it.each([
    { how: 'an error', expression: '(.diff.after.properties.tier | tonumber) > 0' },
    {
      how: 'two results',
      expression: 'if .diff.after.properties.tier == "7" then true else true, true end',
    },
  ])(
    'A condition that fails, with $how: no run, the workflow shows it, and the next event is read',
    async ({ expression }) => {
      const tenantId = await world.tenant();
      const target = await world.publish(tenantId, [
        onEvent('changed', { condition: [expression] }),
      ]);
      const other = await world.publish(tenantId, [onEvent('changed')], { identifier: 'other' });
      await world.change(tenantId, { tier: MARKER });
      await world.change(tenantId, { tier: '7' });
      const seq = await world.lastSeq(tenantId);

      await readAll(tenantId);

      const runs = await world.runsOf(tenantId);
      const of = ({ workflowId }: SeededWorkflow) =>
        runs.filter((run) => run.workflow_id === workflowId).map((run) => run.event_seq);
      expect(of(target)).toEqual([seq]);
      expect(of(other)).toHaveLength(2);
      // Nothing else: no text of the tenant.
      const { last_problem: problem } = await world.workflowRow(target);
      expect(problem).toEqual({
        trigger: 'changed',
        reason: 'condition_failed',
        at: expect.any(String) as string,
      });
      expect(Date.parse(problem?.['at'] as string)).not.toBeNaN();
      expect((await world.workflowRow(other)).last_problem).toBeNull();
    },
  );

  it('a condition that takes more than 1 second is not asked again in that turn', async () => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [onEvent('slow', { condition: [ENDLESS] })]);
    await world.publish(tenantId, [onEvent('changed', { condition: [TIER_CHANGED] })], {
      identifier: 'other',
    });
    const start = await world.lastSeq(tenantId);
    for (const tier of ['one', 'two', 'three']) await world.change(tenantId, { tier });
    const jq = recordingJq();
    const timesAsked = () => jq.programs.filter((program) => program.includes(ENDLESS)).length;

    await read(tenantId, { jqFactory: jq.jqFactory });

    expect(timesAsked()).toBe(1);
    expect(await startedSeqs(tenantId, 'slow')).toEqual([]);
    expect(await startedSeqs(tenantId, 'changed')).toEqual(seqsAfter(start, 3));
    expect((await world.workflowRow(target)).last_problem).toMatchObject({
      trigger: 'slow',
      reason: 'condition_timeout',
    });

    await world.change(tenantId, { tier: 'four' });
    await read(tenantId, { jqFactory: jq.jqFactory });
    expect(timesAsked()).toBe(2);
    expect(await startedSeqs(tenantId, 'changed')).toEqual(seqsAfter(start, 4));
  }, 30_000);

  it('the conditions of one change share a time, so many slow ones do not hold back the others', async () => {
    const tenantId = await world.tenant();
    const triggers = ['a', 'b', 'c', 'd', 'e'].map((name) =>
      onEvent(name, { condition: [ENDLESS] }),
    );
    const slow = await world.publish(tenantId, triggers);
    await world.publish(tenantId, [onEvent('always')], { identifier: 'other' });
    const start = await world.lastSeq(tenantId);
    await world.change(tenantId, { tier: 'one' });
    const jq = recordingJq();

    const result = await read(tenantId, { jqFactory: jq.jqFactory, changeMs: 2_500 });

    // Each one takes a second, so the last ones are not asked.
    const asked = jq.programs.length;
    expect(asked).toBeGreaterThan(1);
    expect(asked).toBeLessThan(triggers.length);
    expect(result).toMatchObject({ outcome: 'read', started: 1 });
    expect(await startedSeqs(tenantId, 'always')).toEqual(seqsAfter(start, 1));
    expect((await world.workflowRow(slow)).last_problem).toMatchObject({
      trigger: 'e',
      reason: 'condition_timeout',
    });
    // The change is done: the next turn does not ask again.
    await read(tenantId, { jqFactory: jq.jqFactory, changeMs: 2_500 });
    expect(jq.programs).toHaveLength(asked);
  }, 30_000);
});

describe('9.3 chains', () => {
  /** A run of `target` that came after `chain` others. */
  async function runAt(target: SeededWorkflow, chain: number): Promise<string> {
    const runId = await world.db.run(target, { state: 'running', createdAt: new Date() });
    await world.db.owner.query('update workflow_run set chain = $2 where id = $1', [runId, chain]);
    return runId;
  }

  it('A workflow that starts itself: five runs one after another, and the sixth executes nothing', async () => {
    const tenantId = await world.tenant();
    await world.publish(tenantId, [onEvent('changed')]);
    const fakes = fakeExecutors({
      write: async ({ context: { run } }) => {
        const by = workflowPrincipal({
          tenantId,
          workflow: run.workflow.identifier,
          runId: run.id,
          definition: run.definition,
        });
        await world.change(tenantId, { tier: run.id }, { by });
        return { state: 'succeeded', output: {} };
      },
    });
    const queue = createRunQueue({ pool: world.db.workers[0] });
    const unexpected: unknown[] = [];
    /** False when no run waits. */
    const executeNext = async (): Promise<boolean> => {
      const run = await queue.take({ leaseMs: minutes(2), perTenant: 100 });
      if (run === null) return false;
      try {
        await executeRun(run, {
          queue,
          store: createRunStore({ pool: world.db.app }),
          executors: fakes.executors,
          jqFactory: createJqRunner,
          leaseMs: minutes(2),
          signal: new AbortController().signal,
          onUnexpected: (error) => unexpected.push(error),
        });
      } finally {
        queue.leave(run);
      }
      return true;
    };

    await world.change(tenantId, { tier: 'silver' });
    const turns = [];
    for (let count = 0; count < 12; count += 1) {
      turns.push(await read(tenantId));
      while (await executeNext());
    }

    expect(unexpected).toEqual([]);
    const runs = await world.runsOf(tenantId);
    const succeeded = { state: 'succeeded', reason: null };
    expect(runs).toMatchObject([
      { ...succeeded, chain: 0 },
      { ...succeeded, chain: 1 },
      { ...succeeded, chain: 2 },
      { ...succeeded, chain: 3 },
      { ...succeeded, chain: 4 },
      { state: 'failed', reason: 'chain_too_long', chain: 5, attempts: 0, started_at: null },
    ]);
    const last = runs[5];
    expect(last?.finished_at).toBeInstanceOf(Date);
    expect(await world.db.nodesOf(last?.id ?? '')).toEqual({});
    expect(fakes.calls.map(({ context }) => context.run.id)).toEqual(
      runs.slice(0, 5).map(({ id }) => id),
    );
    expect(turns.filter(({ outcome }) => outcome === 'read')).toEqual([
      ...Array.from({ length: 5 }, () => ({ outcome: 'read', ...NOTHING, started: 1 })),
      { outcome: 'read', ...NOTHING, tooLong: 1 },
    ]);
  }, 60_000);

  it('the chain goes on through another workflow, and the next one starts from the run that wrote', async () => {
    const tenantId = await world.tenant();
    const writer = await world.db.workflow({ tenantId, identifier: 'writer' });
    await world.publish(tenantId, [onEvent('changed')]);
    const definition = parseDefinition(startedBy(onEvent('changed')));
    for (const chain of [2, 4]) {
      const by = workflowPrincipal({
        tenantId,
        workflow: 'writer',
        runId: await runAt(writer, chain),
        definition,
      });
      await world.change(tenantId, { tier: `after-${String(chain)}` }, { by });
    }
    await world.change(tenantId, { tier: 'by-a-person' });

    expect(await read(tenantId)).toEqual({ outcome: 'read', started: 2, skipped: 0, tooLong: 1 });

    const started = { state: 'queued', reason: null };
    expect(await world.runsOf(tenantId)).toMatchObject([
      { ...started, chain: 3 },
      { state: 'failed', reason: 'chain_too_long', chain: 5 },
      { ...started, chain: 0 },
    ]);
  });

  it('a run that a run with an unknown cause started has it unknown too (007 design D2)', async () => {
    const tenantId = await world.tenant();
    const writer = await world.db.workflow({ tenantId, identifier: 'writer' });
    await world.publish(tenantId, [onEvent('changed')]);
    const definition = parseDefinition(startedBy(onEvent('changed')));
    for (const isUnknown of [true, false]) {
      const runId = await runAt(writer, 0);
      await world.db.owner.query(
        `update workflow_run set cause_unknown = $2, caused_by = '[{"type":"user","id":"u-1"}]'
          where id = $1`,
        [runId, isUnknown],
      );
      const by = workflowPrincipal({ tenantId, workflow: 'writer', runId, definition });
      await world.change(tenantId, { tier: `unknown-${String(isUnknown)}` }, { by });
    }

    await readAll(tenantId);

    expect(await world.runsOf(tenantId)).toMatchObject([
      { chain: 1, cause_unknown: true },
      { chain: 1, cause_unknown: false },
    ]);
  });

  it('a person whose id looks like a run starts a chain of their own', async () => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [onEvent('changed')]);
    const runId = await runAt(target, 4);
    const by = world.admin(tenantId, `graph:${runId}`);
    await world.change(tenantId, { tier: 'silver' }, { by });

    await readAll(tenantId);

    expect(await world.runsOf(tenantId)).toMatchObject([{ state: 'queued', chain: 0 }]);
  });
});

describe('9.3 a full queue', () => {
  it('A full queue: the events wait, and none is lost while it is less than 24 hours old', async () => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [onEvent('changed')]);
    await world.change(tenantId, { tier: 'read' });
    await readAll(tenantId);
    const start = await world.lastSeq(tenantId);
    await world.fillQueue(tenantId, MAX_QUEUED - 1);
    for (const tier of ['one', 'two', 'three']) await world.change(tenantId, { tier });
    const later = { now: () => after(new Date(), 23 * HOUR) };

    expect(await read(tenantId)).toEqual({ outcome: 'full', ...NOTHING });
    expect(await read(tenantId, later)).toEqual({ outcome: 'full', ...NOTHING });
    expect(await world.runsOf(tenantId)).toHaveLength(1);
    expect(await world.cursorOf(tenantId)).toBe(start);

    await world.emptyQueue(tenantId);
    await readAll(tenantId, later);

    expect((await startedSeqs(tenantId)).slice(1)).toEqual(seqsAfter(start, 3));
    expect(await world.workflowRow(target)).toEqual({ last_problem: null, skipped_events: 0 });
  });

  it('A full queue: the ones that are skipped are counted, once', async () => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [onEvent('changed')]);
    await world.fillQueue(tenantId);
    await world.seedChanges(tenantId, { count: 3, occurredAt: before(new Date(), 25 * HOUR) });
    await world.change(tenantId, { tier: 'fresh' });
    const seq = await world.lastSeq(tenantId);

    const turns = [await read(tenantId), await read(tenantId), await read(tenantId)];

    expect(turns.reduce((sum, { skipped }) => sum + skipped, 0)).toBe(3);
    expect(turns.at(-1)).toEqual({ outcome: 'full', ...NOTHING });
    expect(await world.runsOf(tenantId)).toEqual([]);
    expect((await world.workflowRow(target)).skipped_events).toBe(3);

    await world.emptyQueue(tenantId);
    await readAll(tenantId);

    expect(await startedSeqs(tenantId)).toEqual([seq]);
    expect((await world.workflowRow(target)).skipped_events).toBe(3);
  });

  it('never more than 1,000 runs wait when there is room only for some', async () => {
    const tenantId = await world.tenant();
    await world.publish(tenantId, [onEvent('changed')]);
    const start = await world.lastSeq(tenantId);
    await world.fillQueue(tenantId, MAX_QUEUED - 2);
    await world.seedChanges(tenantId, { count: 5 });

    for (let count = 0; count < 3; count += 1) await read(tenantId);
    expect(await world.queued(tenantId)).toBeLessThanOrEqual(MAX_QUEUED);

    await world.emptyQueue(tenantId);
    await readAll(tenantId);
    expect(await startedSeqs(tenantId)).toEqual(seqsAfter(start, 5));
  });

  it('a change older than 24 hours counts for each trigger that it matches, with no condition', async () => {
    const tenantId = await world.tenant();
    const occurredAt = before(new Date(), 25 * HOUR);
    await world.seedChanges(tenantId, { occurredAt });
    const jq = recordingJq();
    const matching = await world.publish(tenantId, [
      onEvent('changed', { condition: ['error("never")'] }),
      onEvent('any', { type: 'ANY_ENTITY_CHANGE', condition: ['false'] }),
      onEvent('deleted', { type: 'ENTITY_DELETED' }),
      onEvent('draft', { published: false }),
    ]);
    const other = await world.publish(tenantId, [onEvent('changed', { blueprint: 'release' })], {
      identifier: 'other',
    });
    await world.seedChanges(tenantId, { count: 2, occurredAt });

    await readAll(tenantId, { jqFactory: jq.jqFactory });

    expect(await world.runsOf(tenantId)).toEqual([]);
    expect(await world.workflowRow(matching)).toEqual({ last_problem: null, skipped_events: 4 });
    expect(await world.workflowRow(other)).toEqual({ last_problem: null, skipped_events: 0 });
    expect(jq.programs).toEqual([]);
    expect(await world.cursorOf(tenantId)).toBe(await world.lastSeq(tenantId));
  });
});
