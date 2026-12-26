/**
 * What the integrations worker is made of (004 design D1, D11). `./integrations-worker.js` loads it
 * once the telemetry has started, because the packages create their instruments when they load.
 */
import { createCerbosClient } from '@tayzu/authz';
import { createEntityService } from '@tayzu/catalog';
import {
  createEvaluator,
  createGithubAdapter,
  createGithubClient,
  createQueue,
  createWorker,
  parseGithubAppCredentials,
} from '@tayzu/integrations';

import {
  cerbosConnection,
  type Env,
  openWorkerHost,
  openWorkerPool,
  parseWorkerAddress,
  requiredVariable,
  type WorkerHost,
} from './worker-host.js';

/** Checks everything that the worker needs and serves its health. It takes no work yet. */
export async function openWorker(env: Env): Promise<WorkerHost> {
  const address = parseWorkerAddress(env);
  const cerbosAddress = requiredVariable(env, 'CERBOS_ADDRESS');
  const github = parseGithubAppCredentials(env);
  const app = openWorkerPool(env, 'DATABASE_URL', 'tayzu_app');
  const integrations = openWorkerPool(env, 'INTEGRATIONS_DATABASE_URL', 'tayzu_integrations');

  const authz = createCerbosClient(cerbosConnection(cerbosAddress));
  const worker = createWorker({
    queue: createQueue({ pool: integrations.pool }),
    appPool: app.pool,
    sources: [createGithubAdapter({ client: createGithubClient({ config: github }) })],
    entities: createEntityService({ pool: app.pool, authz, deadlockIsConflict: true }),
    evaluatorFactory: (tenantId) => createEvaluator({ owner: tenantId }),
  });
  return openWorkerHost({
    name: 'integrations worker',
    address,
    pools: [app, integrations],
    worker,
  });
}
