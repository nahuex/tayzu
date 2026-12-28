/** The runs, for who launched them and for administrators (006 design D12). */
import {
  callerMay,
  callerMayEach,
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

import { selectResponses } from '../persistence/inputs-repository.js';
import {
  type RunWithVersionRow,
  selectNodeRuns,
  selectRun,
  selectRuns,
} from '../persistence/runs-repository.js';
import {
  type Attributes,
  deniedAs,
  readName,
  launchAttributes,
  parseRun,
  readNoNames,
  runAttributes,
  runCheck,
  type RunInput,
  runNotFound,
  workflowCheck,
  type WorkflowServiceOptions,
} from './workflow-operation.js';
import { planRetry } from './run-retry.js';
import { manualTriggerOf } from './workflow-run-control.js';
import { type RunDetail, type RunSummary, toRunDetail, toRunSummary } from './workflow-output.js';

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
/** Of a cursor of `encodeCursor` with the id of a run, and some room. */
const MAX_CURSOR_LENGTH = 128;

export interface ListRunsInput {
  /** The identifier of a workflow. */
  readonly workflow?: string;
  readonly pageSize?: number;
  readonly cursor?: string;
}

export interface ListRunsOutput {
  /** The newest first. */
  readonly items: RunSummary[];
  readonly cursor?: string;
}

function parseRunCursor(cursor: unknown): string | undefined {
  if (cursor === undefined) return undefined;
  if (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_LENGTH) invalidCursor();
  const run = decodeCursor(cursor);
  return UUID_PATTERN.test(run) ? run : invalidCursor();
}

function parseListInput(input: unknown) {
  const {
    workflow,
    pageSize = DEFAULT_PAGE_SIZE,
    cursor,
  } = parseObject(input, '', ['workflow', 'pageSize', 'cursor']);
  if (typeof pageSize !== 'number' || !Number.isInteger(pageSize) || pageSize < 1) {
    invalidField('/pageSize', 'Page size must be a positive integer');
  }
  if (pageSize > MAX_PAGE_SIZE) {
    limitExceeded('workflowRuns.maxPageSize', 'Page size exceeds the limit');
  }
  return {
    ...(workflow !== undefined && { workflow: readName(workflow, '/workflow') }),
    pageSize,
    after: parseRunCursor(cursor),
  };
}

export function defineRunOperations({
  pool,
  authz,
  readNames = readNoNames,
}: WorkflowServiceOptions) {
  const common = { spanPrefix: 'workflows', pool, authz } as const;

  const listRuns = defineCatalogOperation<ListRunsInput, ListRunsOutput>({
    ...common,
    name: 'listRuns',
    authorization: () => runCheck('list'),
    validateInput: parseListInput,
    compose: async ({ ctx, input }) => {
      // Pure and already checked by `validateInput`; parsed again for its values.
      const { workflow, pageSize, after } = parseListInput(input);
      const ofOthers = runCheck('view', undefined, { launchedByCaller: false });
      const seesAll = await callerMay(authz, ctx, ofOthers);
      // One more tells whether there is another page.
      const page = { workflow, after, limit: pageSize + 1 };
      const rows = await withTenantTransaction(pool, ctx, (client) =>
        selectRuns(client, ctx.tenantId, { ...page, ...(!seesAll && { launchedBy: ctx.actor }) }),
      );
      const items = rows.slice(0, pageSize).map(toRunSummary);
      const last = rows.length > pageSize ? items.at(-1) : undefined;
      return { items, ...(last && { cursor: encodeCursor(last.id) }) };
    },
  });

  const getRun = defineCatalogOperation<RunInput, RunDetail>({
    ...common,
    name: 'getRun',
    authorization: ({ input }) => runCheck('view', input.run),
    validateInput: parseRun,
    loadAttributes: runAttributes,
    mapError: deniedAs(runNotFound),
    compose: async ({ ctx, input: { run: id }, authorizedAttributes }) => {
      const { tenantId } = ctx;
      const { run, nodes, responses } = await withTenantTransaction(pool, ctx, async (client) => {
        const found = await selectRun(client, tenantId, id);
        if (found === undefined) throw runNotFound();
        return {
          run: found,
          nodes: await selectNodeRuns(client, tenantId, id),
          responses: await selectResponses(client, tenantId, { run: id }),
        };
      });
      // With no connection held.
      const people = responses.map(({ responder_id: responder }) => responder);
      const names = await readNames(ctx, [
        ...people,
        ...(run.cancelled_by_id === null ? [] : [run.cancelled_by_id]),
      ]);
      const may = await readActions(ctx, run, { ...authorizedAttributes });
      const retry = may.retry ? planRetry(run, nodes) : null;
      return toRunDetail(run, { nodes, responses, names, canCancel: may.cancel, retry });
    },
  });

  /** What the caller may do with it now. */
  async function readActions(ctx: CatalogContext, run: RunWithVersionRow, attributes: Attributes) {
    const trigger = run.state === 'failed' ? manualTriggerOf(run) : undefined;
    const [cancel, retry, launch] = await callerMayEach(authz, ctx, [
      runCheck('cancel', run.id, attributes),
      runCheck('retry', run.id, attributes),
      ...(trigger
        ? [
            workflowCheck(
              'execute',
              run.workflow,
              launchAttributes(ctx, trigger.config.permissions),
            ),
          ]
        : []),
    ]);
    return {
      cancel: cancel === true && run.finished_at === null && run.cancel_requested_at === null,
      retry: retry === true && run.state === 'failed' && (trigger === undefined || launch === true),
    };
  }

  return { listRuns, getRun };
}
