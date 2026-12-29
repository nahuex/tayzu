/**
 * Drizzle table definitions for the catalog data model (design D4, task
 * 5.1). `@tayzu/db`'s `drizzle.config.ts` globs this file to generate the
 * first migration; this package never runs `drizzle-kit` itself and never
 * hand-writes migration SQL (design D1).
 *
 * Relations are stored only as edges in `catalogEntityRelation`, never also
 * inside `spec` or `status` JSON (design D4, ADR-0009). Every table that
 * scopes data by tenant carries `tenant_id`, and every foreign key is
 * composite with `tenant_id` so a cross-tenant edge is impossible even if a
 * service-layer bug slips through (defense in depth, SEC03).
 *
 * Constraint and index names are explicit and stable: `@tayzu/db` and
 * `@tayzu/catalog` map database errors by constraint name, never by
 * SQLSTATE alone (design D9). Single-column primary keys rely on
 * PostgreSQL's own `<table>_pkey` default, which task 5.1's Verify clause
 * names explicitly; composite primary keys, unique constraints, foreign
 * keys, checks and indexes all pass an explicit `name`.
 */
import { sql, type SQL } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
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
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * The runtime CRUD role every catalog query runs as (design D6). Declared
 * `.existing()` so `drizzle-kit generate` never emits `CREATE ROLE`/`DROP
 * ROLE` for it: the role itself, its grants and `FORCE ROW LEVEL SECURITY`
 * are task 6.2's hand-written migration, not expressible through Drizzle's
 * table definitions. This declaration exists only so `tenantIsolationPolicy`
 * below has a typed `to` target.
 */
const tayzuApp = pgRole('tayzu_app').existing();

/**
 * Every catalog table's single RLS policy (design D6): permissive, `for:
 * 'all'`, scoped to `tayzu_app`, comparing `tenant_id` to the session-local
 * `app.tenant_id` setting that `withTenantTransaction` (`@tayzu/db`) sets on
 * every request. `USING` gates reads (and the pre-update read of a row);
 * `WITH CHECK` gates the row a write leaves behind — both must hold, so both
 * clauses repeat the same comparison. Declaring this alongside a table's
 * columns is what makes `drizzle-kit generate` also emit `ENABLE ROW LEVEL
 * SECURITY` for that table; `FORCE ROW LEVEL SECURITY` is not expressible
 * through Drizzle and ships as task 6.2's hand-written migration.
 */
function tenantIsolationPolicy(column: AnyPgColumn): PgPolicy {
  const tenantMatchesSession = sql`${column} = current_setting('app.tenant_id', true)`;
  return pgPolicy('tenant_isolation', {
    for: 'all',
    to: tayzuApp,
    using: tenantMatchesSession,
    withCheck: tenantMatchesSession,
  });
}

/**
 * Restricts `column` to the closed set of actor types (spec Conventions,
 * "Catalog context"; design D3, D4; mirrors `domain/context.ts`'s
 * `ACTOR_TYPES`). The list is written as literal SQL text rather than built
 * from an array: `sql` inlines a `Column` or another `SQL` fragment as
 * literal text, but turns a plain interpolated string into a bind
 * parameter, which a static migration file has no value to supply for.
 */
function actorTypeCheck(column: AnyPgColumn): SQL {
  return sql`${column} in ('user', 'agent', 'integration', 'system')`;
}

/** The types of who writes an entity: a run of a workflow too (006 design D7, D13). */
function entityWriterTypeCheck(column: AnyPgColumn): SQL {
  return sql`${column} in ('user', 'agent', 'integration', 'system', 'workflow')`;
}

/** Blueprints: the schema of a kind of entity. */
export const catalogBlueprint = pgTable(
  'catalog_blueprint',
  {
    id: uuid('id').notNull().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    identifier: text('identifier').notNull(),
    title: jsonb('title').notNull(),
    description: jsonb('description'),
    icon: text('icon'),
    schema: jsonb('schema').notNull(),
    statusSchema: jsonb('status_schema'),
    version: integer('version').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdByType: text('created_by_type').notNull(),
    createdById: text('created_by_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedByType: text('updated_by_type').notNull(),
    updatedById: text('updated_by_id').notNull(),
    // The authored key order of `schema`, `statusSchema` and the relations, which
    // `jsonb` does not keep (047 design D1). Null on a row written before `0019`.
    displayOrder: jsonb('display_order'),
    // The mirrors, the calculations and the aggregations (011 design D8). Null without them.
    computed: jsonb('computed'),
  },
  (t) => [
    unique('catalog_blueprint_tenant_identifier_uq').on(t.tenantId, t.identifier),
    // FK target for every composite (tenant_id, *_blueprint_id) reference below.
    unique('catalog_blueprint_tenant_id_uq').on(t.tenantId, t.id),
    check('catalog_blueprint_created_by_type_check', actorTypeCheck(t.createdByType)),
    check('catalog_blueprint_updated_by_type_check', actorTypeCheck(t.updatedByType)),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** Relation definitions: the declared, typed edges between two blueprints. */
export const catalogRelationDefinition = pgTable(
  'catalog_relation_definition',
  {
    id: uuid('id').notNull().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    sourceBlueprintId: uuid('source_blueprint_id').notNull(),
    identifier: text('identifier').notNull(),
    title: jsonb('title').notNull(),
    targetBlueprintId: uuid('target_blueprint_id').notNull(),
    many: boolean('many').notNull(),
    required: boolean('required').notNull(),
  },
  (t) => [
    unique('catalog_relation_definition_tenant_source_identifier_uq').on(
      t.tenantId,
      t.sourceBlueprintId,
      t.identifier,
    ),
    // FK target for catalog_entity_relation's composite reference to this table.
    unique('catalog_relation_definition_tenant_id_uq').on(t.tenantId, t.id),
    foreignKey({
      name: 'catalog_relation_definition_source_blueprint_fk',
      columns: [t.tenantId, t.sourceBlueprintId],
      foreignColumns: [catalogBlueprint.tenantId, catalogBlueprint.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'catalog_relation_definition_target_blueprint_fk',
      columns: [t.tenantId, t.targetBlueprintId],
      foreignColumns: [catalogBlueprint.tenantId, catalogBlueprint.id],
    }).onDelete('restrict'),
    check(
      'catalog_relation_definition_many_required_check',
      sql`NOT (${t.many} AND ${t.required})`,
    ),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** Entities: instances of a blueprint, split into a `spec` and an observed `status`. */
export const catalogEntity = pgTable(
  'catalog_entity',
  {
    id: uuid('id').notNull().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    blueprintId: uuid('blueprint_id').notNull(),
    identifier: text('identifier').notNull(),
    title: text('title').notNull(),
    icon: text('icon'),
    specProperties: jsonb('spec_properties').notNull(),
    statusProperties: jsonb('status_properties'),
    statusObservedGeneration: integer('status_observed_generation'),
    statusObservedAt: timestamp('status_observed_at', { withTimezone: true }),
    statusSource: text('status_source'),
    generation: integer('generation').notNull(),
    version: integer('version').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdByType: text('created_by_type').notNull(),
    createdById: text('created_by_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedByType: text('updated_by_type').notNull(),
    updatedById: text('updated_by_id').notNull(),
  },
  (t) => [
    unique('catalog_entity_tenant_blueprint_identifier_uq').on(
      t.tenantId,
      t.blueprintId,
      t.identifier,
    ),
    // FK target for catalog_entity_relation's composite references to this table.
    unique('catalog_entity_tenant_id_uq').on(t.tenantId, t.id),
    foreignKey({
      name: 'catalog_entity_blueprint_fk',
      columns: [t.tenantId, t.blueprintId],
      foreignColumns: [catalogBlueprint.tenantId, catalogBlueprint.id],
    }).onDelete('restrict'),
    check('catalog_entity_created_by_type_check', entityWriterTypeCheck(t.createdByType)),
    check('catalog_entity_updated_by_type_check', entityWriterTypeCheck(t.updatedByType)),
    // Search and sort indexes (003 design D7, migration 0015). The trigram
    // indexes need `pg_trgm`, which 0015 creates first; they do not lead with
    // `tenant_id` (that would need `btree_gin`).
    index('catalog_entity_title_trgm_idx').using('gin', t.title.op('gin_trgm_ops')),
    index('catalog_entity_identifier_trgm_idx').using('gin', t.identifier.op('gin_trgm_ops')),
    // Keyset sort indexes for `entities.list` (design D6): the sort key, then
    // `identifier` as the tiebreaker.
    index('catalog_entity_tenant_blueprint_title_idx').on(
      t.tenantId,
      t.blueprintId,
      t.title,
      t.identifier,
    ),
    index('catalog_entity_tenant_blueprint_updated_idx').on(
      t.tenantId,
      t.blueprintId,
      t.updatedAt,
      t.identifier,
    ),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/**
 * Relations stored as edges. `scope` distinguishes the desired (`spec`) edges
 * from the observed (`status`) edges reported by an integration; both reuse
 * the same relation definition (design D4, D9).
 */
export const catalogEntityRelation = pgTable(
  'catalog_entity_relation',
  {
    tenantId: text('tenant_id').notNull(),
    sourceEntityId: uuid('source_entity_id').notNull(),
    relationDefinitionId: uuid('relation_definition_id').notNull(),
    scope: text('scope').notNull(),
    targetEntityId: uuid('target_entity_id').notNull(),
    position: integer('position').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'catalog_entity_relation_pkey',
      columns: [t.tenantId, t.sourceEntityId, t.relationDefinitionId, t.scope, t.targetEntityId],
    }),
    foreignKey({
      name: 'catalog_entity_relation_source_fk',
      columns: [t.tenantId, t.sourceEntityId],
      foreignColumns: [catalogEntity.tenantId, catalogEntity.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'catalog_entity_relation_target_fk',
      columns: [t.tenantId, t.targetEntityId],
      foreignColumns: [catalogEntity.tenantId, catalogEntity.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'catalog_entity_relation_definition_fk',
      columns: [t.tenantId, t.relationDefinitionId],
      foreignColumns: [catalogRelationDefinition.tenantId, catalogRelationDefinition.id],
    }).onDelete('restrict'),
    check('catalog_entity_relation_scope_check', sql`${t.scope} in ('spec', 'status')`),
    // Backward traversal ("what points at this entity?") without a table scan.
    index('catalog_entity_relation_tenant_target_idx').on(t.tenantId, t.targetEntityId),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/**
 * The append-only change-event log (design D4, D9, R13). Each row stores a
 * `snapshot` of the resulting state, so the table doubles as a point-in-time
 * history without separate revision tables. The append-only trigger that
 * rejects `UPDATE`, `DELETE` and `TRUNCATE` is not expressible in Drizzle and
 * ships as a hand-written custom migration (0001).
 */
export const catalogChangeEvent = pgTable(
  'catalog_change_event',
  {
    tenantId: text('tenant_id').notNull(),
    seq: bigint('seq', { mode: 'bigint' }).notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id').notNull(),
    onBehalfOfType: text('on_behalf_of_type'),
    onBehalfOfId: text('on_behalf_of_id'),
    action: text('action').notNull(),
    resourceKind: text('resource_kind').notNull(),
    blueprintIdentifier: text('blueprint_identifier').notNull(),
    resourceIdentifier: text('resource_identifier').notNull(),
    version: integer('version').notNull(),
    changedFields: text('changed_fields').array().notNull(),
    snapshot: jsonb('snapshot').notNull(),
    traceId: text('trace_id'),
    /** Of a change by a workflow: who caused its run, which can be deleted before a timer ends. */
    cause: jsonb('cause'),
  },
  (t) => [
    primaryKey({ name: 'catalog_change_event_pkey', columns: [t.tenantId, t.seq] }),
    check('catalog_change_event_actor_type_check', entityWriterTypeCheck(t.actorType)),
    check(
      'catalog_change_event_on_behalf_of_type_check',
      sql`${t.onBehalfOfType} is null or ${actorTypeCheck(t.onBehalfOfType)}`,
    ),
    // Both columns describe the delegate: either neither is set, or both are
    // (design D3, "on behalf of").
    check(
      'catalog_change_event_on_behalf_of_pair_check',
      sql`(${t.onBehalfOfType} is null and ${t.onBehalfOfId} is null)
          or (${t.onBehalfOfType} is not null and ${t.onBehalfOfId} is not null)`,
    ),
    check(
      'catalog_change_event_action_check',
      sql`${t.action} in ('created', 'updated', 'status_updated', 'deleted', 'timer_expired')`,
    ),
    check(
      'catalog_change_event_resource_kind_check',
      sql`${t.resourceKind} in ('blueprint', 'entity', 'rule_result')`,
    ),
    // "The state of a resource at any past version can be read from its
    // events" (spec, "Change events record resulting values") as an index
    // lookup rather than a sequential scan.
    index('catalog_change_event_resource_history_idx').on(
      t.tenantId,
      t.blueprintIdentifier,
      t.resourceIdentifier,
      t.seq,
    ),
    // The audit log by person (015 design D5): a sync has none, so it does not pay for it.
    index('catalog_change_event_person_idx')
      .on(t.tenantId, sql`coalesce(${t.onBehalfOfId}, ${t.actorId})`, t.seq)
      .where(sql`${t.actorType} = 'user' or ${t.onBehalfOfId} is not null`),
    index('catalog_change_event_blueprints_idx')
      .on(t.tenantId, t.seq)
      .where(sql`${t.resourceKind} = 'blueprint'`),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/**
 * What an organization configures and is no blueprint nor entity (015 design D1): who changed it, and
 * what was there before. Its `seq` is of the same counter as `catalog_change_event`. Append-only, by a
 * trigger of `0031`. The kinds are a closed type of the code, so a new one needs no migration.
 */
export const auditEvent = pgTable(
  'audit_event',
  {
    tenantId: text('tenant_id').notNull(),
    seq: bigint('seq', { mode: 'bigint' }).notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id').notNull(),
    onBehalfOfType: text('on_behalf_of_type'),
    onBehalfOfId: text('on_behalf_of_id'),
    action: text('action').notNull(),
    resourceKind: text('resource_kind').notNull(),
    resourceId: text('resource_id').notNull(),
    resourceName: text('resource_name'),
    blueprintIdentifier: text('blueprint_identifier'),
    changedFields: text('changed_fields').array().notNull(),
    before: jsonb('before'),
    after: jsonb('after'),
    traceId: text('trace_id'),
  },
  (t) => [
    primaryKey({ name: 'audit_event_pk', columns: [t.tenantId, t.seq] }),
    check('audit_event_actor_type_check', entityWriterTypeCheck(t.actorType)),
    check(
      'audit_event_on_behalf_of_type_check',
      sql`${t.onBehalfOfType} is null or ${actorTypeCheck(t.onBehalfOfType)}`,
    ),
    check(
      'audit_event_on_behalf_of_pair_check',
      sql`(${t.onBehalfOfType} is null) = (${t.onBehalfOfId} is null)`,
    ),
    check('audit_event_action_check', sql`${t.action} in ('created', 'updated', 'deleted')`),
    index('audit_event_person_idx').on(
      t.tenantId,
      sql`coalesce(${t.onBehalfOfId}, ${t.actorId})`,
      t.seq,
    ),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/**
 * Per-tenant counter that assigns `catalog_change_event.seq` (design D9) and `audit_event.seq`
 * (015 design D1), so neither table alone is without gaps.
 */
export const catalogTenantSequence = pgTable(
  'catalog_tenant_sequence',
  {
    tenantId: text('tenant_id').notNull().primaryKey(),
    lastSeq: bigint('last_seq', { mode: 'bigint' }).notNull(),
  },
  (t) => [tenantIsolationPolicy(t.tenantId)],
);

/**
 * Revocation list for machine credentials (design D21, task 5.5). One row
 * per revoked credential: the revoke procedure (task 5.6) writes it in the
 * same operation that disables the underlying `apiKey` config row, so the
 * two can never disagree about whether a credential is revoked. The
 * machine-token branch of `resolveContext()` (task 5.7) consults it on every
 * request through an in-process cache keyed by `(tenant_id, credential_id)`,
 * which is also the primary key: at most one row settles the question for a
 * given credential of a given tenant, and another tenant's row with the same
 * credential id neither blocks nor shadows it (043 task 11.1). Same `tenant_isolation` `pgPolicy`/`FORCE ROW LEVEL
 * SECURITY` treatment as every other catalog table (design D6).
 */
export const machineCredentialRevocation = pgTable(
  'machine_credential_revocation',
  {
    credentialId: text('credential_id').notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }).notNull(),
    tenantId: text('tenant_id').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'machine_credential_revocation_pkey',
      columns: [t.tenantId, t.credentialId],
    }),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/**
 * The org-deletion marker (045 design D1, task 2.1): one row per deletion
 * request, kept as a tombstone after a cancellation or a purge. It is a trust
 * boundary. `requested_at` is set by the database, and `purge_after` is
 * computed in SQL from the same transaction clock (`now() + make_interval(days
 * => $1)`), so the `CHECK` below can bound the window to 7 to 14 days and a
 * request-path compromise cannot insert a past-dated marker. A `DEFAULT` does
 * not ignore an explicit value: what keeps the request role to the tenant id,
 * `purge_after` and `requested_by` is the column-level `INSERT` grant of
 * migration `0013`, which also carries the row-level security of this table.
 * `catalog_purged_at` and `auth_purged_at` record the two purge steps (D2),
 * and `cancelled_at`/`cancelled_by` (the operator's opaque id) the reversal.
 * `warned_at` (048 design D14) records the pre-purge warning: only the warning
 * role may write it, and migration `0017`'s policy pins it to the database's
 * own `now()`.
 */
export const tenantDeletionMarker = pgTable(
  'tenant_deletion_marker',
  {
    tenantId: text('tenant_id').notNull(),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    purgeAfter: timestamp('purge_after', { withTimezone: true }).notNull(),
    requestedBy: text('requested_by').notNull(),
    state: text('state').notNull().default('pending'),
    catalogPurgedAt: timestamp('catalog_purged_at', { withTimezone: true }),
    authPurgedAt: timestamp('auth_purged_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: text('cancelled_by'),
    warnedAt: timestamp('warned_at', { withTimezone: true }),
  },
  (t) => [
    check(
      'tenant_deletion_marker_state_check',
      sql`${t.state} in ('pending', 'cancelled', 'purged')`,
    ),
    // Both bounds are inclusive: a 7-day and a 14-day window are accepted.
    check(
      'tenant_deletion_marker_purge_window_check',
      sql`${t.purgeAfter} >= ${t.requestedAt} + interval '7 days' and ${t.purgeAfter} <= ${t.requestedAt} + interval '14 days'`,
    ),
    // One pending marker per tenant; cancelled and purged tombstones do not count.
    uniqueIndex('tenant_deletion_marker_one_pending_uq')
      .on(t.tenantId)
      .where(sql`${t.state} = 'pending'`),
  ],
);

/**
 * The page layout of a blueprint, at most one (047 design D4). The grants, `FORCE
 * ROW LEVEL SECURITY` and the purge policies of this table and the next two are in
 * migration `0020`.
 */
export const catalogBlueprintLayout = pgTable(
  'catalog_blueprint_layout',
  {
    tenantId: text('tenant_id').notNull(),
    blueprintId: uuid('blueprint_id').notNull(),
    layout: jsonb('layout').notNull(),
    version: integer('version').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedByType: text('updated_by_type').notNull(),
    updatedById: text('updated_by_id').notNull(),
  },
  (t) => [
    primaryKey({ name: 'catalog_blueprint_layout_pk', columns: [t.tenantId, t.blueprintId] }),
    foreignKey({
      name: 'catalog_blueprint_layout_blueprint_fk',
      columns: [t.tenantId, t.blueprintId],
      foreignColumns: [catalogBlueprint.tenantId, catalogBlueprint.id],
    }).onDelete('cascade'),
    check('catalog_blueprint_layout_updated_by_type_check', actorTypeCheck(t.updatedByType)),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/**
 * Who registers, changes and deletes the entities of a blueprint (014 design D8). It is not a column
 * of the blueprint, so that saving a definition never deletes it. No row: the general rule.
 */
export const catalogBlueprintPermissions = pgTable(
  'catalog_blueprint_permissions',
  {
    tenantId: text('tenant_id').notNull(),
    blueprintId: uuid('blueprint_id').notNull(),
    permissions: jsonb('permissions').notNull(),
    version: integer('version').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedByType: text('updated_by_type').notNull(),
    updatedById: text('updated_by_id').notNull(),
  },
  (t) => [
    primaryKey({ name: 'catalog_blueprint_permissions_pk', columns: [t.tenantId, t.blueprintId] }),
    foreignKey({
      name: 'catalog_blueprint_permissions_blueprint_fk',
      columns: [t.tenantId, t.blueprintId],
      foreignColumns: [catalogBlueprint.tenantId, catalogBlueprint.id],
    }).onDelete('cascade'),
    check('catalog_blueprint_permissions_updated_by_type_check', actorTypeCheck(t.updatedByType)),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** Saved table views (047 design D5). A view with no owner is shared with the tenant. */
export const catalogSavedView = pgTable(
  'catalog_saved_view',
  {
    id: uuid('id').notNull().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    blueprintId: uuid('blueprint_id').notNull(),
    ownerType: text('owner_type'),
    ownerId: text('owner_id'),
    name: text('name').notNull(),
    config: jsonb('config').notNull(),
    version: integer('version').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdByType: text('created_by_type').notNull(),
    createdById: text('created_by_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedByType: text('updated_by_type').notNull(),
    updatedById: text('updated_by_id').notNull(),
  },
  (t) => [
    // Two shared views cannot have the same name, so nulls are not distinct. This is
    // also the index of every list: tenant, blueprint, then owner.
    unique('catalog_saved_view_name_uq')
      .on(t.tenantId, t.blueprintId, t.ownerType, t.ownerId, t.name)
      .nullsNotDistinct(),
    foreignKey({
      name: 'catalog_saved_view_blueprint_fk',
      columns: [t.tenantId, t.blueprintId],
      foreignColumns: [catalogBlueprint.tenantId, catalogBlueprint.id],
    }).onDelete('cascade'),
    // Both owner columns are null, or both are set.
    check('catalog_saved_view_owner_check', sql`(${t.ownerType} IS NULL) = (${t.ownerId} IS NULL)`),
    check('catalog_saved_view_owner_type_check', actorTypeCheck(t.ownerType)),
    check('catalog_saved_view_name_check', sql`char_length(${t.name}) BETWEEN 1 AND 80`),
    check('catalog_saved_view_created_by_type_check', actorTypeCheck(t.createdByType)),
    check('catalog_saved_view_updated_by_type_check', actorTypeCheck(t.updatedByType)),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/**
 * A group of scorecards (013 design D4). Its blueprints are the ones of its scorecards, so they are
 * not here.
 */
export const catalogScorecardGroup = pgTable(
  'catalog_scorecard_group',
  {
    id: uuid('id').notNull().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    identifier: text('identifier').notNull(),
    definition: jsonb('definition').notNull(),
    version: integer('version').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdByType: text('created_by_type').notNull(),
    createdById: text('created_by_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedByType: text('updated_by_type').notNull(),
    updatedById: text('updated_by_id').notNull(),
  },
  (t) => [
    unique('catalog_scorecard_group_identifier_uq').on(t.tenantId, t.identifier),
    unique('catalog_scorecard_group_tenant_id_uq').on(t.tenantId, t.id),
    check(
      'catalog_scorecard_group_identifier_check',
      sql`char_length(${t.identifier}) BETWEEN 1 AND 35`,
    ),
    check('catalog_scorecard_group_created_by_type_check', actorTypeCheck(t.createdByType)),
    check('catalog_scorecard_group_updated_by_type_check', actorTypeCheck(t.updatedByType)),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** The scorecards of a blueprint (012 design D7). The results are never stored (D2). */
export const catalogScorecard = pgTable(
  'catalog_scorecard',
  {
    id: uuid('id').notNull().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    blueprintId: uuid('blueprint_id').notNull(),
    /** Then only the group writes it. */
    groupId: uuid('group_id'),
    identifier: text('identifier').notNull(),
    definition: jsonb('definition').notNull(),
    version: integer('version').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdByType: text('created_by_type').notNull(),
    createdById: text('created_by_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedByType: text('updated_by_type').notNull(),
    updatedById: text('updated_by_id').notNull(),
  },
  (t) => [
    // Also the index of every read: tenant, blueprint, then the identifier.
    unique('catalog_scorecard_identifier_uq').on(t.tenantId, t.blueprintId, t.identifier),
    unique('catalog_scorecard_tenant_id_uq').on(t.tenantId, t.id),
    index('catalog_scorecard_group_idx')
      .on(t.tenantId, t.groupId)
      .where(sql`${t.groupId} is not null`),
    foreignKey({
      name: 'catalog_scorecard_group_fk',
      columns: [t.tenantId, t.groupId],
      foreignColumns: [catalogScorecardGroup.tenantId, catalogScorecardGroup.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'catalog_scorecard_blueprint_fk',
      columns: [t.tenantId, t.blueprintId],
      foreignColumns: [catalogBlueprint.tenantId, catalogBlueprint.id],
    }).onDelete('cascade'),
    check(
      'catalog_scorecard_identifier_check',
      sql`char_length(${t.identifier}) BETWEEN 1 AND 100`,
    ),
    check('catalog_scorecard_created_by_type_check', actorTypeCheck(t.createdByType)),
    check('catalog_scorecard_updated_by_type_check', actorTypeCheck(t.updatedByType)),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/**
 * The last result of each rule, only for a tenant with a trigger on it (013 design D2). Nobody reads it
 * to show it: the level that people see is always calculated.
 */
export const catalogRuleResult = pgTable(
  'catalog_rule_result',
  {
    tenantId: text('tenant_id').notNull(),
    scorecardId: uuid('scorecard_id').notNull(),
    entityId: uuid('entity_id').notNull(),
    /** Since when each rule that is not passed is not, by its identifier. */
    failed: jsonb('failed').notNull(),
    /** An index in the levels. */
    level: smallint('level').notNull(),
    /** A hash of what gives a result. With another one there is nothing to compare. */
    basis: text('basis').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'catalog_rule_result_pk',
      columns: [t.tenantId, t.scorecardId, t.entityId],
    }),
    index('catalog_rule_result_entity_idx').on(t.tenantId, t.entityId),
    foreignKey({
      name: 'catalog_rule_result_scorecard_fk',
      columns: [t.tenantId, t.scorecardId],
      foreignColumns: [catalogScorecard.tenantId, catalogScorecard.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'catalog_rule_result_entity_fk',
      columns: [t.tenantId, t.entityId],
      foreignColumns: [catalogEntity.tenantId, catalogEntity.id],
    }).onDelete('cascade'),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** The pass of a scorecard over every entity: the first one, and the ones for the dates (013 design D2). */
export const catalogRuleResultWalk = pgTable(
  'catalog_rule_result_walk',
  {
    tenantId: text('tenant_id').notNull(),
    scorecardId: uuid('scorecard_id').notNull(),
    /** Those that `basis` comes from. */
    scorecardVersion: integer('scorecard_version').notNull(),
    blueprintVersion: integer('blueprint_version').notNull(),
    basis: text('basis').notNull(),
    /** Why there is a pass under way, or null. */
    reason: text('reason'),
    /** The last entity of that pass. */
    position: uuid('position'),
    /** Of the next pass. Null without a condition about dates. */
    nextAt: timestamp('next_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: 'catalog_rule_result_walk_pk', columns: [t.tenantId, t.scorecardId] }),
    foreignKey({
      name: 'catalog_rule_result_walk_scorecard_fk',
      columns: [t.tenantId, t.scorecardId],
      foreignColumns: [catalogScorecard.tenantId, catalogScorecard.id],
    }).onDelete('cascade'),
    check('catalog_rule_result_walk_reason_check', sql`${t.reason} in ('first', 'time')`),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** A tenant whose results are kept, and when it has its turn (013 design D2). */
export const catalogRuleResultCursor = pgTable(
  'catalog_rule_result_cursor',
  {
    tenantId: text('tenant_id').notNull().primaryKey(),
    lastSeq: bigint('last_seq', { mode: 'bigint' }).notNull(),
    nextAt: timestamp('next_at', { withTimezone: true }).notNull(),
  },
  (t) => [tenantIsolationPolicy(t.tenantId)],
);

/** What the calculations of a blueprint gave for an entity, some seconds after its last change (011 design D4). */
export const catalogEntityCalculation = pgTable(
  'catalog_entity_calculation',
  {
    tenantId: text('tenant_id').notNull(),
    entityId: uuid('entity_id').notNull(),
    /** The one that was read. A newer one means that the results are old. */
    entityVersion: integer('entity_version').notNull(),
    /** A hash of what gives a result. With another one, these are of an earlier definition. */
    basis: text('basis').notNull(),
    /** By the name of the calculation. */
    results: jsonb('results').notNull(),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ name: 'catalog_entity_calculation_pk', columns: [t.tenantId, t.entityId] }),
    foreignKey({
      name: 'catalog_entity_calculation_entity_fk',
      columns: [t.tenantId, t.entityId],
      foreignColumns: [catalogEntity.tenantId, catalogEntity.id],
    }).onDelete('cascade'),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** A timer of an entity that has not ended (060 design D2). It goes when it ends. */
export const catalogTimer = pgTable(
  'catalog_timer',
  {
    tenantId: text('tenant_id').notNull(),
    entityId: uuid('entity_id').notNull(),
    property: text('property').notNull(),
    /** Null for one that was already too old when it was written: it never ends, and the page says so. */
    endsAt: timestamp('ends_at', { withTimezone: true }),
    /** The change that set it: who did it is the cause of what its end starts. */
    setSeq: bigint('set_seq', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    primaryKey({ name: 'catalog_timer_pk', columns: [t.tenantId, t.entityId, t.property] }),
    foreignKey({
      name: 'catalog_timer_entity_fk',
      columns: [t.tenantId, t.entityId],
      foreignColumns: [catalogEntity.tenantId, catalogEntity.id],
    }).onDelete('cascade'),
    // First the date: each turn asks which tenants have one that ended.
    index('catalog_timer_ends_idx').on(t.endsAt, t.tenantId),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** How long an entity has to repair a rule that it does not pass (057 design D2). */
export const catalogRuleDeadline = pgTable(
  'catalog_rule_deadline',
  {
    tenantId: text('tenant_id').notNull(),
    scorecardId: uuid('scorecard_id').notNull(),
    entityId: uuid('entity_id').notNull(),
    /** The identifier of the rule. */
    rule: text('rule').notNull(),
    /** A hash of what gives the result of the rule. With another one it starts again. */
    basis: text('basis').notNull(),
    since: timestamp('since', { withTimezone: true }).notNull(),
    /** The later of its own date and the end of its exception. */
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    /** Null when there is nothing more to tell. */
    noticeAt: timestamp('notice_at', { withTimezone: true }),
    /** The last end that was told. */
    toldDueAt: timestamp('told_due_at', { withTimezone: true }),
    /** The changes that broke it. None when a deadline was added. */
    causes: bigint('causes', { mode: 'bigint' }).array().notNull(),
    moreCauses: boolean('more_causes').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'catalog_rule_deadline_pk',
      columns: [t.tenantId, t.scorecardId, t.entityId, t.rule],
    }),
    foreignKey({
      name: 'catalog_rule_deadline_scorecard_fk',
      columns: [t.tenantId, t.scorecardId],
      foreignColumns: [catalogScorecard.tenantId, catalogScorecard.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'catalog_rule_deadline_entity_fk',
      columns: [t.tenantId, t.entityId],
      foreignColumns: [catalogEntity.tenantId, catalogEntity.id],
    }).onDelete('cascade'),
    index('catalog_rule_deadline_entity_idx').on(t.tenantId, t.entityId),
    index('catalog_rule_deadline_due_idx').on(
      t.tenantId,
      t.scorecardId,
      t.dueAt,
      t.entityId,
      t.rule,
    ),
    // First the time: each turn asks which tenants have something to tell.
    index('catalog_rule_deadline_notice_idx').on(t.noticeAt, t.tenantId),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** A tenant with deadlines, and when it has its turn (057 design D2). Its row is the first lock. */
export const catalogRuleDeadlineCursor = pgTable(
  'catalog_rule_deadline_cursor',
  {
    tenantId: text('tenant_id').notNull().primaryKey(),
    lastSeq: bigint('last_seq', { mode: 'bigint' }).notNull(),
    nextAt: timestamp('next_at', { withTimezone: true }).notNull(),
  },
  (t) => [tenantIsolationPolicy(t.tenantId)],
);

/** How far the pass over the entities of a scorecard is (057 design D2). */
export const catalogRuleDeadlineWalk = pgTable(
  'catalog_rule_deadline_walk',
  {
    tenantId: text('tenant_id').notNull(),
    scorecardId: uuid('scorecard_id').notNull(),
    /** Those that `basis` comes from. */
    scorecardVersion: integer('scorecard_version').notNull(),
    blueprintVersion: integer('blueprint_version').notNull(),
    /** A hash of its deadlines and of what gives the result of their rules. */
    basis: text('basis').notNull(),
    isWalking: boolean('is_walking').notNull(),
    /** The last entity of the pass under way. */
    position: uuid('position'),
    /** Of the next pass. Null when no rule can change with the time. */
    nextAt: timestamp('next_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: 'catalog_rule_deadline_walk_pk', columns: [t.tenantId, t.scorecardId] }),
    foreignKey({
      name: 'catalog_rule_deadline_walk_scorecard_fk',
      columns: [t.tenantId, t.scorecardId],
      foreignColumns: [catalogScorecard.tenantId, catalogScorecard.id],
    }).onDelete('cascade'),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** More time for a rule of an entity, that somebody asked for and somebody else decides (057 design D4). */
export const catalogRuleException = pgTable(
  'catalog_rule_exception',
  {
    tenantId: text('tenant_id').notNull(),
    id: uuid('id').notNull(),
    scorecardId: uuid('scorecard_id').notNull(),
    entityId: uuid('entity_id').notNull(),
    rule: text('rule').notNull(),
    /** Of the rule when somebody asked. With another one, the exception ends. */
    basis: text('basis').notNull(),
    reason: text('reason').notNull(),
    until: timestamp('until', { withTimezone: true }).notNull(),
    state: text('state').notNull(),
    askedAt: timestamp('asked_at', { withTimezone: true }).notNull(),
    askedByType: text('asked_by_type').notNull(),
    askedById: text('asked_by_id').notNull(),
    askedForType: text('asked_for_type'),
    askedForId: text('asked_for_id'),
    /** Who approved or refused it, or took an approved one back. */
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedByType: text('decided_by_type'),
    decidedById: text('decided_by_id'),
  },
  (t) => [
    primaryKey({ name: 'catalog_rule_exception_pk', columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'catalog_rule_exception_scorecard_fk',
      columns: [t.tenantId, t.scorecardId],
      foreignColumns: [catalogScorecard.tenantId, catalogScorecard.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'catalog_rule_exception_entity_fk',
      columns: [t.tenantId, t.entityId],
      foreignColumns: [catalogEntity.tenantId, catalogEntity.id],
    }).onDelete('cascade'),
    check(
      'catalog_rule_exception_state_check',
      sql`${t.state} in ('waiting', 'approved', 'rejected', 'withdrawn', 'revoked', 'ended')`,
    ),
    check('catalog_rule_exception_reason_check', sql`char_length(${t.reason}) between 1 and 1000`),
    check('catalog_rule_exception_asked_by_type_check', actorTypeCheck(t.askedByType)),
    check(
      'catalog_rule_exception_asked_for_check',
      sql`(${t.askedForType} is null) = (${t.askedForId} is null) and (${t.askedForType} is null or ${actorTypeCheck(t.askedForType)})`,
    ),
    // Only a person decides.
    check(
      'catalog_rule_exception_decided_check',
      sql`(${t.decidedAt} is null) = (${t.decidedById} is null) and (${t.decidedAt} is null) = (${t.decidedByType} is null) and (${t.decidedByType} is null or ${t.decidedByType} = 'user') and (${t.state} not in ('approved', 'rejected', 'revoked') or ${t.decidedAt} is not null)`,
    ),
    uniqueIndex('catalog_rule_exception_open_key')
      .on(t.tenantId, t.entityId, t.scorecardId, t.rule)
      .where(sql`${t.state} in ('waiting', 'approved')`),
    index('catalog_rule_exception_entity_idx').on(t.tenantId, t.entityId, t.scorecardId),
    index('catalog_rule_exception_scorecard_idx').on(t.tenantId, t.scorecardId, t.askedAt, t.id),
    index('catalog_rule_exception_waiting_idx')
      .on(t.tenantId, t.askedById)
      .where(sql`${t.state} = 'waiting'`),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** A tenant with calculations, and when it has its turn (011 design D4). */
export const catalogCalculationCursor = pgTable(
  'catalog_calculation_cursor',
  {
    tenantId: text('tenant_id').notNull().primaryKey(),
    lastSeq: bigint('last_seq', { mode: 'bigint' }).notNull(),
    /** By the id of the blueprint: its basis, how far a pass over it is, and when the next one is. */
    passes: jsonb('passes').notNull(),
    nextAt: timestamp('next_at', { withTimezone: true }).notNull(),
  },
  (t) => [tenantIsolationPolicy(t.tenantId)],
);

/** The display name, icon and banner of an organization, at most one row per tenant (047 design D6). */
export const catalogOrganizationAppearance = pgTable(
  'catalog_organization_appearance',
  {
    tenantId: text('tenant_id').notNull().primaryKey(),
    displayName: text('display_name'),
    icon: text('icon'),
    banner: jsonb('banner'),
    version: integer('version').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedByType: text('updated_by_type').notNull(),
    updatedById: text('updated_by_id').notNull(),
  },
  (t) => [
    check(
      'catalog_organization_appearance_display_name_check',
      sql`char_length(${t.displayName}) BETWEEN 1 AND 64`,
    ),
    check(
      'catalog_organization_appearance_icon_check',
      sql`char_length(${t.icon}) BETWEEN 1 AND 64`,
    ),
    check('catalog_organization_appearance_updated_by_type_check', actorTypeCheck(t.updatedByType)),
    tenantIsolationPolicy(t.tenantId),
  ],
);
