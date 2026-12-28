/**
 * Nodes that wait, and workflows that call others (055 tasks 4.2 and 5.2): what `node-world.ts` has,
 * with published workflows, runs that have a cause, and the conclusion of the runs that end.
 */
import { createConclusions } from '../../engine/conclusions.js';
import { type Json, link } from '../../definition/__fixtures__/definition.js';
import {
  type RunRow,
  type RunSeed,
  type SeededWorkflow,
} from '../../engine/__fixtures__/engine-world.js';
import type { NodeExecutors } from '../../engine/node-executor.js';
import { type NodeWorld, openNodeWorld } from './node-world.js';

/** More than the longest chain needs. */
const MAX_TURNS = 30;

export interface Actor {
  readonly type: string;
  readonly id: string;
}

/** Asks two people of `platform` to approve. */
export function ask(config: Json = {}): Json {
  return {
    identifier: 'ask',
    config: {
      type: 'INPUT',
      description: 'Deploy?',
      userInputs: {
        properties: {},
        buttons: [{ identifier: 'approve', label: 'Approve', variant: 'primary' }],
      },
      outlets: [{ evaluationMethod: 'button', identifier: 'approve', numOfResponders: 2 }],
      responders: { teams: ['platform'] },
      ...config,
    },
  };
}

/** The connection that follows when they approve. */
export const whenApproved = (target: string): Json =>
  link('ask', target, { sourceOutletIdentifier: 'approve' });

/** A member of `platform`. */
export const approver = (tenantId: string, id: string) => ({
  tenantId,
  actor: { type: 'user', id } as const,
  principal: { roles: ['member'], teams: ['platform'] },
});

export interface CausedSeed extends Partial<RunSeed> {
  readonly chain?: number;
  readonly causedBy?: readonly Actor[];
}

export interface CompositionRun extends RunRow {
  /** Its identifier. */
  readonly workflow: string;
  readonly version: number;
  readonly trigger: string;
  readonly trigger_type: string;
  readonly trigger_output: unknown;
  readonly launched_by_type: string | null;
  readonly launched_by_id: string | null;
  readonly caused_by: readonly Actor[] | null;
  readonly chain: number;
  readonly output: unknown;
  readonly concluded: boolean;
  readonly cause_unknown: boolean;
}

export async function openCompositionWorld() {
  const world: NodeWorld = await openNodeWorld();
  const { db, clock } = world;
  const conclusions = createConclusions({
    pool: db.app,
    workerPool: db.workers[0],
    now: clock.now,
  });

  /** At least until now: what the database dates with its own clock is not in the future. */
  const tick = (): void => {
    clock.at = new Date(Math.max(clock.at.getTime(), Date.now()) + 1);
  };

  async function runsWhere(condition: string, values: readonly unknown[] = []) {
    // `condition` is a literal of this file.
    const { rows } = await db.owner.query<CompositionRun>(
      `select r.*, w.identifier as workflow from workflow_run r join workflow w on w.id = r.workflow_id
        where ${condition} order by r.chain, r.created_at, r.id`,
      [...values],
    );
    return rows;
  }

  /** What the worker does after a run ends, also for those that end because of it. */
  async function conclude(): Promise<void> {
    const seen = new Set<string>();
    for (;;) {
      const ended = await runsWhere(
        `r.state in ('succeeded', 'failed', 'cancelled') and not r.concluded`,
      );
      const next = ended.filter(({ id }) => !seen.has(id));
      if (next.length === 0) return;
      for (const { id, tenant_id: tenantId } of next) {
        seen.add(id);
        await conclusions.conclude({ id, tenantId });
      }
    }
  }

  /** A worker executes one run, and what ended is concluded. */
  async function turn(executors: Partial<NodeExecutors>, worker?: 0 | 1): Promise<void> {
    tick();
    await world.work(executors, worker);
    await conclude();
  }

  return {
    ...world,
    conclusions,
    tick,
    conclude,
    turn,

    /** Turns until nothing is in the queue. */
    async settle(executors: Partial<NodeExecutors>): Promise<void> {
      for (let count = 0; count < MAX_TURNS; count += 1) {
        if ((await runsWhere(`r.state = 'queued'`)).length === 0) return;
        await turn(executors);
      }
      throw new Error('the runs do not end');
    },

    /** As the service saves it: with the rows of the triggers that this change adds. */
    async publish(tenantId: string, identifier: string, definition: Json): Promise<SeededWorkflow> {
      const target = await db.workflow({
        tenantId,
        identifier,
        definition: { ...definition, identifier },
      });
      await db.owner.query(
        `insert into workflow_trigger (tenant_id, workflow_id, identifier, type, published,
           source_workflow)
         select $1, $2, node->>'identifier',
                case config->>'type' when 'WORKFLOW_TRIGGER' then 'workflow' else 'run' end,
                coalesce((config->>'published')::boolean, true), config->>'workflowIdentifier'
           from jsonb_array_elements($3::jsonb) as node, lateral (select node->'config' as config) c
          where config->>'type' in ('WORKFLOW_TRIGGER', 'WORKFLOW_RUN_CONCLUDED_TRIGGER')`,
        [tenantId, target.workflowId, JSON.stringify(definition['nodes'])],
      );
      return target;
    },

    /** A run in the queue, that started now. */
    async launch(
      target: SeededWorkflow,
      { chain = 0, causedBy, ...seed }: CausedSeed = {},
    ): Promise<string> {
      const runId = await db.run(target, { createdAt: clock.at, ...seed });
      await db.owner.query('update workflow_run set chain = $2, caused_by = $3 where id = $1', [
        runId,
        chain,
        causedBy === undefined ? null : JSON.stringify(causedBy),
      ]);
      return runId;
    },

    /** All the runs of a tenant, by their place in the chain. */
    runsOf: (tenantId: string) => runsWhere('r.tenant_id = $1', [tenantId]),
  };
}

export type CompositionWorld = Awaited<ReturnType<typeof openCompositionWorld>>;
