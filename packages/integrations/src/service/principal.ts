/** Who an integration is when the worker writes its entities (004 design D8). */
import type { CatalogContext } from '@tayzu/catalog/pipeline';

import type { Mapping } from '../mapping/parse.js';

/** The stored row, with its mapping already parsed. */
export interface IntegrationPrincipalInput {
  readonly id: string;
  readonly tenantId: string;
  readonly mapping: Mapping;
}

/**
 * The context of its writes. No rule gives anything to the role `integration`, so all it can do
 * comes from moderating the blueprints that its mapping names.
 */
export function integrationPrincipal({
  id,
  tenantId,
  mapping,
}: IntegrationPrincipalInput): CatalogContext {
  const blueprints = new Set(mapping.resources.map(({ blueprint }) => blueprint));
  return {
    tenantId,
    actor: { type: 'integration', id },
    principal: { roles: ['integration'], teams: [], moderatedBlueprints: [...blueprints] },
  };
}
