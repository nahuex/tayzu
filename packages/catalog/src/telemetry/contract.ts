/**
 * Task 6.1 (openspec/changes/archive/2026-09-28-001-catalog-core/tasks.md): the executable
 * mirror of design.md's "Observability contract" section. This is the single
 * source of every span, metric, log event, SLI and sampling-exemption name
 * the catalog declares: `otel-smoke-check` (task 10.x) and the
 * `observability-auditor` subagent both check the running system against
 * these names, and nothing outside this module invents a new one.
 *
 * This module is pure data: it creates no tracer, meter or logger (that is
 * `./instruments.ts`), so importing it never pulls the OTel SDK into the
 * catalog, even through `@tayzu/observability`'s `./semconv` subpath, which
 * itself has no imports.
 */
import { sharedAttributeKeys } from '@tayzu/observability/semconv';

/**
 * 043 Q107, Q113, Q119: the value of `tayzu.catalog.entity.identifier`,
 * `tayzu.catalog.resource.identifier` and the Cerbos `resource.id` for an
 * entity of the reserved `_user` blueprint, whose identifier is an email.
 */
export const USER_ENTITY_IDENTIFIER_PLACEHOLDER = '_user_redacted';

/** design.md, "Instrumentation scope": tracer and meter name. */
export const INSTRUMENTATION_SCOPE_NAME = '@tayzu/catalog';

/**
 * design.md, "Common attributes": the four attributes every *operation* span
 * carries, in addition to each span's own required and conditional
 * attributes.
 */
export const COMMON_OPERATION_SPAN_ATTRIBUTES: readonly string[] = [
  sharedAttributeKeys.tenantId,
  sharedAttributeKeys.actorType,
  sharedAttributeKeys.actorId,
  'tayzu.catalog.operation',
];

/** `'operation'`: one per catalog operation. `'child'`: a nested span within one. */
export type SpanKind = 'operation' | 'child';

export interface SpanContract {
  readonly name: string;
  readonly kind: SpanKind;
  /** In addition to `COMMON_OPERATION_SPAN_ATTRIBUTES` for an `'operation'` span. */
  readonly requiredAttributes: readonly string[];
  readonly conditionalAttributes: readonly string[];
}

/** design.md, "Observability contract" -> Spans table. */
export const SPANS: readonly SpanContract[] = [
  {
    name: 'catalog.blueprint.create',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.blueprint.get',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.blueprint.list',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.page.size'],
    conditionalAttributes: ['tayzu.catalog.result.count'],
  },
  {
    name: 'catalog.blueprint.update',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: ['tayzu.catalog.compatibility.violation.count'],
  },
  {
    name: 'catalog.blueprint.delete',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.entity.create',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier', 'tayzu.catalog.entity.identifier'],
    conditionalAttributes: ['tayzu.catalog.relation.target.count'],
  },
  {
    name: 'catalog.entity.upsert',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.entity.identifier',
      'tayzu.catalog.upsert.mode',
    ],
    conditionalAttributes: ['tayzu.catalog.mutation'],
  },
  {
    name: 'catalog.entity.get',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier', 'tayzu.catalog.entity.identifier'],
    conditionalAttributes: [],
  },
  {
    // 056 design, Observability contract: how many, never which ones. A refused list has no answer.
    name: 'catalog.entity.compare',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.compare.count'],
    conditionalAttributes: ['tayzu.catalog.compare.unchanged'],
  },
  {
    name: 'catalog.entity.list',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.page.size',
      // 003-catalog-ui-core design, Spans table.
      'tayzu.catalog.sort.field',
      'tayzu.catalog.sort.order',
    ],
    conditionalAttributes: ['tayzu.catalog.result.count'],
  },
  {
    // 003-catalog-ui-core design, Spans table: the cross-blueprint search.
    name: 'catalog.entity.search',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.search.query_length', 'tayzu.catalog.page.size'],
    conditionalAttributes: ['tayzu.catalog.result.count'],
  },
  {
    // 005-search-and-query design, Observability contract: the size of the filter, never its text.
    name: 'catalog.entity.query',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.page.size',
      'tayzu.catalog.sort.field',
      'tayzu.catalog.sort.order',
    ],
    // The two counts are absent when the shape of the filter is refused.
    conditionalAttributes: [
      'tayzu.catalog.filter.rule.count',
      'tayzu.catalog.filter.relation.count',
      'tayzu.catalog.result.count',
    ],
  },
  {
    // 011 design, Observability contract: how many values, never of which properties.
    name: 'catalog.entity.computed',
    kind: 'operation',
    requiredAttributes: [],
    // The count is absent when the input is refused, and the outcome when nothing was worked out.
    conditionalAttributes: ['tayzu.catalog.computed.count', 'tayzu.catalog.computed.outcome'],
  },
  {
    name: 'catalog.entity.delete',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.entity.identifier',
      'tayzu.catalog.detach_references',
    ],
    conditionalAttributes: ['tayzu.catalog.detached.count'],
  },
  {
    name: 'catalog.entity.status.write',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.entity.identifier',
      'tayzu.catalog.status.source',
    ],
    conditionalAttributes: ['tayzu.catalog.relation.target.count'],
  },
  {
    name: 'catalog.entity.related.list',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.entity.identifier',
      'tayzu.catalog.related.direction',
      'tayzu.catalog.related.scope',
    ],
    conditionalAttributes: ['tayzu.catalog.result.count'],
  },
  // 012-scorecards-core design, Observability contract.
  {
    name: 'catalog.scorecard.list',
    kind: 'operation',
    requiredAttributes: [],
    conditionalAttributes: ['tayzu.catalog.blueprint.identifier'],
  },
  {
    name: 'catalog.scorecard.get',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.scorecard.identifier',
    ],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.scorecard.create',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.scorecard.identifier',
    ],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.scorecard.update',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.scorecard.identifier',
    ],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.scorecard.delete',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.scorecard.identifier',
    ],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.scorecard.summary',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.scorecard.identifier',
    ],
    conditionalAttributes: ['tayzu.catalog.scorecard.rule.count'],
  },
  {
    name: 'catalog.scorecard.ofEntity',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: ['tayzu.catalog.scorecard.rule.count'],
  },
  {
    name: 'catalog.scorecard.levels',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: ['tayzu.catalog.scorecard.rule.count', 'tayzu.catalog.result.count'],
  },
  // 057 design, Observability contract.
  {
    name: 'catalog.rule_deadline.ofEntity',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.rule_deadline.list',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.scorecard.identifier',
    ],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.rule_exception.ask',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.scorecard.identifier',
    ],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.rule_exception.list',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.scorecard.identifier',
    ],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.rule_exception.withdraw',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.scorecard.identifier',
    ],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.rule_exception.approve',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.scorecard.identifier',
    ],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.rule_exception.reject',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.scorecard.identifier',
    ],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.rule_exception.revoke',
    kind: 'operation',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.scorecard.identifier',
    ],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.rule_exception.waiting',
    kind: 'operation',
    requiredAttributes: [],
    conditionalAttributes: [],
  },
  // 013 design, Observability contract.
  {
    name: 'catalog.scorecard_group.list',
    kind: 'operation',
    requiredAttributes: [],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.scorecard_group.get',
    kind: 'operation',
    requiredAttributes: [],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.scorecard_group.create',
    kind: 'operation',
    requiredAttributes: [],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.scorecard_group.update',
    kind: 'operation',
    requiredAttributes: [],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.scorecard_group.delete',
    kind: 'operation',
    requiredAttributes: [],
    conditionalAttributes: [],
  },
  // 014-governance-and-policy-simulation design, Observability contract.
  ...['get', 'set', 'explain'].map((operation): SpanContract => ({
    name: `catalog.blueprint.permissions.${operation}`,
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: ['tayzu.catalog.permissions.listed'],
  })),
  // 015-platform-admin-audit-log design, Observability contract.
  {
    name: 'catalog.audit_log.list',
    kind: 'operation',
    requiredAttributes: [],
    conditionalAttributes: ['tayzu.catalog.result.count', 'tayzu.catalog.audit_log.filters'],
  },
  {
    name: 'catalog.audit_log.of_entity',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: ['tayzu.catalog.result.count'],
  },
  {
    // 047-catalog-ui-customization design, Spans table.
    name: 'catalog.layout.get',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.layout.set',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.layout.reset',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.view.list',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.view.get',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: ['tayzu.catalog.view.visibility'],
  },
  {
    name: 'catalog.view.create',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: ['tayzu.catalog.view.visibility'],
  },
  {
    name: 'catalog.view.update',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: ['tayzu.catalog.view.visibility'],
  },
  {
    name: 'catalog.view.delete',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: ['tayzu.catalog.view.visibility'],
  },
  {
    name: 'catalog.appearance.get',
    kind: 'operation',
    requiredAttributes: [],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.appearance.set',
    kind: 'operation',
    requiredAttributes: [],
    conditionalAttributes: [],
  },
  {
    // 053-teams-and-membership design, Observability contract.
    name: 'catalog.team.create',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.team.identifier'],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.team.update',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.team.identifier'],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.team.delete',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.team.identifier'],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.team.member.add',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.team.identifier'],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.team.member.remove',
    kind: 'operation',
    requiredAttributes: ['tayzu.catalog.team.identifier'],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.schema.compile',
    kind: 'child',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier', 'tayzu.catalog.blueprint.version'],
    conditionalAttributes: [],
  },
  {
    name: 'catalog.blueprint.compatibility_check',
    kind: 'child',
    requiredAttributes: [
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.compatibility.entities_checked',
    ],
    conditionalAttributes: ['tayzu.catalog.compatibility.violation.count'],
  },
  {
    name: 'catalog.entity.validate',
    kind: 'child',
    requiredAttributes: ['tayzu.catalog.blueprint.identifier'],
    conditionalAttributes: ['tayzu.catalog.validation.issue.count'],
  },
  {
    name: 'catalog.relations.resolve',
    kind: 'child',
    requiredAttributes: ['tayzu.catalog.relation.target.count'],
    conditionalAttributes: ['tayzu.catalog.relation.missing.count'],
  },
  {
    // 013 design D3: one step of the pass over the entities of a tenant. No operation calls it.
    name: 'catalog.rule_result.refresh',
    kind: 'child',
    requiredAttributes: [sharedAttributeKeys.tenantId],
    // A step that failed has only its code.
    conditionalAttributes: [
      'tayzu.catalog.rule_result.entities',
      'tayzu.catalog.rule_result.changed',
      'tayzu.catalog.rule_result.reason',
      'error.type',
    ],
  },
  {
    // 011 design D4: one step over the calculations of a tenant. No operation calls it.
    name: 'catalog.calculations.turn',
    kind: 'child',
    requiredAttributes: [sharedAttributeKeys.tenantId],
    // A step that failed has only its code.
    conditionalAttributes: [
      'tayzu.catalog.calculations.outcome',
      'tayzu.catalog.calculations.entities',
      'error.type',
    ],
  },
  {
    // 060 design D2: one step over the timers of a tenant that ended. No operation calls it.
    name: 'catalog.timers.turn',
    kind: 'child',
    requiredAttributes: [sharedAttributeKeys.tenantId],
    conditionalAttributes: ['tayzu.catalog.timers.count', 'error.type'],
  },
  {
    // 057 design D2: one step of the loop that keeps the dates of the rules of a tenant. No operation calls it.
    name: 'catalog.rule_deadlines.refresh',
    kind: 'child',
    requiredAttributes: [sharedAttributeKeys.tenantId],
    conditionalAttributes: ['tayzu.catalog.rule_deadlines.count', 'error.type'],
  },
  {
    // 057 design D3: one step over the dates of a tenant that came. No operation calls it.
    name: 'catalog.rule_deadlines.turn',
    kind: 'child',
    requiredAttributes: [sharedAttributeKeys.tenantId],
    conditionalAttributes: ['tayzu.catalog.rule_deadlines.count', 'error.type'],
  },
];

export type MetricInstrumentType = 'counter' | 'histogram';

export interface MetricContract {
  readonly name: string;
  readonly instrumentType: MetricInstrumentType;
  readonly unit: string;
  /** The *complete* allowed set (design.md's cardinality guard): no other key may appear. */
  readonly attributes: readonly string[];
}

/** design.md, "Observability contract" -> Metrics table. */
export const METRICS: readonly MetricContract[] = [
  {
    name: 'tayzu.catalog.operation.duration',
    instrumentType: 'histogram',
    unit: 's',
    attributes: [
      'tayzu.catalog.operation',
      'tayzu.catalog.outcome',
      'error.type',
      sharedAttributeKeys.tenantId,
      sharedAttributeKeys.actorType,
    ],
  },
  {
    name: 'tayzu.catalog.entity.mutations',
    instrumentType: 'counter',
    unit: '{mutation}',
    attributes: [
      sharedAttributeKeys.tenantId,
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.mutation',
      sharedAttributeKeys.actorType,
    ],
  },
  {
    name: 'tayzu.catalog.blueprint.mutations',
    instrumentType: 'counter',
    unit: '{mutation}',
    attributes: [
      sharedAttributeKeys.tenantId,
      'tayzu.catalog.mutation',
      sharedAttributeKeys.actorType,
    ],
  },
  {
    name: 'tayzu.catalog.validation.failures',
    instrumentType: 'counter',
    unit: '{failure}',
    attributes: [sharedAttributeKeys.tenantId, 'tayzu.catalog.operation', 'error.type'],
  },
  {
    // 005-search-and-query design, Observability contract: `duration` or `concurrency`.
    name: 'tayzu.catalog.query.refusals',
    instrumentType: 'counter',
    unit: '{query}',
    attributes: ['tayzu.catalog.query.refusal.reason'],
  },
  {
    name: 'tayzu.catalog.context.rejections',
    instrumentType: 'counter',
    unit: '{rejection}',
    attributes: ['tayzu.catalog.operation', 'tayzu.catalog.context.reason'],
  },
  {
    name: 'tayzu.catalog.schema.cache.lookups',
    instrumentType: 'counter',
    unit: '{lookup}',
    attributes: ['tayzu.cache.result'],
  },
  {
    name: 'tayzu.catalog.schema.compile.duration',
    instrumentType: 'histogram',
    unit: 's',
    attributes: [],
  },
  {
    name: 'tayzu.catalog.rule_result.changes',
    instrumentType: 'counter',
    unit: '{change}',
    attributes: ['tayzu.catalog.rule_result'],
  },
  {
    name: 'tayzu.catalog.rule_result.lag',
    instrumentType: 'histogram',
    unit: 's',
    attributes: [],
  },
  {
    name: 'tayzu.catalog.calculations',
    instrumentType: 'counter',
    unit: '{calculation}',
    attributes: ['tayzu.catalog.calculations.outcome'],
  },
  {
    name: 'tayzu.catalog.calculations.lag',
    instrumentType: 'histogram',
    unit: 's',
    attributes: [],
  },
  {
    name: 'tayzu.catalog.timers',
    instrumentType: 'counter',
    unit: '{timer}',
    attributes: ['tayzu.catalog.timers.outcome'],
  },
  {
    name: 'tayzu.catalog.timers.lag',
    instrumentType: 'histogram',
    unit: 's',
    attributes: [],
  },
  {
    name: 'tayzu.catalog.rule_deadlines',
    instrumentType: 'counter',
    unit: '{notice}',
    attributes: ['tayzu.catalog.rule_deadlines.notice'],
  },
  {
    name: 'tayzu.catalog.rule_exceptions',
    instrumentType: 'counter',
    unit: '{exception}',
    attributes: ['tayzu.catalog.rule_exceptions.outcome'],
  },
  {
    name: 'tayzu.catalog.rule_deadlines.lag',
    instrumentType: 'histogram',
    unit: 's',
    attributes: [],
  },
];

export type LogSeverity = 'INFO' | 'WARN' | 'ERROR';

export interface LogEventContract {
  readonly name: string;
  readonly severity: LogSeverity;
  readonly attributes: readonly string[];
}

/** design.md, "Observability contract" -> Log events table. */
export const LOG_EVENTS: readonly LogEventContract[] = [
  {
    name: 'catalog.audit.mutation',
    severity: 'INFO',
    attributes: [
      sharedAttributeKeys.tenantId,
      sharedAttributeKeys.actorType,
      sharedAttributeKeys.actorId,
      sharedAttributeKeys.actorOnBehalfOfType,
      sharedAttributeKeys.actorOnBehalfOfId,
      'tayzu.catalog.mutation',
      'tayzu.catalog.resource.kind',
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.resource.identifier',
      'tayzu.catalog.version',
      'tayzu.catalog.change_event.seq',
      // 047 design D9: present only for a `saved_view`.
      'tayzu.catalog.view.visibility',
      // 057 design D5: present only for a `rule_exception`.
      'tayzu.catalog.rule_exception.state',
      'tayzu.catalog.rule_exception.until',
      'tayzu.catalog.rule_exception.entity.id',
      'tayzu.catalog.rule_exception.scorecard.id',
      'tayzu.catalog.rule_exception.asked_by.type',
      'tayzu.catalog.rule_exception.asked_by.id',
      // 014 design D5: present only for a `blueprint_permissions`. Internal ids, never an email.
      'tayzu.catalog.permissions.changed',
      'tayzu.catalog.permissions.added',
      'tayzu.catalog.permissions.removed',
    ],
  },
  {
    // 014 design D4: who asked what somebody can do. `person.id` is the internal id.
    name: 'catalog.audit.permissions_explained',
    severity: 'INFO',
    attributes: [
      sharedAttributeKeys.tenantId,
      sharedAttributeKeys.actorType,
      sharedAttributeKeys.actorId,
      sharedAttributeKeys.actorOnBehalfOfType,
      sharedAttributeKeys.actorOnBehalfOfId,
      'tayzu.catalog.blueprint.identifier',
      'tayzu.catalog.permissions.person.id',
    ],
  },
  {
    // 015 design D4: who read the audit log, and the names of the filters, never their values.
    name: 'catalog.audit.log_read',
    severity: 'INFO',
    attributes: [
      sharedAttributeKeys.tenantId,
      sharedAttributeKeys.actorType,
      sharedAttributeKeys.actorId,
      'tayzu.catalog.audit_log.filters',
    ],
  },
  {
    name: 'catalog.security.context_rejected',
    severity: 'WARN',
    attributes: ['tayzu.catalog.operation', 'tayzu.catalog.context.reason'],
  },
  {
    name: 'catalog.security.reserved_identifier_denied',
    severity: 'WARN',
    attributes: [
      sharedAttributeKeys.tenantId,
      sharedAttributeKeys.actorType,
      sharedAttributeKeys.actorId,
      'tayzu.catalog.blueprint.identifier',
    ],
  },
  {
    // 053 design, Observability contract: `entity.id` is the internal id, never the email.
    name: 'catalog.security.team_membership_changed',
    severity: 'WARN',
    attributes: [
      sharedAttributeKeys.tenantId,
      sharedAttributeKeys.actorType,
      sharedAttributeKeys.actorId,
      'tayzu.catalog.team.identifier',
      'tayzu.catalog.team.change',
      'tayzu.catalog.entity.id',
    ],
  },
  {
    name: 'catalog.security.team_deleted',
    severity: 'WARN',
    attributes: [
      sharedAttributeKeys.tenantId,
      sharedAttributeKeys.actorType,
      sharedAttributeKeys.actorId,
      'tayzu.catalog.team.identifier',
      'tayzu.catalog.team.members_removed',
    ],
  },
  {
    name: 'catalog.internal_error',
    severity: 'ERROR',
    attributes: [
      'tayzu.catalog.operation',
      'exception.type',
      'db.response.status_code',
      'tayzu.db.constraint',
      'exception.stacktrace',
    ],
  },
  {
    name: 'catalog.rule_result.first_done',
    severity: 'INFO',
    attributes: [sharedAttributeKeys.tenantId, 'tayzu.catalog.rule_result.entities'],
  },
  {
    name: 'catalog.rule_result.failed',
    severity: 'ERROR',
    attributes: [sharedAttributeKeys.tenantId, 'error.type'],
  },
  {
    name: 'catalog.rule_deadlines.failed',
    severity: 'ERROR',
    attributes: [sharedAttributeKeys.tenantId, 'error.type'],
  },
  {
    name: 'catalog.calculations_failed',
    severity: 'WARN',
    attributes: [sharedAttributeKeys.tenantId, 'tayzu.catalog.calculations.count'],
  },
];

export interface SliDefinition {
  readonly metric: string;
  readonly dimensions: readonly string[];
  /** The design's own wording, transcribed verbatim (markdown code spans removed). */
  readonly definition: string;
}

/** design.md, "SLIs". Both are derived from `tayzu.catalog.operation.duration`; no new instrument. */
export const SLIS: { readonly availability: SliDefinition; readonly latency: SliDefinition } = {
  availability: {
    metric: 'tayzu.catalog.operation.duration',
    dimensions: ['tayzu.catalog.operation', sharedAttributeKeys.tenantId],
    definition:
      'the share of operations whose tayzu.catalog.outcome is not server_error. ' +
      'client_error counts as available, because it is the catalog correctly rejecting bad input.',
  },
  latency: {
    metric: 'tayzu.catalog.operation.duration',
    dimensions: ['tayzu.catalog.operation', sharedAttributeKeys.tenantId],
    definition: 'p99 of tayzu.catalog.operation.duration for successful operations.',
  },
};

/**
 * design.md, "Sampling exemption": `catalog.audit.*`, every
 * `catalog.security.*` event, and the two counters T5b alerts on MUST be
 * exempt from sampling and from filter or drop rules in any downstream
 * telemetry pipeline. `catalog.internal_error` is deliberately not named
 * here (it is not part of design.md's sampling-exemption paragraph).
 */
export const SAMPLING_EXEMPT_SIGNALS: readonly string[] = [
  'catalog.audit.mutation',
  'catalog.audit.permissions_explained',
  'catalog.audit.log_read',
  'catalog.security.context_rejected',
  'catalog.security.reserved_identifier_denied',
  'catalog.security.team_membership_changed',
  'catalog.security.team_deleted',
  'tayzu.catalog.context.rejections',
  'tayzu.catalog.validation.failures',
];
