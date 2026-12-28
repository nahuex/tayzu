/**
 * The filter language of the catalog (005 design D1 to D4), also exported as
 * `@tayzu/catalog/filter`. The web app loads this module, so nothing here may
 * import a package or use a Node global.
 */
export { isCatalogError, type CatalogError } from './errors.js';
export { FILTER_PRESETS } from './filter-dates.js';
export {
  filterOperators,
  findField,
  LEVEL_OPERATORS,
  META_PROPERTIES,
  operandOf,
  RELATION_OPERATORS,
  type FilterOperator,
  type ValueType,
} from './filter-operators.js';
export { countFilterRules, parseFilter, scorecardsOf } from './filter-parse.js';
export { contextOfTarget, resolveFilter, type ResolveFilterOptions } from './filter-resolve.js';
export type * from './filter-types.js';
export { defaultCatalogLimits } from './limits.js';
