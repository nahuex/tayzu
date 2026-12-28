/** Cancels a run and tries one again, for who launched it and for administrators (007 design D1, D2). */
import { isDeepStrictEqual } from 'node:util';

import { CatalogError } from '@tayzu/catalog';
import { callerMay, type CatalogContext, defineCatalogOperation } from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';

import { cancelRun as cancelStored } from '../engine/cancel-run.js';
import { causeOf, joinCause } from '../engine/cause.js';
import { lockTenantWorkflows, type PoolClient } from '../persistence/database.js';
import { lockRun } from '../persistence/node-reports.js';
import {
  requeueRun,
  type RunWithVersionRow,
  selectNodeRuns,
  selectRun,
} from '../persistence/runs-repository.js';
import { attributeKeys } from '../telemetry/contract.js';
import { isPolicyMet } from './launch-policy.js';
import { planRetry } from './run-retry.js';
import { countRun } from '../telemetry/instruments.js';
import { emitSecurityEvent } from './security-events.js';
import {
  assertRoom,
  launchAsAllowed,
  launchNotAllowed,
  type LaunchOptions,
} from './workflow-launch.js';
import {
  deniedAs,
  launchAttributes,
  manualTriggersOf,
  parseRun,
  runAttributes,
  runCheck,
  type RunInput,
  runNotFound,
  workflowCheck,
  type WorkflowServiceOptions,
} from './workflow-operation.js';
import { type RunSummary, toRunSummary } from './workflow-output.js';

/** For who launches one with these inputs now. Undefined when it was not launched by hand. */
export function manualTriggerOf({ trigger_type, trigger, definition }: RunWithVersionRow) {
  if (trigger_type !== 'manual') return undefined;
  try {
    return manualTriggersOf(definition).find(({ identifier }) => identifier === trigger);
  } catch {
    // One that this version of Tayzu does not accept is not tried again.
    return undefined;
  }
}

async function selectRetryable(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<RunWithVersionRow> {
  const run = await selectRun(client, tenantId, id);
  if (run === undefined) throw runNotFound();
  const { refusal } = planRetry(run, await selectNodeRuns(client, tenantId, id));
  if (refusal === null) return run;
  throw new CatalogError('WORKFLOW_RUN_NOT_RETRYABLE', 'The run cannot be tried again', {
    details: { reason: refusal },
  });
}

export function defineRunControlOperations({ pool, authz }: WorkflowServiceOptions) {
  const common = {
    spanPrefix: 'workflows',
    pool,
    authz,
    validateInput: parseRun,
    loadAttributes: runAttributes,
    mapError: deniedAs(runNotFound),
  } as const;

  const cancelRun = defineCatalogOperation<RunInput, RunSummary>({
    ...common,
    name: 'cancelRun',
    authorization: ({ input }) => runCheck('cancel', input.run),
    compose: async ({ ctx, input: { run: id } }) => {
      const { tenantId, actor } = ctx;
      const { outcome, run } = await withTenantTransaction(pool, ctx, async (client) => {
        const cancellation = { by: actor, causes: causeOf(actor) };
        const cancelled = await cancelStored(client, { tenantId, id }, cancellation);
        return { outcome: cancelled, run: await selectRun(client, tenantId, id) };
      });
      if (run === undefined) throw runNotFound();
      if (outcome === 'ended')
        throw new CatalogError('WORKFLOW_RUN_ENDED', 'The run ended already');
      const { created_at: createdAt, trigger_type: triggerType } = run;
      if (outcome === 'cancelled') {
        countRun({ id, tenantId, triggerType }, { state: 'cancelled', createdAt });
      }
      if (outcome !== 'asked') {
        emitSecurityEvent('catalog.security.workflow_run_cancelled', ctx, {
          [attributeKeys.runId]: id,
        });
      }
      return toRunSummary(run);
    },
  });

  const retryRun = defineCatalogOperation<RunInput, RunSummary>({
    ...common,
    name: 'retryRun',
    authorization: ({ input }) => runCheck('retry', input.run),
    compose: async ({ ctx, input: { run: id } }) => {
      const found = await withTenantTransaction(pool, ctx, (client) =>
        selectRetryable(client, ctx.tenantId, id),
      );
      const trigger = manualTriggerOf(found);
      const attributes = trigger && launchAttributes(ctx, trigger.config.permissions);
      if (
        attributes &&
        !(await callerMay(authz, ctx, workflowCheck('execute', found.workflow, attributes)))
      ) {
        throw launchNotAllowed();
      }
      const asked = { workflow: found.workflow, attributes: { ...attributes } };
      const run = await launchAsAllowed(authz, ctx, asked, (options) =>
        retry(ctx, id, attributes, options),
      );
      emitSecurityEvent('catalog.security.workflow_run_retried', ctx, {
        [attributeKeys.runId]: id,
      });
      return toRunSummary(run);
    },
  });

  function retry(
    ctx: CatalogContext,
    id: string,
    authorizedAttributes: unknown,
    { ignoresPolicy }: LaunchOptions,
  ): Promise<RunWithVersionRow | 'policy_not_met'> {
    const { tenantId, actor } = ctx;
    return withTenantTransaction(pool, ctx, async (client) => {
      // In the order of what follows the end of a run.
      await lockTenantWorkflows(client, tenantId);
      if (!(await lockRun(client, tenantId, id))) throw runNotFound();
      const run = await selectRetryable(client, tenantId, id);
      const trigger = manualTriggerOf(run);
      if (trigger) {
        const { permissions, userInputs } = trigger.config;
        // A save changed it after the check. It has another version, so this is only a guard.
        if (!isDeepStrictEqual(launchAttributes(ctx, permissions), authorizedAttributes)) {
          throw launchNotAllowed();
        }
        const { policy } = permissions;
        const values = run.trigger_output as Readonly<Record<string, unknown>>;
        const form = { inputs: userInputs, values };
        if (
          policy !== undefined &&
          !ignoresPolicy &&
          !(await isPolicyMet(client, ctx, policy, form))
        ) {
          return 'policy_not_met';
        }
      }
      await assertRoom(client, ctx, { withRetries: true });
      const before = { causedBy: run.caused_by, causeUnknown: run.cause_unknown };
      await requeueRun(client, tenantId, id, joinCause(before, causeOf(actor)));
      const retried = await selectRun(client, tenantId, id);
      if (retried === undefined) throw new Error('The run that was tried again is not there');
      return retried;
    });
  }

  return { cancelRun, retryRun };
}
