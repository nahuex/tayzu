/** What waits for the answer of a person, and their answer (055 design D1, D2). */
import { CatalogError } from '@tayzu/catalog';
import {
  type AuthorizationDeclaration,
  callerMayEach,
  type CatalogContext,
  defineCatalogOperation,
  limitExceeded,
  parseObject,
  teamsForAuthz,
} from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';

import type { Asks } from '../definition/nodes.js';
import { isCausedBy, isCauseUnknown } from '../engine/cause.js';
import type { InputReport } from '../nodes/input.js';
import type { PoolClient } from '../persistence/database.js';
import {
  type AskedRow,
  insertResponse,
  isWaitingFor,
  type ResponseRow,
  selectAsked,
  selectResponses,
  selectWaitingFor,
  type WaitingRow,
} from '../persistence/inputs-repository.js';
import { lockRun, storeNodeReport } from '../persistence/node-reports.js';
import { attributeKeys } from '../telemetry/contract.js';
import { countResponse } from '../telemetry/instruments.js';
import { assertReferencesExist, inputInvalid, readLaunchInputs } from './launch-inputs.js';
import { emitSecurityEvent } from './security-events.js';
import {
  deniedAs,
  isNamed,
  type Operation,
  readName,
  readNoNames,
  type WorkflowServiceOptions,
} from './workflow-operation.js';
import {
  type LaunchInputOutput,
  type NamedPerson,
  type Names,
  toActor,
  toInputs,
  toNamed,
} from './workflow-output.js';

const LIST_LIMIT = 50;
/** Of a node. They are in its output, that has a limit, and an answer cannot be taken and then lost. */
const MAX_RESPONSES_BYTES = 200 * 1024;

export interface WaitingInput {
  readonly id: string;
  readonly workflow: string;
  readonly workflowTitle: string;
  readonly node: string;
  readonly title: string | null;
  readonly description: string;
  readonly inputs: LaunchInputOutput[];
  readonly buttons: {
    readonly identifier: string;
    readonly label: string;
    readonly variant: 'primary' | 'secondary' | 'danger';
  }[];
  readonly launchedBy: NamedPerson | null;
  /** A program started it, or made the change that did, and nothing says for whom. */
  readonly unknownCause: boolean;
  readonly waitingSince: string;
  readonly deadline: string;
}

export interface ListInputsOutput {
  /** The oldest first, and at most 50. */
  readonly items: WaitingInput[];
}

export interface RespondInput {
  readonly request: string;
  readonly button: string;
  readonly inputs?: unknown;
}

export interface RespondOutput {
  /** The run goes on. */
  readonly decided: boolean;
}

export interface WorkflowInputService {
  readonly list: Operation<Record<string, never>, ListInputsOutput>;
  readonly respond: Operation<RespondInput, RespondOutput>;
}

function respondCheck(
  ctx: CatalogContext,
  { id, asks, caused_by }: AskedRow,
): AuthorizationDeclaration {
  return {
    kind: 'workflow_input',
    action: 'respond',
    resourceId: id,
    attributes: respondAttributes(ctx, asks, caused_by),
  };
}

function respondAttributes(
  ctx: CatalogContext,
  { responders: { roles, teams, users }, allowLauncher }: Asks,
  causes: AskedRow['caused_by'],
) {
  return {
    respondRoles: roles,
    respondTeams: teams,
    namedUser: isNamed(ctx, users),
    causedByCaller: !allowLauncher && isCausedBy(causes, ctx.actor),
    responderType: ctx.actor.type,
  };
}

function toWaitingInput(row: WaitingRow, names: Names): WaitingInput {
  const { description, userInputs, buttons } = row.asks;
  const launcher = toActor(row.launched_by_type, row.launched_by_id);
  return {
    id: row.id,
    workflow: row.workflow,
    workflowTitle: row.workflow_title,
    node: row.node,
    title: row.title,
    description,
    inputs: toInputs(userInputs),
    buttons: buttons.map(({ identifier, label, variant }) => ({ identifier, label, variant })),
    launchedBy: launcher && toNamed(launcher, names),
    unknownCause: isCauseUnknown(row.caused_by, row.cause_unknown),
    waitingSince: row.started_at.toISOString(),
    deadline: row.deadline.toISOString(),
  };
}

function toReport(button: string, rows: readonly ResponseRow[]): InputReport {
  return {
    selectedOutlet: { identifier: button },
    responses: rows.map((row) => ({
      buttonIdentifier: row.button,
      inputs: row.inputs,
      submitterInfo: {
        type: row.responder_type,
        id: row.responder_id,
        respondedAt: row.responded_at.toISOString(),
      },
    })),
  };
}

const notFound = () => new CatalogError('CATALOG_NOT_FOUND', 'The request does not exist');
const closed = () => new CatalogError('WORKFLOW_INPUT_CLOSED', 'It does not wait for this answer');

function parseRespondInput(input: unknown): void {
  const { request, button } = parseObject(input, '', ['request', 'button', 'inputs']);
  readName(request, '/request');
  readName(button, '/button');
}

/** In the transaction that locked the run, so the answer that decides is only one. */
async function answer(
  client: PoolClient,
  { tenantId, actor }: CatalogContext,
  { id, run_id: runId, asks }: AskedRow,
  { button, inputs }: RespondInput,
): Promise<RespondOutput> {
  if (!(await lockRun(client, tenantId, runId))) throw notFound();
  const responder = { type: actor.type, id: actor.id };
  if (!(await isWaitingFor(client, tenantId, id, responder))) throw closed();
  const outlet = asks.outlets.find(({ identifier }) => identifier === button);
  if (outlet === undefined) {
    throw inputInvalid([{ path: '/button', message: 'Is not a button of the request' }]);
  }
  const { values, references } = readLaunchInputs(asks.userInputs, inputs);
  await assertReferencesExist(client, tenantId, references);
  const before = await selectResponses(client, tenantId, { request: id });
  const stored = [...before.map((row) => row.inputs), values];
  if (Buffer.byteLength(JSON.stringify(stored)) > MAX_RESPONSES_BYTES) {
    limitExceeded('workflowInputs.maxResponsesBytes', 'The answers of the request are too large');
  }
  await insertResponse(client, tenantId, { request: id, responder, button, inputs: values });
  const rows = await selectResponses(client, tenantId, { request: id });
  const count = rows.filter((row) => row.button === button).length;
  if (count < outlet.numOfResponders) return { decided: false };
  const report = toReport(button, rows);
  // Its time can end after the check.
  if (!(await storeNodeReport(client, { tenantId, runId, nodeRunId: id, report }))) throw closed();
  return { decided: true };
}

export function createWorkflowInputService({
  pool,
  authz,
  readNames = readNoNames,
}: Pick<WorkflowServiceOptions, 'pool' | 'authz' | 'readNames'>): WorkflowInputService {
  const common = { spanPrefix: 'workflowInputs', pool, authz } as const;

  const list = defineCatalogOperation<Record<string, never>, ListInputsOutput>({
    ...common,
    name: 'list',
    authorization: () => ({ kind: 'workflow_input', action: 'list', resourceId: '_' }),
    validateInput: (input) => {
      parseObject(input, '', []);
    },
    compose: async ({ ctx }) => {
      const { principal, actor, tenantId } = ctx;
      const { roles = [], teams, userIdentifier } = principal ?? {};
      const responder = {
        type: actor.type,
        id: actor.id,
        roles,
        teams: teamsForAuthz(teams),
        ...(userIdentifier !== undefined && { userIdentifier }),
      };
      const rows = await withTenantTransaction(pool, ctx, (client) =>
        selectWaitingFor(client, tenantId, responder, LIST_LIMIT),
      );
      const checks = rows.map((row) => respondCheck(ctx, row));
      const answers = await callerMayEach(authz, ctx, checks);
      const own = rows.filter((_, index) => answers[index] === true);
      const launchers = own.flatMap(({ launched_by_id: id }) => id ?? []);
      const names = await readNames(ctx, launchers);
      return { items: own.map((row) => toWaitingInput(row, names)) };
    },
  });

  const respond = defineCatalogOperation<RespondInput, RespondOutput>({
    ...common,
    name: 'respond',
    validateInput: parseRespondInput,
    authorization: ({ input }) => ({
      kind: 'workflow_input',
      action: 'respond',
      resourceId: input.request,
    }),
    loadAttributes: async ({ ctx, client, input }) => {
      const asked = await selectAsked(client, ctx.tenantId, input.request);
      return asked && respondAttributes(ctx, asked.asks, asked.caused_by);
    },
    mapError: deniedAs(notFound),
    compose: async ({ ctx, input }) => {
      const { output, asked } = await withTenantTransaction(pool, ctx, async (client) => {
        const found = await selectAsked(client, ctx.tenantId, input.request);
        // What it asks and who caused it never change, so the check holds.
        if (found === undefined) throw notFound();
        return { asked: found, output: await answer(client, ctx, found, input) };
      });
      emitSecurityEvent('catalog.security.workflow_input_answered', ctx, {
        [attributeKeys.runId]: asked.run_id,
        [attributeKeys.nodeRunId]: asked.id,
      });
      countResponse(output.decided ? 'decided' : 'counted');
      return output;
    },
  });

  return { list, respond };
}
