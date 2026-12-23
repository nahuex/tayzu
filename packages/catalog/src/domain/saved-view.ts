/**
 * The parsers of a saved view (047 design D5): its id, its name and its
 * config, which is the table part of a layout plus the page size, and the
 * resolution of a stored config on read. Every function here is pure.
 */
import {
  invalidField,
  isRecord,
  limitExceeded,
  parseDocument,
  parseLabel,
  parseObject,
} from './customization-document.js';
import {
  knownColumns,
  parseLayoutItems,
  parseLayoutSort,
  resolveSort,
  type LayoutBlueprint,
  type LayoutItem,
  type LayoutSort,
} from './layout.js';
import { defaultCatalogLimits, type CatalogLimits } from './limits.js';
import { UUID_PATTERN } from './pagination.js';

/** Lets a later change add to the config, such as the filters of `005`. */
const FORMAT_VERSION = 1;

const NAME_MAX_LENGTH = 80;

export interface SavedViewConfig {
  formatVersion: typeof FORMAT_VERSION;
  columns?: LayoutItem[];
  sort?: LayoutSort;
  pageSize?: number;
}

export function parseSavedViewId(input: unknown): string {
  if (typeof input !== 'string' || !UUID_PATTERN.test(input)) {
    invalidField('/id', 'Id must be a UUID');
  }
  return input;
}

export function parseSavedViewName(input: unknown): string {
  return parseLabel(input, '/name', NAME_MAX_LENGTH);
}

function isPageSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function parsePageSize(value: unknown, limits: CatalogLimits): number {
  if (!isPageSize(value)) {
    invalidField('/pageSize', 'Page size must be a positive integer');
  }
  if (value > limits.pagination.maxPageSize) {
    limitExceeded('pagination.maxPageSize', 'Page size exceeds the limit');
  }
  return value;
}

/** Parses an untrusted config, under the limits of a layout (D4). */
export function parseSavedViewConfig(
  input: unknown,
  limits: CatalogLimits = defaultCatalogLimits,
): SavedViewConfig {
  const document = parseDocument(input, 'layout', limits);
  const { formatVersion, columns, sort, pageSize } = parseObject(document, '', [
    'formatVersion',
    'columns',
    'sort',
    'pageSize',
  ]);
  if (formatVersion !== FORMAT_VERSION) {
    invalidField('/formatVersion', 'Format version is not supported');
  }
  return {
    formatVersion,
    ...(columns !== undefined && { columns: parseLayoutItems(columns, '/columns', limits) }),
    ...(sort !== undefined && { sort: parseLayoutSort(sort, '/sort') }),
    ...(pageSize !== undefined && { pageSize: parsePageSize(pageSize, limits) }),
  };
}

/**
 * A stored config without the columns the blueprint no longer has. It never
 * throws: the row is read as untrusted, so a malformed part counts as absent.
 */
export function resolveSavedViewConfig(
  stored: unknown,
  blueprint: LayoutBlueprint,
): SavedViewConfig {
  const { columns, sort: storedSort, pageSize } = isRecord(stored) ? stored : {};
  const sort = resolveSort(storedSort);
  return {
    formatVersion: FORMAT_VERSION,
    ...(Array.isArray(columns) && { columns: knownColumns(columns, blueprint) }),
    ...(sort && { sort }),
    ...(isPageSize(pageSize) && { pageSize }),
  };
}
