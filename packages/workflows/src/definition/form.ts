/** What makes a form answer to what is written in it (010 design D2, D3, D5). */
import { defaultCatalogLimits, type Filter, parseFilter } from '@tayzu/catalog/filter';
import { limitExceeded, withIssuePaths } from '@tayzu/catalog/pipeline';

import {
  childPath,
  readChoice,
  readList,
  readObject,
  readStructure,
  readText,
  readTitle,
  refuse,
} from './read.js';
import type { ExpressionAt } from './template.js';
import { readExpression } from './values.js';

export const FORM_LIMITS = {
  steps: 5,
  /** Of a form or of a page. */
  rules: 10,
  /** Of a form, all of them. */
  expressions: 60,
  messageLength: 100,
} as const;

/** Fixed, or worked out from the fields before. */
export type Switch = boolean | ExpressionAt;

export const SWITCHES = ['visible', 'disabled', 'readOnly'] as const;

export interface FormRule {
  /** Met only when it gives `true`. */
  readonly constraint: ExpressionAt;
  /** Of the administrator, for who launches. */
  readonly message: string;
}

export interface FormStep {
  readonly title: string;
  readonly order: readonly string[];
  readonly validations: readonly FormRule[];
}

export type KeyPath = readonly (string | number)[];

export interface Dataset {
  /** As the search of the catalog takes it, with `null` in each value that is worked out. */
  readonly filter: Filter;
  /** Where those are, from the filter. */
  readonly computed: readonly { readonly keys: KeyPath; readonly expression: ExpressionAt }[];
}

/** The three that a search can sort by. */
export const SORT_FIELDS = {
  $identifier: 'identifier',
  $title: 'title',
  $updatedAt: 'updatedAt',
} as const;

export interface DatasetSort {
  readonly property: keyof typeof SORT_FIELDS;
  readonly order: 'asc' | 'desc';
}

/** Whether `value` is the `{ "jqQuery": … }` of Port. */
export function isQuery(value: unknown): value is Readonly<Record<string, unknown>> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.hasOwn(value, 'jqQuery')
  );
}

export function readQuery(value: unknown, path: string): ExpressionAt {
  const { jqQuery } = readStructure(value, path, ['jqQuery']);
  return readExpression(jqQuery, childPath(path, 'jqQuery'));
}

export function readSwitch(value: unknown, path: string): Switch {
  if (typeof value === 'boolean') return value;
  if (!isQuery(value)) refuse(path, 'Must be true, false or a jqQuery');
  return readQuery(value, path);
}

function readRule(value: unknown, path: string): FormRule {
  const { constraint, message } = readStructure(value, path, ['constraint', 'message']);
  const at = childPath(path, 'message');
  const text = readTitle(message, at);
  if (text.length > FORM_LIMITS.messageLength) refuse(at, 'Is too long');
  return { constraint: readExpression(constraint, childPath(path, 'constraint')), message: text };
}

export function readRules(value: unknown, path: string): readonly FormRule[] {
  const rules = readList(value ?? [], path);
  if (rules.length > FORM_LIMITS.rules) {
    limitExceeded('workflow.maxFormRules', 'A form or a page has too many rules');
  }
  return rules.map((rule, index) => readRule(rule, childPath(path, index)));
}

/** Each field is in one page. */
export function readSteps(
  value: unknown,
  path: string,
  fields: Readonly<Record<string, unknown>>,
): readonly FormStep[] {
  const steps = readList(value, path);
  if (steps.length === 0) refuse(path, 'Must have at least one page');
  if (steps.length > FORM_LIMITS.steps) {
    limitExceeded('workflow.maxFormSteps', 'A form has too many pages');
  }
  const placed = new Set<string>();
  return steps.map((item, index) => {
    const at = childPath(path, index);
    const { title, order, validations } = readStructure(item, at, [
      'title',
      'order',
      'validations',
    ]);
    const names = readList(order, `${at}/order`).map((entry, position) => {
      const place = childPath(`${at}/order`, position);
      const name = readText(entry, place);
      if (!Object.hasOwn(fields, name)) refuse(place, 'Is not an input');
      if (placed.has(name)) refuse(place, 'Is already in a page');
      placed.add(name);
      return name;
    });
    return {
      title: readTitle(title, `${at}/title`),
      order: names,
      validations: readRules(validations, `${at}/validations`),
    };
  });
}

/** What the filter of 005 takes as a value and is an object. */
const VALUE_KEYS = ['context', 'preset', 'from', 'to'];

/** A copy of `value`, a filter, that has `null` in place of each query. */
function withoutQueries(
  value: unknown,
  { path, keys, found }: { path: string; keys: KeyPath; found: Dataset['computed'][number][] },
): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const copy: Record<string, unknown> = { ...value };
  const { rules, value: operand } = copy;
  const at = childPath(path, 'value');
  if (isQuery(operand)) {
    found.push({ keys: [...keys, 'value'], expression: readQuery(operand, at) });
    copy['value'] = null;
  } else if (typeof operand === 'object' && operand !== null && !Array.isArray(operand)) {
    if (!Object.keys(operand).some((key) => VALUE_KEYS.includes(key))) {
      refuse(at, 'Is not a value of a filter');
    }
  }
  if (Array.isArray(rules)) {
    copy['rules'] = rules.map((rule: unknown, index) =>
      withoutQueries(rule, {
        path: `${path}/rules/${String(index)}`,
        keys: [...keys, 'rules', index],
        found,
      }),
    );
  }
  return copy;
}

/** The page puts what somebody looks for around it, in one search. */
const DATASET_LIMITS: typeof defaultCatalogLimits = {
  ...defaultCatalogLimits,
  filter: {
    ...defaultCatalogLimits.filter,
    maxDepth: defaultCatalogLimits.filter.maxDepth - 1,
    maxRules: defaultCatalogLimits.filter.maxRules - 5,
  },
};

export function readDataset(value: unknown, path: string): Dataset {
  const computed: Dataset['computed'][number][] = [];
  const written = withoutQueries(readObject(value, path), { path, keys: [], found: computed });
  const filter = withIssuePaths(
    (at) => path + at,
    () => parseFilter(written, DATASET_LIMITS),
  );
  return { filter, computed };
}

export function readSort(value: unknown, path: string): DatasetSort {
  const { property, order } = readStructure(value, path, ['property', 'order']);
  const written = typeof order === 'string' ? order.toLowerCase() : order;
  return {
    property: readChoice(
      property,
      `${path}/property`,
      Object.keys(SORT_FIELDS) as (keyof typeof SORT_FIELDS)[],
    ),
    order: readChoice(written, `${path}/order`, ['asc', 'desc'], 'asc'),
  };
}

/** `.form` as the first field, and the name after it when it is written. */
const FORM = /(?<![\w\])}"?])\.form\b(?:\.([A-Za-z_]\w*)|\.?\["([^"\\]*)"\])?/g;

/** A name that is not in `seen` never has a value there, so it is a mistake (D3). */
export function assertSeen(expression: ExpressionAt, seen: ReadonlySet<string>): void {
  for (const [, field, quoted] of expression.code.matchAll(FORM)) {
    const name = field ?? quoted;
    if (name !== undefined && !seen.has(name)) {
      refuse(expression.path, 'Uses a field that does not come before');
    }
  }
}
