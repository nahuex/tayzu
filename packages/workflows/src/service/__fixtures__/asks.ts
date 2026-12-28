/**
 * Runs that wait for people, as rows (055 design D1, D2), for the operations that list them, answer
 * them and show them. Import `workflow-world.js` first: it registers the telemetry.
 */
import { randomUUID } from 'node:crypto';

import { expect } from 'vitest';

import {
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from '../../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import {
  graph,
  link,
  MARKER,
  webhook,
  type Json,
} from '../../definition/__fixtures__/definition.js';
import { parseDefinition } from '../../definition/parse.js';
import type { ListInputsOutput } from '../workflow-inputs.js';
import { manual, person, type Caller } from './workflow-world.js';

export const APPROVAL = 'approval';
/** The team that `approval` names. */
export const PLATFORM = 'platform';

type Actor = { readonly type: string; readonly id: string };
type Row = Readonly<Record<string, unknown>>;

/** Method signatures with `unknown` inputs, because the tests also send malformed ones. */
export interface WorkflowInputs {
  list(context: unknown, input: unknown): Promise<ListInputsOutput>;
  respond(context: unknown, input: unknown): Promise<{ readonly decided: boolean }>;
}

export interface Answer {
  readonly by: Actor;
  readonly button: string;
  readonly inputs?: Json;
  readonly ageSeconds?: number;
}

export interface AskSeed {
  /** Changes to the configuration of the node, only in what the run stored. */
  readonly config?: Json;
  readonly description?: string;
  readonly node?: 'approve' | 'confirm';
  /** Of another node, a new run otherwise. */
  readonly run?: string;
  readonly ageSeconds?: number;
  readonly launchedBy?: Actor;
  readonly causedBy?: readonly Actor[];
  readonly triggerType?: 'manual' | 'event' | 'schedule' | 'workflow' | 'run';
  readonly runState?: string;
  readonly state?: string;
  /** A day by default, and negative when it passed. */
  readonly endsInMs?: number;
  readonly report?: Json;
  readonly answers?: readonly Answer[];
}

export interface Ask {
  readonly run: string;
  /** The id of the node run. */
  readonly request: string;
}

export const outlet = (identifier: string, numOfResponders: number): Json => ({
  evaluationMethod: 'button',
  identifier,
  numOfResponders,
});

export const BUTTONS = [
  { identifier: 'approve', label: 'Approve', variant: 'primary' },
  { identifier: 'reject', label: 'Reject', variant: 'danger' },
];

/** Asks two people of `platform` to approve, or one to reject. */
const ASKING: Json = {
  type: 'INPUT',
  description: 'Deploy {{ .outputs.trigger.service }}?',
  userInputs: {
    properties: {
      note: { type: 'string', title: 'Note', description: 'Why' },
      tickets: { type: 'integer', title: 'Tickets', minimum: 0, default: 1 },
    },
    required: ['note'],
    order: ['note', 'tickets'],
    buttons: BUTTONS,
  },
  outlets: [outlet('approve', 2), outlet('reject', 1)],
  responders: { teams: [PLATFORM] },
};

/** `form` -> `approve` -> `confirm`, which has no title -> `call` -> `hook`. */
export function approval(config: Json = {}): Json {
  const approved = { sourceOutletIdentifier: 'approve' };
  return {
    identifier: APPROVAL,
    title: 'Deploy with approval',
    nodes: [
      manual('form', { permissions: { roles: ['member'] } }),
      { identifier: 'approve', title: 'Approve the deploy', config: { ...ASKING, ...config } },
      { identifier: 'confirm', config: { ...ASKING, ...config } },
      {
        identifier: 'call',
        config: {
          type: 'EXECUTE_WORKFLOW',
          workflowIdentifier: 'create-environment',
          triggerIdentifier: 'called',
        },
      },
      webhook('hook'),
    ],
    connections: [
      link('form', 'approve'),
      link('approve', 'confirm', approved),
      link('confirm', 'call', approved),
      link('call', 'hook'),
    ],
  };
}

/** `workflow_node_run.asks`, as `parseDefinition` gives its parts. */
function asksOf(config: Json, description: string): Json {
  // Alone: the buttons of `config` can be others than those of `approval`.
  const ask = { identifier: 'ask', config: { ...ASKING, ...config } };
  const definition = graph([manual('form'), ask], [link('form', 'ask')]);
  const node = parseDefinition(definition).nodes.find(({ identifier }) => identifier === 'ask');
  if (node?.config.type !== 'INPUT') throw new Error('The definition has no node that asks');
  const { userInputs, outlets, responders, allowLauncher } = node.config;
  const { buttons, ...form } = userInputs;
  return { description, userInputs: form, buttons, outlets, responders, allowLauncher };
}

/** A member of `platform`, whom the node names. */
export function responder(tenantId: string, who: Parameters<typeof person>[1] = {}): Caller {
  return person(tenantId, { role: 'member', teams: [PLATFORM], ...who });
}

/** What an operation gave, or the code of its error. */
export function outcomeOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.catch((error: unknown) => (error as { code?: unknown }).code ?? error);
}

export function openAsks() {
  const owner = connectAsOwner(databaseUrl()).$client;

  async function rows(text: string, values: readonly unknown[]): Promise<Row[]> {
    return (await owner.query<Row>(text, [...values])).rows;
  }

  async function answered(tenantId: string, request: string, answers: readonly Answer[]) {
    for (const { by, button, inputs = {}, ageSeconds = 60 } of answers) {
      await rows(
        `insert into workflow_response (tenant_id, node_run_id, responder_type, responder_id, button,
           inputs, responded_at)
         values ($1, $2, $3, $4, $5, $6, now() - $7::double precision * interval '1 second')`,
        [tenantId, request, by.type, by.id, button, JSON.stringify(inputs), ageSeconds],
      );
    }
  }

  /** How many sessions wait for a lock of `pid`, also behind another one that waits for it. */
  async function blockedBy(pid: number): Promise<number> {
    const [found] = await rows(
      `with recursive held (pid) as (
         select $1::integer
         union
         select a.pid from held, pg_stat_activity a where held.pid = any (pg_blocking_pids(a.pid))
       )
       select count(*)::integer - 1 as blocked from held`,
      [pid],
    );
    return found?.['blocked'] as number;
  }

  return {
    /**
     * A node of a run of `approval` that waits for people. What nobody may see of the run has
     * `MARKER`: its inputs, and the output of another node.
     */
    async wait(tenantId: string, seed: AskSeed = {}): Promise<Ask> {
      const request = randomUUID();
      const run = seed.run ?? randomUUID();
      const runState = seed.runState ?? 'waiting';
      const age = seed.ageSeconds ?? 600;
      const endsInMs = seed.endsInMs ?? 86_400_000;
      if (seed.run === undefined) {
        await rows(
          `insert into workflow_run (id, tenant_id, workflow_id, version, trigger, trigger_type,
             state, trigger_output, launched_by_type, launched_by_id, caused_by, created_at,
             started_at, finished_at, wait_until)
           select $1, $2, w.id, 1, 'form', $4, $5::text, $6, $7, $8, $9, at, at,
                  case when $5::text in ('succeeded', 'failed') then now() end,
                  case when $5::text = 'waiting' then now() + $11::double precision * interval '1 ms' end
             from workflow w,
                  (select now() - $10::double precision * interval '1 second' as at) as moment
            where w.tenant_id = $2 and w.identifier = $3`,
          [
            run,
            tenantId,
            APPROVAL,
            seed.triggerType ?? 'manual',
            runState,
            JSON.stringify({ secretInput: MARKER }),
            seed.launchedBy?.type ?? null,
            seed.launchedBy?.id ?? null,
            seed.causedBy === undefined ? null : JSON.stringify(seed.causedBy),
            age,
            endsInMs,
          ],
        );
        await rows(
          `insert into workflow_node_run (id, tenant_id, run_id, node, state, output, started_at,
             finished_at)
           values (gen_random_uuid(), $1, $2, 'hook', 'succeeded', $3, now(), now())`,
          [tenantId, run, JSON.stringify({ body: MARKER })],
        );
      }
      const state = seed.state ?? 'waiting';
      await rows(
        `insert into workflow_node_run (id, tenant_id, run_id, node, state, asks, report,
           reported_at, deadline, started_at, finished_at)
         values ($1, $2, $3, $4, $5::text, $6, $7::jsonb, case when $7::jsonb is not null then now() end,
           now() + $8::double precision * interval '1 ms',
           now() - $9::double precision * interval '1 second',
           case when $5::text in ('succeeded', 'failed') then now() end)`,
        [
          request,
          tenantId,
          run,
          seed.node ?? 'approve',
          state,
          JSON.stringify(asksOf(seed.config ?? {}, seed.description ?? 'Deploy api?')),
          seed.report === undefined ? null : JSON.stringify(seed.report),
          endsInMs,
          age,
        ],
      );
      await answered(tenantId, request, seed.answers ?? []);
      return { run, request };
    },

    /** The run that the node `call` of `run` created: it has the id of that node. */
    async called(tenantId: string, run: string, workflow: string, launchedBy: Actor) {
      const [node] = await rows(
        `insert into workflow_node_run (id, tenant_id, run_id, node, state, started_at)
         values (gen_random_uuid(), $1, $2, 'call', 'waiting', now()) returning id`,
        [tenantId, run],
      );
      const id = node?.['id'] as string;
      const create = () =>
        rows(
          `insert into workflow_run (id, tenant_id, workflow_id, version, trigger, trigger_type,
             state, trigger_output, launched_by_type, launched_by_id, chain, created_at)
           select $1, $2, w.id, 1, 'called', 'workflow', 'queued', '{}', $4, $5, 1, now()
             from workflow w where w.tenant_id = $2 and w.identifier = $3`,
          [id, tenantId, workflow, launchedBy.type, launchedBy.id],
        );
      return { id, create };
    },

    /** The run, the node that asks and its answers, the oldest first. */
    async stored({ run, request }: Ask) {
      const [runs, nodes, responses] = await Promise.all([
        rows('select * from workflow_run where id = $1', [run]),
        rows('select * from workflow_node_run where id = $1', [request]),
        rows('select * from workflow_response where node_run_id = $1 order by responded_at', [
          request,
        ]),
      ]);
      return { run: runs[0], node: nodes[0], responses };
    },

    /** Whether the time of the node ended, by the clock of the database. */
    async isLate({ request }: Ask): Promise<unknown> {
      const text = `select clock_timestamp() > deadline as late from workflow_node_run where id = $1`;
      return (await rows(text, [request]))[0]?.['late'];
    },

    /**
     * Another connection has the rows of the run and of its nodes during `work`, that can wait until
     * some sessions are stopped by it.
     */
    async whileHeld(
      { run }: Ask,
      work: (untilBlocked: (sessions: number) => Promise<void>) => Promise<void>,
    ): Promise<void> {
      const client = await owner.connect();
      try {
        await client.query('begin');
        await client.query('select 1 from workflow_run where id = $1 for update', [run]);
        await client.query('select 1 from workflow_node_run where run_id = $1 for update', [run]);
        const { rows: found } = await client.query<{ pid: number }>(
          'select pg_backend_pid() as pid',
        );
        const pid = found[0]?.pid ?? 0;
        await work((sessions) =>
          expect.poll(() => blockedBy(pid), { timeout: 5000, interval: 10 }).toBe(sessions),
        );
      } finally {
        await client.query('rollback');
        client.release();
      }
    },

    close: () => endQuietly(owner),
  };
}

export type Asks = ReturnType<typeof openAsks>;
