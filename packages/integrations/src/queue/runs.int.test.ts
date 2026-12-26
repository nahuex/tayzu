/**
 * Tasks 4.1, 4.2 and 4.3 of 004-integrations-sdk-core: the queue of the full syncs
 * (design D4, D7 and D10; spec `integrations`, "Two at once", "A run that ends the worker"
 * and "An organization that is being deleted").
 *
 * The file has a private database, so a run that is taken is always one of its own.
 */
import { randomUUID } from 'node:crypto';

import { withTenantTransaction } from '@tayzu/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  after,
  before,
  type Clock,
  clockAt,
  minutes,
  openQueueDatabase,
  type QueueDatabase,
  type RunRow,
  type SeededIntegration,
} from './__fixtures__/queue-database.js';
import type { RunRequest } from './runs.js';
import { createQueue, requestRun, type RunToDo, saveReport, type TakenRun } from './queue.js';

const NOW = new Date('2026-03-02T10:00:00.000Z');
const LEASE_MS = minutes(2);
const LEASE = { leaseMs: LEASE_MS };
const ADMIN = { type: 'user', id: 'u-admin' } as const;

let db: QueueDatabase;
let clock: Clock;
let worker: ReturnType<typeof createQueue>;
let otherWorker: ReturnType<typeof createQueue>;

beforeAll(async () => {
  db = await openQueueDatabase();
}, 120_000);

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.empty();
  clock = clockAt(NOW);
  worker = createQueue({ pool: db.workers[0], now: clock.now });
  otherWorker = createQueue({ pool: db.workers[1], now: clock.now });
});

async function take(queue = worker): Promise<RunToDo> {
  const run = await queue.takeRun(LEASE);
  if (run === null) throw new Error('no run was taken');
  return run;
}

async function row(id: string): Promise<RunRow> {
  const found = await db.runRow(id);
  if (found === undefined) throw new Error('the run does not exist');
  return found;
}

/** An active integration with a run that is ready since `minutesAgo`. */
async function ready(minutesAgo = 1): Promise<SeededIntegration & { readonly runId: string }> {
  const target = await db.integration();
  const runId = await db.run(target, { createdAt: before(NOW, minutes(minutesAgo)) });
  return { ...target, runId };
}

const loseTheLease = (): void => {
  clock.at = after(clock.at, LEASE_MS + 1);
};

describe('4.1 taking a run', () => {
  it('takes a ready run with a new lease, and counts the attempt', async () => {
    const { runId, tenantId, integrationId } = await ready();

    const run = await take();

    expect(run).toMatchObject({ id: runId, tenantId, integrationId, type: 'full', attempts: 1 });
    expect(await row(runId)).toMatchObject({
      state: 'running',
      attempts: 1,
      lease_id: run.leaseId,
      lease_until: after(NOW, LEASE_MS),
      started_at: NOW,
      finished_at: null,
    });
  });

  it('answers null when there is no run', async () => {
    await db.integration();

    expect(await worker.takeRun(LEASE)).toBeNull();
  });

  it('waits until the run may start', async () => {
    const target = await db.integration();
    const id = await db.run(target, { createdAt: NOW, notBefore: after(NOW, minutes(5)) });

    expect(await worker.takeRun(LEASE)).toBeNull();

    clock.at = after(NOW, minutes(5) + 1);
    expect((await take()).id).toBe(id);
  });

  it('two workers never take the same run', async () => {
    const seeded = await Promise.all(Array.from({ length: 12 }, () => ready()));

    const together = await Promise.all(
      seeded.map((_, index) => (index % 2 === 0 ? worker : otherWorker).takeRun(LEASE)),
    );
    const taken = together.filter((run) => run !== null);
    for (let run = await worker.takeRun(LEASE); run !== null; run = await worker.takeRun(LEASE)) {
      taken.push(run);
    }

    expect(taken.map(({ id }) => id).sort()).toEqual(seeded.map(({ runId }) => runId).sort());
    expect(new Set(taken.map(({ leaseId }) => leaseId)).size).toBe(seeded.length);
  });

  it('only one of many workers takes a run, also one with a lost lease', async () => {
    for (let round = 0; round < 5; round += 1) {
      const { runId } = await ready();
      for (const attempts of [1, 2]) {
        const answers = await Promise.all(
          Array.from({ length: 8 }, (_, index) =>
            (index % 2 === 0 ? worker : otherWorker).takeRun(LEASE),
          ),
        );
        const taken = answers.filter((run) => run !== null);
        expect(taken.map(({ id }) => id)).toEqual([runId]);
        expect(await row(runId)).toMatchObject({ attempts, lease_id: taken[0]?.leaseId });
        loseTheLease();
      }
      await db.empty();
    }
  });

  it('a lost lease continues with another worker', async () => {
    const { runId } = await ready();
    const first = await take(worker);

    expect(await otherWorker.takeRun(LEASE), 'the lease is still held').toBeNull();

    loseTheLease();
    const second = await take(otherWorker);

    expect(second).toMatchObject({ id: runId, attempts: 2 });
    expect(second.leaseId).not.toBe(first.leaseId);
    expect(await row(runId)).toMatchObject({
      state: 'running',
      attempts: 2,
      lease_id: second.leaseId,
      lease_until: after(clock.at, LEASE_MS),
      started_at: NOW,
    });
  });

  it.each(['suspended', 'needs_attention'] as const)(
    'does not take the run of an integration that is %s',
    async (state) => {
      const target = await ready();
      await db.setIntegrationState(target, state);

      expect(await worker.takeRun(LEASE)).toBeNull();
      expect(await row(target.runId)).toMatchObject({ state: 'queued', attempts: 0 });
    },
  );

  it('An organization that is being deleted: its run is not taken, and the next one is', async () => {
    const deleted = await ready(10);
    await db.deletionMarker(deleted.tenantId, 'pending');
    const other = await ready(1);

    expect((await take()).id).toBe(other.runId);
    expect(await worker.takeRun(LEASE)).toBeNull();
    expect(await row(deleted.runId)).toMatchObject({ state: 'queued', attempts: 0 });
  });

  it('takes the run of an organization whose deletion was cancelled', async () => {
    const { tenantId, runId } = await ready();
    await db.deletionMarker(tenantId, 'cancelled');

    expect((await take()).id).toBe(runId);
  });
});

describe('4.1 renewing a run', () => {
  it('makes the lease longer, so no other worker takes the run', async () => {
    const { runId } = await ready();
    const run = await take();

    clock.at = after(NOW, minutes(1));
    expect(await worker.renew(run, LEASE)).toBe(true);
    expect(await row(runId)).toMatchObject({
      state: 'running',
      attempts: 1,
      lease_id: run.leaseId,
      lease_until: after(NOW, minutes(1) + LEASE_MS),
    });

    clock.at = after(NOW, LEASE_MS + 1);
    expect(await otherWorker.takeRun(LEASE)).toBeNull();
  });

  it('is false when another worker has the lease, and leaves that lease as it was', async () => {
    const { runId } = await ready();
    const lost = await take(worker);
    loseTheLease();
    const current = await take(otherWorker);
    const stored = await row(runId);

    clock.at = after(clock.at, 1_000);
    expect(await worker.renew(lost, LEASE)).toBe(false);
    expect(await row(runId)).toEqual(stored);
    expect(await otherWorker.renew(current, LEASE)).toBe(true);
  });

  it('is false when the integration was disconnected', async () => {
    const target = await ready();
    const run = await take();
    await db.deleteIntegration(target);

    expect(await worker.renew(run, LEASE)).toBe(false);
  });

  it('is false when the organization is being deleted', async () => {
    const { tenantId } = await ready();
    const run = await take();
    await db.deletionMarker(tenantId, 'pending');

    expect(await worker.renew(run, LEASE)).toBe(false);
  });
});

describe('a run that goes back until a time (design D7, Q15)', () => {
  const until = after(NOW, minutes(50));

  it('waits until then, and spends no attempt', async () => {
    const { runId } = await ready();
    const run = await take();

    expect(await worker.postponeRun(run, until)).toBe(true);

    expect(await row(runId)).toMatchObject({
      state: 'queued',
      attempts: 0,
      not_before: until,
      lease_id: null,
      lease_until: null,
      finished_at: null,
      reason: null,
    });
    clock.at = before(until, 1);
    expect(await otherWorker.takeRun(LEASE)).toBeNull();
    clock.at = until;
    expect(await otherWorker.takeRun(LEASE)).toMatchObject({ id: runId, attempts: 1 });
  });

  it('only then it says that it waited, also after another worker gives it back', async () => {
    await ready();
    const first = await take();
    expect(first).toMatchObject({ hasWaited: false });
    await worker.release(first);
    const again = await take();
    expect(again).toMatchObject({ hasWaited: false });

    await worker.postponeRun(again, until);
    clock.at = until;
    const waited = await take();
    expect(waited).toMatchObject({ hasWaited: true });
    await worker.release(waited);

    expect(await take(otherWorker)).toMatchObject({ hasWaited: true });
  });

  it('is false when another worker has the lease, and that run goes on', async () => {
    const { runId } = await ready();
    const lost = await take(worker);
    loseTheLease();
    await take(otherWorker);
    const stored = await row(runId);

    expect(await worker.postponeRun(lost, until)).toBe(false);
    expect(await row(runId)).toEqual(stored);
  });

  it('is false for a run that already finished', async () => {
    const { runId } = await ready();
    const run = await take();
    await worker.finish(run, 'succeeded');
    const stored = await row(runId);

    expect(await worker.postponeRun(run, until)).toBe(false);
    expect(await row(runId)).toEqual(stored);
  });
});

describe('the turns of the tenants (design D7, Q15)', () => {
  /** A run of another integration of the tenant, which is ready since `minutesAgo`. */
  const another = async (tenantId: string, minutesAgo: number): Promise<string> =>
    db.run(await db.integration({ tenantId }), { createdAt: before(NOW, minutes(minutesAgo)) });

  /** A run of the tenant that ended, whoever took it. */
  async function finished(tenantId: string, at: Date): Promise<void> {
    await db.run(await db.integration({ tenantId }), {
      state: 'succeeded',
      createdAt: at,
      finishedAt: at,
    });
  }

  it('a tenant not taken yet goes first, then the one taken longest ago, then the oldest run', async () => {
    const first = await ready(30);
    const second = await ready(20);
    const taken = [await take(), await take()];
    expect(taken.map(({ id }) => id)).toEqual([first.runId, second.runId]);
    // They end in the other order, and what is stored of a tenant does not count.
    for (const run of taken.reverse()) {
      clock.at = after(clock.at, 1_000);
      await worker.finish(run, 'succeeded');
    }
    const secondAgain = await another(second.tenantId, 15);
    const firstAgain = await another(first.tenantId, 10);
    const older = await ready(5);
    const newer = await ready(1);
    await finished(older.tenantId, after(clock.at, 1_000));

    const order = [await take(), await take(), await take(), await take()];

    expect(order.map(({ id }) => id)).toEqual([older.runId, newer.runId, firstAgain, secondAgain]);
  });

  it('a tenant that disconnects and connects again does not go before the others', async () => {
    const busy = await ready(30);
    const other = await ready(1);
    await finished(other.tenantId, before(NOW, minutes(600)));
    const run = await take();
    expect(run.id).toBe(busy.runId);
    await worker.finish(run, 'failed', 'sync_too_long');
    await db.deleteIntegration(busy);
    const again = await another(busy.tenantId, 20);

    const order = [await take(), await take()];

    expect(order.map(({ id }) => id)).toEqual([other.runId, again]);
  });

  it('a tenant whose run was postponed does not go before the others', async () => {
    const busy = await ready(30);
    const other = await ready(1);
    await finished(other.tenantId, before(NOW, minutes(600)));
    const run = await take();
    expect(run.id).toBe(busy.runId);
    const until = after(NOW, minutes(1));
    await worker.postponeRun(run, until);
    clock.at = until;

    const order = [await take(), await take()];

    expect(order.map(({ id }) => id)).toEqual([other.runId, busy.runId]);
  });

  it('a tenant with three integrations does not go three times before another tenant', async () => {
    const busy = await ready(30);
    for (const minutesAgo of [29, 28]) {
      await db.run(await db.integration({ tenantId: busy.tenantId }), {
        createdAt: before(NOW, minutes(minutesAgo)),
      });
    }
    const other = await ready(1);

    const order: string[] = [];
    for (let turn = 0; turn < 4; turn += 1) {
      const run = await take();
      order.push(run.tenantId);
      clock.at = after(clock.at, minutes(1));
      await worker.finish(run, 'succeeded');
    }

    expect(order).toEqual([busy.tenantId, other.tenantId, busy.tenantId, busy.tenantId]);
  });
});

describe('4.1 finishing a run', () => {
  it.each([
    ['succeeded', undefined],
    ['with_problems', undefined],
    ['failed', 'source_unavailable'],
    ['aborted', 'disconnected'],
  ] as const)('ends it as %s, and it is not taken again', async (state, reason) => {
    const { runId } = await ready();
    const run = await take();
    clock.at = after(NOW, minutes(1));

    expect(await worker.finish(run, state, reason)).toBe(true);

    expect(await row(runId)).toMatchObject({
      state,
      reason: reason ?? null,
      started_at: NOW,
      finished_at: clock.at,
    });
    loseTheLease();
    expect(await worker.takeRun(LEASE)).toBeNull();
  });

  it('is false for a run that already finished', async () => {
    const { runId } = await ready();
    const run = await take();
    await worker.finish(run, 'succeeded');
    const stored = await row(runId);

    clock.at = after(NOW, 1_000);
    expect(await worker.finish(run, 'failed', 'late')).toBe(false);
    expect(await row(runId)).toEqual(stored);
  });

  it('is false when another worker has the lease, and that run goes on', async () => {
    const { runId } = await ready();
    const lost = await take(worker);
    loseTheLease();
    const current = await take(otherWorker);
    const stored = await row(runId);

    expect(await worker.finish(lost, 'succeeded')).toBe(false);
    expect(await row(runId)).toEqual(stored);
    expect(await otherWorker.finish(current, 'succeeded')).toBe(true);
  });

  it('is false when the integration was disconnected', async () => {
    const target = await ready();
    const run = await take();
    await db.deleteIntegration(target);

    expect(await worker.finish(run, 'succeeded')).toBe(false);
  });
});

describe('4.1 the report of a run, written as `tayzu_app`', () => {
  const COUNTS = { repository: { created: 2, updated: 1, unchanged: 4, deleted: 0, failed: 1 } };
  const problem = (index: number) => ({
    kind: 'repository',
    object: `repository-${String(index)}`,
    field: '.properties.language',
    reason: 'expression_failed',
  });

  it('keeps the counts and the problems', async () => {
    const { runId, tenantId } = await ready();
    const run = await take();
    const problems = [problem(1), problem(2)];

    await withTenantTransaction(db.app, { tenantId }, (client) =>
      saveReport(client, run, { counts: COUNTS, problems }),
    );

    expect(await row(runId)).toMatchObject({ state: 'running', counts: COUNTS, problems });
  });

  it('keeps the first 100 problems', async () => {
    const { runId, tenantId } = await ready();
    const run = await take();
    const problems = Array.from({ length: 101 }, (_, index) => problem(index));

    await withTenantTransaction(db.app, { tenantId }, (client) =>
      saveReport(client, run, { counts: COUNTS, problems }),
    );

    expect((await row(runId)).problems).toEqual(problems.slice(0, 100));
  });

  it('changes nothing from the transaction of another tenant', async () => {
    const { runId } = await ready();
    const run = await take();
    const stored = await row(runId);

    // Whether it throws is not part of the contract.
    await Promise.allSettled([
      withTenantTransaction(db.app, { tenantId: `t-${randomUUID()}` }, (client) =>
        saveReport(client, run, { counts: COUNTS, problems: [problem(1)] }),
      ),
    ]);

    expect(await row(runId)).toEqual(stored);
  });
});

describe('4.2 one run at a time, and the oldest first', () => {
  const ask = (
    { tenantId, integrationId }: SeededIntegration,
    options: Partial<Pick<RunRequest, 'acceptDeletions' | 'requestedBy'>> = {},
  ) =>
    withTenantTransaction(db.app, { tenantId }, (client) =>
      requestRun(client, { tenantId, integrationId, requestedBy: ADMIN, ...options }),
    );

  /** `requestRun` uses the real time, so the workers must be past it. */
  const passTheRequest = (): void => {
    clock.at = after(new Date(), 1_000);
  };

  it('a requested run is stored with who asked, and a worker takes it', async () => {
    const target = await db.integration();

    const answer = await ask(target, { acceptDeletions: true });

    expect(answer.alreadyActive).toBe(false);
    expect(await db.runsOf(target)).toMatchObject([
      {
        id: answer.runId,
        type: 'full',
        state: 'queued',
        attempts: 0,
        accept_deletions: true,
        requested_by_type: 'user',
        requested_by_id: 'u-admin',
      },
    ]);
    passTheRequest();
    expect(await worker.takeRun(LEASE)).toMatchObject({ id: answer.runId, hasWaited: false });
  });

  it('a requested run does not accept the deletions unless it says so', async () => {
    const target = await db.integration();
    await ask(target);

    expect(await db.runsOf(target)).toMatchObject([{ accept_deletions: false }]);
  });

  const AGENT = { type: 'agent', id: 'a-1' } as const;

  it('who accepts the deletions of a run that waits is who asked for it', async () => {
    const target = await db.integration();
    const { runId } = await ask(target, { requestedBy: AGENT });

    expect(await ask(target, { acceptDeletions: true })).toMatchObject({ runId });

    expect(await db.runsOf(target)).toMatchObject([
      {
        id: runId,
        state: 'queued',
        accept_deletions: true,
        requested_by_type: 'user',
        requested_by_id: 'u-admin',
      },
    ]);
  });

  it('asking for a run that waits, without accepting, does not change it', async () => {
    const target = await db.integration();
    await ask(target, { acceptDeletions: true });
    const stored = await db.runsOf(target);

    await ask(target, { requestedBy: AGENT });

    expect(await db.runsOf(target)).toEqual(stored);
  });

  it('accepting the deletions does not change a run under way', async () => {
    const target = await ready();
    await take();
    const stored = await db.runsOf(target);

    expect(await ask(target, { acceptDeletions: true })).toMatchObject({ runId: target.runId });

    expect(await db.runsOf(target)).toEqual(stored);
  });

  it('Two at once: the answer is the run that is running', async () => {
    const target = await ready();
    await take();

    expect(await ask(target)).toEqual({ runId: target.runId, alreadyActive: true });
    expect(await db.runsOf(target)).toHaveLength(1);
  });

  it('Two at once: the answer is the run that waits', async () => {
    const target = await ready();

    expect(await ask(target)).toEqual({ runId: target.runId, alreadyActive: true });
    expect(await db.runsOf(target)).toHaveLength(1);
  });

  it('Two at once: two requests at the same moment give one run', async () => {
    for (let round = 0; round < 5; round += 1) {
      const target = await db.integration();

      const answers = await Promise.all([ask(target), ask(target), ask(target)]);

      expect(new Set(answers.map(({ runId }) => runId)).size).toBe(1);
      expect(answers.filter(({ alreadyActive }) => !alreadyActive)).toHaveLength(1);
      expect(await db.runsOf(target)).toHaveLength(1);
    }
  });

  it('a run that finished does not stop a new one', async () => {
    const target = await ready();
    await worker.finish(await take(), 'succeeded');

    const answer = await ask(target);

    expect(answer.alreadyActive).toBe(false);
    expect(answer.runId).not.toBe(target.runId);
    expect(await db.runsOf(target)).toHaveLength(2);
  });

  it('a request never makes a run for the integration of another tenant', async () => {
    const theirs = await db.integration();
    const mine = await db.integration();

    // Whether it throws is not part of the contract.
    await Promise.allSettled([ask({ ...theirs, tenantId: mine.tenantId })]);

    expect(await db.runsOf(theirs)).toEqual([]);
  });

  it('two integrations run at the same time, also of one tenant', async () => {
    const first = await ready(3);
    const second = await db.integration({ tenantId: first.tenantId });
    const secondRun = await db.run(second, { createdAt: before(NOW, minutes(2)) });

    const held = [await take(worker), await take(otherWorker)];

    expect(held.map(({ id }) => id)).toEqual([first.runId, secondRun]);
    expect(await worker.renew(held[0] as TakenRun, LEASE)).toBe(true);
    expect(await otherWorker.renew(held[1] as TakenRun, LEASE)).toBe(true);
  });

  it('takes the oldest first', async () => {
    const newest = await ready(1);
    const oldest = await ready(30);
    const middle = await ready(15);

    const order = [(await take()).id, (await take()).id, (await take()).id];

    expect(order).toEqual([oldest.runId, middle.runId, newest.runId]);
  });

  it('a run with a lost lease keeps its place', async () => {
    const oldest = await ready(30);
    await take();
    const newer = await ready(1);
    loseTheLease();

    // For a worker that took nothing yet: the first one gave a turn to that tenant.
    expect((await take(otherWorker)).id).toBe(oldest.runId);
    expect((await take(otherWorker)).id).toBe(newer.runId);
  });

  describe('a request wakes the workers', () => {
    const listening = async () => {
      const applicationName = `queue-listener-${randomUUID()}`;
      const pool = await db.workerPoolNamed(applicationName);
      const onWake = vi.fn<() => void>();
      const listener = await createQueue({ pool }).listen(onWake);
      return { applicationName, pool, onWake, listener };
    };
    const askForNewOne = async (): Promise<void> => {
      await ask(await db.integration());
    };
    const wakesAfterARequest = async (onWake: ReturnType<typeof vi.fn>): Promise<void> => {
      const calls = onWake.mock.calls.length;
      await askForNewOne();
      await vi.waitFor(
        () => {
          expect(onWake.mock.calls.length).toBeGreaterThan(calls);
        },
        { timeout: 900, interval: 20 },
      );
    };

    it('wakes who listens', async () => {
      const { onWake, listener } = await listening();
      try {
        await wakesAfterARequest(onWake);
      } finally {
        await listener.close();
      }
    });

    it('listens again after its connection is lost', async () => {
      const { applicationName, onWake, listener } = await listening();
      try {
        const { rowCount } = await db.owner.query(
          'select pg_terminate_backend(pid) from pg_stat_activity where application_name = $1',
          [applicationName],
        );
        expect(rowCount, 'connections that were ended').toBeGreaterThan(0);

        await vi.waitFor(() => wakesAfterARequest(onWake), { timeout: 15_000, interval: 50 });
        // Again, because connecting again may wake by itself.
        await wakesAfterARequest(onWake);
      } finally {
        await listener.close();
      }
    });

    it('ends with `close`, and gives its connection back', async () => {
      const { pool, onWake, listener } = await listening();
      await wakesAfterARequest(onWake);

      await listener.close();
      const calls = onWake.mock.calls.length;
      await askForNewOne();
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(onWake).toHaveBeenCalledTimes(calls);
      expect(pool.totalCount - pool.idleCount, 'connections in use').toBe(0);
    });
  });
});

describe('4.3 a run that ends the worker', () => {
  const dieTwice = async (): Promise<void> => {
    await take(worker);
    loseTheLease();
    await take(otherWorker);
    loseTheLease();
  };

  it('A run that ends the worker: it is failed, and is not tried again', async () => {
    const { runId } = await ready();
    await dieTwice();

    expect(await worker.takeRun(LEASE)).toBeNull();

    expect(await row(runId)).toMatchObject({
      state: 'failed',
      reason: 'worker_died',
      attempts: 2,
      started_at: NOW,
      finished_at: clock.at,
    });
    loseTheLease();
    expect(await otherWorker.takeRun(LEASE)).toBeNull();
    expect(await row(runId)).toMatchObject({ state: 'failed', attempts: 2 });
  });

  it('the same call takes the next run', async () => {
    const dead = await ready(30);
    await dieTwice();
    const next = await ready(1);

    expect((await take()).id).toBe(next.runId);
    expect(await row(dead.runId)).toMatchObject({ state: 'failed', reason: 'worker_died' });
  });

  it('a second worker that is alive keeps the run', async () => {
    const { runId } = await ready();
    await take(worker);
    loseTheLease();
    const second = await take(otherWorker);

    expect(await worker.takeRun(LEASE)).toBeNull();

    expect(await row(runId)).toMatchObject({ state: 'running', lease_id: second.leaseId });
    expect(await otherWorker.finish(second, 'succeeded')).toBe(true);
  });
});
