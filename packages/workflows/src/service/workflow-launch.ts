/** Launching a workflow by hand (006 design D5, D6, D12). A person and an agent launch it here alike. */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { isSpanContextValid, trace } from '@opentelemetry/api';
import { CatalogError } from '@tayzu/catalog';
import {
  type AuthorizationDeclaration,
  type CatalogContext,
  defineCatalogOperation,
  limitExceeded,
  parseObject,
  readEntityIds,
  TEAM_BLUEPRINT_IDENTIFIER,
} from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';

import type { InputReference } from '../definition/inputs.js';
import { lockTenantWorkflows, type PoolClient } from '../persistence/database.js';
import {
  insertRun,
  MAX_QUEUED_RUNS,
  selectRun,
  selectRunLoad,
} from '../persistence/runs-repository.js';
import { selectWorkflow, type WorkflowRow } from '../persistence/workflows-repository.js';
import { inputInvalid, readLaunchInputs, type ReferenceAt } from './launch-inputs.js';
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

const LIMITS = { launched: 60, queued: MAX_QUEUED_RUNS };
const USER_BLUEPRINT_IDENTIFIER = '_user';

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

function blueprintOf(reference: InputReference): string {
  switch (reference.type) {
    case 'entity':
      return reference.blueprint;
    case 'user':
      return USER_BLUEPRINT_IDENTIFIER;
    case 'team':
      return TEAM_BLUEPRINT_IDENTIFIER;
  }
}

async function assertReferencesExist(
  client: PoolClient,
  tenantId: string,
  references: readonly ReferenceAt[],
): Promise<void> {
  const paths: string[] = [];
  for (const blueprint of new Set(references.map(({ reference }) => blueprintOf(reference)))) {
    const group = references.filter(({ reference }) => blueprintOf(reference) === blueprint);
    const identifiers = group.map(({ identifier }) => identifier);
    const ids = await readEntityIds(client, { tenantId, blueprint, identifiers });
    paths.push(...group.filter((item) => !ids.has(item.identifier)).map(({ path }) => path));
  }
  if (paths.length > 0) {
    throw inputInvalid(paths.map((path) => ({ path, message: 'Does not exist' })));
  }
}

async function assertRoom(client: PoolClient, tenantId: string): Promise<void> {
  const { launched, queued } = await selectRunLoad(client, tenantId, LIMITS);
  if (launched >= LIMITS.launched) {
    limitExceeded('workflows.launchesPerMinute', 'Too many workflows were launched in a minute');
  }
  if (queued >= LIMITS.queued) {
    throw new CatalogError('WORKFLOW_QUEUE_FULL', 'Too many runs wait in the organization');
  }
}

/** The W3C `traceparent` of the active span, so that the run continues its trace. */
function activeTraceParent(): string | undefined {
  const span = trace.getActiveSpan()?.spanContext();
  if (span === undefined || !isSpanContextValid(span)) return undefined;
  const flags = span.traceFlags.toString(16).padStart(2, '0');
  return `00-${span.traceId}-${span.spanId}-${flags}`;
}

export function defineLaunchOperation({ pool, authz }: WorkflowServiceOptions) {
  return defineCatalogOperation<RunWorkflowInput, RunSummary>({
    name: 'run',
    spanPrefix: 'workflows',
    pool,
    authz,
    validateInput: parseRunInput,
    authorization: ({ input }) => workflowCheck('execute', input.workflow),
    loadAttributes: async ({ ctx, client, input }) => (await find(client, ctx, input))?.attributes,
    mapError: deniedAs(workflowNotFound),
    compose: async ({ ctx, input, authorizedAttributes }) => {
      const { tenantId, actor } = ctx;
      const run = await withTenantTransaction(pool, ctx, async (client) => {
        await lockTenantWorkflows(client, tenantId);
        const found = await find(client, ctx, input);
        // Also when a save changed who may launch it after the check.
        if (found === undefined || !isDeepStrictEqual(found.attributes, authorizedAttributes)) {
          throw workflowNotFound();
        }
        const { workflow, trigger } = found;
        if (!trigger.config.published) {
          throw new CatalogError('WORKFLOW_NOT_AVAILABLE', 'The trigger is not published', {
            details: { reason: 'not_published' },
          });
        }
        const { values, references } = readLaunchInputs(trigger.config.userInputs, input.inputs);
        await assertReferencesExist(client, tenantId, references);
        await assertRoom(client, tenantId);

        const id = randomUUID();
        await insertRun(client, tenantId, {
          id,
          workflowId: workflow.id,
          version: workflow.version,
          trigger: trigger.identifier,
          triggerType: 'manual',
          triggerOutput: values,
          launchedBy: actor,
          traceParent: activeTraceParent(),
        });
        return selectRun(client, tenantId, id);
      });
      if (run === undefined) throw new Error('The run that was created is not there');
      emitSecurityEvent('catalog.security.workflow_launched', ctx);
      return toRunSummary(run);
    },
  });
}
