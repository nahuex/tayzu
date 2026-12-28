/** The lines and the links of a step, as they are stored (007 design D4), read past row-level security. */
import type { CallbackClaims } from '../../callbacks/token.js';
import { type Json, webhook } from '../../definition/__fixtures__/definition.js';
import {
  after,
  chain,
  type EngineDatabase,
  minutes,
  type SeededWorkflow,
} from '../../engine/__fixtures__/engine-world.js';
import { lockSecret, type PublicVaultKey } from '../../secrets/vault.js';

type Owner = Pick<EngineDatabase, 'owner'>;

export interface StoredLine {
  readonly level: string;
  readonly message: string;
}

export interface StoredLog {
  readonly seq: number;
  readonly shown: boolean;
  readonly content: {
    readonly source: string;
    readonly lines: readonly StoredLine[];
    readonly links?: readonly string[];
  };
}

/** One for each request, or for each time that Tayzu says something. */
export async function logsOf({ owner }: Owner, nodeRunId: string): Promise<readonly StoredLog[]> {
  const { rows } = await owner.query<StoredLog>(
    'select seq, shown, content from workflow_node_log where node_run_id = $1 order by seq',
    [nodeRunId],
  );
  return rows;
}

export async function linksOf(
  { owner }: Owner,
  nodeRunId: string,
): Promise<{ readonly own?: readonly string[]; readonly received?: readonly string[] } | null> {
  const { rows } = await owner.query<{ links: Awaited<ReturnType<typeof linksOf>> }>(
    'select links from workflow_node_run where id = $1',
    [nodeRunId],
  );
  return rows[0]?.links ?? null;
}

/** An administrator creates or replaces it. */
export async function storeSecret(
  { owner }: Owner,
  place: { readonly tenantId: string; readonly name: string },
  value: string,
  key: PublicVaultKey,
): Promise<void> {
  const { tenantId, name } = place;
  const locked = lockSecret({ tenantId, kind: 'secret', name }, value, key);
  await owner.query(
    `insert into workflow_secret (tenant_id, kind, name, key_id, wrapped_key, nonce, ciphertext,
       created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
     values ($1, 'secret', $2, $3, $4, $5, $6, now(), 'user', 'u-seed', now(), 'user', 'u-seed')
     on conflict (tenant_id, kind, name) do update set key_id = excluded.key_id,
       wrapped_key = excluded.wrapped_key, nonce = excluded.nonce,
       ciphertext = excluded.ciphertext, updated_at = now()`,
    [tenantId, name, locked.keyId, locked.wrappedKey, locked.nonce, locked.ciphertext],
  );
  // What starts after it does not start in the same millisecond.
  await owner.query('select pg_sleep(0.002)');
}

export interface WaitingStep extends SeededWorkflow {
  readonly runId: string;
  /** Of its last try. */
  readonly nodeRunId: string;
  readonly claims: CallbackClaims;
}

/** A run whose step `hook` waits for its report, with this configuration. */
export async function waitingStep(
  db: EngineDatabase,
  { tenantId, config = {} }: { readonly tenantId?: string; readonly config?: Json } = {},
): Promise<WaitingStep> {
  const now = new Date();
  const deadline = after(now, minutes(60));
  const target = await db.workflow({
    definition: chain(webhook('hook', { synchronized: false, ...config })),
    ...(tenantId !== undefined && { tenantId }),
  });
  const runId = await db.run(target, { state: 'waiting', createdAt: now, waitUntil: deadline });
  const nodeRunId = await db.node(target, runId, 'hook', { state: 'waiting', deadline });
  const claims = { tenantId: target.tenantId, runId, nodeRunId, expiresAt: deadline };
  return { ...target, runId, nodeRunId, claims };
}
