/**
 * Task 2.4 (openspec/changes/archive/2026-10-15-002-auth-and-rbac/design.md, "Observability
 * contract"): the executable mirror of the design's auth-related spans,
 * metrics and log events, following the same pattern
 * `packages/catalog/src/telemetry/contract.ts` established for 001. Only the
 * names this task's own signals need are declared here; later tasks (2.5
 * onward) extend this file as their own operations start emitting.
 *
 * This module is pure data: it creates no tracer, meter or logger (that is
 * `./instruments.ts`), so importing it never pulls the OTel SDK into
 * `@tayzu/auth`, even through `@tayzu/observability`'s `./semconv` subpath,
 * which itself has no imports.
 */
import { sharedAttributeKeys } from '@tayzu/observability/semconv';

/** design.md, "Observability contract": tracer, meter and logger name. */
export const INSTRUMENTATION_SCOPE_NAME = '@tayzu/auth';

export interface SpanContract {
  readonly name: string;
  /** Attribute keys every span of this name carries. */
  readonly requiredAttributes: readonly string[];
  /** Attribute keys recorded only when the operation reaches that outcome. */
  readonly conditionalAttributes: readonly string[];
}

/** design.md, "Observability contract" -> Spans table. */
export const SPANS: readonly SpanContract[] = [
  {
    name: 'auth.token.exchange',
    requiredAttributes: ['tayzu.auth.credential.kind'],
    conditionalAttributes: [],
  },
  {
    name: 'auth.session.step_up_check',
    requiredAttributes: ['tayzu.auth.method'],
    conditionalAttributes: ['tayzu.auth.step_up.fresh'],
  },
  {
    name: 'auth.sso.callback',
    requiredAttributes: ['tayzu.auth.method'],
    conditionalAttributes: ['tayzu.auth.sso.outcome'],
  },
  {
    name: 'auth.backchannel_logout.received',
    requiredAttributes: [],
    conditionalAttributes: ['tayzu.auth.backchannel_logout.outcome'],
  },
  // 046 design D12 (Q31, N16): one span per run of the `auth.rate_limit` prune job. No key,
  // count per key, address, client id or SQL text; `error.type` only on failure.
  {
    name: 'auth.rate_limit.prune',
    requiredAttributes: [],
    conditionalAttributes: ['error.type'],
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
    name: 'tayzu.auth.mfa.events',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: ['tayzu.auth.event'],
  },
  {
    name: 'tayzu.auth.session.events',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: ['tayzu.auth.event'],
  },
  {
    name: 'tayzu.auth.sso.events',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: ['tayzu.auth.event'],
  },
  {
    name: 'tayzu.auth.backchannel_logout.events',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: ['tayzu.auth.backchannel_logout.outcome'],
  },
  {
    name: 'tayzu.auth.account_link.events',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: ['tayzu.auth.event', 'tayzu.auth.link.actor'],
  },
  {
    name: 'tayzu.auth.rate_limit.events',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: ['tayzu.auth.rate_limit.scope'],
  },
  {
    name: 'tayzu.auth.step_up.required',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: ['tayzu.catalog.operation'],
  },
  {
    name: 'tayzu.auth.token.exchanges',
    instrumentType: 'counter',
    unit: '{exchange}',
    attributes: ['tayzu.auth.credential.kind', 'tayzu.auth.exchange.outcome'],
  },
  {
    name: 'tayzu.auth.token.revocation_checks',
    instrumentType: 'counter',
    unit: '{check}',
    attributes: ['tayzu.auth.credential.kind', 'tayzu.auth.revocation.result'],
  },
  // 046 design D12 (Q31, N16): records deleted by the prune job, and its runs by outcome
  // (the missed-run, capped-run and failed-run alerts).
  {
    name: 'tayzu.auth.rate_limit.pruned',
    instrumentType: 'counter',
    unit: '{record}',
    attributes: [],
  },
  {
    name: 'tayzu.auth.rate_limit.prune_runs',
    instrumentType: 'counter',
    unit: '{run}',
    attributes: ['tayzu.auth.rate_limit.prune.outcome'],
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
    name: 'auth.security.login_succeeded',
    severity: 'INFO',
    attributes: [sharedAttributeKeys.tenantId, sharedAttributeKeys.actorId],
  },
  {
    name: 'auth.security.step_up_succeeded',
    severity: 'INFO',
    attributes: [sharedAttributeKeys.tenantId, sharedAttributeKeys.actorId, 'tayzu.auth.method'],
  },
  {
    name: 'auth.security.login_failed',
    severity: 'WARN',
    attributes: ['tayzu.auth.failure_reason'],
  },
  {
    name: 'auth.security.rate_limited',
    severity: 'WARN',
    attributes: ['tayzu.auth.rate_limit.scope'],
  },
  {
    name: 'auth.security.session_revoked',
    severity: 'INFO',
    attributes: [
      sharedAttributeKeys.tenantId,
      sharedAttributeKeys.actorId,
      'tayzu.auth.revocation.reason',
    ],
  },
  {
    name: 'auth.security.step_up_required',
    severity: 'WARN',
    attributes: [
      sharedAttributeKeys.tenantId,
      sharedAttributeKeys.actorId,
      'tayzu.catalog.operation',
    ],
  },
  {
    name: 'auth.security.step_up_insufficient',
    severity: 'WARN',
    attributes: [sharedAttributeKeys.tenantId, sharedAttributeKeys.actorId, 'tayzu.auth.method'],
  },
  {
    name: 'auth.security.account_linked',
    severity: 'INFO',
    attributes: [
      sharedAttributeKeys.tenantId,
      sharedAttributeKeys.actorId,
      'tayzu.auth.link.actor',
    ],
  },
  {
    name: 'auth.security.account_unlinked',
    severity: 'INFO',
    attributes: [
      sharedAttributeKeys.tenantId,
      sharedAttributeKeys.actorId,
      'tayzu.auth.link.actor',
    ],
  },
  {
    name: 'auth.security.token_exchange_failed',
    severity: 'WARN',
    attributes: ['tayzu.auth.credential.kind'],
  },
  {
    name: 'auth.security.revoked_token_rejected',
    severity: 'WARN',
    attributes: [sharedAttributeKeys.tenantId, 'tayzu.auth.credential.kind'],
  },
  {
    name: 'auth.security.sso_sign_in_failed',
    severity: 'WARN',
    attributes: ['tayzu.auth.failure_reason'],
  },
  {
    name: 'auth.security.backchannel_logout_received',
    severity: 'INFO',
    attributes: ['tayzu.auth.backchannel_logout.outcome'],
  },
  // 003 design "Observability contract" -> Log events (Q29): a failed Visma Connect
  // re-authorization callback. No tenant: an unknown or expired state is bound to none.
  {
    name: 'auth.security.reauthorization_failed',
    severity: 'WARN',
    attributes: ['tayzu.auth.reauthorization.reason'],
  },
  // 048 design D12 (Q17): a rejected `/organization/set-active`. The organization id the
  // caller supplied is never an attribute; no tenant, since the switch did not happen.
  {
    name: 'auth.security.active_organization_rejected',
    severity: 'WARN',
    attributes: [sharedAttributeKeys.actorId, 'tayzu.auth.set_active.outcome'],
  },
  // 046 design D12 (Q31): the prune job's run outcome. A missing `prune_completed` for 26
  // hours and any `prune_failed` are alerts. No tenant: the job runs across tenants.
  {
    name: 'auth.rate_limit.prune_completed',
    severity: 'INFO',
    attributes: [],
  },
  {
    name: 'auth.rate_limit.prune_failed',
    severity: 'ERROR',
    attributes: ['error.type'],
  },
];

/**
 * The closed value sets of the bounded attributes the step-up events carry
 * (002 Q77; 003 design D11, Q27 B2 and Q29; 048 design D6, Q7 adds
 * `session_mismatch`), and the outcome of a rejected tenant switch (048
 * design D12). Mirrored in `@tayzu/authz`'s contract.
 */
export const ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>> = {
  'tayzu.auth.method': ['local', 'visma_connect'],
  'tayzu.auth.reauthorization.reason': ['invalid_state', 'exchange_failed', 'session_mismatch'],
  'tayzu.auth.set_active.outcome': ['not_member', 'other'],
};

/**
 * The closed value set of an attribute on one instrument, keyed by metric
 * name then attribute key. `tayzu.auth.event` is shared by several counters
 * with different sets, so `ATTRIBUTE_VALUES` cannot say which counter a value
 * belongs to. 002's four session events, plus `set_active_rejected` (048
 * design D12), and the prune job's run outcome (046 design D12, N16).
 * Mirrored in `@tayzu/authz`'s contract.
 */
export const METRIC_ATTRIBUTE_VALUES: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = {
  'tayzu.auth.session.events': {
    'tayzu.auth.event': [
      'login_succeeded',
      'login_failed',
      'logout',
      'session_revoked',
      'set_active_rejected',
    ],
  },
  'tayzu.auth.rate_limit.prune_runs': {
    'tayzu.auth.rate_limit.prune.outcome': ['completed', 'capped', 'failed'],
  },
};

/**
 * design.md, "Sampling exemption": every `auth.security.*` event is exempt
 * from sampling and from filter or drop rules in any downstream telemetry
 * pipeline, the same rule 001's own `catalog.security.*` events follow. The
 * prune job's `auth.rate_limit.*` events are exempt too (046 design D12).
 */
export const SAMPLING_EXEMPT_SIGNALS: readonly string[] = LOG_EVENTS.map((event) => event.name);
