/**
 * Integration test for task 6.1 of 045-org-deletion-and-data-retention: purge
 * step 1, the catalog data (design D2 step 1, Resolved decisions Q158 and Q161),
 * run as `tayzu_purge` under migration `0013`'s policies. It covers the catalog
 * side of the spec scenario "Purge removes tenant data after the window":
 *
 * > - **GIVEN** `t1`'s purge date has passed
 * > - **WHEN** the purge job runs
 * > - **THEN** `t1`'s catalog entities, blueprints, relations, change events,
 * >   credential revocation rows, invitations, API keys, members and
 * >   organization row are gone
 *
 * (the invitations, API keys, members, organization row and the audit event of
 * the scenario's AND clause are step 2, tasks 6.2 and 6.3).
 *
 * Expected production API (the module the purge script is made of, task 6.6's
 * entry point imports it):
 *
 * ```ts
 * // apps/api/scripts/purge-job.ts
 * export type CatalogPurgeTable =
 *   | 'catalog_entity_relation' | 'catalog_entity' | 'catalog_relation_definition'
 *   | 'catalog_blueprint' | 'catalog_change_event' | 'catalog_tenant_sequence'
 *   | 'machine_credential_revocation'
 *   | 'catalog_blueprint_layout' | 'catalog_saved_view' | 'catalog_organization_appearance'
 *   | 'catalog_scorecard' | 'catalog_scorecard_group'
 *   | 'catalog_rule_result' | 'catalog_rule_result_cursor' | 'catalog_rule_result_walk'
 *   | 'catalog_entity_calculation' | 'catalog_calculation_cursor' | 'catalog_timer'
 *   | 'catalog_rule_deadline' | 'catalog_rule_deadline_walk' | 'catalog_rule_deadline_cursor'
 *   | 'catalog_rule_exception' | 'catalog_blueprint_permissions' | 'audit_event'
 *   | 'integration_event' | 'integration_entity' | 'integration_run' | 'integration'
 *   | 'workflow_node_log' | 'workflow_response' | 'workflow_node_run' | 'workflow_run' | 'workflow_trigger' | 'workflow_version' | 'workflow'
 *   | 'workflow_event_cursor' | 'workflow_secret';
 * export interface PurgeCatalogOptions {
 *   // Failure seam (design "Failure seams ... after step 1"): awaited after the
 *   // tenant's rows of `table` are deleted; a throw interrupts the step.
 *   readonly afterTableDeleted?: (table: CatalogPurgeTable) => void | Promise<void>;
 * }
 * export interface CatalogPurgeResult {
 *   // `tayzu.identity.org_deletion.entities_removed`: entities this run removed.
 *   readonly entitiesRemoved: number;
 * }
 * export function purgeCatalogStep(
 *   pool: Pool, // a `tayzu_purge` pool
 *   tenantId: string,
 *   options?: PurgeCatalogOptions,
 * ): Promise<CatalogPurgeResult>;
 * ```
 *
 * Step 1 deletes the tenant's rows of the eleven catalog tables, of the four of
 * the integrations (004 task 2.3, design D10) and of the eight of the workflows (006 task 2.3, 055 task 2.1) in an order that respects the
 * `RESTRICT` foreign keys and `0021`'s policies, records `catalog_purged_at` on the
 * pending marker (and nothing else: `auth_purged_at` and `state = 'purged'` are
 * step 2's, Q161), is a no-op once recorded, and resumes after an interruption.
 *
 * Seeding goes through `tayzu_app` (the request role, under `app.tenant_id`)
 * and the markers through the owner pool, which alone can write a
 * `requested_at` in the past (a due marker). Reads go through the owner pool.
 * Every id is random per run; markers of other test files may be due in the
 * shared database, so every assertion is scoped to this file's tenant ids.
 */
import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

import {
  getOwnerPool,
  getPurgeTestDatabase,
  getTestDatabase,
} from '../../../packages/db/src/harness.js';
import { purgeCatalogStep } from '../scripts/purge-job.js';
import {
  INTEGRATION_TABLES,
  integrationRows,
  SEEDED_INTEGRATION_ROWS,
  seedIntegration,
  type IntegrationTable,
} from './__fixtures__/integration-rows.js';
import {
  SEEDED_WORKFLOW_ROWS,
  seedWorkflow,
  WORKFLOW_TABLES,
} from './__fixtures__/workflow-rows.js';

/**
 * The seven tenant tables of `0013`, the three of `0020` (047), the one of `0024` (012), the four of `0025` (013), the two of `0027` (011), the one of `0028` (060), the four of `0029` (057),
 * the four of `0021` (004), whose events belong to a tenant through its installation, and the seven of `0022` (006).
 */
const TENANT_TABLES = [
  'catalog_blueprint',
  'catalog_relation_definition',
  'catalog_entity',
  'catalog_entity_relation',
  'catalog_change_event',
  'catalog_tenant_sequence',
  'machine_credential_revocation',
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
  'audit_event',
  'catalog_organization_appearance',
  ...INTEGRATION_TABLES,
  ...WORKFLOW_TABLES,
] as const;

type TenantTable = (typeof TENANT_TABLES)[number];

/** Rows `seedTenantData` writes in each table. */
const SEEDED: Record<TenantTable, number> = {
  catalog_blueprint: 2,
  catalog_relation_definition: 1,
  catalog_entity: 3,
  catalog_entity_relation: 2,
  catalog_change_event: 3,
  catalog_tenant_sequence: 1,
  machine_credential_revocation: 2,
  catalog_blueprint_layout: 1,
  catalog_saved_view: 2,
  catalog_scorecard: 1,
  catalog_scorecard_group: 1,
  catalog_rule_result: 1,
  catalog_rule_result_cursor: 1,
  catalog_rule_result_walk: 1,
  catalog_entity_calculation: 1,
  catalog_calculation_cursor: 1,
  catalog_timer: 1,
  catalog_rule_deadline: 1,
  catalog_rule_deadline_walk: 1,
  catalog_rule_deadline_cursor: 1,
  catalog_rule_exception: 1,
  catalog_blueprint_permissions: 1,
  audit_event: 1,
  catalog_organization_appearance: 1,
  ...SEEDED_INTEGRATION_ROWS,
  integration_entity: 3,
  ...SEEDED_WORKFLOW_ROWS,
};

/**
 * The `RESTRICT` foreign keys of the schema, as `[referencing, referenced]`:
 * the referencing table's rows must be deleted before the referenced table's. The workflows,
 * the results and the scorecards of a group would go by a cascade, except a version in use, and no
 * row may depend on one.
 */
const RESTRICT_EDGES: readonly (readonly [TenantTable, TenantTable])[] = [
  ['catalog_entity_relation', 'catalog_entity'],
  ['catalog_entity_relation', 'catalog_relation_definition'],
  ['catalog_entity', 'catalog_blueprint'],
  ['catalog_relation_definition', 'catalog_blueprint'],
  ['catalog_rule_result', 'catalog_entity'],
  ['catalog_rule_result', 'catalog_scorecard'],
  ['catalog_rule_result_walk', 'catalog_scorecard'],
  ['catalog_entity_calculation', 'catalog_entity'],
  ['catalog_timer', 'catalog_entity'],
  ['catalog_rule_deadline', 'catalog_entity'],
  ['catalog_rule_deadline', 'catalog_scorecard'],
  ['catalog_rule_deadline_walk', 'catalog_scorecard'],
  ['catalog_rule_exception', 'catalog_entity'],
  ['catalog_rule_exception', 'catalog_scorecard'],
  ['catalog_scorecard', 'catalog_scorecard_group'],
  ['workflow_node_log', 'workflow_node_run'],
  ['workflow_response', 'workflow_node_run'],
  ['workflow_node_run', 'workflow_run'],
  ['workflow_run', 'workflow_version'],
  ['workflow_trigger', 'workflow'],
  ['workflow_version', 'workflow'],
];

/**
 * The order of the integrations (004 design D10), as `[first, second]`. `0021` lets the purge see
 * an event only while its integration exists. The others would go by a cascade, and no row may
 * depend on one.
 */
const INTEGRATION_EDGES: readonly (readonly [TenantTable, TenantTable])[] = [
  ['integration_event', 'integration'],
  ['integration_entity', 'integration'],
  ['integration_run', 'integration'],
  ['integration', 'catalog_entity'],
];

function newTenantId(): string {
  return `tenant-${randomUUID()}`;
}

async function purgePool(): Promise<Pool> {
  return (await getPurgeTestDatabase()).pool;
}

/**
 * Seeds every catalog table through `tayzu_app`, and then the integration and the workflow. Two blueprints, with a
 * relation definition from the first to the second, so that both the
 * definition's and the entity relations' `RESTRICT` targets are exercised.
 */
async function seedTenantData(tenantId: string): Promise<void> {
  const app = (await getTestDatabase()).pool;
  const actorId = `actor-${randomUUID()}`;
  const serviceId = randomUUID();
  const teamId = randomUUID();
  const definitionId = randomUUID();
  const [apiId, workerId, ownersId] = [randomUUID(), randomUUID(), randomUUID()];
  const client = await app.connect();
  try {
    await client.query('begin');
    await client.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
    for (const [id, identifier] of [
      [serviceId, 'service'],
      [teamId, 'team'],
    ] as const) {
      await client.query(
        `insert into catalog_blueprint
           (id, tenant_id, identifier, title, schema, version, created_at, created_by_type,
            created_by_id, updated_at, updated_by_type, updated_by_id)
         values ($1, $2, $3, to_jsonb($3::text), '{}'::jsonb, 1, now(), 'user', $4,
                 now(), 'user', $4)`,
        [id, tenantId, identifier, actorId],
      );
    }
    await client.query(
      `insert into catalog_relation_definition
         (id, tenant_id, source_blueprint_id, identifier, title, target_blueprint_id, many, required)
       values ($1, $2, $3, 'owned_by', '"Owned by"'::jsonb, $4, false, false)`,
      [definitionId, tenantId, serviceId, teamId],
    );
    for (const [id, blueprintId, identifier] of [
      [apiId, serviceId, 'api'],
      [workerId, serviceId, 'worker'],
      [ownersId, teamId, 'owners'],
    ] as const) {
      await client.query(
        `insert into catalog_entity
           (id, tenant_id, blueprint_id, identifier, title, spec_properties, generation, version,
            created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
         values ($1, $2, $3, $4, $4, '{}'::jsonb, 1, 1, now(), 'user', $5, now(), 'user', $5)`,
        [id, tenantId, blueprintId, identifier, actorId],
      );
    }
    for (const sourceId of [apiId, workerId]) {
      await client.query(
        `insert into catalog_entity_relation
           (tenant_id, source_entity_id, relation_definition_id, scope, target_entity_id, position)
         values ($1, $2, $3, 'spec', $4, 0)`,
        [tenantId, sourceId, definitionId, ownersId],
      );
    }
    for (const seq of [1, 2, 3]) {
      await client.query(
        `insert into catalog_change_event
           (tenant_id, seq, occurred_at, actor_type, actor_id, action, resource_kind,
            blueprint_identifier, resource_identifier, version, changed_fields, snapshot)
         values ($1, $2, now(), 'user', $3, 'created', 'entity', 'service', 'api', 1,
                 '{}'::text[], '{}'::jsonb)`,
        [tenantId, seq, actorId],
      );
    }
    await client.query(
      `insert into audit_event
         (tenant_id, seq, occurred_at, actor_type, actor_id, action, resource_kind, resource_id,
          changed_fields)
       values ($1, 4, now(), 'user', $2, 'updated', 'workflow', 'deploy', '{}'::text[])`,
      [tenantId, actorId],
    );
    await client.query('insert into catalog_tenant_sequence (tenant_id, last_seq) values ($1, 4)', [
      tenantId,
    ]);
    for (const credentialId of [randomUUID(), randomUUID()]) {
      await client.query(
        `insert into machine_credential_revocation (credential_id, revoked_at, tenant_id)
         values ($1, now(), $2)`,
        [credentialId, tenantId],
      );
    }
    await client.query(
      `insert into catalog_blueprint_layout
         (tenant_id, blueprint_id, layout, version, updated_at, updated_by_type, updated_by_id)
       values ($1, $2, '{}'::jsonb, 1, now(), 'user', $3)`,
      [tenantId, serviceId, actorId],
    );
    await client.query(
      `insert into catalog_blueprint_permissions
         (tenant_id, blueprint_id, permissions, version, updated_at, updated_by_type, updated_by_id)
       values ($1, $2, '{}'::jsonb, 1, now(), 'user', $3)`,
      [tenantId, serviceId, actorId],
    );
    // A shared view (no owner) and a personal one.
    for (const [ownerType, ownerId] of [
      [null, null],
      ['user', actorId],
    ]) {
      await client.query(
        `insert into catalog_saved_view
           (id, tenant_id, blueprint_id, owner_type, owner_id, name, config, version,
            created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
         values ($1, $2, $3, $4, $5, 'View', '{}'::jsonb, 1, now(), 'user', $6, now(), 'user', $6)`,
        [randomUUID(), tenantId, serviceId, ownerType, ownerId, actorId],
      );
    }
    const groupId = randomUUID();
    await client.query(
      `insert into catalog_scorecard_group
         (id, tenant_id, identifier, definition, version,
          created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
       values ($1, $2, 'readiness', '{}'::jsonb, 1, now(), 'user', $3, now(), 'user', $3)`,
      [groupId, tenantId, actorId],
    );
    const scorecardId = randomUUID();
    await client.query(
      `insert into catalog_scorecard
         (id, tenant_id, blueprint_id, identifier, definition, version, group_id,
          created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
       values ($1, $2, $3, 'readiness', '{}'::jsonb, 1, $5, now(), 'user', $4, now(), 'user', $4)`,
      [scorecardId, tenantId, serviceId, actorId, groupId],
    );
    await client.query(
      `insert into catalog_rule_result (tenant_id, scorecard_id, entity_id, failed, level, basis)
       values ($1, $2, $3, '{}'::jsonb, 1, 'basis-1')`,
      [tenantId, scorecardId, apiId],
    );
    await client.query(
      `insert into catalog_rule_result_walk
         (tenant_id, scorecard_id, scorecard_version, blueprint_version, basis)
       values ($1, $2, 1, 1, 'basis-1')`,
      [tenantId, scorecardId],
    );
    await client.query(
      `insert into catalog_rule_result_cursor (tenant_id, last_seq, next_at) values ($1, 1, now())`,
      [tenantId],
    );
    await client.query(
      `insert into catalog_entity_calculation
         (tenant_id, entity_id, entity_version, basis, results, computed_at)
       values ($1, $2, 1, 'basis-1', '{}'::jsonb, now())`,
      [tenantId, apiId],
    );
    await client.query(
      `insert into catalog_calculation_cursor (tenant_id, last_seq, passes, next_at)
       values ($1, 1, '{}'::jsonb, now())`,
      [tenantId],
    );
    await client.query(
      `insert into catalog_timer (tenant_id, entity_id, property, ends_at, set_seq)
       values ($1, $2, 'expiresAt', now(), 1)`,
      [tenantId, apiId],
    );
    await client.query(
      `insert into catalog_rule_deadline
         (tenant_id, scorecard_id, entity_id, rule, basis, since, due_at, notice_at, causes,
          more_causes)
       values ($1, $2, $3, 'has-owner', 'basis-1', now(), now(), now(), '{1}'::bigint[], false)`,
      [tenantId, scorecardId, apiId],
    );
    await client.query(
      `insert into catalog_rule_deadline_walk
         (tenant_id, scorecard_id, scorecard_version, blueprint_version, basis, is_walking)
       values ($1, $2, 1, 1, 'basis-1', false)`,
      [tenantId, scorecardId],
    );
    await client.query(
      `insert into catalog_rule_deadline_cursor (tenant_id, last_seq, next_at)
       values ($1, 1, now())`,
      [tenantId],
    );
    await client.query(
      `insert into catalog_rule_exception
         (tenant_id, id, scorecard_id, entity_id, rule, basis, reason, until, state, asked_at,
          asked_by_type, asked_by_id)
       values ($1, $2, $3, $4, 'has-owner', 'basis-1', 'The team is moving', now(), 'waiting', now(),
               'user', $5)`,
      [tenantId, randomUUID(), scorecardId, apiId, actorId],
    );
    await client.query(
      `insert into catalog_organization_appearance
         (tenant_id, display_name, version, updated_at, updated_by_type, updated_by_id)
       values ($1, 'Acme', 1, now(), 'user', $2)`,
      [tenantId, actorId],
    );
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
  await seedIntegration(tenantId);
  await seedWorkflow(tenantId);
}

/**
 * Writes a pending marker through the owner pool: due (`requested_at` fifteen
 * days ago, so `purge_after = requested_at + 14 days` has passed) or not due
 * (requested now, purge date fourteen days ahead).
 */
async function seedMarker(tenantId: string, due: boolean): Promise<void> {
  const owner = await getOwnerPool();
  await owner.query(
    `insert into tenant_deletion_marker (tenant_id, requested_at, purge_after, requested_by)
     values ($1,
             now() - make_interval(days => $2::int),
             now() - make_interval(days => $2::int) + make_interval(days => 14),
             $3)`,
    [tenantId, due ? 15 : 0, `actor-${randomUUID()}`],
  );
}

/** A due tenant and a not-due tenant, both with rows in every tenant table. */
async function seedTenants(): Promise<{ due: string; notDue: string }> {
  const due = newTenantId();
  const notDue = newTenantId();
  await seedTenantData(due);
  await seedTenantData(notDue);
  await seedMarker(due, true);
  await seedMarker(notDue, false);
  return { due, notDue };
}

function isIntegrationTable(table: TenantTable): table is IntegrationTable {
  return (INTEGRATION_TABLES as readonly string[]).includes(table);
}

async function ownerCount(table: TenantTable, tenantId: string): Promise<number> {
  if (isIntegrationTable(table)) return (await integrationRows(table, tenantId)).length;
  const owner = await getOwnerPool();
  // `table` is one of the fixed `TENANT_TABLES` literals.
  const { rows } = await owner.query<{ count: number }>(
    `select count(*)::int as count from ${table} where tenant_id = $1`,
    [tenantId],
  );
  return rows[0]?.count ?? -1;
}

async function expectAllRowsGone(tenantId: string, label: string): Promise<void> {
  for (const table of TENANT_TABLES) {
    expect(await ownerCount(table, tenantId), `${label}: ${table} rows gone`).toBe(0);
  }
}

async function expectSeededRowsIntact(tenantId: string, label: string): Promise<void> {
  for (const table of TENANT_TABLES) {
    expect(await ownerCount(table, tenantId), `${label}: ${table} rows intact`).toBe(SEEDED[table]);
  }
}

interface MarkerRow {
  readonly state: string;
  /** Text form, so two reads compare at full microsecond precision. */
  readonly catalog_purged_at: string | null;
  readonly catalog_purged_recently: boolean | null;
  readonly auth_purged_at: string | null;
}

/** Every marker of `tenantId`, read through the owner pool. */
async function ownerMarkers(tenantId: string): Promise<MarkerRow[]> {
  const owner = await getOwnerPool();
  const { rows } = await owner.query<MarkerRow>(
    `select state::text as state,
            catalog_purged_at::text as catalog_purged_at,
            catalog_purged_at > now() - interval '5 minutes' as catalog_purged_recently,
            auth_purged_at::text as auth_purged_at
       from tenant_deletion_marker where tenant_id = $1`,
    [tenantId],
  );
  return rows;
}

/** The marker of `tenantId` after step 1: still pending, step 1 recorded by this run. */
async function expectCatalogStepRecorded(tenantId: string): Promise<string> {
  const markers = await ownerMarkers(tenantId);
  expect(markers).toHaveLength(1);
  const [marker] = markers;
  expect(marker).toMatchObject({
    state: 'pending',
    catalog_purged_recently: true,
    auth_purged_at: null,
  });
  expect(marker?.catalog_purged_at).not.toBeNull();
  return marker?.catalog_purged_at ?? '';
}

async function expectCatalogStepNotRecorded(tenantId: string): Promise<void> {
  expect(await ownerMarkers(tenantId)).toEqual([
    {
      state: 'pending',
      catalog_purged_at: null,
      catalog_purged_recently: null,
      auth_purged_at: null,
    },
  ]);
}

class SeamFailure extends Error {
  constructor() {
    super('failure seam: step 1 interrupted');
    this.name = 'SeamFailure';
  }
}

describe('Purge removes tenant data after the window (catalog side, step 1)', () => {
  it("deletes every catalog row of the due tenant and records catalog_purged_at, leaving a not-due tenant's rows", async () => {
    const { due, notDue } = await seedTenants();
    await expectSeededRowsIntact(due, 'due tenant before the purge');

    await purgeCatalogStep(await purgePool(), due);

    await expectAllRowsGone(due, 'due tenant');
    await expectCatalogStepRecorded(due);

    await expectSeededRowsIntact(notDue, 'not-due tenant');
    await expectCatalogStepNotRecorded(notDue);
  });

  it('reports the count of removed entities (entities_removed)', async () => {
    const { due } = await seedTenants();

    const result = await purgeCatalogStep(await purgePool(), due);

    expect(result.entitiesRemoved).toBe(SEEDED.catalog_entity);
  });

  it('deletes the tables in an order that respects the RESTRICT foreign keys', async () => {
    const { due } = await seedTenants();
    const order: string[] = [];

    await purgeCatalogStep(await purgePool(), due, {
      afterTableDeleted: (table: string) => {
        order.push(table);
      },
    });

    expect([...order].sort()).toEqual([...TENANT_TABLES].sort());
    for (const [referencing, referenced] of RESTRICT_EDGES) {
      expect(
        order.indexOf(referencing),
        `${referencing} is deleted before ${referenced}`,
      ).toBeLessThan(order.indexOf(referenced));
    }
    await expectAllRowsGone(due, 'due tenant');
  });

  it('deletes the events, the entity records and the runs before the integration, and all of them before the entities', async () => {
    const { due } = await seedTenants();
    const order: string[] = [];

    await purgeCatalogStep(await purgePool(), due, {
      afterTableDeleted: (table: string) => {
        order.push(table);
      },
    });

    expect(order).toEqual(expect.arrayContaining([...INTEGRATION_TABLES]));
    for (const [first, second] of INTEGRATION_EDGES) {
      expect(order.indexOf(first), `${first} is deleted before ${second}`).toBeLessThan(
        order.indexOf(second),
      );
    }
  });

  it('is idempotent: a second run is a no-op and keeps the first catalog_purged_at', async () => {
    const { due, notDue } = await seedTenants();
    const pool = await purgePool();

    await purgeCatalogStep(pool, due);
    const first = await expectCatalogStepRecorded(due);

    const second = await purgeCatalogStep(pool, due);

    expect(second.entitiesRemoved).toBe(0);
    expect(await expectCatalogStepRecorded(due)).toBe(first);
    await expectAllRowsGone(due, 'due tenant after the second run');
    await expectSeededRowsIntact(notDue, 'not-due tenant after the second run');
  });

  it('resumes: a run interrupted after the first table completes on the next run', async () => {
    const { due, notDue } = await seedTenants();
    const pool = await purgePool();

    await expect(
      purgeCatalogStep(pool, due, {
        afterTableDeleted: (table: string) => {
          if (table === 'catalog_entity_relation') {
            throw new SeamFailure();
          }
        },
      }),
    ).rejects.toThrow();
    await expectCatalogStepNotRecorded(due);

    const resumed = await purgeCatalogStep(pool, due);

    expect(resumed.entitiesRemoved).toBe(SEEDED.catalog_entity);
    await expectAllRowsGone(due, 'due tenant after the resumed run');
    await expectCatalogStepRecorded(due);
    await expectSeededRowsIntact(notDue, 'not-due tenant');
  });

  it('resumes: a run interrupted half-way, after the blueprints, completes on the next run', async () => {
    const { due, notDue } = await seedTenants();
    const pool = await purgePool();

    await expect(
      purgeCatalogStep(pool, due, {
        afterTableDeleted: (table: string) => {
          if (table === 'catalog_blueprint') {
            throw new SeamFailure();
          }
        },
      }),
    ).rejects.toThrow();
    await expectCatalogStepNotRecorded(due);

    await purgeCatalogStep(pool, due);

    await expectAllRowsGone(due, 'due tenant after the resumed run');
    await expectCatalogStepRecorded(due);
    await expectSeededRowsIntact(notDue, 'not-due tenant');
  });
});
