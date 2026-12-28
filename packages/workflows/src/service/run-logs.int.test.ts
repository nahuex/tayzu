/**
 * Integration tests for task 5.5 of 007-workflow-runs-and-execution (design D4): reading the lines
 * of a run. The rows are seeded as the receiver and the worker leave them.
 */
import { randomUUID } from 'node:crypto';

import { withTenantTransaction } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  answer,
  openWorkflowWorld,
  person,
  type Caller,
  type LogLine,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import {
  connect,
  databaseUrl,
  endQuietly,
} from '../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import { ago, FLOW, flow, openManagedRuns, type ManagedRuns } from './__fixtures__/managed-runs.js';
import type { Json } from '../definition/__fixtures__/definition.js';
import { selectShownLogs } from '../persistence/logs-repository.js';

const MAX_PAGE_LINES = 500;
const pool = connect(databaseUrl()).$client;

let world: WorkflowWorld;
let managed: ManagedRuns;

beforeAll(async () => {
  world = openWorkflowWorld();
  managed = openManagedRuns();
  await world.prepare();
});
afterAll(async () => {
  await endQuietly(pool);
  await managed.close();
  await world.close();
});

/** A run of `launcher` that waits at `hook`. */
async function openRun() {
  const tenantId = world.newTenant();
  await world.seedWorkflows(tenantId, flow());
  const launcher = person(tenantId, { role: 'member' });
  const run = await managed.run(tenantId, FLOW, {
    state: 'waiting',
    launched_by_type: launcher.actor.type,
    launched_by_id: launcher.actor.id,
  });
  const hook = await managed.node(tenantId, run, 'hook', { state: 'waiting' });
  return { tenantId, launcher, run, hook };
}

const info = (...messages: readonly string[]) =>
  messages.map((message) => ({ level: 'INFO', message }));
const numbered = (name: string, count: number) =>
  info(...Array.from({ length: count }, (_, index) => `${name}-${String(index)}`));
const messages = (items: readonly LogLine[]) => items.map(({ message }) => message);

const read = (caller: Caller, run: string, cursor?: string | null) =>
  world.workflows.listRunLogs(caller, { run, ...(typeof cursor === 'string' && { cursor }) });

describe('reading the lines of a run (task 5.5)', () => {
  it('Lines while it works: the oldest first, of every step and try, for who can see the run', async () => {
    const { tenantId, launcher, run, hook } = await openRun();
    const again = await managed.node(tenantId, run, 'slow', { attempt: 2 });
    const [first, second, third] = [ago(30_000), ago(20_000), ago(10_000)];
    await managed.log(tenantId, hook, { at: first, lines: info('one', 'two') });
    await managed.log(tenantId, hook, {
      at: third,
      source: 'tayzu',
      lines: [{ level: 'WARN', message: 'four' }],
    });
    await managed.log(tenantId, again, {
      at: second,
      lines: [{ level: 'ERROR', message: 'three' }],
    });
    // Of another run of the same organization.
    const other = await managed.run(tenantId, FLOW);
    const theirs = await managed.node(tenantId, other, 'hook');
    await managed.log(tenantId, theirs, { at: second, lines: info('of another run') });

    const ofHook = { node: 'hook', attempt: 1, source: 'receiver' };
    for (const caller of [launcher, person(tenantId), person(tenantId, { type: 'agent' })]) {
      expect(await read(caller, run)).toEqual({
        items: [
          { ...ofHook, at: first.toISOString(), level: 'INFO', message: 'one' },
          { ...ofHook, at: first.toISOString(), level: 'INFO', message: 'two' },
          {
            node: 'slow',
            attempt: 2,
            at: second.toISOString(),
            level: 'ERROR',
            source: 'receiver',
            message: 'three',
          },
          { ...ofHook, at: third.toISOString(), level: 'WARN', source: 'tayzu', message: 'four' },
        ],
        cursor: expect.any(String) as string,
        hasMore: false,
      });
    }
  });

  it('come by pages of up to 500 lines, and the last cursor gives what came later', async () => {
    const { tenantId, launcher, run, hook } = await openRun();
    expect(await read(launcher, run)).toEqual({ items: [], cursor: null, hasMore: false });

    // Two steps at the same time, one request with only links, and one that is not a round number.
    const go = await managed.node(tenantId, run, 'go', { state: 'waiting' });
    const at = ago(60_000);
    const sent: string[] = [];
    for (const [index, size] of [100, 100, 0, 30, 100, 100, 100, 100].entries()) {
      const lines = numbered(`row-${String(index)}`, size);
      await managed.log(tenantId, index % 2 === 0 ? hook : go, { at, lines });
      sent.push(...lines.map(({ message }) => message));
    }

    const first = await read(launcher, run);
    expect(first.hasMore).toBe(true);
    expect(first.items.length).toBeGreaterThan(0);
    const found = [...messages(first.items)];
    let last = first;
    for (let count = 0; last.hasMore && count < 10; count += 1) {
      last = await read(launcher, run, last.cursor);
      expect(last.items.length).toBeLessThanOrEqual(MAX_PAGE_LINES);
      found.push(...messages(last.items));
    }
    expect(first.items.length).toBeLessThanOrEqual(MAX_PAGE_LINES);
    // Each line once. The lines of a request are together and in order.
    expect(found.toSorted()).toEqual(sent.toSorted());
    for (const row of ['row-0', 'row-3', 'row-7']) {
      const ofRow = (all: readonly string[]) => all.filter((one) => one.startsWith(`${row}-`));
      const start = found.indexOf(`${row}-0`);
      expect(found.slice(start, start + ofRow(sent).length)).toEqual(ofRow(sent));
    }

    // Nothing new: the same cursor. Then only what came later.
    const nothing = { items: [], cursor: last.cursor, hasMore: false };
    expect(await read(launcher, run, last.cursor)).toEqual(nothing);
    await managed.log(tenantId, hook, { at: ago(1000), lines: info('later') });
    const later = await read(launcher, run, last.cursor);
    expect(messages(later.items)).toEqual(['later']);
    expect(await read(launcher, run, later.cursor)).toEqual({ ...later, items: [] });
  });

  it('requests with only links count too, and a page reads no more rows than it gives', async () => {
    const { tenantId, launcher, run, hook } = await openRun();
    for (let count = 0; count < 12; count += 1) {
      const lines = numbered(`row-${String(count)}`, 100);
      await managed.log(tenantId, hook, { at: ago(60_000 - count), lines });
    }
    const read500 = await withTenantTransaction(pool, { tenantId }, (client) =>
      selectShownLogs(client, tenantId, run, { limit: MAX_PAGE_LINES }),
    );
    // One more, that says that there is another page.
    expect(read500).toHaveLength(6);

    for (let count = 0; count < MAX_PAGE_LINES + 1; count += 1) {
      await managed.log(tenantId, hook, { at: ago(1_000), lines: [] });
    }
    let last = await read(launcher, run);
    for (let count = 0; count < 2; count += 1) last = await read(launcher, run, last.cursor);
    expect(last).toMatchObject({ items: { length: 200 }, hasMore: true });
    last = await read(launcher, run, last.cursor);
    expect(last).toMatchObject({ items: [], hasMore: false });
  });

  it('A line with a secret: nothing from the first hidden row on, until the worker shows it', async () => {
    const { tenantId, launcher, run, hook } = await openRun();
    const go = await managed.node(tenantId, run, 'go', { state: 'waiting' });
    await managed.log(tenantId, go, { at: ago(30_000), lines: info('before') });
    await managed.log(tenantId, hook, { at: ago(20_000), lines: info('hidden'), shown: false });
    // Another step, whose line is shown already.
    await managed.log(tenantId, go, { at: ago(10_000), lines: info('after') });

    const { cursor, ...page } = await read(launcher, run);
    expect(messages(page.items)).toEqual(['before']);
    const next = await read(launcher, run, cursor);
    expect({ items: next.items, cursor: next.cursor }).toEqual({ items: [], cursor });

    await managed.show(hook);
    expect(messages((await read(launcher, run, cursor)).items)).toEqual(['hidden', 'after']);
  });

  it('somebody else, and another organization: as a run that does not exist', async () => {
    const { tenantId, run, hook } = await openRun();
    await managed.log(tenantId, hook, { at: ago(1000), lines: info('private') });
    const stranger = person(tenantId, { role: 'member' });

    const missing = await answer(read(stranger, randomUUID()));
    expect(missing).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    expect(await answer(read(stranger, run))).toEqual(missing);
    expect(await answer(read(person(world.newTenant()), run))).toEqual(missing);
    expect(await answer(read(person(tenantId), 'not-an-id'))).toEqual(missing);
  });

  it('refuses a cursor that is not theirs, and an unknown field', async () => {
    const { launcher, run } = await openRun();
    const quote = Buffer.from(JSON.stringify({ k: "'" })).toString('base64url');
    for (const cursor of ['nothing', quote, 'a'.repeat(5000)]) {
      expect(await answer(read(launcher, run, cursor))).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        issues: [{ path: '/cursor' }],
      });
    }
    const others: Json = { run, tenantId: 'other' };
    expect(await answer(world.workflows.listRunLogs(launcher, others))).toMatchObject({
      code: 'CATALOG_VALIDATION_FAILED',
    });
  });
});
