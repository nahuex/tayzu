/** The runs, for who launched them and for administrators (006 design D12). */
import {
  callerMay,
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
  selectNodeRuns,
  selectRun,
  selectRuns,
  wasLaunchedBy,
} from '../persistence/runs-repository.js';
import {
  deniedAs,
  readName,
  readNoNames,
  runCheck,
  runNotFound,
  type WorkflowServiceOptions,
} from './workflow-operation.js';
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

export interface GetRunInput {
  readonly run: string;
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

  const getRun = defineCatalogOperation<GetRunInput, RunDetail>({
    ...common,
    name: 'getRun',
    authorization: ({ input }) => runCheck('view', input.run),
    validateInput: (input) => {
      readName(parseObject(input, '', ['run']).run, '/run');
    },
    loadAttributes: async ({ ctx: { tenantId, actor }, client, input }) => {
      const launchedByCaller = await wasLaunchedBy(client, tenantId, input.run, actor);
      return launchedByCaller === undefined ? undefined : { launchedByCaller };
    },
    mapError: deniedAs(runNotFound),
    handler: async ({ ctx, client, input }) => {
      const { tenantId } = ctx;
      const run = await selectRun(client, tenantId, input.run);
      if (run === undefined) throw runNotFound();
      const nodes = await selectNodeRuns(client, tenantId, run.id);
      const responses = await selectResponses(client, tenantId, { run: run.id });
      const responders = responses.map(({ responder_id: id }) => id);
      const names = await readNames(ctx, responders);
      return { output: toRunDetail(run, nodes, responses, names) };
    },
  });

  return { listRuns, getRun };
}
