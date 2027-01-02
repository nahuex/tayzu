/**
 * The operations of the integrations (004 design D9), in the pipeline of `@tayzu/catalog`. The ones
 * that connect GitHub and that change a mapping have their own files.
 */
import {
  type CatalogContext,
  decodeCursor,
  defineCatalogOperation,
  encodeCursor,
  invalidCursor,
  invalidField,
  limitExceeded,
  parseObject,
  UUID_PATTERN,
} from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';

import {
  activateIntegration,
  deleteIntegration,
  isSyncTooSoon,
  selectIntegration,
  selectIntegrations,
  selectLastRuns,
  selectRuns,
} from '../persistence/integrations-repository.js';
import type { PoolClient } from '../queue/database.js';
import { requestRun } from '../queue/queue.js';
import { contentOf, recordIntegration } from './audit-records.js';
import {
  defineConnectionOperations,
  type FinishConnectionInput,
  type StartConnectionInput,
} from './integration-connection.js';
import { defineMappingOperation, type UpdateMappingInput } from './integration-mapping.js';
import {
  integrationCheck,
  integrationIdOf,
  type IntegrationInput,
  type IntegrationServiceOptions,
} from './integration-operation.js';
import {
  integrationNotFound,
  type IntegrationOutput,
  type IntegrationWithMappingOutput,
  readIntegration,
  readRun,
  type RunOutput,
  toIntegrationOutput,
  toRunOutput,
} from './integration-output.js';
import { emitSecurityEvent } from './security-events.js';

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
/** Of a cursor of `encodeCursor` with the id of a run, and some room. */
const MAX_CURSOR_LENGTH = 128;

export type ListIntegrationsInput = Readonly<Record<string, never>>;
export interface ListIntegrationsOutput {
  readonly items: IntegrationOutput[];
  /** Every source, also the ones that this environment does not have. */
  readonly sources: { readonly kind: 'github'; readonly available: boolean }[];
}

export interface ListRunsInput extends IntegrationInput {
  readonly pageSize?: number;
  readonly cursor?: string;
}
export interface ListRunsOutput {
  /** The newest first. */
  readonly items: RunOutput[];
  readonly cursor?: string;
}

type Operation<Input, Output> = (rawContext: unknown, input: Input) => Promise<Output>;

export interface IntegrationService {
  readonly list: Operation<ListIntegrationsInput, ListIntegrationsOutput>;
  readonly get: Operation<IntegrationInput, IntegrationWithMappingOutput>;
  readonly startConnection: Operation<StartConnectionInput, { readonly url: string }>;
  readonly finishConnection: Operation<FinishConnectionInput, IntegrationWithMappingOutput>;
  readonly updateMapping: Operation<UpdateMappingInput, IntegrationWithMappingOutput>;
  /** The answer is the active run when there is one. */
  readonly sync: Operation<IntegrationInput, RunOutput>;
  /** A sync that may delete more than its limit. It changes a run that waits, not one under way. */
  readonly acceptDeletions: Operation<IntegrationInput, RunOutput>;
  readonly listRuns: Operation<ListRunsInput, ListRunsOutput>;
  readonly disconnect: Operation<IntegrationInput, undefined>;
}

function parseIntegrationInput(input: unknown): void {
  parseObject(input, '', ['integration']);
}

function parseRunCursor(cursor: unknown): string | null {
  if (cursor === undefined) return null;
  if (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_LENGTH) invalidCursor();
  const run = decodeCursor(cursor);
  return UUID_PATTERN.test(run) ? run : invalidCursor();
}

function parseRunsInput(input: unknown): { pageSize: number; after: string | null } {
  const { pageSize = DEFAULT_PAGE_SIZE, cursor } = parseObject(input, '', [
    'integration',
    'pageSize',
    'cursor',
  ]);
  if (typeof pageSize !== 'number' || !Number.isInteger(pageSize) || pageSize < 1) {
    invalidField('/pageSize', 'Page size must be a positive integer');
  }
  if (pageSize > MAX_PAGE_SIZE) {
    limitExceeded('integrationRuns.maxPageSize', 'Page size exceeds the limit');
  }
  return { pageSize, after: parseRunCursor(cursor) };
}

export function createIntegrationService(options: IntegrationServiceOptions): IntegrationService {
  const { pool, authz, sources } = options;
  const common = { spanPrefix: 'integrations', pool, authz } as const;

  const list = defineCatalogOperation<ListIntegrationsInput, ListIntegrationsOutput>({
    ...common,
    name: 'list',
    authorization: () => integrationCheck('list'),
    validateInput: (input) => {
      parseObject(input, '', []);
    },
    handler: async ({ ctx, client }) => {
      const rows = await selectIntegrations(client, ctx.tenantId);
      const lastRuns = await selectLastRuns(client, ctx.tenantId);
      const lastRunOf = new Map(lastRuns.map((run) => [run.integration_id, run]));
      return {
        output: {
          items: rows.map((row) => toIntegrationOutput(row, lastRunOf.get(row.id))),
          sources: [{ kind: 'github', available: sources.github.connection !== null }],
        },
      };
    },
  });

  const get = defineCatalogOperation<IntegrationInput, IntegrationWithMappingOutput>({
    ...common,
    name: 'get',
    authorization: ({ input }) => integrationCheck('view', input.integration),
    validateInput: parseIntegrationInput,
    handler: async ({ ctx, client, input }) => ({
      output: await readIntegration(client, ctx.tenantId, integrationIdOf(input)),
    }),
  });

  async function requestSync(
    client: PoolClient,
    ctx: CatalogContext,
    { input, acceptDeletions }: { input: IntegrationInput; acceptDeletions: boolean },
  ): Promise<RunOutput> {
    const { tenantId, actor } = ctx;
    const integrationId = integrationIdOf(input);
    const before = await activateIntegration(client, tenantId, integrationId, actor);
    if (before === undefined) throw integrationNotFound();
    if (await isSyncTooSoon(client, tenantId, integrationId)) {
      limitExceeded('integrations.syncsPerMinute', 'A sync was requested less than a minute ago');
    }
    const request = { tenantId, integrationId, requestedBy: actor, acceptDeletions };
    const { runId } = await requestRun(client, request);
    const run = await readRun(client, tenantId, runId);
    const isActive = before.state === 'active';
    await recordIntegration(
      client,
      ctx,
      { id: integrationId, ...before },
      {
        action: 'updated',
        ...(!isActive && { before: { state: before.state } }),
        after: {
          ...(!isActive && { state: 'active' }),
          // One under way did not change.
          ...(acceptDeletions && run.state === 'queued' && { deletionsAccepted: true }),
        },
      },
    );
    return run;
  }

  const sync = defineCatalogOperation<IntegrationInput, RunOutput>({
    ...common,
    name: 'sync',
    authorization: ({ input }) => integrationCheck('sync', input.integration),
    validateInput: parseIntegrationInput,
    handler: async ({ ctx, client, input }) => ({
      output: await requestSync(client, ctx, { input, acceptDeletions: false }),
    }),
  });

  const acceptDeletions = defineCatalogOperation<IntegrationInput, RunOutput>({
    ...common,
    name: 'acceptDeletions',
    authorization: ({ input }) => integrationCheck('sync', input.integration),
    validateInput: parseIntegrationInput,
    // Not a `handler`: the event is only for a change that was committed.
    compose: async ({ ctx, input }) => {
      const run = await withTenantTransaction(pool, ctx, (client) =>
        requestSync(client, ctx, { input, acceptDeletions: true }),
      );
      // One under way did not change.
      if (run.state === 'queued') {
        emitSecurityEvent('catalog.security.integration_deletions_accepted', ctx);
      }
      return run;
    },
  });

  const listRuns = defineCatalogOperation<ListRunsInput, ListRunsOutput>({
    ...common,
    name: 'listRuns',
    authorization: ({ input }) => integrationCheck('view', input.integration),
    validateInput: parseRunsInput,
    handler: async ({ ctx, client, input }) => {
      const integrationId = integrationIdOf(input);
      // Pure and already checked by `validateInput`; parsed again for its values.
      const { pageSize, after } = parseRunsInput(input);
      if ((await selectIntegration(client, ctx.tenantId, integrationId)) === undefined) {
        throw integrationNotFound();
      }
      // One more tells whether there is another page.
      const page = { integrationId, after, limit: pageSize + 1 };
      const rows = await selectRuns(client, ctx.tenantId, page);
      const items = rows.slice(0, pageSize).map(toRunOutput);
      const last = rows.length > pageSize ? items.at(-1) : undefined;
      return { output: { items, ...(last && { cursor: encodeCursor(last.id) }) } };
    },
  });

  const disconnect = defineCatalogOperation<IntegrationInput, undefined>({
    ...common,
    name: 'disconnect',
    authorization: ({ input }) => integrationCheck('delete', input.integration),
    validateInput: parseIntegrationInput,
    // Not a `handler`: the event is only for a deletion that was committed.
    compose: async ({ ctx, input }) => {
      const id = integrationIdOf(input);
      await withTenantTransaction(pool, ctx, async (client) => {
        const deleted = await deleteIntegration(client, ctx.tenantId, id);
        if (deleted === undefined) throw integrationNotFound();
        await recordIntegration(client, ctx, deleted, {
          action: 'deleted',
          before: contentOf(deleted),
        });
      });
      emitSecurityEvent('catalog.security.integration_disconnected', ctx);
      return undefined;
    },
  });

  return {
    list,
    get,
    ...defineConnectionOperations(options),
    updateMapping: defineMappingOperation(options),
    sync,
    acceptDeletions,
    listRuns,
    disconnect,
  };
}
