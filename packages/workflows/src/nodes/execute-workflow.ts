/** Starts another workflow, and waits for its end when it says so (055 design D3). */
import { isCatalogError, readMatchingIdentifiersAsSystem } from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';

import { isLiveForm } from '../definition/inputs.js';
import type { ExecuteWorkflowConfig } from '../definition/nodes.js';
import { parseDefinition } from '../definition/parse.js';
import { expressionsIn, renderValue, type TemplateValue } from '../definition/values.js';
import { type NodeContext, type NodeExecutor, NodeFailure } from '../engine/node-executor.js';
import { valuesOf } from '../engine/node-output.js';
import { RunLostError } from '../engine/run-store.js';
import { lockTenantWorkflows, type Pool, type PoolClient } from '../persistence/database.js';
import { type ActorRef, countRoom, insertRun, MAX_CHAIN } from '../persistence/runs-repository.js';
import { selectWorkflow } from '../persistence/workflows-repository.js';
import { createFormRunners, type FormRunners } from '../service/form-runners.js';
import { isCurrent, type WorkedOutForm, workOutLaunch } from '../service/launch-form.js';
import {
  assertReferencesExist,
  type LaunchInputs,
  readLaunchInputs,
} from '../service/launch-inputs.js';
import { TOO_MANY_FORMS } from '../service/work-out-form.js';

const MINUTE_MS = 60_000;
/** A save of the called workflow between its form and its run makes it work the form out again. */
const MAX_ATTEMPTS = 3;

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
async function selectTrigger(
  client: PoolClient,
  tenantId: string,
  { workflowIdentifier, triggerIdentifier }: ExecuteWorkflowConfig,
) {
  const workflow = await selectWorkflow(client, tenantId, workflowIdentifier);
  if (workflow === undefined) return undefined;
  const { nodes } = parseDefinition(workflow.definition);
  const trigger = nodes.find(({ identifier }) => identifier === triggerIdentifier);
  if (trigger?.config.type !== 'WORKFLOW_TRIGGER' || !trigger.config.published) return undefined;
  return { workflow, config: trigger.config };
}

async function asInputInvalid<Result>(check: () => Promise<Result>): Promise<Result> {
  try {
    return await check();
  } catch (error: unknown) {
    if (isCatalogError(error)) {
      // The inputs are not to blame when too many forms wait.
      const isBusy = error.details?.['limit'] === TOO_MANY_FORMS;
      throw new NodeFailure(isBusy ? 'expression_timeout' : 'input_invalid');
    }
    throw error;
  }
}

function readInputs(
  client: PoolClient,
  tenantId: string,
  read: () => LaunchInputs,
): Promise<Readonly<Record<string, unknown>>> {
  return asInputInvalid(async () => {
    const { values, references } = read();
    await assertReferencesExist(client, tenantId, references);
    return values;
  });
}

interface CallOptions {
  readonly pool: Pool;
  readonly forms: FormRunners;
}

/**
 * Undefined when nothing of the form has to be worked out. A program calls it, so its expressions
 * see no email and its filters nobody (010 design D2, D5).
 */
async function workOut(
  { pool, forms }: CallOptions,
  config: ExecuteWorkflowConfig,
  context: NodeContext,
  given: unknown,
): Promise<WorkedOutForm | undefined> {
  const { tenantId } = context.run;
  const found = await withTenantTransaction(pool, { tenantId }, async (client) => {
    if (await wasCalled(client, context)) return undefined;
    return selectTrigger(client, tenantId, config);
  });
  const userInputs = found?.config.userInputs;
  // `tryCall` says what is wrong, when something is.
  if (found === undefined || !isLiveForm(userInputs)) return undefined;
  const result = await asInputInvalid(() =>
    workOutLaunch(
      { inputs: userInputs, given, email: null },
      {
        isOperation: false,
        use: (work) => forms.use(tenantId, work),
        match: (query) => readMatchingIdentifiersAsSystem({ pool, tenantId }, query),
      },
    ),
  );
  if (result.state === 'refused') throw new NodeFailure('input_invalid');
  const { id, version } = found.workflow;
  return { workflowId: id, version, inputs: result.inputs };
}

/**
 * The called run has the id of the node, so a worker that starts the node again finds it. It is of
 * who launched the first one.
 */
async function call(
  options: CallOptions,
  config: ExecuteWorkflowConfig,
  context: NodeContext,
  given: unknown,
): Promise<void> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const form = await workOut(options, config, context, given);
    if ((await tryCall(options.pool, config, context, { given, form })) === 'called') return;
  }
  throw new NodeFailure('workflow_not_available');
}

function tryCall(
  pool: Pool,
  config: ExecuteWorkflowConfig,
  context: NodeContext,
  { given, form }: { readonly given: unknown; readonly form: WorkedOutForm | undefined },
): Promise<'called' | 'changed'> {
  const { run, nodeRunId } = context;
  const { tenantId, launchedBy, traceParent } = run;
  return withTenantTransaction(pool, { tenantId }, async (client) => {
    await lockTenantWorkflows(client, tenantId);
    const { chain, causedBy, causeUnknown } = await selectCaller(client, context);
    if (await wasCalled(client, context)) return 'called';
    const found = await selectTrigger(client, tenantId, config);
    if (found === undefined) throw new NodeFailure('workflow_not_available');
    const { workflow, config: called } = found;
    if (chain + 1 >= MAX_CHAIN) throw new NodeFailure('chain_too_long');
    const { userInputs } = called;
    if (!isCurrent(form, workflow, userInputs)) return 'changed';
    const triggerOutput = await readInputs(
      client,
      tenantId,
      () => form?.inputs ?? readLaunchInputs(userInputs, given),
    );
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
    return 'called';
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
  readonly forms?: FormRunners;
  readonly now?: () => Date;
}

export function createExecuteWorkflowExecutor({
  pool,
  forms = createFormRunners(),
  now = () => new Date(),
}: ExecuteWorkflowOptions): NodeExecutor<ExecuteWorkflowConfig> {
  return {
    repeatable: true,

    async start({ config }, context) {
      const { input, wait, timeoutMinutes = 0 } = config;
      const shape: TemplateValue = { type: 'object', fields: input };
      const values = valuesOf(await context.evaluate(expressionsIn(shape)));
      const deadline = new Date(now().getTime() + timeoutMinutes * MINUTE_MS);
      await call({ pool, forms }, config, context, withoutNulls(renderValue(shape, values)));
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
