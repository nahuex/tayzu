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
export { callerMay, callerMayEach } from './service/caller-may.js';
export {
  BlueprintNotFoundError,
  type EntityRef,
  type EntityToWrite,
  type EntityWriter,
  compareEntities,
  findEntity,
  isOwn,
  type MissingTargets,
  writeEntity,
  type WriteProblem,
  type WriteResult,
} from './service/write-entity.js';
export {
  type Calculations,
  CALCULATIONS_TURN_MS,
  type CalculationsStep,
  createCalculations,
} from './service/calculations.js';
export {
  closeRuleResults,
  createRuleResults,
  openRuleResults,
  type RefreshStep,
  type RuleResults,
} from './service/rule-results.js';
export { createTimers, type Timers, type TimersStep } from './service/timers.js';
export { teamsForAuthz } from '@tayzu/authz';
export { withApiErrors } from './api/errors.js';
export {
  appendAuditEvent,
  type AuditEventAuthor,
  type AuditEventRecord,
} from './persistence/audit-events.js';
export type { CatalogContext } from './domain/context.js';
export {
  invalidField,
  isIconName,
  isReadableText,
  limitExceeded,
  parseLabel,
  parseObject,
} from './domain/customization-document.js';
export {
  OWNER_TEAM_RELATION,
  parseBlueprintIdentifier,
  parsePropertyIdentifier,
  TEAM_BLUEPRINT_IDENTIFIER,
} from './domain/identifiers.js';
export { compileEntityValidator } from './domain/entity-validator.js';
export { parsePropertyDefinition, type PropertyDefinition } from './domain/property-schema.js';
export {
  type CatalogErrorIssue,
  isAuthorizationError,
  isCatalogError,
  withIssuePaths,
} from './domain/errors.js';
export {
  checkEntityFilter,
  type MatchQuery,
  readMatchingIdentifiers,
  readMatchingIdentifiersAsSystem,
} from './service/entity-matches.js';
export { type EntityInput, entityViewCheck } from './service/entity-view.js';
export { type EntityValues, readEntityValues } from './service/entity-values.js';
export { decodeCursor, encodeCursor, invalidCursor, UUID_PATTERN } from './domain/pagination.js';
export { readBlueprintIdentifiers } from './persistence/blueprints-repository.js';
export { pgErrorInfo, UNIQUE_VIOLATION_SQLSTATE } from './persistence/db-errors.js';
export { readEntityIds, type ReadEntityIdsParams } from './persistence/entities-repository.js';
export { createRuleDeadlines, type RuleDeadlines } from './service/rule-deadlines.js';
export { createRuleNotices, type RuleNotices } from './service/rule-notices.js';
