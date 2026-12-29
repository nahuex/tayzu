/** Everything that a process needs to run the workflows (006 design D1). */
import { createShowLogs } from '../logs/show-logs.js';
import { createCalculations, type EntityWriter } from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';
import { listen } from '@tayzu/db/worker';
import { createJqRunner } from '@tayzu/expressions';

import type { WorkflowWorkerKeys } from '../config.js';
import { createConclusions } from '../engine/conclusions.js';
import { createRunStore } from '../engine/run-store.js';
import { conditionExecutor } from '../nodes/condition.js';
import { createExecuteWorkflowExecutor } from '../nodes/execute-workflow.js';
import { createInputExecutor } from '../nodes/input.js';
import { createSendRequest, type SendRequest } from '../nodes/send-request.js';
import { createUpsertEntityExecutor } from '../nodes/upsert-entity.js';
import { createWebhookExecutor } from '../nodes/webhook.js';
import { lockTenantWorkflows, type Pool } from '../persistence/database.js';
import { deleteUnusedVersions } from '../persistence/workflows-repository.js';
import { createQueueAge } from '../queue/age.js';
import { WAKE_CHANNEL } from '../queue/channel.js';
import { type CleanedRun, createRunQueue } from '../queue/run-queue.js';
import { createSecretReader } from '../secrets/reader.js';
import { createFormRunners } from '../service/form-runners.js';
import { countRequest, emitAddressRefused } from '../telemetry/instruments.js';
import { createTriggers } from '../triggers/triggers.js';
import { createWorkflowWorker, type WorkerIntervals, type WorkflowWorker } from './worker.js';

export interface WorkflowProcessOptions {
  /** As `tayzu_app`, in one tenant at a time. */
  readonly appPool: Pool;
  /** As `tayzu_workflows`: which work there is, across all tenants. */
  readonly workflowsPool: Pool;
  readonly entities: EntityWriter['entities'];
  readonly keys: WorkflowWorkerKeys;
  /** Where a receiver sends its report. */
  readonly callbackUrl: string;
  readonly now?: () => Date;
  readonly send?: SendRequest;
  readonly intervals?: Partial<WorkerIntervals>;
}

export function createWorkflowProcess({
  appPool,
  workflowsPool,
  entities,
  keys,
  callbackUrl,
  now,
  send = createSendRequest(),
  intervals = {},
}: WorkflowProcessOptions): WorkflowWorker {
  const clock = now && { now };
  const secrets = createSecretReader({ pool: appPool, keys: keys.secrets });
  const forms = createFormRunners();
  const calculations = createCalculations({ pool: appPool, ...clock });
  const worker = createWorkflowWorker({
    queue: createRunQueue({ pool: workflowsPool, ...clock }),
    store: createRunStore({ pool: appPool, ...clock }),
    triggers: createTriggers({
      pool: appPool,
      workerPool: workflowsPool,
      calculations,
      jqFactory: createJqRunner,
      ...clock,
    }),
    conclusions: createConclusions({ pool: appPool, workerPool: workflowsPool, ...clock }),
    showLogs: createShowLogs({ pool: appPool, workerPool: workflowsPool, secrets }),
    executors: {
      CONDITION: conditionExecutor,
      INPUT: createInputExecutor({ ...clock }),
      EXECUTE_WORKFLOW: createExecuteWorkflowExecutor({ pool: appPool, forms, ...clock }),
      UPSERT_ENTITY: createUpsertEntityExecutor({ entities }),
      WEBHOOK: createWebhookExecutor({
        send,
        secrets,
        callbacks: { url: callbackUrl, keys: keys.callbacks },
        onAnswer: countRequest,
        onAddressRefused: ({ run }) => {
          emitAddressRefused(run.tenantId, run.id);
        },
        ...clock,
      }),
    },
    jqFactory: createJqRunner,
    listen: (onWake) => listen({ pool: workflowsPool, channel: WAKE_CHANNEL, onWake }),
    cleanVersions: (runs) => cleanVersions(appPool, runs),
    readAges: createQueueAge({ pool: workflowsPool, ...clock }),
    intervals,
  });
  return {
    ...worker,
    async stop() {
      await worker.stop();
      await forms.close();
      await calculations.close();
    },
  };
}

/** Each workflow once. */
async function cleanVersions(pool: Pool, runs: readonly CleanedRun[]): Promise<void> {
  const tenantOf = new Map(runs.map(({ tenantId, workflowId }) => [workflowId, tenantId]));
  for (const [workflowId, tenantId] of tenantOf) {
    await withTenantTransaction(pool, { tenantId }, async (client) => {
      await lockTenantWorkflows(client, tenantId);
      await deleteUnusedVersions(client, tenantId, workflowId);
    });
  }
}
