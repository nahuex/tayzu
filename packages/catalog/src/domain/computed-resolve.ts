/**
 * What the properties that Tayzu works out point at, in the blueprints as they are now (011 design D2,
 * D5). Pure: the values come from `persistence/computed-sql.ts`, and those of a calculation from jq.
 *
 * Nothing here can need itself: a mirror reads an aggregation or a calculation, an aggregation only
 * reads calculations, and what a calculation gave is stored.
 */
import { createHash } from 'node:crypto';

import { canonicalize } from './canonical.js';
import {
  type AggregationDefinition,
  type CalculationDefinition,
  type CalculationSpec,
  type ComputedDefinitions,
  computedNames,
  type MirrorDefinition,
  namedInputs,
  splitPath,
  usesTime,
} from './computed-definition.js';
import { invalidField } from './customization-document.js';
import { isCatalogError, withIssuePaths } from './errors.js';
import { ownValue } from './filter-checks.js';
import { findField } from './filter-operators.js';
import { resolveFilter } from './filter-resolve.js';
import type { FilterBlueprint, ResolvedField, ResolvedGroup } from './filter-types.js';
import { TEAM_BLUEPRINT_IDENTIFIER } from './identifiers.js';
import {
  type EnumColors,
  isPage,
  isTimer,
  type PropertyDefinition,
  type StringFormat,
} from './property-schema.js';
import { refuseCaller } from './scorecard.js';

export interface ComputedBlueprint {
  readonly identifier: string;
  readonly schema: { readonly properties: Readonly<Record<string, PropertyDefinition>> };
  readonly statusSchema?:
    { readonly properties: Readonly<Record<string, PropertyDefinition>> } | undefined;
  readonly relations: Readonly<Record<string, { readonly target: string; readonly many: boolean }>>;
  readonly computed?: ComputedDefinitions | undefined;
}

export type FindBlueprint = (identifier: string) => ComputedBlueprint | undefined;

interface PlainType {
  type: 'string' | 'number' | 'integer' | 'boolean';
  format?: StringFormat;
  enumColors?: EnumColors;
}

/** What a reader needs to know of a value, as in the definition of a property. */
export type ComputedType = PlainType | { type: 'object' } | { type: 'array'; items: PlainType };

interface Resolved {
  readonly name: string;
  /** The one that has it. */
  readonly blueprint: string;
  readonly property: ComputedType;
  /** It was worked out with entities that its reader may not see (D5). */
  readonly restricted: boolean;
  /** A hash of its definition, and of those that it reads. */
  readonly basis: string;
}

export interface ComputedMirror extends Resolved {
  readonly kind: 'mirror';
  readonly steps: readonly string[];
  readonly end: ResolvedField;
  /** One of its relations is to many, so its value is a list. */
  readonly many: boolean;
}

export interface ComputedCalculation extends Resolved {
  readonly kind: 'calculation';
  readonly definition: CalculationDefinition;
  /** The mirrors and the aggregations that it reads. */
  readonly reads: readonly string[];
  /** Its result can change with no change of the entity. */
  readonly isTimed: boolean;
  /** Of every calculation of the blueprint: their results are stored together. */
  readonly storedBasis: string;
}

export interface ComputedAggregation extends Resolved {
  readonly kind: 'aggregation';
  readonly target: string;
  /** Without a `route`, one relation away: how many there are to the target, and from it. */
  readonly relations: { readonly to: number; readonly from: number };
  readonly route?: { readonly from: 'here' | 'target'; readonly steps: readonly string[] };
  readonly spec: CalculationSpec;
  readonly measured?: ResolvedField;
  readonly time?: ResolvedField;
  readonly query?: ResolvedGroup;
}

export type ComputedProperty = ComputedMirror | ComputedCalculation | ComputedAggregation;

/** How `field` is worked out, or `undefined` when somebody writes it. */
export function planOf(field: ResolvedField): ComputedProperty | undefined {
  // The filter only carries it: `filter-types.ts` cannot name its type.
  return field.source === 'computed' ? (field.plan as ComputedProperty | undefined) : undefined;
}

/** The calculations, of any blueprint, that `property` shows or counts. */
export function calculationsOf(property: ComputedProperty): readonly ComputedCalculation[] {
  if (property.kind === 'calculation') return [property];
  const fields =
    property.kind === 'mirror'
      ? [property.end]
      : [property.measured, property.time, ...fieldsOf(property.query)];
  return fields.flatMap((field) => {
    const plan = field && planOf(field);
    return plan === undefined ? [] : calculationsOf(plan);
  });
}

const fieldsOf = (query: ResolvedGroup | undefined): ResolvedField[] =>
  (query?.rules ?? []).flatMap((rule) => (rule.kind === 'property' ? [rule.field] : []));

const hashOf = (...parts: readonly unknown[]): string =>
  createHash('sha256').update(canonicalize(parts)).digest('hex');

export interface ComputedProblem {
  name: string;
  path: string;
  message: string;
}

const isSystem = (identifier: string): boolean => identifier.startsWith('_');

const DATE: PlainType = { type: 'string', format: 'date-time' };

/** The other keywords are about what somebody writes. */
function typeOf(definition: PropertyDefinition): ComputedType {
  if (definition.type === 'object') return { type: 'object' };
  if (definition.type === 'array') return { type: 'array', items: plainType(definition.items) };
  // What ends is the timer, and not the value that another entity shows.
  return isTimer(definition) ? DATE : plainType(definition);
}

function plainType(definition: PlainType): PlainType {
  const { type, format, enumColors } = definition;
  return { type, ...(format && { format }), ...(enumColors && { enumColors }) };
}

const calculationType = ({
  type,
  format,
  items,
  colorized,
  colors,
}: CalculationDefinition): ComputedType => {
  if (type === 'object') return { type };
  const enumColors = colorized === false ? undefined : colors;
  if (type === 'array') {
    return { type, items: plainType({ type: items?.type ?? 'string', enumColors }) };
  }
  return plainType({ type, format, enumColors });
};

/** Its calculations are the only properties worked out that an aggregation can use. */
function targetOf(blueprint: ComputedBlueprint): FilterBlueprint {
  const calculations = Object.entries(blueprint.computed?.calculationProperties ?? {});
  return {
    identifier: blueprint.identifier,
    schema: blueprint.schema,
    ...(blueprint.statusSchema && { statusSchema: blueprint.statusSchema }),
    relations: blueprint.relations,
    computed: Object.fromEntries(
      calculations.map(([name, definition]) => [
        name,
        {
          property: calculationType(definition),
          plan: resolveCalculation(name, definition, blueprint),
        },
      ]),
    ),
  };
}

/** The definitions of the mirrors and the aggregations that an expression reads. */
function readsOf({ calculation }: CalculationDefinition, { computed }: ComputedBlueprint) {
  return [...namedInputs(calculation)].flatMap((name) => {
    const definition =
      ownValue(computed?.mirrorProperties ?? {}, name) ??
      ownValue(computed?.aggregationProperties ?? {}, name);
    return definition === undefined ? [] : [{ name, definition }];
  });
}

/** A title says nothing of the results. */
const withoutTitle = (definition: object): unknown => ({
  ...definition,
  title: undefined,
  icon: undefined,
});

/** The same blueprint is asked for its hash once for each of its calculations. */
const bases = new WeakMap<ComputedBlueprint, string>();

/** What decides the results of every calculation of a blueprint. */
export function calculationsBasis(blueprint: ComputedBlueprint): string {
  const known = bases.get(blueprint);
  if (known !== undefined) return known;
  const { calculationProperties = {} } = blueprint.computed ?? {};
  const basis = hashOf(
    Object.entries(calculationProperties).map(([name, definition]) => [
      name,
      withoutTitle(definition),
      readsOf(definition, blueprint).map((read) => withoutTitle(read.definition)),
    ]),
  );
  bases.set(blueprint, basis);
  return basis;
}

function resolveCalculation(
  name: string,
  definition: CalculationDefinition,
  blueprint: ComputedBlueprint,
): ComputedCalculation {
  const reads = readsOf(definition, blueprint);
  return {
    kind: 'calculation',
    name,
    blueprint: blueprint.identifier,
    definition,
    property: calculationType(definition),
    reads: reads.map((read) => read.name),
    restricted: reads.length > 0,
    isTimed: reads.length > 0 || usesTime(definition.calculation),
    basis: hashOf(
      withoutTitle(definition),
      reads.map((read) => withoutTitle(read.definition)),
    ),
    storedBasis: calculationsBasis(blueprint),
  };
}

interface Walk {
  readonly end: ComputedBlueprint;
  readonly many: boolean;
}

/** Where `steps` lead from `start`. No path goes through a blueprint of the system (D2). */
function walk(
  start: ComputedBlueprint,
  steps: readonly string[],
  find: FindBlueprint,
  pathOf: (index: number) => string,
): Walk {
  let end = start;
  let many = false;
  for (const [index, step] of steps.entries()) {
    const relation = ownValue(end.relations, step);
    const next = relation && find(relation.target);
    if (relation === undefined || next === undefined) {
      invalidField(pathOf(index), 'Not a relation of the blueprint that the path has reached');
    }
    const isLastTeam = next.identifier === TEAM_BLUEPRINT_IDENTIFIER && index === steps.length - 1;
    if (isSystem(next.identifier) && !isLastTeam) {
      invalidField(pathOf(index), 'Goes through a blueprint of the system');
    }
    many ||= relation.many;
    end = next;
  }
  return { end, many };
}

function resolveMirror(
  name: string,
  { path: written }: MirrorDefinition,
  blueprint: ComputedBlueprint,
  { find, now }: Scope,
): ComputedMirror {
  const path = `/mirrorProperties/${name}/path`;
  const { steps, end: last } = splitPath(written);
  const { end, many } = walk(blueprint, steps, find, () => path);

  const field =
    findField({ ...targetOf(end), computed: {} }, last)?.field ??
    computedEnd(resolveEnd(last, end, path, { find, now }));
  const own = planOf(field)?.property ?? writtenType(field, end, path);
  if (many && own.type === 'object') {
    invalidField(path, 'Shows a list of objects, through a relation to many');
  }
  return {
    kind: 'mirror',
    name,
    blueprint: blueprint.identifier,
    steps,
    end: field,
    many,
    property: many && own.type !== 'array' && own.type !== 'object' ? listOf(own) : own,
    restricted: planOf(field)?.restricted ?? false,
    basis: hashOf(written, planOf(field)?.basis),
  };
}

const computedEnd = (plan: ComputedProperty): ResolvedField => ({
  source: 'computed',
  name: plan.name,
  // Nobody compares the end itself, only the value of the mirror.
  valueType: 'object',
  plan,
});

const listOf = (items: PlainType): ComputedType => ({ type: 'array', items });

function writtenType(
  field: ResolvedField,
  blueprint: ComputedBlueprint,
  path: string,
): ComputedType {
  if (field.source === 'meta') {
    return field.name === 'createdAt' || field.name === 'updatedAt' ? DATE : { type: 'string' };
  }
  const schema = field.source === 'status' ? blueprint.statusSchema : blueprint.schema;
  const definition = schema && ownValue(schema.properties, field.name);
  if (definition === undefined) throw new Error('A field that was found is not there');
  if (isPage(definition) || (definition.type === 'object' && definition.format !== undefined)) {
    invalidField(path, 'Shows a page or a link with a text, which only its own entity has');
  }
  return typeOf(definition);
}

function resolveEnd(
  name: string,
  blueprint: ComputedBlueprint,
  path: string,
  scope: Scope,
): ComputedProperty {
  const { calculationProperties = {}, aggregationProperties = {} } = blueprint.computed ?? {};
  const calculation = ownValue(calculationProperties, name);
  if (calculation !== undefined) return resolveCalculation(name, calculation, blueprint);
  const aggregation = ownValue(aggregationProperties, name);
  if (aggregation === undefined) {
    invalidField(path, 'Not a property that can be shown at the end of the path');
  }
  // Its own problem is of the blueprint that has it.
  return withIssuePaths(
    () => path,
    () => resolveAggregation(name, aggregation, blueprint, scope),
  );
}

interface Scope {
  readonly find: FindBlueprint;
  readonly now: Date;
}

function resolveAggregation(
  name: string,
  definition: AggregationDefinition,
  blueprint: ComputedBlueprint,
  { find, now }: Scope,
): ComputedAggregation {
  const path = `/aggregationProperties/${name}`;
  const { target: targetName, calculationSpec: spec, query, pathFilter } = definition;
  const target = isSystem(targetName) ? undefined : find(targetName);
  if (target === undefined) invalidField(`${path}/target`, 'Unknown blueprint, or of the system');

  const [filter] = pathFilter ?? [];
  const countTo = (from: ComputedBlueprint, to: string): number =>
    Object.values(from.relations).filter((relation) => relation.target === to).length;
  const relations = {
    to: countTo(blueprint, targetName),
    from: countTo(target, blueprint.identifier),
  };
  if (filter === undefined) {
    if (relations.to === 0 && relations.from === 0) {
      invalidField(`${path}/target`, 'No relation to it: write the path in "pathFilter"');
    }
  } else {
    const stepsPath = `${path}/pathFilter/0/path`;
    const isFromTarget = filter.fromBlueprint !== undefined;
    const { end } = walk(
      isFromTarget ? target : blueprint,
      filter.path,
      find,
      (index) => `${stepsPath}/${String(index)}`,
    );
    if (end.identifier !== (isFromTarget ? blueprint : target).identifier) {
      invalidField(stepsPath, 'Does not lead to the other blueprint');
    }
  }

  const known = targetOf(target);
  const readField = (property: string, type: 'number' | 'date', at: string): ResolvedField => {
    const found = findField(known, property)?.field;
    const isOfType =
      found !== undefined &&
      (found.source === 'meta'
        ? type === 'date' && (found.name === 'createdAt' || found.name === 'updatedAt')
        : found.valueType === type);
    if (!isOfType) {
      invalidField(
        `${path}/calculationSpec/${at}`,
        `Must be a ${type} of the target, that somebody writes or a calculation gives`,
      );
    }
    return found;
  };
  const measured = 'property' in spec ? readField(spec.property, 'number', 'property') : undefined;
  const time =
    'measureTimeBy' in spec ? readField(spec.measureTimeBy, 'date', 'measureTimeBy') : undefined;

  const resolved =
    query &&
    withIssuePaths(
      (own) => `${path}/query${own}`,
      () => {
        const group = resolveFilter(query, { blueprint: known, blueprints: () => undefined, now });
        for (const [index, rule] of group.rules.entries()) {
          refuseCaller(rule, `/rules/${String(index)}`, 'An aggregation');
        }
        return group;
      },
    );
  const plans = [measured, time, ...fieldsOf(resolved)].map((field) => field && planOf(field));
  return {
    kind: 'aggregation',
    name,
    blueprint: blueprint.identifier,
    target: targetName,
    relations,
    ...(filter && {
      route: { from: filter.fromBlueprint === undefined ? 'here' : 'target', steps: filter.path },
    }),
    spec,
    ...(measured && { measured }),
    ...(time && { time }),
    ...(resolved && { query: resolved }),
    property: { type: 'number' },
    restricted: plans.some((plan) => plan?.restricted === true),
    basis: hashOf(
      withoutTitle(definition),
      plans.map((plan) => plan?.basis),
    ),
  };
}

function resolveOne(name: string, blueprint: ComputedBlueprint, scope: Scope): ComputedProperty {
  const { computed } = blueprint;
  const mirror = ownValue(computed?.mirrorProperties ?? {}, name);
  const calculation = ownValue(computed?.calculationProperties ?? {}, name);
  const aggregation = ownValue(computed?.aggregationProperties ?? {}, name);
  if (isSystem(blueprint.identifier)) {
    const list = mirror ? 'mirror' : calculation ? 'calculation' : 'aggregation';
    invalidField(`/${list}Properties/${name}`, 'A blueprint of the system cannot have it');
  }
  if (mirror !== undefined) return resolveMirror(name, mirror, blueprint, scope);
  if (calculation !== undefined) return resolveCalculation(name, calculation, blueprint);
  if (aggregation === undefined) throw new Error('A name of a property is not there');
  return resolveAggregation(name, aggregation, blueprint, scope);
}

function resolveAll(blueprint: ComputedBlueprint, find: FindBlueprint, now: Date) {
  const scope: Scope = {
    // The blueprint that is saved is not stored yet.
    find: (identifier) => (identifier === blueprint.identifier ? blueprint : find(identifier)),
    now,
  };
  const properties = new Map<string, ComputedProperty>();
  const problems: ComputedProblem[] = [];
  for (const name of computedNames(blueprint.computed)) {
    try {
      properties.set(name, resolveOne(name, blueprint, scope));
    } catch (error) {
      const issue = isCatalogError(error) ? error.issues?.[0] : undefined;
      if (issue === undefined) throw error;
      problems.push({ name, path: issue.path, message: issue.message });
    }
  }
  return { properties, problems };
}

/** By their names. One that cannot be worked out any more is left out. */
export function resolveComputed(
  blueprint: ComputedBlueprint,
  find: FindBlueprint,
  now: Date,
): ReadonlyMap<string, ComputedProperty> {
  return resolveAll(blueprint, find, now).properties;
}

/** Those that cannot be worked out, and why. */
export function computedProblems(
  blueprint: ComputedBlueprint,
  find: FindBlueprint,
  now: Date,
): ComputedProblem[] {
  return resolveAll(blueprint, find, now).problems;
}
