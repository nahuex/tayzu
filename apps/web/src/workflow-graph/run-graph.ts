/** The graph of a run, with how each step went and the way that it took (008 design D6). */
import type { NodeRun, RunDetail } from '../workflows/workflow-queries.js';

type Connection = NonNullable<RunDetail['graph']>['connections'][number];

export type StepState =
  'succeeded' | 'failed' | 'cancelled' | 'waiting' | 'started' | 'notDone' | 'notStarted';

export interface RunGraphStep {
  readonly identifier: string;
  readonly title: string;
  readonly type: string;
  readonly state: StepState;
}

export interface RunGraphConnection {
  readonly index: number;
  readonly source: string;
  readonly target: string;
  readonly label: string | null;
  readonly fallback: boolean;
  readonly isFollowed: boolean;
}

export interface RunGraph {
  readonly steps: readonly RunGraphStep[];
  readonly connections: readonly RunGraphConnection[];
}

/** The API says that it failed, because its run was cancelled. */
export function stateOf({ state, reason }: Pick<NodeRun, 'state' | 'reason'>): StepState {
  return state === 'failed' && reason === 'run_cancelled' ? 'cancelled' : state;
}

/** Only what the trigger of the run leads to. Undefined when it is not known. */
export function runGraphOf(
  run: Pick<RunDetail, 'graph' | 'trigger' | 'nodes' | 'finishedAt'>,
): RunGraph | undefined {
  const { graph, trigger, nodes, finishedAt } = run;
  if (graph?.steps.some(({ node }) => node === trigger) !== true) return undefined;
  const reached = new Set([trigger]);
  // A set gives also what is added while it is read.
  for (const node of reached) {
    for (const { source, target } of graph.connections) if (source === node) reached.add(target);
  }
  const lastTry = new Map<string, NodeRun>();
  for (const one of nodes) {
    if (one.attempt >= (lastTry.get(one.node)?.attempt ?? 0)) lastTry.set(one.node, one);
  }

  function readState(node: string): StepState {
    if (node === trigger) return 'succeeded';
    const last = lastTry.get(node);
    if (last !== undefined) return stateOf(last);
    return finishedAt === null ? 'notStarted' : 'notDone';
  }

  /** A step starts when every way to it was decided. */
  function isFollowed({ source, target, outlet, fallback }: Connection): boolean {
    if (!lastTry.has(target)) return false;
    const last = lastTry.get(source);
    if (source !== trigger && (last === undefined || last.finishedAt === null)) return false;
    if (fallback) return (last?.outlet ?? null) === null;
    return outlet === null || last?.outlet === outlet;
  }

  return {
    steps: graph.steps
      .filter(({ node }) => reached.has(node))
      .map(({ node, title, type }) => ({
        identifier: node,
        title: title ?? node,
        type,
        state: readState(node),
      })),
    connections: graph.connections.flatMap((connection, index) => {
      const { source, target, outlet, outletTitle, fallback } = connection;
      if (!reached.has(source)) return [];
      const label = outletTitle ?? outlet;
      return [{ index, source, target, label, fallback, isFollowed: isFollowed(connection) }];
    }),
  };
}
