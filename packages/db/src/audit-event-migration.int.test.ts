/**
 * Integration test for task 2.1 of 015-platform-admin-audit-log (migration `0031_audit_event`,
 * Checkpoint 3; design D1, D5, D7, Q7, Q8): the table of the audit log, append-only and isolated by
 * tenant, the indexes of the search on both tables, and up, down and up again.
 *
 * What `tayzu_purge` deletes for a due tenant is in `tenant-deletion-grants.int.test.ts`. Every id
 * is random and nothing is truncated.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  app,
  attempt,
  CHECK_VIOLATION,
  createScratch,
  expectCode,
  expectDone,
  insert,
  INSUFFICIENT_PRIVILEGE,
  OWNER,
  reachOf,
  schemaOf,
  UNIQUE_VIOLATION,
  type Reach,
  type Row,
  type Scratch,
} from './__fixtures__/schema-probe.js';
import { getOwnerPool, getTestDatabase } from './harness.js';

const TAG = '0031_audit_event';
const AUDIT = 'audit_event';
const EVENT = 'catalog_change_event';
const EVENT_INDEXES = ['catalog_change_event_person_idx', 'catalog_change_event_blueprints_idx'];
/** `RAISE EXCEPTION` of the append-only trigger. */
const RAISED = 'P0001';

const EXPECTED_COLUMNS = {
  tenant_id: 'text not null',
  seq: 'bigint not null',
  occurred_at: 'timestamp with time zone not null',
  actor_type: 'text not null',
  actor_id: 'text not null',
  on_behalf_of_type: 'text',
  on_behalf_of_id: 'text',
  action: 'text not null',
  resource_kind: 'text not null',
  resource_id: 'text not null',
  resource_name: 'text',
  blueprint_identifier: 'text',
  changed_fields: 'text[] not null',
  before: 'jsonb',
  after: 'jsonb',
  trace_id: 'text',
};

const newTenantId = (): string => `tenant-${randomUUID()}`;

/** Only what is required: every other column may be null. */
const rowOf = (tenantId: string, overrides: Row = {}): Row => ({
  tenant_id: tenantId,
  seq: 1,
  occurred_at: new Date('2026-12-29T10:00:00.000Z'),
  actor_type: 'user',
  actor_id: 'user-1',
  action: 'updated',
  resource_kind: 'workflow',
  resource_id: 'deploy',
  changed_fields: ['title'],
  ...overrides,
});

const changeEventOf = (tenantId: string): Row => ({
  tenant_id: tenantId,
  seq: 1,
  occurred_at: new Date('2026-12-29T10:00:00.000Z'),
  actor_type: 'user',
  actor_id: 'user-1',
  action: 'created',
  resource_kind: 'blueprint',
  blueprint_identifier: 'service',
  resource_identifier: 'service',
  version: 1,
  changed_fields: [],
  snapshot: '{}',
});

async function seed(table: string, row: Row, pool?: Pool): Promise<void> {
  expectDone(await insert(OWNER, table, row, pool), `${table} is seeded`);
}

/** Every row of `tenantId` in `table`, a fixed literal, as the owner reads it. */
async function tenantRows(table: string, tenantId: string, pool?: Pool): Promise<Row[]> {
  const { code, rows } = await attempt(
    OWNER,
    `select to_jsonb(t) as row from ${table} t where tenant_id = $1 order by seq`,
    [tenantId],
    pool,
  );
  expect(code, `${table} is read`).toBeUndefined();
  return rows.map(({ row }) => row as Row);
}

/** Column name to its type, with `not null` where it applies. */
async function columnsOf(table: string): Promise<Record<string, string>> {
  const { rows } = await attempt(
    OWNER,
    `select a.attname::text as name,
            format_type(a.atttypid, a.atttypmod)
              || case when a.attnotnull then ' not null' else '' end as type
       from pg_attribute a
      where a.attrelid = to_regclass('public.' || $1) and a.attnum > 0 and not a.attisdropped`,
    [table],
  );
  return Object.fromEntries(rows.map(({ name, type }) => [String(name), String(type)]));
}

async function definitionsOf(table: string): Promise<string[]> {
  const parts = await schemaOf(await getOwnerPool());
  return parts.filter(({ object }) => object === table).map(({ definition }) => definition);
}

beforeAll(async () => {
  await getTestDatabase();
}, 120_000);

// ---------------------------------------------------------------------------

describe('the records of the audit log (015 task 2.1; design D1, Q8)', () => {
  it('has exactly the columns of the design', async () => {
    expect(await columnsOf(AUDIT)).toEqual(EXPECTED_COLUMNS);
  });

  it('has its key and its four checks, and none of the kind of the resource', async () => {
    const constraints = (await definitionsOf(AUDIT)).filter((definition) =>
      /^constraint \S+ (PRIMARY|CHECK|FOREIGN|UNIQUE)/.test(definition),
    );
    expect(constraints).toContain('constraint audit_event_pk PRIMARY KEY (tenant_id, seq)');
    expect(constraints.map((definition) => definition.split(' ')[1]).sort()).toEqual([
      'audit_event_action_check',
      'audit_event_actor_type_check',
      'audit_event_on_behalf_of_pair_check',
      'audit_event_on_behalf_of_type_check',
      'audit_event_pk',
    ]);
  });

  it('refuses a second row with the same seq, only in the same tenant', async () => {
    const tenantId = newTenantId();
    await seed(AUDIT, rowOf(tenantId));
    expectCode(await insert(OWNER, AUDIT, rowOf(tenantId)), UNIQUE_VIOLATION, 'twice');
    await seed(AUDIT, rowOf(tenantId, { seq: 2 }));
    await seed(AUDIT, rowOf(newTenantId()));
  });

  it('accepts created, updated and deleted, every type of actor, and any kind', async () => {
    const tenantId = newTenantId();
    const accepted: Row[] = [
      ...['created', 'updated', 'deleted'].map((action) => ({ action })),
      ...['user', 'agent', 'integration', 'system', 'workflow'].map((type) => ({
        actor_type: type,
      })),
      { resource_kind: 'a_kind_of_tomorrow' },
      { on_behalf_of_type: 'user', on_behalf_of_id: 'user-2' },
      {
        resource_name: 'Deploy',
        blueprint_identifier: 'service',
        before: '{"title":"a"}',
        after: '{"title":"b"}',
        trace_id: 'trace-1',
      },
    ];
    for (const [index, overrides] of accepted.entries()) {
      const outcome = await insert(OWNER, AUDIT, rowOf(tenantId, { seq: index + 1, ...overrides }));
      expectDone(outcome, JSON.stringify(overrides));
    }
  });

  it.each<{ constraint: string; overrides: Row }>([
    { constraint: 'audit_event_action_check', overrides: { action: 'status_updated' } },
    { constraint: 'audit_event_action_check', overrides: { action: 'approved' } },
    { constraint: 'audit_event_actor_type_check', overrides: { actor_type: 'robot' } },
    {
      constraint: 'audit_event_on_behalf_of_type_check',
      overrides: { on_behalf_of_type: 'robot', on_behalf_of_id: 'user-2' },
    },
    {
      constraint: 'audit_event_on_behalf_of_pair_check',
      overrides: { on_behalf_of_type: 'user' },
    },
    {
      constraint: 'audit_event_on_behalf_of_pair_check',
      overrides: { on_behalf_of_id: 'user-2' },
    },
  ])('$constraint refuses $overrides', async ({ constraint, overrides }) => {
    const { code, constraint: refusedBy } = await insert(
      OWNER,
      AUDIT,
      rowOf(newTenantId(), overrides),
    );
    expect({ code, refusedBy }).toEqual({ code: CHECK_VIOLATION, refusedBy: constraint });
  });
});

describe('the indexes of the search (015 task 2.1; design D5, Q7)', () => {
  it('finds the records of a person in audit_event', async () => {
    expect(await definitionsOf(AUDIT)).toContain(
      'CREATE INDEX audit_event_person_idx ON public.audit_event USING btree (tenant_id, COALESCE(on_behalf_of_id, actor_id), seq)',
    );
  });

  it('finds the changes of a person, only over the rows with a person, and those of blueprints', async () => {
    const definitions = await definitionsOf(EVENT);
    expect(definitions).toContain(
      "CREATE INDEX catalog_change_event_person_idx ON public.catalog_change_event USING btree (tenant_id, COALESCE(on_behalf_of_id, actor_id), seq) WHERE ((actor_type = 'user'::text) OR (on_behalf_of_id IS NOT NULL))",
    );
    expect(definitions).toContain(
      "CREATE INDEX catalog_change_event_blueprints_idx ON public.catalog_change_event USING btree (tenant_id, seq) WHERE (resource_kind = 'blueprint'::text)",
    );
  });
});

describe('isolation and roles (015 task 2.1; design D1, D7)', () => {
  it('has forced row-level security and exactly its policies', async () => {
    const parts = (await schemaOf(await getOwnerPool())).filter(({ object }) => object === AUDIT);
    expect(parts.map(({ definition }) => definition)).toContain('security t t');
    const policies = parts
      .filter(({ definition }) => definition.startsWith('policy '))
      .map(({ role, definition }) => `${role}: ${definition.split(' ').slice(1, 4).join(' ')}`);
    expect(policies.sort()).toEqual([
      'tayzu_app: tenant_isolation PERMISSIVE ALL',
      'tayzu_purge: purge_due_delete PERMISSIVE DELETE',
      'tayzu_purge: purge_due_select PERMISSIVE SELECT',
    ]);
  });

  it('tayzu_app may read and add, tayzu_purge read and delete, and no other role anything', async () => {
    const pool = await getOwnerPool();
    const all = Object.keys(EXPECTED_COLUMNS).sort();
    const expected: Reach = {
      tayzu_app: { SELECT: all, INSERT: all },
      tayzu_purge: { SELECT: all, DELETE: ['*'] },
    };
    for (const role of [
      'tayzu_app',
      'tayzu_auth',
      'tayzu_deletion_admin',
      'tayzu_integrations',
      'tayzu_purge',
      'tayzu_purge_warning',
      'tayzu_rate_limit_prune',
      'tayzu_workflows',
    ]) {
      expect((await reachOf(pool, role))[`public.${AUDIT}`], role).toEqual(expected[role]);
    }
  });

  it.each([
    { who: 'with no tenant', actsAs: () => app() },
    { who: 'as another tenant', actsAs: () => app(newTenantId()) },
  ])('tayzu_app $who sees no row, and cannot add one', async ({ actsAs }) => {
    const victim = newTenantId();
    await seed(AUDIT, rowOf(victim));
    const before = await tenantRows(AUDIT, victim);
    const all = await attempt(actsAs(), `select * from ${AUDIT}`);
    expect(all, 'no filter at all').toMatchObject({ code: undefined, rows: [] });
    const inserted = await insert(actsAs(), AUDIT, rowOf(victim, { seq: 2 }));
    expectCode(inserted, INSUFFICIENT_PRIVILEGE, 'insert');
    expect(await tenantRows(AUDIT, victim), 'unchanged').toEqual(before);
  });

  it('tayzu_app adds and reads its own, and cannot change, delete or truncate', async () => {
    const tenantId = newTenantId();
    const own = app(tenantId);
    expectDone(await insert(own, AUDIT, rowOf(tenantId)), 'insert');
    const read = await attempt(own, `select tenant_id from ${AUDIT}`);
    expect(read.rows).toEqual([{ tenant_id: tenantId }]);

    const before = await tenantRows(AUDIT, tenantId);
    for (const statement of [
      `update ${AUDIT} set actor_id = 'user-9'`,
      `delete from ${AUDIT}`,
      `truncate ${AUDIT}`,
    ]) {
      expectCode(await attempt(own, statement), INSUFFICIENT_PRIVILEGE, statement);
    }
    expect(await tenantRows(AUDIT, tenantId)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
const read = (...path: string[]): Promise<string> =>
  readFile(join(MIGRATIONS_DIR, ...path), 'utf8');

interface Trigger {
  readonly table: string;
  readonly runs: string;
  readonly definition: string;
}

/** What `schemaOf` does not have: the triggers and the functions of `public`. */
async function codeOf(pool: Pool): Promise<{ triggers: Trigger[]; functions: Row[] }> {
  const triggers = await pool.query<Trigger>(
    `select c.relname::text as table, p.proname::text as runs, pg_get_triggerdef(t.oid) as definition
       from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid
      where not t.tgisinternal and c.relnamespace = 'public'::regnamespace
      order by pg_get_triggerdef(t.oid) collate "C"`,
  );
  const functions = await pool.query<Row>(
    `select p.proname::text as name, pg_get_functiondef(p.oid) as definition
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
      order by p.proname collate "C", pg_get_functiondef(p.oid) collate "C"`,
  );
  return { triggers: triggers.rows, functions: functions.rows };
}

describe(`the migration ${TAG} (015 task 2.1)`, () => {
  it('follows 0030 in the journal and in the snapshots', async () => {
    const { entries } = JSON.parse(await read('meta', '_journal.json')) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    const [previous, entry] = entries.slice(30, 32);
    expect(entry).toMatchObject({ idx: 31, tag: TAG });
    // drizzle applies only an entry newer than the last one applied.
    expect(entry?.when).toBeGreaterThan(previous?.when ?? Number.MAX_SAFE_INTEGER);
    const snapshot = async (name: string): Promise<Row> =>
      JSON.parse(await read('meta', `${name}_snapshot.json`)) as Row;
    expect((await snapshot('0031')).prevId).toBe((await snapshot('0030')).id);
  });

  describe('on a private scratch database', () => {
    let scratch: Scratch;

    beforeAll(async () => {
      scratch = await createScratch('tayzu_audit_event');
    }, 120_000);

    afterAll(async () => {
      await scratch.drop();
    }, 60_000);

    // Here and not on the shared database: without its trigger, the truncate would empty the table.
    it('is append-only: an update, a delete and a truncate raise, for the owner too', async () => {
      const { pool } = scratch;
      const tenantId = newTenantId();
      await seed(AUDIT, rowOf(tenantId), pool);
      const before = await tenantRows(AUDIT, tenantId, pool);
      for (const statement of [
        `update ${AUDIT} set actor_id = 'user-9'`,
        `delete from ${AUDIT}`,
        `truncate ${AUDIT}`,
      ]) {
        expectCode(await attempt(OWNER, statement, [], pool), RAISED, statement);
      }
      expect(await tenantRows(AUDIT, tenantId, pool)).toEqual(before);
    });

    it('goes down, keeping the changes of the catalog, and up again to the same schema', async () => {
      const { pool } = scratch;
      const tenantId = newTenantId();
      await seed(EVENT, changeEventOf(tenantId), pool);
      await seed(AUDIT, rowOf(tenantId), pool);
      const events = await tenantRows(EVENT, tenantId, pool);
      const migrated = await schemaOf(pool);
      const code = await codeOf(pool);

      await pool.query(await read('down', `${TAG}.down.sql`));

      expect(await schemaOf(pool), 'the rest is as it was').toEqual(
        migrated.filter(
          ({ object, definition }) =>
            object !== AUDIT && !EVENT_INDEXES.some((name) => definition.includes(name)),
        ),
      );
      const triggers = code.triggers.filter(({ table }) => table !== AUDIT);
      const gone = code.triggers
        .filter(({ table, runs }) => table === AUDIT && !triggers.some((t) => t.runs === runs))
        .map(({ runs }) => runs);
      expect(await codeOf(pool), 'no trigger or function is left behind').toEqual({
        triggers,
        functions: code.functions.filter(({ name }) => !gone.includes(String(name))),
      });
      expect(await tenantRows(EVENT, tenantId, pool)).toEqual(events);

      for (const statement of (await read(`${TAG}.sql`)).split('--> statement-breakpoint')) {
        await pool.query(statement);
      }
      expect(await schemaOf(pool), 'the same schema as after the first up').toEqual(migrated);
      expect(await codeOf(pool), 'the same triggers and functions').toEqual(code);
    }, 60_000);
  });
});
