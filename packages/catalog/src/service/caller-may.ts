/**
 * Whether the caller may do something, for a read that tells the UI which
 * controls to show (047 design D4). The write is authorized again on its own.
 */
import type { CerbosClient } from '@tayzu/authz';

import type { CatalogContext } from '../domain/context.js';
import { buildCheckRequest, type AuthorizationDeclaration } from './pipeline.js';

/**
 * Asks Cerbos without recording a decision: a "no" here is not a denied
 * operation, and logging it would fire the alert of `catalog.security.authz_denied`
 * each time a member opens a page. A caller with no role may do nothing, and a
 * Cerbos failure propagates, so the operation fails closed.
 */
export async function callerMay(
  authz: CerbosClient,
  ctx: CatalogContext,
  declaration: AuthorizationDeclaration,
): Promise<boolean> {
  const request = buildCheckRequest(ctx, declaration);
  if (request.principal.roles.length === 0) return false;
  const response = await authz.checkResources(request);
  return response.results[0]?.isAllowed(declaration.action) === true;
}
