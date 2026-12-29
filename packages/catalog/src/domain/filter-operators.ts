/**
 * The operators and the fields they apply to: the table of 005 design D1, as
 * data. Both the check of a filter and the filter editor read it.
 */
import { ownValue } from './filter-checks.js';
import type {
  ContextValue,
  FilterBlueprint,
  FilterPropertyDefinition,
  ResolvedField,
} from './filter-types.js';

/** Every operator, with the kind of value it takes. */
const OPERANDS = {
  '=': 'one',
  '!=': 'one',
  '>': 'one',
  '>=': 'one',
  '<': 'one',
  '<=': 'one',
  in: 'many',
  notIn: 'many',
  contains: 'one',
  doesNotContains: 'one',
  beginsWith: 'one',
  doesNotBeginsWith: 'one',
  endsWith: 'one',
  doesNotEndsWith: 'one',
  containsAny: 'many',
  between: 'range',
  notBetween: 'range',
  isEmpty: 'none',
  isNotEmpty: 'none',
} as const;

export type FilterOperator = keyof typeof OPERANDS;

export function isFilterOperator(value: unknown): value is FilterOperator {
  return typeof value === 'string' && Object.hasOwn(OPERANDS, value);
}

export function operandOf(operator: FilterOperator): 'one' | 'many' | 'range' | 'none' {
  return OPERANDS[operator];
}

const EXACT = ['=', '!=', 'in', 'notIn'] as const;
const COMPARE = ['=', '!=', '>', '>=', '<', '<='] as const;
const EMPTY = ['isEmpty', 'isNotEmpty'] as const;

const OPERATORS = {
  text: [
    ...EXACT,
    'contains',
    'doesNotContains',
    'beginsWith',
    'doesNotBeginsWith',
    'endsWith',
    'doesNotEndsWith',
  ],
  number: [...COMPARE, 'in', 'notIn'],
  boolean: ['=', '!='],
  date: [...COMPARE, 'between', 'notBetween'],
  list: ['contains', 'doesNotContains', 'containsAny'],
  object: [],
  /** The identifier of a person, a team or another entity. */
  reference: EXACT,
} as const satisfies Record<string, readonly FilterOperator[]>;

export const RELATION_OPERATORS: readonly FilterOperator[] = [...OPERATORS.reference, ...EMPTY];

/** For the level of a scorecard (012 design D5). */
export const LEVEL_OPERATORS: readonly FilterOperator[] = ['=', '!=', 'in', 'notIn'];

/** The type of one value: of the field itself, or of the items of a list. */
export type ValueType = 'text' | 'number' | 'boolean' | 'date';

export interface FilterField {
  field: ResolvedField;
  operators: readonly FilterOperator[];
  /** Absent for an object, which takes no value. */
  valueType?: ValueType;
  /** The contextual value the field accepts, if any. */
  context?: ContextValue['context'];
}

const META_FIELDS: Readonly<Record<string, FilterField>> = {
  $identifier: {
    field: { source: 'meta', name: 'identifier' },
    operators: OPERATORS.text,
    valueType: 'text',
  },
  $title: {
    field: { source: 'meta', name: 'title' },
    operators: OPERATORS.text,
    valueType: 'text',
  },
  $createdAt: {
    field: { source: 'meta', name: 'createdAt' },
    operators: OPERATORS.date,
    valueType: 'date',
  },
  $updatedAt: {
    field: { source: 'meta', name: 'updatedAt' },
    operators: OPERATORS.date,
    valueType: 'date',
  },
  $createdBy: {
    field: { source: 'meta', name: 'createdBy' },
    operators: OPERATORS.reference,
    valueType: 'text',
    context: 'user',
  },
  $updatedBy: {
    field: { source: 'meta', name: 'updatedBy' },
    operators: OPERATORS.reference,
    valueType: 'text',
    context: 'user',
  },
  // The only meta-property that an entity can be without.
  $team: {
    field: { source: 'meta', name: 'team' },
    operators: [...OPERATORS.reference, ...EMPTY],
    valueType: 'text',
    context: 'userTeams',
  },
};

/** The name of every meta-property, for the editor. */
export const META_PROPERTIES: readonly string[] = Object.keys(META_FIELDS);

const PLAIN_TYPES = {
  string: 'text',
  number: 'number',
  integer: 'number',
  boolean: 'boolean',
} as const;

function typesOf(definition: FilterPropertyDefinition): {
  type: 'text' | 'number' | 'boolean' | 'date' | 'list' | 'object';
  valueType?: ValueType;
} {
  if (definition.type === 'object') return { type: 'object' };
  if (definition.type === 'array') {
    return { type: 'list', valueType: PLAIN_TYPES[definition.items.type] };
  }
  const type =
    definition.type === 'string' &&
    (definition.format === 'date-time' || definition.format === 'timer')
      ? 'date'
      : PLAIN_TYPES[definition.type];
  return { type, valueType: type };
}

const STATUS_PREFIX = 'status:';

/** What `property` names in `blueprint`, or `undefined`. */
export function findField(blueprint: FilterBlueprint, property: string): FilterField | undefined {
  if (property.startsWith('$')) return ownValue(META_FIELDS, property);

  const isStatus = property.startsWith(STATUS_PREFIX);
  const name = isStatus ? property.slice(STATUS_PREFIX.length) : property;
  const schema = isStatus ? blueprint.statusSchema : blueprint.schema;
  const written = schema && ownValue(schema.properties, name);
  const computed =
    written === undefined && !isStatus ? ownValue(blueprint.computed ?? {}, name) : undefined;
  const definition = written ?? computed?.property;
  if (definition === undefined) return undefined;

  const { type, valueType } = typesOf(definition);
  return {
    field:
      computed === undefined
        ? { source: isStatus ? 'status' : 'spec', name, valueType: type }
        : {
            source: 'computed',
            name,
            valueType: type,
            ...(computed.plan && { plan: computed.plan }),
          },
    operators: [...OPERATORS[type], ...EMPTY],
    valueType,
  };
}

/** The operators `property` accepts, for the editor. Empty when it is unknown. */
export function filterOperators(
  blueprint: FilterBlueprint,
  property: string,
): readonly FilterOperator[] {
  return findField(blueprint, property)?.operators ?? [];
}
