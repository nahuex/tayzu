/**
 * `CatalogLimits` (design D8): every spec default from the Conventions
 * "Default limits" table, in one object. `mergeCatalogLimits` deep-merges
 * validated deployment overrides onto the defaults. Limits are checked
 * before any expensive work (schema compilation or database writes).
 */
import { CatalogError } from './errors.js';
import { ENTITY_IDENTIFIER_PATTERN } from './identifiers.js';

const KIB = 1024;

/** Blueprint, property and relation identifiers (spec Conventions). */
const IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

export interface CatalogLimits {
  identifier: { pattern: RegExp };
  entityIdentifier: { pattern: RegExp };
  localizedText: { title: { maxLength: number }; description: { maxLength: number } };
  blueprint: {
    maxProperties: number;
    maxRelations: number;
    maxBytes: number;
    /** 060 design D1 and D4: with the format `timer`, and with `spec`. */
    maxTimers: number;
    maxPages: number;
  };
  relation: { maxManyTargets: number };
  entity: { specMaxBytes: number; statusMaxBytes: number };
  pattern: { maxLength: number };
  pagination: { defaultPageSize: number; maxPageSize: number };
  enum: { maxEntries: number };
  object: { maxNestingDepth: number };
  icon: { maxLength: number };
  formattedString: { maxLength: number };
  /** Of Markdown, YAML and Proto (060 design D4). */
  longText: { maxLength: number };
  statusSource: { pattern: RegExp };
  detach: { maxReferrers: number };
  cursor: { maxLength: number };
  search: {
    minQueryLength: number;
    maxQueryLength: number;
    defaultLimit: number;
    maxLimit: number;
  };
  /** 005 design D6. `maxHops` is the total of all the rules. */
  filter: {
    maxBytes: number;
    maxRules: number;
    maxDepth: number;
    maxRelationRules: number;
    /** 012 design D5. */
    maxScorecardRules: number;
    maxPathSteps: number;
    maxHops: number;
    maxListValues: number;
    maxTextLength: number;
  };
  /** 047 design D4; a saved view's config has the same two limits (D5). */
  layout: { maxItems: number; maxBytes: number };
  /** 047 design D5. */
  savedViews: { maxPersonalPerBlueprint: number; maxSharedPerBlueprint: number };
  /** 047 design D6. */
  appearance: { maxBytes: number };
  /** 012 design D1. */
  scorecard: {
    maxPerBlueprint: number;
    maxLevels: number;
    maxRules: number;
    /** In one query. */
    maxConditions: number;
    maxTotalConditions: number;
    /** `$team` included. */
    maxRelationConditions: number;
    maxBytes: number;
    /** In a page of the list. */
    maxPageSize: number;
    /** In one question about the levels of many. */
    maxEntities: number;
  };
  /** 057 design D4: those that wait, of one person or machine and of an organization. */
  ruleException: { maxWaitingPerAsker: number; maxWaiting: number; maxDays: number };
  /** 014 design D1: in each list, and the properties and relations that have one. */
  permissions: { maxTeams: number; maxUsers: number; maxFields: number };
  scorecardGroup: { maxPerTenant: number; maxBlueprints: number; maxBytes: number };
  /** 011 design, Limits: the properties that Tayzu works out, in one blueprint. */
  computed: {
    maxMirrors: number;
    maxCalculations: number;
    maxAggregations: number;
    maxPathSteps: number;
    maxQueryRules: number;
    maxExpressionLength: number;
    /** Of one value, and of all those of an entity. */
    maxValueBytes: number;
    maxEntityBytes: number;
    /** Of a mirror through a relation to many. */
    maxMirroredValues: number;
    /** In one question about the values of many. */
    maxEntities: number;
  };
  /** 053 design D4: the teams of one person, and of one organization. */
  team: { teamsPerUser: number; teamsPerTenant: number };
}

/** A deep-partial override tree, `RegExp` leaves left as-is (never recursed into). */
export type DeepPartialCatalogLimits = {
  [K in keyof CatalogLimits]?: CatalogLimits[K] extends { pattern: RegExp }
    ? CatalogLimits[K]
    : { [F in keyof CatalogLimits[K]]?: CatalogLimits[K][F] };
};

export const defaultCatalogLimits: CatalogLimits = {
  identifier: { pattern: IDENTIFIER_PATTERN },
  entityIdentifier: { pattern: ENTITY_IDENTIFIER_PATTERN },
  localizedText: { title: { maxLength: 256 }, description: { maxLength: 4096 } },
  blueprint: {
    maxProperties: 200,
    maxRelations: 50,
    maxBytes: 256 * KIB,
    maxTimers: 5,
    maxPages: 10,
  },
  relation: { maxManyTargets: 1000 },
  entity: { specMaxBytes: 256 * KIB, statusMaxBytes: 256 * KIB },
  pattern: { maxLength: 512 },
  pagination: { defaultPageSize: 50, maxPageSize: 500 },
  enum: { maxEntries: 500 },
  object: { maxNestingDepth: 16 },
  icon: { maxLength: 64 },
  formattedString: { maxLength: 2048 },
  longText: { maxLength: 100_000 },
  statusSource: { pattern: IDENTIFIER_PATTERN },
  detach: { maxReferrers: 1000 },
  cursor: { maxLength: 512 },
  search: { minQueryLength: 2, maxQueryLength: 100, defaultLimit: 20, maxLimit: 50 },
  filter: {
    maxBytes: 16 * KIB,
    maxRules: 50,
    maxDepth: 5,
    maxRelationRules: 5,
    maxScorecardRules: 2,
    maxPathSteps: 5,
    maxHops: 15,
    maxListValues: 100,
    maxTextLength: 256,
  },
  layout: { maxItems: 256, maxBytes: 64 * KIB },
  savedViews: { maxPersonalPerBlueprint: 50, maxSharedPerBlueprint: 50 },
  appearance: { maxBytes: 8 * KIB },
  scorecard: {
    maxPerBlueprint: 10,
    maxLevels: 10,
    maxRules: 30,
    maxConditions: 10,
    maxTotalConditions: 100,
    maxRelationConditions: 10,
    maxBytes: 32 * KIB,
    maxPageSize: 100,
    maxEntities: 100,
  },
  ruleException: { maxWaitingPerAsker: 100, maxWaiting: 1_000, maxDays: 365 },
  permissions: { maxTeams: 20, maxUsers: 50, maxFields: 50 },
  scorecardGroup: { maxPerTenant: 50, maxBlueprints: 20, maxBytes: 256 * KIB },
  computed: {
    maxMirrors: 20,
    maxCalculations: 20,
    maxAggregations: 10,
    maxPathSteps: 5,
    maxQueryRules: 20,
    maxExpressionLength: 4096,
    maxValueBytes: 4 * KIB,
    maxEntityBytes: 16 * KIB,
    maxMirroredValues: 100,
    maxEntities: 100,
  },
  team: { teamsPerUser: 50, teamsPerTenant: 500 },
};

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function invalidOverride(path: string): never {
  throw new CatalogError('CATALOG_VALIDATION_FAILED', 'Limit override is invalid', {
    issues: [{ path, message: 'Limit override must be a positive integer' }],
  });
}

/** Recursively merges `override` onto `base`, validating every numeric leaf. */
function mergeNode(base: unknown, override: unknown, path: string): unknown {
  if (override === undefined) return base;

  if (base instanceof RegExp) return base;

  if (typeof base === 'number') {
    if (!isPositiveInteger(override)) invalidOverride(path);
    return override;
  }

  if (
    typeof base === 'object' &&
    base !== null &&
    typeof override === 'object' &&
    override !== null
  ) {
    const merged: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    for (const key of Object.keys(override)) {
      merged[key] = mergeNode(
        (base as Record<string, unknown>)[key],
        (override as Record<string, unknown>)[key],
        `${path}/${key}`,
      );
    }
    return merged;
  }

  return override;
}

/** Deep-merges validated `overrides` onto `defaultCatalogLimits`. */
export function mergeCatalogLimits(overrides?: DeepPartialCatalogLimits): CatalogLimits {
  if (!overrides) return defaultCatalogLimits;
  return mergeNode(defaultCatalogLimits, overrides, '') as CatalogLimits;
}
