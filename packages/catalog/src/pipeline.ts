/**
 * `@tayzu/catalog/pipeline` (004 design D9): what another package needs to define an operation
 * in the one pipeline, to check its input and answer its errors as this one does, and to refer to
 * the entities it wrote.
 * The other exports of `service/pipeline.ts` stay inside this package.
 */
export {
  defineCatalogOperation,
  emitAuditMutationLog,
  PLAN_AUTHORIZED,
} from './service/pipeline.js';
export {
  deleteReservedEntity,
  type ReservedEntity,
  type ReservedEntityResult,
  upsertReservedEntity,
} from './service/reserved-entities.js';
export type {
  AuthorizationDeclaration,
  CatalogOperationHandlerParams,
  CatalogOperationResult,
  DefineCatalogOperationOptions,
} from './service/pipeline.js';
export { withApiErrors } from './api/errors.js';
export type { CatalogContext } from './domain/context.js';
export {
  invalidField,
  isIconName,
  isReadableText,
  limitExceeded,
  parseLabel,
  parseObject,
} from './domain/customization-document.js';
export { parseBlueprintIdentifier, parsePropertyIdentifier } from './domain/identifiers.js';
export { parsePropertyDefinition, type PropertyDefinition } from './domain/property-schema.js';
export { withIssuePaths } from './domain/errors.js';
export { decodeCursor, encodeCursor, invalidCursor, UUID_PATTERN } from './domain/pagination.js';
export { pgErrorInfo, UNIQUE_VIOLATION_SQLSTATE } from './persistence/db-errors.js';
export { readEntityIds, type ReadEntityIdsParams } from './persistence/entities-repository.js';
