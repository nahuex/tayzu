/**
 * The oRPC router of the workflows (006 design D12). It gives each call to the service with the raw
 * context of the host, which only the pipeline of the catalog reads and checks.
 */
import { implement } from '@orpc/server';
import { withApiErrors } from '@tayzu/catalog/pipeline';

import type { WorkflowInputService } from '../service/workflow-inputs.js';
import type { WorkflowSecretService } from '../service/workflow-secrets.js';
import type { WorkflowService } from '../service/workflows.js';
import { workflowsContract } from './contract-definition.js';

export interface WorkflowRouterServices {
  readonly workflows: WorkflowService;
  readonly inputs: WorkflowInputService;
  readonly secrets: WorkflowSecretService;
}

export function createWorkflowRouter({
  workflows: service,
  inputs,
  secrets,
}: WorkflowRouterServices) {
  const {
    workflows: os,
    workflowInputs: osInputs,
    workflowSecrets: osSecrets,
  } = implement(workflowsContract).$context<Record<string, unknown>>();

  return {
    workflows: {
      list: os.list.handler(({ context, input }) =>
        withApiErrors(() => service.list(context, input)),
      ),
      get: os.get.handler(({ context, input }) => withApiErrors(() => service.get(context, input))),
      create: os.create.handler(({ context, input }) =>
        withApiErrors(() => service.create(context, input)),
      ),
      update: os.update.handler(({ context, input }) =>
        withApiErrors(() => service.update(context, input)),
      ),
      delete: os.delete.handler(({ context, input }) =>
        withApiErrors(() => service.delete(context, input)),
      ),
      run: os.run.handler(({ context, input }) => withApiErrors(() => service.run(context, input))),
      getForm: os.getForm.handler(({ context, input }) =>
        withApiErrors(() => service.getForm(context, input)),
      ),
      listRuns: os.listRuns.handler(({ context, input }) =>
        withApiErrors(() => service.listRuns(context, input)),
      ),
      getRun: os.getRun.handler(({ context, input }) =>
        withApiErrors(() => service.getRun(context, input)),
      ),
      listRunLogs: os.listRunLogs.handler(({ context, input }) =>
        withApiErrors(() => service.listRunLogs(context, input)),
      ),
      listEntityRuns: os.listEntityRuns.handler(({ context, input }) =>
        withApiErrors(() => service.listEntityRuns(context, input)),
      ),
      cancelRun: os.cancelRun.handler(({ context, input }) =>
        withApiErrors(() => service.cancelRun(context, input)),
      ),
      retryRun: os.retryRun.handler(({ context, input }) =>
        withApiErrors(() => service.retryRun(context, input)),
      ),
    },
    workflowInputs: {
      list: osInputs.list.handler(({ context, input }) =>
        withApiErrors(() => inputs.list(context, input)),
      ),
      respond: osInputs.respond.handler(({ context, input }) =>
        withApiErrors(() => inputs.respond(context, input)),
      ),
    },
    workflowSecrets: {
      list: osSecrets.list.handler(({ context, input }) =>
        withApiErrors(() => secrets.list(context, input)),
      ),
      set: osSecrets.set.handler(({ context, input }) =>
        withApiErrors(() => secrets.set(context, input)),
      ),
      delete: osSecrets.delete.handler(({ context, input }) =>
        withApiErrors(() => secrets.delete(context, input)),
      ),
      rotateSigningKey: osSecrets.rotateSigningKey.handler(({ context, input }) =>
        withApiErrors(() => secrets.rotateSigningKey(context, input)),
      ),
    },
  };
}
