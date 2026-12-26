/**
 * The oRPC router of the workflows (006 design D12). It gives each call to the service with the raw
 * context of the host, which only the pipeline of the catalog reads and checks.
 */
import { implement } from '@orpc/server';
import { withApiErrors } from '@tayzu/catalog/pipeline';

import type { WorkflowService } from '../service/workflows.js';
import { workflowsContract } from './contract-definition.js';

export interface WorkflowRouterServices {
  readonly workflows: WorkflowService;
}

export function createWorkflowRouter({ workflows: service }: WorkflowRouterServices) {
  const os = implement(workflowsContract).$context<Record<string, unknown>>().workflows;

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
      listRuns: os.listRuns.handler(({ context, input }) =>
        withApiErrors(() => service.listRuns(context, input)),
      ),
      getRun: os.getRun.handler(({ context, input }) =>
        withApiErrors(() => service.getRun(context, input)),
      ),
    },
  };
}
