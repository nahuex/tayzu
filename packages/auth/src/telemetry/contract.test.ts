/**
 * Task 13.6 (openspec/changes/archive/2026-10-15-002-auth-and-rbac/tasks.md): reconcile
 * `@tayzu/auth`'s telemetry contract with `@tayzu/authz`'s (task 13.1, already
 * verified against design.md's "Observability contract" tables) and with the
 * design itself.
 *
 * `@tayzu/authz`'s contract is the whole 002 surface; `@tayzu/auth`'s is the
 * subset this package emits: every `auth.*` span, every `tayzu.auth.*` metric
 * and every `auth.security.*` log event (never `authz.*`, `tayzu.authz.*` or
 * `catalog.security.authz_denied`, which belong to `@tayzu/authz` and
 * `@tayzu/catalog`). The two must agree exactly on that subset.
 *
 * ## Production symbols expected from `./contract.js`
 *
 * - `SPANS` entries now use the same shape as authz's:
 *   `{ name, requiredAttributes, conditionalAttributes }` (today they carry a
 *   single `attributes` list that wrongly makes `tayzu.auth.step_up.fresh`,
 *   `tayzu.auth.sso.outcome` and the back-channel outcome look required).
 *   The `auth.backchannel_logout.received` span has no required attribute.
 * - `METRICS` gains `tayzu.auth.mfa.events`.
 * - `LOG_EVENTS` gains `auth.security.sso_sign_in_failed` and
 *   `auth.security.backchannel_logout_received`.
 * - `SAMPLING_EXEMPT_SIGNALS` lists every `LOG_EVENTS` name.
 *
 * The authz contract is imported by relative path, as `apps/api`'s
 * otel-smoke-check does: `@tayzu/auth` has no dependency on `@tayzu/authz`.
 */
import { describe, expect, it } from 'vitest';

import * as authzContractModule from '../../../authz/src/telemetry/contract.js';
import {
  LOG_EVENTS as AUTHZ_LOG_EVENTS,
  METRICS as AUTHZ_METRICS,
  SAMPLING_EXEMPT_SIGNALS as AUTHZ_SAMPLING_EXEMPT,
  SPANS as AUTHZ_SPANS,
} from '../../../authz/src/telemetry/contract.js';
import * as contractModule from './contract.js';
import { LOG_EVENTS, METRICS, SAMPLING_EXEMPT_SIGNALS, SPANS } from './contract.js';

const TENANT = 'tayzu.tenant.id';
const ACTOR_ID = 'tayzu.actor.id';
const METHOD = 'tayzu.auth.method';
const FAILURE_REASON = 'tayzu.auth.failure_reason';
const LOGOUT_OUTCOME = 'tayzu.auth.backchannel_logout.outcome';

const sorted = (values: readonly string[] | undefined): string[] => [...(values ?? [])].sort();

const isAuthSpan = (name: string): boolean => name.startsWith('auth.');
const isAuthMetric = (name: string): boolean => name.startsWith('tayzu.auth.');
// 046 task 10.1 (design D12, "Observability contract"): the mirrored log events are every
// `auth.security.*` event plus the rate-limit prune job's `auth.rate_limit.*` events.
const isAuthLogEvent = (name: string): boolean =>
  name.startsWith('auth.security.') || name.startsWith('auth.rate_limit.');

const authzAuthSpans = AUTHZ_SPANS.filter((span) => isAuthSpan(span.name));
const authzAuthMetrics = AUTHZ_METRICS.filter((metric) => isAuthMetric(metric.name));
const authzAuthLogEvents = AUTHZ_LOG_EVENTS.filter((event) => isAuthLogEvent(event.name));

describe('auth telemetry/contract.ts agrees with authz telemetry/contract.ts and design.md (task 13.6)', () => {
  describe('the two contracts agree with each other', () => {
    it('declares exactly the auth.* spans authz declares', () => {
      expect(sorted(SPANS.map((span) => span.name))).toEqual(
        sorted(authzAuthSpans.map((span) => span.name)),
      );
    });

    it.each(authzAuthSpans.map((span) => [span.name, span] as const))(
      'span %s has the same required and conditional attributes in both contracts',
      (name, expected) => {
        const actual = SPANS.find((span) => span.name === name) as
          | {
              requiredAttributes?: readonly string[];
              conditionalAttributes?: readonly string[];
            }
          | undefined;
        expect(actual, `@tayzu/auth's contract must declare span ${name}`).toBeDefined();
        expect(sorted(actual?.requiredAttributes)).toEqual(sorted(expected.requiredAttributes));
        expect(sorted(actual?.conditionalAttributes)).toEqual(
          sorted(expected.conditionalAttributes),
        );
      },
    );

    it('declares exactly the tayzu.auth.* metrics authz declares', () => {
      expect(sorted(METRICS.map((metric) => metric.name))).toEqual(
        sorted(authzAuthMetrics.map((metric) => metric.name)),
      );
    });

    it.each(authzAuthMetrics.map((metric) => [metric.name, metric] as const))(
      'metric %s has the same instrument type, unit and attribute set in both contracts',
      (name, expected) => {
        const actual = METRICS.find((metric) => metric.name === name);
        expect(actual, `@tayzu/auth's contract must declare metric ${name}`).toBeDefined();
        expect(actual?.instrumentType).toBe(expected.instrumentType);
        expect(actual?.unit).toBe(expected.unit);
        expect(sorted(actual?.attributes)).toEqual(sorted(expected.attributes));
      },
    );

    it('declares exactly the auth.security.* and auth.rate_limit.* log events authz declares', () => {
      expect(sorted(LOG_EVENTS.map((event) => event.name))).toEqual(
        sorted(authzAuthLogEvents.map((event) => event.name)),
      );
    });

    it.each(authzAuthLogEvents.map((event) => [event.name, event] as const))(
      'log event %s has the same severity and attributes in both contracts',
      (name, expected) => {
        const actual = LOG_EVENTS.find((event) => event.name === name);
        expect(actual, `@tayzu/auth's contract must declare log event ${name}`).toBeDefined();
        expect(actual?.severity).toBe(expected.severity);
        expect(sorted(actual?.attributes)).toEqual(sorted(expected.attributes));
      },
    );

    it('exempts from sampling the same auth.security.* and auth.rate_limit.* events in both contracts', () => {
      expect(sorted(SAMPLING_EXEMPT_SIGNALS)).toEqual(
        sorted(AUTHZ_SAMPLING_EXEMPT.filter(isAuthLogEvent)),
      );
    });

    it('never declares an authz.* or catalog.* signal (those belong to other packages)', () => {
      const names = [
        ...SPANS.map((span) => span.name),
        ...METRICS.map((metric) => metric.name),
        ...LOG_EVENTS.map((event) => event.name),
      ];
      for (const name of names) {
        expect(name).not.toMatch(/^(authz\.|tayzu\.authz\.|catalog\.)/);
      }
    });
  });

  describe('the signals design.md names that were missing', () => {
    it('declares auth.security.sso_sign_in_failed: WARN, tayzu.auth.failure_reason (design "Log events")', () => {
      const event = LOG_EVENTS.find((entry) => entry.name === 'auth.security.sso_sign_in_failed');
      expect(event).toBeDefined();
      expect(event?.severity).toBe('WARN');
      expect(sorted(event?.attributes)).toEqual([FAILURE_REASON]);
    });

    it('declares auth.security.backchannel_logout_received: INFO, tayzu.auth.backchannel_logout.outcome only (design "Log events")', () => {
      const event = LOG_EVENTS.find(
        (entry) => entry.name === 'auth.security.backchannel_logout_received',
      );
      expect(event).toBeDefined();
      expect(event?.severity).toBe('INFO');
      expect(sorted(event?.attributes)).toEqual([LOGOUT_OUTCOME]);
    });

    it('declares tayzu.auth.step_up.fresh as a conditional, not a required, attribute of auth.session.step_up_check (design "Spans")', () => {
      const span = SPANS.find((entry) => entry.name === 'auth.session.step_up_check') as
        | {
            requiredAttributes?: readonly string[];
            conditionalAttributes?: readonly string[];
          }
        | undefined;
      expect(span).toBeDefined();
      expect(sorted(span?.requiredAttributes)).toEqual([METHOD]);
      expect(sorted(span?.conditionalAttributes)).toEqual(['tayzu.auth.step_up.fresh']);
    });

    it('declares the auth.sso.callback and auth.backchannel_logout.received outcomes as conditional attributes (design "Spans")', () => {
      const callback = SPANS.find((entry) => entry.name === 'auth.sso.callback') as
        | { requiredAttributes?: readonly string[]; conditionalAttributes?: readonly string[] }
        | undefined;
      expect(sorted(callback?.requiredAttributes)).toEqual([METHOD]);
      expect(sorted(callback?.conditionalAttributes)).toEqual(['tayzu.auth.sso.outcome']);

      const logout = SPANS.find((entry) => entry.name === 'auth.backchannel_logout.received') as
        | { requiredAttributes?: readonly string[]; conditionalAttributes?: readonly string[] }
        | undefined;
      expect(sorted(logout?.requiredAttributes)).toEqual([]);
      expect(sorted(logout?.conditionalAttributes)).toEqual([LOGOUT_OUTCOME]);
    });

    it('declares tayzu.auth.mfa.events: counter, {event}, tayzu.auth.event (design "Metrics")', () => {
      const metric = METRICS.find((entry) => entry.name === 'tayzu.auth.mfa.events');
      expect(metric).toBeDefined();
      expect(metric?.instrumentType).toBe('counter');
      expect(metric?.unit).toBe('{event}');
      expect(sorted(metric?.attributes)).toEqual(['tayzu.auth.event']);
    });

    it('keeps the tenant and actor id keys on the audit log events design.md gives them', () => {
      for (const name of [
        'auth.security.login_succeeded',
        'auth.security.session_revoked',
        'auth.security.step_up_required',
        'auth.security.step_up_insufficient',
        'auth.security.account_linked',
        'auth.security.account_unlinked',
      ]) {
        const event = LOG_EVENTS.find((entry) => entry.name === name);
        expect(event?.attributes, name).toEqual(expect.arrayContaining([TENANT, ACTOR_ID]));
      }
    });
  });

  it('exempts every declared log event from sampling (design "Sampling exemption")', () => {
    for (const event of LOG_EVENTS) {
      expect(SAMPLING_EXEMPT_SIGNALS).toContain(event.name);
    }
  });
});

/**
 * Task 27.5 (design Q77, "Observability contract" -> Log events): the
 * `auth.security.step_up_succeeded` row, transcribed verbatim:
 * `| auth.security.step_up_succeeded | INFO | tayzu.tenant.id, tayzu.actor.id,
 * tayzu.auth.method (local|visma_connect) |`.
 */
describe('auth.security.step_up_succeeded is declared (task 27.5, design Q77)', () => {
  it('declares auth.security.step_up_succeeded: INFO, tenant id, actor id and method', () => {
    const actual = LOG_EVENTS.find((event) => event.name === 'auth.security.step_up_succeeded');
    expect(actual?.severity).toBe('INFO');
    expect(sorted(actual?.attributes)).toEqual(sorted([TENANT, ACTOR_ID, METHOD]));
  });
});

/**
 * Task 3.11 of openspec/changes/archive/2026-11-27-003-catalog-ui-core (design D11 "Step-up telemetry for
 * Visma Connect", "Observability contract" -> Log events; Resolved decisions Q27 B2 and
 * Q29). The two rows of the design's Log events table, transcribed verbatim:
 *
 * - `auth.security.step_up_succeeded` (`002`, existing) | INFO | `tayzu.tenant.id`,
 *   `tayzu.actor.id`, `tayzu.auth.method` gains the emitted value `visma_connect`.
 * - `auth.security.reauthorization_failed` | WARN |
 *   `tayzu.auth.reauthorization.reason` (`invalid_state`|`exchange_failed`), "no tenant,
 *   because an unknown or expired state is bound to none (Q29)".
 *
 * ## Production symbols expected from `./contract.js`
 *
 * - `LOG_EVENTS` gains `auth.security.reauthorization_failed` (WARN, attributes exactly
 *   `['tayzu.auth.reauthorization.reason']`); `SAMPLING_EXEMPT_SIGNALS` follows from it.
 * - A new export `ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>>`, the
 *   closed value set of the bounded attributes these two events carry:
 *   `tayzu.auth.method` (`local`, `visma_connect`; 002 Q77) and
 *   `tayzu.auth.reauthorization.reason` (`invalid_state`, `exchange_failed`).
 * - The agreement block above keeps both contracts equal on every `auth.security.*`
 *   event, so `packages/authz/src/telemetry/contract.ts` declares the new event too
 *   (its own `contract.test.ts` lists it).
 */
describe('Visma Connect step-up telemetry is declared (003 task 3.11, design D11, Q27 B2, Q29)', () => {
  const REAUTH_REASON = 'tayzu.auth.reauthorization.reason';

  const attributeValues = (): Readonly<Record<string, readonly string[]>> | undefined =>
    (contractModule as Record<string, unknown>)['ATTRIBUTE_VALUES'] as
      Readonly<Record<string, readonly string[]>> | undefined;

  it('declares auth.security.reauthorization_failed: WARN, tayzu.auth.reauthorization.reason only, no tenant', () => {
    const event = LOG_EVENTS.find((entry) => entry.name === 'auth.security.reauthorization_failed');
    expect(event, 'auth.security.reauthorization_failed is declared').toBeDefined();
    expect(event?.severity).toBe('WARN');
    expect(sorted(event?.attributes)).toEqual([REAUTH_REASON]);
    expect(event?.attributes).not.toContain(TENANT);
    expect(event?.attributes).not.toContain(ACTOR_ID);
  });

  // 048 design D6 adds `session_mismatch` to this closed set (see the 048 block below).
  it('declares the reason value set of auth.security.reauthorization_failed: invalid_state, exchange_failed and (048 D6) session_mismatch', () => {
    const values = attributeValues();
    expect(values, 'ATTRIBUTE_VALUES is exported').toBeDefined();
    expect(sorted(values?.[REAUTH_REASON])).toEqual([
      'exchange_failed',
      'invalid_state',
      'session_mismatch',
    ]);
  });

  it('declares visma_connect in the tayzu.auth.method set of auth.security.step_up_succeeded, next to local', () => {
    const event = LOG_EVENTS.find((entry) => entry.name === 'auth.security.step_up_succeeded');
    expect(event?.attributes).toContain(METHOD);
    const values = attributeValues();
    expect(values, 'ATTRIBUTE_VALUES is exported').toBeDefined();
    expect(sorted(values?.[METHOD])).toEqual(['local', 'visma_connect']);
  });

  it('exempts auth.security.reauthorization_failed from sampling', () => {
    expect(SAMPLING_EXEMPT_SIGNALS).toContain('auth.security.reauthorization_failed');
  });
});

/**
 * Task 6.1 of openspec/changes/archive/2026-11-30-048-production-hardening (design D6 "Telemetry", Resolved
 * decision Q7, "Observability contract" -> Log events): "`auth.security.reauthorization_failed`:
 * `tayzu.auth.reauthorization.reason` gains `session_mismatch` (D6)", declared in
 * `packages/auth/src/telemetry/contract.ts` **and** its mirror
 * `packages/authz/src/telemetry/contract.ts`. Q22 keeps `session_mismatch` the only new reason.
 *
 * ## Production symbols expected
 *
 * - `./contract.js`: `ATTRIBUTE_VALUES['tayzu.auth.reauthorization.reason']` is exactly
 *   `invalid_state`, `exchange_failed`, `session_mismatch`.
 * - `../../../authz/src/telemetry/contract.js`: a new export
 *   `ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>>` whose
 *   `tayzu.auth.reauthorization.reason` entry is the same set.
 *
 * The agreement block at the top of this file still keeps the `auth.*` spans, the
 * `tayzu.auth.*` metrics and the `auth.security.*` log events equal in both contracts.
 */
describe('session_mismatch is a declared re-authorization reason in both auth contracts (048 task 6.1, design D6, Q7)', () => {
  const REAUTH_REASON = 'tayzu.auth.reauthorization.reason';
  const EXPECTED_REASONS = ['exchange_failed', 'invalid_state', 'session_mismatch'];

  const attributeValuesOf = (
    module: Record<string, unknown>,
  ): Readonly<Record<string, readonly string[]>> | undefined =>
    module['ATTRIBUTE_VALUES'] as Readonly<Record<string, readonly string[]>> | undefined;

  it('@tayzu/auth declares session_mismatch in ATTRIBUTE_VALUES[tayzu.auth.reauthorization.reason]', () => {
    const values = attributeValuesOf(contractModule);
    expect(values, "@tayzu/auth's ATTRIBUTE_VALUES is exported").toBeDefined();
    expect(values?.[REAUTH_REASON]).toContain('session_mismatch');
    expect(sorted(values?.[REAUTH_REASON])).toEqual(EXPECTED_REASONS);
  });

  it('@tayzu/authz mirrors session_mismatch in ATTRIBUTE_VALUES[tayzu.auth.reauthorization.reason]', () => {
    const values = attributeValuesOf(authzContractModule);
    expect(values, "@tayzu/authz's ATTRIBUTE_VALUES is exported").toBeDefined();
    expect(values?.[REAUTH_REASON]).toContain('session_mismatch');
    expect(sorted(values?.[REAUTH_REASON])).toEqual(EXPECTED_REASONS);
  });

  it('both contracts declare the same tayzu.auth.reauthorization.reason value set', () => {
    const auth = attributeValuesOf(contractModule);
    const authz = attributeValuesOf(authzContractModule);
    expect(sorted(authz?.[REAUTH_REASON])).toEqual(sorted(auth?.[REAUTH_REASON]));
  });

  it('auth.security.reauthorization_failed still carries the reason in both contracts', () => {
    for (const events of [LOG_EVENTS, AUTHZ_LOG_EVENTS]) {
      const event = events.find((entry) => entry.name === 'auth.security.reauthorization_failed');
      expect(event?.attributes).toEqual([REAUTH_REASON]);
    }
  });
});

/**
 * Task 10.1 of openspec/changes/archive/2026-11-30-048-production-hardening (design D12, Resolved decision Q17,
 * "Observability contract" -> Log events and Metrics), transcribed verbatim:
 *
 * - "`auth.security.active_organization_rejected` | WARN | `tayzu.actor.id`,
 *   `tayzu.auth.set_active.outcome` (`not_member`\|`other`) | A rejected tenant switch, for the
 *   repeated-attempt alert of `046` (D12)".
 * - "`tayzu.auth.session.events`: `tayzu.auth.event` gains `set_active_rejected` (D12)", next
 *   to 002's `login_succeeded`\|`login_failed`\|`logout`\|`session_revoked`.
 * - "Forbidden on every signal: ... the organization id a caller supplied to `set-active`".
 * - "Sampling exemption: every `auth.security.*` ... event above is exempt from sampling".
 *
 * Declared in `packages/auth/src/telemetry/contract.ts` **and** its mirror
 * `packages/authz/src/telemetry/contract.ts` ("Both auth contracts declare the event and the
 * value", D12). The agreement block at the top of this file keeps the `auth.security.*` events
 * of the two contracts equal, so it goes red until both declare the event.
 *
 * ## Production symbols expected (in both `./contract.js` and the authz mirror)
 *
 * - `LOG_EVENTS` gains `{ name: 'auth.security.active_organization_rejected', severity: 'WARN',
 *   attributes: ['tayzu.actor.id', 'tayzu.auth.set_active.outcome'] }`;
 *   `SAMPLING_EXEMPT_SIGNALS` follows from it.
 * - `ATTRIBUTE_VALUES['tayzu.auth.set_active.outcome']` is exactly `not_member`, `other`.
 * - A new export `METRIC_ATTRIBUTE_VALUES: Readonly<Record<string, Readonly<Record<string,
 *   readonly string[]>>>>`, keyed by metric name then attribute key, the closed value set of an
 *   attribute on one instrument. `tayzu.auth.event` is shared by four counters with different
 *   sets, so a per-attribute `ATTRIBUTE_VALUES` entry could not say which counter
 *   `set_active_rejected` belongs to. Its `tayzu.auth.session.events` entry maps
 *   `tayzu.auth.event` to exactly `login_succeeded`, `login_failed`, `logout`,
 *   `session_revoked`, `set_active_rejected`.
 *
 * ## Why this fails right now
 *
 * None of these is declared (assertion failures).
 */
describe('a rejected tenant switch is declared in both auth contracts (048 task 10.1, design D12, Q17)', () => {
  const REJECTED = 'auth.security.active_organization_rejected';
  const SET_ACTIVE_OUTCOME = 'tayzu.auth.set_active.outcome';
  const AUTH_EVENT = 'tayzu.auth.event';
  const SESSION_EVENTS = 'tayzu.auth.session.events';
  const EXPECTED_EVENT = {
    name: REJECTED,
    severity: 'WARN',
    attributes: [ACTOR_ID, SET_ACTIVE_OUTCOME],
  } as const;
  const EXPECTED_OUTCOMES = ['not_member', 'other'];
  const EXPECTED_SESSION_EVENTS = [
    'login_succeeded',
    'login_failed',
    'logout',
    'session_revoked',
    'set_active_rejected',
  ];

  type ValueSets = Readonly<Record<string, readonly string[]>>;
  const attributeValuesOf = (module: Record<string, unknown>): ValueSets | undefined =>
    module['ATTRIBUTE_VALUES'] as ValueSets | undefined;
  const metricAttributeValuesOf = (
    module: Record<string, unknown>,
  ): Readonly<Record<string, ValueSets>> | undefined =>
    module['METRIC_ATTRIBUTE_VALUES'] as Readonly<Record<string, ValueSets>> | undefined;

  const contracts = [
    ['@tayzu/auth', contractModule, LOG_EVENTS, SAMPLING_EXEMPT_SIGNALS],
    ['@tayzu/authz', authzContractModule, AUTHZ_LOG_EVENTS, AUTHZ_SAMPLING_EXEMPT],
  ] as const;

  it.each(contracts)(
    '%s declares auth.security.active_organization_rejected: WARN, tayzu.actor.id and tayzu.auth.set_active.outcome only',
    (_label, _module, events) => {
      expect(events.filter((entry) => entry.name === REJECTED)).toHaveLength(1);
      const event = events.find((entry) => entry.name === REJECTED);
      expect(event, `${REJECTED} is declared`).toBeDefined();
      expect(event?.severity).toBe(EXPECTED_EVENT.severity);
      expect(sorted(event?.attributes)).toEqual(sorted(EXPECTED_EVENT.attributes));
    },
  );

  it.each(contracts)(
    '%s never lets auth.security.active_organization_rejected carry the supplied organization id or a tenant',
    (_label, _module, events) => {
      const event = events.find((entry) => entry.name === REJECTED);
      expect(event?.attributes).toBeDefined();
      expect(event?.attributes).not.toContain(TENANT);
      for (const key of event?.attributes ?? []) {
        expect(key).not.toMatch(/organization/);
      }
    },
  );

  it.each(contracts)(
    '%s exempts auth.security.active_organization_rejected from sampling',
    (_label, _module, _events, exempt) => {
      expect(exempt).toContain(REJECTED);
    },
  );

  it.each(contracts)(
    '%s declares the tayzu.auth.set_active.outcome value set: not_member and other',
    (label, module) => {
      const values = attributeValuesOf(module);
      expect(values, `${label}'s ATTRIBUTE_VALUES is exported`).toBeDefined();
      expect(sorted(values?.[SET_ACTIVE_OUTCOME])).toEqual(sorted(EXPECTED_OUTCOMES));
    },
  );

  it.each(contracts)(
    '%s declares set_active_rejected in the tayzu.auth.event set of tayzu.auth.session.events, next to the 002 values',
    (label, module) => {
      const byMetric = metricAttributeValuesOf(module);
      expect(byMetric, `${label}'s METRIC_ATTRIBUTE_VALUES is exported`).toBeDefined();
      expect(byMetric?.[SESSION_EVENTS]?.[AUTH_EVENT]).toContain('set_active_rejected');
      expect(sorted(byMetric?.[SESSION_EVENTS]?.[AUTH_EVENT])).toEqual(
        sorted(EXPECTED_SESSION_EVENTS),
      );
    },
  );

  it('tayzu.auth.session.events still carries only tayzu.auth.event in both contracts', () => {
    for (const metrics of [METRICS, AUTHZ_METRICS]) {
      const metric = metrics.find((entry) => entry.name === SESSION_EVENTS);
      expect(metric?.attributes).toEqual([AUTH_EVENT]);
    }
  });

  it('both contracts declare the same tayzu.auth.set_active.outcome and tayzu.auth.session.events value sets', () => {
    expect(sorted(attributeValuesOf(authzContractModule)?.[SET_ACTIVE_OUTCOME])).toEqual(
      sorted(attributeValuesOf(contractModule)?.[SET_ACTIVE_OUTCOME]),
    );
    const auth = metricAttributeValuesOf(contractModule);
    const authz = metricAttributeValuesOf(authzContractModule);
    expect(auth).toBeDefined();
    expect(authz).toBeDefined();
    const authMetricNames = Object.keys(auth ?? {})
      .filter(isAuthMetric)
      .sort();
    expect(
      Object.keys(authz ?? {})
        .filter(isAuthMetric)
        .sort(),
    ).toEqual(authMetricNames);
    for (const name of authMetricNames) {
      const authSets = auth?.[name] ?? {};
      const authzSets = authz?.[name] ?? {};
      expect(Object.keys(authzSets).sort(), name).toEqual(Object.keys(authSets).sort());
      for (const [key, values] of Object.entries(authSets)) {
        expect(sorted(authzSets[key]), `${name} ${key}`).toEqual(sorted(values));
      }
    }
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
 *   `tayzu.auth.rate_limit.prune.outcome` (`completed`\|`capped`\|`failed`) | Prune runs".
 * - Log events: "`auth.rate_limit.prune_completed` | INFO | none" and
 *   "`auth.rate_limit.prune_failed` | ERROR | `error.type` (`internal`)".
 * - "Declared in `packages/auth/src/telemetry/contract.ts` and its mirror
 *   `packages/authz/src/telemetry/contract.ts`." "**Forbidden**: any key, count per key,
 *   address, client id or SQL text." "**Sampling exemption**: both events are exempt through
 *   `SAMPLING_EXEMPT_SIGNALS`, which both modules derive from their `LOG_EVENTS`."
 *
 * The mirror predicate `isAuthLogEvent` at the top of this file is widened to
 * `auth.rate_limit.*`, so the agreement block keeps the prune subset equal in both contracts.
 *
 * ## Production symbols expected (in both `./contract.js` and the authz mirror)
 *
 * - `SPANS` gains `{ name: 'auth.rate_limit.prune', requiredAttributes: [],
 *   conditionalAttributes: ['error.type'] }`.
 * - `METRICS` gains `{ name: 'tayzu.auth.rate_limit.pruned', instrumentType: 'counter', unit:
 *   '{record}', attributes: [] }` and `{ name: 'tayzu.auth.rate_limit.prune_runs',
 *   instrumentType: 'counter', unit: '{run}', attributes:
 *   ['tayzu.auth.rate_limit.prune.outcome'] }`.
 * - `METRIC_ATTRIBUTE_VALUES['tayzu.auth.rate_limit.prune_runs']` maps
 *   `tayzu.auth.rate_limit.prune.outcome` to exactly `completed`, `capped`, `failed` (N16).
 * - `LOG_EVENTS` gains `{ name: 'auth.rate_limit.prune_completed', severity: 'INFO',
 *   attributes: [] }` and `{ name: 'auth.rate_limit.prune_failed', severity: 'ERROR',
 *   attributes: ['error.type'] }`; `SAMPLING_EXEMPT_SIGNALS` follows from it.
 *
 * ## Why this fails right now
 *
 * None of these is declared (assertion failures).
 */
describe('the auth.rate_limit prune job telemetry is declared in both auth contracts (046 task 10.1, design D12, Q31, N16)', () => {
  const PRUNE_SPAN = 'auth.rate_limit.prune';
  const PRUNED = 'tayzu.auth.rate_limit.pruned';
  const PRUNE_RUNS = 'tayzu.auth.rate_limit.prune_runs';
  const PRUNE_OUTCOME = 'tayzu.auth.rate_limit.prune.outcome';
  const PRUNE_COMPLETED = 'auth.rate_limit.prune_completed';
  const PRUNE_FAILED = 'auth.rate_limit.prune_failed';
  const ERROR_TYPE = 'error.type';
  const EXPECTED_OUTCOMES = ['completed', 'capped', 'failed'];

  type ValueSets = Readonly<Record<string, readonly string[]>>;
  const metricAttributeValuesOf = (
    module: Record<string, unknown>,
  ): Readonly<Record<string, ValueSets>> | undefined =>
    module['METRIC_ATTRIBUTE_VALUES'] as Readonly<Record<string, ValueSets>> | undefined;

  const contracts = [
    ['@tayzu/auth', contractModule, SPANS, METRICS, LOG_EVENTS, SAMPLING_EXEMPT_SIGNALS],
    [
      '@tayzu/authz',
      authzContractModule,
      AUTHZ_SPANS,
      AUTHZ_METRICS,
      AUTHZ_LOG_EVENTS,
      AUTHZ_SAMPLING_EXEMPT,
    ],
  ] as const;

  it('the prune span is on the @tayzu/auth tracer', () => {
    expect(contractModule.INSTRUMENTATION_SCOPE_NAME).toBe('@tayzu/auth');
  });

  it.each(contracts)(
    '%s declares the span auth.rate_limit.prune: no required attribute, error.type on failure only',
    (_label, _module, spans) => {
      expect(spans.filter((entry) => entry.name === PRUNE_SPAN)).toHaveLength(1);
      const span = spans.find((entry) => entry.name === PRUNE_SPAN);
      expect(span, `${PRUNE_SPAN} is declared`).toBeDefined();
      expect(sorted(span?.requiredAttributes)).toEqual([]);
      expect(sorted(span?.conditionalAttributes)).toEqual([ERROR_TYPE]);
    },
  );

  it.each(contracts)(
    '%s declares the counter tayzu.auth.rate_limit.pruned: counter, {record}, no attribute',
    (_label, _module, _spans, metrics) => {
      expect(metrics.filter((entry) => entry.name === PRUNED)).toHaveLength(1);
      const metric = metrics.find((entry) => entry.name === PRUNED);
      expect(metric, `${PRUNED} is declared`).toBeDefined();
      expect(metric?.instrumentType).toBe('counter');
      expect(metric?.unit).toBe('{record}');
      expect(sorted(metric?.attributes)).toEqual([]);
    },
  );

  it.each(contracts)(
    '%s declares the counter tayzu.auth.rate_limit.prune_runs: counter, {run}, tayzu.auth.rate_limit.prune.outcome only',
    (_label, _module, _spans, metrics) => {
      expect(metrics.filter((entry) => entry.name === PRUNE_RUNS)).toHaveLength(1);
      const metric = metrics.find((entry) => entry.name === PRUNE_RUNS);
      expect(metric, `${PRUNE_RUNS} is declared`).toBeDefined();
      expect(metric?.instrumentType).toBe('counter');
      expect(metric?.unit).toBe('{run}');
      expect(sorted(metric?.attributes)).toEqual([PRUNE_OUTCOME]);
    },
  );

  it.each(contracts)(
    '%s declares the tayzu.auth.rate_limit.prune.outcome value set of tayzu.auth.rate_limit.prune_runs: completed, capped and failed (N16)',
    (label, module) => {
      const byMetric = metricAttributeValuesOf(module);
      expect(byMetric, `${label}'s METRIC_ATTRIBUTE_VALUES is exported`).toBeDefined();
      expect(Object.keys(byMetric?.[PRUNE_RUNS] ?? {})).toEqual([PRUNE_OUTCOME]);
      expect(sorted(byMetric?.[PRUNE_RUNS]?.[PRUNE_OUTCOME])).toEqual(sorted(EXPECTED_OUTCOMES));
    },
  );

  it.each(contracts)(
    '%s declares the log event auth.rate_limit.prune_completed: INFO, no attribute',
    (_label, _module, _spans, _metrics, events) => {
      expect(events.filter((entry) => entry.name === PRUNE_COMPLETED)).toHaveLength(1);
      const event = events.find((entry) => entry.name === PRUNE_COMPLETED);
      expect(event, `${PRUNE_COMPLETED} is declared`).toBeDefined();
      expect(event?.severity).toBe('INFO');
      expect(sorted(event?.attributes)).toEqual([]);
    },
  );

  it.each(contracts)(
    '%s declares the log event auth.rate_limit.prune_failed: ERROR, error.type only',
    (_label, _module, _spans, _metrics, events) => {
      expect(events.filter((entry) => entry.name === PRUNE_FAILED)).toHaveLength(1);
      const event = events.find((entry) => entry.name === PRUNE_FAILED);
      expect(event, `${PRUNE_FAILED} is declared`).toBeDefined();
      expect(event?.severity).toBe('ERROR');
      expect(sorted(event?.attributes)).toEqual([ERROR_TYPE]);
    },
  );

  it.each(contracts)(
    '%s exempts auth.rate_limit.prune_completed and auth.rate_limit.prune_failed from sampling',
    (_label, _module, _spans, _metrics, _events, exempt) => {
      expect(exempt).toContain(PRUNE_COMPLETED);
      expect(exempt).toContain(PRUNE_FAILED);
    },
  );

  it.each(contracts)(
    '%s lets no prune signal carry a tenant, an actor, a key, an address, a client id or SQL text',
    (_label, _module, spans, metrics, events) => {
      const span = spans.find((entry) => entry.name === PRUNE_SPAN);
      const keys = [
        ...(span?.requiredAttributes ?? []),
        ...(span?.conditionalAttributes ?? []),
        ...metrics
          .filter((entry) => entry.name === PRUNED || entry.name === PRUNE_RUNS)
          .flatMap((entry) => entry.attributes),
        ...events
          .filter((entry) => entry.name === PRUNE_COMPLETED || entry.name === PRUNE_FAILED)
          .flatMap((entry) => entry.attributes),
      ];
      expect(sorted(keys)).toEqual(sorted([ERROR_TYPE, PRUNE_OUTCOME, ERROR_TYPE]));
      for (const key of keys) {
        expect(key).not.toMatch(/tenant|actor|key|address|client|query|db\./);
      }
    },
  );

  it('both contracts declare the same prune subset: span, counters, outcome values and events', () => {
    const pruneSpan = (spans: typeof SPANS | typeof AUTHZ_SPANS) =>
      spans
        .filter((entry) => entry.name.startsWith('auth.rate_limit.'))
        .map((entry) => ({
          name: entry.name,
          required: sorted(entry.requiredAttributes),
          conditional: sorted(entry.conditionalAttributes),
        }));
    const pruneMetrics = (metrics: typeof METRICS | typeof AUTHZ_METRICS) =>
      metrics
        .filter((entry) => entry.name === PRUNED || entry.name === PRUNE_RUNS)
        .map((entry) => ({
          name: entry.name,
          instrumentType: entry.instrumentType,
          unit: entry.unit,
          attributes: sorted(entry.attributes),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    const pruneEvents = (events: typeof LOG_EVENTS | typeof AUTHZ_LOG_EVENTS) =>
      events
        .filter((entry) => entry.name.startsWith('auth.rate_limit.'))
        .map((entry) => ({
          name: entry.name,
          severity: entry.severity,
          attributes: sorted(entry.attributes),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

    expect(pruneSpan(SPANS)).toHaveLength(1);
    expect(pruneSpan(AUTHZ_SPANS)).toEqual(pruneSpan(SPANS));
    expect(pruneMetrics(METRICS)).toHaveLength(2);
    expect(pruneMetrics(AUTHZ_METRICS)).toEqual(pruneMetrics(METRICS));
    expect(pruneEvents(LOG_EVENTS).map((entry) => entry.name)).toEqual([
      PRUNE_COMPLETED,
      PRUNE_FAILED,
    ]);
    expect(pruneEvents(AUTHZ_LOG_EVENTS)).toEqual(pruneEvents(LOG_EVENTS));
    expect(
      sorted(metricAttributeValuesOf(authzContractModule)?.[PRUNE_RUNS]?.[PRUNE_OUTCOME]),
    ).toEqual(sorted(metricAttributeValuesOf(contractModule)?.[PRUNE_RUNS]?.[PRUNE_OUTCOME]));
  });
});
