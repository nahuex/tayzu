/**
 * The secrets of an organization and the key of its signature (006 design D11, D12). A value goes in
 * and never comes out: this process cannot open what it locks.
 */
import { CatalogError } from '@tayzu/catalog';
import {
  appendAuditEvent,
  type AuditEventRecord,
  type AuthorizationDeclaration,
  type CatalogContext,
  defineCatalogOperation,
  invalidField,
  limitExceeded,
  parseObject,
} from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';
import { drizzle } from 'drizzle-orm/node-postgres';

import { definitionsOf, namesOf } from '../definition/parse.js';
import { createSigningKey } from '../nodes/signature.js';
import { lockTenantWorkflows, type PoolClient } from '../persistence/database.js';
import {
  countOtherSecrets,
  deleteSecret,
  hasSecret,
  saveSecret,
  type SecretRow,
  selectPublishedWith,
  selectSecrets,
} from '../persistence/secrets-repository.js';
import {
  lockSecret,
  type PublicVaultKey,
  type SecretPlace,
  SIGNING_KEY_NAME,
} from '../secrets/vault.js';
import { emitSecurityEvent } from './security-events.js';
import { type Operation, readName, type WorkflowServiceOptions } from './workflow-operation.js';

const MAX_SECRETS = 100;
const MIN_VALUE_LENGTH = 8;
const MAX_VALUE_BYTES = 8 * 1024;
/** What `.secrets["NAME"]` accepts, without spaces or signs. */
const NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

export interface WorkflowSecretServiceOptions extends Pick<
  WorkflowServiceOptions,
  'pool' | 'authz'
> {
  /** Null in an environment without one: nothing can be saved, and the rest works. */
  readonly secretsKey: PublicVaultKey | null;
}

type Person = { readonly type: string; readonly id: string };

export type SecretDates = {
  readonly createdAt: string;
  readonly createdBy: Person;
  readonly updatedAt: string;
  readonly updatedBy: Person;
};
export type SecretSummary = SecretDates & { readonly name: string };

export interface ListSecretsOutput {
  /** By name. */
  readonly items: SecretSummary[];
  /** Null when the requests go without a signature. */
  readonly signingKey: SecretDates | null;
  /** False in an environment that cannot save them. */
  readonly available: boolean;
}

export interface SecretInput {
  readonly name: string;
}

export interface SetSecretInput extends SecretInput {
  readonly value: string;
}

export interface WorkflowSecretService {
  readonly list: Operation<Record<string, never>, ListSecretsOutput>;
  /** Creates or replaces it. */
  readonly set: Operation<SetSecretInput, SecretSummary>;
  readonly delete: Operation<SecretInput, undefined>;
  /** Creates or replaces it. This is the only time that it is shown. */
  readonly rotateSigningKey: Operation<Record<string, never>, { readonly key: string }>;
}

function toDates(row: SecretRow): SecretDates {
  return {
    createdAt: row.created_at.toISOString(),
    createdBy: { type: row.created_by_type, id: row.created_by_id },
    updatedAt: row.updated_at.toISOString(),
    updatedBy: { type: row.updated_by_type, id: row.updated_by_id },
  };
}

const toSummary = (row: SecretRow): SecretSummary => ({ name: row.name, ...toDates(row) });

function readNothing(input: unknown): void {
  parseObject(input, '', []);
}

function readSecretName(value: unknown): string {
  const name = readName(value, '/name');
  if (!NAME.test(name)) {
    invalidField('/name', 'Must start with a letter, and have letters, numbers, _ and - only');
  }
  return name;
}

function parseSetInput(input: unknown): SetSecretInput {
  const { name, value } = parseObject(input, '', ['name', 'value']);
  const parsedName = readSecretName(name);
  if (typeof value !== 'string') invalidField('/value', 'Must be a text');
  // Shorter, hiding it in an answer would cut common words.
  if (value.length < MIN_VALUE_LENGTH) invalidField('/value', 'Is too short');
  if (Buffer.byteLength(value) > MAX_VALUE_BYTES) {
    limitExceeded('workflowSecrets.maxBytes', 'The secret is too large');
  }
  // It would come out as another text, and then nobody could hide it.
  if (!value.isWellFormed()) invalidField('/value', 'Is not a valid text');
  return { name: parsedName, value };
}

async function assertNotUsed(client: PoolClient, tenantId: string, name: string): Promise<void> {
  const workflows = await selectPublishedWith(client, tenantId, name);
  for await (const [{ identifier }, definition] of definitionsOf(workflows)) {
    if (!namesOf(definition).secrets.some((secret) => secret.name === name)) continue;
    throw new CatalogError('WORKFLOW_IN_USE', 'A published workflow uses the secret', {
      details: { reason: 'secret_in_use', workflow: identifier },
    });
  }
}

const HIDDEN = { value: { hidden: true } };

/** Only its name, and that it changed: nobody can tell whether it is the same value again. */
async function record(
  client: PoolClient,
  ctx: CatalogContext,
  { kind, name }: Omit<SecretPlace, 'tenantId'>,
  action: AuditEventRecord['action'],
): Promise<void> {
  await appendAuditEvent(drizzle(client), ctx, {
    action,
    ...(kind === 'secret'
      ? { kind: 'workflow_secret', id: name, name }
      : { kind: 'workflow_signing_key', id: 'signing_key' }),
    ...(action !== 'created' && { before: HIDDEN }),
    ...(action === 'created' && { after: HIDDEN }),
    ...(action === 'updated' && { after: { value: { ...HIDDEN.value, changed: true } } }),
  });
}

export function createWorkflowSecretService({
  pool,
  authz,
  secretsKey,
}: WorkflowSecretServiceOptions): WorkflowSecretService {
  const common = { spanPrefix: 'workflowSecrets', pool, authz } as const;
  const check = (action: 'list' | 'set' | 'delete') => (): AuthorizationDeclaration => ({
    kind: 'workflow_secret',
    action,
    resourceId: '_',
  });

  /** Before any other work, and before the transaction. */
  function requireKey(): PublicVaultKey {
    if (secretsKey !== null) return secretsKey;
    throw new CatalogError('WORKFLOW_NOT_AVAILABLE', 'This environment has no key for secrets', {
      details: { reason: 'secrets_not_configured' },
    });
  }

  function save(
    ctx: CatalogContext,
    place: Omit<SecretPlace, 'tenantId'>,
    value: string,
  ): Promise<SecretRow> {
    const { tenantId, actor } = ctx;
    const whole = { tenantId, ...place };
    const locked = lockSecret(whole, value, requireKey());
    return withTenantTransaction(pool, ctx, async (client) => {
      await lockTenantWorkflows(client, tenantId);
      if ((await countOtherSecrets(client, whole)) >= MAX_SECRETS) {
        limitExceeded('workflowSecrets.maxPerTenant', 'The organization has too many secrets');
      }
      const isNew = !(await hasSecret(client, whole));
      const row = await saveSecret(client, whole, locked, actor);
      await record(client, ctx, place, isNew ? 'created' : 'updated');
      return row;
    });
  }

  return {
    list: defineCatalogOperation<Record<string, never>, ListSecretsOutput>({
      ...common,
      name: 'list',
      authorization: check('list'),
      validateInput: readNothing,
      handler: async ({ ctx: { tenantId }, client }) => {
        const rows = await selectSecrets(client, tenantId);
        const signingKey = rows.find(({ kind }) => kind === 'signing_key');
        return {
          output: {
            items: rows.filter(({ kind }) => kind === 'secret').map(toSummary),
            signingKey: signingKey === undefined ? null : toDates(signingKey),
            available: secretsKey !== null,
          },
        };
      },
    }),

    set: defineCatalogOperation<SetSecretInput, SecretSummary>({
      ...common,
      name: 'set',
      authorization: check('set'),
      validateInput: (input) => {
        parseSetInput(input);
      },
      compose: async ({ ctx, input }) => {
        const { name, value } = parseSetInput(input);
        const row = await save(ctx, { kind: 'secret', name }, value);
        emitSecurityEvent('catalog.security.workflow_secret_set', ctx);
        return toSummary(row);
      },
    }),

    delete: defineCatalogOperation<SecretInput, undefined>({
      ...common,
      name: 'delete',
      authorization: check('delete'),
      validateInput: (input) => {
        readSecretName(parseObject(input, '', ['name']).name);
      },
      compose: async ({ ctx, input: { name } }) => {
        const { tenantId } = ctx;
        await withTenantTransaction(pool, ctx, async (client) => {
          // The same lock as who saves a workflow, which can be naming it now.
          await lockTenantWorkflows(client, tenantId);
          await assertNotUsed(client, tenantId, name);
          if (!(await deleteSecret(client, { tenantId, kind: 'secret', name }))) {
            throw new CatalogError('CATALOG_NOT_FOUND', 'Secret does not exist');
          }
          await record(client, ctx, { kind: 'secret', name }, 'deleted');
        });
        emitSecurityEvent('catalog.security.workflow_secret_deleted', ctx);
        return undefined;
      },
    }),

    rotateSigningKey: defineCatalogOperation<Record<string, never>, { readonly key: string }>({
      ...common,
      name: 'rotateSigningKey',
      authorization: check('set'),
      validateInput: readNothing,
      compose: async ({ ctx }) => {
        const key = createSigningKey();
        await save(ctx, { kind: 'signing_key', name: SIGNING_KEY_NAME }, key);
        emitSecurityEvent('catalog.security.workflow_signing_key_rotated', ctx);
        return { key };
      },
    }),
  };
}
