/**
 * Whether the caller may do something, for a read that tells the UI which
 * controls to show (047 design D4). The write is authorized again on its own.
 */
import { type CerbosClient, MAX_RESOURCES_PER_CHECK } from '@tayzu/authz';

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
  const [answer] = await callerMayEach(authz, ctx, [declaration]);
  return answer === true;
}

/** As `callerMay`, with an answer for each declaration, in their order. */
export async function callerMayEach(
  authz: CerbosClient,
  ctx: CatalogContext,
  declarations: readonly AuthorizationDeclaration[],
): Promise<boolean[]> {
  const answers: boolean[] = [];
  for (let start = 0; start < declarations.length; start += MAX_RESOURCES_PER_CHECK) {
    const group = declarations.slice(start, start + MAX_RESOURCES_PER_CHECK);
    const requests = group.map((declaration) => buildCheckRequest(ctx, declaration));
    const principal = requests[0]?.principal;
    if (principal === undefined || principal.roles.length === 0) {
      return declarations.map(() => false);
    }
    const resources = requests.flatMap((request) => request.resources);
    const { results } = await authz.checkResources({ principal, resources });
    answers.push(...group.map(({ action }, index) => results[index]?.isAllowed(action) === true));
  }
  return answers;
}
