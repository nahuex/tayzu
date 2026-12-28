/** Launching a workflow by hand (006 design D5, D6, D12). A person and an agent launch it here alike. */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { isSpanContextValid, trace } from '@opentelemetry/api';
import { CatalogError } from '@tayzu/catalog';
import {
  type AuthorizationDeclaration,
  callerMay,
  type CatalogContext,
  defineCatalogOperation,
  limitExceeded,
  parseObject,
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
import { assertReferencesExist, readLaunchInputs } from './launch-inputs.js';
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
  const { workflow, trigger } = parseObject(input, '', ['workflow', 'trigger', 'inputs']);
  readName(workflow, '/workflow');
  readName(trigger, '/trigger');
}

interface Found {
  readonly workflow: WorkflowRow;
  readonly trigger: ManualTrigger;
  readonly attributes: NonNullable<AuthorizationDeclaration['attributes']>;
}

async function find(
  client: PoolClient,
  ctx: CatalogContext,
  input: RunWorkflowInput,
): Promise<Found | undefined> {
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

export function defineLaunchOperation({ pool, authz }: WorkflowServiceOptions) {
  const operation = defineCatalogOperation<RunWorkflowInput, RunSummary>({
    name: 'run',
    spanPrefix: 'workflows',
    pool,
    authz,
    validateInput: parseRunInput,
    authorization: ({ input }) => workflowCheck('execute', input.workflow),
    loadAttributes: async ({ ctx, client, input }) => (await find(client, ctx, input))?.attributes,
    mapError: deniedAs(workflowNotFound),
    compose: async ({ ctx, input, authorizedAttributes }) => {
      const asked = { workflow: input.workflow, attributes: { ...authorizedAttributes } };
      const run = await launchAsAllowed(authz, ctx, asked, (options) =>
        create(ctx, input, authorizedAttributes, options),
      );
      emitSecurityEvent('catalog.security.workflow_launched', ctx);
      return toRunSummary(run);
    },
  });
  return operation;

  function create(
    ctx: CatalogContext,
    input: RunWorkflowInput,
    authorizedAttributes: unknown,
    { ignoresPolicy }: LaunchOptions,
  ): Promise<RunWithVersionRow | 'policy_not_met'> {
    const { tenantId, actor } = ctx;
    return withTenantTransaction(pool, ctx, async (client) => {
      await lockTenantWorkflows(client, tenantId);
      const found = await find(client, ctx, input);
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
      const { values, references } = readLaunchInputs(userInputs, input.inputs);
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
