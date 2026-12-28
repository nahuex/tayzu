/** What the runs ask to people, and what they answered (055 design D1, D2, D6). */
import { UUID_PATTERN } from '@tayzu/catalog/pipeline';

import type { Asks } from '../definition/nodes.js';
import type { PoolClient } from './database.js';
import type { ActorRef } from './runs-repository.js';

/** One request: its id is the one of the node run. */
export interface AskedRow {
  readonly id: string;
  readonly run_id: string;
  readonly asks: Asks;
  readonly caused_by: readonly ActorRef[] | null;
}

/** Also one that ended. */
export async function selectAsked(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<AskedRow | undefined> {
  if (!UUID_PATTERN.test(id)) return undefined;
  const { rows } = await client.query<AskedRow>(
    `select n.id, n.run_id, n.asks, r.caused_by
     from workflow_node_run n
     join workflow_run r on r.tenant_id = n.tenant_id and r.id = n.run_id
     where n.tenant_id = $1 and n.id = $2 and n.asks is not null`,
    [tenantId, id],
  );
  return rows[0];
}

export interface WaitingRow extends AskedRow {
  readonly workflow: string;
  readonly workflow_title: string;
  readonly cause_unknown: boolean;
  readonly node: string;
  readonly title: string | null;
  readonly launched_by_type: ActorRef['type'] | null;
  readonly launched_by_id: string | null;
  readonly started_at: Date;
  readonly deadline: Date;
}

export interface Responder extends ActorRef {
  readonly roles: readonly string[];
  readonly teams: readonly string[];
  readonly userIdentifier?: string;
}

/**
 * Those that name the responder, who did not cause them and did not answer. The oldest first. The
 * filter is here so that many requests for others hide none of theirs; Cerbos decides after it.
 */
export async function selectWaitingFor(
  client: PoolClient,
  tenantId: string,
  { type, id, roles, teams, userIdentifier }: Responder,
  limit: number,
): Promise<readonly WaitingRow[]> {
  const { rows } = await client.query<WaitingRow>(
    `select n.id, n.run_id, n.asks, r.caused_by, r.cause_unknown, w.identifier as workflow,
       w.title as workflow_title,
       n.node, (select one ->> 'title' from jsonb_array_elements(v.definition -> 'nodes') as one
         where one ->> 'identifier' = n.node) as title,
       r.launched_by_type, r.launched_by_id, n.started_at, n.deadline
     from workflow_node_run n
     join workflow_run r on r.tenant_id = n.tenant_id and r.id = n.run_id
     join workflow w on w.tenant_id = r.tenant_id and w.id = r.workflow_id
     join workflow_version v on v.tenant_id = r.tenant_id and v.workflow_id = r.workflow_id
       and v.version = r.version
     where n.tenant_id = $1 and n.state = 'waiting' and n.asks is not null
       and n.reported_at is null and n.deadline > now() and r.finished_at is null
       and (n.asks #> '{responders,roles}' ?| $4::text[]
         or n.asks #> '{responders,teams}' ?| $5::text[]
         or exists (select 1 from jsonb_array_elements_text(n.asks #> '{responders,users}') as named
           where lower(named) = lower($6)))
       and (n.asks -> 'allowLauncher' = 'true' or not coalesce(r.caused_by, '[]')
         @> jsonb_build_array(jsonb_build_object('type', $2::text, 'id', $3::text)))
       and not exists (select 1 from workflow_response a
         where a.tenant_id = n.tenant_id and a.node_run_id = n.id
           and a.responder_type = $2 and a.responder_id = $3)
     order by n.started_at, n.id limit $7`,
    [tenantId, type, id, roles, teams, userIdentifier, limit],
  );
  return rows;
}

/**
 * Call `lockRun` first: the time is the one after that lock. False when it ended, its time too, or
 * they answered before.
 */
export async function isWaitingFor(
  client: PoolClient,
  tenantId: string,
  id: string,
  responder: ActorRef,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `select 1 from workflow_node_run n
     join workflow_run r on r.tenant_id = n.tenant_id and r.id = n.run_id
     where n.tenant_id = $1 and n.id = $2 and n.state = 'waiting' and n.reported_at is null
       and n.deadline > clock_timestamp() and r.finished_at is null
       and not exists (select 1 from workflow_response a
         where a.tenant_id = n.tenant_id and a.node_run_id = n.id
           and a.responder_type = $3 and a.responder_id = $4)`,
    [tenantId, id, responder.type, responder.id],
  );
  return rowCount === 1;
}

export interface ResponseRow {
  readonly node_run_id: string;
  readonly responder_type: ActorRef['type'];
  readonly responder_id: string;
  readonly button: string;
  readonly inputs: unknown;
  readonly responded_at: Date;
}

/** Call `isWaitingFor` first. */
export async function insertResponse(
  client: PoolClient,
  tenantId: string,
  {
    request,
    responder: { type, id },
    button,
    inputs,
  }: {
    readonly request: string;
    readonly responder: ActorRef;
    readonly button: string;
    readonly inputs: unknown;
  },
): Promise<void> {
  await client.query(
    `insert into workflow_response (tenant_id, node_run_id, responder_type, responder_id, button,
       inputs, responded_at)
     values ($1, $2, $3, $4, $5, $6, clock_timestamp())`,
    [tenantId, request, type, id, button, JSON.stringify(inputs)],
  );
}

/** Of one node, or of every node of a run. The oldest first. */
export async function selectResponses(
  client: PoolClient,
  tenantId: string,
  { request, run }: { readonly request?: string; readonly run?: string },
): Promise<readonly ResponseRow[]> {
  const { rows } = await client.query<ResponseRow>(
    `select a.node_run_id, a.responder_type, a.responder_id, a.button, a.inputs, a.responded_at
     from workflow_response a
     join workflow_node_run n on n.tenant_id = a.tenant_id and n.id = a.node_run_id
     where a.tenant_id = $1 and ($2::uuid is null or n.id = $2) and ($3::uuid is null or n.run_id = $3)
     order by a.responded_at, a.responder_id`,
    [tenantId, request, run],
  );
  return rows;
}
