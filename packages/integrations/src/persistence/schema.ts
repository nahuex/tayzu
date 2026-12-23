/**
 * Drizzle table definitions of the integrations (004 design D5 to D7, D10).
 * `drizzle.config.ts` of `@tayzu/db` globs this file. What Drizzle cannot express is
 * only in migration `0021`: the grants, `FORCE ROW LEVEL SECURITY` and the policies of
 * the worker and the purge.
 */
import { sql, type SQL } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgPolicy,
  type PgPolicy,
  pgRole,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/** `.existing()`: migration `0006` creates it, so `drizzle-kit` never does. */
const tayzuApp = pgRole('tayzu_app').existing();

function tenantIsolationPolicy(column: AnyPgColumn): PgPolicy {
  const tenantMatchesSession = sql`${column} = current_setting('app.tenant_id', true)`;
  return pgPolicy('tenant_isolation', {
    for: 'all',
    to: tayzuApp,
    using: tenantMatchesSession,
    withCheck: tenantMatchesSession,
  });
}

/** Literal SQL text: a migration file has no bind parameters. */
function actorTypeCheck(column: AnyPgColumn): SQL {
  return sql`${column} in ('user', 'agent', 'integration', 'system')`;
}

/** A connection of a tenant to one installation of a source. */
export const integration = pgTable(
  'integration',
  {
    id: uuid('id').notNull().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    externalId: text('external_id').notNull(),
    accountName: text('account_name').notNull(),
    mapping: jsonb('mapping').notNull(),
    state: text('state').notNull(),
    version: integer('version').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdByType: text('created_by_type').notNull(),
    createdById: text('created_by_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedByType: text('updated_by_type').notNull(),
    updatedById: text('updated_by_id').notNull(),
  },
  (t) => [
    // Across all tenants: an event is routed, and purged, by its installation alone.
    unique('integration_external_id_uq').on(t.externalId),
    // FK target of the two tables below.
    unique('integration_tenant_id_uq').on(t.tenantId, t.id),
    check('integration_kind_check', sql`${t.kind} in ('github')`),
    check('integration_title_check', sql`char_length(${t.title}) BETWEEN 1 AND 80`),
    check('integration_state_check', sql`${t.state} in ('active', 'suspended', 'needs_attention')`),
    check('integration_created_by_type_check', actorTypeCheck(t.createdByType)),
    check('integration_updated_by_type_check', actorTypeCheck(t.updatedByType)),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** The queue of the full syncs, and their history. */
export const integrationRun = pgTable(
  'integration_run',
  {
    id: uuid('id').notNull().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    integrationId: uuid('integration_id').notNull(),
    type: text('type').notNull(),
    state: text('state').notNull(),
    acceptDeletions: boolean('accept_deletions').notNull().default(false),
    attempts: integer('attempts').notNull().default(0),
    leaseId: uuid('lease_id'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    notBefore: timestamp('not_before', { withTimezone: true }).notNull().defaultNow(),
    requestedByType: text('requested_by_type').notNull(),
    requestedById: text('requested_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    counts: jsonb('counts').notNull().default({}),
    problems: jsonb('problems').notNull().default([]),
    reason: text('reason'),
  },
  (t) => [
    foreignKey({
      name: 'integration_run_integration_fk',
      columns: [t.tenantId, t.integrationId],
      foreignColumns: [integration.tenantId, integration.id],
    }).onDelete('cascade'),
    check('integration_run_type_check', sql`${t.type} in ('full')`),
    check(
      'integration_run_state_check',
      sql`${t.state} in ('queued', 'running', 'succeeded', 'with_problems', 'failed', 'aborted')`,
    ),
    check('integration_run_requested_by_type_check', actorTypeCheck(t.requestedByType)),
    // One full sync at a time for an integration.
    uniqueIndex('integration_run_one_active_uq')
      .on(t.tenantId, t.integrationId)
      .where(sql`${t.state} in ('queued', 'running')`),
    // Taking the oldest run, a running one with a lost lease included.
    index('integration_run_queue_idx')
      .on(t.createdAt)
      .where(sql`${t.state} in ('queued', 'running')`),
    // The history of an integration, and the cascade from it.
    index('integration_run_history_idx').on(t.tenantId, t.integrationId, t.createdAt),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/**
 * The entities that an integration wrote. The foreign key to `catalog_entity` is only in
 * migration `0021`, because `@tayzu/catalog` does not export its tables.
 */
export const integrationEntity = pgTable(
  'integration_entity',
  {
    tenantId: text('tenant_id').notNull(),
    integrationId: uuid('integration_id').notNull(),
    entityId: uuid('entity_id').notNull(),
    created: boolean('created').notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({
      name: 'integration_entity_pk',
      columns: [t.tenantId, t.integrationId, t.entityId],
    }),
    foreignKey({
      name: 'integration_entity_integration_fk',
      columns: [t.tenantId, t.integrationId],
      foreignColumns: [integration.tenantId, integration.id],
    }).onDelete('cascade'),
    // The cascade from `catalog_entity`.
    index('integration_entity_entity_idx').on(t.tenantId, t.entityId),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** The deliveries of a source. They have no tenant: the installation gives it later. */
export const integrationEvent = pgTable(
  'integration_event',
  {
    id: uuid('id').notNull().primaryKey(),
    deliveryId: text('delivery_id').notNull(),
    kind: text('kind').notNull(),
    externalId: text('external_id').notNull(),
    type: text('type').notNull(),
    action: text('action'),
    object: jsonb('object').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    notBefore: timestamp('not_before', { withTimezone: true }).notNull().defaultNow(),
    leaseId: uuid('lease_id'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (t) => [
    unique('integration_event_delivery_id_uq').on(t.deliveryId),
    // The batch of an installation, oldest first, and its purge.
    index('integration_event_external_id_idx').on(t.externalId, t.receivedAt),
    // The events nobody processed: the worker looks for them every 15 seconds.
    index('integration_event_pending_idx')
      .on(t.externalId, t.receivedAt)
      .where(sql`${t.processedAt} is null`),
    pgPolicy('app_insert', { for: 'insert', to: tayzuApp, withCheck: sql`true` }),
  ],
);
