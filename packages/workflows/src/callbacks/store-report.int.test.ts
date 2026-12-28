/**
 * Integration tests for task 4.3 of 007-workflow-runs-and-execution (design D2): the report with the
 * token of an earlier try of a step. It covers "A request that nobody knows if it arrived" and "A job
 * that said that it failed" of `specs/workflows/spec.md`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { webhook } from '../definition/__fixtures__/definition.js';
import {
  after,
  before,
  chain,
  type EngineDatabase,
  minutes,
  openEngineDatabase,
} from '../engine/__fixtures__/engine-world.js';
import { storeReport } from './store-report.js';

const REPORT = { status: 'SUCCESS', output: { link: 'https://ci.example.com/7' } } as const;

let db: EngineDatabase;

beforeAll(async () => {
  db = await openEngineDatabase();
}, 120_000);
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.empty();
});

/**
 * A run whose step `hook` waits in its last try. `same` says, for each try after the first one,
 * whether its request had the `webhook-id` of the try before.
 */
async function tried(...same: readonly boolean[]) {
  const now = new Date();
  const target = await db.workflow({
    definition: chain(webhook('hook', { synchronized: false })),
  });
  const deadline = after(now, minutes(60));
  const runId = await db.run(target, { state: 'waiting', createdAt: now, waitUntil: deadline });
  const ids: string[] = [];
  let webhookId: string | undefined;
  for (const [index, isSame] of [false, ...same].entries()) {
    const isLast = index === same.length;
    if (!isSame) webhookId = undefined;
    const id = await db.node(target, runId, 'hook', {
      attempt: index + 1,
      // The time of an earlier try ended. Only the one of the open try counts.
      ...(isLast
        ? { state: 'waiting', deadline }
        : { state: 'failed', reason: 'timeout', deadline: before(now, minutes(1)) }),
      ...(webhookId !== undefined && { webhookId }),
    });
    webhookId ??= id;
    ids.push(id);
  }
  const { tenantId } = target;
  return {
    runId,
    ids,
    report: (attempt: number) =>
      storeReport(
        db.app,
        { tenantId, runId, nodeRunId: ids[attempt - 1] ?? '', expiresAt: deadline },
        REPORT,
      ),
    reports: async () => ((await db.triesOf(runId))['hook'] ?? []).map(({ report }) => report),
  };
}

describe('the token of an earlier try (4.3)', () => {
  it.each([1, 2, 3])(
    'with the same `webhook-id` in all of them, the one of the try %i is good for the open one, once',
    async (attempt) => {
      const { runId, report, reports } = await tried(true, true);

      expect(await report(attempt)).toBe(true);

      expect(await reports()).toEqual([null, null, REPORT]);
      expect(await db.runRow(runId)).toMatchObject({ state: 'queued', wait_until: null });
      for (const other of [1, 2, 3]) expect(await report(other), 'it is late').toBe(false);
    },
  );

  it.each<[string, readonly boolean[], readonly number[], number]>([
    ['the only earlier one', [false], [1], 2],
    ['the first one, before an id that goes on', [false, true], [1], 2],
    ['the two before a new id', [true, false], [1, 2], 3],
  ])('with another `webhook-id` it is late: %s', async (_name, same, late, good) => {
    const { runId, report, reports } = await tried(...same);

    for (const attempt of late) expect(await report(attempt)).toBe(false);
    expect(await reports()).toEqual(same.map(() => null).concat(null));
    expect(await db.runRow(runId)).toMatchObject({ state: 'waiting' });

    expect(await report(good)).toBe(true);
    expect((await reports()).at(-1)).toEqual(REPORT);
  });

  it('is late when no try is open', async () => {
    const { runId, report, reports } = await tried(true);
    await db.cancel(runId);

    expect([await report(1), await report(2)]).toEqual([false, false]);

    expect(await reports()).toEqual([null, null]);
    expect(await db.runRow(runId)).toMatchObject({ state: 'cancelled' });
  });
});
