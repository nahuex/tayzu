/**
 * `@tayzu/catalog/pipeline` (004 design D9): what another package needs to define an operation
 * in the one pipeline, and to refer to the entities it wrote. The other exports of
 * `service/pipeline.ts` stay inside this package.
 */
export { defineCatalogOperation, PLAN_AUTHORIZED } from './service/pipeline.js';
export type {
  AuthorizationDeclaration,
  CatalogOperationHandlerParams,
  CatalogOperationResult,
  DefineCatalogOperationOptions,
} from './service/pipeline.js';
export type { CatalogContext } from './domain/context.js';
export { readEntityIds, type ReadEntityIdsParams } from './persistence/entities-repository.js';
