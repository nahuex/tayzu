/**
 * `@tayzu/catalog/pipeline` (004 design D9): what another package needs to define an operation
 * in the one pipeline, to check its input and answer its errors as this one does, and to refer to
 * the entities it wrote.
 * The other exports of `service/pipeline.ts` stay inside this package.
 */
export { defineCatalogOperation, PLAN_AUTHORIZED } from './service/pipeline.js';
export type {
  AuthorizationDeclaration,
  CatalogOperationHandlerParams,
  CatalogOperationResult,
  DefineCatalogOperationOptions,
} from './service/pipeline.js';
export { withApiErrors } from './api/errors.js';
export type { CatalogContext } from './domain/context.js';
export { invalidField, limitExceeded, parseObject } from './domain/customization-document.js';
export { withIssuePaths } from './domain/errors.js';
export { decodeCursor, encodeCursor, invalidCursor, UUID_PATTERN } from './domain/pagination.js';
export { pgErrorInfo, UNIQUE_VIOLATION_SQLSTATE } from './persistence/db-errors.js';
export { readEntityIds, type ReadEntityIdsParams } from './persistence/entities-repository.js';
