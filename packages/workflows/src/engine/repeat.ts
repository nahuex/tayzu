/** Which steps get another try when a run is tried again (007 design D2). */
import type { NodeConfig, WorkflowNode } from '../definition/nodes.js';
import type { NodeState } from '../persistence/runs-repository.js';

/** The step was open when its run ended, whatever its configuration says. */
const CLOSED_BY_RUN = new Set(['run_ended', 'worker_died']);
/** The receiver said that it did not do it, so it has to do it again. */
const DONE_AGAIN = new Set(['http_status', 'reported_failure']);
/** Nothing went out. */
const NOT_SENT = new Set([
  'address_refused',
  'request_invalid',
  'request_too_large',
  'secret_not_found',
]);

/** `timeout`: its report did not arrive, or nobody answered. */
export function continuesAfter(config: NodeConfig, reason: string): boolean {
  if ('onTimeout' in config && reason === 'timeout') return config.onTimeout === 'continue';
  return 'onFailure' in config && config.onFailure === 'continue';
}

/** The last try of a step. */
export interface LastTry {
  readonly state: NodeState;
  readonly reason: string | null;
}

/** It failed and ended the run, or it was closed because the run ended. */
export function isRepeated(config: NodeConfig, { state, reason }: LastTry): boolean {
  if (state !== 'failed' || reason === null) return false;
  return CLOSED_BY_RUN.has(reason) || !continuesAfter(config, reason);
}

/** With the same `webhook-id`: a receiver that already has the request can ignore it. */
export function repeatsRequest(reason: string | null): boolean {
  return reason === null || !DONE_AGAIN.has(reason);
}

/** For the person who decides: its receiver can get a second one that means the same. */
export function mayRepeatRequest({ config }: WorkflowNode, { reason }: LastTry): boolean {
  if (config.type !== 'WEBHOOK' || reason === null) return false;
  return repeatsRequest(reason) && !NOT_SENT.has(reason);
}
