/**
 * What the canvas draws of a definition (008 design D1). It checks only what it needs to draw: the
 * server is the one that says if the definition is good.
 */
import { asList, asObject, asText, type Json } from './json.js';

export interface GraphOutlet {
  readonly identifier: string;
  readonly title: string;
}

export interface GraphStep {
  readonly identifier: string;
  readonly title: string;
  readonly type: string;
  /** In `nodes`. */
  readonly index: number;
  readonly outlets: readonly GraphOutlet[];
  readonly hasFallback: boolean;
}

export interface GraphConnection {
  /** In `connections`. */
  readonly index: number;
  readonly source: string;
  readonly target: string;
  readonly outlet: string | null;
  readonly fallback: boolean;
}

export interface Graph {
  readonly steps: readonly GraphStep[];
  readonly connections: readonly GraphConnection[];
}

const titled = (value: unknown, identifier: string): string => asText(value)?.trim() || identifier;

function readOutlets(type: string, config: Json): readonly GraphOutlet[] {
  if (type !== 'CONDITION' && type !== 'INPUT') return [];
  const buttons = asList(asObject(config['userInputs'])?.['buttons']) ?? [];
  const labels = new Map(
    buttons.map((button) => [asObject(button)?.['identifier'], asObject(button)?.['label']]),
  );
  return (asList(config['outlets']) ?? []).flatMap((outlet) => {
    const identifier = asText(asObject(outlet)?.['identifier']);
    if (identifier === undefined) return [];
    const own = asObject(outlet)?.['title'];
    return [{ identifier, title: titled(own, titled(labels.get(identifier), identifier)) }];
  });
}

function readStep(value: unknown, index: number): GraphStep | undefined {
  const node = asObject(value);
  const config = asObject(node?.['config']);
  const identifier = asText(node?.['identifier']);
  const type = asText(config?.['type']);
  if (config === undefined || identifier === undefined || type === undefined) return undefined;
  return {
    identifier,
    title: titled(node?.['title'], identifier),
    type,
    index,
    outlets: readOutlets(type, config),
    hasFallback: type === 'CONDITION' || (type === 'INPUT' && config['onTimeout'] === 'continue'),
  };
}

function readConnection(value: unknown, index: number): GraphConnection | undefined {
  const connection = asObject(value);
  const source = asText(connection?.['sourceIdentifier']);
  const target = asText(connection?.['targetIdentifier']);
  if (source === undefined || target === undefined) return undefined;
  return {
    index,
    source,
    target,
    outlet: asText(connection?.['sourceOutletIdentifier']) ?? null,
    fallback: connection?.['fallback'] === true,
  };
}

/** All of them, or `undefined` when one cannot be read. */
function readAll<Item>(
  values: readonly unknown[] | undefined,
  read: (value: unknown, index: number) => Item | undefined,
): readonly Item[] | undefined {
  const items = values?.map(read).filter((item) => item !== undefined);
  return items?.length === values?.length ? items : undefined;
}

/** Undefined when it cannot be drawn. */
export function readGraph(definition: unknown): Graph | undefined {
  const whole = asObject(definition);
  const steps = readAll(asList(whole?.['nodes']), readStep);
  const written = whole?.['connections'];
  const connections = written === undefined ? [] : readAll(asList(written), readConnection);
  if (steps === undefined || connections === undefined) return undefined;
  const known = new Set(steps.map(({ identifier }) => identifier));
  if (known.size !== steps.length) return undefined;
  return {
    steps,
    connections: connections.filter(({ source, target }) => known.has(source) && known.has(target)),
  };
}

/** The steps in the order in which a run does them. Those of a cycle go at the end. */
export function inOrder({ steps, connections }: Graph): readonly GraphStep[] {
  const ordered = new Set<GraphStep>();
  const isReady = (step: GraphStep): boolean =>
    connections.every(
      ({ source, target }) =>
        target !== step.identifier || [...ordered].some(({ identifier }) => identifier === source),
    );
  for (let found = true; found;) {
    const next = steps.filter((step) => !ordered.has(step) && isReady(step));
    for (const step of next) ordered.add(step);
    found = next.length > 0;
  }
  return [...ordered, ...steps.filter((step) => !ordered.has(step))];
}
