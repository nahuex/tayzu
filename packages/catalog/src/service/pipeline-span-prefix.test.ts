/**
 * Unit test for task 2.6 of 004-integrations-sdk-core (design D9): the operations of the
 * integrations "run in the pipeline of `@tayzu/catalog` [...], which [...] takes the name of the
 * span". The subpath of the package is in `pipeline-subpath.test.ts`.
 *
 * The operations are composed and authorized by plan, so they use no connection and no Cerbos.
 */
import { SpanStatusCode, trace } from '@opentelemetry/api';
import type { CerbosClient } from '@tayzu/authz';
import { Pool } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: the harness registers before `./pipeline.js` makes its tracer.
import { registration, type TelemetryTestHarness } from './__fixtures__/registered-harness.js';
import { onlySpan } from './__fixtures__/telemetry-assertions.js';
import { CatalogError } from '../domain/errors.js';
import { defineCatalogOperation, PLAN_AUTHORIZED } from './pipeline.js';

const NAME = 'span_prefix_test';

function registeredHarness(): TelemetryTestHarness {
  if ('error' in registration) {
    throw new Error('the telemetry harness did not register', { cause: registration.error });
  }
  return registration.harness;
}

const harness = registeredHarness();

const context = {
  tenantId: 'tenant-1',
  actor: { type: 'user', id: 'user-1' },
  principal: { roles: ['admin'] },
};

const COMMON_ATTRIBUTES = {
  'tayzu.tenant.id': 'tenant-1',
  'tayzu.actor.type': 'user',
  'tayzu.actor.id': 'user-1',
  'tayzu.catalog.operation': NAME,
};

const unused = {
  // Never connected: a composed operation gets no connection.
  pool: new Pool(),
  authz: {
    checkResources: () =>
      Promise.reject(new Error('an operation authorized by plan checks nothing')),
  } as unknown as CerbosClient,
};

/** Resolves to the id of the span that is active inside the operation. */
const activeSpanId = (): Promise<string | undefined> =>
  Promise.resolve(trace.getActiveSpan()?.spanContext().spanId);

function spanNames(): string[] {
  return harness.spanExporter.getFinishedSpans().map((span) => span.name);
}

describe('the name of the span of an operation (004 task 2.6)', () => {
  afterEach(async () => {
    await harness.reset();
  });

  it('is integrations.<name> with the prefix of the integrations, and has the usual attributes', async () => {
    const operation = defineCatalogOperation<undefined, string | undefined>({
      ...unused,
      name: NAME,
      spanPrefix: 'integrations',
      authorization: PLAN_AUTHORIZED,
      compose: activeSpanId,
    });

    const active = await operation(context, undefined);
    await harness.forceFlush();

    expect(spanNames()).toEqual([`integrations.${NAME}`]);
    const span = onlySpan(harness.spanExporter, `integrations.${NAME}`);
    expect(span.attributes).toMatchObject(COMMON_ATTRIBUTES);
    expect(span.status.code).not.toBe(SpanStatusCode.ERROR);
    expect(active, 'it is the active span of the operation').toBe(span.spanContext().spanId);
  });

  it('is integrations.<name> also when the operation fails', async () => {
    const operation = defineCatalogOperation<undefined, never>({
      ...unused,
      name: NAME,
      spanPrefix: 'integrations',
      authorization: PLAN_AUTHORIZED,
      compose: () => Promise.reject(new CatalogError('CATALOG_NOT_FOUND', 'Not found')),
    });

    await expect(operation(context, undefined)).rejects.toMatchObject({
      code: 'CATALOG_NOT_FOUND',
    });
    await harness.forceFlush();

    expect(spanNames()).toEqual([`integrations.${NAME}`]);
    const span = onlySpan(harness.spanExporter, `integrations.${NAME}`);
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.attributes).toMatchObject({
      ...COMMON_ATTRIBUTES,
      'error.type': 'CATALOG_NOT_FOUND',
    });
  });

  /** 006 task 2.6 and 055: the operations of the workflows, of their secrets and of the answers. */
  it.each(['workflows', 'workflowSecrets', 'workflowInputs'] as const)(
    'is %s.<name> too',
    async (spanPrefix) => {
      const operation = defineCatalogOperation<undefined, string | undefined>({
        ...unused,
        name: NAME,
        spanPrefix,
        authorization: PLAN_AUTHORIZED,
        compose: activeSpanId,
      });

      await operation(context, undefined);
      await harness.forceFlush();

      expect(spanNames()).toEqual([`${spanPrefix}.${NAME}`]);
    },
  );

  it('is catalog.<name> with no prefix', async () => {
    const operation = defineCatalogOperation<undefined, string | undefined>({
      ...unused,
      name: NAME,
      authorization: PLAN_AUTHORIZED,
      compose: activeSpanId,
    });

    await operation(context, undefined);
    await harness.forceFlush();

    expect(spanNames()).toEqual([`catalog.${NAME}`]);
  });
});
