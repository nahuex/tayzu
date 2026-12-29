/** Launching a workflow by hand (006 design D5, D6, D12). A person and an agent launch it here alike. */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { isSpanContextValid, trace } from '@opentelemetry/api';
import { CatalogError } from '@tayzu/catalog';
import {
  isCatalogError,
  type AuthorizationDeclaration,
  callerMay,
  type CatalogContext,
  defineCatalogOperation,
  limitExceeded,
  parseObject,
  readMatchingIdentifiers,
} from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';

import { causeOf } from '../engine/cause.js';
import { lockTenantWorkflows, type PoolClient } from '../persistence/database.js';
import {
  countLaunches,
  countRoom,
  countWaitingOf,
  insertRun,
  MAX_WAITING_OF_LAUNCHER,
  type RunWithVersionRow,
  selectRun,
} from '../persistence/runs-repository.js';
import { selectWorkflow, type WorkflowRow } from '../persistence/workflows-repository.js';
import { isLiveForm } from '../definition/inputs.js';
import type { FormBudget } from './form-budget.js';
import { isCurrent, type WorkedOutForm, workOutLaunch } from './launch-form.js';
import { assertReferencesExist, readLaunchInputs, readSafely } from './launch-inputs.js';
import { isPolicyMet } from './launch-policy.js';
import { emitSecurityEvent } from './security-events.js';
import {
  deniedAs,
  launchAttributes,
  type ManualTrigger,
  manualTriggersOf,
  readName,
  workflowCheck,
  type WorkflowInput,
  workflowNotFound,
  type WorkflowServiceOptions,
} from './workflow-operation.js';
import { type RunSummary, toRunSummary } from './workflow-output.js';

const MAX_LAUNCHES = 60;

export interface RunWorkflowInput extends WorkflowInput {
  /** The identifier of a manual trigger. */
  readonly trigger: string;
  readonly inputs?: unknown;
}

function parseRunInput(input: unknown): void {
  const { workflow, trigger, inputs } = parseObject(input, '', ['workflow', 'trigger', 'inputs']);
  readName(workflow, '/workflow');
  readName(trigger, '/trigger');
  // Before any expression reads them.
  if (inputs !== undefined) readSafely(inputs);
}

export interface FoundTrigger {
  readonly workflow: WorkflowRow;
  readonly trigger: ManualTrigger;
  readonly attributes: NonNullable<AuthorizationDeclaration['attributes']>;
}

export async function findTrigger(
  client: PoolClient,
  ctx: CatalogContext,
  input: RunWorkflowInput,
): Promise<FoundTrigger | undefined> {
  const workflow = await selectWorkflow(client, ctx.tenantId, input.workflow);
  if (workflow === undefined) return undefined;
  const triggers = manualTriggersOf(workflow.definition);
  const trigger = triggers.find(({ identifier }) => identifier === input.trigger);
  if (trigger === undefined) return undefined;
  return { workflow, trigger, attributes: launchAttributes(ctx, trigger.config.permissions) };
}

export async function assertRoom(
  client: PoolClient,
  { tenantId, actor }: CatalogContext,
  options: { readonly withRetries?: boolean } = {},
): Promise<void> {
  if ((await countLaunches(client, tenantId, MAX_LAUNCHES, options)) >= MAX_LAUNCHES) {
    limitExceeded('workflows.launchesPerMinute', 'Too many workflows were launched in a minute');
  }
  if ((await countRoom(client, tenantId)) <= 0) {
    throw new CatalogError('WORKFLOW_QUEUE_FULL', 'Too many runs wait in the organization');
  }
  const own = await countWaitingOf(client, tenantId, actor, MAX_WAITING_OF_LAUNCHER);
  if (own >= MAX_WAITING_OF_LAUNCHER) {
    throw new CatalogError('WORKFLOW_QUEUE_FULL', 'Too many runs of the caller wait');
  }
}

/** The W3C `traceparent` of the active span, so that the run continues its trace. */
function activeTraceParent(): string | undefined {
  const span = trace.getActiveSpan()?.spanContext();
  if (span === undefined || !isSpanContextValid(span)) return undefined;
  const flags = span.traceFlags.toString(16).padStart(2, '0');
  return `00-${span.traceId}-${span.spanId}-${flags}`;
}

export interface LaunchOptions {
  readonly ignoresPolicy: boolean;
}

/** What `launch` gives, that does nothing when the rules of the trigger are not met. */
export async function launchAsAllowed(
  authz: WorkflowServiceOptions['authz'],
  ctx: CatalogContext,
  { workflow, attributes }: { readonly workflow: string; readonly attributes: object },
  launch: (options: LaunchOptions) => Promise<RunWithVersionRow | 'policy_not_met'>,
): Promise<RunWithVersionRow> {
  let run = await launch({ ignoresPolicy: false });
  // Nothing was created. Cerbos says who may do it anyway, with no connection held (055 design D5).
  if (run === 'policy_not_met') {
    const unmatched = { ...attributes, policyMatched: false };
    if (await callerMay(authz, ctx, workflowCheck('execute', workflow, unmatched))) {
      run = await launch({ ignoresPolicy: true });
    }
  }
  if (run === 'policy_not_met') throw launchNotAllowed();
  return run;
}

export function launchNotAllowed(): CatalogError {
  return new CatalogError('WORKFLOW_NOT_ALLOWED', 'The rules of the workflow do not allow it');
}

export function defineLaunchOperation(
  { pool, authz, forms }: WorkflowServiceOptions,
  budget: FormBudget,
) {
  const operation = defineCatalogOperation<RunWorkflowInput, RunSummary>({
    name: 'run',
    spanPrefix: 'workflows',
    pool,
    authz,
    validateInput: parseRunInput,
    authorization: ({ input }) => workflowCheck('execute', input.workflow),
    loadAttributes: async ({ ctx, client, input }) =>
      (await findTrigger(client, ctx, input))?.attributes,
    mapError: deniedAs(workflowNotFound),
    compose: async ({ ctx, input, authorizedAttributes }) => {
      const asked = { workflow: input.workflow, attributes: { ...authorizedAttributes } };
      let hadForm = false;
      const tellForm = (): void => {
        hadForm = true;
      };
      const run = await launchAsAllowed(authz, ctx, asked, (options) =>
        createWithForm(ctx, input, authorizedAttributes, { ...options, tellForm }),
      ).catch((error: unknown) => {
        // A run counts for the limit of launches. Without one, the form was still worked out.
        if (hadForm && isCatalogError(error)) budget.spend(ctx);
        throw error;
      });
      emitSecurityEvent('catalog.security.workflow_launched', ctx);
      return toRunSummary(run);
    },
  });
  return operation;

  /** A save between the two makes it work the form out once more, and then it gives up. */
  async function createWithForm(
    ...[ctx, input, authorizedAttributes, options]: [
      CatalogContext,
      RunWorkflowInput,
      unknown,
      LaunchOptions & { readonly tellForm: () => void },
    ]
  ): Promise<RunWithVersionRow | 'policy_not_met'> {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const form = await workOut(ctx, input, options.tellForm);
      const run = await create(ctx, input, authorizedAttributes, { ...options, form });
      if (run !== 'changed') return run;
    }
    throw new CatalogError('CATALOG_VERSION_CONFLICT', 'The workflow changes at this moment');
  }

  /** Undefined when nothing of the form has to be worked out. It holds no connection for it. */
  async function workOut(
    ctx: CatalogContext,
    input: RunWorkflowInput,
    tellForm: () => void,
  ): Promise<WorkedOutForm | undefined> {
    const found = await withTenantTransaction(pool, ctx, (client) =>
      findTrigger(client, ctx, input),
    );
    const { published, userInputs } = found?.trigger.config ?? {};
    // `create` says why not.
    if (found === undefined || !published || !isLiveForm(userInputs)) return undefined;
    budget.check(ctx);
    tellForm();
    const email = ctx.principal?.userIdentifier ?? null;
    const result = await workOutLaunch(
      { inputs: userInputs, given: input.inputs, email },
      {
        use: (work) => forms.use(ctx.tenantId, work),
        match: (query) => readMatchingIdentifiers({ pool, authz, ctx }, query),
      },
    );
    if (result.state === 'refused') throw result.error;
    const { id, version } = found.workflow;
    return { workflowId: id, version, inputs: result.inputs };
  }

  function create(
    ctx: CatalogContext,
    input: RunWorkflowInput,
    authorizedAttributes: unknown,
    {
      ignoresPolicy,
      form: workedOut,
    }: LaunchOptions & { readonly form?: WorkedOutForm | undefined },
  ): Promise<RunWithVersionRow | 'policy_not_met' | 'changed'> {
    const { tenantId, actor } = ctx;
    return withTenantTransaction(pool, ctx, async (client) => {
      await lockTenantWorkflows(client, tenantId);
      const found = await findTrigger(client, ctx, input);
      // Also when a save changed who may launch it after the check.
      if (found === undefined || !isDeepStrictEqual(found.attributes, authorizedAttributes)) {
        throw workflowNotFound();
      }
      const { workflow, trigger } = found;
      const { published, userInputs, permissions } = trigger.config;
      if (!published) {
        throw new CatalogError('WORKFLOW_NOT_AVAILABLE', 'The trigger is not published', {
          details: { reason: 'not_published' },
        });
      }
      if (!isCurrent(workedOut, workflow, userInputs)) return 'changed';
      const { values, references } =
        workedOut?.inputs ?? readLaunchInputs(userInputs, input.inputs);
      await assertReferencesExist(client, tenantId, references);
      const { policy } = permissions;
      if (policy !== undefined && !ignoresPolicy) {
        const form = { inputs: userInputs, values };
        if (!(await isPolicyMet(client, ctx, policy, form))) return 'policy_not_met';
      }
      await assertRoom(client, ctx);

      const id = randomUUID();
      await insertRun(client, tenantId, {
        id,
        workflowId: workflow.id,
        version: workflow.version,
        trigger: trigger.identifier,
        triggerType: 'manual',
        triggerOutput: values,
        launchedBy: actor,
        causedBy: causeOf(actor),
        traceParent: activeTraceParent(),
      });
      const run = await selectRun(client, tenantId, id);
      if (run === undefined) throw new Error('The run that was created is not there');
      return run;
    });
  }
}
