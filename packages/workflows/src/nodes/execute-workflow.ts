/** Starts another workflow, and waits for its end when it says so (055 design D3). */
import { isCatalogError } from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';

import type { ExecuteWorkflowConfig, WorkflowTriggerConfig } from '../definition/nodes.js';
import { parseDefinition } from '../definition/parse.js';
import { expressionsIn, renderValue, type TemplateValue } from '../definition/values.js';
import { type NodeContext, type NodeExecutor, NodeFailure } from '../engine/node-executor.js';
import { valuesOf } from '../engine/node-output.js';
import { RunLostError } from '../engine/run-store.js';
import { lockTenantWorkflows, type Pool, type PoolClient } from '../persistence/database.js';
import { type ActorRef, countRoom, insertRun, MAX_CHAIN } from '../persistence/runs-repository.js';
import { selectWorkflow } from '../persistence/workflows-repository.js';
import { assertReferencesExist, readLaunchInputs } from '../service/launch-inputs.js';

const MINUTE_MS = 60_000;

/** What the end of the called run stores for this node. */
interface Report {
  readonly status: 'SUCCESS' | 'FAILED' | 'CANCELLED';
  readonly output?: Readonly<Record<string, unknown>>;
}

interface Caller {
  readonly chain: number;
  readonly causedBy: readonly ActorRef[] | null;
  readonly causeUnknown: boolean;
}

/** Locks it. A worker that lost it calls nobody. */
async function selectCaller(
  client: PoolClient,
  { run: { id, tenantId }, nodeRunId }: NodeContext,
): Promise<Caller> {
  const { rows } = await client.query<Caller>(
    `select r.chain, r.caused_by as "causedBy", r.cause_unknown as "causeUnknown" from workflow_run r
     where r.tenant_id = $1 and r.id = $2 and r.state = 'running'
       and exists (select 1 from workflow_node_run n
         where n.tenant_id = r.tenant_id and n.run_id = r.id and n.id = $3 and n.state = 'started')
     for update`,
    [tenantId, id, nodeRunId],
  );
  const [caller] = rows;
  if (caller === undefined) throw new RunLostError();
  return caller;
}

async function wasCalled(client: PoolClient, { run, nodeRunId }: NodeContext): Promise<boolean> {
  const { rowCount } = await client.query(
    'select 1 from workflow_run where tenant_id = $1 and id = $2',
    [run.tenantId, nodeRunId],
  );
  return rowCount === 1;
}

/** The current version of the workflow, when its trigger can be called. */
async function findTrigger(
  client: PoolClient,
  tenantId: string,
  { workflowIdentifier, triggerIdentifier }: ExecuteWorkflowConfig,
) {
  const workflow = await selectWorkflow(client, tenantId, workflowIdentifier);
  if (workflow === undefined) throw new NodeFailure('workflow_not_available');
  const { nodes } = parseDefinition(workflow.definition);
  const trigger = nodes.find(({ identifier }) => identifier === triggerIdentifier);
  if (trigger?.config.type !== 'WORKFLOW_TRIGGER' || !trigger.config.published) {
    throw new NodeFailure('workflow_not_available');
  }
  return { workflow, config: trigger.config };
}

async function readInputs(
  client: PoolClient,
  tenantId: string,
  { userInputs }: WorkflowTriggerConfig,
  given: unknown,
): Promise<Readonly<Record<string, unknown>>> {
  try {
    const { values, references } = readLaunchInputs(userInputs, given);
    await assertReferencesExist(client, tenantId, references);
    return values;
  } catch (error: unknown) {
    if (isCatalogError(error)) throw new NodeFailure('input_invalid');
    throw error;
  }
}

/**
 * The called run has the id of the node, so a worker that starts the node again finds it. It is of
 * who launched the first one.
 */
function call(
  pool: Pool,
  config: ExecuteWorkflowConfig,
  context: NodeContext,
  given: unknown,
): Promise<void> {
  const { run, nodeRunId } = context;
  const { tenantId, launchedBy, traceParent } = run;
  return withTenantTransaction(pool, { tenantId }, async (client) => {
    await lockTenantWorkflows(client, tenantId);
    const { chain, causedBy, causeUnknown } = await selectCaller(client, context);
    if (await wasCalled(client, context)) return;
    const { workflow, config: called } = await findTrigger(client, tenantId, config);
    if (chain + 1 >= MAX_CHAIN) throw new NodeFailure('chain_too_long');
    const triggerOutput = await readInputs(client, tenantId, called, given);
    if ((await countRoom(client, tenantId)) <= 0) throw new NodeFailure('queue_full');
    await insertRun(client, tenantId, {
      id: nodeRunId,
      workflowId: workflow.id,
      version: workflow.version,
      trigger: config.triggerIdentifier,
      triggerType: 'workflow',
      triggerOutput,
      ...(launchedBy && { launchedBy }),
      causedBy,
      causeUnknown,
      ...(traceParent !== undefined && { traceParent }),
      chain: chain + 1,
    });
  });
}

/** An expression that gives nothing leaves the input out. */
function withoutNulls(values: unknown): unknown {
  const entries = Object.entries(values as Readonly<Record<string, unknown>>);
  return Object.fromEntries(entries.filter(([, value]) => value !== null));
}

export interface ExecuteWorkflowOptions {
  /** As `tayzu_app`. */
  readonly pool: Pool;
  readonly now?: () => Date;
}

export function createExecuteWorkflowExecutor({
  pool,
  now = () => new Date(),
}: ExecuteWorkflowOptions): NodeExecutor<ExecuteWorkflowConfig> {
  return {
    repeatable: true,

    async start({ config }, context) {
      const { input, wait, timeoutMinutes = 0 } = config;
      const shape: TemplateValue = { type: 'object', fields: input };
      const values = valuesOf(await context.evaluate(expressionsIn(shape)));
      const deadline = new Date(now().getTime() + timeoutMinutes * MINUTE_MS);
      await call(pool, config, context, withoutNulls(renderValue(shape, values)));
      const output = { workflowRunIdentifier: context.nodeRunId };
      return wait ? { state: 'waiting', deadline, output } : { state: 'succeeded', output };
    },

    resume({ config }, { nodeRunId }, waited) {
      const own = { workflowRunIdentifier: nodeRunId };
      // It ended before the worker that called it could save that this one does not wait.
      if (!config.wait) return Promise.resolve({ state: 'succeeded', output: own });
      if (waited.report === undefined) {
        return Promise.resolve({ state: 'failed', reason: 'timeout', output: own });
      }
      const { status, output } = waited.report as Report;
      if (status === 'SUCCESS') {
        return Promise.resolve({ state: 'succeeded', output: { ...output, ...own, status } });
      }
      const reason = status === 'CANCELLED' ? 'workflow_cancelled' : 'workflow_failed';
      return Promise.resolve({ state: 'failed', reason, output: { ...own, status } });
    },
  };
}
