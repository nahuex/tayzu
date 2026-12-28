/**
 * Runs and their steps with any column, for the operations that cancel a run and try it again (007
 * design D1, D2). Import `workflow-world.js` first: it registers the telemetry.
 */
import { randomUUID } from 'node:crypto';

import {
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from '../../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import { link, webhook, type Json } from '../../definition/__fixtures__/definition.js';
import { WAKE_CHANNEL } from '../../queue/channel.js';
import { approval } from './asks.js';
import { manual } from './workflow-world.js';

type Row = Readonly<Record<string, unknown>>;

export const FLOW = 'release';
export const RUN_ID = 'tayzu.workflow.run.id';
const DAY_MS = 86_400_000;

export const ago = (ms: number): Date => new Date(Date.now() - ms);
export const daysAgo = (days: number): Date => ago(days * DAY_MS);

/**
 * `form` -> `first` -> `hook`, and four branches: `slow` and `go`, that let the run go on when they
 * fail, `approve`, that asks people, and `call`, that calls another workflow.
 */
export function flow(form: Json = {}): Json {
  const others = (approval()['nodes'] as Json[]).filter(({ identifier }) =>
    ['approve', 'call'].includes(identifier as string),
  );
  return {
    identifier: FLOW,
    title: 'Release',
    nodes: [
      manual('form', { permissions: { roles: ['member'] }, ...form }),
      webhook('first'),
      webhook('hook'),
      webhook('slow', { onFailure: 'continue' }),
      webhook('go', { onFailure: 'continue' }),
      ...others,
    ],
    connections: [
      link('form', 'first'),
      link('first', 'hook'),
      ...['slow', 'go', 'approve', 'call'].map((node) => link('form', node)),
    ],
  };
}

/** A request of a receiver, as it is stored (007 design D4). */
export interface LogSeed {
  readonly at: Date;
  readonly lines: readonly { readonly level: string; readonly message: string }[];
  readonly source?: 'receiver' | 'tayzu';
  /** False while the worker did not hide the secrets. */
  readonly shown?: boolean;
}

/** Changes of the service `api`, unless it says another entity. */
export interface HistorySeed {
  /** One change for each. */
  readonly by: readonly { readonly type: string; readonly id: string }[];
  readonly at?: Date;
  readonly kind?: 'entity' | 'blueprint';
  readonly blueprint?: string;
  readonly identifier?: string;
}

/** As the driver takes it: JSON is text. */
function toValue(value: unknown): unknown {
  const isJson = typeof value === 'object' && value !== null && !(value instanceof Date);
  return isJson ? JSON.stringify(value) : value;
}

/** Who caused a run, in any order. */
export function causesOf(run: Row | undefined): string[] {
  const causes = (run?.['caused_by'] ?? []) as readonly { type: string; id: string }[];
  return causes.map(({ type, id }) => `${type} ${id}`).sort();
}

export function openManagedRuns() {
  const owner = connectAsOwner(databaseUrl()).$client;

  async function rows(text: string, values: readonly unknown[]): Promise<Row[]> {
    return (await owner.query<Row>(text, [...values])).rows;
  }

  async function insert(table: string, row: Json): Promise<string> {
    const names = Object.keys(row);
    const places = names.map((_name, index) => `$${String(index + 1)}`);
    const text = `insert into ${table} (${names.join(', ')}) values (${places.join(', ')})`;
    await rows(text, Object.values(row).map(toValue));
    return row['id'] as string;
  }

  return {
    /** By hand, and it failed at `hook` five minutes ago, unless `columns` say another thing. */
    async run(tenantId: string, workflow: string, columns: Json = {}): Promise<string> {
      const [found] = await rows(
        'select id from workflow where tenant_id = $1 and identifier = $2',
        [tenantId, workflow],
      );
      const isOpen = ['queued', 'running', 'waiting'].includes(columns['state'] as string);
      return insert('workflow_run', {
        id: randomUUID(),
        tenant_id: tenantId,
        workflow_id: found?.['id'],
        version: 1,
        trigger: 'form',
        trigger_type: 'manual',
        state: 'failed',
        trigger_output: { replicas: 3 },
        created_at: ago(600_000),
        started_at: ago(590_000),
        ...(!isOpen && {
          reason: 'node_failed',
          failed_node: 'hook',
          finished_at: ago(300_000),
          concluded: true,
        }),
        ...columns,
      });
    },

    /** It ended well unless `columns` say another thing. */
    node: (tenantId: string, run: string, node: string, columns: Json = {}): Promise<string> =>
      insert('workflow_node_run', {
        id: randomUUID(),
        tenant_id: tenantId,
        run_id: run,
        node,
        state: 'succeeded',
        started_at: ago(400_000),
        ...columns,
      }),

    /** The next request of a step. */
    async log(tenantId: string, nodeRun: string, seed: LogSeed): Promise<void> {
      const { at, lines, source = 'receiver', shown = true } = seed;
      await rows(
        `insert into workflow_node_log (tenant_id, node_run_id, seq, received_at, content, shown)
         select $1, $2, coalesce(max(seq), 0) + 1, $3, $4, $5 from workflow_node_log
          where tenant_id = $1 and node_run_id = $2`,
        [tenantId, nodeRun, at, JSON.stringify({ source, lines }), shown],
      );
    },

    /** As the worker does when it hid the secrets. */
    show: (nodeRun: string) =>
      rows('update workflow_node_log set shown = true where node_run_id = $1', [nodeRun]),

    /** In the history of the catalog, after what is there. */
    async history(tenantId: string, seed: HistorySeed): Promise<void> {
      const { by, at = new Date(), kind = 'entity', blueprint = 'service' } = seed;
      await rows(
        `with last as (
           insert into catalog_tenant_sequence (tenant_id, last_seq)
           values ($1, jsonb_array_length($2::jsonb))
           on conflict (tenant_id) do update
             set last_seq = catalog_tenant_sequence.last_seq + excluded.last_seq
           returning last_seq
         )
         insert into catalog_change_event (tenant_id, seq, occurred_at, actor_type, actor_id,
           action, resource_kind, blueprint_identifier, resource_identifier, version,
           changed_fields, snapshot)
         select $1, last_seq - jsonb_array_length($2::jsonb) + place, $3, actor->>'type',
                actor->>'id', 'updated', $4, $5, $6, 1, '{}', '{}'
           from last, jsonb_array_elements($2::jsonb) with ordinality as given(actor, place)`,
        [tenantId, JSON.stringify(by), at, kind, blueprint, seed.identifier ?? 'api'],
      );
    },

    /** When the last change of the catalog was, as the API says it. */
    async lastChangeAt(tenantId: string): Promise<string> {
      const [last] = await rows(
        'select occurred_at from catalog_change_event where tenant_id = $1 order by seq desc limit 1',
        [tenantId],
      );
      return (last?.['occurred_at'] as Date).toISOString();
    },

    /**
     * One each minute, the first one now. One of each 100 failed, one of each 1,000 is of a schedule,
     * and one of each 500 is of `launcher`. The planner knows them.
     */
    async manyRuns(
      tenantId: string,
      workflow: string,
      { count, launcher }: { readonly count: number; readonly launcher: string },
    ): Promise<void> {
      await rows(
        `insert into workflow_run (id, tenant_id, workflow_id, version, trigger, trigger_type, state,
           trigger_output, launched_by_type, launched_by_id, created_at, started_at, finished_at,
           concluded)
         select gen_random_uuid(), $1, w.id, 1, 'form',
                case when i % 1000 = 0 then 'schedule' else 'manual' end,
                case when i % 100 = 0 then 'failed' else 'succeeded' end, '{}', 'user',
                case when i % 500 = 0 then $4 else 'u-seed' end, at, at, at, true
           from workflow w, generate_series(0, $3::integer - 1) as i,
                lateral (select now() - i * interval '1 minute' as at) as moment
          where w.tenant_id = $1 and w.identifier = $2`,
        [tenantId, workflow, count, launcher],
      );
      await rows('analyze workflow_run', []);
    },

    /** Its workflows, with their runs. */
    forget: (tenantId: string) => rows('delete from workflow where tenant_id = $1', [tenantId]),

    async change(run: string, columns: Json): Promise<void> {
      const names = Object.keys(columns).map((name, index) => `${name} = $${String(index + 2)}`);
      const values = Object.values(columns).map(toValue);
      await rows(`update workflow_run set ${names.join(', ')} where id = $1`, [run, ...values]);
    },

    /** Version 2 of a workflow, that is the current one from now on. */
    async publish(tenantId: string, definition: Json): Promise<void> {
      await rows(
        `with changed as (
           update workflow set version = 2 where tenant_id = $1 and identifier = $2 returning id
         )
         insert into workflow_version (tenant_id, workflow_id, version, definition, created_at,
           created_by_type, created_by_id)
         select $1, id, 2, $3, now(), 'user', 'u-seed' from changed
         on conflict (tenant_id, workflow_id, version) do update set definition = excluded.definition`,
        [tenantId, definition['identifier'], JSON.stringify(definition)],
      );
    },

    remove: (node: string) => rows('delete from workflow_node_run where id = $1', [node]),

    /** The run and its steps, the oldest first. */
    async stored(run: string) {
      const [runs, nodes] = await Promise.all([
        rows('select * from workflow_run where id = $1', [run]),
        rows('select * from workflow_node_run where run_id = $1 order by started_at, id', [run]),
      ]);
      return { run: runs[0], nodes };
    },

    /** Whether the workers were told that there is work, at most a second after `work`. */
    async wakes(work: () => Promise<unknown>): Promise<boolean> {
      const client = await owner.connect();
      try {
        await client.query(`listen ${WAKE_CHANNEL}`);
        const told = new Promise<boolean>((resolve) => {
          client.once('notification', () => {
            resolve(true);
          });
        });
        await work();
        const late = new Promise<boolean>((resolve) => {
          setTimeout(resolve, 1000, false);
        });
        return await Promise.race([told, late]);
      } finally {
        await client.query(`unlisten ${WAKE_CHANNEL}`);
        client.release();
      }
    },

    close: () => endQuietly(owner),
  };
}

export type ManagedRuns = ReturnType<typeof openManagedRuns>;
