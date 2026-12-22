/**
 * The parsers of a saved view (047 design D5): its id, its name and its
 * config, which is the table part of a layout plus the page size. Every
 * function here is pure.
 */
import {
  invalidField,
  limitExceeded,
  parseDocument,
  parseLabel,
  parseObject,
} from './customization-document.js';
import { parseLayoutItems, parseLayoutSort, type LayoutItem, type LayoutSort } from './layout.js';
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

function parsePageSize(value: unknown, limits: CatalogLimits): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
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
