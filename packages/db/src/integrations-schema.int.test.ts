/**
 * Integration test for tasks 2.1 and 2.2 of 004-integrations-sdk-core
 * (migration `0021_integrations`, Checkpoint 3 in Q9; design D5, D6, D7, D10).
 *
 * - 2.1: the columns, checks, keys and cascades of the four tables, their
 *   row-level security, what `tayzu_app` and `tayzu_purge` may do, and up, down
 *   and up again on a private scratch database.
 * - 2.2: spec `platform-deployment`, "What its database role can reach": the
 *   role `tayzu_integrations`.
 *
 * What `tayzu_purge` may do on the three tables with a tenant is in
 * `tenant-deletion-grants.int.test.ts`; its access to `integration_event` is
 * here, because that table has no tenant.
 *
 * Every statement runs in its own transaction on the owner pool, after a
 * `SET LOCAL ROLE` (a fixed literal). A role that cannot be taken throws, so it
 * never counts as a refusal. With no role, the owner pool bypasses row-level
 * security: it seeds, checks constraints and reads back what happened. Every id
 * is random per run, and nothing is truncated.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { escapeIdentifier, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getOwnerPool, getTestDatabase } from './harness.js';
import { runMigrations } from './index.js';

const INTEGRATION = 'integration';
const RUN = 'integration_run';
const ENTITY = 'integration_entity';
const EVENT = 'integration_event';
const TENANT_TABLES = [INTEGRATION, RUN, ENTITY] as const;
const TABLES = [...TENANT_TABLES, EVENT] as const;
type TenantTable = (typeof TENANT_TABLES)[number];
type Table = (typeof TABLES)[number];

const ROLE = 'tayzu_integrations';
const OTHER_PLATFORM_ROLES = [
  'tayzu_app',
  'tayzu_auth',
  'tayzu_migrator',
  'tayzu_purge',
  'tayzu_deletion_admin',
  'tayzu_purge_warning',
  'tayzu_rate_limit_prune',
];

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';
const INSUFFICIENT_PRIVILEGE = '42501';

const TAG = '0021_integrations';
const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));

type Row = Readonly<Record<string, unknown>>;

// ---------------------------------------------------------------------------
// Statements and their outcome.

/** Fixed literals: `SET ROLE` takes no bind parameter. */
const SET_ROLE = {
  app: 'set local role tayzu_app',
  integrations: 'set local role tayzu_integrations',
  purge: 'set local role tayzu_purge',
} as const;

interface Actor {
  /** The owner pool's own role when absent. */
  readonly role?: keyof typeof SET_ROLE;
  readonly tenantId?: string;
}

const OWNER: Actor = {};
const WORKER: Actor = { role: 'integrations' };
const PURGE: Actor = { role: 'purge' };
const app = (tenantId?: string): Actor =>
  tenantId === undefined ? { role: 'app' } : { role: 'app', tenantId };

interface Outcome {
  /** SQLSTATE of the refusal, or `undefined` when the statement ran. */
  readonly code: string | undefined;
  readonly rowCount: number;
  readonly rows: Row[];
}

async function attemptOn(
  pool: Pool,
  actor: Actor,
  statement: string,
  params: readonly unknown[] = [],
): Promise<Outcome> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    try {
      if (actor.role !== undefined) await client.query(SET_ROLE[actor.role]);
      if (actor.tenantId !== undefined) {
        await client.query("select set_config('app.tenant_id', $1, true)", [actor.tenantId]);
      }
    } catch (error) {
      await client.query('rollback');
      throw new Error(`could not act as ${actor.role ?? 'the owner'}`, { cause: error });
    }
    try {
      const result = await client.query<Row>(statement, [...params]);
      await client.query('commit');
      return { code: undefined, rowCount: result.rowCount ?? 0, rows: result.rows };
    } catch (error) {
      await client.query('rollback');
      const { code } = error as { code?: unknown };
      if (typeof code !== 'string') throw error;
      return { code, rowCount: 0, rows: [] };
    }
  } finally {
    client.release();
  }
}

async function attempt(
  actor: Actor,
  statement: string,
  params: readonly unknown[] = [],
): Promise<Outcome> {
  return attemptOn(await getOwnerPool(), actor, statement, params);
}

/** `table` and the keys of `row` are fixed literals of this file. */
function insertOn(pool: Pool, actor: Actor, table: string, row: Row): Promise<Outcome> {
  const columns = Object.keys(row);
  return attemptOn(
    pool,
    actor,
    `insert into ${table} (${columns.join(', ')})
     values (${columns.map((_, index) => `$${String(index + 1)}`).join(', ')})`,
    Object.values(row),
  );
}

async function insert(actor: Actor, table: string, row: Row): Promise<Outcome> {
  return insertOn(await getOwnerPool(), actor, table, row);
}

function expectDone(outcome: Outcome, label: string, rowCount = 1): void {
  expect({ code: outcome.code, rowCount: outcome.rowCount }, label).toEqual({
    code: undefined,
    rowCount,
  });
}

function expectCode(outcome: Outcome, code: string, label: string): void {
  expect(outcome.code, label).toBe(code);
}

/** Refused for lack of a privilege or a policy, or no row touched. */
function expectNothingTouched(outcome: Outcome, label: string): void {
  expect([undefined, INSUFFICIENT_PRIVILEGE], label).toContain(outcome.code);
  expect(outcome.rowCount, label).toBe(0);
}

// ---------------------------------------------------------------------------
// Rows.

const DAY_MS = 86_400_000;
const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY_MS);
const newTenantId = (): string => `tenant-${randomUUID()}`;
const newInstallationId = (): string => String(randomInt(1, 2 ** 47));

function auditColumns(): Row {
  const now = new Date();
  return {
    created_at: now,
    created_by_type: 'user',
    created_by_id: 'user-1',
    updated_at: now,
    updated_by_type: 'user',
    updated_by_id: 'user-1',
  };
}

function integrationRow(tenantId: string, overrides: Row = {}): Row {
  return {
    id: randomUUID(),
    tenant_id: tenantId,
    kind: 'github',
    title: 'GitHub',
    external_id: newInstallationId(),
    account_name: 'acme',
    mapping: '{}',
    state: 'active',
    version: 1,
    ...auditColumns(),
    ...overrides,
  };
}

/** A queued run that is ready. */
function runRow(tenantId: string, integrationId: string, overrides: Row = {}): Row {
  return {
    id: randomUUID(),
    tenant_id: tenantId,
    integration_id: integrationId,
    type: 'full',
    state: 'queued',
    accept_deletions: false,
    attempts: 0,
    lease_id: null,
    lease_until: null,
    not_before: daysAgo(1),
    requested_by_type: 'user',
    requested_by_id: 'user-1',
    created_at: daysAgo(1),
    started_at: null,
    finished_at: null,
    counts: '{}',
    problems: '[]',
    reason: null,
    ...overrides,
  };
}

function entityRow(tenantId: string, integrationId: string, entityId: string): Row {
  return {
    tenant_id: tenantId,
    integration_id: integrationId,
    entity_id: entityId,
    created: true,
    last_seen_at: new Date(),
  };
}

function eventRow(externalId: string, overrides: Row = {}): Row {
  return {
    id: randomUUID(),
    delivery_id: randomUUID(),
    kind: 'github',
    external_id: externalId,
    type: 'pull_request',
    action: 'opened',
    object: '{"repository":1,"pullRequest":2}',
    received_at: new Date(),
    attempts: 0,
    not_before: new Date(),
    lease_id: null,
    lease_until: null,
    processed_at: null,
    ...overrides,
  };
}

async function seedCatalogEntity(pool: Pool, tenantId: string): Promise<string> {
  const blueprintId = randomUUID();
  const entityId = randomUUID();
  const common = { tenant_id: tenantId, version: 1, ...auditColumns() };
  expectDone(
    await insertOn(pool, OWNER, 'catalog_blueprint', {
      id: blueprintId,
      identifier: `bp-${blueprintId}`,
      title: '{}',
      schema: '{}',
      ...common,
    }),
    'a blueprint is seeded',
  );
  expectDone(
    await insertOn(pool, OWNER, 'catalog_entity', {
      id: entityId,
      blueprint_id: blueprintId,
      identifier: `e-${entityId}`,
      title: 'Entity',
      spec_properties: '{}',
      generation: 1,
      ...common,
    }),
    'an entity is seeded',
  );
  return entityId;
}

interface Integration {
  readonly tenantId: string;
  readonly id: string;
  readonly externalId: string;
}

async function seedIntegration(tenantId = newTenantId(), pool?: Pool): Promise<Integration> {
  const externalId = newInstallationId();
  const id = randomUUID();
  expectDone(
    await insertOn(
      pool ?? (await getOwnerPool()),
      OWNER,
      INTEGRATION,
      integrationRow(tenantId, { id, external_id: externalId }),
    ),
    'an integration is seeded',
  );
  return { tenantId, id, externalId };
}

async function seedRun(integration: Integration, overrides: Row = {}): Promise<string> {
  const id = randomUUID();
  const row = runRow(integration.tenantId, integration.id, { id, ...overrides });
  expectDone(await insert(OWNER, RUN, row), 'a run is seeded');
  return id;
}

async function seedEvent(externalId: string, overrides: Row = {}): Promise<string> {
  const id = randomUUID();
  expectDone(
    await insert(OWNER, EVENT, eventRow(externalId, { id, ...overrides })),
    'an event is seeded',
  );
  return id;
}

/** A pending deletion marker, due or fourteen days ahead; the window check holds in both. */
async function seedPendingMarker(tenantId: string, due: boolean): Promise<void> {
  const outcome = await attempt(
    OWNER,
    `insert into tenant_deletion_marker (tenant_id, requested_at, purge_after, requested_by)
     values ($1, now() - make_interval(days => $2::int),
             now() - make_interval(days => $2::int) + make_interval(days => 14), 'user-1')`,
    [tenantId, due ? 15 : 0],
  );
  expectDone(outcome, 'a marker is seeded');
}

/** The ids of `ids` that are still in `table`, read by the owner, sorted. */
async function remaining(table: Table, ids: readonly string[]): Promise<string[]> {
  const key = table === ENTITY ? 'entity_id' : 'id';
  const { rows } = await (
    await getOwnerPool()
  ).query<{ id: string }>(
    `select ${key}::text as id from ${table} where ${key} = any($1::uuid[]) order by 1`,
    [[...ids]],
  );
  return rows.map(({ id }) => id);
}

/** One row by id, as JSON, read by the owner. */
async function ownerRow(table: Table, id: string): Promise<Row | undefined> {
  const { rows } = await (
    await getOwnerPool()
  ).query<{ row: Row }>(`select to_jsonb(t) as row from ${table} t where id = $1`, [id]);
  return rows[0]?.row;
}

/** Every row of `tenantId`, as JSON, read by the owner. */
async function tenantRows(table: TenantTable, tenantId: string): Promise<Row[]> {
  const { rows } = await (
    await getOwnerPool()
  ).query<{ row: Row }>(`select to_jsonb(t) as row from ${table} t where tenant_id = $1`, [
    tenantId,
  ]);
  return rows.map(({ row }) => row);
}

/** A row that `table` accepts for `tenantId`, with what it references already seeded. */
async function readyRow(table: TenantTable, tenantId: string): Promise<Row> {
  if (table === INTEGRATION) return integrationRow(tenantId);
  const { id } = await seedIntegration(tenantId);
  if (table === RUN) return runRow(tenantId, id);
  return entityRow(tenantId, id, await seedCatalogEntity(await getOwnerPool(), tenantId));
}

/** A column that `tayzu_app` changes in each table, and the value it writes. */
const CHANGE: Readonly<Record<TenantTable, { column: string; value: unknown }>> = {
  [INTEGRATION]: { column: 'title', value: 'Changed' },
  [RUN]: { column: 'reason', value: 'changed' },
  [ENTITY]: { column: 'created', value: false },
};

// ---------------------------------------------------------------------------

beforeAll(async () => {
  // Migrates the shared database, and gives the owner tayzu_app and tayzu_purge.
  await getTestDatabase();
  // The same guarded, test-only membership for the new role.
  await (
    await getOwnerPool()
  ).query(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'tayzu_integrations')
         AND NOT pg_catalog.pg_has_role(current_user, 'tayzu_integrations', 'SET') THEN
        EXECUTE format('GRANT tayzu_integrations TO %I', current_user);
      END IF;
    END
    $$;
  `);
});

const TIMESTAMP = 'timestamp with time zone';
const AUDIT_COLUMNS = {
  created_at: TIMESTAMP,
  created_by_type: 'text',
  created_by_id: 'text',
  updated_at: TIMESTAMP,
  updated_by_type: 'text',
  updated_by_id: 'text',
};

const EXPECTED_COLUMNS: Readonly<Record<Table, Readonly<Record<string, string>>>> = {
  [INTEGRATION]: {
    id: 'uuid',
    tenant_id: 'text',
    kind: 'text',
    title: 'text',
    external_id: 'text',
    account_name: 'text',
    mapping: 'jsonb',
    state: 'text',
    version: 'integer',
    ...AUDIT_COLUMNS,
  },
  [RUN]: {
    id: 'uuid',
    tenant_id: 'text',
    integration_id: 'uuid',
    type: 'text',
    state: 'text',
    accept_deletions: 'boolean',
    attempts: 'integer',
    lease_id: 'uuid',
    lease_until: TIMESTAMP,
    not_before: TIMESTAMP,
    requested_by_type: 'text',
    requested_by_id: 'text',
    created_at: TIMESTAMP,
    started_at: TIMESTAMP,
    finished_at: TIMESTAMP,
    counts: 'jsonb',
    problems: 'jsonb',
    reason: 'text',
  },
  [ENTITY]: {
    tenant_id: 'text',
    integration_id: 'uuid',
    entity_id: 'uuid',
    created: 'boolean',
    last_seen_at: TIMESTAMP,
  },
  [EVENT]: {
    id: 'uuid',
    delivery_id: 'text',
    kind: 'text',
    external_id: 'text',
    type: 'text',
    action: 'text',
    object: 'jsonb',
    received_at: TIMESTAMP,
    attempts: 'integer',
    not_before: TIMESTAMP,
    lease_id: 'uuid',
    lease_until: TIMESTAMP,
    processed_at: TIMESTAMP,
  },
};

/** Columns that must refuse null. The ones the design leaves open are in neither list. */
const REQUIRED_COLUMNS: Readonly<Record<Table, readonly string[]>> = {
  [INTEGRATION]: [
    ...['id', 'tenant_id', 'kind', 'title', 'external_id', 'mapping', 'state', 'version'],
    ...Object.keys(AUDIT_COLUMNS),
  ],
  [RUN]: ['id', 'tenant_id', 'integration_id', 'type', 'state', 'created_at'],
  [ENTITY]: Object.keys(EXPECTED_COLUMNS[ENTITY]),
  [EVENT]: ['id', 'delivery_id', 'kind', 'external_id', 'type', 'received_at'],
};

/** Columns that are empty until something happens. */
const OPTIONAL_COLUMNS: Readonly<Record<Table, readonly string[]>> = {
  [INTEGRATION]: [],
  [RUN]: ['lease_id', 'lease_until', 'started_at', 'finished_at', 'reason'],
  [ENTITY]: [],
  [EVENT]: ['action', 'lease_id', 'lease_until', 'processed_at'],
};

const ACTOR_TYPES = ['user', 'agent', 'integration', 'system'];
const FINISHED_STATES = ['succeeded', 'with_problems', 'failed', 'aborted'];

describe('the integration tables (004 task 2.1; design D5, D6, D7, D10)', () => {
  it.each(TABLES)('%s has exactly the columns of the design', async (table) => {
    const { rows } = await (
      await getOwnerPool()
    ).query<{ name: string; type: string; required: boolean }>(
      `select attname::text as name, format_type(atttypid, atttypmod) as type,
              attnotnull as required
         from pg_attribute
        where attrelid = to_regclass('public.' || $1) and attnum > 0 and not attisdropped`,
      [table],
    );
    expect(Object.fromEntries(rows.map(({ name, type }) => [name, type]))).toEqual(
      EXPECTED_COLUMNS[table],
    );
    const required = rows.filter((row) => row.required).map(({ name }) => name);
    expect(required).toEqual(expect.arrayContaining([...REQUIRED_COLUMNS[table]]));
    for (const column of OPTIONAL_COLUMNS[table]) expect(required).not.toContain(column);
  });

  it.each([
    { table: INTEGRATION, column: 'kind', accepted: ['github'], refused: 'gitlab' },
    {
      table: INTEGRATION,
      column: 'state',
      accepted: ['active', 'suspended', 'needs_attention'],
      refused: 'paused',
    },
    { table: INTEGRATION, column: 'created_by_type', accepted: ACTOR_TYPES, refused: 'robot' },
    { table: INTEGRATION, column: 'updated_by_type', accepted: ACTOR_TYPES, refused: 'robot' },
    { table: RUN, column: 'type', accepted: ['full'], refused: 'partial' },
    {
      table: RUN,
      column: 'state',
      accepted: ['queued', 'running', ...FINISHED_STATES],
      refused: 'done',
    },
    { table: RUN, column: 'requested_by_type', accepted: ACTOR_TYPES, refused: 'robot' },
  ] as const)(
    '$table.$column accepts $accepted only',
    async ({ table, column, accepted, refused }) => {
      for (const value of accepted) {
        const row = await readyRow(table, newTenantId());
        expectDone(await insert(OWNER, table, { ...row, [column]: value }), value);
      }
      const row = await readyRow(table, newTenantId());
      expectCode(
        await insert(OWNER, table, { ...row, [column]: refused }),
        CHECK_VIOLATION,
        refused,
      );
    },
  );

  it('a title has 1 to 80 characters', async () => {
    for (const title of ['x', 'é'.repeat(80)]) {
      const outcome = await insert(OWNER, INTEGRATION, integrationRow(newTenantId(), { title }));
      expectDone(outcome, `${String(title.length)} characters`);
    }
    for (const title of ['', 'x'.repeat(81)]) {
      const outcome = await insert(OWNER, INTEGRATION, integrationRow(newTenantId(), { title }));
      expectCode(outcome, CHECK_VIOLATION, `${String(title.length)} characters`);
    }
  });

  it('an installation belongs to one integration, across all tenants', async () => {
    const { tenantId, externalId } = await seedIntegration();
    for (const tenant of [tenantId, newTenantId()]) {
      const row = integrationRow(tenant, { external_id: externalId });
      expectCode(await insert(OWNER, INTEGRATION, row), UNIQUE_VIOLATION, 'the same installation');
    }
    await seedIntegration(tenantId);
  });

  it.each([RUN, ENTITY] as const)(
    '%s refuses an integration that does not exist, and one of another tenant',
    async (table) => {
      const other = await seedIntegration();
      const row = await readyRow(table, newTenantId());
      for (const integrationId of [randomUUID(), other.id]) {
        const outcome = await insert(OWNER, table, { ...row, integration_id: integrationId });
        expectCode(outcome, FOREIGN_KEY_VIOLATION, 'the integration');
      }
      expectDone(await insert(OWNER, table, row), 'its own integration');
    },
  );

  it(`${ENTITY} refuses an entity that does not exist, and one of another tenant`, async () => {
    const { tenantId, id } = await seedIntegration();
    const foreign = await seedCatalogEntity(await getOwnerPool(), newTenantId());
    for (const entityId of [randomUUID(), foreign]) {
      const outcome = await insert(OWNER, ENTITY, entityRow(tenantId, id, entityId));
      expectCode(outcome, FOREIGN_KEY_VIOLATION, 'the entity');
    }
  });

  it(`${ENTITY} holds an entity once for each integration`, async () => {
    const first = await seedIntegration();
    const second = await seedIntegration(first.tenantId);
    const entityId = await seedCatalogEntity(await getOwnerPool(), first.tenantId);
    const row = entityRow(first.tenantId, first.id, entityId);
    expectDone(await insert(OWNER, ENTITY, row), 'the first integration');
    expectCode(await insert(OWNER, ENTITY, row), UNIQUE_VIOLATION, 'the same one again');
    expectDone(
      await insert(OWNER, ENTITY, entityRow(first.tenantId, second.id, entityId)),
      'another integration',
    );
  });

  it('deleting an integration deletes its runs and its record of entities, and the entity stays', async () => {
    const deleted = await seedIntegration();
    const kept = await seedIntegration(deleted.tenantId);
    const entityId = await seedCatalogEntity(await getOwnerPool(), deleted.tenantId);
    const runs = [await seedRun(deleted), await seedRun(kept)];
    for (const { tenantId, id } of [deleted, kept]) {
      expectDone(await insert(OWNER, ENTITY, entityRow(tenantId, id, entityId)), 'the record');
    }

    const statement = `delete from ${INTEGRATION} where id = $1`;
    expectDone(await attempt(app(deleted.tenantId), statement, [deleted.id]), 'the integration');

    expect(await remaining(RUN, runs)).toEqual([runs[1]]);
    expect(await tenantRows(ENTITY, deleted.tenantId)).toMatchObject([{ integration_id: kept.id }]);
    const entity = await attempt(OWNER, 'select id from catalog_entity where id = $1', [entityId]);
    expect(entity.rows).toEqual([{ id: entityId }]);
  });

  it('deleting an entity deletes its record, and the integration stays', async () => {
    const { tenantId, id } = await seedIntegration();
    const entityId = await seedCatalogEntity(await getOwnerPool(), tenantId);
    expectDone(await insert(OWNER, ENTITY, entityRow(tenantId, id, entityId)), 'the record');

    const statement = 'delete from catalog_entity where id = $1';
    expectDone(await attempt(app(tenantId), statement, [entityId]), 'the entity');

    expect(await tenantRows(ENTITY, tenantId)).toEqual([]);
    expect(await remaining(INTEGRATION, [id])).toEqual([id]);
  });

  it('an integration has one run waiting or running, and any number of finished ones', async () => {
    const integration = await seedIntegration();
    for (const state of [...FINISHED_STATES, ...FINISHED_STATES]) {
      await seedRun(integration, { state, finished_at: new Date() });
    }
    for (const active of ['queued', 'running']) {
      const id = await seedRun(integration, { state: active });
      for (const state of ['queued', 'running']) {
        const row = runRow(integration.tenantId, integration.id, { state });
        expectCode(await insert(OWNER, RUN, row), UNIQUE_VIOLATION, `${active}, then ${state}`);
      }
      await seedRun(await seedIntegration(integration.tenantId), { state: active });
      const finish = `update ${RUN} set state = 'succeeded', finished_at = now() where id = $1`;
      expectDone(await attempt(OWNER, finish, [id]), 'it finishes');
    }
  });

  it('the queue has an index for taking the oldest run that is ready', async () => {
    const { rows } = await attempt(
      OWNER,
      `select i.indexrelid::regclass::text as name
         from pg_index i
        where i.indrelid = to_regclass('public.${RUN}') and not i.indisunique
          and exists (select 1 from pg_attribute a
                       where a.attrelid = i.indrelid and a.attnum = any(i.indkey)
                         and a.attname in ('created_at', 'not_before'))`,
    );
    expect(rows.length).toBeGreaterThan(0);
  });

  it('the events nobody processed have a partial index, beside the index of every event (Q11)', async () => {
    const { rows } = await attempt(
      OWNER,
      `select c.relname::text as name, i.indisunique as "unique", i.indisvalid as valid,
              array(select pg_get_indexdef(i.indexrelid, k, true)
                      from generate_series(1, i.indnatts) k order by k) as columns,
              pg_get_expr(i.indpred, i.indrelid) as predicate
         from pg_index i join pg_class c on c.oid = i.indexrelid
        where i.indrelid = to_regclass('public.${EVENT}')
          and c.relname in ('integration_event_external_id_idx', 'integration_event_pending_idx')
        order by c.relname`,
    );
    const columns = ['external_id', 'received_at'];
    expect(rows).toEqual([
      {
        name: 'integration_event_external_id_idx',
        unique: false,
        valid: true,
        columns,
        predicate: null,
      },
      {
        name: 'integration_event_pending_idx',
        unique: false,
        valid: true,
        columns,
        predicate: '(processed_at IS NULL)',
      },
    ]);
  });

  it('a delivery is stored once', async () => {
    const row = eventRow(newInstallationId());
    expectDone(await insert(OWNER, EVENT, row), 'the first');
    const again = { ...eventRow(newInstallationId()), delivery_id: row.delivery_id };
    expectCode(await insert(OWNER, EVENT, again), UNIQUE_VIOLATION, 'the same delivery');
  });

  it.each(TABLES)('%s has row-level security enabled and forced', async (table) => {
    const { rows } = await attempt(
      OWNER,
      `select relrowsecurity as enabled, relforcerowsecurity as forced
         from pg_class where oid = to_regclass('public.' || $1)`,
      [table],
    );
    expect(rows).toEqual([{ enabled: true, forced: true }]);
  });
});

// ---------------------------------------------------------------------------
// What each role may reach.

/** Privilege to the columns it covers, or to `*` for one that has no columns. */
type Reach = Record<string, Record<string, string[]>>;

/** Every privilege `role` holds, however it got it, on every relation outside the system schemas. */
async function reachOf(pool: Pool, role: string): Promise<Reach> {
  const { rows } = await pool.query<{ relation: string; privilege: string; columns: string[] }>(
    `with relations as (
       select c.oid, n.nspname || '.' || c.relname as relation
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname not in ('pg_catalog', 'information_schema')
          and n.nspname not like 'pg\\_%' and c.relkind in ('r', 'p', 'v', 'm', 'f')
     )
     select relation, privilege,
            array(select a.attname::text from pg_attribute a
                   where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
                     and has_column_privilege($1, r.oid, a.attnum, privilege)
                   order by a.attname::text) as columns
       from relations r, unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) privilege
     union all
     select relation, privilege,
            case when has_table_privilege($1, r.oid, privilege) then array['*'] else '{}' end
       from relations r, unnest(array['DELETE', 'TRUNCATE', 'TRIGGER', 'MAINTAIN']) privilege`,
    [role],
  );
  const reach: Reach = {};
  for (const { relation, privilege, columns } of rows) {
    if (columns.length > 0) (reach[relation] ??= {})[privilege] = columns;
  }
  return reach;
}

const allColumns = (table: Table): string[] => Object.keys(EXPECTED_COLUMNS[table]).sort();
const crud = (table: Table): Record<string, string[]> => ({
  SELECT: allColumns(table),
  INSERT: allColumns(table),
  UPDATE: allColumns(table),
  DELETE: ['*'],
});

describe('tayzu_app on the integration tables (004 task 2.1; design D10)', () => {
  it('holds all on the three tables of a tenant, and only INSERT on the events', async () => {
    const reach = await reachOf(await getOwnerPool(), 'tayzu_app');
    for (const table of TENANT_TABLES) {
      expect(reach[`public.${table}`], table).toEqual(crud(table));
    }
    expect(reach[`public.${EVENT}`]).toEqual({ INSERT: allColumns(EVENT) });
  });

  it.each(TENANT_TABLES)('creates, reads, changes and deletes its own row in %s', async (table) => {
    const tenantId = newTenantId();
    const row = await readyRow(table, tenantId);
    const actor = app(tenantId);
    const { column, value } = CHANGE[table];

    expectDone(await insert(actor, table, row), 'insert');
    const read = await attempt(actor, `select tenant_id from ${table}`);
    expect(new Set(read.rows.map((each) => each.tenant_id)), 'only its own').toEqual(
      new Set([tenantId]),
    );
    expectDone(await attempt(actor, `update ${table} set ${column} = $1`, [value]), 'update');
    expect(await tenantRows(table, tenantId)).toMatchObject([{ [column]: value }]);
    expectDone(await attempt(actor, `delete from ${table}`), 'delete');
    expect(await tenantRows(table, tenantId)).toEqual([]);
  });

  it.each(TENANT_TABLES)('cannot move its own row of %s to another tenant', async (table) => {
    const tenantId = newTenantId();
    expectDone(await insert(OWNER, table, await readyRow(table, tenantId)), 'the row');
    const before = await tenantRows(table, tenantId);
    const statement = `update ${table} set tenant_id = $1`;
    const moved = await attempt(app(tenantId), statement, [newTenantId()]);
    expectCode(moved, INSUFFICIENT_PRIVILEGE, 'the move');
    expect(await tenantRows(table, tenantId)).toEqual(before);
  });

  describe.each([
    { who: 'with no tenant', actsAs: () => app() },
    { who: 'as another tenant', actsAs: () => app(newTenantId()) },
  ])('$who', ({ actsAs }) => {
    it.each(TENANT_TABLES)('reaches no row of %s', async (table) => {
      const victim = newTenantId();
      expectDone(await insert(OWNER, table, await readyRow(table, victim)), 'the row');
      const before = await tenantRows(table, victim);
      const where = 'where tenant_id = $1';

      const all = await attempt(actsAs(), `select * from ${table}`);
      expect(all, 'no filter at all').toMatchObject({ code: undefined, rows: [] });
      const named = await attempt(actsAs(), `select * from ${table} ${where}`, [victim]);
      expect(named, 'naming the tenant').toMatchObject({ code: undefined, rows: [] });

      const { column, value } = CHANGE[table];
      const updated = await attempt(
        actsAs(),
        `update ${table} set ${column} = $2 where tenant_id = $1`,
        [victim, value],
      );
      expectNothingTouched(updated, 'update');
      expectNothingTouched(
        await attempt(actsAs(), `delete from ${table} ${where}`, [victim]),
        'delete',
      );
      expect(await tenantRows(table, victim), 'the row is unchanged').toEqual(before);

      // Everything the row references exists, so only the policy can refuse it.
      const empty = newTenantId();
      const inserted = await insert(actsAs(), table, await readyRow(table, empty));
      expectCode(inserted, INSUFFICIENT_PRIVILEGE, 'insert');
      expect(await tenantRows(table, empty), 'nothing was inserted').toEqual([]);
    });
  });

  it('stores a delivery with no tenant, once, and cannot read, change or delete it', async () => {
    const row = eventRow(newInstallationId());
    const columns = Object.keys(row);
    const store = `insert into ${EVENT} (${columns.join(', ')})
      values (${columns.map((_, index) => `$${String(index + 1)}`).join(', ')})
      on conflict do nothing`;
    const id = String(row.id);

    expectDone(await attempt(app(), store, Object.values(row)), 'the first delivery');
    const again = { ...row, id: randomUUID(), type: 'push' };
    expectDone(await attempt(app(), store, Object.values(again)), 'the same delivery', 0);
    expect(await remaining(EVENT, [id, again.id])).toEqual([id]);

    const before = await ownerRow(EVENT, id);
    expect(before).toMatchObject({ delivery_id: row.delivery_id, type: 'pull_request' });
    for (const actor of [app(), app(newTenantId())]) {
      for (const statement of [
        `select id from ${EVENT}`,
        `update ${EVENT} set attempts = 9`,
        `delete from ${EVENT}`,
      ]) {
        expectCode(await attempt(actor, statement), INSUFFICIENT_PRIVILEGE, statement);
      }
    }
    expect(await ownerRow(EVENT, id)).toEqual(before);
  });
});

/** Task 2.2: everything the worker's role may reach, and nothing else. */
const WORKER_REACH: Reach = {
  [`public.${INTEGRATION}`]: {
    SELECT: ['external_id', 'id', 'kind', 'state', 'tenant_id'],
    UPDATE: ['state', 'updated_at'],
  },
  [`public.${RUN}`]: {
    SELECT: [
      ...['attempts', 'created_at', 'finished_at', 'id', 'integration_id', 'lease_id'],
      ...['lease_until', 'not_before', 'state', 'tenant_id', 'type'],
    ],
    INSERT: allColumns(RUN),
    UPDATE: [
      ...['attempts', 'finished_at', 'lease_id', 'lease_until', 'not_before'],
      ...['reason', 'started_at', 'state'],
    ],
    DELETE: ['*'],
  },
  [`public.${EVENT}`]: {
    SELECT: allColumns(EVENT),
    UPDATE: allColumns(EVENT),
    DELETE: ['*'],
  },
  'public.tenant_deletion_marker': { SELECT: ['state', 'tenant_id'] },
};

describe('What its database role can reach: tayzu_integrations (004 task 2.2; design D10)', () => {
  it('can log in, and has no other attribute', async () => {
    const { rows } = await attempt(
      OWNER,
      `select rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
         from pg_roles where rolname = $1`,
      [ROLE],
    );
    expect(rows).toEqual([
      {
        rolcanlogin: true,
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
        rolbypassrls: false,
      },
    ]);
  });

  it('holds exactly the privileges of the design, on no other table of any schema', async () => {
    const owner = await getOwnerPool();
    expect(await reachOf(owner, ROLE)).toEqual(WORKER_REACH);
    const { rows } = await owner.query(
      `select has_schema_privilege($1, 'public', 'USAGE') as public_usage,
              has_schema_privilege($1, 'public', 'CREATE') as public_create,
              has_schema_privilege($1, 'auth', 'USAGE') as auth_usage,
              has_schema_privilege($1, 'auth', 'CREATE') as auth_create`,
      [ROLE],
    );
    expect(rows).toEqual([
      { public_usage: true, public_create: false, auth_usage: false, auth_create: false },
    ]);
  });

  it('is not reachable from another platform role, and reaches none', async () => {
    for (const role of OTHER_PLATFORM_ROLES) {
      const { rows } = await attempt(
        OWNER,
        `select pg_has_role($1, $2, 'SET') as assumes, pg_has_role($1, $2, 'USAGE') as inherits,
                pg_has_role($2, $1, 'SET') as assumed, pg_has_role($2, $1, 'USAGE') as inherited`,
        [role, ROLE],
      );
      expect(rows, role).toEqual([
        { assumes: false, inherits: false, assumed: false, inherited: false },
      ]);
    }
  });

  it('PostgreSQL refuses it every table of the catalog and of the authentication', async () => {
    const { rows } = await attempt(
      OWNER,
      `select format('%I.%I', n.nspname, c.relname) as name
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'p')
          and (n.nspname = 'auth' or (n.nspname = 'public' and c.relname like 'catalog\\_%'))
        order by 1`,
    );
    const names = rows.map(({ name }) => String(name));
    expect(names).toEqual(
      expect.arrayContaining(['auth."user"', 'auth.session', 'public.catalog_entity']),
    );
    for (const name of [...names, ENTITY]) {
      // `name` comes from pg_catalog, quoted by `format`.
      const read = await attempt(WORKER, `select 1 from ${name} limit 1`);
      expectCode(read, INSUFFICIENT_PRIVILEGE, name);
    }
  });

  it('reads the integrations of all tenants, and never the mapping, the title or the account', async () => {
    const seeded = [await seedIntegration(), await seedIntegration()];
    const ids = seeded.map(({ id }) => id);
    const read = await attempt(
      WORKER,
      `select id, tenant_id, kind, external_id, state from ${INTEGRATION} where id = any($1::uuid[])`,
      [ids],
    );
    expect(read.code).toBeUndefined();
    expect(read.rows).toHaveLength(2);
    expect(read.rows).toEqual(
      expect.arrayContaining(
        seeded.map(({ id, tenantId, externalId }) => ({
          id,
          tenant_id: tenantId,
          kind: 'github',
          external_id: externalId,
          state: 'active',
        })),
      ),
    );
    for (const columns of ['mapping', 'title', 'account_name', '*']) {
      const refused = await attempt(
        WORKER,
        `select ${columns} from ${INTEGRATION} where id = any($1::uuid[])`,
        [ids],
      );
      expectCode(refused, INSUFFICIENT_PRIVILEGE, columns);
    }
  });

  it('changes the state of an integration and nothing else of it', async () => {
    const { id } = await seedIntegration();
    const before = await ownerRow(INTEGRATION, id);
    for (const change of [
      `mapping = '{"a":1}'`,
      "title = 'x'",
      "external_id = '1'",
      "tenant_id = 'x'",
      'version = 9',
    ]) {
      const refused = await attempt(
        WORKER,
        `update ${INTEGRATION} set state = 'suspended', ${change} where id = $1`,
        [id],
      );
      expectCode(refused, INSUFFICIENT_PRIVILEGE, change);
    }
    expectCode(
      await attempt(WORKER, `delete from ${INTEGRATION} where id = $1`, [id]),
      INSUFFICIENT_PRIVILEGE,
      'delete',
    );
    expectCode(
      await insert(WORKER, INTEGRATION, integrationRow(newTenantId())),
      INSUFFICIENT_PRIVILEGE,
      'insert',
    );
    expect(await ownerRow(INTEGRATION, id)).toEqual(before);

    const statement = `update ${INTEGRATION} set state = 'suspended', updated_at = now() where id = $1`;
    expectDone(await attempt(WORKER, statement, [id]), 'the state');
    const after = await ownerRow(INTEGRATION, id);
    expect(after).toEqual({ ...before, state: 'suspended', updated_at: after?.updated_at });
  });

  it('creates a run in any tenant, takes the oldest of an organization that stays, and finishes it', async () => {
    const leaving = await seedIntegration();
    await seedPendingMarker(leaving.tenantId, false);
    const older = await seedIntegration();
    const newer = await seedIntegration();
    const ids: string[] = [];
    for (const [integration, age] of [
      [newer, 1],
      [older, 2],
      [leaving, 3],
    ] as const) {
      const row = runRow(integration.tenantId, integration.id, { created_at: daysAgo(age) });
      expectDone(await insert(WORKER, RUN, row), 'a run is created');
      ids.push(String(row.id));
    }
    const olderRun = ids[1] ?? '';

    const lease = randomUUID();
    const taken = await attempt(
      WORKER,
      `update ${RUN} set state = 'running', attempts = attempts + 1, lease_id = $2,
              lease_until = now() + interval '2 minutes', started_at = now()
        where id = (select r.id from ${RUN} r
                     where r.id = any($1::uuid[]) and r.state = 'queued' and r.not_before <= now()
                       and not exists (select 1 from tenant_deletion_marker m
                                        where m.tenant_id = r.tenant_id and m.state = 'pending')
                     order by r.created_at limit 1 for update of r skip locked)
        returning id, tenant_id, integration_id, attempts`,
      [ids, lease],
    );
    expect(taken.code).toBeUndefined();
    expect(taken.rows).toEqual([
      { id: olderRun, tenant_id: older.tenantId, integration_id: older.id, attempts: 1 },
    ]);

    const finished = await attempt(
      WORKER,
      `update ${RUN} set state = 'failed', finished_at = now(), reason = 'lost', lease_id = null,
              lease_until = null, not_before = now()
        where id = $1 and lease_id = $2`,
      [olderRun, lease],
    );
    expectDone(finished, 'it finishes');
    expect(await ownerRow(RUN, olderRun)).toMatchObject({ state: 'failed', reason: 'lost' });

    for (const statement of [
      `select problems from ${RUN} where id = $1`,
      `select counts from ${RUN} where id = $1`,
      `update ${RUN} set problems = '[]' where id = $1`,
      `update ${RUN} set tenant_id = 'x' where id = $1`,
    ]) {
      expectCode(await attempt(WORKER, statement, [olderRun]), INSUFFICIENT_PRIVILEGE, statement);
    }
  });

  it('deletes only the runs that finished more than 30 days ago', async () => {
    const integration = await seedIntegration();
    const old: string[] = [];
    const kept: string[] = [];
    for (const state of FINISHED_STATES) {
      const created = { state, created_at: daysAgo(40) };
      old.push(await seedRun(integration, { ...created, finished_at: daysAgo(31) }));
      kept.push(await seedRun(integration, { ...created, finished_at: daysAgo(29) }));
    }
    for (const state of ['queued', 'running']) {
      kept.push(await seedRun(await seedIntegration(), { state, created_at: daysAgo(40) }));
    }

    // No filter on the age: only the policy keeps the others.
    const ids = [...old, ...kept];
    const deleted = await attempt(WORKER, `delete from ${RUN} where id = any($1::uuid[])`, [ids]);
    expectDone(deleted, 'the old ones', old.length);
    expect(await remaining(RUN, ids)).toEqual([...kept].sort());
  });

  it('reads, takes and deletes the events, and cannot create one', async () => {
    const externalId = newInstallationId();
    const id = await seedEvent(externalId);
    const taken = await attempt(
      WORKER,
      `update ${EVENT} set attempts = attempts + 1, lease_id = $2,
              lease_until = now() + interval '2 minutes'
        where id in (select id from ${EVENT} where external_id = $1 and processed_at is null
                      order by received_at limit 10 for update skip locked)
        returning *`,
      [externalId, randomUUID()],
    );
    expect(taken.code).toBeUndefined();
    expect(taken.rows).toMatchObject([{ id, external_id: externalId, attempts: 1 }]);
    expectCode(
      await insert(WORKER, EVENT, eventRow(externalId)),
      INSUFFICIENT_PRIVILEGE,
      'an insert',
    );
    expectDone(await attempt(WORKER, `delete from ${EVENT} where id = $1`, [id]), 'delete');
    expect(await remaining(EVENT, [id])).toEqual([]);
  });

  it('sees which organizations are being deleted, and nothing else of the marker', async () => {
    const tenants = [newTenantId(), newTenantId()].sort();
    for (const [index, tenantId] of tenants.entries()) {
      await seedPendingMarker(tenantId, index === 0);
    }
    const seen = await attempt(
      WORKER,
      `select tenant_id, state from tenant_deletion_marker
        where tenant_id = any($1::text[]) order by tenant_id`,
      [tenants],
    );
    expect(seen.code).toBeUndefined();
    expect(seen.rows).toEqual(tenants.map((tenant) => ({ tenant_id: tenant, state: 'pending' })));
    for (const statement of [
      'select requested_by from tenant_deletion_marker',
      'select purge_after from tenant_deletion_marker',
      "update tenant_deletion_marker set state = 'cancelled'",
      'delete from tenant_deletion_marker',
    ]) {
      expectCode(await attempt(WORKER, statement), INSUFFICIENT_PRIVILEGE, statement);
    }
  });
});

describe('tayzu_purge on the events (004 task 2.1; design D10)', () => {
  it('reads the installation of an event and deletes it, and nothing else', async () => {
    const reach = await reachOf(await getOwnerPool(), 'tayzu_purge');
    expect(reach[`public.${EVENT}`]).toEqual({ SELECT: ['external_id'], DELETE: ['*'] });
  });

  it('reaches the events of the installations of the due tenants only, while the integration exists', async () => {
    const due = await seedIntegration();
    await seedPendingMarker(due.tenantId, true);
    const notYetDue = await seedIntegration();
    await seedPendingMarker(notYetDue.tenantId, false);
    const staying = await seedIntegration();
    const unclaimed = newInstallationId();
    const installations = [due.externalId, notYetDue.externalId, staying.externalId, unclaimed];
    const ids: string[] = [];
    for (const externalId of installations) ids.push(await seedEvent(externalId));

    const where = 'where external_id = any($1::text[])';
    const read = await attempt(PURGE, `select external_id from ${EVENT} ${where}`, [installations]);
    expect(read).toMatchObject({ code: undefined, rows: [{ external_id: due.externalId }] });
    expect(read.rows).toHaveLength(1);

    const deleted = await attempt(PURGE, `delete from ${EVENT} ${where}`, [installations]);
    expectDone(deleted, 'only the event of the due tenant');
    expect(await remaining(EVENT, ids)).toEqual(ids.slice(1).sort());

    // The policy finds an event through its integration, so the events go first.
    const late = await seedEvent(due.externalId);
    const integration = await attempt(PURGE, `delete from ${INTEGRATION} where tenant_id = $1`, [
      due.tenantId,
    ]);
    expectDone(integration, 'the integration');
    const after = await attempt(PURGE, `delete from ${EVENT} ${where}`, [installations]);
    expectDone(after, 'an event with no integration', 0);
    expect(await remaining(EVENT, [late])).toEqual([late]);
  });
});

// ---------------------------------------------------------------------------
// The files, and up, down and up again.

function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (url === undefined || url.trim() === '') {
    throw new Error(
      'DATABASE_URL is not set: the int project global setup should have stopped this run.',
    );
  }
  return url;
}

function scratchDatabaseUrl(name: string): string {
  const url = new URL(databaseUrl());
  url.pathname = `/${name}`;
  url.searchParams.delete('database');
  url.searchParams.delete('dbname');
  url.hash = '';
  return url.href;
}

async function endQuietly(pool: Pool): Promise<void> {
  pool.on('error', () => {
    // Expected only during teardown.
  });
  await pool.end();
}

const upFile = (): Promise<string> => readFile(join(MIGRATIONS_DIR, `${TAG}.sql`), 'utf8');
const downFile = (): Promise<string> =>
  readFile(join(MIGRATIONS_DIR, 'down', `${TAG}.down.sql`), 'utf8');

async function readMeta(name: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(MIGRATIONS_DIR, 'meta', name), 'utf8')) as Record<
    string,
    unknown
  >;
}

interface SchemaPart {
  /** The table it belongs to, or the schema of a schema grant. */
  readonly object: string;
  /** The role it names, empty for a column, a constraint or an index. */
  readonly role: string;
  readonly definition: string;
}

/** Columns, constraints, indexes, security, policies and grants of the whole database. */
async function schemaOf(pool: Pool): Promise<SchemaPart[]> {
  const { rows } = await pool.query<SchemaPart>(
    `with tables as (
       select c.oid, c.relname::text as name, c.relacl, c.relrowsecurity, c.relforcerowsecurity
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('public', 'auth') and c.relkind in ('r', 'p')
     )
     select object, role, definition from (
       select t.name as object, '' as role,
              format('column %s %s %s %s', a.attname, format_type(a.atttypid, a.atttypmod),
                     a.attnotnull, pg_get_expr(d.adbin, d.adrelid)) as definition
         from tables t
         join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
         left join pg_attrdef d on d.adrelid = t.oid and d.adnum = a.attnum
       union all
       select t.name, '', format('security %s %s', t.relrowsecurity, t.relforcerowsecurity)
         from tables t
       union all
       select t.name, '', format('constraint %s %s', c.conname, pg_get_constraintdef(c.oid))
         from tables t join pg_constraint c on c.conrelid = t.oid
       union all
       select t.name, '', pg_get_indexdef(i.indexrelid)
         from tables t join pg_index i on i.indrelid = t.oid
       union all
       select p.tablename::text, array_to_string(p.roles, ','),
              format('policy %s %s %s %s %s', p.policyname, p.permissive, p.cmd, p.qual, p.with_check)
         from pg_policies p
       union all
       select t.name, a.grantee::regrole::text, 'grant ' || a.privilege_type
         from tables t, aclexplode(t.relacl) a where a.grantee <> 0
       union all
       select t.name, a.grantee::regrole::text, format('grant %s (%s)', a.privilege_type, c.attname)
         from tables t join pg_attribute c on c.attrelid = t.oid, aclexplode(c.attacl) a
        where a.grantee <> 0
       union all
       select 'schema ' || n.nspname, a.grantee::regrole::text, 'grant ' || a.privilege_type
         from pg_namespace n, aclexplode(n.nspacl) a
        where n.nspname in ('public', 'auth') and a.grantee <> 0
     ) parts
     order by object collate "C", role collate "C", definition collate "C"`,
  );
  return rows;
}

const roleExists = async (pool: Pool): Promise<boolean> =>
  (await pool.query('select 1 from pg_roles where rolname = $1', [ROLE])).rowCount === 1;

describe(`the migration ${TAG} (004 task 2.1)`, () => {
  it('follows 0020 in the journal and in the snapshots', async () => {
    const { entries } = (await readMeta('_journal.json')) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    const [previous, entry] = entries.slice(20, 22);
    expect([previous?.tag, entry?.tag]).toEqual(['0020_catalog_customization', TAG]);
    expect(entry?.idx).toBe(21);
    // drizzle applies only an entry newer than the last one applied.
    expect(entry?.when).toBeGreaterThan(previous?.when ?? Number.MAX_SAFE_INTEGER);
    const snapshot = await readMeta('0021_snapshot.json');
    expect(snapshot.prevId).toBe((await readMeta('0020_snapshot.json')).id);
  });

  it('creates the role guarded, with createrole_self_grant cleared and no password, as 0018', async () => {
    const text = await upFile();
    expect(/CREATE ROLE tayzu_integrations\b[^;]*;/.exec(text)?.[0]).toMatch(
      /\bLOGIN\b.*\bNOSUPERUSER\b.*\bNOCREATEDB\b.*\bNOCREATEROLE\b.*\bNOREPLICATION\b.*\bNOBYPASSRLS\b/s,
    );
    expect(text).toMatch(
      /IF NOT EXISTS\s*\(\s*SELECT 1 FROM pg_catalog\.pg_roles WHERE rolname = 'tayzu_integrations'\s*\)/i,
    );
    expect(text).toMatch(/set_config\('createrole_self_grant', '', true\)/);
    expect(text).not.toMatch(/PASSWORD/i);
  });

  describe('up, down and up again on a private scratch database', () => {
    let admin: Pool;
    let scratch: { readonly name: string; readonly pool: Pool } | undefined;

    beforeAll(async () => {
      admin = new Pool({ connectionString: databaseUrl(), max: 1 });
      const { rows } = await admin.query<{ allowed: boolean }>(
        'select rolcreatedb or rolsuper as allowed from pg_roles where rolname = current_user',
      );
      if (rows[0]?.allowed !== true) {
        throw new Error(
          'The DATABASE_URL role needs the CREATEDB privilege: this test creates, and then drops, a private scratch database.',
        );
      }
      const name = `tayzu_integrations_${randomUUID().replaceAll('-', '')}`;
      await admin.query(`create database ${escapeIdentifier(name)}`);
      scratch = { name, pool: new Pool({ connectionString: scratchDatabaseUrl(name), max: 2 }) };
      await runMigrations(scratch.pool);
    }, 120_000);

    afterAll(async () => {
      if (scratch !== undefined) {
        await endQuietly(scratch.pool);
        await admin.query(`drop database if exists ${escapeIdentifier(scratch.name)} with (force)`);
      }
      await endQuietly(admin);
    }, 60_000);

    it('the down file removes the tables and the grants of the role, keeps the rest and the role, and the up file gives the same schema back', async () => {
      if (scratch === undefined) throw new Error('the scratch database was not created');
      const { pool } = scratch;
      const { tenantId, id } = await seedIntegration(newTenantId(), pool);
      const entityId = await seedCatalogEntity(pool, tenantId);
      expectDone(
        await insertOn(pool, OWNER, ENTITY, entityRow(tenantId, id, entityId)),
        'a record of an entity',
      );
      const migrated = await schemaOf(pool);
      for (const table of TABLES) {
        expect(
          migrated.some(({ object }) => object === table),
          `${table} after up`,
        ).toBe(true);
      }

      await pool.query(await downFile());

      const isNew = ({ object, role }: SchemaPart): boolean =>
        (TABLES as readonly string[]).includes(object) || role === ROLE;
      expect(await schemaOf(pool), 'the rest is as it was').toEqual(
        migrated.filter((part) => !isNew(part)),
      );
      expect(await reachOf(pool, ROLE), 'the role reaches nothing').toEqual({});
      expect(await roleExists(pool), 'the role stays: other databases may use it').toBe(true);
      const kept = await pool.query('select id from catalog_entity where tenant_id = $1', [
        tenantId,
      ]);
      expect(kept.rows, 'the entity stays').toEqual([{ id: entityId }]);

      for (const statement of (await upFile()).split('--> statement-breakpoint')) {
        await pool.query(statement);
      }
      expect(await schemaOf(pool), 'the same schema as after the first up').toEqual(migrated);
    }, 60_000);
  });
});
