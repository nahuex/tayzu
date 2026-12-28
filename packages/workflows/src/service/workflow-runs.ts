/** The runs, for who launched them and for administrators (006 design D12). */
import { CatalogError } from '@tayzu/catalog';
import {
  callerMay,
  callerMayEach,
  type CatalogContext,
  decodeCursor,
  defineCatalogOperation,
  encodeCursor,
  type EntityInput,
  entityViewCheck,
  invalidCursor,
  invalidField,
  limitExceeded,
  parseObject,
  readEntityValues,
  UUID_PATTERN,
} from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';
import { z } from 'zod';

import type { LogLevel } from '../logs/lines.js';
import {
  type LogPosition,
  selectShownLogs,
  type ShownLogRow,
} from '../persistence/logs-repository.js';
import { TRIGGER_TYPES, type TriggerType } from '../persistence/workflows-repository.js';
import { selectResponses } from '../persistence/inputs-repository.js';
import {
  RUN_STATES,
  type RunState,
  type RunWithVersionRow,
  selectNodeRuns,
  selectRun,
  selectRuns,
  selectRunsOfEntity,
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
  readonly state?: RunState;
  readonly triggerType?: TriggerType;
  /** Only those that the caller launched. */
  readonly mine?: boolean;
  /** ISO 8601, of when they were created. */
  readonly from?: string;
  /** Not included. */
  readonly to?: string;
  readonly pageSize?: number;
  readonly cursor?: string;
}

export interface ListRunsOutput {
  /** The newest first. */
  readonly items: RunSummary[];
  readonly cursor?: string;
}

export interface ListRunLogsInput extends RunInput {
  /** Of the page before, also when it was the last one: it gives what came later. */
  readonly cursor?: string;
}

export interface RunLogLine {
  readonly node: string;
  readonly attempt: number;
  readonly at: string;
  readonly level: LogLevel;
  readonly source: 'receiver' | 'tayzu';
  readonly message: string;
}

export interface ListRunLogsOutput {
  /** The oldest first. */
  readonly items: RunLogLine[];
  /** Null before the first line. */
  readonly cursor: string | null;
  readonly hasMore: boolean;
}

/** In a page. */
const LOG_LINES = 500;
/** The last ones that changed an entity. */
const ENTITY_RUNS = 100;

export interface ListEntityRunsOutput {
  /** The last one that changed it first, and at most 100. */
  readonly items: {
    readonly workflowTitle: string;
    readonly changedAt: string;
    /** Null for who may not see the run. */
    readonly run: { readonly id: string; readonly state: RunState } | null;
  }[];
}

const entityNotFound = () => new CatalogError('CATALOG_NOT_FOUND', 'Entity not found');

const LOG_CURSOR = /^(\d{1,17}):([\da-f-]{36}):(\d{1,9})$/;

function parseLogCursor(cursor: unknown): LogPosition | undefined {
  if (cursor === undefined) return undefined;
  if (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_LENGTH) invalidCursor();
  const [, micros, nodeRunId, seq] = LOG_CURSOR.exec(decodeCursor(cursor)) ?? [];
  if (micros === undefined || nodeRunId === undefined || seq === undefined) invalidCursor();
  if (!UUID_PATTERN.test(nodeRunId)) invalidCursor();
  return { micros, nodeRunId, seq: Number(seq) };
}

const encodeLogCursor = ({ micros, nodeRunId, seq }: LogPosition) =>
  encodeCursor(`${micros}:${nodeRunId}:${String(seq)}`);

function toLogLines({ node, attempt, received_at, content }: ShownLogRow): RunLogLine[] {
  const at = received_at.toISOString();
  const { source } = content;
  return content.lines.map(({ level, message }) => ({ node, attempt, at, level, source, message }));
}

function parseRunCursor(cursor: unknown): string | undefined {
  if (cursor === undefined) return undefined;
  if (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_LENGTH) invalidCursor();
  const run = decodeCursor(cursor);
  return UUID_PATTERN.test(run) ? run : invalidCursor();
}

function readOneOf<Value extends string>(
  value: unknown,
  path: string,
  values: readonly Value[],
): Value {
  const found = values.find((one) => one === value);
  return found ?? invalidField(path, `Must be one of ${values.join(', ')}`);
}

const MOMENT = z.iso.datetime({ offset: true });

function readMoment(value: unknown, path: string): Date {
  const { success, data } = MOMENT.safeParse(value);
  return success ? new Date(data) : invalidField(path, 'Must be a date and time of ISO 8601');
}

function parseListInput(input: unknown) {
  const {
    workflow,
    state,
    triggerType,
    mine = false,
    from,
    to,
    pageSize = DEFAULT_PAGE_SIZE,
    cursor,
  } = parseObject(input, '', [
    'workflow',
    'state',
    'triggerType',
    'mine',
    'from',
    'to',
    'pageSize',
    'cursor',
  ]);
  if (typeof mine !== 'boolean') invalidField('/mine', 'Must be true or false');
  if (typeof pageSize !== 'number' || !Number.isInteger(pageSize) || pageSize < 1) {
    invalidField('/pageSize', 'Page size must be a positive integer');
  }
  if (pageSize > MAX_PAGE_SIZE) {
    limitExceeded('workflowRuns.maxPageSize', 'Page size exceeds the limit');
  }
  return {
    ...(workflow !== undefined && { workflow: readName(workflow, '/workflow') }),
    ...(state !== undefined && { state: readOneOf(state, '/state', RUN_STATES) }),
    ...(triggerType !== undefined && {
      triggerType: readOneOf(triggerType, '/triggerType', TRIGGER_TYPES),
    }),
    ...(from !== undefined && { from: readMoment(from, '/from') }),
    ...(to !== undefined && { to: readMoment(to, '/to') }),
    mine,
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
      const { pageSize, mine, ...filters } = parseListInput(input);
      const ofOthers = runCheck('view', undefined, { launchedByCaller: false });
      const seesAll = await callerMay(authz, ctx, ofOthers);
      // One more tells whether there is another page.
      const page = { ...filters, limit: pageSize + 1 };
      const rows = await withTenantTransaction(pool, ctx, (client) =>
        selectRuns(client, ctx.tenantId, {
          ...page,
          ...((mine || !seesAll) && { launchedBy: ctx.actor }),
        }),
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

  const listRunLogs = defineCatalogOperation<ListRunLogsInput, ListRunLogsOutput>({
    ...common,
    name: 'listRunLogs',
    authorization: ({ input }) => runCheck('view', input.run),
    validateInput: (input) => {
      const { run, cursor } = parseObject(input, '', ['run', 'cursor']);
      readName(run, '/run');
      parseLogCursor(cursor);
    },
    loadAttributes: runAttributes,
    mapError: deniedAs(runNotFound),
    handler: async ({ ctx: { tenantId }, client, input: { run, cursor } }) => {
      const after = parseLogCursor(cursor);
      // The check of who may found none, or it is one of somebody else.
      if ((await selectRun(client, tenantId, run)) === undefined) throw runNotFound();
      const page = { ...(after && { after }), limit: LOG_LINES };
      const rows = await selectShownLogs(client, tenantId, run, page);
      const shown: ShownLogRow[] = [];
      let count = 0;
      for (const row of rows) {
        // One with only links is something to read too.
        count += Math.max(row.content.lines.length, 1);
        // Always one row, or the page would never go on.
        if (shown.length > 0 && count > LOG_LINES) break;
        shown.push(row);
      }
      const last = shown.at(-1);
      return {
        output: {
          items: shown.flatMap(toLogLines),
          cursor: last ? encodeLogCursor(last) : (cursor ?? null),
          hasMore: rows.length > shown.length,
        },
      };
    },
  });

  const listEntityRuns = defineCatalogOperation<EntityInput, ListEntityRunsOutput>({
    ...common,
    name: 'listEntityRuns',
    ...entityViewCheck,
    validateInput: (input) => {
      const { blueprint, entity } = parseObject(input, '', ['blueprint', 'entity']);
      readName(blueprint, '/blueprint');
      readName(entity, '/entity');
    },
    mapError: deniedAs(entityNotFound),
    compose: async ({ ctx, input }) => {
      const { tenantId, actor } = ctx;
      const { blueprint, entity: identifier } = input;
      const rows = await withTenantTransaction(pool, ctx, async (client) => {
        const entity = await readEntityValues(client, { tenantId, blueprint, identifier });
        if (entity === undefined) throw entityNotFound();
        // A workflow writes none of them, and the identifier of a user is an email.
        if (blueprint.startsWith('_')) return [];
        return selectRunsOfEntity(client, tenantId, { ...input, caller: actor }, ENTITY_RUNS);
      });
      // With no connection held.
      const seen = await callerMayEach(
        authz,
        ctx,
        rows.map(({ id, is_own }) => runCheck('view', id, { launchedByCaller: is_own })),
      );
      return {
        items: rows.map(({ id, state, workflow_title, changed_at }, index) => ({
          workflowTitle: workflow_title,
          changedAt: changed_at.toISOString(),
          run: seen[index] === true ? { id, state } : null,
        })),
      };
    },
  });

  return { listRuns, getRun, listRunLogs, listEntityRuns };
}
