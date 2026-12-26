/** What the operations of the workflows answer (006 design D12). */
import type { PropertyDefinition } from '@tayzu/catalog/pipeline';

import type { InputReference, UserInputs } from '../definition/inputs.js';
import type { NodeType } from '../definition/nodes.js';
import type {
  NodeRunRow,
  NodeState,
  RunRow,
  RunState,
  RunWithVersionRow,
} from '../persistence/runs-repository.js';
import type { TriggerType, WorkflowRow } from '../persistence/workflows-repository.js';
import type { ManualTrigger } from './workflow-operation.js';

export interface LaunchInputOutput {
  readonly identifier: string;
  /** As a property of the catalog. */
  readonly definition: PropertyDefinition;
  readonly description: string | null;
  readonly required: boolean;
  readonly reference: InputReference | null;
}

export interface LaunchTriggerOutput {
  readonly identifier: string;
  readonly title: string | null;
  readonly inputs: LaunchInputOutput[];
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
  readonly definition: unknown;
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
};

export interface RunDetail extends RunSummary {
  readonly triggerOutput: unknown;
  /** In the order in which they started. */
  readonly nodes: NodeRunOutput[];
}

/** What a stored definition is known to have, without checking it again. */
interface StoredNodes {
  readonly nodes: readonly {
    readonly identifier: string;
    readonly title?: string;
    readonly config: { readonly type: NodeType };
  }[];
}

const textOf = (moment: Date | null) => moment?.toISOString() ?? null;

function toInputs(inputs: UserInputs | undefined): LaunchInputOutput[] {
  if (inputs === undefined) return [];
  return inputs.order.flatMap((identifier) => {
    const input = inputs.properties[identifier];
    if (input === undefined) return [];
    return {
      identifier,
      definition: input.definition,
      description: input.description ?? null,
      required: inputs.required.includes(identifier),
      reference: input.reference ?? null,
    };
  });
}

export function toLaunchTrigger({ identifier, title, config }: ManualTrigger): LaunchTriggerOutput {
  return { identifier, title: title ?? null, inputs: toInputs(config.userInputs) };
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
  };
}

export function toRunSummary(row: RunRow): RunSummary {
  const { launched_by_type: type, launched_by_id: id } = row;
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
    launchedBy: type === null || id === null ? null : { type, id },
    createdAt: row.created_at.toISOString(),
    startedAt: textOf(row.started_at),
    finishedAt: textOf(row.finished_at),
  };
}

export function toRunDetail(run: RunWithVersionRow, nodeRuns: readonly NodeRunRow[]): RunDetail {
  const { nodes } = run.definition as StoredNodes;
  const nodeOf = new Map(nodes.map((node) => [node.identifier, node]));
  return {
    ...toRunSummary(run),
    triggerOutput: run.trigger_output,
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
      };
    }),
  };
}
