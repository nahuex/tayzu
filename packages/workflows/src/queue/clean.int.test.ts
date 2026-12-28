/**
 * Integration tests for task 10.2 of 006-workflow-engine-core (design D13): a run is deleted 90 days
 * after it ends. The scenario is of `specs/org-deletion-and-data-retention/spec.md`.
 *
 * The clocks are fixed and in the past, because the database also checks the real one.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  after,
  before,
  chain,
  entity,
  minutes,
  type SeededWorkflow,
} from '../engine/__fixtures__/engine-world.js';
import { openProcessWorld, type ProcessWorld } from '../worker/__fixtures__/process-world.js';
import { createRunQueue } from './run-queue.js';

const NOW = new Date('2026-06-15T10:00:00.000Z');
const days = (count: number): number => minutes(count * 24 * 60);
const RETENTION = days(90);
const OLD = before(NOW, days(91));
const WAIT = { timeout: 15_000, interval: 20 };

let world: ProcessWorld;

beforeAll(async () => {
  world = await openProcessWorld();
}, 120_000);
afterAll(async () => {
  await world.close();
});
beforeEach(async () => {
  await world.db.empty();
});
afterEach(async () => {
  await world.stopAll();
});

const cleanAt = (now: Date) =>
  createRunQueue({ pool: world.db.workers[0], now: () => now }).clean();

async function idsOf(table: 'workflow_run' | 'workflow_node_run'): Promise<readonly string[]> {
  // `table` is a literal of this file.
  const { rows } = await world.db.owner.query<{ id: string }>(`select id from ${table}`);
  return rows.map(({ id }) => id).sort();
}

const ended = (target: SeededWorkflow, at: Date, version = 1): Promise<string> =>
  world.db.run(target, { state: 'succeeded', createdAt: at, version });

describe('An old run (10.2)', () => {
  it('An old run: it is gone, and what it wrote stays in the history of the catalog', async () => {
    const tenantId = await world.tenant();
    const { runId, workflowId } = await world.queued(
      chain(entity('write', { mapping: { identifier: 'api', properties: { tier: 'written' } } })),
      { tenantId, createdAt: OLD },
    );
    const historyOf = async (): Promise<readonly unknown[]> => {
      const { rows } = await world.db.owner.query<{ event: unknown }>(
        `select to_jsonb(e) as event from catalog_change_event e
          where tenant_id = $1 and actor_id = $2`,
        [tenantId, `graph:${runId}`],
      );
      return rows.map(({ event }) => event);
    };
    const first = await world.start({ now: () => OLD });
    await vi.waitFor(async () => {
      expect(await world.db.runRow(runId)).toMatchObject({ state: 'succeeded', finished_at: OLD });
    }, WAIT);
    await first.stop();
    const history = await historyOf();
    expect(history).toMatchObject([{ resource_identifier: 'api', actor_type: 'workflow' }]);

    await world.start({ now: () => NOW });

    await vi.waitFor(async () => {
      expect(await idsOf('workflow_run')).toEqual([]);
    }, WAIT);
    expect(await idsOf('workflow_node_run')).toEqual([]);
    expect(await historyOf()).toEqual(history);
    expect(
      await world.entities.get(world.admin(tenantId), { blueprint: 'service', identifier: 'api' }),
    ).toMatchObject({ spec: { properties: { tier: 'written' } } });
    // The workflow is not old: only its run.
    const { rows } = await world.db.owner.query('select id from workflow');
    expect(rows).toEqual([{ id: workflowId }]);
  });

  it('deletes only after 90 days, of every organization, and says of which workflow each one was', async () => {
    const [one, two] = [await world.db.workflow(), await world.db.workflow()];
    const kept = await ended(one, before(NOW, RETENTION - 1));
    const keptNode = await world.db.node(one, kept, 'a', { state: 'succeeded' });
    const failed = await world.db.run(two, {
      state: 'failed',
      createdAt: before(NOW, RETENTION + 1),
    });
    await world.db.node(two, failed, 'a', { state: 'failed' });
    await ended(one, OLD);

    const cleaned = await cleanAt(NOW);

    expect(cleaned).toHaveLength(2);
    expect(cleaned).toEqual(expect.arrayContaining([one, two]));
    expect(await idsOf('workflow_run')).toEqual([kept]);
    expect(await idsOf('workflow_node_run')).toEqual([keptNode]);
    expect(await cleanAt(NOW)).toEqual([]);
  });

  it('deletes a cancelled one after 90 days too', async () => {
    const target = await world.db.workflow();
    const [, recent] = [
      await world.db.run(target, { state: 'cancelled', createdAt: before(NOW, RETENTION + 1) }),
      await world.db.run(target, { state: 'cancelled', createdAt: before(NOW, RETENTION - 1) }),
    ];

    expect(await cleanAt(NOW)).toEqual([target]);
    expect(await idsOf('workflow_run')).toEqual([recent]);
  });

  it.each(['queued', 'running', 'waiting'] as const)(
    'never deletes a run that did not end: %s',
    async (state) => {
      const id = await world.db.run(await world.db.workflow(), { state, createdAt: OLD });

      expect(await cleanAt(NOW)).toEqual([]);
      expect(await idsOf('workflow_run')).toEqual([id]);
    },
  );

  it('a clock that is wrong deletes nothing recent', async () => {
    const id = await ended(await world.db.workflow(), before(new Date(), days(2)));

    expect(await cleanAt(after(new Date(), days(365)))).toEqual([]);
    expect(await idsOf('workflow_run')).toEqual([id]);
  });

  it('deletes 1,000 at a time', async () => {
    const target = await world.db.workflow();
    await world.db.runs(target, 1_001, { state: 'succeeded', createdAt: OLD });

    expect(await cleanAt(NOW)).toHaveLength(1_000);
    expect(await cleanAt(NOW)).toEqual([target]);
    expect(await idsOf('workflow_run')).toEqual([]);
  });
});

describe('the versions that no run has (10.2)', () => {
  async function versionsOf({ workflowId }: SeededWorkflow): Promise<readonly number[]> {
    const { rows } = await world.db.owner.query<{ version: number }>(
      'select version from workflow_version where workflow_id = $1 order by version',
      [workflowId],
    );
    return rows.map(({ version }) => version);
  }

  it('a version goes with its last run, unless it is the current one', async () => {
    const definition = chain(entity('a'));
    const target = await world.db.workflow({ definition });
    for (const version of [2, 3, 4]) await world.db.addVersion(target, version, definition);
    const current = await world.db.workflow({ definition });
    // The first one has nothing else, the second one has another run, and the third one waits.
    for (const version of [1, 2, 3]) await ended(target, OLD, version);
    const recent = await ended(target, before(NOW, days(1)), 2);
    const waits = await world.db.run(target, { state: 'waiting', createdAt: OLD, version: 3 });
    await ended(current, OLD);

    await world.start({ now: () => NOW });

    await vi.waitFor(async () => {
      expect(await versionsOf(target)).toEqual([2, 3, 4]);
    }, WAIT);
    expect(await idsOf('workflow_run')).toEqual([recent, waits].sort());
    // It stops first, so that it has nothing left to delete.
    await world.stopAll();
    expect(await versionsOf(target)).toEqual([2, 3, 4]);
    expect(await versionsOf(current)).toEqual([1]);
  });
});
