/** What a type of node does for the engine (006 design D3, D4). */
import type { LogLine } from '../logs/lines.js';
import type {
  Asks,
  ConditionConfig,
  ExecuteWorkflowConfig,
  InputConfig,
  NodeConfig,
  UpsertEntityConfig,
  WebhookConfig,
  WorkflowNode,
} from '../definition/nodes.js';
import type { EvaluatedExpression } from '../definition/template.js';
import type { LoadedRun } from './run-store.js';

interface Said {
  /** For the page of the run, already checked. */
  readonly links?: readonly string[];
  /** Those that its receiver sent. */
  readonly receivedLinks?: readonly string[];
  /** Of Tayzu, with no text of a tenant but the host. */
  readonly lines?: readonly LogLine[];
}

/** How a node ended. `request` is what a person sees of what went out: never a header, a body or a full address. */
export type EndedNode = Said &
  (
    | {
        readonly state: 'succeeded';
        readonly output: unknown;
        /** Only of a condition, without it none matched, and of an input. */
        readonly outlet?: string;
        readonly request?: unknown;
      }
    | {
        readonly state: 'failed';
        /** A code, never a text of a tenant or of a receiver. */
        readonly reason: string;
        /** Beside `error`, in the output of the node. */
        readonly output?: Readonly<Record<string, unknown>>;
        readonly request?: unknown;
      }
  );

/** It ends when a report arrives, or at its deadline. */
export interface WaitingNode extends Said {
  readonly state: 'waiting';
  readonly deadline: Date;
  readonly output?: unknown;
  readonly request?: unknown;
  /** Only of an input. */
  readonly asks?: Asks;
}

export type NodeResult = EndedNode | WaitingNode;

export interface EvaluationExtras {
  /** Joins `.workflowNodeRun`. */
  readonly own?: object;
  /** Is `.result`. */
  readonly result?: unknown;
}

export type Evaluate = (
  codes: readonly string[],
  extras?: EvaluationExtras,
) => Promise<ReadonlyMap<string, EvaluatedExpression>>;

export interface NodeContext {
  readonly run: LoadedRun;
  /** The same one when the node executes again. */
  readonly nodeRunId: string;
  /** Of its request. A try after another can have the one of that. */
  readonly webhookId: string;
  /** When the first try with that `webhookId` started. */
  readonly since: Date;
  /** With what is left of the time of this node. */
  readonly evaluate: Evaluate;
  /** Ends when the run was lost. */
  readonly signal: AbortSignal;
}

export interface WaitedNode {
  /** Absent when its time ended. */
  readonly report?: unknown;
  readonly output: unknown;
  readonly deadline: Date | null;
}

export interface NodeExecutor<Config extends NodeConfig> {
  /** Whether it can execute again after its worker died in the middle. */
  readonly repeatable: boolean;
  start(node: WorkflowNode<Config>, context: NodeContext): Promise<NodeResult>;
  resume?(node: WorkflowNode<Config>, context: NodeContext, waited: WaitedNode): Promise<EndedNode>;
}

export interface NodeExecutors {
  readonly CONDITION: NodeExecutor<ConditionConfig>;
  readonly WEBHOOK: NodeExecutor<WebhookConfig>;
  readonly UPSERT_ENTITY: NodeExecutor<UpsertEntityConfig>;
  readonly INPUT: NodeExecutor<InputConfig>;
  readonly EXECUTE_WORKFLOW: NodeExecutor<ExecuteWorkflowConfig>;
}

/** A failure of the node that a person can understand. Any other error is an internal one. */
export class NodeFailure extends Error {
  readonly reason: string;
  readonly output?: Readonly<Record<string, unknown>>;

  constructor(reason: string, output?: Readonly<Record<string, unknown>>) {
    super('A node of a workflow failed');
    this.name = 'NodeFailure';
    this.reason = reason;
    if (output !== undefined) this.output = output;
  }
}
