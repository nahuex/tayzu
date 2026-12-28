/** What `createApp` mounts of `@tayzu/workflows` (006 design D1, D12): its operations. A worker runs them. */
import { createBlueprintService } from '@tayzu/catalog';
import { createJqRunner } from '@tayzu/expressions';
import {
  createWorkflowInputService,
  createWorkflowRouter,
  createWorkflowSecretService,
  createWorkflowService,
  type WorkflowApiKeys,
  type WorkflowServiceOptions,
} from '@tayzu/workflows';

export interface WorkflowsHostOptions extends Pick<
  WorkflowServiceOptions,
  'pool' | 'authz' | 'readNames'
> {
  /** Without them, no secret can be saved. */
  readonly keys?: WorkflowApiKeys | undefined;
}

export function createWorkflowsHost({ pool, authz, readNames, keys }: WorkflowsHostOptions) {
  const jq = createJqRunner();
  const workflows = createWorkflowService({
    pool,
    authz,
    jq,
    blueprints: createBlueprintService({ pool, authz }),
    readNames,
  });
  const secretsKey = keys?.secrets ?? null;
  const secrets = createWorkflowSecretService({ pool, authz, secretsKey });
  const inputs = createWorkflowInputService({ pool, authz, readNames });
  return {
    router: createWorkflowRouter({ workflows, inputs, secrets }),
    /** Ends the thread that compiles the expressions of a definition. */
    close: () => jq.close(),
  };
}
