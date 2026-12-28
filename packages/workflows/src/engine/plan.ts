/** What a run executes next (006 design D3). It only looks at the graph and at what ended. */
import type { Connection } from '../definition/graph.js';
import type { NodeType } from '../definition/nodes.js';
import type { WorkflowDefinition } from '../definition/parse.js';

export type NodeProgress =
  /** It started, and it did not end or it waits. */
  | { readonly state: 'open' }
  /** It ended and the run goes on. With no `outlet`, a condition matched none and nobody answered. */
  | { readonly state: 'done'; readonly outlet?: string };

export interface RunPlan {
  /** In the order of the definition. */
  readonly ready: readonly string[];
  /** Nothing is left to do. */
  readonly finished: boolean;
}

/** `skipped`: every path to it was decided, and none was followed. */
type Decision = 'followed' | 'not_followed' | 'undecided';
type Fate = 'done' | 'open' | 'ready' | 'skipped' | 'pending';

const WITH_OUTLETS: readonly (NodeType | undefined)[] = ['CONDITION', 'INPUT'];

export function planRun(
  { nodes, connections }: WorkflowDefinition,
  trigger: string,
  progress: ReadonlyMap<string, NodeProgress>,
): RunPlan {
  const types = new Map(nodes.map(({ identifier, config }) => [identifier, config.type]));
  const reached = reachedFrom(trigger, connections);
  const fates = new Map<string, Fate>([[trigger, 'done']]);

  function decide({ source, outlet, fallback }: Connection): Decision {
    const fate = fateOf(source);
    if (fate === 'skipped') return 'not_followed';
    if (fate !== 'done') return 'undecided';
    if (!WITH_OUTLETS.includes(types.get(source))) return 'followed';
    const ended = progress.get(source);
    const chosen = ended?.state === 'done' ? ended.outlet : undefined;
    const isChosen = fallback ? chosen === undefined : chosen === outlet;
    return isChosen ? 'followed' : 'not_followed';
  }

  /** The graph has no cycles, so this ends. */
  function fateOf(node: string): Fate {
    const known = fates.get(node);
    if (known !== undefined) return known;
    const fate = progress.get(node)?.state ?? fateBefore(node);
    fates.set(node, fate);
    return fate;
  }

  function fateBefore(node: string): Fate {
    const decisions = connections
      .filter(({ source, target }) => target === node && reached.has(source))
      .map(decide);
    if (decisions.includes('undecided')) return 'pending';
    return decisions.includes('followed') ? 'ready' : 'skipped';
  }

  const part = nodes.map(({ identifier }) => identifier).filter((node) => reached.has(node));
  const ready = part.filter((node) => fateOf(node) === 'ready');
  return { ready, finished: ready.length === 0 && !part.some((node) => fateOf(node) === 'open') };
}

/** The trigger, and every node that it leads to. */
function reachedFrom(trigger: string, connections: readonly Connection[]): ReadonlySet<string> {
  const reached = new Set([trigger]);
  // A set gives what is added while it is read.
  for (const node of reached) {
    for (const { source, target } of connections) if (source === node) reached.add(target);
  }
  return reached;
}
