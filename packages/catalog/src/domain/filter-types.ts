/**
 * The filter language: as written (`Filter`) and as checked against a
 * blueprint (`ResolvedGroup`), which is what the SQL compiler reads.
 * 005 design D1 to D4.
 */
import type { FilterOperator } from './filter-operators.js';

export type Combinator = 'and' | 'or';

export interface Filter {
  combinator: Combinator;
  rules: FilterRule[];
}

/** A `value` stays `unknown` until the blueprint says which type it must have. */
export type FilterRule =
  Filter | PropertyRule | RelationRule | RelatedToRule | PathRule | ScorecardFilterRule;

export interface PropertyRule {
  property: string;
  operator: FilterOperator;
  value?: unknown;
}

export interface RelationRule {
  relation: string;
  operator: FilterOperator;
  value?: unknown;
}

export type Direction = 'upstream' | 'downstream';

export interface RelatedToRule {
  operator: 'relatedTo';
  blueprint: string;
  value?: unknown;
  direction?: Direction;
  required?: boolean;
}

export type PathStep = string | { relation: string; maxHops?: number };

export interface PathRule {
  property: { path: PathStep[]; fromBlueprint?: string };
  operator: 'matchAny';
  value?: unknown;
}

/** The level of an entity, or with `scorecardRule`, whether it passes that rule (012 design D5). */
export interface ScorecardFilterRule {
  scorecard: string;
  scorecardRule?: string;
  operator: FilterOperator;
  value?: unknown;
}

/** What a filter needs to know of a scorecard of the blueprint. */
export interface FilterScorecard {
  levels: { title: string }[];
  /** Absent when only the server knows them. */
  rules?: { identifier: string }[];
}

/**
 * The part of a parsed blueprint definition that a filter needs. Structural,
 * because `blueprint-definition.ts` reaches a package and the app cannot.
 */
export interface FilterBlueprint {
  identifier: string;
  schema: FilterPropertySchema;
  statusSchema?: FilterPropertySchema;
  relations: Record<string, { target: string }>;
  /** What Tayzu works out, as a blueprint is read (011 design D6). Only the server has the plan. */
  computed?: Record<string, { property: FilterPropertyDefinition; plan?: ComputedPlan }>;
}

/** How a property is worked out. `ComputedProperty` of `computed-resolve.ts`, that the app cannot reach. */
export interface ComputedPlan {
  readonly kind: 'mirror' | 'calculation' | 'aggregation';
  /** A hash of its definition. With another one, it is another property. */
  readonly basis: string;
}

export interface FilterPropertySchema {
  properties: Record<string, FilterPropertyDefinition>;
}

export type FilterPropertyDefinition =
  | { type: 'string'; format?: string }
  | { type: 'number' | 'integer' | 'boolean' | 'object' }
  | { type: 'array'; items: { type: 'string' | 'number' | 'integer' | 'boolean' } };

export type ResolvedRule =
  | ResolvedGroup
  | ResolvedProperty
  | ResolvedRelation
  | ResolvedRelatedTo
  | ResolvedPath
  | ResolvedScorecardLevel
  | ResolvedScorecardRule;

export interface ResolvedGroup {
  kind: 'group';
  combinator: Combinator;
  rules: ResolvedRule[];
}

export type StoredType = 'text' | 'number' | 'boolean' | 'date' | 'list' | 'object';

export type ResolvedField =
  | {
      source: 'spec' | 'status';
      name: string;
      valueType: StoredType;
    }
  | {
      /** Tayzu works it out (011 design D2). */
      source: 'computed';
      name: string;
      valueType: StoredType;
      plan?: ComputedPlan;
    }
  | {
      source: 'meta';
      name: 'identifier' | 'title' | 'createdAt' | 'updatedAt' | 'createdBy' | 'updatedBy' | 'team';
    };

export type PlainValue = string | number | boolean;

export interface ResolvedProperty {
  kind: 'property';
  field: ResolvedField;
  operator: FilterOperator;
  /** Absent for `isEmpty` and `isNotEmpty`. */
  value?: PlainValue | Date | PlainValue[] | DateRange | ContextValue;
}

/** `from` is always inclusive. */
export interface DateRange {
  from: Date;
  to: Date;
  toInclusive: boolean;
}

/** Who is asking. The server fills it in from the trusted context. */
export interface ContextValue {
  context: 'user' | 'userTeams';
}

export interface ResolvedRelation {
  kind: 'relation';
  relation: string;
  operator: FilterOperator;
  value?: string | string[] | ContextValue;
}

export interface ResolvedRelatedTo {
  kind: 'relatedTo';
  blueprint: string;
  values: string[] | ContextValue;
  direction?: Direction;
  required?: boolean;
}

export interface ResolvedPath {
  kind: 'path';
  /** Set when the path starts at another blueprint and leads to the results. */
  from?: string;
  /** `maxHops` is 1 for a plain step. */
  steps: { relation: string; maxHops: number }[];
  values: string[] | ContextValue;
}

export interface ResolvedScorecardLevel {
  kind: 'scorecard';
  scorecard: string;
  operator: FilterOperator;
  /** Their indexes. */
  levels: number[];
}

export interface ResolvedScorecardRule {
  kind: 'scorecardRule';
  scorecard: string;
  rule: string;
  passed: boolean;
}
