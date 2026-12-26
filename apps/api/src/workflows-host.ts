/** What `createApp` mounts of `@tayzu/workflows` (006 design D1, D12): its operations. A worker runs them. */
import { createBlueprintService } from '@tayzu/catalog';
import { createJqRunner } from '@tayzu/expressions';
import {
  createWorkflowRouter,
  createWorkflowSecretService,
  createWorkflowService,
  type WorkflowApiKeys,
  type WorkflowServiceOptions,
} from '@tayzu/workflows';

export interface WorkflowsHostOptions extends Pick<WorkflowServiceOptions, 'pool' | 'authz'> {
  /** Without them, no secret can be saved. */
  readonly keys?: WorkflowApiKeys | undefined;
}

export function createWorkflowsHost({ pool, authz, keys }: WorkflowsHostOptions) {
  const jq = createJqRunner();
  const workflows = createWorkflowService({
    pool,
    authz,
    jq,
    blueprints: createBlueprintService({ pool, authz }),
  });
  const secretsKey = keys?.secrets ?? null;
  const secrets = createWorkflowSecretService({ pool, authz, secretsKey });
  return {
    router: createWorkflowRouter({ workflows, secrets }),
    /** Ends the thread that compiles the expressions of a definition. */
    close: () => jq.close(),
  };
}
