/** What the operations of the workflows answer (006 design D12). */
import { SORT_FIELDS } from '../definition/form.js';
import { type InputReference, isLiveForm, type UserInputs } from '../definition/inputs.js';
import type { Button, NodeType } from '../definition/nodes.js';
import { summaryOf } from '../definition/parse.js';
import { isCauseUnknown } from '../engine/cause.js';
import type { ResponseRow } from '../persistence/inputs-repository.js';
import type {
  NodeRunRow,
  NodeState,
  RunRow,
  RunState,
  RunWithVersionRow,
} from '../persistence/runs-repository.js';
import type { TriggerType, WorkflowRow } from '../persistence/workflows-repository.js';
import { graphOf, type RunGraph } from './run-graph.js';
import type { RetryPlan } from './run-retry.js';
import type { ManualTrigger } from './workflow-operation.js';

export interface LaunchInputOutput {
  readonly identifier: string;
  /** As a property of the catalog. */
  readonly definition: Record<string, unknown>;
  readonly description: string | null;
  readonly required: boolean;
  readonly reference: InputReference | null;
  /** Of its list. */
  readonly sort: { readonly field: EntitySort; readonly order: 'asc' | 'desc' } | null;
}

type EntitySort = (typeof SORT_FIELDS)[keyof typeof SORT_FIELDS];

/** Where a trigger is offered (010 design D6). */
export type Offer =
  | { readonly on: 'entity'; readonly blueprint: string; readonly input: string }
  | { readonly on: 'create'; readonly blueprint: string };

export interface LaunchTriggerOutput {
  readonly identifier: string;
  readonly title: string | null;
  readonly inputs: LaunchInputOutput[];
  /** Whether something of the form is only known with what is written: `getForm` says it. */
  readonly isLive: boolean;
  /** Its pages, or null when it is only one. */
  readonly steps: { readonly title: string; readonly order: string[] }[] | null;
  readonly offers: Offer[];
  /** Whether it is in the list of the workflows for who only launches. */
  readonly isListed: boolean;
  readonly variant: 'default' | 'alert';
  /** Of the button that opens the form, and of the one that launches. */
  readonly openText: string | null;
  readonly launchText: string | null;
}

export interface WorkflowSummary {
  readonly identifier: string;
  readonly title: string;
  readonly description: string | null;
  readonly icon: string | null;
  /** The published ones that the caller may launch. */
  readonly triggers: LaunchTriggerOutput[];
  /** Null for who may not see the definition. */
  readonly management: {
    readonly version: number;
    readonly triggerTypes: TriggerType[];
    /** The blueprints whose entities it writes. */
    readonly writesTo: readonly string[];
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly lastProblem: unknown;
    readonly skippedEvents: number;
  } | null;
}

export interface WorkflowDetail {
  readonly identifier: string;
  readonly title: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastProblem: unknown;
  readonly skippedEvents: number;
  /** As it was saved. */
  readonly definition: Record<string, unknown>;
  /** Every one that starts by hand, published or not, as who launches it sees it. */
  readonly forms: LaunchTriggerOutput[];
}

export interface RunSummary {
  readonly id: string;
  readonly workflow: string;
  readonly workflowTitle: string;
  readonly version: number;
  readonly trigger: string;
  readonly triggerType: TriggerType;
  readonly state: RunState;
  readonly reason: string | null;
  readonly failedNode: string | null;
  /** Null for an event or a schedule. */
  readonly launchedBy: { readonly type: string; readonly id: string } | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  /** With `running`, its worker did not read it yet. */
  readonly cancelRequestedAt: string | null;
  /** How many times it was tried again. */
  readonly retries: number;
}

// A type and not an interface: it is plain JSON for who reads it.
export type NodeRunOutput = {
  readonly node: string;
  readonly title: string | null;
  readonly type: NodeType;
  readonly attempt: number;
  readonly state: NodeState;
  readonly output: unknown;
  readonly outlet: string | null;
  readonly request: unknown;
  readonly reason: string | null;
  readonly deadline: string | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  /** Of an input: what it asks, and to whom. */
  readonly asks: {
    readonly description: string;
    readonly buttons: Button[];
    readonly responders: {
      readonly roles: string[];
      readonly users: string[];
      readonly teams: string[];
    };
    readonly allowLauncher: boolean;
  } | null;
  /** The oldest first. */
  readonly responses: {
    readonly button: string;
    readonly inputs: unknown;
    readonly responder: NamedPerson;
    readonly respondedAt: string;
  }[];
  /** The run that it called. */
  readonly calledRun: string | null;
  /** Of the step and of its receiver: only `https`. */
  readonly links: string[];
  /** The one that it wrote. */
  readonly entity: { readonly blueprint: string; readonly identifier: string } | null;
};

export interface RunDetail extends RunSummary {
  readonly triggerOutput: unknown;
  /** A program started it, or made the change that did, and nothing says for whom. */
  readonly unknownCause: boolean;
  /** The run that called it. */
  readonly calledBy: string | null;
  readonly cancelledBy: NamedPerson | null;
  /** The caller may, and nobody did it yet. */
  readonly canCancel: boolean;
  /** Null when it did not fail, or the caller may not. */
  readonly retry: RetryPlan | null;
  /** Every try of each one, in the order in which they started. */
  readonly nodes: NodeRunOutput[];
  /** Of the version that it runs. Null for one that this version of Tayzu cannot read. */
  readonly graph: RunGraph | null;
}

/** What a stored definition is known to have, without checking it again. */
interface StoredNodes {
  readonly nodes: readonly {
    readonly identifier: string;
    readonly title?: string;
    readonly config: { readonly type: NodeType; readonly blueprintIdentifier?: string };
  }[];
}

export interface NamedPerson {
  readonly type: string;
  readonly id: string;
  /** `null` for who is not a member now, and for a program. */
  readonly name: string | null;
}

/** By id. */
export type Names = ReadonlyMap<string, string>;

export function toNamed(person: { type: string; id: string }, names: Names): NamedPerson {
  return { ...person, name: names.get(person.id) ?? null };
}

export function toActor(type: string | null, id: string | null) {
  return type === null || id === null ? null : { type, id };
}

const textOf = (moment: Date | null) => moment?.toISOString() ?? null;

export function toInputs(inputs: UserInputs | undefined): LaunchInputOutput[] {
  if (inputs === undefined) return [];
  return inputs.order.flatMap((identifier) => {
    const input = inputs.properties[identifier];
    if (input === undefined) return [];
    return {
      identifier,
      definition: { ...input.definition },
      description: input.description ?? null,
      required: inputs.required.includes(identifier),
      reference: input.reference ?? null,
      sort: input.sort
        ? { field: SORT_FIELDS[input.sort.property], order: input.sort.order }
        : null,
    };
  });
}

export function toLaunchTrigger({ identifier, title, config }: ManualTrigger): LaunchTriggerOutput {
  const { userInputs, contexts = [], variant } = config;
  return {
    identifier,
    title: title ?? null,
    inputs: toInputs(userInputs),
    isLive: isLiveForm(userInputs),
    steps:
      userInputs?.steps?.map((step) => ({ title: step.title, order: [...step.order] })) ?? null,
    offers: offersOf(config),
    isListed: !contexts.some((context) => context.on === 'SELF_SERVICE_HUB' && !context.visible),
    variant: variant === 'ALERT' ? 'alert' : 'default',
    openText: config.actionCardButtonText ?? null,
    launchText: config.executeActionButtonText ?? null,
  };
}

export function offersOf({ contexts = [], userInputs }: ManualTrigger['config']): Offer[] {
  return contexts.flatMap((context): Offer[] => {
    if (context.on === 'CREATE_ENTITY') {
      return [{ on: 'create', blueprint: context.blueprintIdentifier }];
    }
    if (context.on !== 'ENTITY') return [];
    const reference = userInputs?.properties[context.userInput]?.reference;
    if (reference?.type !== 'entity') return [];
    return [{ on: 'entity', blueprint: reference.blueprint, input: context.userInput }];
  });
}

/** What both answers say of a workflow to who may see its definition. */
export function toManagement(row: WorkflowRow) {
  return {
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    lastProblem: row.last_problem,
    skippedEvents: row.skipped_events,
  };
}

export function toWorkflowDetail(row: WorkflowRow): WorkflowDetail {
  return {
    identifier: row.identifier,
    title: row.title,
    ...toManagement(row),
    definition: row.definition,
    forms: summaryOf(row.definition).manualTriggers.map(toLaunchTrigger),
  };
}

export function toRunSummary(row: RunRow): RunSummary {
  return {
    id: row.id,
    workflow: row.workflow,
    workflowTitle: row.workflow_title,
    version: row.version,
    trigger: row.trigger,
    triggerType: row.trigger_type,
    state: row.state,
    reason: row.reason,
    failedNode: row.failed_node,
    launchedBy: toActor(row.launched_by_type, row.launched_by_id),
    createdAt: row.created_at.toISOString(),
    startedAt: textOf(row.started_at),
    finishedAt: textOf(row.finished_at),
    cancelRequestedAt: textOf(row.cancel_requested_at),
    retries: row.retries,
  };
}

function toAsked({ asks }: NodeRunRow): NodeRunOutput['asks'] {
  if (asks === null) return null;
  const { description, buttons, responders, allowLauncher } = asks;
  return {
    description,
    buttons: buttons.map(({ identifier, label, variant }) => ({ identifier, label, variant })),
    responders: {
      roles: [...responders.roles],
      users: [...responders.users],
      teams: [...responders.teams],
    },
    allowLauncher,
  };
}

function toResponse(row: ResponseRow, names: Names): NodeRunOutput['responses'][number] {
  return {
    button: row.button,
    inputs: row.inputs,
    responder: toNamed({ type: row.responder_type, id: row.responder_id }, names),
    respondedAt: row.responded_at.toISOString(),
  };
}

/** Its `variables` can give another shape to what it wrote, and then nobody knows which one it is. */
function toWritten(
  { type, blueprintIdentifier: blueprint }: StoredNodes['nodes'][number]['config'],
  { state, output }: NodeRunRow,
): NodeRunOutput['entity'] {
  if (type !== 'UPSERT_ENTITY' || state !== 'succeeded' || blueprint === undefined) return null;
  const { identifier } = (output ?? {}) as { readonly identifier?: unknown };
  return typeof identifier === 'string' ? { blueprint, identifier } : null;
}

export function toRunDetail(
  run: RunWithVersionRow,
  {
    nodes: nodeRuns,
    responses,
    names,
    canCancel,
    retry,
  }: {
    readonly nodes: readonly NodeRunRow[];
    readonly responses: readonly ResponseRow[];
    readonly names: Names;
    readonly canCancel: boolean;
    readonly retry: RetryPlan | null;
  },
): RunDetail {
  const canceller = toActor(run.cancelled_by_type, run.cancelled_by_id);
  const { nodes } = run.definition as StoredNodes;
  const nodeOf = new Map(nodes.map((node) => [node.identifier, node]));
  return {
    ...toRunSummary(run),
    triggerOutput: run.trigger_output,
    unknownCause: isCauseUnknown(run.caused_by, run.cause_unknown),
    calledBy: run.called_by,
    cancelledBy: canceller && toNamed(canceller, names),
    canCancel,
    retry,
    graph: graphOf(run.definition, run.trigger),
    nodes: nodeRuns.flatMap((row) => {
      const node = nodeOf.get(row.node);
      if (node === undefined) return [];
      return {
        node: row.node,
        title: node.title ?? null,
        type: node.config.type,
        attempt: row.attempt,
        state: row.state,
        output: row.output,
        outlet: row.outlet,
        request: row.request,
        reason: row.reason,
        deadline: textOf(row.deadline),
        startedAt: row.started_at.toISOString(),
        finishedAt: textOf(row.finished_at),
        asks: toAsked(row),
        responses: responses
          .filter((one) => one.node_run_id === row.id)
          .map((one) => toResponse(one, names)),
        calledRun: row.is_caller ? row.id : null,
        links: [...new Set([...(row.links?.own ?? []), ...(row.links?.received ?? [])])],
        entity: toWritten(node.config, row),
      };
    }),
  };
}
