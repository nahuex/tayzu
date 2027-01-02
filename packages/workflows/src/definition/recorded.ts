/**
 * A definition as the audit log has it (015 design D3). What somebody wrote by hand in a webhook can
 * be a token, so it is hidden, and the log says only that it changed. The names of its secrets stay.
 */
import { isDeepStrictEqual } from 'node:util';

import { writtenHost } from './nodes.js';
import { parseTemplate } from './template.js';

interface Hidden {
  readonly hidden: true;
  readonly host?: string;
  readonly secrets?: readonly string[];
  readonly changed?: true;
}

type Structure = Readonly<Record<string, unknown>>;

/** Nothing to compare with, which is not the same as a value that was not there. */
const NOTHING = Symbol('nothing');

const isStructure = (value: unknown): value is Structure =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const fieldOf = (value: unknown, name: string): unknown =>
  isStructure(value) && Object.hasOwn(value, name) ? value[name] : undefined;

/** None for a text that a later version would refuse: the record is written all the same. */
function secretsOf(value: unknown): readonly string[] {
  if (typeof value !== 'string') return [];
  try {
    const names = parseTemplate(value, '').parts.flatMap((part) =>
      part.type === 'secret' ? [part.name] : [],
    );
    return [...new Set(names)].sort();
  } catch {
    return [];
  }
}

function hide(value: unknown, before: unknown): Hidden {
  const secrets = secretsOf(value);
  return {
    hidden: true,
    ...(secrets.length > 0 && { secrets }),
    ...(before !== NOTHING && !isDeepStrictEqual(value, before) && { changed: true as const }),
  };
}

function hideAddress(value: unknown, before: unknown): Hidden {
  const host = typeof value === 'string' ? writtenHost(value) : undefined;
  return { ...hide(value, before), ...(host !== undefined && { host }) };
}

/** Every value, with the names and the lists that hold them as they are. */
function hideLeaves(value: unknown, before: unknown): unknown {
  const old = (key: string | number): unknown => {
    if (before === NOTHING) return NOTHING;
    if (typeof key === 'string') return fieldOf(before, key);
    return Array.isArray(before) ? (before as readonly unknown[])[key] : undefined;
  };
  if (Array.isArray(value)) return value.map((item, index) => hideLeaves(item, old(index)));
  if (!isStructure(value)) return hide(value, before);
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [name, hideLeaves(item, old(name))]),
  );
}

const isWebhook = (node: unknown): boolean =>
  fieldOf(fieldOf(node, 'config'), 'type') === 'WEBHOOK';

function hideWebhook(node: Structure, before: unknown): Structure {
  const config = node.config as Structure;
  const old = (from: string, name: string): unknown => {
    if (before === NOTHING) return NOTHING;
    return fieldOf(from === 'config' ? fieldOf(before, 'config') : before, name);
  };
  const hidden = ['headers', 'body', 'links'].filter((name) => Object.hasOwn(config, name));
  return {
    ...node,
    config: {
      ...config,
      url: hideAddress(config.url, old('config', 'url')),
      ...Object.fromEntries(
        hidden.map((name) => [name, hideLeaves(config[name], old('config', name))]),
      ),
    },
    ...(Object.hasOwn(node, 'variables') && {
      variables: hideLeaves(node.variables, old('node', 'variables')),
    }),
  };
}

function nodesOf(definition: unknown): readonly unknown[] {
  const nodes = fieldOf(definition, 'nodes');
  return Array.isArray(nodes) ? nodes : [];
}

/**
 * The webhook that each one of `definition` was. One that is not there any more can have another
 * identifier now, and then the log cannot be silent about its values: it is the one in the same
 * place, and with none there, every value is another one.
 */
function webhookBefore(
  definition: unknown,
  previous: unknown,
): (node: Structure, index: number) => unknown {
  const nodes = nodesOf(previous);
  const before = new Map(
    nodes.filter(isWebhook).map((node) => [fieldOf(node, 'identifier'), node]),
  );
  const kept = new Set(nodesOf(definition).map((node) => fieldOf(node, 'identifier')));
  const gone = new Set(
    [...before].filter(([identifier]) => !kept.has(identifier)).map(([, node]) => node),
  );
  return (node, index) => {
    const same = before.get(node.identifier);
    if (same !== undefined) return same;
    if (gone.size === 0) return NOTHING;
    return gone.has(nodes[index]) ? nodes[index] : undefined;
  };
}

/** `definition` as it was sent. With `previous`, each hidden value says whether it is another one. */
export function toRecorded(definition: unknown, previous?: unknown): object {
  const beforeOf = webhookBefore(definition, previous);
  return {
    ...(definition as object),
    nodes: nodesOf(definition).map((node, index) =>
      isStructure(node) && isWebhook(node) ? hideWebhook(node, beforeOf(node, index)) : node,
    ),
  };
}
