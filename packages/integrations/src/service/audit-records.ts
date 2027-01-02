/** What an integration has in the audit log (015 design D1). Nothing of its connection is there. */
import {
  appendAuditEvent,
  type AuditEventRecord,
  type CatalogContext,
} from '@tayzu/catalog/pipeline';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { RecordedIntegration } from '../persistence/integrations-repository.js';
import type { PoolClient } from '../queue/database.js';

export const contentOf = ({ kind, title, account_name, mapping }: RecordedIntegration): object => ({
  kind,
  title,
  accountName: account_name,
  mapping,
});

/** The last write of its transaction. */
export async function recordIntegration(
  client: PoolClient,
  ctx: CatalogContext,
  { id, account_name }: Pick<RecordedIntegration, 'id' | 'account_name'>,
  change: Pick<AuditEventRecord, 'action' | 'before' | 'after'>,
): Promise<void> {
  await appendAuditEvent(drizzle(client), ctx, {
    kind: 'integration',
    id,
    name: account_name,
    ...change,
  });
}
