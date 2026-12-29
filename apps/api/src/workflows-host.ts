/** What `createApp` mounts of `@tayzu/workflows` (006 design D1, D12): its operations. A worker runs them. */
import { createBlueprintService } from '@tayzu/catalog';
import { createJqRunner } from '@tayzu/expressions';
import {
  createFormRunners,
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
  const forms = createFormRunners();
  const workflows = createWorkflowService({
    pool,
    authz,
    jq,
    forms,
    blueprints: createBlueprintService({ pool, authz }),
    readNames,
  });
  const secretsKey = keys?.secrets ?? null;
  const secrets = createWorkflowSecretService({ pool, authz, secretsKey });
  const inputs = createWorkflowInputService({ pool, authz, readNames });
  return {
    router: createWorkflowRouter({ workflows, inputs, secrets }),
    /** Ends the threads that run jq. */
    close: async () => {
      await Promise.all([jq.close(), forms.close()]);
    },
  };
}
