/**
 * The page layout of a blueprint (047 design D4): the parser of the document,
 * the check of its ids against the blueprint, and the resolution of a stored
 * layout on read. Every function here is pure.
 */
import type { ParsedBlueprintDefinition } from './blueprint-definition.js';
import { computedNames } from './computed-definition.js';
import {
  invalidField,
  isRecord,
  limitExceeded,
  parseDocument,
  parseObject,
} from './customization-document.js';
import { SCORECARD_IDENTIFIER_PATTERN } from './identifiers.js';
import { defaultCatalogLimits, type CatalogLimits } from './limits.js';
import type { EntitySortField, EntitySortOrder } from './pagination.js';

export interface LayoutItem {
  id: string;
  hidden: boolean;
}

export interface LayoutSort {
  field: string;
  order: EntitySortOrder;
}

/** A layout as written: every part is optional. */
export interface CatalogLayout {
  table?: { columns?: LayoutItem[]; sort?: LayoutSort };
  details?: { properties?: LayoutItem[]; hideEmpty?: boolean };
}

/** A layout as read: every column and property the blueprint has, once. */
export interface ResolvedLayout {
  table: { columns: LayoutItem[]; sort?: LayoutSort };
  details: { properties: LayoutItem[]; hideEmpty: boolean };
}

/** The part of a blueprint that layout ids refer to. */
export type LayoutBlueprint = Pick<
  ParsedBlueprintDefinition,
  'schema' | 'statusSchema' | 'relations' | 'computedDefinitions'
>;

/** The link to the entity, so it is always shown. */
const IDENTIFIER_COLUMN = 'identifier';

const SORT_FIELDS: readonly string[] = [
  'identifier',
  'title',
  'updatedAt',
] satisfies EntitySortField[];

function isSortOrder(value: unknown): value is EntitySortOrder {
  return value === 'asc' || value === 'desc';
}

/** Parses a list of items. Whether the blueprint has the ids is not known here. */
export function parseLayoutItems(
  value: unknown,
  path: string,
  limits: CatalogLimits,
): LayoutItem[] {
  if (!Array.isArray(value)) invalidField(path, 'Value must be a list');
  if (value.length > limits.layout.maxItems) {
    limitExceeded('layout.maxItems', 'List exceeds the item limit');
  }

  const seen = new Set<string>();
  return value.map((raw: unknown, index) => {
    const itemPath = `${path}/${String(index)}`;
    const { id, hidden } = parseObject(raw, itemPath, ['id', 'hidden']);
    if (typeof id !== 'string') invalidField(`${itemPath}/id`, 'Id must be text');
    if (seen.has(id)) invalidField(`${itemPath}/id`, 'Id is repeated');
    seen.add(id);
    if (typeof hidden !== 'boolean') {
      invalidField(`${itemPath}/hidden`, 'Hidden must be true or false');
    }
    if (hidden && id === IDENTIFIER_COLUMN) {
      invalidField(`${itemPath}/hidden`, 'The identifier cannot be hidden');
    }
    return { id, hidden };
  });
}

/** Parses a sort. `assertLayoutIds` checks that its field can be sorted by. */
export function parseLayoutSort(value: unknown, path: string): LayoutSort {
  const { field, order } = parseObject(value, path, ['field', 'order']);
  if (typeof field !== 'string') invalidField(`${path}/field`, 'Sort field must be text');
  if (!isSortOrder(order)) invalidField(`${path}/order`, 'Sort order must be asc or desc');
  return { field, order };
}

function parseTable(value: unknown, limits: CatalogLimits): CatalogLayout['table'] {
  const { columns, sort } = parseObject(value, '/table', ['columns', 'sort']);
  return {
    ...(columns !== undefined && { columns: parseLayoutItems(columns, '/table/columns', limits) }),
    ...(sort !== undefined && { sort: parseLayoutSort(sort, '/table/sort') }),
  };
}

function parseDetails(value: unknown, limits: CatalogLimits): CatalogLayout['details'] {
  const { properties, hideEmpty } = parseObject(value, '/details', ['properties', 'hideEmpty']);
  if (hideEmpty !== undefined && typeof hideEmpty !== 'boolean') {
    invalidField('/details/hideEmpty', 'hideEmpty must be true or false');
  }
  return {
    ...(properties !== undefined && {
      properties: parseLayoutItems(properties, '/details/properties', limits),
    }),
    ...(hideEmpty !== undefined && { hideEmpty }),
  };
}

/** Parses an untrusted layout document; `assertLayoutIds` checks its ids. */
export function parseLayout(
  input: unknown,
  limits: CatalogLimits = defaultCatalogLimits,
): CatalogLayout {
  const document = parseDocument(input, 'layout', limits);
  const { table, details } = parseObject(document, '', ['table', 'details']);
  return {
    ...(table !== undefined && { table: parseTable(table, limits) }),
    ...(details !== undefined && { details: parseDetails(details, limits) }),
  };
}

function prefixed(prefix: string, record: Readonly<Record<string, unknown>> = {}): string[] {
  return Object.keys(record).map((name) => `${prefix}:${name}`);
}

/** The ids of what Tayzu works out (011 design D6), in a table and in the details. */
const computedIds = ({ computedDefinitions }: LayoutBlueprint): string[] =>
  computedNames(computedDefinitions).map((name) => `computed:${name}`);

/** The column ids of a blueprint, in the default order. */
function columnIds(blueprint: LayoutBlueprint): string[] {
  return [
    IDENTIFIER_COLUMN,
    'title',
    ...prefixed('property', blueprint.schema.properties),
    ...prefixed('relation', blueprint.relations),
    'updatedAt',
  ];
}

/** The ids of the details of a blueprint, in the default order. */
function detailIds(blueprint: LayoutBlueprint): string[] {
  return [
    ...prefixed('property', blueprint.schema.properties),
    ...prefixed('status', blueprint.statusSchema?.properties),
    ...computedIds(blueprint),
  ];
}

const SCORECARD_PREFIX = 'scorecard:';

/**
 * The column of the levels of a scorecard (012 design D8). A scorecard is not a part of the
 * blueprint, so whether it exists is not known here: the app leaves out the ones that do not.
 */
function isScorecardColumn(id: string): boolean {
  return (
    id.startsWith(SCORECARD_PREFIX) &&
    SCORECARD_IDENTIFIER_PATTERN.test(id.slice(SCORECARD_PREFIX.length))
  );
}

/** Columns that nobody sees until somebody shows them, so a layout that lacks them is complete. */
function isOptionalColumn(blueprint: LayoutBlueprint): (id: string) => boolean {
  const computed = new Set(computedIds(blueprint));
  return (id) => isScorecardColumn(id) || computed.has(id);
}

function assertKnownIds(
  items: readonly LayoutItem[] | undefined,
  isKnown: (id: string) => boolean,
  path: string,
): void {
  for (const [index, { id }] of (items ?? []).entries()) {
    if (!isKnown(id)) {
      invalidField(`${path}/${String(index)}/id`, 'Id is not in the blueprint');
    }
  }
}

/** Refuses an id or a sort field the blueprint does not have (on write only). */
export function assertLayoutIds(layout: CatalogLayout, blueprint: LayoutBlueprint): void {
  const { table, details } = layout;
  const columns = new Set(columnIds(blueprint));
  const isOptional = isOptionalColumn(blueprint);
  assertKnownIds(table?.columns, (id) => columns.has(id) || isOptional(id), '/table/columns');
  if (table?.sort !== undefined && !SORT_FIELDS.includes(table.sort.field)) {
    invalidField('/table/sort/field', 'Entities cannot be sorted by this field');
  }
  const properties = new Set(detailIds(blueprint));
  assertKnownIds(details?.properties, (id) => properties.has(id), '/details/properties');
}

/**
 * The stored items that `isKnown` accepts, in their order. Anything malformed
 * is left out, and the first of two items with the same id wins.
 */
function knownItems(stored: unknown, isKnown: (id: string) => boolean): LayoutItem[] {
  const seen = new Set<string>();
  const items: LayoutItem[] = [];
  for (const item of Array.isArray(stored) ? (stored as unknown[]) : []) {
    if (!isRecord(item)) continue;
    const { id, hidden } = item;
    if (typeof id !== 'string' || typeof hidden !== 'boolean') continue;
    if (seen.has(id) || !isKnown(id)) continue;
    seen.add(id);
    items.push({ id, hidden: hidden && id !== IDENTIFIER_COLUMN });
  }
  return items;
}

/** The known items, then the ones the layout does not name, shown. */
function withMissing(items: readonly LayoutItem[], known: readonly string[]): LayoutItem[] {
  const named = new Set(items.map(({ id }) => id));
  const missing = known.filter((id) => !named.has(id));
  return [...items, ...missing.map((id) => ({ id, hidden: false }))];
}

/** The stored columns the blueprint still has, without adding the others (D5). */
export function knownColumns(stored: unknown, blueprint: LayoutBlueprint): LayoutItem[] {
  const columns = new Set(columnIds(blueprint));
  const isOptional = isOptionalColumn(blueprint);
  return knownItems(stored, (id) => columns.has(id) || isOptional(id));
}

/** The stored sort, or `undefined` when it is malformed. */
export function resolveSort(stored: unknown): LayoutSort | undefined {
  if (!isRecord(stored)) return undefined;
  const { field, order } = stored;
  if (typeof field !== 'string' || !SORT_FIELDS.includes(field) || !isSortOrder(order)) {
    return undefined;
  }
  return { field, order };
}

/**
 * Applies a stored layout to the blueprint as it is now. It never throws: a
 * layout is presentation only, so any part that is malformed or that the
 * blueprint no longer has counts as absent.
 */
export function resolveLayout(
  layout: CatalogLayout | undefined,
  blueprint: LayoutBlueprint,
): ResolvedLayout {
  // The type is what was written; the row is read as untrusted.
  const stored: unknown = layout;
  const document = isRecord(stored) ? stored : {};
  const table = isRecord(document['table']) ? document['table'] : {};
  const details = isRecord(document['details']) ? document['details'] : {};

  const sort = resolveSort(table['sort']);
  const propertyIds = detailIds(blueprint);
  const properties = new Set(propertyIds);
  return {
    table: {
      columns: withMissing(knownColumns(table['columns'], blueprint), columnIds(blueprint)),
      ...(sort && { sort }),
    },
    details: {
      properties: withMissing(
        knownItems(details['properties'], (id) => properties.has(id)),
        propertyIds,
      ),
      hideEmpty: details['hideEmpty'] === true,
    },
  };
}
