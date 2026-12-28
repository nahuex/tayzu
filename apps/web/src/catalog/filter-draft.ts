/**
 * The filter while it is edited (005 design D7): its conditions as rows, and back.
 *
 * A rule nobody changed is written back by reference. So is a rule the editor cannot draw,
 * even one that is not valid any more: dropping it would show more than was asked for.
 * What is valid is the filter language's to say, not this module's.
 */
import {
  defaultCatalogLimits,
  FILTER_PRESETS,
  isCatalogError,
  parseFilter,
  resolveFilter,
  type CatalogError,
  type Combinator,
  type Filter,
  type FilterOperator,
  type FilterRule,
  type PlainValue,
  type ResolvedRule,
} from '@tayzu/catalog/filter';

import type { ScorecardItem } from '../scorecards/scorecard-queries.js';

import {
  valueControlOf,
  type Blueprint,
  type FilterField,
  type FilterFieldGroup,
  type ValueControl,
} from './filter-fields.js';

/** A text for the user: a key of the `catalog` namespace, and what it is filled with. */
export interface FilterMessage {
  readonly key: string;
  readonly values?: Readonly<Record<string, string | number>>;
}

/** The controls of a row that can be wrong. */
export type RowControl = 'property' | 'value' | 'from' | 'to';

export type RowProblem = FilterMessage & { readonly control: RowControl };

/** A rule the editor does not draw, and why. */
export interface KeptRow {
  readonly kind: 'kept';
  readonly id: number;
  readonly rule: unknown;
  readonly reason: FilterMessage;
}

export interface ConditionRow {
  readonly kind: 'condition';
  readonly id: number;
  /** The rule as it was written, until somebody changes the row. */
  readonly rule?: unknown;
  readonly field: FilterField | undefined;
  readonly operator: FilterOperator;
  /** "Me" or "My teams", in place of a value. */
  readonly isContext: boolean;
  /** What was typed: a text, a number, a local date, or one value per line. */
  readonly text: string;
  readonly chosen: readonly PlainValue[];
  /** Values of the rule that the enum does not have any more. */
  readonly lost: readonly PlainValue[];
  readonly period: string;
  readonly from: string;
  readonly to: string;
  readonly problem?: RowProblem;
}

export type DraftRow = KeptRow | ConditionRow;

export interface FilterDraft {
  readonly combinator: Combinator;
  readonly rows: readonly DraftRow[];
  /** What is wrong with the filter as a whole. */
  readonly problem?: FilterMessage;
}

/** The period with its own start and end. */
export const CUSTOM_PERIOD = 'custom';

type UnknownRecord = Record<string, unknown>;

/** The ones of the blueprint, or `undefined` when they could not be read. */
type Scorecards = readonly ScorecardItem[] | undefined;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The rules of a filter as written, even of one that is not valid. */
export function rulesOf(filter: unknown): readonly unknown[] {
  const rules = isRecord(filter) ? filter['rules'] : undefined;
  return Array.isArray(rules) ? rules : [];
}

function refusalOf<T>(check: () => T): T | CatalogError {
  try {
    return check();
  } catch (error) {
    if (isCatalogError(error)) return error;
    throw error;
  }
}

/** What the language reads in one rule, or why it refuses it. */
function readRule(
  rule: unknown,
  blueprint: Blueprint,
  scorecards: Scorecards,
): ResolvedRule | CatalogError | undefined {
  const result = refusalOf(() =>
    resolveFilter(parseFilter({ combinator: 'and', rules: [rule] }), {
      blueprint,
      blueprints: () => undefined,
      scorecards: (identifier) => {
        const found = scorecards?.find((scorecard) => scorecard.identifier === identifier);
        return found && { levels: [...found.levels] };
      },
      now: new Date(),
    }),
  );
  return isCatalogError(result) ? result : result.rules[0];
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

/** An instant as a `datetime-local` input writes it, in the time zone of the browser. */
function toLocalText(instant: Date): string {
  const day = [
    pad(instant.getFullYear(), 4),
    pad(instant.getMonth() + 1),
    pad(instant.getDate()),
  ].join('-');
  const time = `${pad(instant.getHours())}:${pad(instant.getMinutes())}`;
  const seconds = instant.getSeconds();
  const milliseconds = instant.getMilliseconds();
  if (seconds === 0 && milliseconds === 0) return `${day}T${time}`;
  const fraction = milliseconds === 0 ? '' : `.${pad(milliseconds, 3)}`;
  return `${day}T${time}:${pad(seconds)}${fraction}`;
}

function toInstantText(local: string): string | undefined {
  const instant = new Date(local);
  return Number.isNaN(instant.getTime()) ? undefined : instant.toISOString();
}

function linesOf(text: string): string[] {
  return text.split('\n').filter((line) => line.trim() !== '');
}

function conditionRow(
  id: number,
  field: FilterField | undefined,
  operator: FilterOperator,
): ConditionRow {
  return {
    kind: 'condition',
    id,
    field,
    operator,
    isContext: false,
    text: '',
    chosen: [],
    lost: [],
    period: FILTER_PRESETS[0] ?? CUSTOM_PERIOD,
    from: '',
    to: '',
  };
}

function readRow(
  rule: unknown,
  id: number,
  fields: readonly FilterField[],
  blueprint: Blueprint,
  scorecards: Scorecards,
): DraftRow {
  const kept = (key: string, name = ''): KeptRow => {
    return { kind: 'kept', id, rule, reason: { key: `table.filter.${key}`, values: { name } } };
  };
  const written = isRecord(rule) ? rule : {};
  const kind = (['scorecard', 'relation'] as const).find((key) => key in written) ?? 'property';
  const name = written[kind];
  if (typeof name !== 'string') return kept('advanced');
  // Whether it passes a rule is for the links of the page of the scorecard.
  if (kind === 'scorecard' && (scorecards === undefined || 'scorecardRule' in written)) {
    return kept('advanced');
  }

  const field = fields.find(({ id: fieldId }) => fieldId === `${kind}:${name}`);
  if (field === undefined) return kept('problem.missing', name);
  const read = readRule(rule, blueprint, scorecards);
  if (read === undefined || isCatalogError(read) || !('operator' in read)) {
    return kept('problem.invalid', field.label);
  }

  const row: ConditionRow = { ...conditionRow(id, field, read.operator), rule };
  // A level is read as its position.
  const value = 'levels' in read ? (written['value'] as string | string[]) : read.value;
  if (value === undefined) return row;
  if (value instanceof Date) return { ...row, text: toLocalText(value) };
  if (typeof value === 'object' && 'context' in value) return { ...row, isContext: true };
  if (typeof value === 'object' && 'from' in value) {
    const preset = isRecord(written['value']) ? written['value']['preset'] : undefined;
    return typeof preset === 'string'
      ? { ...row, period: preset }
      : {
          ...row,
          period: CUSTOM_PERIOD,
          from: toLocalText(value.from),
          to: toLocalText(value.to),
        };
  }

  const values: readonly PlainValue[] = Array.isArray(value) ? value : [value];
  const control = valueControlOf(field, read.operator);
  if (control === 'choice' || control === 'choices') {
    const lost = new Set(values.filter((item) => !field.choices.includes(item)));
    return { ...row, chosen: values, lost: [...lost] };
  }
  // An input drops a line break, and a list drops a blank line, so an edit would lose them.
  const texts = values.map(String);
  const isLost = (text: string): boolean =>
    /[\r\n]/.test(text) || (control === 'lines' && text.trim() === '');
  return texts.some(isLost) ? kept('advanced') : { ...row, text: texts.join('\n') };
}

export function readDraft(
  filter: unknown,
  groups: readonly FilterFieldGroup[],
  blueprint: Blueprint,
  scorecards?: Scorecards,
): FilterDraft {
  const fields = groups.flatMap((group) => group.fields);
  return {
    combinator: isRecord(filter) && filter['combinator'] === 'or' ? 'or' : 'and',
    rows: rulesOf(filter).map((rule, index) => readRow(rule, index, fields, blueprint, scorecards)),
  };
}

/**
 * What is wrong with the condition at `index`, which the server refused. `undefined` for one
 * that has no name to give, such as a nested group.
 */
export function problemOfRule(
  filter: unknown,
  index: number,
  groups: readonly FilterFieldGroup[],
  blueprint: Blueprint,
  scorecards?: Scorecards,
): FilterMessage | undefined {
  const row = readDraft(filter, groups, blueprint, scorecards).rows[index];
  if (row?.kind === 'kept') {
    return row.reason.key === 'table.filter.advanced' ? undefined : row.reason;
  }
  return row?.field && { key: 'table.filter.problem.invalid', values: { name: row.field.label } };
}

/** `draft` with one more row, which is the last one. */
export function addRow(draft: FilterDraft): FilterDraft & { readonly added: number } {
  const added = Math.max(-1, ...draft.rows.map(({ id }) => id)) + 1;
  return {
    combinator: draft.combinator,
    rows: [...draft.rows, conditionRow(added, undefined, '=')],
    added,
  };
}

/** Another property keeps the operator when it takes it, and never the value. */
export function withField(row: ConditionRow, field: FilterField): ConditionRow {
  const operator = field.operators.includes(row.operator) ? row.operator : field.operators[0];
  return conditionRow(row.id, field, operator ?? '=');
}

/** Another operator keeps the value, or the first one when it takes only one. */
export function withOperator(row: ConditionRow, operator: FilterOperator): ConditionRow {
  const control = row.field && valueControlOf(row.field, operator);
  const takesOneText = control === 'text' || control === 'number' || control === 'date';
  return {
    ...row,
    operator,
    text: takesOneText ? (linesOf(row.text)[0] ?? '') : row.text,
    chosen: control === 'choice' ? row.chosen.slice(0, 1) : row.chosen,
  };
}

function typedValue(field: FilterField, text: string): string | number | undefined {
  if (text === '') return undefined;
  switch (field.valueType) {
    case 'number':
      return text.trim() === '' ? undefined : Number(text);
    case 'date':
      return toInstantText(text);
    default:
      return text;
  }
}

/** The value of a row. A missing one is `undefined`, for the language to refuse. */
function valueOf(row: ConditionRow, field: FilterField, control: ValueControl): unknown {
  if (row.isContext && field.context !== undefined) {
    return { context: field.context, property: '$identifier' };
  }
  switch (control) {
    case 'none':
      return undefined;
    case 'period':
      return row.period === CUSTOM_PERIOD
        ? { from: toInstantText(row.from), to: toInstantText(row.to) }
        : { preset: row.period };
    case 'choices':
      return row.chosen;
    case 'choice':
      return row.chosen[0];
    case 'lines':
      return linesOf(row.text).map((line) => typedValue(field, line));
    default:
      return typedValue(field, row.text);
  }
}

const NAMED_LIMITS = [
  'maxListValues',
  'maxTextLength',
  'maxRules',
  'maxRelationRules',
  'maxScorecardRules',
] as const;

/** What to do about a limit of the filter, by its name. */
export function limitMessage(exceeded: unknown): FilterMessage {
  const name = NAMED_LIMITS.find((limit) => exceeded === `filter.${limit}`);
  return name === undefined
    ? { key: 'table.filter.limit.other' }
    : { key: `table.filter.limit.${name}`, values: { max: defaultCatalogLimits.filter[name] } };
}

/** Which control the refusal of a one-rule filter is about, and what to say there. */
function rowProblem(error: CatalogError, field: FilterField, control: ValueControl): RowProblem {
  if (error.code === 'CATALOG_LIMIT_EXCEEDED') {
    return { ...limitMessage(error.details?.['limit']), control: 'value' };
  }
  if (control === 'period') {
    const path = error.issues?.[0]?.path;
    if (path === '/rules/0/value/from') return { key: 'table.filter.error.date', control: 'from' };
    if (path === '/rules/0/value/to') return { key: 'table.filter.error.date', control: 'to' };
    return { key: 'table.filter.error.range', control: 'to' };
  }
  const text = {
    none: 'text',
    choice: 'choice',
    choices: 'choice',
    lines: field.valueType === 'number' ? 'numbers' : 'text',
    text: 'text',
    number: 'number',
    date: 'date',
  }[control];
  return { key: `table.filter.error.${text}`, control: 'value' };
}

function writeRow(
  row: DraftRow,
  blueprint: Blueprint,
  scorecards: Scorecards,
): { readonly rule: unknown; readonly problem?: RowProblem } {
  if (row.rule !== undefined || row.kind === 'kept') return { rule: row.rule };
  const { field, operator } = row;
  if (field === undefined) {
    return {
      rule: undefined,
      problem: { key: 'table.filter.error.property', control: 'property' },
    };
  }
  const control = valueControlOf(field, operator);
  const value = valueOf(row, field, control);
  const rule = { ...field.target, operator, ...(value === undefined ? {} : { value }) };
  const read = readRule(rule, blueprint, scorecards);
  return isCatalogError(read) ? { rule, problem: rowProblem(read, field, control) } : { rule };
}

/** The filter of a draft, `undefined` for none, or the draft with what is wrong in it. */
export function writeDraft(
  draft: FilterDraft,
  blueprint: Blueprint,
  scorecards?: Scorecards,
): { readonly filter: Filter | undefined } | { readonly refused: FilterDraft } {
  const { combinator, rows } = draft;
  const written = rows.map((row) => ({ row, ...writeRow(row, blueprint, scorecards) }));
  if (written.some(({ problem }) => problem !== undefined)) {
    return {
      refused: {
        combinator,
        rows: written.map(({ row, problem }) =>
          row.kind === 'condition' ? { ...row, problem } : row,
        ),
      },
    };
  }
  if (written.length === 0) return { filter: undefined };

  const filter: Filter = { combinator, rules: written.map(({ rule }) => rule as FilterRule) };
  const whole = refusalOf(() => parseFilter(filter));
  // Any other refusal is about a kept rule, which is not this editor's to drop.
  return isCatalogError(whole) && whole.code === 'CATALOG_LIMIT_EXCEEDED'
    ? { refused: { combinator, rows, problem: limitMessage(whole.details?.['limit']) } }
    : { filter };
}
