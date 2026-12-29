/** The inputs of a manual trigger (006 design D5): the types of the catalog, and three references. */
import {
  limitExceeded,
  parseBlueprintIdentifier,
  parsePropertyDefinition,
  parsePropertyIdentifier,
  type PropertyDefinition,
} from '@tayzu/catalog/pipeline';

import {
  assertSeen,
  type Dataset,
  type DatasetSort,
  FORM_LIMITS,
  type FormRule,
  type FormStep,
  isQuery,
  readDataset,
  readQuery,
  readRules,
  readSort,
  readSteps,
  readSwitch,
  type Switch,
  SWITCHES,
} from './form.js';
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
import type { ExpressionAt } from './template.js';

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
  readonly visible?: Switch;
  readonly disabled?: Switch;
  readonly readOnly?: Switch;
  /** In place of the one of `definition`. */
  readonly computedDefault?: ExpressionAt;
  /** As Port has it. The order already says it (010 design D3). */
  readonly dependsOn?: readonly string[];
  /** Of a reference to entities: the ones that can be chosen. */
  readonly dataset?: Dataset;
  readonly sort?: DatasetSort;
}

export interface UserInputs {
  readonly properties: Readonly<Record<string, UserInput>>;
  readonly required: readonly string[];
  /** Every input, first those that the definition put in order, and then by identifier. */
  readonly order: readonly string[];
  readonly validations?: readonly FormRule[];
  /** Then `order` is the one of the pages, and the rules are in them. */
  readonly steps?: readonly FormStep[];
}

export interface ReadInputsOptions {
  /**
   * Whether the form can answer to what is written. One that nothing evaluates again must not
   * have it, or it would be accepted and not applied (010 design D2).
   */
  readonly isLive: boolean;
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

type LiveParts = Omit<UserInput, 'definition' | 'description' | 'reference'>;

/** Takes out of `property` what only a form that answers has. */
function splitLive(
  property: Readonly<Record<string, unknown>>,
  path: string,
): { readonly rest: Readonly<Record<string, unknown>>; readonly live: LiveParts } {
  const { visible, disabled, readOnly, dependsOn, dataset, sort, ...rest } = property;
  const written = { visible, disabled, readOnly };
  const switches = SWITCHES.flatMap((key) =>
    written[key] === undefined ? [] : [[key, readSwitch(written[key], childPath(path, key))]],
  );
  const live: LiveParts = {
    ...(Object.fromEntries(switches) as Pick<LiveParts, (typeof SWITCHES)[number]>),
    ...(dependsOn !== undefined && {
      dependsOn: readList(dependsOn, `${path}/dependsOn`).map((name, index) =>
        readText(name, `${path}/dependsOn/${String(index)}`),
      ),
    }),
    ...(dataset !== undefined && { dataset: readDataset(dataset, `${path}/dataset`) }),
    ...(sort !== undefined && { sort: readSort(sort, `${path}/sort`) }),
  };
  if (!isQuery(rest['default'])) return { rest, live };
  const { default: query, ...others } = rest;
  return { rest: others, live: { ...live, computedDefault: readQuery(query, `${path}/default`) } };
}

/** What only an entity has: something that ends, or that is read as a page (060 design D8). */
function refuseEntityFormats(property: Readonly<Record<string, unknown>>, path: string): void {
  const { format, spec } = property;
  if (format === 'timer' || format === 'labeled-url') {
    refuse(childPath(path, 'format'), 'Is only for the properties of an entity');
  }
  if (spec !== undefined)
    refuse(childPath(path, 'spec'), 'Is only for the properties of an entity');
}

function readInput(
  value: unknown,
  path: string,
  name: string,
  { isLive }: ReadInputsOptions,
): UserInput {
  parsePropertyIdentifier(name, path);
  const { description, title = name, ...written } = readObject(value, path);
  const { rest: property, live } = isLive ? splitLive(written, path) : { rest: written, live: {} };
  refuseEntityFormats(property, path);
  const whole = splitReference(property, path);
  const items = splitReference(property['items'], childPath(path, 'items'));
  const reference = whole.reference ?? items.reference;
  if (reference?.type !== 'entity') {
    const lost = (['dataset', 'sort'] as const).find((key) => live[key] !== undefined);
    if (lost !== undefined) refuse(childPath(path, lost), 'Is only for a list of entities');
  }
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
    ...live,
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

const isExpression = (value: Switch | undefined): value is ExpressionAt =>
  typeof value === 'object';

/** Every jq of one field. */
export function expressionsOfInput(input: UserInput): readonly ExpressionAt[] {
  const { computedDefault, dataset } = input;
  return [
    ...SWITCHES.map((key) => input[key]).filter(isExpression),
    ...(computedDefault === undefined ? [] : [computedDefault]),
    ...(dataset?.computed.map(({ expression }) => expression) ?? []),
  ];
}

const constraintsOf = (rules: readonly FormRule[] = []) =>
  rules.map(({ constraint }) => constraint);

/** Every jq of a form. */
export function expressionsOfInputs(inputs: UserInputs | undefined): readonly ExpressionAt[] {
  if (inputs === undefined) return [];
  return [
    ...Object.values(inputs.properties).flatMap(expressionsOfInput),
    ...constraintsOf(inputs.validations),
    ...(inputs.steps ?? []).flatMap(({ validations }) => constraintsOf(validations)),
  ];
}

/** Whether it has something that is only known when it is worked out. */
export function isLiveForm(inputs: UserInputs | undefined): inputs is UserInputs {
  if (inputs === undefined) return false;
  const { properties, validations, steps = [] } = inputs;
  return (
    [validations, ...steps.map((step) => step.validations)].some((rules) => rules?.length) ||
    Object.values(properties).some(
      (input) =>
        input.computedDefault !== undefined ||
        input.dataset !== undefined ||
        SWITCHES.some((key) => input[key] !== undefined),
    )
  );
}

/** A field sees the ones before it. A rule, those of its page too (010 design D3). */
function assertOrder({ properties, order, validations, steps }: UserInputs, path: string): void {
  const seen = new Set<string>();
  for (const { order: names, validations: rules } of steps ?? [{ order, validations }]) {
    for (const name of names) {
      const input = properties[name];
      if (input === undefined) continue;
      for (const expression of expressionsOfInput(input)) assertSeen(expression, seen);
      const lost = input.dependsOn?.findIndex((other) => !seen.has(other)) ?? -1;
      if (lost !== -1) {
        const at = childPath(childPath(path, 'properties'), name);
        refuse(`${at}/dependsOn/${String(lost)}`, 'Is not a field that comes before');
      }
      seen.add(name);
    }
    for (const constraint of constraintsOf(rules)) assertSeen(constraint, seen);
  }
}

function readOrder(
  document: Partial<Record<'order' | 'validations' | 'steps', unknown>>,
  path: string,
  properties: Readonly<Record<string, UserInput>>,
): Pick<UserInputs, 'order' | 'validations' | 'steps'> {
  const { order, validations, steps: pages } = document;
  if (pages === undefined) {
    const first = readNames(order, childPath(path, 'order'), properties);
    return {
      order: [...new Set([...first, ...Object.keys(properties).sort()])],
      ...(validations !== undefined && {
        validations: readRules(validations, childPath(path, 'validations')),
      }),
    };
  }
  for (const key of ['order', 'validations'] as const) {
    if (document[key] !== undefined) refuse(childPath(path, key), 'Goes in each page');
  }
  const steps = readSteps(pages, childPath(path, 'steps'), properties);
  const all = steps.flatMap((step) => step.order);
  const lost = Object.keys(properties).find((name) => !all.includes(name));
  if (lost !== undefined) refuse(childPath(`${path}/properties`, lost), 'Is not in a page');
  return { order: all, steps };
}

export function readUserInputs(
  value: unknown,
  path: string,
  options: ReadInputsOptions = { isLive: false },
): UserInputs {
  const structure: Partial<
    Record<'properties' | 'required' | 'order' | 'validations' | 'steps', unknown>
  > = readStructure(value, path, [
    'properties',
    'required',
    'order',
    ...(options.isLive ? (['validations', 'steps'] as const) : []),
  ]);
  const at = childPath(path, 'properties');
  const count = Object.keys(readObject(structure.properties, at)).length;
  if (count > WORKFLOW_LIMITS.inputs) {
    limitExceeded('workflow.maxInputs', 'A trigger has too many inputs');
  }
  const properties = mapNamed(structure.properties, at, (input, inside, name) =>
    readInput(input, inside, name, options),
  );
  const inputs: UserInputs = {
    properties,
    required: readNames(structure.required, childPath(path, 'required'), properties),
    ...readOrder(structure, path, properties),
  };
  if (expressionsOfInputs(inputs).length > FORM_LIMITS.expressions) {
    limitExceeded('workflow.maxFormExpressions', 'A form has too many expressions');
  }
  assertOrder(inputs, path);
  return inputs;
}
