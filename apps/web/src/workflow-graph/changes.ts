/**
 * What can be done on the canvas, as small changes of the definition (008 design D1). None of them
 * touches what it is not about: what the canvas does not know stays as it was.
 */
import { type GraphStep, readGraph } from './graph.js';
import { asList, asObject, asText, type Json } from './json.js';

export type Definition = Json;

/** As the server has them, which says no to more. */
export const MAX_STEPS = 50;
export const MAX_CONNECTIONS = 100;
const MAX_IDENTIFIER = 60;
/** What the expressions call the one that started the run. */
const RESERVED = 'trigger';

export const TRIGGERS = [
  'SELF_SERVE_TRIGGER',
  'EVENT_TRIGGER',
  'SCHEDULE_TRIGGER',
  'WORKFLOW_TRIGGER',
  'WORKFLOW_RUN_CONCLUDED_TRIGGER',
] as const;
export const ACTIONS = [
  'WEBHOOK',
  'UPSERT_ENTITY',
  'CONDITION',
  'INPUT',
  'EXECUTE_WORKFLOW',
] as const;
export type StepType = (typeof TRIGGERS)[number] | (typeof ACTIONS)[number];

export const isTriggerType = (type: string): boolean =>
  (TRIGGERS as readonly string[]).includes(type);

/** Which way of a condition or of an approval. The others have only one. */
export type Outlet = { readonly outlet: string } | { readonly fallback: true } | undefined;

export interface Link {
  readonly source: string;
  readonly target: string;
  readonly by?: Outlet;
}

/** What a new step is called where it needs a name. */
export interface NewNames {
  readonly yes: string;
  readonly approve: string;
  readonly reject: string;
}

const nodesOf = (definition: Definition): readonly unknown[] => asList(definition['nodes']) ?? [];
const connectionsOf = (definition: Definition): readonly unknown[] =>
  asList(definition['connections']) ?? [];
const identifierOf = (node: unknown): string | undefined => asText(asObject(node)?.['identifier']);

/** `object` without `name`. */
function without(object: Json, name: string): Json {
  return Object.fromEntries(Object.entries(object).filter(([key]) => key !== name));
}

function changeNode(
  definition: Definition,
  identifier: string,
  change: (node: Json) => Json,
): Definition {
  const nodes = nodesOf(definition);
  const index = nodes.findIndex((node) => identifierOf(node) === identifier);
  const node = asObject(nodes[index]);
  if (node === undefined) return definition;
  const changed = change(node);
  return changed === node ? definition : { ...definition, nodes: nodes.with(index, changed) };
}

// ---------------------------------------------------------------------------
// The steps
// ---------------------------------------------------------------------------

function newIdentifier(title: string, taken: ReadonlySet<string>): string {
  const name =
    title
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-/, '')
      // The server refuses one that starts with a digit.
      .replace(/^(?=[0-9])/, 'step-')
      .slice(0, MAX_IDENTIFIER)
      .replace(/-$/, '') || 'step';
  if (!taken.has(name)) return name;
  let count = 2;
  while (taken.has(`${name}-${String(count)}`)) count += 1;
  return `${name}-${String(count)}`;
}

/** What the type always needs, so that the step can be drawn and filled in. */
function newConfig(type: StepType, names: NewNames): Json {
  switch (type) {
    case 'SELF_SERVE_TRIGGER':
      return { type, published: true };
    case 'CONDITION':
      return { type, outlets: [{ identifier: 'yes', title: names.yes, expression: 'true' }] };
    case 'INPUT': {
      const buttons = (['approve', 'reject'] as const).map((identifier) => ({
        identifier,
        label: names[identifier],
      }));
      return {
        type,
        userInputs: { buttons },
        outlets: buttons.map(({ identifier }) => ({
          evaluationMethod: 'button',
          identifier,
          numOfResponders: 1,
        })),
      };
    }
    default:
      return { type };
  }
}

export function addStep(
  definition: Definition,
  step: {
    readonly type: StepType;
    readonly title: string;
    readonly names: NewNames;
    /** The one that it follows. */
    readonly after?: { readonly step: string; readonly by?: Outlet } | undefined;
  },
): { readonly definition: Definition; readonly identifier: string } | undefined {
  const graph = readGraph(definition);
  if (graph === undefined || graph.steps.length >= MAX_STEPS) return undefined;
  const { type, title, names, after } = step;
  const identifier = newIdentifier(
    title,
    new Set([RESERVED, ...graph.steps.map((one) => one.identifier)]),
  );
  const node = { identifier, title, config: newConfig(type, names) };
  const added = { ...definition, nodes: [...nodesOf(definition), node] };
  return {
    identifier,
    definition: after
      ? connect(added, { source: after.step, target: identifier, by: after.by })
      : added,
  };
}

/** And its connections. */
export function deleteStep(definition: Definition, identifier: string): Definition {
  const nodes = nodesOf(definition);
  const left = nodes.filter((node) => identifierOf(node) !== identifier);
  if (left.length === nodes.length) return definition;
  const connections = connectionsOf(definition);
  const kept = connections.filter((connection) => {
    const { sourceIdentifier, targetIdentifier } = asObject(connection) ?? {};
    return sourceIdentifier !== identifier && targetIdentifier !== identifier;
  });
  return {
    ...definition,
    nodes: left,
    ...(kept.length < connections.length && { connections: kept }),
  };
}

/** Its identifier stays: other steps name it. */
export function renameStep(definition: Definition, identifier: string, title: string): Definition {
  return changeNode(definition, identifier, (node) => {
    if (title.trim() === '') return Object.hasOwn(node, 'title') ? without(node, 'title') : node;
    return node['title'] === title ? node : { ...node, title };
  });
}

// ---------------------------------------------------------------------------
// The connections
// ---------------------------------------------------------------------------

export type ConnectRefusal =
  'missing' | 'trigger' | 'itself' | 'outlet' | 'repeated' | 'fallback' | 'cycle' | 'tooMany';

function hasOutlet({ outlets, hasFallback }: GraphStep, by: Outlet): boolean {
  // One with outlets that nobody wrote yet has none to follow.
  if (by === undefined) return outlets.length === 0 && !hasFallback;
  if ('fallback' in by) return hasFallback;
  return outlets.some(({ identifier }) => identifier === by.outlet);
}

/** Why it cannot be connected. */
export function connectRefusal(definition: Definition, link: Link): ConnectRefusal | undefined {
  const graph = readGraph(definition);
  const source = graph?.steps.find(({ identifier }) => identifier === link.source);
  const target = graph?.steps.find(({ identifier }) => identifier === link.target);
  if (graph === undefined || source === undefined || target === undefined) return 'missing';
  if (isTriggerType(target.type)) return 'trigger';
  if (source === target) return 'itself';
  if (!hasOutlet(source, link.by)) return 'outlet';

  const outlet = link.by && 'outlet' in link.by ? link.by.outlet : null;
  const isFallback = link.by !== undefined && 'fallback' in link.by;
  const own = graph.connections.filter((one) => one.source === link.source);
  const isThere = own.some(
    (one) => one.target === link.target && one.outlet === outlet && one.fallback === isFallback,
  );
  if (isThere) return 'repeated';
  if (isFallback && own.some(({ fallback }) => fallback)) return 'fallback';
  if (leadsTo(graph.connections, link.target, link.source)) return 'cycle';
  return connectionsOf(definition).length >= MAX_CONNECTIONS ? 'tooMany' : undefined;
}

function leadsTo(
  connections: readonly { readonly source: string; readonly target: string }[],
  from: string,
  to: string,
): boolean {
  const seen = new Set([from]);
  // A set gives also what is added while it is read.
  for (const step of seen) {
    for (const { source, target } of connections) if (source === step) seen.add(target);
  }
  return seen.has(to);
}

/** The same definition when it is refused. */
export function connect(definition: Definition, link: Link): Definition {
  if (connectRefusal(definition, link) !== undefined) return definition;
  const { source, target, by } = link;
  const connection = {
    sourceIdentifier: source,
    targetIdentifier: target,
    ...(by && ('outlet' in by ? { sourceOutletIdentifier: by.outlet } : { fallback: true })),
  };
  return { ...definition, connections: [...connectionsOf(definition), connection] };
}

/** `index`: in `connections`. */
export function disconnect(definition: Definition, index: number): Definition {
  const connections = connectionsOf(definition);
  if (!Object.hasOwn(connections, index)) return definition;
  return { ...definition, connections: connections.filter((_, at) => at !== index) };
}

// ---------------------------------------------------------------------------
// The fields
// ---------------------------------------------------------------------------

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

/** One that is not in the list stays out of it. */
function setInList(
  list: readonly unknown[],
  [index, ...rest]: readonly string[],
  value: unknown,
): readonly unknown[] {
  const at = Number(index);
  if (!Object.hasOwn(list, at)) return list;
  const item = asObject(list[at]);
  if (rest.length > 0 && item === undefined) return list;
  const changed = rest.length === 0 ? value : setAt(item ?? {}, rest, value);
  return changed === list[at] ? list : list.with(at, changed);
}

function setAt(object: Json, path: readonly string[], value: unknown): Json {
  const [name, ...rest] = path;
  if (name === undefined) return object;
  const list = asList(object[name]);
  if (rest.length > 0 && list !== undefined) {
    const changed = setInList(list, rest, value);
    return changed === list ? object : { ...object, [name]: changed };
  }
  if (rest.length > 0) {
    const inner = asObject(object[name]);
    const changed = setAt(inner ?? {}, rest, value);
    // To delete something that is not there makes nothing.
    if (changed === inner || (inner === undefined && value === undefined)) return object;
    return { ...object, [name]: changed };
  }
  if (value === undefined) return Object.hasOwn(object, name) ? without(object, name) : object;
  return object[name] === value ? object : { ...object, [name]: value };
}

/** The only event that can name a property (060 design D3). */
export const TIMER_EVENT = 'TIMER_PROPERTY_EXPIRED';

/** With another event, a definition with a property is refused. */
function withoutProperty(node: Json): Json {
  const event = asObject(asObject(node['config'])?.['event']);
  return event === undefined || event['type'] === TIMER_EVENT
    ? node
    : setAt(node, ['config', 'event', 'propertyIdentifier'], undefined);
}

/** `path`: in the node. `undefined` deletes the field. */
export function setField(
  definition: Definition,
  identifier: string,
  path: readonly string[],
  value: unknown,
): Definition {
  if (path.some((name) => UNSAFE.has(name))) return definition;
  const isEventType = path.join('/') === 'config/event/type';
  return changeNode(definition, identifier, (node) => {
    const changed = setAt(node, path, value);
    return isEventType ? withoutProperty(changed) : changed;
  });
}

/** `path`: inside `config`. */
export function setConfig(
  definition: Definition,
  identifier: string,
  path: readonly string[],
  value: unknown,
): Definition {
  return setField(definition, identifier, ['config', ...path], value);
}

/** A field of the workflow itself. An empty one is deleted. */
export function setText(
  definition: Definition,
  name: 'identifier' | 'title' | 'description',
  text: string,
): Definition {
  return setAt(definition, [name], text === '' ? undefined : text);
}

function textsIn(value: unknown): readonly string[] {
  if (typeof value === 'string') return [value];
  if (typeof value !== 'object' || value === null) return [];
  return Object.values(value).flatMap(textsIn);
}

/** The other steps with an expression that reads what this one gave. */
export function stepsThatName(definition: Definition, identifier: string): readonly string[] {
  const name = identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`\\.outputs(?:\\.${name}(?![A-Za-z0-9_-])|\\.?\\["${name}"\\])`);
  return nodesOf(definition).flatMap((value) => {
    const node = asObject(value);
    const other = identifierOf(node);
    if (node === undefined || other === undefined || other === identifier) return [];
    const texts = textsIn([node['config'], node['variables']]);
    return texts.some((text) => pattern.test(text)) ? [other] : [];
  });
}
