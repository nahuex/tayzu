/**
 * An authorization-engine error is an internal error, not a denial (048 design D11). The
 * caller still fails closed with its usual answer (Q28); this only logs and counts it.
 */
import { emitIdentityEvent } from '@tayzu/auth';
import { recordAuthzError } from '@tayzu/catalog';

/**
 * Emits `identity.internal_error` and adds 1 to `tayzu.authz.errors`. Only the operation name
 * and the fixed error type are recorded: the engine's message never reaches a signal.
 */
export function reportAuthzEngineError(operation: string, kind: string, action: string): void {
  emitIdentityEvent({
    name: 'identity.internal_error',
    severity: 'ERROR',
    attributes: { 'tayzu.catalog.operation': operation, 'error.type': 'authz_unavailable' },
  });
  recordAuthzError(kind, action);
}
