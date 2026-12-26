/**
 * What the workflows worker is made of (006 design D1, D11). `./workflows-worker.js` loads it once
 * the telemetry has started, because the packages create their instruments when they load.
 */
import { createCerbosClient } from '@tayzu/authz';
import { createEntityService } from '@tayzu/catalog';
import {
  createWorkflowProcess,
  parseWorkflowWorkerKeys,
  WORKFLOW_CALLBACK_PATH,
} from '@tayzu/workflows';

import {
  cerbosConnection,
  type Env,
  openWorkerHost,
  openWorkerPool,
  parseWorkerAddress,
  requiredVariable,
  type WorkerHost,
} from './worker-host.js';

const PUBLIC_URL = 'WORKFLOW_CALLBACK_BASE_URL';

/** The public address of the API, where a receiver sends its report. */
function parseCallbackUrl(env: Env): string {
  const value = requiredVariable(env, PUBLIC_URL);
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (url?.protocol !== 'https:' || url.href !== `${url.origin}/`) {
    throw new Error(`${PUBLIC_URL} must be an https origin, with no path.`);
  }
  return `${url.origin}${WORKFLOW_CALLBACK_PATH}`;
}

/** This process sends requests to addresses that tenants write, so it never has the keys of GitHub. */
function refuseGithub(env: Env): void {
  const names = Object.keys(env).filter((name) => name.startsWith('GITHUB_APP_') && env[name]);
  if (names.length > 0) {
    throw new Error(`The workflows worker must not receive ${names.join(', ')}.`);
  }
}

/** Checks everything that the worker needs and serves its health. It takes no work yet. */
export async function openWorker(env: Env): Promise<WorkerHost> {
  refuseGithub(env);
  const address = parseWorkerAddress(env);
  const cerbosAddress = requiredVariable(env, 'CERBOS_ADDRESS');
  const callbackUrl = parseCallbackUrl(env);
  const keys = parseWorkflowWorkerKeys(env);
  const app = openWorkerPool(env, 'DATABASE_URL', 'tayzu_app');
  const workflows = openWorkerPool(env, 'WORKFLOWS_DATABASE_URL', 'tayzu_workflows');

  const authz = createCerbosClient(cerbosConnection(cerbosAddress));
  const worker = createWorkflowProcess({
    appPool: app.pool,
    workflowsPool: workflows.pool,
    entities: createEntityService({ pool: app.pool, authz }),
    keys,
    callbackUrl,
  });
  return openWorkerHost({ name: 'workflows worker', address, pools: [app, workflows], worker });
}
