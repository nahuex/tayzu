/** Reads the definition of a workflow, with the structure of Port's (006 design D2). */
import { setImmediate } from 'node:timers/promises';

import { parseSafeInput } from '@tayzu/catalog';
import { isIconName, isReadableText, limitExceeded, parseLabel } from '@tayzu/catalog/pipeline';

import { readAncestors, readConnections, type Connection } from './graph.js';
import { WORKFLOW_LIMITS } from './limits.js';
import {
  expressionsOfNode,
  IDENTIFIER_PATTERN,
  isTrigger,
  type NodeType,
  readEntityIdentifier,
  readNode,
  type SelfServeTriggerConfig,
  templatesOf,
  TRIGGER_TYPES,
  type WorkflowNode,
} from './nodes.js';
import {
  childPath,
  isStorable,
  readList,
  readMatch,
  readStructure,
  readText,
  refuse,
} from './read.js';
import type { ExpressionAt } from './template.js';

export type { Connection } from './graph.js';
export type * from './inputs.js';
export type * from './nodes.js';

/** The body of a webhook is five levels inside. */
const MAX_DEPTH = 32;
const DESCRIPTION_LENGTH = 2_000;
const ICON_LENGTH = 64;

/** `.outputs` as the first field, and the name after it when it is written. */
const OUTPUTS = /(?<![\w\])}"?])\.outputs\b(?:\.([A-Za-z_]\w*)|\.?\["([^"\\]*)"\])?/g;

export interface WorkflowDefinition {
  readonly identifier: string;
  readonly title: string;
  readonly description?: string;
  readonly icon?: string;
  readonly ownerTeam?: string;
  readonly nodes: readonly WorkflowNode[];
  readonly connections: readonly Connection[];
}

export interface NameAt {
  readonly name: string;
  readonly path: string;
}

export interface DefinitionNames {
  readonly blueprints: readonly NameAt[];
  readonly secrets: readonly NameAt[];
  readonly teams: readonly NameAt[];
}

/** What a list shows of a definition. */
export interface DefinitionSummary extends Pick<WorkflowDefinition, 'description' | 'icon'> {
  readonly triggerTypes: readonly NodeType[];
  readonly manualTriggers: readonly WorkflowNode<SelfServeTriggerConfig>[];
}

function isManual(node: WorkflowNode): node is WorkflowNode<SelfServeTriggerConfig> {
  return node.config.type === 'SELF_SERVE_TRIGGER';
}

/**
 * Of a definition that was checked when it was saved. A list has many, so this reads the forms and
 * no expression, which is what takes long.
 */
export function summaryOf(stored: unknown): DefinitionSummary {
  const { description, icon, nodes } = stored as {
    readonly description?: string;
    readonly icon?: string;
    readonly nodes: readonly { readonly config: { readonly type: NodeType } }[];
  };
  const triggers = nodes.filter(isTriggerDocument);
  return {
    ...(description !== undefined && { description }),
    ...(icon !== undefined && { icon }),
    triggerTypes: [...new Set(triggers.map(({ config }) => config.type))],
    manualTriggers: triggers
      .filter(({ config }) => config.type === 'SELF_SERVE_TRIGGER')
      .map((node) => readNode(parseSafeInput(node, { maxDepth: MAX_DEPTH }), ''))
      .filter(isManual),
  };
}

/**
 * Every row with its definition. A large one takes some 30 ms to read, and an organization can have
 * 100, so the others run between two.
 */
export async function* definitionsOf<Row extends { readonly definition: unknown }>(
  rows: Iterable<Row>,
): AsyncGenerator<readonly [Row, WorkflowDefinition]> {
  for (const row of rows) {
    await setImmediate();
    yield [row, parseDefinition(row.definition)];
  }
}

/** Checks the size before anything else, and rebuilds the input with safe keys. */
function readSafely(input: unknown): unknown {
  let text: string | undefined;
  try {
    text = JSON.stringify(input);
  } catch {
    // Too deep to write, or not JSON.
  }
  if (text === undefined) refuse('', 'Must be JSON');
  if (Buffer.byteLength(text) > WORKFLOW_LIMITS.bytes) {
    limitExceeded('workflow.maxBytes', 'The definition is too large');
  }
  if (!isStorable(text)) refuse('', 'Has a character that cannot be stored');
  return parseSafeInput(JSON.parse(text), { maxDepth: MAX_DEPTH });
}

function isTriggerDocument(node: unknown): boolean {
  const type = (node as { config?: { type?: unknown } | null } | null)?.config?.type;
  return (TRIGGER_TYPES as readonly unknown[]).includes(type);
}

/** Before the shape of anything, so that a very long list costs nothing. */
function assertCounts(nodes: readonly unknown[], connections: readonly unknown[]): void {
  if (nodes.length > WORKFLOW_LIMITS.nodes) {
    limitExceeded('workflow.maxNodes', 'The workflow has too many nodes');
  }
  if (connections.length > WORKFLOW_LIMITS.connections) {
    limitExceeded('workflow.maxConnections', 'The workflow has too many connections');
  }
  if (nodes.filter(isTriggerDocument).length > WORKFLOW_LIMITS.triggers) {
    limitExceeded('workflow.maxTriggers', 'The workflow has too many triggers');
  }
}

function readDescription(value: unknown): string {
  const text = readText(value, '/description');
  if (text.length > DESCRIPTION_LENGTH || (text !== '' && !isReadableText(text))) {
    refuse('/description', `Must be a readable text of at most ${String(DESCRIPTION_LENGTH)}`);
  }
  return text;
}

function readIcon(value: unknown): string {
  if (!isIconName(value, ICON_LENGTH)) refuse('/icon', 'Is not the name of an icon');
  return value;
}

/** A node names only the trigger, or nodes that come before it. */
function assertOutputs(node: WorkflowNode, ancestors: ReadonlySet<string>): void {
  for (const { path, code } of expressionsOfNode(node)) {
    for (const [, field, quoted] of code.matchAll(OUTPUTS)) {
      if (isTrigger(node.config)) refuse(path, 'A trigger has no output before it');
      const name = field ?? quoted;
      if (name !== undefined && name !== 'trigger' && !ancestors.has(name)) {
        refuse(path, 'Uses the output of a node that does not come before');
      }
    }
  }
}

/** Throws a `CatalogError` with one issue at the first part that is refused. It does not run jq. */
export function parseDefinition(input: unknown): WorkflowDefinition {
  const document = readStructure(readSafely(input), '', [
    'identifier',
    'title',
    'description',
    'icon',
    'ownerTeam',
    'nodes',
    'connections',
  ]);
  const nodeDocuments = readList(document.nodes, '/nodes');
  const connectionDocuments = readList(document.connections, '/connections');
  assertCounts(nodeDocuments, connectionDocuments);

  const identifier = readMatch(document.identifier, '/identifier', IDENTIFIER_PATTERN);
  const title = parseLabel(document.title, '/title', WORKFLOW_LIMITS.titleLength);
  const { description, icon, ownerTeam } = document;

  const nodes = new Map<string, WorkflowNode>();
  for (const [index, value] of nodeDocuments.entries()) {
    const path = childPath('/nodes', index);
    const node = readNode(value, path);
    if (nodes.has(node.identifier)) refuse(`${path}/identifier`, 'Is already the name of a node');
    nodes.set(node.identifier, node);
  }
  if (![...nodes.values()].some(({ config }) => isTrigger(config))) {
    refuse('/nodes', 'Must have at least one trigger');
  }
  const connections = readConnections(connectionDocuments, '/connections', nodes);
  const ancestors = readAncestors(nodes, connections);

  const definition: WorkflowDefinition = {
    identifier,
    title,
    ...(description !== undefined && { description: readDescription(description) }),
    ...(icon !== undefined && { icon: readIcon(icon) }),
    ...(ownerTeam !== undefined && {
      ownerTeam: readEntityIdentifier(ownerTeam, '/ownerTeam'),
    }),
    nodes: [...nodes.values()],
    connections,
  };
  if (expressionsOf(definition).length > WORKFLOW_LIMITS.expressions) {
    limitExceeded('workflow.maxExpressions', 'The workflow has too many expressions');
  }
  for (const node of definition.nodes) {
    assertOutputs(node, ancestors.get(node.identifier) ?? new Set());
  }
  return definition;
}

/** Every jq of the workflow, in the order of its nodes. */
export function expressionsOf({ nodes }: WorkflowDefinition): readonly ExpressionAt[] {
  return nodes.flatMap(expressionsOfNode);
}

function blueprintsOf({ config }: WorkflowNode, path: string): readonly NameAt[] {
  if (config.type === 'EVENT_TRIGGER') {
    const name = config.event.blueprintIdentifier;
    return [{ name, path: `${path}/event/blueprintIdentifier` }];
  }
  if (config.type === 'UPSERT_ENTITY') {
    return [{ name: config.blueprintIdentifier, path: `${path}/blueprintIdentifier` }];
  }
  if (config.type !== 'SELF_SERVE_TRIGGER') return [];
  const inputs = Object.entries(config.userInputs?.properties ?? {});
  return inputs.flatMap(([input, { definition, reference }]) => {
    if (reference?.type !== 'entity') return [];
    const at = childPath(`${path}/userInputs/properties`, input);
    const inside = definition.type === 'array' ? '/items/blueprint' : '/blueprint';
    return [{ name: reference.blueprint, path: `${at}${inside}` }];
  });
}

/** What the definition names, for the service to check that it exists. */
export function namesOf({ nodes, ownerTeam }: WorkflowDefinition): DefinitionNames {
  const at = (index: number) => `/nodes/${String(index)}/config`;
  return {
    blueprints: nodes.flatMap((node, index) => blueprintsOf(node, at(index))),
    secrets: nodes
      .flatMap(templatesOf)
      .flatMap(({ path, parts }) =>
        parts.flatMap((part) => (part.type === 'secret' ? [{ name: part.name, path }] : [])),
      ),
    teams: [
      ...(ownerTeam === undefined ? [] : [{ name: ownerTeam, path: '/ownerTeam' }]),
      ...nodes.flatMap(({ config }, index) =>
        config.type === 'SELF_SERVE_TRIGGER'
          ? config.permissions.teams.map((name, position) => ({
              name,
              path: `${at(index)}/permissions/teams/${String(position)}`,
            }))
          : [],
      ),
    ],
  };
}
