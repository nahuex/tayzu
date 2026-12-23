/** The integration of a run or of a batch, read as `tayzu_app` in its tenant. */
import { CatalogError } from '@tayzu/catalog';
import { withTenantTransaction } from '@tayzu/db';

import type { SourceAdapter } from '../adapters/types.js';
import { type Mapping, parseMapping } from '../mapping/parse.js';
import {
  selectStoredIntegration,
  type StoredIntegration,
} from '../persistence/integrations-repository.js';
import type { Pool } from '../queue/database.js';
import type { IntegrationRef } from '../queue/queue.js';

export interface LoadedIntegration extends Omit<StoredIntegration, 'mapping'> {
  readonly id: string;
  readonly tenantId: string;
  readonly adapter: SourceAdapter;
  /** Null when the stored one is not valid for this version of the code. */
  readonly mapping: Mapping | null;
}

function readMapping(stored: unknown, { objectKinds }: SourceAdapter): Mapping | null {
  try {
    return parseMapping(stored, { kinds: objectKinds });
  } catch (error: unknown) {
    if (error instanceof CatalogError) return null;
    throw error;
  }
}

/** Undefined when it was disconnected. */
export async function loadIntegration(
  pool: Pool,
  sources: readonly SourceAdapter[],
  { tenantId, integrationId }: IntegrationRef,
): Promise<LoadedIntegration | undefined> {
  const stored = await withTenantTransaction(pool, { tenantId }, (client) =>
    selectStoredIntegration(client, tenantId, integrationId),
  );
  if (stored === undefined) return undefined;
  const adapter = sources.find(({ kind }) => kind === stored.kind);
  if (adapter === undefined) throw new Error('No source has the kind of this integration');
  return {
    ...stored,
    id: integrationId,
    tenantId,
    adapter,
    mapping: readMapping(stored.mapping, adapter),
  };
}
