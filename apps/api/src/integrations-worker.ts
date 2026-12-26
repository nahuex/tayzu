/**
 * Process entry point of the integrations worker (004 design D1), of the same image as the API. It
 * takes work as `tayzu_integrations`, writes as `tayzu_app`, and serves only its health.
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
  name: 'integrations worker',
  load: () => import('./integrations-worker-host.js'),
};

export function start(env: Env, options?: StartOptions): Promise<RunningWorker> {
  return startWorker(env, WORKER, options);
}

if (isEntryPoint(import.meta.url)) {
  start(process.env).catch((error: unknown) => {
    reportStartFailure(WORKER, error);
  });
}
