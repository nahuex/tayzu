/**
 * Integration tests for task 5.2 of 007-workflow-runs-and-execution (design D4): the lines of a
 * receiver, as they are stored. They cover "Lines while it works", "After the end" and "Too many" of
 * `specs/workflows/spec.md`. That the worker shows them is in `logs/show-logs.int.test.ts`.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { type EngineDatabase, openEngineDatabase } from '../engine/__fixtures__/engine-world.js';
import { logsOf, waitingStep } from '../logs/__fixtures__/stored-logs.js';
import { storeLogs } from './store-logs.js';
import { storeReport } from './store-report.js';

const LINK = 'https://ci.example.com/runs/42';
const ONE = { logs: [{ level: 'INFO' as const, message: 'Cloning' }], links: [] };
const ONLY_LINKS = { logs: [], links: [LINK] };
const many = (count: number, message = 'x') => ({
  logs: Array.from({ length: count }, () => ({ level: 'INFO' as const, message })),
  links: [],
});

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

it('Lines while it works: each request is a row that is not shown yet, and the step goes on waiting', async () => {
  const { claims, runId, nodeRunId } = await waitingStep(db);
  const before = [await db.runRow(runId), await db.nodesOf(runId)];
  const logs = [
    { level: 'INFO' as const, message: 'one' },
    { level: 'WARN' as const, message: 'two' },
    { level: 'ERROR' as const, message: 'three' },
  ];

  expect(await storeLogs(db.app, claims, { logs, links: [LINK] })).toBe('accepted');
  expect(await storeLogs(db.app, claims, ONLY_LINKS)).toBe('accepted');

  const source = 'receiver';
  expect(await logsOf(db, nodeRunId)).toEqual([
    { seq: 1, shown: false, content: { source, lines: logs, links: [LINK] } },
    { seq: 2, shown: false, content: { source, lines: [], links: [LINK] } },
  ]);
  expect([await db.runRow(runId), await db.nodesOf(runId)]).toEqual(before);
});

describe('After the end', () => {
  it('is late when the step ended, its organization is being deleted, or it is of another one', async () => {
    const [ended, deleted, other] = [
      await waitingStep(db),
      await waitingStep(db),
      await waitingStep(db),
    ];
    await db.cancel(ended.runId);
    await db.deletionMarker(deleted.tenantId, 'pending');

    for (const claims of [
      ended.claims,
      deleted.claims,
      { ...other.claims, tenantId: ended.tenantId },
      { ...other.claims, nodeRunId: randomUUID() },
    ]) {
      expect(await storeLogs(db.app, claims, ONE)).toBe('late');
    }
    for (const { nodeRunId } of [ended, deleted, other]) {
      expect(await logsOf(db, nodeRunId)).toEqual([]);
    }
  });

  it('the token of an earlier try is good only with the same `webhook-id`', async () => {
    const { claims, runId, nodeRunId, ...target } = await waitingStep(db);
    await db.owner.query(`update workflow_node_run set state = 'failed' where id = $1`, [
      nodeRunId,
    ]);
    const attempt = { state: 'waiting', deadline: claims.expiresAt } as const;
    const same = await db.node(target, runId, 'hook', {
      ...attempt,
      attempt: 2,
      webhookId: nodeRunId,
    });
    expect(await storeLogs(db.app, claims, ONE)).toBe('accepted');
    expect(await logsOf(db, same)).toHaveLength(1);
    expect(await logsOf(db, nodeRunId)).toEqual([]);

    await db.owner.query(`update workflow_node_run set state = 'failed' where id = $1`, [same]);
    const fresh = await db.node(target, runId, 'hook', { ...attempt, attempt: 3 });
    expect(await storeLogs(db.app, claims, ONE)).toBe('late');
    expect(await logsOf(db, fresh)).toEqual([]);
  });
});

describe('Too many', () => {
  it('2,000 lines in a try, where a request with only links is one, and the report still arrives', async () => {
    const { claims, nodeRunId } = await waitingStep(db);
    for (let request = 0; request < 19; request += 1) {
      expect(await storeLogs(db.app, claims, many(100))).toBe('accepted');
    }
    expect(await storeLogs(db.app, claims, ONLY_LINKS)).toBe('accepted');
    expect(await storeLogs(db.app, claims, many(100)), 'one too many').toBe('full');
    expect(await storeLogs(db.app, claims, many(99))).toBe('accepted');

    for (const received of [ONE, ONLY_LINKS]) {
      expect(await storeLogs(db.app, claims, received)).toBe('full');
    }
    expect(await logsOf(db, nodeRunId)).toHaveLength(21);
    expect(await storeReport(db.app, claims, { status: 'SUCCESS' })).toBe(true);
  });

  it('1 MiB in a try, in bytes and not in characters', async () => {
    const { claims } = await waitingStep(db);
    // 800 KiB each, and half of that in characters.
    const large = many(100, 'é'.repeat(4096));
    expect(await storeLogs(db.app, claims, large)).toBe('accepted');
    expect(await storeLogs(db.app, claims, large)).toBe('full');
    expect(await storeLogs(db.app, claims, ONE)).toBe('accepted');
  });

  it('counts those that arrive at the same time', async () => {
    const { claims, nodeRunId } = await waitingStep(db);
    for (let request = 0; request < 18; request += 1) {
      await storeLogs(db.app, claims, many(100));
    }
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map(() => storeLogs(db.app, claims, many(100))),
    );
    expect([...results].sort()).toEqual(['accepted', 'accepted', 'full', 'full', 'full']);
    const sequence = (await logsOf(db, nodeRunId)).map(({ seq }) => seq);
    expect(sequence).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
  });
});
