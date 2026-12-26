/**
 * Process entry point of the workflows worker (006 design D1), of the same image as the API. It takes
 * work as `tayzu_workflows`, does it as `tayzu_app`, and serves only its health.
 */
import type { Env } from './worker-host.js';
import {
  isEntryPoint,
  reportStartFailure,
  type RunningWorker,
  type StartOptions,
  startWorker,
  type WorkerProcess,
} from './worker-process.js';

const WORKER: WorkerProcess = {
  name: 'workflows worker',
  load: () => import('./workflows-worker-host.js'),
  // The address of a webhook can have a secret in its path, and `workflows.node` covers the request.
  telemetry: { outgoingRequests: false },
};

export function start(env: Env, options?: StartOptions): Promise<RunningWorker> {
  return startWorker(env, WORKER, options);
}

if (isEntryPoint(import.meta.url)) {
  start(process.env).catch((error: unknown) => {
    reportStartFailure(WORKER, error);
  });
}
