/**
 * Task 6.6 of openspec/changes/archive/2026-11-18-045-org-deletion-and-data-retention (design D2, Resolved
 * decision Q49): the purge job entry point, `apps/api/scripts/purge-job.ts`
 * (`pnpm --filter @tayzu/api identity:purge`).
 *
 * Verify clause: runs the script once against a due tenant, asserts it is purged, asserts the
 * process opened no listener and no connection other than `tayzu_purge`, and asserts it refuses
 * to start as `tayzu_app` (which passes `assertRuntimeRole`) and as `tayzu_auth`.
 *
 * ## Production symbols expected
 *
 * ```ts
 * // apps/api/scripts/purge-job.ts (runPurge and RunPurgeOptions exist already)
 * export interface RunPurgeOptions {
 *   readonly pool: Pool;
 *   // When absent, the pass lists the due tenants itself through the marker policy
 *   // (`purge_due_select` of `0013`, as tayzu_purge) and purges each one.
 *   readonly tenantIds?: readonly string[];
 *   readonly env?: RunScriptOptions['env'];
 *   readonly telemetry?: Telemetry;
 *   // catalogOptions, authOptions as today.
 * }
 * // Asserts `current_user = 'tayzu_purge'` on `pool` through runScript's role check
 * // (roles: [{ pool, roles: ['tayzu_purge'] }]) before any other query, and rejects with a
 * // fixed message otherwise.
 * export function runPurge(options: RunPurgeOptions): Promise<void>;
 *
 * export interface PurgeJobOptions {
 *   // Defaults to process.env; read through loadScriptConfig('purge-job', env), so only
 *   // PURGE_DATABASE_URL is a database URL it reads.
 *   readonly env?: Readonly<Record<string, string | undefined>>;
 *   // A pool the host already built; when given, main does not end it. When absent, main builds
 *   // one with `createPool(config.PURGE_DATABASE_URL)` (`@tayzu/db`) and ends it.
 *   readonly pool?: Pool;
 *   // Replaces startTelemetry(env); a test seam.
 *   readonly telemetry?: Telemetry;
 * }
 * // The entry point (044's recover-admin-mfa shape): one pass over the due tenants listed by the
 * // job itself, no HTTP listener.
 * export function main(options?: PurgeJobOptions): Promise<void>;
 * ```
 *
 * ## The telemetry guard (Resolved decision Q178, `044`'s `recover-admin-mfa` model)
 *
 * The purge's audit events are the only durable record of an irreversible purge, so `main`
 * refuses to run with `TAYZU_TELEMETRY_DISABLED=true` or without an OTLP endpoint
 * (`hasOtlpEndpoint(env)` of `src/telemetry.ts`: `OTEL_EXPORTER_OTLP_ENDPOINT` or a per-signal
 * endpoint, an empty value counting as unset), whatever `NODE_ENV` says. The check is the first
 * thing `main` does, before the configuration load, the pool, the telemetry start, any query and
 * any event, and it rejects with a `FixedMessageError` (`scripts/script-config.ts`):
 *
 * - `purge-job refuses to run with TAYZU_TELEMETRY_DISABLED=true.`
 * - `purge-job requires an OTLP endpoint (OTEL_EXPORTER_OTLP_ENDPOINT).`
 *
 * As in `recover-admin-mfa`, the guard is `main`'s only: `runPurge` is the in-process pass that
 * other tests drive with an injected pool and no environment, and it does not apply it.
 *
 * ## How the job reaches `tayzu_purge` here
 *
 * `tayzu_purge` is a `LOGIN` role with no password in the test cluster, so a
 * `PURGE_DATABASE_URL` built from `DATABASE_URL` by swapping the user cannot authenticate. The
 * test uses the harness's own mechanism (`getPurgeTestDatabase()`, `SET ROLE tayzu_purge` on every
 * connection): `createPool` of `@tayzu/db` is mocked, the injected env carries a sentinel
 * `PURGE_DATABASE_URL` (and different sentinels for the other database URLs), and the mock hands
 * the harness's `tayzu_purge` pool back only for the sentinel. `DATABASE_URL` is never printed.
 *
 * ## Shared database
 *
 * Other test files (in parallel workers and in other packages under Turborepo) seed due markers
 * in the same database and drive them through interrupted steps. A pass that lists every due
 * tenant would purge their tenants under them. So the pool handed to the job is wrapped: a query
 * whose parameters name a tenant with a due marker that this file did not seed returns no rows
 * without reaching the database (both steps read the tenant's marker first, so a foreign tenant is
 * a no-op). The listing itself (no parameters) goes through untouched, and every assertion is
 * about this file's tenants only.
 */
import net from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';

import pg, { type Pool, type PoolClient, type QueryResult } from 'pg';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  getAuthTestDatabase,
  getOwnerPool,
  getPurgeTestDatabase,
  getTestDatabase,
} from '../../../packages/db/src/harness.js';
import { main, runPurge } from '../scripts/purge-job.js';
import { FixedMessageError } from '../scripts/script-config.js';
import {
  INTEGRATION_TABLES,
  integrationRows,
  SEEDED_INTEGRATION_ROWS,
  seedIntegration,
} from './__fixtures__/integration-rows.js';
import {
  SEEDED_WORKFLOW_ROWS,
  seedWorkflow,
  WORKFLOW_TABLES,
  workflowRows,
} from './__fixtures__/workflow-rows.js';
import type { Telemetry } from './telemetry.js';

const createPoolMock = vi.hoisted(() => vi.fn<(url: string) => Pool>());

vi.mock('@tayzu/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tayzu/db')>()),
  createPool: createPoolMock,
}));

/** Every identity event, metric and span the job produced, counted (the originals still run). */
const identitySignals = vi.hoisted(() => ({ events: 0, metrics: 0, spans: 0 }));

vi.mock('@tayzu/auth', async (importOriginal) => {
  const original = await importOriginal<typeof import('@tayzu/auth')>();
  return {
    ...original,
    emitIdentityEvent: (...args: Parameters<typeof original.emitIdentityEvent>): void => {
      identitySignals.events += 1;
      original.emitIdentityEvent(...args);
    },
    recordIdentityMetric: (...args: Parameters<typeof original.recordIdentityMetric>): void => {
      identitySignals.metrics += 1;
      original.recordIdentityMetric(...args);
    },
    withIdentitySpan: (...args: Parameters<typeof original.withIdentitySpan>): Promise<unknown> => {
      identitySignals.spans += 1;
      return original.withIdentitySpan(...args);
    },
  };
});

const PURGE_URL_SENTINEL = 'postgres://tayzu_purge@purge.invalid:5432/tayzu?sslmode=verify-full';
const APP_URL_SENTINEL = 'postgres://tayzu_app@app.invalid:5432/tayzu?sslmode=verify-full';
const AUTH_URL_SENTINEL = 'postgres://tayzu_auth@auth.invalid:5432/tayzu?sslmode=verify-full';

const ENV: Readonly<Record<string, string>> = {
  PURGE_DATABASE_URL: PURGE_URL_SENTINEL,
  DATABASE_URL: APP_URL_SENTINEL,
  AUTH_DATABASE_URL: AUTH_URL_SENTINEL,
  OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
};

/** `runScript`'s flush, stubbed: no SDK starts and nothing is exported. */
const NO_TELEMETRY: Telemetry = {
  async shutdown() {
    // Nothing to flush.
  },
};

async function ownerQuery(statement: string, params: unknown[]): Promise<void> {
  await (await getOwnerPool()).query(statement, params);
}

// ---------------------------------------------------------------------------
// Seeding, through the owner pool (the shapes of `org-purge-resume.int.test.ts`).

type AuthTable = 'organization' | 'member' | 'user' | 'session';

interface SeededTenant {
  readonly tenantId: string;
  readonly rows: readonly { readonly table: AuthTable; readonly id: string }[];
}

/** Every tenant this file seeded: the only ones the wrapped pool lets the job reach. */
const ownTenants = new Set<string>();

/**
 * A tenant with an organization, a user who belongs only to it (with a session), a blueprint
 * and one entity, and a pending marker that is due (`due`) or whose date is in the future.
 */
async function seedTenant(marker: 'due' | 'future'): Promise<SeededTenant> {
  const tenantId = `org-${randomUUID()}`;
  ownTenants.add(tenantId);
  await ownerQuery(
    'insert into auth.organization (id, name, slug, created_at) values ($1, $2, $3, now())',
    [tenantId, 'Org', `slug-${tenantId}`],
  );
  await ownerQuery(
    marker === 'due'
      ? `insert into tenant_deletion_marker (tenant_id, requested_at, purge_after, requested_by)
         values ($1, now() - interval '15 days', now() - interval '1 day', $2)`
      : `insert into tenant_deletion_marker (tenant_id, requested_at, purge_after, requested_by)
         values ($1, now(), now() + interval '10 days', $2)`,
    [tenantId, `actor-${randomUUID()}`],
  );
  const userId = `user-${randomUUID()}`;
  await ownerQuery(
    `insert into auth."user" (id, name, email, email_verified, created_at, updated_at)
     values ($1, 'User', $2, true, now(), now())`,
    [userId, `${userId}@example.test`],
  );
  const memberId = `member-${randomUUID()}`;
  await ownerQuery(
    `insert into auth.member (id, organization_id, user_id, role, created_at)
     values ($1, $2, $3, 'member', now())`,
    [memberId, tenantId, userId],
  );
  const sessionId = `session-${randomUUID()}`;
  await ownerQuery(
    `insert into auth.session (id, expires_at, token, created_at, updated_at, user_id, active_organization_id)
     values ($1, now() + interval '1 day', $2, now(), now(), $3, $4)`,
    [sessionId, randomBytes(24).toString('hex'), userId, tenantId],
  );
  const actorId = `actor-${randomUUID()}`;
  const blueprintId = randomUUID();
  await ownerQuery(
    `insert into catalog_blueprint
       (id, tenant_id, identifier, title, schema, version, created_at, created_by_type,
        created_by_id, updated_at, updated_by_type, updated_by_id)
     values ($1, $2, $3, '"Service"'::jsonb, '{}'::jsonb, 1, now(), 'user', $4,
             now(), 'user', $4)`,
    [blueprintId, tenantId, `service-${randomUUID()}`, actorId],
  );
  await ownerQuery(
    `insert into catalog_entity
       (id, tenant_id, blueprint_id, identifier, title, spec_properties, generation, version,
        created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
     values ($1, $2, $3, $4, $4, '{}'::jsonb, 1, 1, now(), 'user', $5, now(), 'user', $5)`,
    [randomUUID(), tenantId, blueprintId, `entity-${randomUUID()}`, actorId],
  );
  return {
    tenantId,
    rows: [
      { table: 'organization', id: tenantId },
      { table: 'member', id: memberId },
      { table: 'user', id: userId },
      { table: 'session', id: sessionId },
    ],
  };
}

// ---------------------------------------------------------------------------
// Reads, through the owner pool.

async function presentAuthRows(tenant: SeededTenant): Promise<AuthTable[]> {
  const owner = await getOwnerPool();
  const present: AuthTable[] = [];
  for (const { table, id } of tenant.rows) {
    // `table` is one of the fixed `AuthTable` literals.
    const { rows } = await owner.query<{ present: boolean }>(
      `select exists (select 1 from auth."${table}" where id = $1) as present`,
      [id],
    );
    if (rows[0]?.present === true) present.push(table);
  }
  return present;
}

async function catalogCounts(tenantId: string): Promise<{ entities: number; blueprints: number }> {
  const owner = await getOwnerPool();
  const { rows } = await owner.query<{ entities: number; blueprints: number }>(
    `select (select count(*)::int from catalog_entity where tenant_id = $1) as entities,
            (select count(*)::int from catalog_blueprint where tenant_id = $1) as blueprints`,
    [tenantId],
  );
  return rows[0] ?? { entities: -1, blueprints: -1 };
}

interface Marker {
  readonly state: string;
  readonly catalog_purged_at: string | null;
  readonly auth_purged_at: string | null;
}

async function readMarker(tenantId: string): Promise<Marker | undefined> {
  const owner = await getOwnerPool();
  const { rows } = await owner.query<Marker>(
    `select state::text as state,
            catalog_purged_at::text as catalog_purged_at,
            auth_purged_at::text as auth_purged_at
       from tenant_deletion_marker where tenant_id = $1`,
    [tenantId],
  );
  return rows[0];
}

/** The tables of 047 (migration `0020`), 012 (`0024`), 013 (`0025`), 011 (`0027`), 060 (`0028`) and 057 (`0029`), fixed literals. */
const CUSTOMIZATION_TABLES = [
  'catalog_blueprint_layout',
  'catalog_saved_view',
  'catalog_scorecard',
  'catalog_scorecard_group',
  'catalog_rule_result',
  'catalog_rule_result_cursor',
  'catalog_rule_result_walk',
  'catalog_entity_calculation',
  'catalog_calculation_cursor',
  'catalog_timer',
  'catalog_rule_deadline',
  'catalog_rule_deadline_walk',
  'catalog_rule_deadline_cursor',
  'catalog_rule_exception',
  'catalog_blueprint_permissions',
  'catalog_organization_appearance',
] as const;

type CustomizationRows = Record<(typeof CUSTOMIZATION_TABLES)[number], unknown[]>;

/** Every customization row of `tenantId`, in full. */
async function customizationRows(tenantId: string): Promise<CustomizationRows> {
  const owner = await getOwnerPool();
  const found: CustomizationRows = {
    catalog_blueprint_layout: [],
    catalog_saved_view: [],
    catalog_scorecard: [],
    catalog_scorecard_group: [],
    catalog_rule_result: [],
    catalog_rule_result_cursor: [],
    catalog_rule_result_walk: [],
    catalog_entity_calculation: [],
    catalog_calculation_cursor: [],
    catalog_timer: [],
    catalog_rule_deadline: [],
    catalog_rule_deadline_walk: [],
    catalog_rule_deadline_cursor: [],
    catalog_rule_exception: [],
    catalog_blueprint_permissions: [],
    catalog_organization_appearance: [],
  };
  for (const table of CUSTOMIZATION_TABLES) {
    const { rows } = await owner.query<{ row: unknown }>(
      `select to_jsonb(t) as row from ${table} t where tenant_id = $1 order by to_jsonb(t)::text`,
      [tenantId],
    );
    found[table] = rows.map(({ row }) => row);
  }
  return found;
}

/** A display name and a banner. */
async function seedAppearance(tenantId: string): Promise<void> {
  await ownerQuery(
    `insert into catalog_organization_appearance
       (tenant_id, display_name, banner, version, updated_at, updated_by_type, updated_by_id)
     values ($1, 'Acme', '{"text":{"en":"Maintenance"},"level":"info"}'::jsonb, 1, now(), 'user', $2)`,
    [tenantId, `actor-${randomUUID()}`],
  );
}

/** A layout, two views, a scorecard of a group with a result, a deadline and an exception, a calculation, a timer, and the appearance. */
async function seedCustomization(tenantId: string): Promise<void> {
  const actorId = `actor-${randomUUID()}`;
  await ownerQuery(
    `insert into catalog_blueprint_layout
       (tenant_id, blueprint_id, layout, version, updated_at, updated_by_type, updated_by_id)
     select tenant_id, id, '{}'::jsonb, 1, now(), 'user', $2
       from catalog_blueprint where tenant_id = $1`,
    [tenantId, actorId],
  );
  await ownerQuery(
    `insert into catalog_blueprint_permissions
       (tenant_id, blueprint_id, permissions, version, updated_at, updated_by_type, updated_by_id)
     select tenant_id, id, '{}'::jsonb, 1, now(), 'user', $2
       from catalog_blueprint where tenant_id = $1`,
    [tenantId, actorId],
  );
  for (const [ownerType, ownerId] of [
    [null, null],
    ['user', actorId],
  ]) {
    await ownerQuery(
      `insert into catalog_saved_view
         (id, tenant_id, blueprint_id, owner_type, owner_id, name, config, version,
          created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
       select $2, tenant_id, id, $3, $4, 'View', '{}'::jsonb, 1, now(), 'user', $5, now(), 'user', $5
         from catalog_blueprint where tenant_id = $1`,
      [tenantId, randomUUID(), ownerType, ownerId, actorId],
    );
  }
  const groupId = randomUUID();
  await ownerQuery(
    `insert into catalog_scorecard_group
       (id, tenant_id, identifier, definition, version,
        created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
     values ($2, $1, 'readiness', '{}'::jsonb, 1, now(), 'user', $3, now(), 'user', $3)`,
    [tenantId, groupId, actorId],
  );
  const scorecardId = randomUUID();
  await ownerQuery(
    `insert into catalog_scorecard
       (id, tenant_id, blueprint_id, identifier, definition, version, group_id,
        created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
     select $2, tenant_id, id, 'readiness', '{}'::jsonb, 1, $4, now(), 'user', $3, now(), 'user', $3
       from catalog_blueprint where tenant_id = $1`,
    [tenantId, scorecardId, actorId, groupId],
  );
  await ownerQuery(
    `insert into catalog_rule_result (tenant_id, scorecard_id, entity_id, failed, level, basis)
     select tenant_id, $2, id, '{}'::jsonb, 1, 'basis-1'
       from catalog_entity where tenant_id = $1 limit 1`,
    [tenantId, scorecardId],
  );
  await ownerQuery(
    `insert into catalog_rule_result_walk
       (tenant_id, scorecard_id, scorecard_version, blueprint_version, basis)
     values ($1, $2, 1, 1, 'basis-1')`,
    [tenantId, scorecardId],
  );
  await ownerQuery(
    `insert into catalog_rule_result_cursor (tenant_id, last_seq, next_at) values ($1, 1, now())`,
    [tenantId],
  );
  await ownerQuery(
    `insert into catalog_entity_calculation
       (tenant_id, entity_id, entity_version, basis, results, computed_at)
     select tenant_id, id, 1, 'basis-1', '{}'::jsonb, now()
       from catalog_entity where tenant_id = $1 limit 1`,
    [tenantId],
  );
  await ownerQuery(
    `insert into catalog_calculation_cursor (tenant_id, last_seq, passes, next_at)
     values ($1, 1, '{}'::jsonb, now())`,
    [tenantId],
  );
  await ownerQuery(
    `insert into catalog_timer (tenant_id, entity_id, property, ends_at, set_seq)
     select tenant_id, id, 'expiresAt', now(), 1 from catalog_entity where tenant_id = $1 limit 1`,
    [tenantId],
  );
  await ownerQuery(
    `insert into catalog_rule_deadline
       (tenant_id, scorecard_id, entity_id, rule, basis, since, due_at, notice_at, causes, more_causes)
     select tenant_id, $2, id, 'has-owner', 'basis-1', now(), now(), now(), '{1}'::bigint[], false
       from catalog_entity where tenant_id = $1 limit 1`,
    [tenantId, scorecardId],
  );
  await ownerQuery(
    `insert into catalog_rule_deadline_walk
       (tenant_id, scorecard_id, scorecard_version, blueprint_version, basis, is_walking)
     values ($1, $2, 1, 1, 'basis-1', false)`,
    [tenantId, scorecardId],
  );
  await ownerQuery(
    `insert into catalog_rule_deadline_cursor (tenant_id, last_seq, next_at) values ($1, 1, now())`,
    [tenantId],
  );
  await ownerQuery(
    `insert into catalog_rule_exception
       (tenant_id, id, scorecard_id, entity_id, rule, basis, reason, until, state, asked_at,
        asked_by_type, asked_by_id)
     select tenant_id, $2, $3, id, 'has-owner', 'basis-1', 'The team is moving', now(), 'waiting',
            now(), 'user', $4
       from catalog_entity where tenant_id = $1 limit 1`,
    [tenantId, randomUUID(), scorecardId, actorId],
  );
  await seedAppearance(tenantId);
}

async function expectUntouched(tenant: SeededTenant): Promise<void> {
  expect(await presentAuthRows(tenant), 'every auth row stays').toEqual([
    'organization',
    'member',
    'user',
    'session',
  ]);
  expect(await catalogCounts(tenant.tenantId), 'every catalog row stays').toEqual({
    entities: 1,
    blueprints: 1,
  });
  expect(await readMarker(tenant.tenantId), 'the marker is unchanged').toEqual({
    state: 'pending',
    catalog_purged_at: null,
    auth_purged_at: null,
  });
}

// ---------------------------------------------------------------------------
// The shared-database guard (see the header).

type QueryFunction = (...args: unknown[]) => Promise<unknown>;

const EMPTY_RESULT = {
  command: '',
  rowCount: 0,
  oid: 0,
  fields: [],
  rows: [],
} satisfies QueryResult;

function paramsOf(args: readonly unknown[]): readonly unknown[] {
  const [first, second] = args;
  if (Array.isArray(second)) return second as unknown[];
  if (typeof first === 'object' && first !== null && 'values' in first) {
    const { values } = first as { values?: unknown };
    return Array.isArray(values) ? (values as unknown[]) : [];
  }
  return [];
}

/**
 * True when a parameter names a tenant with a due marker that this file did not seed. Asked on
 * the raw `tayzu_purge` pool (whose `purge_due_select` shows exactly the due pending markers), so
 * that the guard itself opens no connection as another role.
 */
async function namesForeignDueTenant(raw: Pool, params: readonly unknown[]): Promise<boolean> {
  for (const value of params) {
    if (typeof value !== 'string' || ownTenants.has(value)) continue;
    const { rows } = await raw.query<{ due: boolean }>(
      'select exists (select 1 from tenant_deletion_marker where tenant_id = $1) as due',
      [value],
    );
    if (rows[0]?.due === true) return true;
  }
  return false;
}

function guardedQuery(raw: Pool, query: QueryFunction, target: object): QueryFunction {
  return async (...args: unknown[]): Promise<unknown> => {
    if (await namesForeignDueTenant(raw, paramsOf(args))) return EMPTY_RESULT;
    return query.apply(target, args);
  };
}

/**
 * `target` as the job sees it: a query naming a foreign due tenant is a no-op, and `end` leaves
 * the shared harness pool open. The lookups go through `raw`, the `tayzu_purge` pool.
 */
function guardedPool(raw: Pool, target: Pool = raw): Pool {
  const guardClient = (client: PoolClient): PoolClient =>
    new Proxy(client, {
      get(target, property): unknown {
        const value: unknown = Reflect.get(target, property, target);
        if (property === 'query') return guardedQuery(raw, value as QueryFunction, target);
        return typeof value === 'function' ? (value as QueryFunction).bind(target) : value;
      },
    });
  return new Proxy(target, {
    get(pool, property): unknown {
      const value: unknown = Reflect.get(pool, property, pool);
      if (property === 'query') return guardedQuery(raw, value as QueryFunction, pool);
      if (property === 'connect') {
        return async (): Promise<PoolClient> => guardClient(await pool.connect());
      }
      if (property === 'end') {
        // The harness pool is shared by the whole file.
        return async (): Promise<void> => undefined;
      }
      return typeof value === 'function' ? (value as QueryFunction).bind(pool) : value;
    },
  });
}

/**
 * Asks `current_user` of every client that ran a query while `spy` was installed, after removing
 * the spy. A client that can no longer be asked (the job ended it) reports `unverifiable`.
 */
async function rolesOfQueriedClients(spy: {
  mock: { contexts: unknown[] };
  mockRestore: () => void;
}): Promise<string[]> {
  const clients = new Set(spy.mock.contexts as pg.Client[]);
  spy.mockRestore();
  const roles: string[] = [];
  for (const client of clients) {
    try {
      const { rows } = await client.query<{ current_user: string }>('select current_user');
      roles.push(rows[0]?.current_user ?? 'unverifiable');
    } catch {
      roles.push('unverifiable');
    }
  }
  return roles;
}

// ---------------------------------------------------------------------------

describe('purge job entry point (task 6.6)', () => {
  let purgePool: Pool;
  let appPool: Pool;
  let authPool: Pool;

  beforeAll(async () => {
    purgePool = (await getPurgeTestDatabase()).pool;
    appPool = (await getTestDatabase()).pool;
    authPool = (await getAuthTestDatabase()).pool;
    await getOwnerPool();
  }, 120_000);

  afterEach(() => {
    vi.restoreAllMocks();
    createPoolMock.mockReset();
  });

  it('runs once as tayzu_purge from PURGE_DATABASE_URL: it lists the due tenants itself, purges the due tenant, leaves a tenant that is not due, opens no listener and no connection as another role', async () => {
    const due = await seedTenant('due');
    const notDue = await seedTenant('future');
    // Warm the guard's own path before the spies, so every client below is one the job used.
    await purgePool.query('select 1');

    createPoolMock.mockImplementation((url: string) => {
      if (url !== PURGE_URL_SENTINEL) {
        throw new Error('the purge job built a pool from a URL other than PURGE_DATABASE_URL');
      }
      return guardedPool(purgePool);
    });
    const listen = vi.spyOn(net.Server.prototype, 'listen');
    const createServer = vi.spyOn(net, 'createServer');
    const queries = vi.spyOn(pg.Client.prototype, 'query');

    await main({ env: ENV, telemetry: NO_TELEMETRY });

    const roles = await rolesOfQueriedClients(queries);
    expect(createPoolMock.mock.calls, 'one pool, built from PURGE_DATABASE_URL only').toEqual([
      [PURGE_URL_SENTINEL],
    ]);
    expect(roles.length, 'the job ran its queries on a database connection').toBeGreaterThan(0);
    expect(new Set(roles), 'every connection the job queried runs as tayzu_purge').toEqual(
      new Set(['tayzu_purge']),
    );
    expect(listen, 'no listener is opened').not.toHaveBeenCalled();
    expect(createServer, 'no server is created').not.toHaveBeenCalled();

    expect(await readMarker(due.tenantId), 'the due tenant is marked purged').toMatchObject({
      state: 'purged',
      catalog_purged_at: expect.any(String) as unknown,
      auth_purged_at: expect.any(String) as unknown,
    });
    expect(await presentAuthRows(due), 'the due tenant has no auth row left').toEqual([]);
    expect(await catalogCounts(due.tenantId), 'the due tenant has no catalog row left').toEqual({
      entities: 0,
      blueprints: 0,
    });

    await expectUntouched(notDue);
  });

  it('runPurge with no tenantIds lists the due tenants itself through the marker policy: the due tenant is purged and the tenant that is not due is not touched', async () => {
    const due = await seedTenant('due');
    const notDue = await seedTenant('future');

    await runPurge({ pool: guardedPool(purgePool), env: ENV, telemetry: NO_TELEMETRY });

    expect(await readMarker(due.tenantId)).toMatchObject({ state: 'purged' });
    expect(await presentAuthRows(due)).toEqual([]);
    expect(await catalogCounts(due.tenantId)).toEqual({ entities: 0, blueprints: 0 });
    await expectUntouched(notDue);
  });

  describe.each([
    { role: 'tayzu_app', why: 'passes assertRuntimeRole' },
    { role: 'tayzu_auth', why: 'holds the auth schema' },
  ] as const)('refuses to start as $role ($why), before deleting anything', ({ role }) => {
    function poolFor(): Pool {
      return role === 'tayzu_app' ? appPool : authPool;
    }

    function expectFixedMessage(error: unknown): string {
      expect(error).toBeInstanceOf(Error);
      const { message } = error as Error;
      expect(message, 'the refusal is about the database role').toMatch(/role/i);
      for (const secret of [
        process.env['DATABASE_URL'] ?? '',
        PURGE_URL_SENTINEL,
        APP_URL_SENTINEL,
        AUTH_URL_SENTINEL,
      ]) {
        expect(secret !== '' && message.includes(secret), 'the message names no URL').toBe(false);
      }
      expect(message, 'the message names no host').not.toMatch(/\.invalid|localhost|postgres:\/\//);
      return message;
    }

    it(`runPurge rejects with a fixed message as ${role}, and the due tenant keeps every row`, async () => {
      const due = await seedTenant('due');

      const error: unknown = await runPurge({
        pool: guardedPool(purgePool, poolFor()),
        tenantIds: [due.tenantId],
        env: ENV,
        telemetry: NO_TELEMETRY,
      }).then(
        () => undefined,
        (reason: unknown) => reason,
      );

      expect(error, 'runPurge refuses to run').toBeDefined();
      expect(expectFixedMessage(error)).toBe(
        'script database role is not one of its declared roles',
      );
      await expectUntouched(due);
    });

    it(`main refuses to start as ${role}, and the due tenant keeps every row`, async () => {
      const due = await seedTenant('due');
      createPoolMock.mockImplementation(() => guardedPool(purgePool, poolFor()));

      const error: unknown = await main({ env: ENV, telemetry: NO_TELEMETRY }).then(
        () => undefined,
        (reason: unknown) => reason,
      );

      expect(error, 'the job refuses to start').toBeDefined();
      expectFixedMessage(error);
      await expectUntouched(due);
    });
  });
});

// ---------------------------------------------------------------------------
// Resolved decision Q178: the telemetry guard.

const TELEMETRY_DISABLED_MESSAGE = 'purge-job refuses to run with TAYZU_TELEMETRY_DISABLED=true.';
const NO_ENDPOINT_MESSAGE = 'purge-job requires an OTLP endpoint (OTEL_EXPORTER_OTLP_ENDPOINT).';

/** `ENV` under `NODE_ENV=test` (which the guard ignores), with `changes` applied. */
function guardEnv(
  changes: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...ENV, NODE_ENV: 'test' };
  for (const [name, value] of Object.entries(changes)) {
    if (value === undefined) {
      Reflect.deleteProperty(env, name);
    } else {
      env[name] = value;
    }
  }
  return env;
}

/** `pool` with every `query` and `connect` counted. */
function countingPool(pool: Pool, onUse: () => void): Pool {
  return new Proxy(pool, {
    get(target, property): unknown {
      if (property === 'query' || property === 'connect') onUse();
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? (value as QueryFunction).bind(target) : value;
    },
  });
}

/**
 * 047 task 4.5, spec `org-deletion-and-data-retention`, "The purge covers the
 * customization tables". The appearance has no foreign key to a blueprint, so a
 * tenant with an appearance and no blueprint is a case of its own.
 */
describe('The purge covers the customization tables (047 task 4.5)', () => {
  const NOTHING: CustomizationRows = {
    catalog_blueprint_layout: [],
    catalog_saved_view: [],
    catalog_scorecard: [],
    catalog_scorecard_group: [],
    catalog_rule_result: [],
    catalog_rule_result_cursor: [],
    catalog_rule_result_walk: [],
    catalog_entity_calculation: [],
    catalog_calculation_cursor: [],
    catalog_timer: [],
    catalog_rule_deadline: [],
    catalog_rule_deadline_walk: [],
    catalog_rule_deadline_cursor: [],
    catalog_rule_exception: [],
    catalog_blueprint_permissions: [],
    catalog_organization_appearance: [],
  };

  /** Names the tenants, so it does not also purge the due ones that other test files left. */
  async function purge(...tenantIds: string[]): Promise<void> {
    const pool = (await getPurgeTestDatabase()).pool;
    await runPurge({ pool: guardedPool(pool), tenantIds, env: ENV, telemetry: NO_TELEMETRY });
  }

  it('Nothing is left after a purge', async () => {
    const { tenantId } = await seedTenant('due');
    await seedCustomization(tenantId);
    const before = await customizationRows(tenantId);
    expect(before.catalog_blueprint_layout).toHaveLength(1);
    expect(before.catalog_saved_view, 'a shared and a personal view').toHaveLength(2);
    expect(before.catalog_scorecard).toHaveLength(1);
    expect(before.catalog_scorecard_group).toHaveLength(1);
    expect(before.catalog_rule_result).toHaveLength(1);
    expect(before.catalog_rule_result_cursor).toHaveLength(1);
    expect(before.catalog_rule_result_walk).toHaveLength(1);
    expect(before.catalog_entity_calculation).toHaveLength(1);
    expect(before.catalog_calculation_cursor).toHaveLength(1);
    expect(before.catalog_timer).toHaveLength(1);
    expect(before.catalog_rule_deadline).toHaveLength(1);
    expect(before.catalog_rule_deadline_walk).toHaveLength(1);
    expect(before.catalog_rule_deadline_cursor).toHaveLength(1);
    expect(before.catalog_rule_exception).toHaveLength(1);
    expect(before.catalog_blueprint_permissions).toHaveLength(1);
    expect(before.catalog_organization_appearance).toHaveLength(1);

    await purge(tenantId);

    expect(await readMarker(tenantId)).toMatchObject({ state: 'purged' });
    expect(await customizationRows(tenantId)).toEqual(NOTHING);
  });

  it('Nothing is left after a purge of a tenant with an appearance and no blueprint', async () => {
    const { tenantId } = await seedTenant('due');
    await ownerQuery('delete from catalog_entity where tenant_id = $1', [tenantId]);
    await ownerQuery('delete from catalog_blueprint where tenant_id = $1', [tenantId]);
    await seedAppearance(tenantId);
    expect((await customizationRows(tenantId)).catalog_organization_appearance).toHaveLength(1);

    await purge(tenantId);

    expect(await readMarker(tenantId)).toMatchObject({ state: 'purged' });
    expect(await customizationRows(tenantId)).toEqual(NOTHING);
  });

  it('Another tenant is untouched', async () => {
    const due = await seedTenant('due');
    const future = await seedTenant('future');
    const unmarked = await seedTenant('future');
    await ownerQuery('delete from tenant_deletion_marker where tenant_id = $1', [
      unmarked.tenantId,
    ]);
    for (const { tenantId } of [due, future, unmarked]) await seedCustomization(tenantId);
    const before = {
      future: await customizationRows(future.tenantId),
      unmarked: await customizationRows(unmarked.tenantId),
    };

    await purge(due.tenantId, future.tenantId, unmarked.tenantId);

    expect(await readMarker(due.tenantId)).toMatchObject({ state: 'purged' });
    expect(await customizationRows(future.tenantId), 'a tenant that is not due').toEqual(
      before.future,
    );
    expect(await customizationRows(unmarked.tenantId), 'a tenant with no marker').toEqual(
      before.unmarked,
    );
  });
});

describe('Q178: the purge job refuses to run without telemetry', () => {
  let purgePool: Pool;

  beforeAll(async () => {
    purgePool = (await getPurgeTestDatabase()).pool;
    await getOwnerPool();
  }, 120_000);

  afterEach(() => {
    vi.restoreAllMocks();
    createPoolMock.mockReset();
  });

  /** `runScript`'s flush, counted: a refused start starts no telemetry, so it flushes none. */
  function countedTelemetry(): { readonly telemetry: Telemetry; readonly shutdowns: () => number } {
    let shutdowns = 0;
    return {
      telemetry: {
        async shutdown() {
          shutdowns += 1;
        },
      },
      shutdowns: () => shutdowns,
    };
  }

  function expectRefusal(error: unknown, message: string): void {
    expect(error, 'main refuses to run').toBeInstanceOf(FixedMessageError);
    expect((error as Error).message, 'the fixed message').toBe(message);
  }

  describe.each([
    {
      start: 'TAYZU_TELEMETRY_DISABLED=true, even with an endpoint set and NODE_ENV=test',
      env: () => guardEnv({ TAYZU_TELEMETRY_DISABLED: 'true' }),
      message: TELEMETRY_DISABLED_MESSAGE,
    },
    {
      start: 'no OTLP endpoint variable set, with NODE_ENV=test',
      env: () => guardEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: undefined }),
      message: NO_ENDPOINT_MESSAGE,
    },
    {
      start: 'an empty OTLP endpoint value',
      env: () => guardEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: '' }),
      message: NO_ENDPOINT_MESSAGE,
    },
  ])('a start with $start', ({ env, message }) => {
    it('main rejects with the fixed message before building a pool: the due tenant keeps every row and its marker, and no purge event, metric, span or flush happens', async () => {
      const due = await seedTenant('due');
      createPoolMock.mockImplementation(() => guardedPool(purgePool));
      const signalsBefore = { ...identitySignals };
      const { telemetry, shutdowns } = countedTelemetry();

      const error: unknown = await main({ env: env(), telemetry }).then(
        () => undefined,
        (reason: unknown) => reason,
      );

      expectRefusal(error, message);
      expect(createPoolMock, 'no pool is built').not.toHaveBeenCalled();
      expect({ ...identitySignals }, 'no event, metric or span').toEqual(signalsBefore);
      expect(shutdowns(), 'no telemetry was started, so none is flushed').toBe(0);
      await expectUntouched(due);
    });

    it('main given a pool rejects with the fixed message before any query on it, and the due tenant keeps every row and its marker', async () => {
      const due = await seedTenant('due');
      let uses = 0;
      const pool = countingPool(guardedPool(purgePool), () => {
        uses += 1;
      });
      const signalsBefore = { ...identitySignals };
      const { telemetry, shutdowns } = countedTelemetry();

      const error: unknown = await main({ env: env(), pool, telemetry }).then(
        () => undefined,
        (reason: unknown) => reason,
      );

      expectRefusal(error, message);
      expect(uses, 'no database work').toBe(0);
      expect(createPoolMock, 'no pool is built').not.toHaveBeenCalled();
      expect({ ...identitySignals }, 'no event, metric or span').toEqual(signalsBefore);
      expect(shutdowns(), 'no telemetry was started, so none is flushed').toBe(0);
      await expectUntouched(due);
    });
  });

  /**
   * `main` has no tenant scope, so a pass would list every due tenant of the shared database
   * (this file's refusal tests leave theirs due on purpose). The start is let through or refused
   * before any database work, so a pool that fails its first use with `sentinel` tells the two
   * apart without running a pass: a refusal is a `FixedMessageError` and reaches no query.
   */
  function sentinelPool(sentinel: Error): { readonly pool: Pool; readonly reached: string[] } {
    const reached: string[] = [];
    const pool = {
      query: (statement: unknown): Promise<never> => {
        reached.push(typeof statement === 'string' ? statement : 'a non-text query');
        return Promise.reject(sentinel);
      },
      connect: (): Promise<never> => {
        reached.push('connect');
        return Promise.reject(sentinel);
      },
      end: (): Promise<void> => Promise.resolve(),
    };
    return { pool: pool as unknown as Pool, reached };
  }

  it('accepts a start with only a per-signal endpoint set (the guard shares the endpoint list of src/telemetry.ts)', async () => {
    const sentinel = new Error('the accepted start reached the database');
    const { pool, reached } = sentinelPool(sentinel);
    const signalsBefore = { ...identitySignals };
    const { telemetry, shutdowns } = countedTelemetry();

    const error: unknown = await main({
      env: guardEnv({
        OTEL_EXPORTER_OTLP_ENDPOINT: undefined,
        OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'http://127.0.0.1:4318/v1/logs',
      }),
      pool,
      telemetry,
    }).then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error, 'the guard let the start through to the database').toBe(sentinel);
    expect(error, 'not a refusal of the guard').not.toBeInstanceOf(FixedMessageError);
    expect(reached, "the start reached runScript's role check, its first query").toEqual([
      'SELECT current_user',
    ]);
    expect(createPoolMock, 'the given pool is used, none is built').not.toHaveBeenCalled();
    expect({ ...identitySignals }, 'no purge pass ran').toEqual(signalsBefore);
    expect(shutdowns(), 'the final flush ran once').toBe(1);
  });
});

/**
 * 004 task 2.3, spec `org-deletion-and-data-retention`, "The data of integrations expires and is
 * purged": the purge deletes the integrations of the organization, their runs, their records of
 * entities and the stored events of their installations. 006 task 2.3 adds its workflows, versions,
 * triggers, runs, cursor and secrets.
 */
describe.each([
  {
    what: 'integrations (004 task 2.3)',
    seed: seedIntegration,
    counts: { ...SEEDED_INTEGRATION_ROWS, integration_entity: 1 },
    read: (tenantId: string) =>
      INTEGRATION_TABLES.map(async (table) => [table, await integrationRows(table, tenantId)]),
  },
  {
    what: 'workflows (006 task 2.3)',
    seed: seedWorkflow,
    counts: SEEDED_WORKFLOW_ROWS,
    read: (tenantId: string) =>
      WORKFLOW_TABLES.map(async (table) => [table, await workflowRows(table, tenantId)]),
  },
])('The purge covers the $what', ({ seed, counts, read }) => {
  const allRows = async (tenantId: string): Promise<Record<string, unknown[]>> =>
    Object.fromEntries(await Promise.all(read(tenantId))) as Record<string, unknown[]>;

  it('The purge of an organization', async () => {
    const due = await seedTenant('due');
    const future = await seedTenant('future');
    const unmarked = await seedTenant('future');
    await ownerQuery('delete from tenant_deletion_marker where tenant_id = $1', [
      unmarked.tenantId,
    ]);
    for (const { tenantId } of [due, future, unmarked]) {
      await seed(tenantId);
      const seeded = await allRows(tenantId);
      expect(
        Object.fromEntries(Object.entries(seeded).map(([table, rows]) => [table, rows.length])),
      ).toEqual(counts);
    }
    const before = {
      future: await allRows(future.tenantId),
      unmarked: await allRows(unmarked.tenantId),
    };

    await runPurge({
      pool: guardedPool((await getPurgeTestDatabase()).pool),
      tenantIds: [due.tenantId, future.tenantId, unmarked.tenantId],
      env: ENV,
      telemetry: NO_TELEMETRY,
    });

    expect(await readMarker(due.tenantId)).toMatchObject({ state: 'purged' });
    expect(await allRows(due.tenantId), 'no row of them is left').toEqual(
      Object.fromEntries(Object.keys(counts).map((table) => [table, []])),
    );
    expect(await allRows(future.tenantId), 'a tenant that is not due').toEqual(before.future);
    expect(await allRows(unmarked.tenantId), 'a tenant with no marker').toEqual(before.unmarked);
  });
});
