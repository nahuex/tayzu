/**
 * What a sync asks of PostgreSQL and of Cerbos (056-integration-and-expression-throughput task 4.3,
 * design D5). Time depends on the machine, so it is printed and never checked.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';

import { measureSyncs, type SyncCost } from './__fixtures__/sync-cost.js';
import { counts, countsOf, openSyncWorld } from './__fixtures__/sync-world.js';

const OBJECTS = 400;
/** What a run does once, whatever its size. */
const FIXED = 20;

const world = openSyncWorld();
let measured: Awaited<ReturnType<typeof measureSyncs>>;

beforeAll(async () => {
  await world.prepare();
  measured = await measureSyncs(world, OBJECTS);
  for (const [name, { ms, transactions, questions }] of Object.entries(measured)) {
    process.stdout.write(
      `sync of ${String(OBJECTS)} objects, ${name}: ${String(Math.round(ms))} ms, ` +
        `${String(transactions)} transactions, ${String(questions)} questions to Cerbos\n`,
    );
  }
}, 180_000);
afterAll(() => world.close());

function expectCounts({ report }: SyncCost, expected: Parameters<typeof counts>[0]): void {
  expect(report).toMatchObject({ state: 'succeeded', problemCount: 0 });
  expect(countsOf(report, 'repository')).toEqual(counts(expected));
  expect(countsOf(report, 'pull-request')).toEqual(counts(expected));
}

it('Nothing changed: at most 5 transactions and 4 questions for each 100 entities', () => {
  const { unchanged } = measured;
  expectCounts(unchanged, { unchanged: OBJECTS / 2 });
  expect.soft(unchanged.transactions).toBeLessThanOrEqual((OBJECTS / 100) * 5 + FIXED);
  expect.soft(unchanged.questions).toBeLessThanOrEqual((OBJECTS / 100) * 4 + FIXED);
});

it('Everything new: at most 6 transactions and 3 questions for each entity', () => {
  const { created } = measured;
  expectCounts(created, { created: OBJECTS / 2 });
  expect.soft(created.transactions).toBeLessThanOrEqual(OBJECTS * 6 + FIXED);
  expect.soft(created.questions).toBeLessThanOrEqual(OBJECTS * 3 + FIXED);
});
