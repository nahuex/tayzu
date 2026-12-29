/**
 * What starts a run without a person: the changes of the catalog and the schedules (006 design D5).
 * The two first questions are across tenants, as `tayzu_workflows`; the rest, as `tayzu_app`.
 */
import type { RunResult } from '../definition/composition.js';
import { RULE_RESULT, TIMER_EVENT } from '../definition/nodes.js';
import { NOW, notBeingDeleted } from '@tayzu/db/worker';

import type { Pool, PoolClient } from './database.js';
import type { ActorRef } from './runs-repository.js';

/** A bigint, as text. */
export type Seq = string;

const MAX_TENANTS = 100;

/** Those with changes that nobody read, first the ones of `past` that had their turn longest ago. */
export async function selectTenantsWithEvents(
  pool: Pool,
  past: readonly string[],
): Promise<readonly string[]> {
  const { rows } = await pool.query<{ tenant_id: string }>(
    `select s.tenant_id
     from catalog_tenant_sequence s
     left join workflow_event_cursor c on c.tenant_id = s.tenant_id
     where s.last_seq > coalesce(c.last_seq, -1)
       and exists (select 1 from workflow_trigger t
         where t.tenant_id = s.tenant_id and t.type = 'event' and t.published)
       and ${notBeingDeleted('s.tenant_id')}
     order by array_position($1::text[], s.tenant_id) nulls first, s.tenant_id
     limit ${String(MAX_TENANTS)}`,
    [past],
  );
  return rows.map(({ tenant_id }) => tenant_id);
}

export async function selectTenantsWithSchedules(
  pool: Pool,
  now: Date | undefined,
): Promise<readonly string[]> {
  const { rows } = await pool.query<{ tenant_id: string }>(
    `select t.tenant_id from workflow_trigger t
     where t.type = 'schedule' and t.published and t.next_at <= ${NOW}
       and ${notBeingDeleted('t.tenant_id')}
     group by t.tenant_id order by min(t.next_at) limit ${String(MAX_TENANTS)}`,
    [now],
  );
  return rows.map(({ tenant_id }) => tenant_id);
}

/** A published trigger, with the current version of its workflow. */
export interface PublishedTrigger {
  readonly workflowId: string;
  readonly version: number;
  readonly identifier: string;
}

export interface EventTriggerRow extends PublishedTrigger {
  readonly blueprint: string;
  /** It sees the changes after this one. */
  readonly afterSeq: Seq;
}

export async function selectEventTriggers(
  client: PoolClient,
  tenantId: string,
): Promise<readonly EventTriggerRow[]> {
  const { rows } = await client.query<EventTriggerRow>(
    `select t.workflow_id as "workflowId", w.version, t.identifier,
       t.blueprint_identifier as blueprint, t.after_seq as "afterSeq"
     from workflow_trigger t
     join workflow w on w.tenant_id = t.tenant_id and w.id = t.workflow_id
     where t.tenant_id = $1 and t.type = 'event' and t.published
     order by t.workflow_id, t.identifier`,
    [tenantId],
  );
  return rows;
}

export async function selectDefinitions(
  client: PoolClient,
  tenantId: string,
  workflowIds: readonly string[],
): Promise<ReadonlyMap<string, unknown>> {
  const { rows } = await client.query<{ id: string; definition: unknown }>(
    `select w.id, v.definition from workflow w
     join workflow_version v on v.tenant_id = w.tenant_id and v.workflow_id = w.id
       and v.version = w.version
     where w.tenant_id = $1 and w.id = any($2::uuid[])`,
    [tenantId, workflowIds],
  );
  return new Map(rows.map(({ id, definition }) => [id, definition]));
}

export interface EventProgress {
  /** Null when nobody read an event of this tenant. */
  readonly cursor: Seq | null;
  /** Of the last change in the catalog. */
  readonly last: Seq;
}

export async function selectEventProgress(
  client: PoolClient,
  tenantId: string,
): Promise<EventProgress> {
  const { rows } = await client.query<EventProgress>(
    `select s.last_seq as last, c.last_seq as cursor
     from catalog_tenant_sequence s
     left join workflow_event_cursor c on c.tenant_id = s.tenant_id
     where s.tenant_id = $1`,
    [tenantId],
  );
  return rows[0] ?? { cursor: null, last: '0' };
}

/** Who made one of the changes behind an event, or who caused the run that made it. */
export interface Cause {
  /** How many runs came before one that this change starts. */
  readonly chain: number;
  /** Null when nobody knows. */
  readonly causedBy: readonly ActorRef[] | null;
  readonly causeUnknown: boolean;
}

interface EventRow {
  readonly seq: Seq;
  readonly occurredAt: Date;
  readonly blueprint: string;
  readonly identifier: string;
  /** Of an entity, itself. Of a result, the changes of its entity: none when only time passed. */
  readonly causes: readonly Cause[];
}

export interface EntityEventRow extends EventRow {
  readonly kind: 'entity';
  readonly action: 'created' | 'updated' | 'status_updated' | 'deleted' | 'timer_expired';
  readonly snapshot: EntitySnapshot & { readonly timer?: { readonly property: string } };
  /** Of the change before of the same name. */
  readonly previous: EntitySnapshot | null;
}

/** The result of a rule changed (013 design D1). */
export interface ResultEventRow extends EventRow {
  readonly kind: 'rule_result';
  readonly snapshot: ResultSnapshot;
  /** The entity as its last change left it, or null when it was deleted. */
  readonly impacted: EntitySnapshot | null;
}

export type CatalogEventRow = EntityEventRow | ResultEventRow;

/** As the catalog writes it. */
export interface ResultSnapshot {
  readonly title: string;
  readonly blueprint: string;
  readonly entity: string;
  readonly scorecard: string;
  readonly rule: string;
  readonly level: string;
  /** Null when a date came, and nothing changed (057 design D3). */
  readonly before: Readonly<Record<string, unknown>> | null;
  readonly after: Readonly<Record<string, unknown>>;
  /** There were more changes than the ones of `causes`. */
  readonly moreCauses?: boolean;
  /** Only when a date came: which one. */
  readonly timer?: { readonly property: string };
}

/** As the catalog writes it. */
export interface EntitySnapshot {
  readonly title: string;
  readonly icon?: string;
  readonly spec: { readonly properties: unknown; readonly relations: unknown };
  readonly status?: unknown;
}

export interface EventsPage {
  readonly blueprints: readonly string[];
  readonly after: Seq;
  readonly until: Seq;
  readonly limit: number;
}

/** The changes of the entities of `blueprints`, or of the results of rules, the oldest first. */
export async function selectEvents(
  client: PoolClient,
  tenantId: string,
  { blueprints, after, until, limit }: EventsPage,
): Promise<readonly CatalogEventRow[]> {
  const { rows } = await client.query<CatalogEventRow>(
    `select e.seq, e.occurred_at as "occurredAt", e.action, e.resource_kind as kind,
       e.blueprint_identifier as blueprint, e.resource_identifier as identifier, e.snapshot,
       p.snapshot as previous, i.snapshot as impacted, c.causes
     from catalog_change_event e
     left join lateral (
       select b.snapshot from catalog_change_event b
       where b.tenant_id = e.tenant_id and b.blueprint_identifier = e.blueprint_identifier
         and b.resource_identifier = e.resource_identifier and b.resource_kind = 'entity'
         and b.seq < e.seq
       order by b.seq desc limit 1
     ) p on e.resource_kind = 'entity' and e.action in ('updated', 'status_updated')
     left join lateral (
       select b.action, b.snapshot from catalog_change_event b
       where b.tenant_id = e.tenant_id and b.blueprint_identifier = e.snapshot ->> 'blueprint'
         and b.resource_identifier = e.snapshot ->> 'entity' and b.resource_kind = 'entity'
       order by b.seq desc limit 1
     ) i on e.resource_kind = 'rule_result' and i.action <> 'deleted'
     cross join lateral (
       select coalesce(jsonb_agg(jsonb_build_object(
         -- After an hour it is a repetition that somebody wants, as a schedule (060 design D3).
         'chain', case when e.occurred_at - m.occurred_at < interval '1 hour'
           then coalesce(r.chain + 1, 0) else 0 end,
         'causeUnknown', coalesce(r.cause_unknown, (m.cause -> 'unknown')::boolean, false), 'causedBy',
         -- The run has the last word: somebody can join it later. The change has it when the run is gone.
         case when m.actor_type = 'workflow' and r.id is not null then r.caused_by
           when m.cause is not null then m.cause -> 'by'
           when m.on_behalf_of_id is null then jsonb_build_array(
             jsonb_build_object('type', m.actor_type, 'id', m.actor_id))
           else jsonb_build_array(
             jsonb_build_object('type', m.actor_type, 'id', m.actor_id),
             jsonb_build_object('type', m.on_behalf_of_type, 'id', m.on_behalf_of_id))
         end) order by m.seq), '[]') as causes
       from catalog_change_event m
       -- The id of a workflow's actor is '<workflow>:<run>'.
       left join workflow_run r on r.tenant_id = m.tenant_id
         and r.id = case when m.actor_type = 'workflow'
           then split_part(m.actor_id, ':', 2)::uuid end
       where m.tenant_id = e.tenant_id and m.seq = any(case
         -- Who set a timer, and not the time.
         when e.action = 'timer_expired' and e.resource_kind = 'entity'
           then array[(e.snapshot #>> '{timer,setSeq}')::bigint]
         when e.resource_kind = 'entity' then array[e.seq]
         else array(select jsonb_array_elements_text(e.snapshot -> 'causes')::bigint) end)
     ) c
     where e.tenant_id = $1 and e.seq > $2 and e.seq <= $3
       and e.resource_kind in ('entity', 'rule_result') and e.blueprint_identifier = any($4::text[])
     order by e.seq limit $5`,
    [tenantId, after, until, blueprints, limit],
  );
  return rows;
}

/** Those whose results of rules can have changed, as `selectTenantsWithEvents`. */
export async function selectTenantsWithResults(
  pool: Pool,
  past: readonly string[],
  now: Date | undefined,
): Promise<readonly string[]> {
  const { rows } = await pool.query<{ tenant_id: string }>(
    `select c.tenant_id
     from catalog_rule_result_cursor c
     left join catalog_tenant_sequence s on s.tenant_id = c.tenant_id
     where (s.last_seq > c.last_seq or c.next_at <= ${NOW})
       and ${notBeingDeleted('c.tenant_id')}
     order by array_position($2::text[], c.tenant_id) nulls first, c.tenant_id
     limit ${String(MAX_TENANTS)}`,
    [now, past],
  );
  return rows.map(({ tenant_id }) => tenant_id);
}

/** Those whose dates of rules can have changed, as `selectTenantsWithEvents` (057 design D2). */
export async function selectTenantsWithDeadlines(
  pool: Pool,
  past: readonly string[],
  now: Date | undefined,
): Promise<readonly string[]> {
  const { rows } = await pool.query<{ tenant_id: string }>(
    `select c.tenant_id
     from catalog_rule_deadline_cursor c
     left join catalog_tenant_sequence s on s.tenant_id = c.tenant_id
     where (s.last_seq > c.last_seq or c.next_at <= ${NOW})
       and ${notBeingDeleted('c.tenant_id')}
     order by array_position($2::text[], c.tenant_id) nulls first, c.tenant_id
     limit ${String(MAX_TENANTS)}`,
    [now, past],
  );
  return rows.map(({ tenant_id }) => tenant_id);
}

/** Those with a reminder or a date of a rule that came, as `selectTenantsWithEvents`. */
export async function selectTenantsWithNotices(
  pool: Pool,
  past: readonly string[],
  now: Date | undefined,
): Promise<readonly string[]> {
  const { rows } = await pool.query<{ tenant_id: string }>(
    `select t.tenant_id from (
       select distinct tenant_id from catalog_rule_deadline where notice_at <= ${NOW}
     ) t
     where ${notBeingDeleted('t.tenant_id')}
     order by array_position($2::text[], t.tenant_id) nulls first, t.tenant_id
     limit ${String(MAX_TENANTS)}`,
    [now, past],
  );
  return rows.map(({ tenant_id }) => tenant_id);
}

/** Those whose calculations have something to do, as `selectTenantsWithEvents`. */
export async function selectTenantsWithCalculations(
  pool: Pool,
  past: readonly string[],
  now: Date | undefined,
): Promise<readonly string[]> {
  const { rows } = await pool.query<{ tenant_id: string }>(
    `select c.tenant_id
     from catalog_calculation_cursor c
     left join catalog_tenant_sequence s on s.tenant_id = c.tenant_id
     where (s.last_seq > c.last_seq or c.next_at <= ${NOW})
       and ${notBeingDeleted('c.tenant_id')}
     order by array_position($2::text[], c.tenant_id) nulls first, c.tenant_id
     limit ${String(MAX_TENANTS)}`,
    [now, past],
  );
  return rows.map(({ tenant_id }) => tenant_id);
}

/** Those with a timer that ended, as `selectTenantsWithEvents`. */
export async function selectTenantsWithTimers(
  pool: Pool,
  past: readonly string[],
  now: Date | undefined,
): Promise<readonly string[]> {
  const { rows } = await pool.query<{ tenant_id: string }>(
    `select t.tenant_id from (
       select distinct tenant_id from catalog_timer where ends_at <= ${NOW}
     ) t
     where ${notBeingDeleted('t.tenant_id')}
     order by array_position($2::text[], t.tenant_id) nulls first, t.tenant_id
     limit ${String(MAX_TENANTS)}`,
    [now, past],
  );
  return rows.map(({ tenant_id }) => tenant_id);
}

/** Whether something starts with the result of a rule. */
export async function hasResultTrigger(client: PoolClient, tenantId: string): Promise<boolean> {
  const { rows } = await client.query(
    `select 1 from workflow_trigger
     where tenant_id = $1 and type = 'event' and published and blueprint_identifier = $2 limit 1`,
    [tenantId, RULE_RESULT],
  );
  return rows.length > 0;
}

/** Whether something starts with a date of a rule. */
export async function hasNoticeTrigger(client: PoolClient, tenantId: string): Promise<boolean> {
  const { rows } = await client.query(
    `select 1 from workflow_trigger t
     join workflow w on w.tenant_id = t.tenant_id and w.id = t.workflow_id
     join workflow_version v on v.tenant_id = w.tenant_id and v.workflow_id = w.id
       and v.version = w.version
     where t.tenant_id = $1 and t.type = 'event' and t.published and t.blueprint_identifier = $2
       and jsonb_path_exists(v.definition, '$.nodes[*].config.event ? (
         @.blueprintIdentifier == $blueprint && @.type == $type)',
         jsonb_build_object('blueprint', $2::text, 'type', $3::text))
     limit 1`,
    [tenantId, RULE_RESULT, TIMER_EVENT],
  );
  return rows.length > 0;
}

/** Whether `count` changes of results wait to be read. */
export async function hasUnreadResults(
  client: PoolClient,
  tenantId: string,
  count: number,
): Promise<boolean> {
  const { rows } = await client.query(
    `select 1 from catalog_change_event e
     where e.tenant_id = $1 and e.resource_kind = 'rule_result' and e.seq > coalesce(
       (select last_seq from workflow_event_cursor where tenant_id = $1), -1)
     order by e.seq offset $2 limit 1`,
    [tenantId, count - 1],
  );
  return rows.length > 0;
}

/** False when another worker moved it from `from`. */
export async function moveCursor(
  client: PoolClient,
  tenantId: string,
  { from, to }: { readonly from: Seq | null; readonly to: Seq },
): Promise<boolean> {
  const { rowCount } =
    from === null
      ? await client.query(
          `insert into workflow_event_cursor (tenant_id, last_seq, updated_at)
           values ($1, $2, now()) on conflict do nothing`,
          [tenantId, to],
        )
      : await client.query(
          `update workflow_event_cursor set last_seq = $3, updated_at = now()
           where tenant_id = $1 and last_seq = $2`,
          [tenantId, from, to],
        );
  return rowCount === 1;
}

export interface TriggerProblem {
  readonly trigger: string;
  readonly reason: 'condition_failed' | 'condition_timeout' | 'queue_full';
  /** When the change was made, or the run before ended. */
  readonly at: string;
}

export interface WorkflowNotes {
  readonly problem?: TriggerProblem;
  /** The changes that were too old. */
  readonly skipped: number;
}

export async function saveNotes(
  client: PoolClient,
  tenantId: string,
  workflowId: string,
  { problem, skipped }: WorkflowNotes,
): Promise<void> {
  await client.query(
    `update workflow set last_problem = coalesce($3::jsonb, last_problem),
       skipped_events = skipped_events + $4
     where tenant_id = $1 and id = $2`,
    [tenantId, workflowId, problem && JSON.stringify(problem), skipped],
  );
}

export interface DueSchedule extends PublishedTrigger {
  readonly nextAt: Date;
}

export async function selectDueSchedules(
  client: PoolClient,
  tenantId: string,
  { now, limit }: { readonly now: Date | undefined; readonly limit: number },
): Promise<{ readonly now: Date; readonly due: readonly DueSchedule[] }> {
  const { rows } = await client.query<DueSchedule & { readonly now: Date }>(
    `select t.workflow_id as "workflowId", w.version, t.identifier, t.next_at as "nextAt",
       ${NOW} as now
     from workflow_trigger t
     join workflow w on w.tenant_id = t.tenant_id and w.id = t.workflow_id
     where t.tenant_id = $2 and t.type = 'schedule' and t.published and t.next_at <= ${NOW}
     order by t.next_at, t.workflow_id, t.identifier limit $3`,
    [now, tenantId, limit],
  );
  return { now: rows[0]?.now ?? new Date(), due: rows };
}

export async function setNextTime(
  client: PoolClient,
  tenantId: string,
  { workflowId, identifier }: PublishedTrigger,
  nextAt: Date,
): Promise<void> {
  await client.query(
    `update workflow_trigger set next_at = $4
     where tenant_id = $1 and workflow_id = $2 and identifier = $3`,
    [tenantId, workflowId, identifier, nextAt],
  );
}

/** Those with a run that ended and was not concluded, as `selectTenantsWithEvents`. */
export async function selectTenantsWithEndedRuns(
  pool: Pool,
  past: readonly string[],
): Promise<readonly string[]> {
  const { rows } = await pool.query<{ tenant_id: string }>(
    `select r.tenant_id from workflow_run r
     where r.finished_at is not null and not r.concluded and ${notBeingDeleted('r.tenant_id')}
     group by r.tenant_id
     order by array_position($1::text[], r.tenant_id) nulls first, r.tenant_id
     limit ${String(MAX_TENANTS)}`,
    [past],
  );
  return rows.map(({ tenant_id }) => tenant_id);
}

/**
 * The published triggers that wait for that end of a workflow. The database looks for it, and once
 * in each definition: together they can be tens of megabytes.
 */
export async function selectRunTriggers(
  client: PoolClient,
  tenantId: string,
  { sourceWorkflow, result }: { readonly sourceWorkflow: string; readonly result: RunResult },
): Promise<readonly PublishedTrigger[]> {
  const { rows } = await client.query<PublishedTrigger>(
    `select w.id as "workflowId", w.version, t.identifier
     from (select distinct workflow_id from workflow_trigger
       where tenant_id = $1 and source_workflow = $2 and type = 'run' and published) as f
     join workflow w on w.tenant_id = $1 and w.id = f.workflow_id
     join workflow_version v on v.tenant_id = $1 and v.workflow_id = w.id and v.version = w.version
     cross join lateral jsonb_array_elements(v.definition -> 'nodes') as node
     join workflow_trigger t on t.tenant_id = $1 and t.workflow_id = w.id
       and t.identifier = node ->> 'identifier'
     where t.source_workflow = $2 and t.type = 'run' and t.published
       -- Without results, all of them.
       and coalesce(node #> '{config,results}' ? $3, true)
     order by w.id, t.identifier`,
    [tenantId, sourceWorkflow, result],
  );
  return rows;
}
