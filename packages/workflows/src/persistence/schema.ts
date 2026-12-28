/**
 * Drizzle table definitions of the workflows (006 design D13). `drizzle.config.ts` of
 * `@tayzu/db` globs this file. What Drizzle cannot express is only in the migrations
 * `0022`, `0023` and `0026`: the grants, `FORCE ROW LEVEL SECURITY` and the policies of the worker and the
 * purge.
 */
import { sql, type SQL } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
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

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

const moment = (name: string) => timestamp(name, { withTimezone: true });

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

function triggerTypeCheck(column: AnyPgColumn): SQL {
  return sql`${column} in ('manual', 'event', 'schedule', 'workflow', 'run')`;
}

export const workflow = pgTable(
  'workflow',
  {
    id: uuid('id').notNull().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    identifier: text('identifier').notNull(),
    title: text('title').notNull(),
    /** The current one. */
    version: integer('version').notNull(),
    /** The last condition of an event that failed. */
    lastProblem: jsonb('last_problem'),
    /** Events that were too old when their turn came. */
    skippedEvents: integer('skipped_events').notNull().default(0),
    createdAt: moment('created_at').notNull(),
    createdByType: text('created_by_type').notNull(),
    createdById: text('created_by_id').notNull(),
    updatedAt: moment('updated_at').notNull(),
    updatedByType: text('updated_by_type').notNull(),
    updatedById: text('updated_by_id').notNull(),
  },
  (t) => [
    unique('workflow_identifier_uq').on(t.tenantId, t.identifier),
    // FK target of the tables below.
    unique('workflow_tenant_id_uq').on(t.tenantId, t.id),
    check('workflow_identifier_check', sql`char_length(${t.identifier}) BETWEEN 1 AND 64`),
    check('workflow_title_check', sql`char_length(${t.title}) BETWEEN 1 AND 120`),
    check('workflow_version_check', sql`${t.version} >= 1`),
    check('workflow_created_by_type_check', actorTypeCheck(t.createdByType)),
    check('workflow_updated_by_type_check', actorTypeCheck(t.updatedByType)),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** A version never changes: `tayzu_app` cannot update it. */
export const workflowVersion = pgTable(
  'workflow_version',
  {
    tenantId: text('tenant_id').notNull(),
    workflowId: uuid('workflow_id').notNull(),
    version: integer('version').notNull(),
    definition: jsonb('definition').notNull(),
    createdAt: moment('created_at').notNull(),
    createdByType: text('created_by_type').notNull(),
    createdById: text('created_by_id').notNull(),
  },
  (t) => [
    primaryKey({ name: 'workflow_version_pk', columns: [t.tenantId, t.workflowId, t.version] }),
    foreignKey({
      name: 'workflow_version_workflow_fk',
      columns: [t.tenantId, t.workflowId],
      foreignColumns: [workflow.tenantId, workflow.id],
    }).onDelete('cascade'),
    check('workflow_version_created_by_type_check', actorTypeCheck(t.createdByType)),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** The triggers of the current version. */
export const workflowTrigger = pgTable(
  'workflow_trigger',
  {
    tenantId: text('tenant_id').notNull(),
    workflowId: uuid('workflow_id').notNull(),
    identifier: text('identifier').notNull(),
    type: text('type').notNull(),
    published: boolean('published').notNull(),
    blueprintIdentifier: text('blueprint_identifier'),
    /** It sees the events after this one. */
    afterSeq: bigint('after_seq', { mode: 'bigint' }),
    nextAt: moment('next_at'),
    /** The identifier of the workflow whose runs it waits for (055 design D4). */
    sourceWorkflow: text('source_workflow'),
  },
  (t) => [
    primaryKey({ name: 'workflow_trigger_pk', columns: [t.tenantId, t.workflowId, t.identifier] }),
    foreignKey({
      name: 'workflow_trigger_workflow_fk',
      columns: [t.tenantId, t.workflowId],
      foreignColumns: [workflow.tenantId, workflow.id],
    }).onDelete('cascade'),
    check('workflow_trigger_type_check', triggerTypeCheck(t.type)),
    check(
      'workflow_trigger_shape_check',
      sql`(${t.type} = 'event') = (${t.blueprintIdentifier} is not null) and (${t.type} = 'event') = (${t.afterSeq} is not null) and (${t.type} = 'schedule') = (${t.nextAt} is not null) and (${t.type} = 'run') = (${t.sourceWorkflow} is not null)`,
    ),
    index('workflow_trigger_event_idx')
      .on(t.tenantId)
      .where(sql`${t.type} = 'event' and ${t.published}`),
    index('workflow_trigger_schedule_idx')
      .on(t.nextAt)
      .where(sql`${t.type} = 'schedule' and ${t.published}`),
    index('workflow_trigger_run_idx')
      .on(t.tenantId, t.sourceWorkflow)
      .where(sql`${t.type} = 'run' and ${t.published}`),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** The queue of the runs, and their history. */
export const workflowRun = pgTable(
  'workflow_run',
  {
    id: uuid('id').notNull().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workflowId: uuid('workflow_id').notNull(),
    version: integer('version').notNull(),
    /** The identifier of its node. */
    trigger: text('trigger').notNull(),
    triggerType: text('trigger_type').notNull(),
    state: text('state').notNull(),
    reason: text('reason'),
    failedNode: text('failed_node'),
    triggerOutput: jsonb('trigger_output').notNull(),
    launchedByType: text('launched_by_type'),
    launchedById: text('launched_by_id'),
    /** Who cannot answer what it asks: one or two actors. No operation gives it (055 design D1). */
    causedBy: jsonb('caused_by'),
    /** How many runs came before it, each one started by what the last one wrote. */
    chain: integer('chain').notNull().default(0),
    traceParent: text('trace_parent'),
    eventSeq: bigint('event_seq', { mode: 'bigint' }),
    scheduledFor: moment('scheduled_for'),
    attempts: integer('attempts').notNull().default(0),
    leaseId: uuid('lease_id'),
    leaseUntil: moment('lease_until'),
    notBefore: moment('not_before').notNull().defaultNow(),
    waitUntil: moment('wait_until'),
    createdAt: moment('created_at').notNull(),
    startedAt: moment('started_at'),
    finishedAt: moment('finished_at'),
    /** Of one that another run called, for that one (055 design D3). */
    output: jsonb('output'),
    /** What depends on its end was done (055 design D4). */
    concluded: boolean('concluded').notNull().default(false),
    /** Who asked to cancel it. Its worker reads that somebody did (007 design D1). */
    cancelledByType: text('cancelled_by_type'),
    cancelledById: text('cancelled_by_id'),
    cancelRequestedAt: moment('cancel_requested_at'),
    /** How many times it was tried again (007 design D2). */
    retries: integer('retries').notNull().default(0),
    lastRetryAt: moment('last_retry_at'),
    firstFinishedAt: moment('first_finished_at'),
    /** Nobody knew who caused it, before somebody tried it again. */
    causeUnknown: boolean('cause_unknown').notNull().default(false),
  },
  (t) => [
    // FK target of `workflow_node_run`.
    unique('workflow_run_tenant_id_uq').on(t.tenantId, t.id),
    foreignKey({
      name: 'workflow_run_workflow_fk',
      columns: [t.tenantId, t.workflowId],
      foreignColumns: [workflow.tenantId, workflow.id],
    }).onDelete('cascade'),
    // No action: a version in use cannot go alone, and goes with its workflow.
    foreignKey({
      name: 'workflow_run_version_fk',
      columns: [t.tenantId, t.workflowId, t.version],
      foreignColumns: [
        workflowVersion.tenantId,
        workflowVersion.workflowId,
        workflowVersion.version,
      ],
    }),
    check('workflow_run_trigger_type_check', triggerTypeCheck(t.triggerType)),
    check(
      'workflow_run_state_check',
      sql`${t.state} in ('queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled')`,
    ),
    check(
      'workflow_run_cancelled_by_check',
      sql`(${t.cancelledByType} is null) = (${t.cancelRequestedAt} is null) and (${t.cancelledById} is null) = (${t.cancelRequestedAt} is null) and (${t.cancelledByType} is null or ${actorTypeCheck(t.cancelledByType)})`,
    ),
    check(
      'workflow_run_cancelled_check',
      sql`${t.state} <> 'cancelled' or ${t.cancelRequestedAt} is not null`,
    ),
    check('workflow_run_retries_check', sql`${t.retries} >= 0`),
    check(
      'workflow_run_launched_by_check',
      sql`(${t.launchedByType} is null) = (${t.launchedById} is null) and (${t.launchedByType} is null or ${actorTypeCheck(t.launchedByType)})`,
    ),
    check('workflow_run_chain_check', sql`${t.chain} >= 0`),
    // One run for each event and for each time of a schedule.
    uniqueIndex('workflow_run_event_uq')
      .on(t.tenantId, t.workflowId, t.trigger, t.eventSeq)
      .where(sql`${t.eventSeq} is not null`),
    uniqueIndex('workflow_run_schedule_uq')
      .on(t.tenantId, t.workflowId, t.trigger, t.scheduledFor)
      .where(sql`${t.scheduledFor} is not null`),
    // Taking the oldest run, a running one with a lost lease included.
    index('workflow_run_queue_idx')
      .on(t.createdAt)
      .where(sql`${t.state} in ('queued', 'running')`),
    index('workflow_run_wait_idx')
      .on(t.waitUntil)
      .where(sql`${t.state} = 'waiting'`),
    // How many are waiting for a tenant.
    index('workflow_run_queued_idx')
      .on(t.tenantId)
      .where(sql`${t.state} = 'queued'`),
    index('workflow_run_waiting_idx')
      .on(t.tenantId)
      .where(sql`${t.state} = 'waiting'`),
    index('workflow_run_history_idx').on(t.tenantId, t.workflowId, t.createdAt, t.id),
    index('workflow_run_recent_idx').on(t.tenantId, t.createdAt, t.id),
    index('workflow_run_state_idx').on(t.tenantId, t.state, t.createdAt, t.id),
    index('workflow_run_launcher_idx').on(t.tenantId, t.launchedById, t.createdAt, t.id),
    index('workflow_run_finished_idx')
      .on(t.finishedAt)
      .where(sql`${t.finishedAt} is not null`),
    index('workflow_run_conclude_idx')
      .on(t.tenantId, t.finishedAt)
      .where(sql`${t.finishedAt} is not null and not ${t.concluded}`),
    tenantIsolationPolicy(t.tenantId),
  ],
);

export const workflowNodeRun = pgTable(
  'workflow_node_run',
  {
    id: uuid('id').notNull().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    runId: uuid('run_id').notNull(),
    node: text('node').notNull(),
    attempt: integer('attempt').notNull().default(1),
    state: text('state').notNull(),
    output: jsonb('output'),
    /** The way out that a condition chose. */
    outlet: text('outlet'),
    /** Of a webhook: its method, its host and the status of the answer. */
    request: jsonb('request'),
    /** What the receiver sent, before the worker hides the secrets in it. No operation gives it. */
    report: jsonb('report'),
    reportedAt: moment('reported_at'),
    reason: text('reason'),
    deadline: moment('deadline'),
    startedAt: moment('started_at').notNull(),
    finishedAt: moment('finished_at'),
    /** What it asks to people, and to whom (055 design D1). */
    asks: jsonb('asks'),
    links: jsonb('links'),
    /** The `webhook-id` of its request, which another try can repeat (007 design D2). */
    webhookId: uuid('webhook_id'),
  },
  (t) => [
    // FK target of `workflow_response`.
    unique('workflow_node_run_tenant_id_uq').on(t.tenantId, t.id),
    unique('workflow_node_run_attempt_uq').on(t.tenantId, t.runId, t.node, t.attempt),
    foreignKey({
      name: 'workflow_node_run_run_fk',
      columns: [t.tenantId, t.runId],
      foreignColumns: [workflowRun.tenantId, workflowRun.id],
    }).onDelete('cascade'),
    check('workflow_node_run_attempt_check', sql`${t.attempt} >= 1`),
    check(
      'workflow_node_run_state_check',
      sql`${t.state} in ('started', 'waiting', 'succeeded', 'failed')`,
    ),
    index('workflow_node_run_asks_idx')
      .on(t.tenantId, t.startedAt)
      .where(sql`${t.state} = 'waiting' and ${t.asks} is not null`),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** What a receiver says while it works, one row for each request (007 design D4). */
export const workflowNodeLog = pgTable(
  'workflow_node_log',
  {
    tenantId: text('tenant_id').notNull(),
    nodeRunId: uuid('node_run_id').notNull(),
    seq: integer('seq').notNull(),
    receivedAt: moment('received_at').notNull(),
    /** Its lines and links. No operation gives them until `shown`. */
    content: jsonb('content').notNull(),
    /** The worker hid the secrets. */
    shown: boolean('shown').notNull().default(false),
  },
  (t) => [
    primaryKey({ name: 'workflow_node_log_pk', columns: [t.tenantId, t.nodeRunId, t.seq] }),
    foreignKey({
      name: 'workflow_node_log_node_run_fk',
      columns: [t.tenantId, t.nodeRunId],
      foreignColumns: [workflowNodeRun.tenantId, workflowNodeRun.id],
    }).onDelete('cascade'),
    check('workflow_node_log_seq_check', sql`${t.seq} >= 1`),
    index('workflow_node_log_hidden_idx')
      .on(t.tenantId, t.nodeRunId)
      .where(sql`not ${t.shown}`),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** An answer never changes, and a person has one (055 design D1). `tayzu_app` cannot update it. */
export const workflowResponse = pgTable(
  'workflow_response',
  {
    tenantId: text('tenant_id').notNull(),
    nodeRunId: uuid('node_run_id').notNull(),
    responderType: text('responder_type').notNull(),
    responderId: text('responder_id').notNull(),
    button: text('button').notNull(),
    inputs: jsonb('inputs').notNull(),
    respondedAt: moment('responded_at').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'workflow_response_pk',
      columns: [t.tenantId, t.nodeRunId, t.responderType, t.responderId],
    }),
    foreignKey({
      name: 'workflow_response_node_run_fk',
      columns: [t.tenantId, t.nodeRunId],
      foreignColumns: [workflowNodeRun.tenantId, workflowNodeRun.id],
    }).onDelete('cascade'),
    check('workflow_response_responder_type_check', actorTypeCheck(t.responderType)),
    tenantIsolationPolicy(t.tenantId),
  ],
);

/** The last change of the catalog that the triggers of a tenant saw. */
export const workflowEventCursor = pgTable(
  'workflow_event_cursor',
  {
    tenantId: text('tenant_id').notNull().primaryKey(),
    lastSeq: bigint('last_seq', { mode: 'bigint' }).notNull(),
    updatedAt: moment('updated_at').notNull(),
  },
  (t) => [tenantIsolationPolicy(t.tenantId)],
);

/** Encrypted (006 design D11). `key_id` says which key of the environment opens `wrapped_key`. */
export const workflowSecret = pgTable(
  'workflow_secret',
  {
    tenantId: text('tenant_id').notNull(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    keyId: text('key_id').notNull(),
    wrappedKey: bytea('wrapped_key').notNull(),
    nonce: bytea('nonce').notNull(),
    ciphertext: bytea('ciphertext').notNull(),
    createdAt: moment('created_at').notNull(),
    createdByType: text('created_by_type').notNull(),
    createdById: text('created_by_id').notNull(),
    updatedAt: moment('updated_at').notNull(),
    updatedByType: text('updated_by_type').notNull(),
    updatedById: text('updated_by_id').notNull(),
  },
  (t) => [
    primaryKey({ name: 'workflow_secret_pk', columns: [t.tenantId, t.kind, t.name] }),
    check('workflow_secret_kind_check', sql`${t.kind} in ('secret', 'signing_key')`),
    check('workflow_secret_name_check', sql`char_length(${t.name}) BETWEEN 1 AND 64`),
    check('workflow_secret_created_by_type_check', actorTypeCheck(t.createdByType)),
    check('workflow_secret_updated_by_type_check', actorTypeCheck(t.updatedByType)),
    tenantIsolationPolicy(t.tenantId),
  ],
);
