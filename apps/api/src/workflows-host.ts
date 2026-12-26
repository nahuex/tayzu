/** What `createApp` mounts of `@tayzu/workflows` (006 design D1, D12): its operations. A worker runs them. */
import { createBlueprintService } from '@tayzu/catalog';
import { createJqRunner } from '@tayzu/expressions';
import {
  createWorkflowRouter,
  createWorkflowService,
  type WorkflowServiceOptions,
} from '@tayzu/workflows';

export type WorkflowsHostOptions = Pick<WorkflowServiceOptions, 'pool' | 'authz'>;

export function createWorkflowsHost({ pool, authz }: WorkflowsHostOptions) {
  const jq = createJqRunner();
  const workflows = createWorkflowService({
    pool,
    authz,
    jq,
    blueprints: createBlueprintService({ pool, authz }),
  });
  return {
    router: createWorkflowRouter({ workflows }),
    /** Ends the thread that compiles the expressions of a definition. */
    close: () => jq.close(),
  };
}
