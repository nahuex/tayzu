/**
 * The operations of the workflows (006 design D12), in the pipeline of `@tayzu/catalog`. The ones
 * that write, launch and read runs have their own files.
 */
import { defineRunControlOperations } from './workflow-run-control.js';
import {
  type CatalogContext,
  callerMayEach,
  decodeCursor,
  defineCatalogOperation,
  encodeCursor,
  type EntityInput,
  invalidCursor,
  parseObject,
} from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';

import { IDENTIFIER_PATTERN } from '../definition/nodes.js';
import { summaryOf } from '../definition/parse.js';
import {
  selectWorkflow,
  selectWorkflows,
  type WorkflowRow,
} from '../persistence/workflows-repository.js';
import { createFormBudget } from './form-budget.js';
import { triggerTypesOf } from './workflow-entity.js';
import { defineFormOperation, type FormOutput, type GetFormInput } from './workflow-form.js';
import { defineLaunchOperation, type RunWorkflowInput } from './workflow-launch.js';
import {
  type RunInput,
  launchAttributes,
  type ManualTrigger,
  type Operation,
  readName,
  workflowCheck,
  type WorkflowInput,
  workflowNotFound,
  type WorkflowServiceOptions,
} from './workflow-operation.js';
import {
  offersOf,
  type RunDetail,
  type RunSummary,
  toLaunchTrigger,
  toManagement,
  toWorkflowDetail,
  type WorkflowDetail,
  type WorkflowSummary,
} from './workflow-output.js';
import {
  defineRunOperations,
  type ListRunsInput,
  type ListRunsOutput,
  type ListEntityRunsOutput,
  type ListRunLogsInput,
  type ListRunLogsOutput,
} from './workflow-runs.js';
import {
  type CreateWorkflowInput,
  defineWriteOperations,
  type UpdateWorkflowInput,
} from './workflow-write.js';

const PAGE_SIZE = 25;
/** Of a cursor of `encodeCursor` with an identifier, and some room. */
const MAX_CURSOR_LENGTH = 128;

export interface ListWorkflowsInput {
  /** Only this one. */
  readonly workflow?: string;
  /** Only what is offered on an entity of this blueprint, or when one is created. */
  readonly offeredFor?: string;
  readonly cursor?: string;
}

export interface ListWorkflowsOutput {
  /** By identifier. */
  readonly items: WorkflowSummary[];
  readonly cursor?: string;
}

export interface WorkflowService {
  /** What the caller may launch, and every one for who may see a definition. */
  readonly list: Operation<ListWorkflowsInput, ListWorkflowsOutput>;
  readonly get: Operation<WorkflowInput, WorkflowDetail>;
  readonly create: Operation<CreateWorkflowInput, WorkflowDetail>;
  readonly update: Operation<UpdateWorkflowInput, WorkflowDetail>;
  readonly delete: Operation<WorkflowInput, undefined>;
  readonly run: Operation<RunWorkflowInput, RunSummary>;
  /** How the form is with what is written in it. It stores nothing. */
  readonly getForm: Operation<GetFormInput, FormOutput>;
  readonly listRuns: Operation<ListRunsInput, ListRunsOutput>;
  readonly getRun: Operation<RunInput, RunDetail>;
  /** What its steps and their receivers said. */
  readonly listRunLogs: Operation<ListRunLogsInput, ListRunLogsOutput>;
  /** Those that changed an entity, for who can see it. */
  readonly listEntityRuns: Operation<EntityInput, ListEntityRunsOutput>;
  /** At once, or after the step under way (007 design D1). */
  readonly cancelRun: Operation<RunInput, RunSummary>;
  /** The same run, again from what failed (007 design D2). */
  readonly retryRun: Operation<RunInput, RunSummary>;
}

function parseWorkflowCursor(cursor: unknown): string {
  // Before every identifier.
  if (cursor === undefined) return '';
  if (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_LENGTH) invalidCursor();
  const identifier = decodeCursor(cursor);
  return IDENTIFIER_PATTERN.test(identifier) ? identifier : invalidCursor();
}

function parseListInput(input: unknown): {
  identifier?: string;
  offeredFor?: string;
  after: string;
} {
  const { workflow, offeredFor, cursor } = parseObject(input, '', [
    'workflow',
    'offeredFor',
    'cursor',
  ]);
  return {
    ...(workflow !== undefined && { identifier: readName(workflow, '/workflow') }),
    ...(offeredFor !== undefined && { offeredFor: readName(offeredFor, '/offeredFor') }),
    after: parseWorkflowCursor(cursor),
  };
}

export function createWorkflowService(options: WorkflowServiceOptions): WorkflowService {
  const { pool, authz } = options;
  const common = { spanPrefix: 'workflows', pool, authz } as const;
  const budget = createFormBudget(options.formLimits);

  /** Those of `rows` that the caller may see, with what they may see of each. */
  async function toVisible(
    ctx: CatalogContext,
    rows: readonly WorkflowRow[],
    offeredFor: string | undefined,
  ): Promise<WorkflowSummary[]> {
    const isOffered = ({ config }: ManualTrigger): boolean =>
      offeredFor === undefined ||
      offersOf(config).some(({ blueprint }) => blueprint === offeredFor);
    const all = rows.map((row) => {
      const definition = summaryOf(row.definition);
      const published = definition.manualTriggers.filter(({ config }) => config.published);
      return { row, definition, triggers: published.filter(isOffered) };
    });
    const workflows = all.filter(({ triggers }) => offeredFor === undefined || triggers.length > 0);
    const checks = workflows.flatMap(({ row, triggers }) => [
      workflowCheck('view', row.identifier),
      ...triggers.map(({ config }) =>
        workflowCheck('execute', row.identifier, launchAttributes(ctx, config.permissions)),
      ),
    ]);
    // In the order of `checks`.
    const answers = (await callerMayEach(authz, ctx, checks)).values();
    const nextAnswer = () => answers.next().value === true;

    return workflows.flatMap(({ row, definition, triggers }) => {
      const seesDefinition = nextAnswer();
      const launchable = triggers.filter(nextAnswer);
      const isForLaunch = !seesDefinition || offeredFor !== undefined;
      if (isForLaunch && launchable.length === 0) return [];
      return {
        identifier: row.identifier,
        title: row.title,
        description: definition.description ?? null,
        icon: definition.icon ?? null,
        triggers: launchable.map(toLaunchTrigger),
        management: seesDefinition
          ? {
              ...toManagement(row),
              triggerTypes: triggerTypesOf(definition.triggerTypes),
              writesTo: definition.writesTo,
            }
          : null,
      };
    });
  }

  const list = defineCatalogOperation<ListWorkflowsInput, ListWorkflowsOutput>({
    ...common,
    name: 'list',
    authorization: () => workflowCheck('list'),
    validateInput: parseListInput,
    // Cerbos answers between two reads, with no connection held.
    compose: async ({ ctx, input }) => {
      // Pure and already checked by `validateInput`; parsed again for its values.
      const { identifier, offeredFor, after: first } = parseListInput(input);
      const items: WorkflowSummary[] = [];
      let after: string | undefined = first;
      // One more tells whether there is another page.
      while (after !== undefined && items.length <= PAGE_SIZE) {
        const page = { identifier, after, limit: PAGE_SIZE };
        const rows: readonly WorkflowRow[] = await withTenantTransaction(pool, ctx, (client) =>
          selectWorkflows(client, ctx.tenantId, page),
        );
        items.push(...(await toVisible(ctx, rows, offeredFor)));
        after = rows.length === PAGE_SIZE ? rows.at(-1)?.identifier : undefined;
      }
      const last = items.length > PAGE_SIZE ? items[PAGE_SIZE - 1] : undefined;
      return {
        items: items.slice(0, PAGE_SIZE),
        ...(last && { cursor: encodeCursor(last.identifier) }),
      };
    },
  });

  const get = defineCatalogOperation<WorkflowInput, WorkflowDetail>({
    ...common,
    name: 'get',
    authorization: ({ input }) => workflowCheck('view', input.workflow),
    validateInput: (input) => {
      readName(parseObject(input, '', ['workflow']).workflow, '/workflow');
    },
    handler: async ({ ctx, client, input }) => {
      const row = await selectWorkflow(client, ctx.tenantId, input.workflow);
      if (row === undefined) throw workflowNotFound();
      return { output: toWorkflowDetail(row) };
    },
  });

  return {
    list,
    get,
    ...defineWriteOperations(options),
    run: defineLaunchOperation(options, budget),
    getForm: defineFormOperation(options, budget),
    ...defineRunOperations(options),
    ...defineRunControlOperations(options),
  };
}
