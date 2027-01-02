/**
 * Task 2.2 of 015-platform-admin-audit-log (design D1, D2, D3, Q8): `appendAuditEvent(tx, ctx, record)`,
 * the writer of one row of `audit_event` in the transaction of its caller. What each operation
 * records is in `../service/audit-records.int.test.ts`.
 */
import { trace } from '@opentelemetry/api';
import { runMigrations, withTenantTransaction } from '@tayzu/db';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Import order is load-bearing: the harness must register before any module
// that creates instruments at import time (see pipeline.int.test.ts).
import { registration } from '../service/__fixtures__/registered-harness.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  randomTenantId,
} from '../service/__fixtures__/blueprint-test-helpers.js';
import type { CatalogContext } from '../domain/context.js';
import * as pipeline from '../pipeline.js';
import { appendAuditEvent } from './audit-events.js';
import { appendChangeEvent } from './change-events.js';

type Json = Record<string, unknown>;
type Writer = Pick<CatalogContext, 'tenantId' | 'actor'>;

const LIMIT = 256 * 1024;
const LAYOUT = { kind: 'layout', id: 'service' } as const;

const app = connect(databaseUrl()).$client;
const owner = connectAsOwner(databaseUrl()).$client;

const newWriter = (): Writer => ({
  tenantId: randomTenantId(),
  actor: { type: 'user', id: 'ana' },
});

const inTransaction = <T>(ctx: Writer, act: (tx: NodePgDatabase) => Promise<T>): Promise<T> =>
  withTenantTransaction(app, ctx, (client) => act(drizzle(client)));

const append = (ctx: Writer, record: Parameters<typeof appendAuditEvent>[2]) =>
  inTransaction(ctx, (tx) => appendAuditEvent(tx, ctx, record));

const change = (tx: NodePgDatabase, { tenantId, actor }: Writer): Promise<bigint> =>
  appendChangeEvent(tx, {
    tenantId,
    actor,
    action: 'created',
    resourceKind: 'entity',
    blueprintIdentifier: 'service',
    resourceIdentifier: 'api',
    version: 1,
    changedFields: [],
    snapshot: {},
  });

async function rowsOf({ tenantId }: Writer): Promise<Json[]> {
  const { rows } = await owner.query<Json>(
    'select * from audit_event where tenant_id = $1 order by seq',
    [tenantId],
  );
  return rows;
}

beforeAll(async () => {
  if ('error' in registration) throw registration.error;
  await runMigrations(owner);
}, 60_000);

afterAll(async () => {
  await endQuietly(app);
  await endQuietly(owner);
}, 60_000);

describe('appendAuditEvent (015 task 2.2; design D1, D3)', () => {
  it('adds one row with who, what and the values, and gives its seq', async () => {
    const ctx = newWriter();
    const from = Date.now();

    const seq = await append(ctx, {
      action: 'updated',
      kind: 'saved_view',
      id: 'view-1',
      name: 'Mine',
      blueprint: 'service',
      before: { name: 'Old', config: { pageSize: 10 } },
      after: { name: 'Mine', config: { pageSize: 10 } },
    });

    expect(seq).toBe(1n);
    const rows = await rowsOf(ctx);
    expect(rows).toEqual([
      {
        tenant_id: ctx.tenantId,
        seq: '1',
        occurred_at: expect.any(Date) as Date,
        actor_type: 'user',
        actor_id: 'ana',
        on_behalf_of_type: null,
        on_behalf_of_id: null,
        action: 'updated',
        resource_kind: 'saved_view',
        resource_id: 'view-1',
        resource_name: 'Mine',
        blueprint_identifier: 'service',
        changed_fields: ['name'],
        before: { name: 'Old', config: { pageSize: 10 } },
        after: { name: 'Mine', config: { pageSize: 10 } },
        trace_id: null,
      },
    ]);
    const at = (rows[0]?.['occurred_at'] as Date).getTime();
    expect(Math.abs(at - from)).toBeLessThan(60_000);
  });

  it('what is not given is null', async () => {
    const ctx = newWriter();

    await append(ctx, { action: 'created', kind: 'appearance', id: 'appearance', after: { a: 1 } });

    expect(await rowsOf(ctx)).toMatchObject([
      { resource_name: null, blueprint_identifier: null, before: null, after: { a: 1 } },
    ]);
  });

  it('has on behalf of whom', async () => {
    const ctx: Writer = {
      tenantId: randomTenantId(),
      actor: { type: 'agent', id: 'helper', onBehalfOf: { type: 'user', id: 'ana' } },
    };

    await append(ctx, { ...LAYOUT, action: 'created', after: { a: 1 } });

    expect(await rowsOf(ctx)).toMatchObject([
      {
        actor_type: 'agent',
        actor_id: 'helper',
        on_behalf_of_type: 'user',
        on_behalf_of_id: 'ana',
      },
    ]);
  });

  it('has the trace of the active span', async () => {
    const ctx = newWriter();

    const traceId = await trace.getTracer('test').startActiveSpan('test', async (span) => {
      await append(ctx, { ...LAYOUT, action: 'created', after: { a: 1 } });
      span.end();
      return span.spanContext().traceId;
    });

    expect(await rowsOf(ctx)).toMatchObject([{ trace_id: traceId }]);
  });

  it.each<[string, Json | undefined, Json | undefined, readonly string[]]>([
    ['the ones with another value, sorted', { z: 1, b: 1, a: 1 }, { z: 2, b: 1, a: 2 }, ['a', 'z']],
    ['one that is only before, and one that is only after', { z: 1 }, { a: 1 }, ['a', 'z']],
    ['one with a change inside', { a: { b: [1, 2] }, c: 1 }, { a: { b: [2, 1] }, c: 1 }, ['a']],
    [
      'not one with its keys in another order',
      { a: { x: 1, y: { p: 1, q: 2 } }, b: 1 },
      { b: 2, a: { y: { q: 2, p: 1 }, x: 1 } },
      ['b'],
    ],
    ['all of after, with no before', undefined, { z: 1, a: null }, ['a', 'z']],
    ['all of before, with no after', { z: 1, a: null }, undefined, ['a', 'z']],
  ])('the changed fields are %s', async (_what, before, after, expected) => {
    const ctx = newWriter();
    const action =
      before === undefined ? 'created' : after === undefined ? 'deleted' : ('updated' as const);

    await append(ctx, {
      ...LAYOUT,
      action,
      ...(before && { before }),
      ...(after && { after }),
    });

    expect(await rowsOf(ctx)).toMatchObject([{ action, changed_fields: expected }]);
  });

  it('an update that changes nothing adds no row and takes no seq', async () => {
    const ctx = newWriter();
    await append(ctx, { ...LAYOUT, action: 'created', after: { a: 1 } });

    const seq = await append(ctx, {
      ...LAYOUT,
      action: 'updated',
      before: { a: { x: 1, y: 2 }, b: 1 },
      after: { b: 1, a: { y: 2, x: 1 } },
    });

    expect(seq).toBeUndefined();
    expect(await rowsOf(ctx)).toHaveLength(1);
    expect(await append(ctx, { ...LAYOUT, action: 'deleted', before: { a: 1 } })).toBe(2n);
  });

  describe('256 KiB', () => {
    /** Its JSON has exactly this many bytes, with half the characters. */
    const ofBytes = (bytes: number): Json => {
      const rest = bytes - Buffer.byteLength(JSON.stringify({ big: '' }));
      const big = 'é'.repeat(Math.floor(rest / 2)) + 'x'.repeat(rest % 2);
      return { big };
    };
    const small = { big: 'small', same: 1 };

    it('both are kept when neither is over it', async () => {
      const ctx = newWriter();
      const [before, after] = [ofBytes(LIMIT), { big: 'small' }];

      await append(ctx, { ...LAYOUT, action: 'updated', before, after });

      expect(await rowsOf(ctx)).toMatchObject([{ changed_fields: ['big'], before, after }]);
    });

    it.each<[string, 'created' | 'updated' | 'deleted', Json]>([
      ['before', 'updated', { before: { ...ofBytes(LIMIT), same: 1 }, after: small }],
      ['after', 'updated', { before: small, after: { ...ofBytes(LIMIT), same: 1 } }],
      ['the only one, by one byte', 'created', { after: ofBytes(LIMIT + 1) }],
      ['the only one that was there, by one byte', 'deleted', { before: ofBytes(LIMIT + 1) }],
    ])('with %s over it there are only the names', async (_what, action, values) => {
      const ctx = newWriter();

      const seq = await append(ctx, { ...LAYOUT, action, ...values });

      expect(seq).toBe(1n);
      expect(await rowsOf(ctx)).toMatchObject([
        { action, changed_fields: ['big'], before: null, after: null },
      ]);
    });
  });

  it('goes with its transaction: a rollback leaves no row and no seq', async () => {
    const ctx = newWriter();
    const failed = inTransaction(ctx, async (tx) => {
      await appendAuditEvent(tx, ctx, { ...LAYOUT, action: 'created', after: { a: 1 } });
      throw new Error('it fails after the record');
    });

    await expect(failed).rejects.toThrow('it fails after the record');

    expect(await rowsOf(ctx)).toEqual([]);
    expect(await append(ctx, { ...LAYOUT, action: 'created', after: { a: 1 } })).toBe(1n);
  });

  it('takes its seq from the counter of the changes, and each tenant has its own', async () => {
    const [ctx, other] = [newWriter(), newWriter()];
    const record = { ...LAYOUT, action: 'created', after: { a: 1 } } as const;

    expect(await inTransaction(ctx, (tx) => change(tx, ctx))).toBe(1n);
    expect(await append(ctx, record)).toBe(2n);
    expect(await inTransaction(ctx, (tx) => change(tx, ctx))).toBe(3n);
    expect(await append(other, record)).toBe(1n);
  });

  it('the next writer of either table waits for the commit, and comes after', async () => {
    const ctx = newWriter();
    const ends: string[] = [];
    let commit = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      commit = resolve;
    });
    let isTaken = false;

    const first = inTransaction(ctx, async (tx) => {
      const record = { ...LAYOUT, action: 'created', after: { a: 1 } } as const;
      const seq = await appendAuditEvent(tx, ctx, record);
      isTaken = true;
      await gate;
      ends.push('first');
      return seq;
    });
    await vi.waitFor(() => {
      expect(isTaken).toBe(true);
    });

    const second = inTransaction(ctx, async (tx) => {
      const seq = await change(tx, ctx);
      ends.push('second');
      return seq;
    });
    // Long enough for it to finish, if nothing made it wait.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const endedBefore = [...ends];
    commit();

    expect(await first).toBe(1n);
    expect(await second).toBe(2n);
    expect(endedBefore).toEqual([]);
    expect(ends).toEqual(['first', 'second']);
  });

  it('is there for the other packages', () => {
    expect(pipeline.appendAuditEvent).toBe(appendAuditEvent);
  });
});
