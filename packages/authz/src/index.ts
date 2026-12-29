/**
 * @tayzu/authz: the Cerbos gRPC client, the resource-kind constants (the four
 * of `002` plus `service_account` and `credential` from `043` D3), the
 * attribute builders, ownership resolution, the `PlanResources` filter and the
 * redaction helper (openspec/changes/archive/2026-10-15-002-auth-and-rbac, D7-D11).
 */
export { CERBOS_TIMEOUT_MS, createCerbosClient } from './client.js';
export type { CerbosClient, CerbosClientOptions } from './client.js';
export { RESOURCE_KINDS } from './resource-kinds.js';
export type { ResourceKind } from './resource-kinds.js';
export {
  CERBOS_PRINCIPAL_ATTRIBUTE_KEYS,
  CERBOS_RESOURCE_ATTRIBUTE_KEYS,
  buildAttributes,
  teamsForAuthz,
} from './attributes.js';
export { resolveEffectiveOwnerTeam } from './ownership-resolution.js';
export type {
  EffectiveOwnerTeam,
  OwnershipConfig,
  ResolveOwnerInput,
} from './ownership-resolution.js';
export { planToFilter } from './plan-filter.js';
export type { PlanColumnMapper, PlanFilter, QueryPlan } from './plan-filter.js';
export { MAX_RESOURCES_PER_CHECK, redactUnreadable } from './redaction.js';
export type { RedactionCandidate, RedactionResult, RedactUnreadableInput } from './redaction.js';
