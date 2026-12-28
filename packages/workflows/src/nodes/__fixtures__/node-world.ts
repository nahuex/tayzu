/** Runs of one real node, through `executeRun` with the real PostgreSQL and jq (006 tasks 6.2 to 8.3). */
import { createJqRunner } from '@tayzu/expressions';
import { expect } from 'vitest';

import type { Json } from '../../definition/__fixtures__/definition.js';
import {
  after,
  type Answer,
  type Clock,
  clockAt,
  type EngineDatabase,
  fakeExecutors,
  gate,
  minutes,
  openEngineDatabase,
  type RunSeed,
  type SeededWorkflow,
} from '../../engine/__fixtures__/engine-world.js';
import { executeRun } from '../../engine/execute-run.js';
import type { NodeContext, NodeExecutors, NodeResult } from '../../engine/node-executor.js';
import { createRunStore } from '../../engine/run-store.js';
import { createRunQueue } from '../../queue/run-queue.js';

const LEASE_MS = minutes(2);

export interface NodeWorld {
  readonly db: EngineDatabase;
  /** Only the test moves it. */
  readonly clock: Clock;
  /** No run is left, and the clock is now. */
  reset(): Promise<void>;
  /** A queued run, of a new tenant unless one is given. */
  queued(
    definition: Json,
    seed?: Partial<RunSeed> & { readonly tenantId?: string },
  ): Promise<SeededWorkflow & { readonly runId: string }>;
  /** A worker takes a run and executes what it can. The nodes that are not given are fakes. */
  work(executors: Partial<NodeExecutors>, worker?: 0 | 1): Promise<void>;
  /** The worker that has the run is dead for the others. */
  loseTheLease(): void;
  stored(runId: string): Promise<{
    readonly run: Awaited<ReturnType<EngineDatabase['runRow']>>;
    readonly nodes: Awaited<ReturnType<EngineDatabase['nodesOf']>>;
  }>;
}

export async function openNodeWorld(): Promise<NodeWorld> {
  const db = await openEngineDatabase();
  const clock = clockAt(new Date());
  return {
    db,
    clock,

    async reset() {
      await db.empty();
      clock.at = new Date();
    },

    async queued(definition, { tenantId, ...seed } = {}) {
      const target = await db.workflow({ definition, ...(tenantId !== undefined && { tenantId }) });
      return { ...target, runId: await db.run(target, { createdAt: clock.at, ...seed }) };
    },

    async work(executors, worker = 0) {
      const queue = createRunQueue({ pool: db.workers[worker], now: clock.now });
      const run = await queue.take({ leaseMs: LEASE_MS, perTenant: 100 });
      if (run === null) throw new Error('no run was taken');
      const unexpected: unknown[] = [];
      try {
        await executeRun(run, {
          queue,
          store: createRunStore({ pool: db.app, now: clock.now }),
          executors: { ...fakeExecutors().executors, ...executors },
          jqFactory: createJqRunner,
          leaseMs: LEASE_MS,
          signal: new AbortController().signal,
          onUnexpected: (error) => {
            unexpected.push(error);
          },
        });
      } finally {
        queue.leave(run);
      }
      expect(unexpected, 'an internal error of a node').toEqual([]);
    },

    loseTheLease() {
      clock.at = after(clock.at, LEASE_MS + 1);
    },

    async stored(runId) {
      return { run: await db.runRow(runId), nodes: await db.nodesOf(runId) };
    },
  };
}

/** A node that is not real, whose output is what this jq gives in it. */
export function reads(code: string): Answer {
  return async ({ context }) => {
    const result = (await context.evaluate([code])).get(code);
    if (result?.ok !== true) throw new Error('the expression of the test failed');
    return { state: 'succeeded', output: result.value };
  };
}

interface Starts<Node> {
  start(node: Node, context: NodeContext): Promise<NodeResult>;
}

/** The same executor, that did its work and waits for the test before it says so. */
export function heldAtTheEnd<Node, Executor extends Starts<Node>>(executor: Executor) {
  const { reached, open, pass } = gate();
  const start = async (node: Node, context: NodeContext): Promise<NodeResult> => {
    const result = await executor.start(node, context);
    await pass();
    return result;
  };
  return { reached, open, executor: { ...executor, start } };
}
