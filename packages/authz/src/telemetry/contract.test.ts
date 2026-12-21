/**
 * Task 13.1 (openspec/changes/archive/2026-10-15-002-auth-and-rbac/tasks.md): `contract.ts` is
 * the executable mirror of design.md's "Observability contract" section
 * (spans, metrics, log events, sampling exemption, forbidden attributes).
 * This test transcribes every row of those tables and asserts `contract.ts`
 * states exactly the same: no more, no fewer names, and the same attribute
 * sets, instrument types, units and severities. Same pattern as 001's
 * `packages/catalog/src/telemetry/contract.test.ts`.
 *
 * ## Module under test and assumed API
 *
 * `./contract.ts` does not exist yet (red phase). Expected exports, with the
 * same shapes as `@tayzu/catalog`'s contract (minus the operation-span
 * `kind`, which design.md's 002 tables do not carry):
 *
 * ```ts
 * export interface SpanContract {
 *   readonly name: string;
 *   readonly requiredAttributes: readonly string[];
 *   readonly conditionalAttributes: readonly string[];
 * }
 * export const SPANS: readonly SpanContract[];
 *
 * export interface MetricContract {
 *   readonly name: string;
 *   readonly instrumentType: 'counter' | 'histogram';
 *   readonly unit: string;
 *   readonly attributes: readonly string[]; // the complete allowed set
 * }
 * export const METRICS: readonly MetricContract[];
 *
 * export interface LogEventContract {
 *   readonly name: string;
 *   readonly severity: 'INFO' | 'WARN' | 'ERROR';
 *   readonly attributes: readonly string[]; // conditional ones included
 * }
 * export const LOG_EVENTS: readonly LogEventContract[];
 *
 * // design.md, "Sampling exemption": every log event above.
 * export const SAMPLING_EXEMPT_SIGNALS: readonly string[];
 *
 * // design.md, "Forbidden on any signal" (attribute keys that must never appear).
 * ```
 *
 * The shared keys (`tayzu.tenant.id`, `tayzu.actor.type`, `tayzu.actor.id`)
 * must come from `@tayzu/observability/semconv` inside `contract.ts`. This
 * test compares against the literal values, so it does not itself need that
 * dependency. NOTE for the implementer: `packages/authz/package.json` does
 * not yet list `@tayzu/observability` (`workspace:*`), which `contract.ts`
 * needs.
 */
import { describe, expect, it } from 'vitest';

import * as contract from './contract.js';
import {
  LOG_EVENTS,
  METRICS,
  SAMPLING_EXEMPT_SIGNALS,
  SPANS,
  type LogEventContract,
  type MetricContract,
  type SpanContract,
} from './contract.js';

const TENANT = 'tayzu.tenant.id';
const ACTOR_TYPE = 'tayzu.actor.type';
const ACTOR_ID = 'tayzu.actor.id';
const KIND = 'tayzu.authz.resource.kind';
const ACTION = 'tayzu.authz.action';
const CRED_KIND = 'tayzu.auth.credential.kind';
const METHOD = 'tayzu.auth.method';
const AUTH_EVENT = 'tayzu.auth.event';
const LINK_ACTOR = 'tayzu.auth.link.actor';
const LOGOUT_OUTCOME = 'tayzu.auth.backchannel_logout.outcome';
const FAILURE_REASON = 'tayzu.auth.failure_reason';
const RATE_SCOPE = 'tayzu.auth.rate_limit.scope';
const OPERATION = 'tayzu.catalog.operation';
const PRUNE_OUTCOME = 'tayzu.auth.rate_limit.prune.outcome';
const ERROR_TYPE = 'error.type';

/** design.md, "Observability contract" -> Spans table, transcribed verbatim. */
const DESIGN_SPANS: readonly SpanContract[] = [
  {
    name: 'authz.check',
    requiredAttributes: [KIND, ACTION],
    conditionalAttributes: ['tayzu.authz.cerbos.call_id'],
  },
  {
    name: 'authz.plan',
    requiredAttributes: [KIND],
    conditionalAttributes: ['tayzu.authz.plan.kind'],
  },
  {
    name: 'auth.token.exchange',
    requiredAttributes: [CRED_KIND],
    conditionalAttributes: [],
  },
  {
    name: 'auth.session.step_up_check',
    requiredAttributes: [METHOD],
    conditionalAttributes: ['tayzu.auth.step_up.fresh'],
  },
  {
    name: 'auth.sso.callback',
    requiredAttributes: [METHOD],
    conditionalAttributes: ['tayzu.auth.sso.outcome'],
  },
  {
    name: 'auth.backchannel_logout.received',
    requiredAttributes: [],
    conditionalAttributes: [LOGOUT_OUTCOME],
  },
  // 046 task 10.1 (design D12, Q31, N16, "Observability contract" -> Spans), mirrored from
  // `@tayzu/auth`: "`auth.rate_limit.prune` | one per job run, `INTERNAL`, tracer `@tayzu/auth` |
  // none | `error.type` (`internal`) on failure".
  {
    name: 'auth.rate_limit.prune',
    requiredAttributes: [],
    conditionalAttributes: [ERROR_TYPE],
  },
];

/** design.md, "Observability contract" -> Metrics table, transcribed verbatim. */
const DESIGN_METRICS: readonly MetricContract[] = [
  {
    name: 'tayzu.authz.decisions',
    instrumentType: 'counter',
    unit: '{decision}',
    attributes: [TENANT, KIND, ACTION, 'tayzu.authz.decision'],
  },
  {
    name: 'tayzu.authz.check.duration',
    instrumentType: 'histogram',
    unit: 's',
    attributes: [KIND],
  },
  // 048 task 10.1 (design D11, "Observability contract" -> Metrics): "`tayzu.authz.errors` |
  // Counter, `{error}` | `tayzu.authz.resource.kind`, `tayzu.authz.action` | An
  // authorization-engine error in the identity pipeline, apart from denials (D11)".
  {
    name: 'tayzu.authz.errors',
    instrumentType: 'counter',
    unit: '{error}',
    attributes: [KIND, ACTION],
  },
  {
    name: 'tayzu.auth.session.events',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: [AUTH_EVENT],
  },
  {
    name: 'tayzu.auth.mfa.events',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: [AUTH_EVENT],
  },
  {
    name: 'tayzu.auth.step_up.required',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: [OPERATION],
  },
  {
    name: 'tayzu.auth.token.exchanges',
    instrumentType: 'counter',
    unit: '{exchange}',
    attributes: [CRED_KIND, 'tayzu.auth.exchange.outcome'],
  },
  {
    name: 'tayzu.auth.rate_limit.events',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: [RATE_SCOPE],
  },
  {
    name: 'tayzu.auth.token.revocation_checks',
    instrumentType: 'counter',
    unit: '{check}',
    attributes: [CRED_KIND, 'tayzu.auth.revocation.result'],
  },
  {
    name: 'tayzu.auth.sso.events',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: [AUTH_EVENT],
  },
  {
    name: 'tayzu.auth.account_link.events',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: [AUTH_EVENT, LINK_ACTOR],
  },
  {
    name: 'tayzu.auth.backchannel_logout.events',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: [LOGOUT_OUTCOME],
  },
  // 046 task 10.1 (design D12, Q31, N16, "Observability contract" -> Metrics), mirrored from
  // `@tayzu/auth`: "`tayzu.auth.rate_limit.pruned` | Counter, `{record}` | none | Records
  // deleted by the prune job" and "`tayzu.auth.rate_limit.prune_runs` | Counter, `{run}` |
  // `tayzu.auth.rate_limit.prune.outcome` (`completed`\|`capped`\|`failed`) | Prune runs".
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
    attributes: [PRUNE_OUTCOME],
  },
];

/** design.md, "Observability contract" -> Log events table, transcribed verbatim. */
const DESIGN_LOG_EVENTS: readonly LogEventContract[] = [
  { name: 'auth.security.login_succeeded', severity: 'INFO', attributes: [ACTOR_ID, TENANT] },
  { name: 'auth.security.login_failed', severity: 'WARN', attributes: [FAILURE_REASON] },
  {
    name: 'auth.security.session_revoked',
    severity: 'INFO',
    attributes: [TENANT, ACTOR_ID, 'tayzu.auth.revocation.reason'],
  },
  {
    name: 'catalog.security.authz_denied',
    severity: 'WARN',
    attributes: [TENANT, ACTOR_TYPE, ACTOR_ID, KIND, ACTION],
  },
  {
    name: 'auth.security.step_up_required',
    severity: 'WARN',
    attributes: [TENANT, ACTOR_ID, OPERATION],
  },
  { name: 'auth.security.token_exchange_failed', severity: 'WARN', attributes: [CRED_KIND] },
  { name: 'auth.security.rate_limited', severity: 'WARN', attributes: [RATE_SCOPE] },
  {
    name: 'auth.security.revoked_token_rejected',
    severity: 'WARN',
    attributes: [TENANT, CRED_KIND],
  },
  { name: 'auth.security.sso_sign_in_failed', severity: 'WARN', attributes: [FAILURE_REASON] },
  {
    name: 'auth.security.account_linked',
    severity: 'INFO',
    attributes: [TENANT, ACTOR_ID, LINK_ACTOR],
  },
  {
    name: 'auth.security.account_unlinked',
    severity: 'INFO',
    attributes: [TENANT, ACTOR_ID, LINK_ACTOR],
  },
  {
    name: 'auth.security.step_up_insufficient',
    severity: 'WARN',
    attributes: [TENANT, ACTOR_ID, METHOD],
  },
  {
    name: 'auth.security.backchannel_logout_received',
    severity: 'INFO',
    attributes: [LOGOUT_OUTCOME],
  },
  {
    name: 'auth.internal_error',
    severity: 'ERROR',
    attributes: ['error.type', 'db.response.status_code'],
  },
  {
    name: 'auth.security.step_up_succeeded',
    severity: 'INFO',
    attributes: [TENANT, ACTOR_ID, METHOD],
  },
  // 003 task 3.11 (design "Observability contract" -> Log events, Q29): every
  // `auth.security.*` event is mirrored here, as `@tayzu/auth`'s contract test requires.
  {
    name: 'auth.security.reauthorization_failed',
    severity: 'WARN',
    attributes: ['tayzu.auth.reauthorization.reason'],
  },
  // 048 task 10.1 (design D12, Q17, "Observability contract" -> Log events), mirrored from
  // `@tayzu/auth`: "`auth.security.active_organization_rejected` | WARN | `tayzu.actor.id`,
  // `tayzu.auth.set_active.outcome` (`not_member`|`other`)".
  {
    name: 'auth.security.active_organization_rejected',
    severity: 'WARN',
    attributes: [ACTOR_ID, 'tayzu.auth.set_active.outcome'],
  },
  // 046 task 10.1 (design D12, Q31, "Observability contract" -> Log events), mirrored from
  // `@tayzu/auth`: "`auth.rate_limit.prune_completed` | INFO | none" and
  // "`auth.rate_limit.prune_failed` | ERROR | `error.type` (`internal`)".
  { name: 'auth.rate_limit.prune_completed', severity: 'INFO', attributes: [] },
  { name: 'auth.rate_limit.prune_failed', severity: 'ERROR', attributes: [ERROR_TYPE] },
];

/**
 * design.md, "Forbidden on any signal" (002 additions): attribute keys that
 * would carry an IP, email, Visma Connect sub/sid, or a token/secret/code.
 */
const FORBIDDEN_KEY_FRAGMENTS = [
  'ip',
  'email',
  '.sub',
  '.sid',
  'session.id',
  'token.value',
  'id_token',
  'access_token',
  'logout_token',
  'secret',
  'totp',
  'backup_code',
];

function byName<T extends { readonly name: string }>(entries: readonly T[]): Map<string, T> {
  return new Map(entries.map((entry) => [entry.name, entry]));
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

describe('authz telemetry/contract.ts mirrors design.md, "Observability contract" (task 13.1)', () => {
  describe('Spans', () => {
    it('declares exactly the 7 spans the design names (002, plus 046 D12), no more and no fewer', () => {
      expect(sorted(SPANS.map((span) => span.name))).toEqual(
        sorted(DESIGN_SPANS.map((span) => span.name)),
      );
    });

    it.each(DESIGN_SPANS.map((span) => [span.name, span] as const))(
      "span %s has design.md's exact required and conditional attributes",
      (name, expected) => {
        const actual = byName(SPANS).get(name);
        expect(actual, `contract.ts must declare span ${name}`).toBeDefined();
        expect(sorted(actual?.requiredAttributes ?? [])).toEqual(
          sorted(expected.requiredAttributes),
        );
        expect(sorted(actual?.conditionalAttributes ?? [])).toEqual(
          sorted(expected.conditionalAttributes),
        );
      },
    );
  });

  describe('Metrics', () => {
    it('declares exactly the 14 metrics the design names (002, plus 048 D11 and 046 D12), no more and no fewer', () => {
      expect(sorted(METRICS.map((metric) => metric.name))).toEqual(
        sorted(DESIGN_METRICS.map((metric) => metric.name)),
      );
    });

    it.each(DESIGN_METRICS.map((metric) => [metric.name, metric] as const))(
      "metric %s has design.md's exact instrument type, unit and complete allowed attribute set",
      (name, expected) => {
        const actual = byName(METRICS).get(name);
        expect(actual, `contract.ts must declare metric ${name}`).toBeDefined();
        expect(actual?.instrumentType).toBe(expected.instrumentType);
        expect(actual?.unit).toBe(expected.unit);
        expect(sorted(actual?.attributes ?? [])).toEqual(sorted(expected.attributes));
      },
    );

    it('never lets a metric carry an actor id, credential id, IP, email, sub or sid (cardinality budget)', () => {
      for (const metric of METRICS) {
        expect(metric.attributes).not.toContain(ACTOR_ID);
        for (const attribute of metric.attributes) {
          for (const fragment of ['ip', 'email', '.sub', '.sid', 'credential.id']) {
            expect(attribute.split(/[._]/)).not.toContain(fragment.replace('.', ''));
          }
        }
      }
    });
  });

  describe('Log events', () => {
    it('declares exactly the 19 log events the design names (002, plus 003 Q29, 048 D12 and 046 D12), no more and no fewer', () => {
      expect(sorted(LOG_EVENTS.map((event) => event.name))).toEqual(
        sorted(DESIGN_LOG_EVENTS.map((event) => event.name)),
      );
    });

    it.each(DESIGN_LOG_EVENTS.map((event) => [event.name, event] as const))(
      "log event %s has design.md's exact severity and attributes",
      (name, expected) => {
        const actual = byName(LOG_EVENTS).get(name);
        expect(actual, `contract.ts must declare log event ${name}`).toBeDefined();
        expect(actual?.severity).toBe(expected.severity);
        expect(sorted(actual?.attributes ?? [])).toEqual(sorted(expected.attributes));
      },
    );

    it('no span, metric or log event declares an attribute the design forbids on any signal', () => {
      const all = [
        ...SPANS.flatMap((s) => [...s.requiredAttributes, ...s.conditionalAttributes]),
        ...METRICS.flatMap((m) => m.attributes),
        ...LOG_EVENTS.flatMap((e) => e.attributes),
      ];
      expect(all.length).toBeGreaterThan(0);
      for (const attribute of all) {
        const segments = attribute.split(/[._]/);
        for (const fragment of FORBIDDEN_KEY_FRAGMENTS) {
          const token = fragment.replace(/^\./, '');
          if (!token.includes('.')) {
            expect(segments, `${attribute} contains forbidden ${token}`).not.toContain(token);
          }
        }
      }
    });
  });

  describe('Sampling exemption (design.md, "Sampling exemption")', () => {
    it('exempts every 002 log event from sampling and filter/drop rules', () => {
      for (const event of DESIGN_LOG_EVENTS) {
        expect(SAMPLING_EXEMPT_SIGNALS).toContain(event.name);
      }
    });
  });
});

/**
 * Task 27.4 (design Q76, "Observability contract" -> Log events): the
 * `auth.internal_error` row, transcribed verbatim:
 * `| auth.internal_error | ERROR | error.type; db.response.status_code
 * (SQLSTATE) when present |`. `otel-smoke-check` reads this module, so
 * declaring the name here is what makes it "know" the new name.
 */
describe('auth.internal_error is declared (task 27.4, design Q76)', () => {
  it('declares auth.internal_error: ERROR, error.type and db.response.status_code', () => {
    const actual = LOG_EVENTS.find((event) => event.name === 'auth.internal_error');
    expect(actual?.severity).toBe('ERROR');
    expect(sorted(actual?.attributes ?? [])).toEqual(
      sorted(['error.type', 'db.response.status_code']),
    );
  });
});

/**
 * Task 10.1 of openspec/changes/archive/2026-11-30-048-production-hardening (design D11 and D12, Resolved
 * decisions Q16 and Q17, "Observability contract"), transcribed verbatim:
 *
 * - Metrics: "`tayzu.authz.errors` | Counter, `{error}` | `tayzu.authz.resource.kind`,
 *   `tayzu.authz.action` | An authorization-engine error in the identity pipeline, apart from
 *   denials (D11)", declared "beside `tayzu.authz.decisions`" on the `@tayzu/catalog` meter.
 * - Log events: "`auth.security.active_organization_rejected` | WARN | `tayzu.actor.id`,
 *   `tayzu.auth.set_active.outcome` (`not_member`\|`other`)", mirrored from `@tayzu/auth`.
 * - "`tayzu.auth.session.events`: `tayzu.auth.event` gains `set_active_rejected` (D12)".
 *
 * The rows above (`DESIGN_METRICS`, `DESIGN_LOG_EVENTS`) carry the new names, so the
 * "declares exactly" cases fail too. `@tayzu/auth`'s `contract.test.ts` asserts that the two
 * contracts' `auth.*` subsets, `ATTRIBUTE_VALUES` and `METRIC_ATTRIBUTE_VALUES` agree.
 *
 * ## Production symbols expected (`./contract.js`)
 *
 * - `METRICS` gains `tayzu.authz.errors` (counter, `{error}`, exactly the kind and the
 *   action: no tenant, no actor, no decision).
 * - `LOG_EVENTS` gains `auth.security.active_organization_rejected`; `SAMPLING_EXEMPT_SIGNALS`
 *   follows from it.
 * - `ATTRIBUTE_VALUES['tayzu.auth.set_active.outcome']` is exactly `not_member`, `other`.
 * - A new export `METRIC_ATTRIBUTE_VALUES` (metric name -> attribute key -> closed value set)
 *   whose `tayzu.auth.session.events` entry maps `tayzu.auth.event` to exactly
 *   `login_succeeded`, `login_failed`, `logout`, `session_revoked`, `set_active_rejected`.
 *
 * ## Why this fails right now
 *
 * None of these is declared (assertion failures).
 */
describe('the 048 group 10 names are declared (task 10.1, design D11 and D12)', () => {
  type ValueSets = Readonly<Record<string, readonly string[]>>;
  const contractModule = contract as Record<string, unknown>;

  it('declares tayzu.authz.errors beside tayzu.authz.decisions: counter, {error}, kind and action only', () => {
    expect(METRICS.filter((metric) => metric.name === 'tayzu.authz.errors')).toHaveLength(1);
    const errors = byName(METRICS).get('tayzu.authz.errors');
    expect(errors, 'tayzu.authz.errors is declared').toBeDefined();
    expect(errors?.instrumentType).toBe('counter');
    expect(errors?.unit).toBe('{error}');
    expect(sorted(errors?.attributes ?? [])).toEqual(sorted([KIND, ACTION]));
    expect(errors?.attributes).not.toContain(TENANT);
    expect(errors?.attributes).not.toContain('tayzu.authz.decision');
    expect(
      byName(METRICS).get('tayzu.authz.decisions'),
      'the decisions counter stays',
    ).toBeDefined();
  });

  it('declares auth.security.active_organization_rejected: WARN, tayzu.actor.id and tayzu.auth.set_active.outcome, sampling-exempt', () => {
    const event = byName(LOG_EVENTS).get('auth.security.active_organization_rejected');
    expect(event, 'auth.security.active_organization_rejected is declared').toBeDefined();
    expect(event?.severity).toBe('WARN');
    expect(sorted(event?.attributes ?? [])).toEqual(
      sorted([ACTOR_ID, 'tayzu.auth.set_active.outcome']),
    );
    expect(SAMPLING_EXEMPT_SIGNALS).toContain('auth.security.active_organization_rejected');
  });

  it('declares the tayzu.auth.set_active.outcome value set: not_member and other', () => {
    const values = contractModule['ATTRIBUTE_VALUES'] as ValueSets | undefined;
    expect(values, 'ATTRIBUTE_VALUES is exported').toBeDefined();
    expect(sorted(values?.['tayzu.auth.set_active.outcome'] ?? [])).toEqual(
      sorted(['not_member', 'other']),
    );
  });

  it('declares set_active_rejected in the tayzu.auth.event set of tayzu.auth.session.events', () => {
    const byMetric = contractModule['METRIC_ATTRIBUTE_VALUES'] as
      Readonly<Record<string, ValueSets>> | undefined;
    expect(byMetric, 'METRIC_ATTRIBUTE_VALUES is exported').toBeDefined();
    expect(sorted(byMetric?.['tayzu.auth.session.events']?.[AUTH_EVENT] ?? [])).toEqual(
      sorted([
        'login_succeeded',
        'login_failed',
        'logout',
        'session_revoked',
        'set_active_rejected',
      ]),
    );
  });
});

/**
 * Task 10.1 of openspec/changes/archive/2026-12-21-046-azure-deployment-and-first-release (design D12 "Prune of
 * `auth.rate_limit`", Resolved decisions Q31 and N16, "Observability contract"), transcribed
 * verbatim:
 *
 * - Spans: "`auth.rate_limit.prune` | one per job run, `INTERNAL`, tracer `@tayzu/auth` | none |
 *   `error.type` (`internal`) on failure".
 * - Metrics: "`tayzu.auth.rate_limit.pruned` | Counter, `{record}` | none | Records deleted by
 *   the prune job" and "`tayzu.auth.rate_limit.prune_runs` | Counter, `{run}` |
 *   `tayzu.auth.rate_limit.prune.outcome` (`completed`\|`capped`\|`failed`) | Prune runs, for the
 *   missed-run, capped-run and failed-run alerts".
 * - Log events: "`auth.rate_limit.prune_completed` | INFO | none" and
 *   "`auth.rate_limit.prune_failed` | ERROR | `error.type` (`internal`)".
 * - "**Sampling exemption**: both events are exempt through `SAMPLING_EXEMPT_SIGNALS`, which both
 *   modules derive from their `LOG_EVENTS`."
 *
 * The rows above (`DESIGN_SPANS`, `DESIGN_METRICS`, `DESIGN_LOG_EVENTS`) carry the new names, so
 * the "declares exactly" cases name them too. `@tayzu/auth`'s `contract.test.ts` asserts that the
 * two contracts' `auth.*` subsets (its log-event predicate widened to `auth.rate_limit.*`) and
 * `METRIC_ATTRIBUTE_VALUES` agree.
 */
describe('the 046 prune job names are declared (task 10.1, design D12, Q31, N16)', () => {
  type ValueSets = Readonly<Record<string, readonly string[]>>;
  const contractModule = contract as Record<string, unknown>;

  it('declares the auth.rate_limit.prune span once: no required attribute, error.type only on failure', () => {
    expect(SPANS.filter((span) => span.name === 'auth.rate_limit.prune')).toHaveLength(1);
    const span = byName(SPANS).get('auth.rate_limit.prune');
    expect(span, 'auth.rate_limit.prune is declared').toBeDefined();
    expect(span?.requiredAttributes).toEqual([]);
    expect(sorted(span?.conditionalAttributes ?? [])).toEqual([ERROR_TYPE]);
  });

  it('declares tayzu.auth.rate_limit.pruned (counter, {record}, no attribute) and tayzu.auth.rate_limit.prune_runs (counter, {run}, the outcome only)', () => {
    const pruned = byName(METRICS).get('tayzu.auth.rate_limit.pruned');
    expect(pruned, 'tayzu.auth.rate_limit.pruned is declared').toBeDefined();
    expect(pruned?.instrumentType).toBe('counter');
    expect(pruned?.unit).toBe('{record}');
    expect(pruned?.attributes).toEqual([]);

    const runs = byName(METRICS).get('tayzu.auth.rate_limit.prune_runs');
    expect(runs, 'tayzu.auth.rate_limit.prune_runs is declared').toBeDefined();
    expect(runs?.instrumentType).toBe('counter');
    expect(runs?.unit).toBe('{run}');
    expect(runs?.attributes).toEqual([PRUNE_OUTCOME]);
    expect(runs?.attributes).not.toContain(TENANT);
  });

  it('declares the tayzu.auth.rate_limit.prune.outcome set of tayzu.auth.rate_limit.prune_runs: completed, capped and failed (N16)', () => {
    const byMetric = contractModule['METRIC_ATTRIBUTE_VALUES'] as
      Readonly<Record<string, ValueSets>> | undefined;
    expect(byMetric, 'METRIC_ATTRIBUTE_VALUES is exported').toBeDefined();
    expect(sorted(byMetric?.['tayzu.auth.rate_limit.prune_runs']?.[PRUNE_OUTCOME] ?? [])).toEqual(
      sorted(['completed', 'capped', 'failed']),
    );
  });

  it('declares auth.rate_limit.prune_completed (INFO, none) and auth.rate_limit.prune_failed (ERROR, error.type), both sampling-exempt', () => {
    const completed = byName(LOG_EVENTS).get('auth.rate_limit.prune_completed');
    expect(completed, 'auth.rate_limit.prune_completed is declared').toBeDefined();
    expect(completed?.severity).toBe('INFO');
    expect(completed?.attributes).toEqual([]);

    const failed = byName(LOG_EVENTS).get('auth.rate_limit.prune_failed');
    expect(failed, 'auth.rate_limit.prune_failed is declared').toBeDefined();
    expect(failed?.severity).toBe('ERROR');
    expect(failed?.attributes).toEqual([ERROR_TYPE]);

    expect(SAMPLING_EXEMPT_SIGNALS).toContain('auth.rate_limit.prune_completed');
    expect(SAMPLING_EXEMPT_SIGNALS).toContain('auth.rate_limit.prune_failed');
  });
});
