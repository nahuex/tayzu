/** Changing the mapping of an integration (004 design D3, D9). */
import { CatalogError } from '@tayzu/catalog';
import {
  type CatalogContext,
  defineCatalogOperation,
  invalidField,
  parseObject,
  pgErrorInfo,
  withIssuePaths,
} from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';

import { MappingError } from '../mapping/mapping-error.js';
import { type Mapping, mappingRefusal, parseMapping } from '../mapping/parse.js';
import {
  type IntegrationRow,
  selectIntegration,
  updateMappingRow,
} from '../persistence/integrations-repository.js';
import type { PoolClient } from '../queue/database.js';
import { requestRun } from '../queue/queue.js';
import { recordIntegration } from './audit-records.js';
import {
  integrationCheck,
  integrationIdOf,
  type IntegrationInput,
  type IntegrationServiceOptions,
} from './integration-operation.js';
import {
  integrationNotFound,
  type IntegrationWithMappingOutput,
  readIntegration,
} from './integration-output.js';
import { emitSecurityEvent } from './security-events.js';

export interface UpdateMappingInput extends IntegrationInput {
  readonly mapping: unknown;
  /** The version the change is based on. */
  readonly expectedVersion: number;
}

/** What PostgreSQL answers for a text with a null character or half a character in JSON. */
const REFUSED_JSON_SQLSTATES: ReadonlySet<string | undefined> = new Set(['22P05', '22P02']);

/** Reports the issues of a check of the mapping below `/mapping`. */
function atMapping<Result>(check: () => Result): Result {
  return withIssuePaths((path) => `/mapping${path}`, check);
}

/** What the person can do about a mapping that jq did not check. Anything else is unchanged. */
function checkFailure(error: unknown): unknown {
  if (!(error instanceof MappingError)) return error;
  switch (error.code) {
    case 'mapping_timeout':
    case 'mapping_out_of_memory':
      return mappingRefusal('', 'Takes too long, or too much memory, to compile');
    case 'mapping_busy':
      return new CatalogError('CATALOG_LIMIT_EXCEEDED', 'Too many mappings wait to be checked', {
        details: { limit: 'integrations.mappingChecks' },
      });
    default:
      return error;
  }
}

function throwMappedWriteError(error: unknown): never {
  if (!REFUSED_JSON_SQLSTATES.has(pgErrorInfo(error).code)) throw error;
  throw mappingRefusal('/mapping', 'Has a character that cannot be stored');
}

function versionConflict(): CatalogError {
  return new CatalogError('CATALOG_VERSION_CONFLICT', 'Mapping was updated by someone else');
}

async function requireVersion(
  client: PoolClient,
  tenantId: string,
  id: string,
  version: number,
): Promise<IntegrationRow> {
  const row = await selectIntegration(client, tenantId, id);
  if (row === undefined) throw integrationNotFound();
  if (row.version !== version) throw versionConflict();
  return row;
}

export function defineMappingOperation({
  pool,
  authz,
  evaluator,
  sources: { github },
}: IntegrationServiceOptions) {
  function parseInput(input: unknown): { mapping: Mapping; expectedVersion: number } {
    const { mapping, expectedVersion } = parseObject(input, '', [
      'integration',
      'mapping',
      'expectedVersion',
    ]);
    if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion)) {
      invalidField('/expectedVersion', 'Expected version must be an integer');
    }
    return {
      mapping: atMapping(() => parseMapping(mapping, { kinds: github.objectKinds })),
      expectedVersion,
    };
  }

  async function check(mapping: Mapping): Promise<void> {
    try {
      await evaluator.check(mapping);
    } catch (error: unknown) {
      atMapping(() => {
        throw checkFailure(error);
      });
    }
  }

  async function save(
    ctx: CatalogContext,
    change: { readonly id: string; readonly version: number; readonly mapping: unknown },
  ): Promise<IntegrationWithMappingOutput> {
    const { tenantId, actor } = ctx;
    const { id, version } = change;
    return withTenantTransaction(pool, ctx, async (client) => {
      const current = await requireVersion(client, tenantId, id, version);
      const updated = await updateMappingRow(client, tenantId, change, actor).catch(
        throwMappedWriteError,
      );
      if (!updated) {
        await requireVersion(client, tenantId, id, version);
        throw versionConflict();
      }
      await requestRun(client, { tenantId, integrationId: id, requestedBy: actor });
      await recordIntegration(client, ctx, current, {
        action: 'updated',
        before: { mapping: current.mapping },
        after: { mapping: change.mapping },
      });
      return readIntegration(client, tenantId, id);
    });
  }

  return defineCatalogOperation<UpdateMappingInput, IntegrationWithMappingOutput>({
    name: 'updateMapping',
    spanPrefix: 'integrations',
    pool,
    authz,
    authorization: ({ input }) => integrationCheck('update', input.integration),
    validateInput: parseInput,
    // jq can take seconds, so it runs between two transactions.
    compose: async ({ ctx, input }) => {
      const id = integrationIdOf(input);
      // Pure and already checked by `validateInput`; parsed again for its values.
      const { mapping, expectedVersion: version } = parseInput(input);
      await withTenantTransaction(pool, ctx, (client) =>
        requireVersion(client, ctx.tenantId, id, version),
      );
      await check(mapping);
      const saved = await save(ctx, { id, version, mapping: input.mapping });
      emitSecurityEvent('catalog.security.integration_mapping_changed', ctx);
      return saved;
    },
  });
}
