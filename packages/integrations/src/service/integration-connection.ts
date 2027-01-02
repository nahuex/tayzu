/** Connecting an organization of GitHub: its start and its end (004 design D2, D9). */
import { randomUUID } from 'node:crypto';

import { type BlueprintService, CatalogError } from '@tayzu/catalog';
import {
  type CatalogContext,
  defineCatalogOperation,
  limitExceeded,
  parseObject,
  pgErrorInfo,
  UNIQUE_VIOLATION_SQLSTATE,
} from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';

import type { GithubConnection, ProvenInstallation } from '../adapters/github/connection.js';
import { SourceError } from '../adapters/types.js';
import {
  countIntegrations,
  insertIntegration,
  lockTenantIntegrations,
} from '../persistence/integrations-repository.js';
import { requestRun } from '../queue/queue.js';
import { contentOf, recordIntegration } from './audit-records.js';
import { integrationCheck, type IntegrationServiceOptions } from './integration-operation.js';
import { type IntegrationWithMappingOutput, readIntegration } from './integration-output.js';
import { emitSecurityEvent } from './security-events.js';
import { signState, type StateOwner, verifyState } from './state.js';

type NewBlueprint = Parameters<BlueprintService['create']>[1];

const MAX_INTEGRATIONS = 10;
/** For all the requests of a proof. Each one has its own limit too. */
const PROOF_TIMEOUT_MS = 30_000;

export type StartConnectionInput = Readonly<Record<string, never>>;

/** What GitHub adds to the address of the browser. */
export interface FinishConnectionInput {
  readonly state: string;
  readonly code: string;
  readonly installationId: string;
}

/** The same for every reason. The event tells who, and nothing tells why. */
function refuse(ctx: CatalogContext): never {
  emitSecurityEvent('catalog.security.integration_connection_refused', ctx);
  throw new CatalogError('INTEGRATION_CONNECTION_REFUSED', 'The connection was refused');
}

/** Only from the context, never from the input. `null` without a session. */
function stateOwnerOf({ tenantId, actor, sessionId }: CatalogContext): StateOwner | null {
  return sessionId === undefined ? null : { tenantId, personId: actor.id, sessionId };
}

/** `null` when GitHub does not confirm it, and also when it does not answer. */
async function proveInstallation(
  connection: GithubConnection,
  { code, installationId }: FinishConnectionInput,
): Promise<ProvenInstallation | null> {
  const signal = AbortSignal.timeout(PROOF_TIMEOUT_MS);
  try {
    return await connection.prove({ code, installationId, signal });
  } catch (error: unknown) {
    if (error instanceof SourceError || signal.aborted) return null;
    throw error;
  }
}

export function defineConnectionOperations({
  pool,
  authz,
  blueprints,
  stateKey,
  sources: { github },
  now = () => new Date(),
}: IntegrationServiceOptions) {
  function requireConnection(): GithubConnection {
    if (github.connection === null) {
      throw new CatalogError('INTEGRATION_NOT_AVAILABLE', 'The source is not available');
    }
    return github.connection;
  }

  /** As the person who connects. The ones that exist stay as they are. */
  async function createBlueprints(ctx: CatalogContext): Promise<void> {
    for (const blueprint of github.defaults.blueprints) {
      try {
        // The operation checks it, as any other input.
        await blueprints.create(ctx, blueprint as unknown as NewBlueprint);
      } catch (error: unknown) {
        if (!(error instanceof CatalogError) || error.code !== 'CATALOG_ALREADY_EXISTS') {
          throw error;
        }
      }
    }
  }

  /** `null` when an integration has the installation, of this tenant or of another one. */
  async function storeIntegration(
    ctx: CatalogContext,
    installation: ProvenInstallation,
  ): Promise<IntegrationWithMappingOutput | null> {
    const { tenantId, actor } = ctx;
    const id = randomUUID();
    try {
      return await withTenantTransaction(pool, ctx, async (client) => {
        await lockTenantIntegrations(client, tenantId);
        if ((await countIntegrations(client, tenantId)) >= MAX_INTEGRATIONS) {
          limitExceeded('integrations.maxPerTenant', 'The organization has too many integrations');
        }
        const { mapping } = github.defaults;
        const row = { id, kind: 'github' as const, title: 'GitHub', mapping, ...installation };
        await insertIntegration(client, tenantId, row, actor);
        await requestRun(client, { tenantId, integrationId: id, requestedBy: actor });
        const recorded = { ...row, account_name: installation.accountName };
        await recordIntegration(client, ctx, recorded, {
          action: 'created',
          after: contentOf(recorded),
        });
        return await readIntegration(client, tenantId, id);
      });
    } catch (error: unknown) {
      const { code, constraint } = pgErrorInfo(error);
      if (code === UNIQUE_VIOLATION_SQLSTATE && constraint === 'integration_external_id_uq') {
        return null;
      }
      throw error;
    }
  }

  const startConnection = defineCatalogOperation<StartConnectionInput, { readonly url: string }>({
    name: 'startConnection',
    spanPrefix: 'integrations',
    pool,
    authz,
    authorization: () => integrationCheck('create'),
    validateInput: (input) => {
      parseObject(input, '', []);
    },
    compose: ({ ctx }) => {
      const connection = requireConnection();
      const owner = stateOwnerOf(ctx) ?? refuse(ctx);
      return Promise.resolve({ url: connection.installUrl(signState(stateKey, owner, now())) });
    },
  });

  const finishConnection = defineCatalogOperation<
    FinishConnectionInput,
    IntegrationWithMappingOutput
  >({
    name: 'finishConnection',
    spanPrefix: 'integrations',
    pool,
    authz,
    authorization: () => integrationCheck('create'),
    validateInput: (input) => {
      parseObject(input, '', ['state', 'code', 'installationId']);
    },
    // GitHub is called with no connection of the database held.
    compose: async ({ ctx, input }) => {
      const connection = requireConnection();
      const { state, code, installationId }: Record<keyof FinishConnectionInput, unknown> = input;
      if (
        typeof state !== 'string' ||
        typeof code !== 'string' ||
        typeof installationId !== 'string'
      ) {
        refuse(ctx);
      }
      const owner = stateOwnerOf(ctx);
      if (owner === null || !verifyState(stateKey, state, owner, now())) refuse(ctx);

      const installation = await proveInstallation(connection, { state, code, installationId });
      if (installation === null) refuse(ctx);
      await createBlueprints(ctx);
      const integration = await storeIntegration(ctx, installation);
      if (integration === null) refuse(ctx);
      emitSecurityEvent('catalog.security.integration_connected', ctx);
      return integration;
    },
  });

  return { startConnection, finishConnection };
}
