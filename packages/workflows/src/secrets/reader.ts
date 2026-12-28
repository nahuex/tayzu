/** Opens the secrets that a node names. Only the worker has the keys (006 design D11). */
import { withTenantTransaction } from '@tayzu/db';

import { NodeFailure } from '../engine/node-executor.js';
import type { SecretReader } from '../nodes/webhook.js';
import type { Pool } from '../persistence/database.js';
import { type LockedRow, saveRelocked, selectLocked } from '../persistence/secrets-repository.js';
import {
  openSecret,
  type PrivateVaultKeys,
  relockSecret,
  SecretNotOpenedError,
  type SecretPlace,
  SIGNING_KEY_NAME,
} from './vault.js';

export interface SecretReaderOptions {
  /** As `tayzu_app`. */
  readonly pool: Pool;
  readonly keys: PrivateVaultKeys;
}

export function createSecretReader({ pool, keys }: SecretReaderOptions): SecretReader {
  /** Those that are there, by name. One of an old key is stored with the current one. */
  async function openAll(
    tenantId: string,
    kind: SecretPlace['kind'],
    names: readonly string[],
    since?: Date,
  ): Promise<ReadonlyMap<string, string>> {
    if (names.length === 0) return new Map();
    return withTenantTransaction(pool, { tenantId }, async (client) => {
      const opened = new Map<string, string>();
      for (const row of await selectLocked(client, { tenantId, kind, names })) {
        // What was sent had another value, and nobody has it to look for it.
        if (since !== undefined && row.updatedAt >= since) throw new NodeFailure('secret_changed');
        const place = { tenantId, kind, name: row.name };
        opened.set(row.name, openOne(place, row));
        const relocked = relockSecret(place, row, keys);
        if (relocked !== undefined) await saveRelocked(client, place, row, relocked);
      }
      return opened;
    });
  }

  function openOne(place: SecretPlace, row: LockedRow): string {
    try {
      return openSecret(place, row, keys);
    } catch (error: unknown) {
      if (error instanceof SecretNotOpenedError) throw new NodeFailure('secret_not_opened');
      throw error;
    }
  }

  return {
    async open(tenantId, names, since) {
      const opened = await openAll(tenantId, 'secret', names, since);
      if (names.some((name) => !opened.has(name))) throw new NodeFailure('secret_not_found');
      return opened;
    },
    async signingKey(tenantId) {
      const [key] = (await openAll(tenantId, 'signing_key', [SIGNING_KEY_NAME])).values();
      return key;
    },
  };
}
