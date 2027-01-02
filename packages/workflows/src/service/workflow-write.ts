/** Creating, changing and deleting a workflow (006 design D2, D5, D12). */
import { randomUUID } from 'node:crypto';

import { CatalogError } from '@tayzu/catalog';
import {
  appendAuditEvent,
  type AuditEventRecord,
  type CatalogContext,
  type CatalogErrorIssue,
  checkEntityFilter,
  defineCatalogOperation,
  deleteReservedEntity,
  emitAuditMutationLog,
  invalidField,
  limitExceeded,
  openRuleResults,
  parseObject,
  readBlueprintIdentifiers,
  readEntityIds,
  type ReservedEntityResult,
  TEAM_BLUEPRINT_IDENTIFIER,
  upsertReservedEntity,
  withIssuePaths,
} from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';
import { ExpressionError } from '@tayzu/expressions';
import { drizzle } from 'drizzle-orm/node-postgres';

import { nextTime, parseCron } from '../definition/cron.js';
import { type NodeConfig, RULE_RESULT } from '../definition/nodes.js';
import {
  datasetsOf,
  expressionsOf,
  type NameAt,
  namesOf,
  parseDefinition,
  type WorkflowAt,
  type WorkflowDefinition,
} from '../definition/parse.js';
import { refuse } from '../definition/read.js';
import { toRecorded } from '../definition/recorded.js';
import { compileExpressions } from '../definition/template.js';
import { lockTenantWorkflows, type PoolClient } from '../persistence/database.js';
import { hasRunInProgress } from '../persistence/runs-repository.js';
import { hasResultTrigger } from '../persistence/triggers-repository.js';
import {
  countWorkflows,
  deleteUnusedVersions,
  deleteWorkflow,
  insertVersion,
  insertWorkflow,
  isNamedByWorkflow,
  replaceTriggers,
  type SavedWorkflow,
  selectCallableTriggers,
  selectLastSeq,
  selectSecretNames,
  selectTriggers,
  selectWorkflow,
  type TriggerRow,
  updateWorkflow,
  type WorkflowRow,
} from '../persistence/workflows-repository.js';
import { emitSecurityEvent } from './security-events.js';
import {
  ensureWorkflowBlueprint,
  entityOf,
  WORKFLOW_BLUEPRINT_IDENTIFIER,
} from './workflow-entity.js';
import {
  readName,
  workflowCheck,
  type WorkflowInput,
  workflowNotFound,
  type WorkflowServiceOptions,
} from './workflow-operation.js';
import { toWorkflowDetail, type WorkflowDetail } from './workflow-output.js';

const MAX_WORKFLOWS = 100;
/** Its runs of 90 days go with it. */
const DELETE_TIMEOUT_MS = 30_000;

export interface CreateWorkflowInput {
  readonly definition: unknown;
}

export interface UpdateWorkflowInput extends WorkflowInput {
  readonly definition: unknown;
  /** The version the change is based on. */
  readonly expectedVersion: number;
}

function atDefinition<Result>(check: () => Result): Result {
  return withIssuePaths((path) => `/definition${path}`, check);
}

/** What the person can do about expressions that jq did not check. Anything else is unchanged. */
function compileFailure(error: unknown): unknown {
  if (!(error instanceof ExpressionError)) return error;
  if (error.code === 'busy') {
    return new CatalogError('CATALOG_LIMIT_EXCEEDED', 'Too many workflows wait to be checked', {
      details: { limit: 'workflows.checks' },
    });
  }
  if (error.code !== 'timeout' && error.code !== 'out_of_memory') return error;
  return new CatalogError('CATALOG_VALIDATION_FAILED', 'The definition is invalid', {
    issues: [{ path: '', message: 'Takes too long, or too much memory, to compile' }],
  });
}

function missing(names: readonly NameAt[], existing: ReadonlySet<string>): CatalogErrorIssue[] {
  return names
    .filter(({ name }) => !existing.has(name))
    .map(({ path }) => ({ path: `/definition${path}`, message: 'Does not exist' }));
}

/** At the workflow, or at its trigger when only that is missing. */
function missingWorkflows(
  names: readonly WorkflowAt[],
  existing: ReadonlyMap<string, readonly string[]>,
): readonly NameAt[] {
  return names.flatMap(({ name, trigger, path }) => {
    const triggers = existing.get(name);
    if (triggers === undefined) return [{ name, path }];
    if (trigger === undefined || triggers.includes(trigger)) return [];
    return [{ name: trigger, path: path.replace(/workflowIdentifier$/, 'triggerIdentifier') }];
  });
}

async function assertNamesExist(
  client: PoolClient,
  tenantId: string,
  definition: WorkflowDefinition,
): Promise<void> {
  const { blueprints, secrets, teams, workflows } = namesOf(definition);
  const textsOf = (names: readonly NameAt[]) => [...new Set(names.map(({ name }) => name))];
  const teamIds = await readEntityIds(client, {
    tenantId,
    blueprint: TEAM_BLUEPRINT_IDENTIFIER,
    identifiers: textsOf(teams),
  });
  const callable = await selectCallableTriggers(client, tenantId, textsOf(workflows));
  const issues = [
    ...missing(blueprints, await readBlueprintIdentifiers(client, tenantId, textsOf(blueprints))),
    ...missing(secrets, await selectSecretNames(client, tenantId, textsOf(secrets))),
    ...missing(teams, new Set(teamIds.keys())),
    ...missing(missingWorkflows(workflows, callable), new Set()),
  ];
  if (issues.length > 0) {
    throw new CatalogError('CATALOG_VALIDATION_FAILED', 'The definition is invalid', { issues });
  }
}

/** Of each list of entities, at the place of what does not fit. Its blueprint exists. */
async function assertDatasetsFit(
  client: PoolClient,
  tenantId: string,
  definition: WorkflowDefinition,
): Promise<void> {
  for (const { blueprint, dataset, path } of datasetsOf(definition)) {
    const { filter, computed } = dataset;
    const keys = computed.map((value) => value.keys);
    try {
      await checkEntityFilter({ client, tenantId }, { blueprint, filter, computed: keys });
    } catch (error: unknown) {
      withIssuePaths(
        (at) => `/definition${path}${at}`,
        () => {
          throw error;
        },
      );
    }
  }
}

/** The version before, for what an unchanged trigger keeps. */
interface PreviousVersion {
  readonly triggers: ReadonlyMap<string, TriggerRow>;
  /** By the identifier of the node. */
  readonly configs: ReadonlyMap<string, NodeConfig>;
}

const NO_PREVIOUS: PreviousVersion = { triggers: new Map(), configs: new Map() };

function toTriggerRows(
  { nodes }: WorkflowDefinition,
  { lastSeq, now, previous }: { lastSeq: string; now: Date; previous: PreviousVersion },
): TriggerRow[] {
  return nodes.flatMap(({ identifier, config }): TriggerRow[] => {
    const row = {
      identifier,
      blueprint_identifier: null,
      source_workflow: null,
      after_seq: null,
      next_at: null,
    };
    // One that did not fire has nothing to keep.
    const stored = previous.triggers.get(identifier);
    const kept = stored?.published === true ? stored : undefined;
    switch (config.type) {
      case 'SELF_SERVE_TRIGGER':
        return [{ ...row, type: 'manual', published: config.published }];
      case 'EVENT_TRIGGER': {
        const blueprint = config.event.blueprintIdentifier;
        const isSame = kept?.blueprint_identifier === blueprint;
        return [
          {
            ...row,
            type: 'event',
            published: config.published,
            blueprint_identifier: blueprint,
            after_seq: (isSame ? kept.after_seq : null) ?? lastSeq,
          },
        ];
      }
      case 'SCHEDULE_TRIGGER': {
        const before = previous.configs.get(identifier);
        const isSame = before?.type === 'SCHEDULE_TRIGGER' && before.cron === config.cron;
        return [
          {
            ...row,
            type: 'schedule',
            published: config.published,
            next_at: (isSame ? kept?.next_at : null) ?? firstTime(config.cron, now),
          },
        ];
      }
      case 'WORKFLOW_TRIGGER':
        return [{ ...row, type: 'workflow', published: config.published }];
      case 'WORKFLOW_RUN_CONCLUDED_TRIGGER':
        return [
          {
            ...row,
            type: 'run',
            published: config.published,
            source_workflow: config.workflowIdentifier,
          },
        ];
      default:
        return [];
    }
  });
}

/** The parser of the definition refused a schedule without one. */
function firstTime(text: string, now: Date): Date {
  const cron = parseCron(text);
  const time = cron && nextTime(cron, now);
  if (time === undefined) throw new Error('A schedule has no next time');
  return time;
}

/** With a published trigger on the result of a rule (013 design D1). */
const startsWithResults = ({ nodes }: WorkflowDefinition): boolean =>
  nodes.some(
    ({ config }) =>
      config.type === 'EVENT_TRIGGER' &&
      config.published &&
      config.event.blueprintIdentifier === RULE_RESULT,
  );

export function defineWriteOperations(options: WorkflowServiceOptions) {
  const { pool, authz, jq, now = () => new Date() } = options;
  const common = { spanPrefix: 'workflows', pool, authz } as const;

  function parseCreateInput(input: unknown): WorkflowDefinition {
    const { definition } = parseObject(input, '', ['definition']);
    return atDefinition(() => parseDefinition(definition));
  }

  function parseUpdateInput(input: unknown): {
    definition: WorkflowDefinition;
    expectedVersion: number;
  } {
    const { workflow, definition, expectedVersion } = parseObject(input, '', [
      'workflow',
      'definition',
      'expectedVersion',
    ]);
    const identifier = readName(workflow, '/workflow');
    if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion)) {
      invalidField('/expectedVersion', 'Expected version must be an integer');
    }
    const parsed = atDefinition(() => {
      const result = parseDefinition(definition);
      if (result.identifier !== identifier) refuse('/identifier', 'Cannot change');
      return result;
    });
    return { definition: parsed, expectedVersion };
  }

  /** What takes time, or a transaction of its own. No connection is held. */
  async function prepare(ctx: CatalogContext, definition: WorkflowDefinition): Promise<void> {
    try {
      await compileExpressions(expressionsOf(definition), jq);
    } catch (error: unknown) {
      atDefinition(() => {
        throw compileFailure(error);
      });
    }
    await ensureWorkflowBlueprint(options, ctx);
  }

  /** The part that a new workflow and a new version share. The row of the workflow is there. */
  async function saveVersion(
    client: PoolClient,
    ctx: CatalogContext,
    workflow: SavedWorkflow,
    {
      definition,
      previous,
    }: { readonly definition: WorkflowDefinition; readonly previous: PreviousVersion },
  ): Promise<{ detail: WorkflowDetail; entity: ReservedEntityResult }> {
    const { tenantId, actor } = ctx;
    await assertNamesExist(client, tenantId, definition);
    await assertDatasetsFit(client, tenantId, definition);
    await insertVersion(client, tenantId, workflow, actor);
    if (startsWithResults(definition) && !(await hasResultTrigger(client, tenantId))) {
      // Before the entity: a worker locks the place of the results first, and the catalog after.
      const last = await selectLastSeq(client, tenantId);
      await openRuleResults(client, tenantId, { lastSeq: last, now: now() });
    }
    const entity = await upsertReservedEntity({ client, ctx, entity: entityOf(definition) });
    // After the entity, whose change is not for any trigger.
    const lastSeq = await selectLastSeq(client, tenantId);
    const triggers = toTriggerRows(definition, { lastSeq, now: now(), previous });
    await replaceTriggers(client, tenantId, workflow.id, triggers);
    const row = await selectWorkflow(client, tenantId, workflow.identifier);
    if (row === undefined) throw new Error('The workflow that was saved is not there');
    return { detail: toWorkflowDetail(row), entity };
  }

  function announce(ctx: CatalogContext, { audit }: ReservedEntityResult): void {
    if (audit !== undefined) emitAuditMutationLog(ctx, audit);
  }

  /** The last write of its transaction. `_workflow` is its entity, and is not in the log too. */
  const record = (
    client: PoolClient,
    ctx: CatalogContext,
    { identifier, title }: Pick<WorkflowRow, 'identifier' | 'title'>,
    change: Pick<AuditEventRecord, 'action' | 'before' | 'after'>,
  ) =>
    appendAuditEvent(drizzle(client), ctx, {
      kind: 'workflow',
      id: identifier,
      name: title,
      ...change,
    });

  const create = defineCatalogOperation<CreateWorkflowInput, WorkflowDetail>({
    ...common,
    name: 'create',
    authorization: () => workflowCheck('create'),
    validateInput: parseCreateInput,
    compose: async ({ ctx, input }) => {
      const { tenantId, actor } = ctx;
      // Pure and already checked by `validateInput`; parsed again for its values.
      const definition = parseCreateInput(input);
      await prepare(ctx, definition);
      const { identifier, title } = definition;
      const workflow = {
        id: randomUUID(),
        identifier,
        title,
        version: 1,
        definition: input.definition,
      };
      const { detail, entity } = await withTenantTransaction(pool, ctx, async (client) => {
        await lockTenantWorkflows(client, tenantId);
        if ((await countWorkflows(client, tenantId)) >= MAX_WORKFLOWS) {
          limitExceeded('workflows.maxPerTenant', 'The organization has too many workflows');
        }
        if (!(await insertWorkflow(client, tenantId, workflow, actor))) {
          throw new CatalogError('CATALOG_ALREADY_EXISTS', 'Workflow already exists');
        }
        const saved = await saveVersion(client, ctx, workflow, {
          definition,
          previous: NO_PREVIOUS,
        });
        await record(client, ctx, workflow, {
          action: 'created',
          after: toRecorded(workflow.definition),
        });
        return saved;
      });
      announce(ctx, entity);
      emitSecurityEvent('catalog.security.workflow_changed', ctx);
      return detail;
    },
  });

  async function selectExpected(
    client: PoolClient,
    tenantId: string,
    identifier: string,
    version: number,
  ): Promise<WorkflowRow> {
    const row = await selectWorkflow(client, tenantId, identifier);
    if (row === undefined) throw workflowNotFound();
    if (row.version !== version) {
      throw new CatalogError('CATALOG_VERSION_CONFLICT', 'Workflow was updated by someone else');
    }
    return row;
  }

  const update = defineCatalogOperation<UpdateWorkflowInput, WorkflowDetail>({
    ...common,
    name: 'update',
    authorization: ({ input }) => workflowCheck('update', input.workflow),
    validateInput: parseUpdateInput,
    compose: async ({ ctx, input }) => {
      const { tenantId, actor } = ctx;
      const { definition, expectedVersion } = parseUpdateInput(input);
      const { identifier, title } = definition;
      // Before jq works for nothing.
      await withTenantTransaction(pool, ctx, (client) =>
        selectExpected(client, tenantId, identifier, expectedVersion),
      );
      await prepare(ctx, definition);
      const { detail, entity } = await withTenantTransaction(pool, ctx, async (client) => {
        await lockTenantWorkflows(client, tenantId);
        const current = await selectExpected(client, tenantId, identifier, expectedVersion);
        const triggers = await selectTriggers(client, tenantId, current.id);
        const nodes = parseDefinition(current.definition).nodes;
        const previous = {
          triggers: new Map(triggers.map((trigger) => [trigger.identifier, trigger])),
          configs: new Map(nodes.map((node) => [node.identifier, node.config])),
        };
        const workflow = {
          id: current.id,
          identifier,
          title,
          version: current.version + 1,
          definition: input.definition,
        };
        await updateWorkflow(client, tenantId, workflow, actor);
        const saved = await saveVersion(client, ctx, workflow, { definition, previous });
        await deleteUnusedVersions(client, tenantId, current.id);
        await record(client, ctx, workflow, {
          action: 'updated',
          before: toRecorded(current.definition),
          after: toRecorded(workflow.definition, current.definition),
        });
        return saved;
      });
      announce(ctx, entity);
      emitSecurityEvent('catalog.security.workflow_changed', ctx);
      return detail;
    },
  });

  const remove = defineCatalogOperation<WorkflowInput, undefined>({
    ...common,
    name: 'delete',
    authorization: ({ input }) => workflowCheck('delete', input.workflow),
    validateInput: (input) => {
      readName(parseObject(input, '', ['workflow']).workflow, '/workflow');
    },
    compose: async ({ ctx, input }) => {
      const { tenantId } = ctx;
      const entity = await withTenantTransaction(
        pool,
        ctx,
        async (client) => {
          await lockTenantWorkflows(client, tenantId);
          const row = await selectWorkflow(client, tenantId, input.workflow);
          if (row === undefined) throw workflowNotFound();
          if (await hasRunInProgress(client, tenantId, row.id)) {
            throw new CatalogError('WORKFLOW_IN_USE', 'The workflow has runs that have not ended', {
              details: { reason: 'runs_in_progress' },
            });
          }
          if (await isNamedByWorkflow(client, tenantId, row.identifier)) {
            throw new CatalogError('WORKFLOW_IN_USE', 'Other workflows use the workflow', {
              details: { reason: 'used_by_workflows' },
            });
          }
          const deleted = await deleteReservedEntity({
            client,
            ctx,
            authz,
            blueprint: WORKFLOW_BLUEPRINT_IDENTIFIER,
            identifier: row.identifier,
          });
          await deleteWorkflow(client, tenantId, row.id);
          await record(client, ctx, row, {
            action: 'deleted',
            before: toRecorded(row.definition),
          });
          return deleted;
        },
        { statementTimeoutMs: DELETE_TIMEOUT_MS },
      );
      announce(ctx, entity);
      emitSecurityEvent('catalog.security.workflow_deleted', ctx);
      return undefined;
    },
  });

  return { create, update, delete: remove };
}
