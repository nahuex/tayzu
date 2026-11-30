/**
 * Task 5.3b3 of openspec/changes/archive/2026-10-14-043-identity-lifecycle-and-org-admin (spec
 * requirement "Every identity route declares its authorization"; Resolved
 * decision Q57), extended by task 10.2 of openspec/changes/archive/2026-11-30-048-production-hardening
 * (design D11, Resolved decisions Q16 and Q28).
 *
 * Scenario: "The wrapper fails closed"
 *
 * - WHEN Cerbos errors, the context is malformed or the caller has no roles
 * - THEN the operation is denied and the handler does not run
 *
 * Scenario (048): "An engine outage on an identity operation is not counted as a denial"
 *
 * - GIVEN the authorization engine fails every check
 * - WHEN an admin calls an identity operation
 * - THEN it fails with `AUTH_FORBIDDEN` as before, `identity.internal_error` is logged with the
 *   operation and the error type, `tayzu.authz.errors` is incremented for the resource kind and
 *   action, and neither a `deny` decision nor `catalog.security.authz_denied` is recorded
 *
 * Scenario (048): "An explicit denial is still a denial"
 *
 * - GIVEN the authorization engine answers a check with a deny
 * - WHEN a member calls an admin-only identity operation
 * - THEN it fails with `AUTH_FORBIDDEN`, a `deny` decision is counted and no internal error is
 *   logged
 *
 * Scenario (048): "The internal error carries no free text"
 *
 * - GIVEN an engine error whose message holds a marker string
 * - WHEN it is logged
 * - THEN the marker appears in no exported span, metric or log attribute
 *
 * Each 048 scenario runs on both paths of the wrapper: the caller check
 * (`define-operation.ts:145-191`) and the target check (`:200-244`).
 *
 * ## Production symbols expected
 *
 * ```ts
 * // apps/api/src/identity/define-operation.ts (present since 5.3b)
 * export function createDefineIdentityOperation(deps: { authz: CerbosClient; targetResolver: IdentityTargetResolver }): DefineIdentityOperation;
 * // @tayzu/catalog (048 task 10.2, next to recordAuthzDecision, meter `@tayzu/catalog`)
 * export function recordAuthzError(kind: string, action: string): void; // adds 1 to `tayzu.authz.errors`
 * ```
 *
 * On an engine error the wrapper emits `identity.internal_error` (ERROR) with exactly
 * `tayzu.catalog.operation` = the procedure name (its dotted router path, as the step-up
 * interceptor's `operation`, here `identity.users.setStatus`) and `error.type` =
 * `authz_unavailable`, calls `recordAuthzError(kind, action)`, does not call
 * `recordAuthzDecision`, and throws the same `IdentityForbiddenError` as today. This file asserts
 * through the exported telemetry, not by importing `recordAuthzError`.
 */
// Load-bearing import order (design D1): the telemetry harness registers before
// anything that loads `@tayzu/auth` or `@tayzu/catalog` creates its instruments.
import { registration, type TelemetryTestHarness } from '../__fixtures__/link-telemetry.js';
import { inspect } from 'node:util';

import { createRouterClient } from '@orpc/server';
import { RESOURCE_KINDS, type CerbosClient } from '@tayzu/authz';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDefineIdentityOperation } from './define-operation.js';
import type { IdentityTargetResolver } from './identity-target.js';

const CALLER_TENANT = 'tenant-caller';
const KIND = RESOURCE_KINDS.user;
const ACTION = 'updateStatus';
const PROCEDURE = 'identity.users.setStatus';
const ENGINE_MARKER = 'engine-marker-9d41c7e2';

const INTERNAL_ERROR = 'identity.internal_error';
const AUTHZ_DENIED = 'catalog.security.authz_denied';
const ERRORS_COUNTER = 'tayzu.authz.errors';
const DECISIONS_COUNTER = 'tayzu.authz.decisions';

type Context = Record<string, unknown>;
type Outcome = 'allow' | 'deny' | 'error';

function validContext(): Context {
  return {
    tenantId: CALLER_TENANT,
    actor: { type: 'user', id: 'actor-1' },
    principal: { roles: ['admin'] },
  };
}

/** `failOnCall`: 0-based index of the Cerbos call that throws; `outcomes` sets each call's answer. */
function setup(
  options: { failOnCall?: number; outcomes?: readonly Outcome[]; withTarget?: boolean } = {},
) {
  let calls = 0;
  const checkResources = vi.fn(() => {
    const index = calls++;
    const outcome: Outcome =
      index === options.failOnCall ? 'error' : (options.outcomes?.[index] ?? 'allow');
    if (outcome === 'error') {
      return Promise.reject(new Error(`cerbos unavailable: ${ENGINE_MARKER}`));
    }
    return Promise.resolve({ results: [{ isAllowed: () => outcome === 'allow' }] });
  });
  const authz = { checkResources } as unknown as CerbosClient;
  const resolve = vi.fn((_context: { tenantId: string }, raw: unknown) => {
    const { kind, id } = raw as { kind: 'user'; id: string };
    return Promise.resolve({ kind, id, tenantId: CALLER_TENANT });
  });
  const targetResolver = { resolve } as unknown as IdentityTargetResolver;
  const define = createDefineIdentityOperation({ authz, targetResolver });

  const handler = vi.fn(() => Promise.resolve({ ok: true }));
  const op = define({
    authorization: {
      kind: KIND,
      action: ACTION,
      resolveTarget: () =>
        options.withTarget === false ? undefined : { kind: 'user' as const, id: 'target-1' },
    },
    handler,
  });
  // The procedure name is its dotted router path: `identity.users.setStatus`.
  const router = { identity: { users: { setStatus: op } } };
  const client = createRouterClient(router, { context: (raw: Context) => raw }) as unknown as {
    identity: {
      users: { setStatus(input: unknown, options: { context: Context }): Promise<unknown> };
    };
  };
  return {
    checkResources,
    resolve,
    handler,
    call: (context: Context) =>
      client.identity.users.setStatus({ id: 'target-1' }, { context }).catch((e: unknown) => e),
  };
}

let harness: TelemetryTestHarness;

beforeAll(() => {
  if ('error' in registration) {
    throw new Error(`createTelemetryTestHarness() failed: ${String(registration.error)}`, {
      cause: registration.error,
    });
  }
  harness = registration.harness;
});

beforeEach(async () => {
  await harness.reset();
});

interface MetricPoint {
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly value: unknown;
}

function metricPoints(name: string): MetricPoint[] {
  const points: MetricPoint[] = [];
  for (const resourceMetrics of harness.metricExporter.getMetrics()) {
    for (const scopeMetrics of resourceMetrics.scopeMetrics) {
      for (const metric of scopeMetrics.metrics) {
        if (metric.descriptor.name !== name) continue;
        for (const point of metric.dataPoints) {
          points.push({ attributes: point.attributes, value: point.value });
        }
      }
    }
  }
  return points;
}

function counterTotal(name: string, attributes: Readonly<Record<string, string>>): number {
  return metricPoints(name)
    .filter((point) =>
      Object.entries(attributes).every(([key, value]) => point.attributes[key] === value),
    )
    .reduce((sum, point) => sum + (typeof point.value === 'number' ? point.value : 0), 0);
}

function logRecords(eventName: string) {
  return harness.logExporter
    .getFinishedLogRecords()
    .filter((record) => record.eventName === eventName);
}

/** Every exported signal, serialized: span names, attributes, events and status; log records; metrics. */
function exportedSignalsText(): string {
  const spans = harness.spanExporter.getFinishedSpans().map((span) => ({
    name: span.name,
    attributes: span.attributes,
    status: span.status,
    events: span.events.map((event) => ({ name: event.name, attributes: event.attributes })),
  }));
  const logs = harness.logExporter.getFinishedLogRecords().map((record) => ({
    eventName: record.eventName,
    body: record.body,
    severityText: record.severityText,
    attributes: record.attributes,
  }));
  const metrics = harness.metricExporter.getMetrics().flatMap((resourceMetrics) =>
    resourceMetrics.scopeMetrics.flatMap((scopeMetrics) =>
      scopeMetrics.metrics.map((metric) => ({
        name: metric.descriptor.name,
        description: metric.descriptor.description,
        points: metric.dataPoints.map((point) => point.attributes),
      })),
    ),
  );
  return JSON.stringify({ spans, logs, metrics });
}

/** The answer of today's fail-closed path (`IdentityForbiddenError`), unchanged by 048 (Q28). */
function expectForbiddenAnswer(answer: unknown): void {
  expect(answer).toBeInstanceOf(Error);
  expect(answer).toMatchObject({
    name: 'IdentityForbiddenError',
    code: 'AUTH_FORBIDDEN',
    message: 'Action is not permitted',
  });
}

describe('defineIdentityOperation fails closed (task 5.3b3)', () => {
  it('The wrapper fails closed: a Cerbos client that throws on the caller-tenant check denies', async () => {
    const { call, handler, resolve } = setup({ failOnCall: 0 });

    const answer = await call(validContext());

    expect(answer).toMatchObject({ code: 'AUTH_FORBIDDEN' });
    expect(handler).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('The wrapper fails closed: a Cerbos client that throws on the target check denies', async () => {
    const { call, handler } = setup({ failOnCall: 1 });

    const answer = await call(validContext());

    expect(answer).toMatchObject({ code: 'AUTH_FORBIDDEN' });
    expect(handler).not.toHaveBeenCalled();
  });

  it('The wrapper fails closed: a context with no tenant denies', async () => {
    const { call, handler, checkResources } = setup();
    const context = validContext();
    delete context['tenantId'];

    const answer = await call(context);

    expect(answer).toMatchObject({ code: 'AUTH_FORBIDDEN' });
    expect(handler).not.toHaveBeenCalled();
    expect(checkResources).not.toHaveBeenCalled();
  });

  it('The wrapper fails closed: a context with no actor denies', async () => {
    const { call, handler, checkResources } = setup();
    const context = validContext();
    delete context['actor'];

    const answer = await call(context);

    expect(answer).toMatchObject({ code: 'AUTH_FORBIDDEN' });
    expect(handler).not.toHaveBeenCalled();
    expect(checkResources).not.toHaveBeenCalled();
  });

  it('The wrapper fails closed: a principal with an empty role list denies', async () => {
    const { call, handler, checkResources } = setup();

    const answer = await call({ ...validContext(), principal: { roles: [] } });

    expect(answer).toMatchObject({ code: 'AUTH_FORBIDDEN' });
    expect(handler).not.toHaveBeenCalled();
    expect(checkResources).not.toHaveBeenCalled();
  });

  it('A well-formed context with a working Cerbos client still runs the handler', async () => {
    const { call, handler } = setup();

    const answer = await call(validContext());

    expect(answer).toEqual({ ok: true });
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

const CHECKS = [
  { check: 'caller check', callIndex: 0, callerAllowRecorded: 0 },
  { check: 'target check', callIndex: 1, callerAllowRecorded: 1 },
] as const;

describe('an authorization-engine error is an internal error, not a denial (048 task 10.2, D11)', () => {
  describe.each(CHECKS)('on the $check', ({ callIndex, callerAllowRecorded }) => {
    it('An engine outage on an identity operation is not counted as a denial', async () => {
      // GIVEN the authorization engine fails the check
      const { call, handler, checkResources } = setup({ failOnCall: callIndex });

      // WHEN an admin calls an identity operation
      const answer = await call(validContext());
      await harness.forceFlush();

      // THEN it fails with AUTH_FORBIDDEN as before (Q28), and the handler never runs
      expectForbiddenAnswer(answer);
      expect(handler).not.toHaveBeenCalled();
      expect(checkResources).toHaveBeenCalledTimes(callIndex + 1);

      // AND identity.internal_error is logged once, with the operation and the error type only
      const internalErrors = logRecords(INTERNAL_ERROR);
      expect(internalErrors, `one ${INTERNAL_ERROR} record`).toHaveLength(1);
      expect(internalErrors[0]?.severityText, 'the declared severity').toBe('ERROR');
      expect({ ...internalErrors[0]?.attributes }, 'exactly the declared attributes').toEqual({
        'tayzu.catalog.operation': PROCEDURE,
        'error.type': 'authz_unavailable',
      });

      // AND tayzu.authz.errors is incremented once for the resource kind and action
      const errorPoints = metricPoints(ERRORS_COUNTER);
      expect(errorPoints, `one ${ERRORS_COUNTER} data point`).toHaveLength(1);
      expect({ ...errorPoints[0]?.attributes }, 'exactly the declared attributes').toEqual({
        'tayzu.authz.resource.kind': KIND,
        'tayzu.authz.action': ACTION,
      });
      expect(errorPoints[0]?.value).toBe(1);

      // AND neither a deny decision nor catalog.security.authz_denied is recorded
      expect(
        counterTotal(DECISIONS_COUNTER, { 'tayzu.authz.decision': 'deny' }),
        'no deny decision',
      ).toBe(0);
      expect(logRecords(AUTHZ_DENIED), `no ${AUTHZ_DENIED} record`).toHaveLength(0);
      // The caller check that succeeded before a target-check outage is still an allow.
      expect(
        counterTotal(DECISIONS_COUNTER, {
          'tayzu.authz.decision': 'allow',
          'tayzu.authz.resource.kind': KIND,
          'tayzu.authz.action': ACTION,
        }),
      ).toBe(callerAllowRecorded);
    });

    it('An explicit denial is still a denial', async () => {
      // GIVEN the authorization engine answers the check with a deny
      const outcomes: Outcome[] = callIndex === 0 ? ['deny'] : ['allow', 'deny'];
      const { call, handler } = setup({ outcomes });

      // WHEN a member calls an admin-only identity operation
      const answer = await call({ ...validContext(), principal: { roles: ['member'] } });
      await harness.forceFlush();

      // THEN it fails with AUTH_FORBIDDEN
      expectForbiddenAnswer(answer);
      expect(handler).not.toHaveBeenCalled();

      // AND a deny decision is counted, with today's catalog.security.authz_denied
      expect(
        counterTotal(DECISIONS_COUNTER, {
          'tayzu.authz.decision': 'deny',
          'tayzu.authz.resource.kind': KIND,
          'tayzu.authz.action': ACTION,
          'tayzu.tenant.id': CALLER_TENANT,
        }),
        'one deny decision',
      ).toBe(1);
      const denied = logRecords(AUTHZ_DENIED);
      expect(denied, `one ${AUTHZ_DENIED} record`).toHaveLength(1);
      expect(denied[0]?.attributes).toMatchObject({
        'tayzu.tenant.id': CALLER_TENANT,
        'tayzu.authz.resource.kind': KIND,
        'tayzu.authz.action': ACTION,
      });

      // AND no internal error is logged or counted
      expect(logRecords(INTERNAL_ERROR), `no ${INTERNAL_ERROR} record`).toHaveLength(0);
      expect(counterTotal(ERRORS_COUNTER, {}), `no ${ERRORS_COUNTER} increment`).toBe(0);
    });

    it('The internal error carries no free text', async () => {
      // GIVEN an engine error whose message holds a marker string
      const { call } = setup({ failOnCall: callIndex });

      // WHEN it is logged
      const answer = await call(validContext());
      await harness.forceFlush();

      // The internal error really was logged, so the absence below is not vacuous.
      expect(logRecords(INTERNAL_ERROR), `one ${INTERNAL_ERROR} record`).toHaveLength(1);

      // THEN the marker appears in no exported span, metric or log attribute
      expect(exportedSignalsText()).not.toContain(ENGINE_MARKER);

      // AND not in the error the caller receives (its message, stack, cause or any property)
      expectForbiddenAnswer(answer);
      expect(inspect(answer, { depth: Infinity, showHidden: true })).not.toContain(ENGINE_MARKER);
      expect(JSON.stringify(answer)).not.toContain(ENGINE_MARKER);
    });
  });
});
