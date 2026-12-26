/** The connections of a workflow (006 design D2, D3). */
import { isTrigger, IDENTIFIER_PATTERN, type WorkflowNode } from './nodes.js';
import { childPath, readBoolean, readMatch, readStructure, refuse } from './read.js';

export interface Connection {
  readonly source: string;
  readonly target: string;
  /**
   * Of a condition or an input: the outlet that it follows, or `fallback` when it matched none, or
   * nobody answered.
   */
  readonly outlet?: string;
  readonly fallback: boolean;
}

export type NodesByIdentifier = ReadonlyMap<string, WorkflowNode>;

function readConnection(value: unknown, path: string, nodes: NodesByIdentifier): Connection {
  const connection = readStructure(value, path, [
    'sourceIdentifier',
    'targetIdentifier',
    'sourceOutletIdentifier',
    'fallback',
  ]);
  const readEnd = (key: 'sourceIdentifier' | 'targetIdentifier') => {
    const at = `${path}/${key}`;
    const node = nodes.get(readMatch(connection[key], at, IDENTIFIER_PATTERN));
    if (node === undefined) refuse(at, 'Is not a node of this workflow');
    return node;
  };
  const source = readEnd('sourceIdentifier');
  const target = readEnd('targetIdentifier');
  if (isTrigger(target.config)) refuse(`${path}/targetIdentifier`, 'A trigger is always the start');
  if (source === target) refuse(path, 'Goes from a node to itself');

  const outletPath = `${path}/sourceOutletIdentifier`;
  const fallback = readBoolean(connection.fallback, `${path}/fallback`, false);
  const outlet =
    connection.sourceOutletIdentifier === undefined
      ? undefined
      : readMatch(connection.sourceOutletIdentifier, outletPath, IDENTIFIER_PATTERN);
  const { config } = source;
  if (config.type === 'CONDITION' || config.type === 'INPUT') {
    if ((outlet !== undefined) === fallback) {
      refuse(path, 'Must have an outlet of its node or be its fallback, and not both');
    }
    const outlets: readonly { readonly identifier: string }[] = config.outlets;
    if (outlet !== undefined && !outlets.some((one) => one.identifier === outlet)) {
      refuse(outletPath, 'Is not an outlet of its node');
    }
    if (fallback && config.type === 'INPUT' && config.onTimeout !== 'continue') {
      refuse(`${path}/fallback`, 'Needs a node that continues when its time ends');
    }
  } else if (outlet !== undefined || fallback) {
    refuse(path, 'Only a condition and an input have outlets and a fallback');
  }
  return {
    source: source.identifier,
    target: target.identifier,
    ...(outlet !== undefined && { outlet }),
    fallback,
  };
}

export function readConnections(
  values: readonly unknown[],
  path: string,
  nodes: NodesByIdentifier,
): readonly Connection[] {
  const seen = new Set<string>();
  const add = (key: readonly unknown[], at: string, message: string) => {
    const text = JSON.stringify(key);
    if (seen.has(text)) refuse(at, message);
    seen.add(text);
  };
  return values.map((value, index) => {
    const at = childPath(path, index);
    const connection = readConnection(value, at, nodes);
    const { source, target, outlet = null, fallback } = connection;
    if (fallback) add([source], at, 'The node already has a fallback');
    add([source, target, outlet, fallback], at, 'Is already there');
    return connection;
  });
}

/**
 * The nodes that come before each one. It refuses a cycle at the connection that closes it, seen
 * from the triggers, and a node that no trigger reaches.
 */
export function readAncestors(
  nodes: NodesByIdentifier,
  connections: readonly Connection[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const open = new Set<string>();
  /** Each node before those it leads to, once it is turned around. */
  const finished: string[] = [];
  const done = new Set<string>();

  function visit(node: string): void {
    open.add(node);
    for (const [index, { source, target }] of connections.entries()) {
      if (source !== node || done.has(target)) continue;
      if (open.has(target)) refuse(childPath('/connections', index), 'Closes a cycle');
      visit(target);
    }
    open.delete(node);
    done.add(node);
    finished.push(node);
  }
  for (const { identifier, config } of nodes.values()) if (isTrigger(config)) visit(identifier);

  const lost = [...nodes.keys()].findIndex((identifier) => !done.has(identifier));
  if (lost !== -1) refuse(childPath('/nodes', lost), 'No trigger leads to it');

  const ancestors = new Map<string, ReadonlySet<string>>();
  for (const node of finished.reverse()) {
    const before = connections.filter(({ target }) => target === node).map(({ source }) => source);
    const all = before.flatMap((source) => [source, ...(ancestors.get(source) ?? [])]);
    ancestors.set(node, new Set(all));
  }
  return ancestors;
}
