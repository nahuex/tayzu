/**
 * Executes a run from where it is until it ends, or only reports from outside are missing (006
 * design D3, D4). Each node is saved before the next one starts.
 */
import { withLease, type Lease } from '@tayzu/db/worker';
import type { JqRunner } from '@tayzu/expressions';

import type { NodeConfig, WorkflowNode } from '../definition/nodes.js';
import { parseDefinition, type WorkflowDefinition } from '../definition/parse.js';
import type { RunQueue, TakenRun } from '../queue/run-queue.js';
import {
  countRun,
  type NodeOutcome,
  observeNode,
  observeRun,
  type RunOutcome,
} from '../telemetry/instruments.js';
import {
  type EndedNode,
  type Evaluate,
  type NodeContext,
  type NodeExecutor,
  type NodeExecutors,
  NodeFailure,
  type NodeResult,
  type WaitedNode,
} from './node-executor.js';
import { assertOutput, createEvaluate, jsonBytes, shapeOutput } from './node-output.js';
import { type NodeProgress, planRun } from './plan.js';
import { continuesAfter, isRepeated } from './repeat.js';
import {
  type EndState,
  type LoadedRun,
  RunCancelledError,
  type RunEnd,
  RunLostError,
  type RunStore,
  type StoredNodeRun,
  type StartedNode,
  type StoredRun,
} from './run-store.js';

export interface ExecuteOptions {
  readonly queue: Pick<RunQueue, 'renew' | 'release'>;
  readonly store: RunStore;
  readonly executors: NodeExecutors;
  /** One for each run: the runs of two tenants never share the memory of a thread. */
  readonly jqFactory: (tenantId: string) => JqRunner;
  readonly leaseMs: number;
  /** The process stops. The node under way ends first: a webhook cannot be sent again. */
  readonly signal: AbortSignal;
  /** The worker is alive. */
  readonly beat?: () => void;
  readonly onUnexpected: (error: unknown) => void;
}

interface ObservedOptions extends ExecuteOptions {
  /** How this turn of the run ended. */
  readonly tell: (outcome: RunOutcome) => void;
}

/** What is left to do with a node. */
type Step =
  | { readonly type: 'start' }
  | { readonly type: 'resume'; readonly waited: WaitedNode }
  | { readonly type: 'interrupted' };

/** Its signal never ends: the one of the process does not stop a node. */
const NEVER = new AbortController().signal;

/** True when it ended, and this worker saved it. */
export async function executeRun(run: TakenRun, options: ExecuteOptions): Promise<boolean> {
  const { queue, store, leaseMs, beat } = options;
  const renew = async (): Promise<boolean> => {
    const isRenewed = await queue.renew(run, { leaseMs });
    if (isRenewed) beat?.();
    return isRenewed;
  };
  let hasEnded = false;
  await withLease({ leaseMs, renew, signal: NEVER }, async (lease) => {
    try {
      const stored = await store.load(run);
      if (stored === undefined) return;
      const { traceParent } = stored;
      await observeRun({ ...run, ...(traceParent !== undefined && { traceParent }) }, (tell) =>
        executeStored(run, stored, lease, {
          ...options,
          tell: (outcome) => {
            hasEnded = outcome !== 'waiting' && outcome !== 'released';
            tell(outcome);
          },
        }),
      );
    } catch (error: unknown) {
      // The other worker goes on with it.
      if (!(error instanceof RunLostError)) throw error;
    }
  });
  return hasEnded;
}

async function executeStored(
  run: TakenRun,
  stored: StoredRun,
  lease: Lease,
  options: ObservedOptions,
): Promise<void> {
  const definition = readStored(stored);
  const { nodeRuns, ...loaded } = stored;
  if (definition === undefined) {
    const end = { state: 'failed', reason: 'definition_invalid' } as const;
    const state = await options.store.finish(run, end);
    options.tell(state);
    countRun(run, { ...end, state, createdAt: stored.createdAt });
    return;
  }
  const jq = options.jqFactory(run.tenantId);
  try {
    await new Execution(run, { ...loaded, definition }, nodeRuns, jq, lease, options).go();
  } finally {
    await jq.close();
  }
}

function readStored({ definition }: StoredRun): WorkflowDefinition | undefined {
  try {
    return parseDefinition(definition);
  } catch {
    // A later version of Tayzu may refuse what this one accepted.
    return undefined;
  }
}

class Execution {
  readonly #progress = new Map<string, NodeProgress>();
  readonly #outputs: Record<string, unknown>;
  readonly #deadlines = new Map<string, Date>();
  #bytes: number;

  constructor(
    private readonly taken: TakenRun,
    private readonly run: LoadedRun,
    private readonly nodeRuns: readonly StoredNodeRun[],
    private readonly jq: JqRunner,
    private readonly lease: Lease,
    private readonly options: ObservedOptions,
  ) {
    this.#outputs = { trigger: run.triggerOutput };
    this.#bytes = jsonBytes(run.triggerOutput);
    for (const nodeRun of nodeRuns) {
      const { node, state, output, outlet, deadline } = nodeRun;
      if (isRepeated(this.#nodeOf(node).config, nodeRun)) continue;
      if (state === 'started' || state === 'waiting') {
        this.#progress.set(node, { state: 'open' });
        if (state === 'waiting' && deadline !== null) this.#deadlines.set(node, deadline);
      } else {
        this.#keep(node, output, outlet ?? undefined);
      }
    }
  }

  async go(): Promise<void> {
    try {
      await this.#go();
    } catch (error: unknown) {
      if (!(error instanceof RunCancelledError)) throw error;
      await this.#finish({ state: 'cancelled' });
    }
  }

  async #go(): Promise<void> {
    for (const nodeRun of this.nodeRuns) {
      const step = this.#stepOf(nodeRun);
      if (step === undefined) continue;
      if (!(await this.#mayGoOn())) return;
      if (!(await this.#execute(nodeRun.node, step))) return;
    }
    for (;;) {
      if (!(await this.#mayGoOn())) return;
      const { definition, trigger } = this.run;
      const { ready, finished } = planRun(definition, trigger, this.#progress);
      const [next] = ready;
      if (next !== undefined) {
        if (!(await this.#execute(next, { type: 'start' }))) return;
      } else if (finished) {
        const end = await this.#lastEnd();
        if (this.lease.lost() !== undefined) return;
        await this.#finish(end);
        return;
      } else {
        const nearest = Math.min(...[...this.#deadlines.values()].map((date) => date.getTime()));
        await this.options.store.wait(this.taken, new Date(nearest));
        this.options.tell('waiting');
        return;
      }
    }
  }

  /** With what its trigger gives to the run that called it, which can fail. */
  async #lastEnd(): Promise<RunEnd> {
    const { config } = this.#nodeOf(this.run.trigger);
    if (config.type !== 'WORKFLOW_TRIGGER') return { state: 'succeeded' };
    try {
      const output = await shapeOutput(config.output, null, this.#evaluateWith());
      assertOutput(output, 0);
      return { state: 'succeeded', output };
    } catch (error: unknown) {
      if (!(error instanceof NodeFailure)) this.options.onUnexpected(error);
      return { state: 'failed', reason: failureOf(error).reason };
    }
  }

  /** What to do with a node that another turn left. */
  #stepOf({ node, state, report, reportedAt, output, deadline, isOverdue }: StoredNodeRun) {
    if (state !== 'started' && state !== 'waiting') return undefined;
    const waited: WaitedNode = { output, deadline };
    if (reportedAt !== null) return { type: 'resume', waited: { ...waited, report } } as const;
    if (state === 'waiting') return isOverdue ? ({ type: 'resume', waited } as const) : undefined;
    const isRepeatable = this.#executorOf(this.#nodeOf(node).config).repeatable;
    return { type: isRepeatable ? 'start' : 'interrupted' } as const;
  }

  async #mayGoOn(): Promise<boolean> {
    if (this.options.signal.aborted) {
      if (await this.options.queue.release(this.taken)) this.options.tell('released');
      return false;
    }
    return this.lease.check();
  }

  async #finish(end: RunEnd): Promise<void> {
    this.#ended(await this.options.store.finish(this.taken, end), end);
  }

  /** Once it is saved, with the state that it has. */
  #ended(state: EndState, end: RunEnd): void {
    this.options.tell(state);
    countRun(this.taken, { ...end, state, createdAt: this.run.createdAt });
  }

  /** False when the run ended here, or it is not of this worker any more. */
  #execute(identifier: string, step: Step): Promise<boolean> {
    const node = this.#nodeOf(identifier);
    return observeNode(node.config.type, (tell) => this.#executeNode(node, step, tell));
  }

  async #executeNode(
    node: WorkflowNode,
    step: Step,
    tell: (outcome: NodeOutcome) => void,
  ): Promise<boolean> {
    const { store, onUnexpected } = this.options;
    const { identifier } = node;
    const started = await store.startNode(this.taken, identifier);
    const nodeRunId = started.id;
    let result: NodeResult;
    try {
      result = await this.#resultOf(node, step, this.#contextOf(identifier, started));
    } catch (error: unknown) {
      if (this.lease.lost() !== undefined) return false;
      if (error instanceof RunLostError) throw error;
      if (!(error instanceof NodeFailure)) onUnexpected(error);
      result = failureOf(error);
    }
    // What it answered can be only that it was stopped.
    if (this.lease.lost() !== undefined) return false;

    if (result.state === 'waiting') {
      await store.saveNode(this.taken, { nodeRunId, ...result });
      tell(result.state);
      this.#progress.set(identifier, { state: 'open' });
      this.#deadlines.set(identifier, result.deadline);
      return true;
    }
    this.#deadlines.delete(identifier);
    if (result.state === 'succeeded') {
      await store.saveNode(this.taken, { nodeRunId, ...result });
      tell(result.state);
      this.#keep(identifier, result.output, result.outlet);
      return true;
    }
    const output = this.#failedOutput(result);
    const goesOn = continuesAfter(node.config, result.reason);
    const end: RunEnd = { state: 'failed', reason: result.reason, failedNode: identifier };
    const change = { nodeRunId, ...result, output };
    if (goesOn) {
      await store.saveNode(this.taken, change);
      tell(result.state);
      this.#keep(identifier, output);
      return true;
    }
    const state = await store.saveLastNode(this.taken, change, end);
    tell(result.state);
    this.#ended(state, end);
    return false;
  }

  /** With the shape of its `variables`, and inside the limits. */
  async #resultOf(node: WorkflowNode, step: Step, context: NodeContext): Promise<NodeResult> {
    const result = await this.#callExecutor(node, step, context);
    if (result.state === 'failed') return result;
    const output =
      result.state === 'succeeded'
        ? await shapeOutput(node.variables, result.output, context.evaluate)
        : (result.output ?? null);
    assertOutput(output, this.#bytes);
    return { ...result, output };
  }

  async #callExecutor(node: WorkflowNode, step: Step, context: NodeContext): Promise<NodeResult> {
    if (step.type === 'interrupted') throw new NodeFailure('interrupted');
    const executor = this.#executorOf(node.config);
    if (step.type === 'start') return executor.start(node, context);
    if (executor.resume === undefined) throw new Error('A node of this type never waits');
    return executor.resume(node, context, step.waited);
  }

  #failedOutput({ reason, output }: Extract<EndedNode, { state: 'failed' }>): unknown {
    const error = { reason };
    try {
      const whole = { ...output, error };
      assertOutput(whole, this.#bytes);
      return whole;
    } catch {
      return { error };
    }
  }

  #contextOf(identifier: string, { id, attempt, webhookId, since }: StartedNode): NodeContext {
    const evaluate = this.#evaluateWith({ id, identifier, attempt });
    const { signal } = this.lease;
    return { run: this.run, nodeRunId: id, webhookId, since, evaluate, signal };
  }

  #evaluateWith(workflowNodeRun?: object): Evaluate {
    const { id, workflow, createdAt, trigger, triggerType, launchedBy } = this.run;
    return createEvaluate(this.jq, {
      outputs: this.#outputs,
      workflow,
      workflowRun: {
        id,
        createdAt: createdAt.toISOString(),
        trigger: { identifier: trigger, type: triggerType },
        launchedBy: launchedBy ?? null,
      },
      ...(workflowNodeRun && { workflowNodeRun }),
    });
  }

  /** What the nodes after it see. */
  #keep(node: string, output: unknown, outlet?: string): void {
    this.#progress.set(node, { state: 'done', ...(outlet !== undefined && { outlet }) });
    this.#outputs[node] = output;
    this.#bytes += jsonBytes(output);
  }

  #nodeOf(identifier: string): WorkflowNode {
    const node = this.run.definition.nodes.find((one) => one.identifier === identifier);
    if (node === undefined) throw new Error('A run has a node that its definition does not have');
    return node;
  }

  #executorOf(config: NodeConfig): NodeExecutor<NodeConfig> {
    const { executors } = this.options;
    if (config.type in executors) {
      return executors[config.type as keyof NodeExecutors];
    }
    throw new Error('A trigger is not executed');
  }
}

function failureOf(error: unknown): Extract<EndedNode, { state: 'failed' }> {
  if (!(error instanceof NodeFailure)) return { state: 'failed', reason: 'internal_error' };
  const { reason, output } = error;
  return { state: 'failed', reason, ...(output !== undefined && { output }) };
}
