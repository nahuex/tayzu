/**
 * What a condition can be about (005 design D1): the properties, the status properties, the
 * relations, the level in each scorecard and the entity's own fields, with what the filter language accepts for each.
 */
import type { CatalogContractClient } from '@tayzu/catalog/contract';
import {
  contextOfTarget,
  findField,
  LEVEL_OPERATORS,
  META_PROPERTIES,
  operandOf,
  RELATION_OPERATORS,
  type ContextValue,
  type FilterOperator,
  type PlainValue,
  type ValueType,
} from '@tayzu/catalog/filter';

import { localizedText, type Locale } from '../i18n/i18n.js';
import { levelColor } from '../scorecards/level-badge.js';
import type { ScorecardItem } from '../scorecards/scorecard-queries.js';

import { columnsFor, SCORECARD_PREFIX } from './columns.js';

export type Blueprint = Awaited<ReturnType<CatalogContractClient['blueprints']['get']>>;

export interface FilterField {
  readonly id: string;
  readonly label: string;
  /** How a rule names it. */
  readonly target:
    { readonly property: string } | { readonly relation: string } | { readonly scorecard: string };
  readonly operators: readonly FilterOperator[];
  /** Absent when it takes no value. */
  readonly valueType?: ValueType;
  readonly isList: boolean;
  /** The only values it can have. Empty when any value is possible. */
  readonly choices: readonly PlainValue[];
  /** The definition of one value, for the colors of an enum. */
  readonly schema?: unknown;
  readonly context?: ContextValue['context'];
}

export interface FilterFieldGroup {
  readonly name: 'spec' | 'status' | 'relations' | 'computed' | 'scorecards' | 'meta';
  readonly fields: readonly FilterField[];
}

function choicesOf(valueType: ValueType | undefined, schema: unknown): readonly PlainValue[] {
  if (valueType === 'boolean') return [true, false];
  // A date is picked as an instant, which an enum may write in another way.
  if (valueType === undefined || valueType === 'date') return [];
  return (schema as { enum?: readonly PlainValue[] }).enum ?? [];
}

function propertyField(
  blueprint: Blueprint,
  property: string,
  label: string,
  definition?: Blueprint['schema']['properties'][string],
): FilterField[] {
  const found = findField(blueprint, property);
  if (found === undefined) return [];
  const { operators, valueType, context } = found;
  const isList = definition?.type === 'array';
  const schema = isList ? definition.items : definition;
  return [
    {
      id: `property:${property}`,
      label,
      target: { property },
      operators,
      valueType,
      isList,
      choices: schema === undefined ? [] : choicesOf(valueType, schema),
      schema,
      context,
    },
  ];
}

function scorecardField({ identifier, title, levels }: ScorecardItem): FilterField {
  return {
    id: `${SCORECARD_PREFIX}${identifier}`,
    label: title,
    target: { scorecard: identifier },
    operators: LEVEL_OPERATORS,
    valueType: 'text',
    isList: false,
    choices: levels.map((level) => level.title),
    schema: {
      enumColors: Object.fromEntries(levels.map((level) => [level.title, levelColor(level)])),
    },
  };
}

export function filterFieldsOf(
  blueprint: Blueprint,
  locale: Locale,
  t: (key: string) => string,
  scorecards: readonly ScorecardItem[] = [],
): FilterFieldGroup[] {
  const columns = columnsFor(blueprint, locale, t);
  const status = Object.entries(blueprint.statusSchema?.properties ?? {});
  return [
    {
      name: 'spec',
      fields: columns.flatMap((column) =>
        column.kind === 'property'
          ? propertyField(blueprint, column.key, column.header, column.definition)
          : [],
      ),
    },
    {
      name: 'status',
      fields: status.flatMap(([name, definition]) =>
        propertyField(
          blueprint,
          `status:${name}`,
          localizedText(definition.title, locale),
          definition,
        ),
      ),
    },
    {
      name: 'relations',
      fields: columns.flatMap((column): FilterField[] =>
        column.kind === 'relation'
          ? [
              {
                id: column.id,
                label: column.header,
                target: { relation: column.key },
                operators: RELATION_OPERATORS,
                valueType: 'text',
                isList: false,
                choices: [],
                context: contextOfTarget(column.definition.target),
              },
            ]
          : [],
      ),
    },
    {
      name: 'computed',
      fields: columns.flatMap((column) =>
        column.kind === 'computed'
          ? propertyField(blueprint, column.key, column.header, column.definition)
          : [],
      ),
    },
    { name: 'scorecards', fields: scorecards.map(scorecardField) },
    {
      name: 'meta',
      fields: META_PROPERTIES.flatMap((property) =>
        propertyField(blueprint, property, t(`table.filter.meta.${property.slice(1)}`)),
      ),
    },
  ];
}

const OPERATOR_TEXTS: Readonly<Record<FilterOperator, string>> = {
  '=': 'is',
  '!=': 'isNot',
  '>': 'greater',
  '>=': 'greaterOrEqual',
  '<': 'less',
  '<=': 'lessOrEqual',
  in: 'in',
  notIn: 'notIn',
  contains: 'contains',
  doesNotContains: 'doesNotContain',
  beginsWith: 'beginsWith',
  doesNotBeginsWith: 'doesNotBeginWith',
  endsWith: 'endsWith',
  doesNotEndsWith: 'doesNotEndWith',
  containsAny: 'containsAny',
  between: 'between',
  notBetween: 'notBetween',
  isEmpty: 'isEmpty',
  isNotEmpty: 'isNotEmpty',
};

const DATE_OPERATOR_TEXTS: Partial<Record<FilterOperator, string>> = {
  '>': 'after',
  '>=': 'atOrAfter',
  '<': 'before',
  '<=': 'atOrBefore',
};

export function operatorKey(field: FilterField, operator: FilterOperator): string {
  const dateText = field.valueType === 'date' ? DATE_OPERATOR_TEXTS[operator] : undefined;
  return `table.filter.operator.${dateText ?? OPERATOR_TEXTS[operator]}`;
}

export type ValueControl =
  'none' | 'period' | 'choice' | 'choices' | 'lines' | 'text' | 'number' | 'date';

/** The operators that compare a whole value. The others look for a part of it, or a limit. */
const WHOLE_VALUE: ReadonlySet<FilterOperator> = new Set(['=', '!=', 'in', 'notIn']);

/** The control for the value of a condition on `field`. */
export function valueControlOf(field: FilterField, operator: FilterOperator): ValueControl {
  const { valueType, choices, isList } = field;
  const operand = operandOf(operator);
  if (operand === 'none' || valueType === undefined) return 'none';
  if (operand === 'range') return 'period';
  if (choices.length > 0 && (isList || WHOLE_VALUE.has(operator))) {
    return operand === 'many' ? 'choices' : 'choice';
  }
  if (operand === 'many') return 'lines';
  return valueType === 'number' || valueType === 'date' ? valueType : 'text';
}
