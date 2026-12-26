/** The inputs of a manual trigger (006 design D5): the types of the catalog, and three references. */
import {
  limitExceeded,
  parseBlueprintIdentifier,
  parsePropertyDefinition,
  parsePropertyIdentifier,
  type PropertyDefinition,
} from '@tayzu/catalog/pipeline';

import { WORKFLOW_LIMITS } from './limits.js';
import {
  childPath,
  mapNamed,
  readList,
  readObject,
  readStructure,
  readText,
  refuse,
} from './read.js';

/** What a text names: an entity of a blueprint, a person or a team. */
export type InputReference =
  | { readonly type: 'entity'; readonly blueprint: string }
  | { readonly type: 'user' }
  | { readonly type: 'team' };

export interface UserInput {
  /** As a property of the catalog, with no `format` when it is a reference. */
  readonly definition: PropertyDefinition;
  readonly description?: string;
  /** Of the text, or of each one of the list. */
  readonly reference?: InputReference;
}

export interface UserInputs {
  readonly properties: Readonly<Record<string, UserInput>>;
  readonly required: readonly string[];
  /** Every input, first those that the definition put in order, and then by identifier. */
  readonly order: readonly string[];
}

/** Takes out of `value` the format that the catalog does not know. */
function splitReference(
  value: unknown,
  path: string,
): { readonly rest: unknown; readonly reference?: InputReference } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { rest: value };
  const { format, blueprint, ...others } = value as Record<string, unknown>;
  if (others['type'] !== 'string') return { rest: value };
  if (format === 'entity') {
    const at = childPath(path, 'blueprint');
    const reference = { type: format, blueprint: parseBlueprintIdentifier(blueprint, at) } as const;
    return { rest: others, reference };
  }
  if (format === 'user' || format === 'team') {
    if (blueprint !== undefined) refuse(childPath(path, 'blueprint'), 'Is not supported');
    return { rest: others, reference: { type: format } };
  }
  return { rest: value };
}

function readInput(value: unknown, path: string, name: string): UserInput {
  parsePropertyIdentifier(name, path);
  const { description, title = name, ...property } = readObject(value, path);
  const whole = splitReference(property, path);
  const items = splitReference(property['items'], childPath(path, 'items'));
  const reference = whole.reference ?? items.reference;
  const definition = parsePropertyDefinition(
    {
      ...(whole.rest as Record<string, unknown>),
      // Port writes one text. The catalog has one for each language.
      title: typeof title === 'string' ? { en: title } : title,
      ...('items' in property && { items: items.rest }),
    },
    path,
  );
  return {
    definition,
    ...(description !== undefined && {
      description: readText(description, childPath(path, 'description')),
    }),
    ...(reference !== undefined && { reference }),
  };
}

/** Names of inputs that exist. */
function readNames(
  value: unknown,
  path: string,
  properties: Readonly<Record<string, UserInput>>,
): readonly string[] {
  if (value === undefined) return [];
  const names = readList(value, path).map((item, index) => {
    const at = childPath(path, index);
    const name = readText(item, at);
    if (!Object.hasOwn(properties, name)) refuse(at, 'Is not an input');
    return name;
  });
  return [...new Set(names)];
}

export function readUserInputs(value: unknown, path: string): UserInputs {
  const structure = readStructure(value, path, ['properties', 'required', 'order']);
  const at = childPath(path, 'properties');
  const count = Object.keys(readObject(structure.properties, at)).length;
  if (count > WORKFLOW_LIMITS.inputs) {
    limitExceeded('workflow.maxInputs', 'A trigger has too many inputs');
  }
  const properties = mapNamed(structure.properties, at, readInput);
  const first = readNames(structure.order, childPath(path, 'order'), properties);
  return {
    properties,
    required: readNames(structure.required, childPath(path, 'required'), properties),
    order: [...new Set([...first, ...Object.keys(properties).sort()])],
  };
}
