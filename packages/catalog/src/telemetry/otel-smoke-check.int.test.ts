/**
 * `otel-smoke-check` (tasks 10.1, 10.2, 10.3, openspec/changes/archive/2026-09-28-001-catalog-core;
 * design.md, "Observability contract"; spec "Telemetry contract").
 *
 * **This file is what `pnpm otel-smoke-check` runs.** `packages/catalog/package.json`
 * does not yet declare an `otel-smoke-check` script (task 10.1 is still red);
 * once it does, it MUST be exactly:
 *
 * ```json
 * "otel-smoke-check": "vitest run src/telemetry/otel-smoke-check.int.test.ts"
 * ```
 *
 * so that the root `pnpm otel-smoke-check` (`turbo run otel-smoke-check`,
 * `package.json`) and CI's dedicated job (task 1.7) both exercise exactly
 * this test, never a different or partial one. `contract.ts` (task 6.1) is
 * this test's executable mirror of design.md's "Observability contract"
 * section: every assertion below is *derived* from `SPANS`, `METRICS` and
 * `LOG_EVENTS`, so the design and this check stay in one place, and
 * `observability-auditor` only has to compare `contract.ts` against the
 * design once.
 *
 * ## What this test does
 *
 * 1. **Task 10.1** ("Declared telemetry is emitted"): drives every one of the
 *    12 public catalog operations, through the real, in-process API router
 *    (`../api/router.ts`'s `createCatalogRouter`, called with
 *    `createRouterClient`, design D2 — never an HTTP listener), once on the
 *    happy path and once per applicable `CATALOG_*` error class (validation,
 *    not found, already exists, version conflict, reference violation,
 *    schema incompatible, reserved identifier, limit exceeded, context
 *    required), plus a forced, unmapped Postgres constraint error for the
 *    tenth, `internal`, class. Every span and metric `contract.ts` declares
 *    is then asserted present with its required attributes (and its
 *    conditional attributes, on the specific scenario whose condition makes
 *    them apply), and every log event is asserted present with its declared
 *    attributes.
 * 2. **Task 10.2** (cardinality guard): every metric data point captured
 *    during the whole run carries only attribute keys from that metric's
 *    *complete* allowed set in `contract.ts` — no more, no fewer keys than
 *    declared are permitted as extras. An undeclared key (design.md's own
 *    example, `tayzu.catalog.entity.identifier`) fails this test.
 * 3. **Task 10.3** (marker leak, spec "Property values never reach
 *    telemetry"): creates an entity with a property value
 *    `"secret-marker-123"` and a title `"Title-marker-456"`, forces a real,
 *    unmapped database constraint error on a later write of that same
 *    entity, and asserts neither marker string appears anywhere in any
 *    exported span (name, attribute, or event — including the raw `pg.*`
 *    spans `@opentelemetry/instrumentation-pg` emits, task 1.4's deferred
 *    check), metric attribute, or log record (body or attributes), across
 *    the *entire* run, not just this scenario's own slice.
 * 4. **003 task 3.7** (search and sort): `search.entities` runs on success,
 *    with a denied plan and once per error class (a `/q` validation failure,
 *    a limit over 50), and its span `catalog.entity.search` carries the
 *    normalized query length (an integer), the limit as
 *    `tayzu.catalog.page.size`, the result count and nothing else;
 *    `catalog.entity.list` carries `tayzu.catalog.sort.field`
 *    (`identifier`|`title`|`updated_at`) and `tayzu.catalog.sort.order`
 *    (`asc`|`desc`), the default sort included; both catalog metrics carry the
 *    operation value `entity.search`. The marker-leak case adds a query
 *    marker (spec "The query text never reaches telemetry").
 *
 * ## Why a real Postgres constraint error, forced without touching production code
 *
 * Every mutating operation's handler ends with `appendChangeEvent`
 * (`../persistence/change-events.ts`), whose own insert has no
 * `throwMappedXError` catching it (design D9's constraint-name mapping only
 * ever covers a write's *own* table). `forceChangeEventPkCollision` below
 * reads the tenant's current `catalog_tenant_sequence.last_seq` and plants a
 * phantom `catalog_change_event` row at exactly the `seq` value the next
 * mutation's own `appendChangeEvent` will compute and try to insert. That
 * insert then collides on the real `catalog_change_event_pkey` (tenant_id,
 * seq) constraint — a genuine, unmapped Postgres error (design D3 step 5) —
 * deterministically, on a brand-new tenant that has not mutated anything
 * else yet, with no timing race and no change to any production file.
 *
 * ## Import order (design D1)
 *
 * `../service/__fixtures__/registered-harness.js` registers the telemetry
 * test harness — and, inside it, constructs `PgInstrumentation` — while this
 * file's module graph loads. It must be the first same-package import below:
 * `@tayzu/db` (`runMigrations`) and
 * `../service/__fixtures__/blueprint-test-helpers.js` (via
 * `drizzle-orm/node-postgres`) both transitively load the `pg` module, and
 * `../api/router.ts` -> `../service/blueprints.ts` / `../service/entities.ts`
 * -> `../service/pipeline.ts` -> `../telemetry/instruments.ts` all create
 * their tracer, meter instruments and logger at import time: the OTel
 * metrics API has no proxy meter provider, so any of that happening before
 * registration would make every later instrument a permanent no-op.
 */
import { ADMIN_PRINCIPAL, authz } from '../service/__fixtures__/authz-test-helpers.js';
import {
  registration,
  type TelemetryTestHarness,
} from '../service/__fixtures__/registered-harness.js';

import { randomUUID } from 'node:crypto';

import type { Attributes } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api-logs';
import { createRouterClient } from '@orpc/server';
import { runMigrations } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  expectCatalogErrorCode,
  randomTenantId,
  type TestDb,
} from '../service/__fixtures__/blueprint-test-helpers.js';
import { customizationServices } from '../service/__fixtures__/customization-services.js';
import {
  and,
  gate,
  isPage,
  observedPool,
  or,
  refusal,
  rule,
} from '../service/__fixtures__/entities-query-helpers.js';
import { seedCatalog } from '../persistence/__fixtures__/filter-seed.js';
import {
  GOOD,
  NO_OWNER,
  openResultsWorld,
  type ResultsWorld,
} from '../service/__fixtures__/rule-results-helpers.js';
import {
  condition,
  query,
  refusal as scorecardRefusal,
  ruleOf,
  scorecardService,
} from '../service/__fixtures__/scorecard-helpers.js';
import { teamSeeds } from '../service/__fixtures__/team-test-helpers.js';
import {
  finishedLogRecords,
  finishedSpans,
  sumDataPoints,
} from '../service/__fixtures__/telemetry-assertions.js';
import type { CatalogContext } from '../domain/context.js';
import { isCatalogError, type CatalogErrorCode } from '../domain/errors.js';
import { createBlueprintService, type BlueprintService } from '../service/blueprints.js';
import { createCalculations } from '../service/calculations.js';
import { createRuleDeadlines } from '../service/rule-deadlines.js';
import { createRuleNotices } from '../service/rule-notices.js';
import { createTimers } from '../service/timers.js';
import { createEntityService, type EntityService } from '../service/entities.js';
import { createCatalogRouter } from '../api/router.js';
import {
  COMMON_OPERATION_SPAN_ATTRIBUTES,
  LOG_EVENTS,
  METRICS,
  SPANS,
  type LogEventContract,
} from './contract.js';

type SpanExporterLike = TelemetryTestHarness['spanExporter'];
type ReadableSpanLike = ReturnType<SpanExporterLike['getFinishedSpans']>[number];
type MetricExporterLike = TelemetryTestHarness['metricExporter'];

function registeredHarness(): TelemetryTestHarness {
  if ('error' in registration) {
    throw new Error(
      `createTelemetryTestHarness() failed while the test module graph loaded: ${String(registration.error)}`,
      { cause: registration.error },
    );
  }
  return registration.harness;
}

const DEFAULT_ACTOR: CatalogContext['actor'] = { type: 'user', id: 'smoke-user-1' };

function ctx(tenantId: string, actor: CatalogContext['actor'] = DEFAULT_ACTOR): CatalogContext {
  return { tenantId, actor, principal: ADMIN_PRINCIPAL };
}

/** Every data point of `name`, across every metric export collected so far, regardless of instrument type. */
function allMetricDataPointAttributes(exporter: MetricExporterLike, name: string): Attributes[] {
  const attributes: Attributes[] = [];
  for (const resourceMetrics of exporter.getMetrics()) {
    for (const scopeMetrics of resourceMetrics.scopeMetrics) {
      for (const metric of scopeMetrics.metrics) {
        if (metric.descriptor.name === name) {
          for (const dataPoint of metric.dataPoints) {
            attributes.push(dataPoint.attributes);
          }
        }
      }
    }
  }
  return attributes;
}

const SEVERITY_NUMBER_BY_NAME: Record<LogEventContract['severity'], SeverityNumber> = {
  INFO: SeverityNumber.INFO,
  WARN: SeverityNumber.WARN,
  ERROR: SeverityNumber.ERROR,
};

/**
 * `catalog.audit.mutation`'s on-behalf-of attributes are documented in
 * design.md as present "when present" (an actor delegate), not on every
 * record. None of this file's scenarios use `actor.onBehalfOf`, so this test
 * does not require them on every captured record of that event. The visibility
 * is present only for a `saved_view` (047 design D9), which has its own check, and so
 * are the attributes of a `rule_exception` (057 design D5).
 */
const CONDITIONAL_LOG_ATTRIBUTES: ReadonlySet<string> = new Set([
  'tayzu.actor.on_behalf_of.type',
  'tayzu.actor.on_behalf_of.id',
  'tayzu.catalog.view.visibility',
  'tayzu.catalog.rule_exception.state',
  'tayzu.catalog.rule_exception.until',
  'tayzu.catalog.rule_exception.entity.id',
  'tayzu.catalog.rule_exception.scorecard.id',
  'tayzu.catalog.rule_exception.asked_by.type',
  'tayzu.catalog.rule_exception.asked_by.id',
  // Only of a `blueprint_permissions` (014 design D5).
  'tayzu.catalog.permissions.changed',
  'tayzu.catalog.permissions.added',
  'tayzu.catalog.permissions.removed',
]);

/** Tracks new spans of `name` appended after this call, without depending on a `forceFlush()` (`SimpleSpanProcessor` exports synchronously on `span.end()`). */
function spanTracker(exporter: SpanExporterLike, name: string): () => ReadableSpanLike {
  const startIndex = finishedSpans(exporter, name).length;
  return () => {
    const spans = finishedSpans(exporter, name);
    const span = spans[startIndex];
    if (span === undefined) {
      throw new Error(
        `expected a new "${name}" span to have been captured since this tracker started`,
      );
    }
    return span;
  };
}

/** 003 design, Spans table: `tayzu.catalog.search.query_length` is an integer, the normalized length. */
function expectSearchQueryLength(span: ReadableSpanLike, expected: number): void {
  const value = span.attributes['tayzu.catalog.search.query_length'];
  expect(
    typeof value === 'number' && Number.isInteger(value),
    `catalog.entity.search must record tayzu.catalog.search.query_length as an integer, got ${String(value)}`,
  ).toBe(true);
  expect(value).toBe(expected);
}

/**
 * Spec "Cross-blueprint entity search": "the operation's span MUST carry only
 * the query length, the limit and the result count". So a
 * `catalog.entity.search` span carries no key beyond the common operation
 * attributes, the ones `contract.ts` declares for it, and `error.type` on a
 * failure: no key can hold the query text.
 */
function expectOnlySearchSpanAttributes(span: ReadableSpanLike): void {
  const spanContract = SPANS.find((entry) => entry.name === 'catalog.entity.search');
  expect(spanContract, 'contract.ts must declare the span catalog.entity.search').toBeDefined();
  const allowed = new Set<string>([
    ...COMMON_OPERATION_SPAN_ATTRIBUTES,
    ...(spanContract?.requiredAttributes ?? []),
    ...(spanContract?.conditionalAttributes ?? []),
    'error.type',
  ]);
  for (const key of Object.keys(span.attributes)) {
    expect(
      allowed.has(key),
      `catalog.entity.search carries the undeclared attribute "${key}"`,
    ).toBe(true);
  }
}

/** All a caller can see of a refused call, as plain data. */
async function errorAnswer(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  return promise.then(
    () => ({ code: 'ok' }),
    (error: unknown) => {
      const { name, code, status, message, data } = error as Record<string, unknown>;
      return { name, code, status, message, data };
    },
  );
}

/** 047 design, Metrics table: the values `tayzu.catalog.operation` gains. */
const CUSTOMIZATION_OPERATIONS = [
  'layout.get',
  'layout.set',
  'layout.reset',
  'view.list',
  'view.get',
  'view.create',
  'view.update',
  'view.delete',
  'appearance.get',
  'appearance.set',
] as const;

/** 053 design, Observability contract: the values `tayzu.catalog.operation` gains. */
const TEAM_OPERATIONS = [
  'team.create',
  'team.update',
  'team.member.add',
  'team.member.remove',
  'team.delete',
] as const;

/** 014 design, Observability contract: the values `tayzu.catalog.operation` gains. */
const PERMISSION_OPERATIONS = [
  'blueprint.permissions.set',
  'blueprint.permissions.get',
  'blueprint.permissions.explain',
] as const;

/** 012 design, Observability contract: the values `tayzu.catalog.operation` gains. */
const SCORECARD_OPERATIONS = [
  'scorecard.create',
  'scorecard.get',
  'scorecard.list',
  'scorecard.update',
  'scorecard.summary',
  'scorecard.ofEntity',
  'scorecard.levels',
  'scorecard.delete',
] as const;

/** 013 design, Observability contract: the values `tayzu.catalog.operation` gains. */
const SCORECARD_GROUP_OPERATIONS = [
  'scorecard_group.create',
  'scorecard_group.get',
  'scorecard_group.list',
  'scorecard_group.update',
  'scorecard_group.delete',
] as const;

/** 057 design, Observability contract: the values `tayzu.catalog.operation` gains. */
const RULE_DATE_OPERATIONS = [
  'rule_deadline.ofEntity',
  'rule_deadline.list',
  'rule_exception.ask',
  'rule_exception.list',
  'rule_exception.waiting',
  'rule_exception.withdraw',
  'rule_exception.approve',
  'rule_exception.reject',
  'rule_exception.revoke',
] as const;

/**
 * An operation span carries only the common attributes, the ones `contract.ts` declares
 * for it, and those of the authorization check and of a failure.
 */
function expectOnlyDeclaredAttributes(span: ReadableSpanLike): void {
  const declared = SPANS.find((entry) => entry.name === span.name);
  const allowed = new Set<string>([
    ...COMMON_OPERATION_SPAN_ATTRIBUTES,
    ...(declared?.requiredAttributes ?? []),
    ...(declared?.conditionalAttributes ?? []),
    'tayzu.authz.cerbos.call_id',
    'error.type',
  ]);
  expect(
    Object.keys(span.attributes).filter((key) => !allowed.has(key)),
    `undeclared attributes of ${span.name}`,
  ).toEqual([]);
}

/** Everything exported so far that could hold a text: spans, metrics and logs. */
function exportedTelemetry(harness: TelemetryTestHarness): string {
  return JSON.stringify([
    harness.spanExporter
      .getFinishedSpans()
      .map(({ name, attributes, events, status }) => ({ name, attributes, events, status })),
    harness.metricExporter
      .getMetrics()
      .flatMap(({ scopeMetrics }) => scopeMetrics)
      .flatMap(({ metrics }) => metrics)
      .map(({ descriptor, dataPoints }) => ({
        descriptor,
        attributes: dataPoints.map((point) => point.attributes),
      })),
    [...harness.logExporter.getFinishedLogRecords()].map(({ eventName, body, attributes }) => ({
      eventName,
      body,
      attributes,
    })),
  ]);
}

/** Tracks a single new log record of `eventName`, as `spanTracker` does for a span. */
function logTracker(
  exporter: TelemetryTestHarness['logExporter'],
  eventName: string,
): () => ReturnType<TelemetryTestHarness['logExporter']['getFinishedLogRecords']>[number] {
  const startIndex = finishedLogRecords(exporter, eventName).length;
  return () => {
    const records = finishedLogRecords(exporter, eventName);
    const record = records[startIndex];
    if (record === undefined) {
      throw new Error(
        `expected a new "${eventName}" log record to have been captured since this tracker started`,
      );
    }
    return record;
  };
}

/** design.md, "Blueprint" table: a trivial relation target with no properties or relations of its own. */
function teamDefinition() {
  return {
    identifier: 'team',
    title: { en: 'Team' },
    schema: { properties: {}, required: [] },
  };
}

interface WidgetDefinitionOptions {
  /** Default `true`: a required `name` string property. */
  readonly includeName?: boolean;
  /** Default `false`: an additional, always-optional `note` string property. */
  readonly includeNote?: boolean;
}

/**
 * The main entity blueprint this file drives almost every entity operation
 * against: a `name` (required, by default) and `tag` (always optional)
 * property, a `health` status property, and an optional `owner` relation to
 * `team()`. `includeName: false` is what task 7.4/D7's "removing a property
 * that has values is incompatible" scenario needs to force
 * `CATALOG_SCHEMA_INCOMPATIBLE`.
 */
function widgetDefinition(options: WidgetDefinitionOptions = {}) {
  const includeName = options.includeName ?? true;
  const includeNote = options.includeNote ?? false;

  const properties: Record<string, unknown> = {
    tag: { type: 'string', title: { en: 'Tag' } },
  };
  const required: string[] = [];
  if (includeName) {
    properties['name'] = { type: 'string', title: { en: 'Name' } };
    required.push('name');
  }
  if (includeNote) {
    properties['note'] = { type: 'string', title: { en: 'Note' } };
  }

  return {
    identifier: 'widget',
    title: { en: 'Widget' },
    schema: { properties, required },
    statusSchema: {
      properties: { health: { type: 'string', title: { en: 'Health' } } },
      required: [],
    },
    relations: { owner: { title: { en: 'Owner' }, target: 'team', many: false, required: false } },
  };
}

/**
 * Forces a genuine, unmapped Postgres constraint error on `tenantId`'s next
 * mutation (see the module doc comment's "Why a real Postgres constraint
 * error" section): plants a phantom `catalog_change_event` row occupying the
 * exact `seq` value `appendChangeEvent`'s own `nextSeq()` will compute for
 * this tenant's very next mutation, so that mutation's own insert into
 * `catalog_change_event` collides on `catalog_change_event_pkey` (tenant_id,
 * seq). Call this immediately before the one operation call that must fail,
 * against a tenant that has not mutated anything else since.
 */
async function forceChangeEventPkCollision(
  pool: TestDb['$client'],
  tenantId: string,
): Promise<void> {
  const { rows } = await pool.query<{ last_seq: string }>(
    'select last_seq from catalog_tenant_sequence where tenant_id = $1',
    [tenantId],
  );
  const currentLastSeq = rows[0] ? BigInt(rows[0].last_seq) : 0n;
  const nextSeq = (currentLastSeq + 1n).toString();

  await pool.query(
    `insert into catalog_change_event
       (tenant_id, seq, occurred_at, actor_type, actor_id, action, resource_kind,
        blueprint_identifier, resource_identifier, version, changed_fields, snapshot)
     values
       ($1, $2, now(), 'system', 'sys', 'created', 'entity', 'phantom', 'phantom', 1, '{}'::text[], '{}'::jsonb)`,
    [tenantId, nextSeq],
  );
}

describe('otel-smoke-check (tasks 10.1, 10.2, 10.3; design.md "Observability contract"; spec "Telemetry contract")', () => {
  let db: TestDb;
  let pool: TestDb['$client'];
  let harness: TelemetryTestHarness;
  let world: ResultsWorld;
  let client: ReturnType<
    typeof createRouterClient<ReturnType<typeof createCatalogRouter>, Record<string, unknown>>
  >;

  beforeAll(async () => {
    // Migrations need the owner connection: tayzu_app has no DDL privilege
    // (task 6.3, design D6 Q1a). `db` is also `forceChangeEventPkCollision`'s
    // connection below: that helper runs raw selects/inserts outside
    // withTenantTransaction, with no app.tenant_id session setting, so the
    // owner connection is the only one that can see and plant those rows
    // under RLS.
    db = connectAsOwner(databaseUrl());
    await runMigrations(db.$client);
    harness = registeredHarness();

    // The services under test run through the real tenant_isolation RLS
    // policy, exactly like production.
    pool = connect(databaseUrl()).$client;
    const blueprints: BlueprintService = createBlueprintService({ pool, authz });
    const entities: EntityService = createEntityService({ pool, authz });
    const router = createCatalogRouter({
      blueprints,
      entities,
      ...customizationServices({
        pool,
        authz,
        readCaller: () =>
          Promise.resolve({ isActive: true, ids: ['u1'], principal: { roles: ['member'] } }),
      }),
    });
    client = createRouterClient(router, { context: (raw: Record<string, unknown>) => raw });
    world = await openResultsWorld();
  }, 60_000);

  afterAll(async () => {
    await harness.shutdown();
    await world.end();
    await endQuietly(pool);
    await endQuietly(db.$client);
  }, 60_000);

  /** An organization with these calculations, and the entity `calculated-entity`. */
  async function calculatedTenant(
    expressions: Readonly<Record<string, string>>,
    title = 'Calculated',
  ): Promise<string> {
    const tenantId = randomTenantId();
    const host = { context: ctx(tenantId) };
    await client.blueprints.create(
      {
        identifier: 'calculated',
        title: { en: 'Calculated' },
        schema: { properties: {}, required: [] },
        calculationProperties: Object.fromEntries(
          Object.entries(expressions).map(([name, calculation]) => [
            name,
            { title: 'Calculation', type: 'string', calculation },
          ]),
        ),
      },
      host,
    );
    const identifier = 'calculated-entity';
    await client.entities.create({ blueprint: 'calculated', identifier, title }, host);
    return tenantId;
  }

  /** One step, of a worker that starts and stops. */
  async function refreshWith(own: typeof pool, tenantId: string) {
    const calculations = createCalculations({ pool: own });
    try {
      return await calculations.refresh(tenantId);
    } finally {
      await calculations.close();
    }
  }

  async function drainCalculations(tenantId: string): Promise<void> {
    for (let step = 0; step < 20; step += 1) {
      if ((await refreshWith(pool, tenantId)).outcome === 'idle') return;
    }
    throw new Error('the steps do not end');
  }

  it('runs every operation once successfully and once per applicable error class, and every declared span, metric and log event is observed with its required (and, where the condition holds, conditional) attributes (spec "Declared telemetry is emitted"; task 10.1; 003 task 3.7 search and sort)', async () => {
    const tenantId = randomTenantId();
    const hostContext = ctx(tenantId);

    // ---------------------------------------------------------------
    // Success matrix: every one of the 12 procedures, plus every child
    // span's trigger condition (a compiled validator's entity write, a
    // blueprint update, a relation write).
    // ---------------------------------------------------------------

    // 1. blueprints.create (team: the relation target).
    const captureTeamCreate = spanTracker(harness.spanExporter, 'catalog.blueprint.create');
    await client.blueprints.create(teamDefinition(), { context: hostContext });
    const teamCreateSpan = captureTeamCreate();
    expect(teamCreateSpan.attributes['tayzu.catalog.blueprint.identifier']).toBe('team');
    for (const key of COMMON_OPERATION_SPAN_ATTRIBUTES) {
      expect(
        teamCreateSpan.attributes[key],
        `catalog.blueprint.create missing common attribute ${key}`,
      ).not.toBeUndefined();
    }

    // 1 (again). blueprints.create (widget: the main entity blueprint).
    const captureWidgetCreate = spanTracker(harness.spanExporter, 'catalog.blueprint.create');
    const widgetV1 = await client.blueprints.create(widgetDefinition(), { context: hostContext });
    captureWidgetCreate();
    expect(widgetV1.version).toBe(1);

    // 2. blueprints.get
    const captureGet = spanTracker(harness.spanExporter, 'catalog.blueprint.get');
    await client.blueprints.get({ identifier: 'widget' }, { context: hostContext });
    const getSpan = captureGet();
    expect(getSpan.attributes['tayzu.catalog.blueprint.identifier']).toBe('widget');

    // 3. blueprints.list -- conditional tayzu.catalog.result.count.
    const captureList = spanTracker(harness.spanExporter, 'catalog.blueprint.list');
    const blueprintPage = await client.blueprints.list({ pageSize: 10 }, { context: hostContext });
    const listSpan = captureList();
    expect(blueprintPage.items.map((item) => item.identifier)).toEqual(
      expect.arrayContaining(['team', 'widget']),
    );
    expect(listSpan.attributes['tayzu.catalog.page.size']).toBe(10);
    expect(listSpan.attributes['tayzu.catalog.result.count']).toBe(blueprintPage.items.length);

    // 5 (before 4). entities.create -- the relation targets.
    const captureTeamACreate = spanTracker(harness.spanExporter, 'catalog.entity.create');
    await client.entities.create(
      { blueprint: 'team', identifier: 'team-a', title: 'Team A' },
      { context: hostContext },
    );
    const teamACreateSpan = captureTeamACreate();
    // No relation on `team`: the conditional attribute, and the child
    // `catalog.relations.resolve` span, are both correctly absent here.
    expect(teamACreateSpan.attributes['tayzu.catalog.relation.target.count']).toBeUndefined();

    await client.entities.create(
      { blueprint: 'team', identifier: 'team-b', title: 'Team B' },
      { context: hostContext },
    );

    // 5 (again). entities.create (widget-1) -- a relation is written:
    // conditional tayzu.catalog.relation.target.count on the create span,
    // the child catalog.entity.validate span, and the child
    // catalog.relations.resolve span.
    const captureWidget1Create = spanTracker(harness.spanExporter, 'catalog.entity.create');
    const captureValidate = spanTracker(harness.spanExporter, 'catalog.entity.validate');
    const captureResolve = spanTracker(harness.spanExporter, 'catalog.relations.resolve');
    await client.entities.create(
      {
        blueprint: 'widget',
        identifier: 'widget-1',
        title: 'Widget One',
        spec: { properties: { name: 'Widget One', tag: 'alpha' }, relations: { owner: 'team-a' } },
      },
      { context: hostContext },
    );
    const widget1CreateSpan = captureWidget1Create();
    const validateSpan = captureValidate();
    const resolveSpan = captureResolve();
    expect(widget1CreateSpan.attributes['tayzu.catalog.blueprint.identifier']).toBe('widget');
    expect(widget1CreateSpan.attributes['tayzu.catalog.entity.identifier']).toBe('widget-1');
    expect(widget1CreateSpan.attributes['tayzu.catalog.relation.target.count']).toBe(1);
    expect(validateSpan.attributes['tayzu.catalog.blueprint.identifier']).toBe('widget');
    // A successful validation: the conditional issue-count attribute is
    // correctly absent.
    expect(validateSpan.attributes['tayzu.catalog.validation.issue.count']).toBeUndefined();
    expect(resolveSpan.attributes['tayzu.catalog.relation.target.count']).toBe(1);
    expect(resolveSpan.attributes['tayzu.catalog.relation.missing.count']).toBeUndefined();

    // 6. entities.get
    const captureEntityGet = spanTracker(harness.spanExporter, 'catalog.entity.get');
    await client.entities.get(
      { blueprint: 'widget', identifier: 'widget-1' },
      { context: hostContext },
    );
    const entityGetSpan = captureEntityGet();
    expect(entityGetSpan.attributes['tayzu.catalog.entity.identifier']).toBe('widget-1');

    // 7. entities.list -- conditional tayzu.catalog.result.count.
    const captureEntityList = spanTracker(harness.spanExporter, 'catalog.entity.list');
    const entityPage = await client.entities.list(
      { blueprint: 'widget', pageSize: 10 },
      { context: hostContext },
    );
    const entityListSpan = captureEntityList();
    expect(entityListSpan.attributes['tayzu.catalog.result.count']).toBe(entityPage.items.length);
    expect(entityPage.items.length).toBeGreaterThan(0);
    // 003 design, Spans table: catalog.entity.list's sort field and order are
    // *required* attributes, so the default sort (identifier asc, design D6)
    // carries them too.
    expect(entityListSpan.attributes['tayzu.catalog.sort.field']).toBe('identifier');
    expect(entityListSpan.attributes['tayzu.catalog.sort.order']).toBe('asc');

    // 7 (again). entities.list with non-default sorts (003 task 3.7): the
    // attribute value is the snake_case sort key (`identifier`|`title`|
    // `updated_at`), whatever the API's query enum spells it.
    for (const [sort, order, expectedField] of [
      ['updatedAt', 'desc', 'updated_at'],
      ['title', 'asc', 'title'],
      ['identifier', 'desc', 'identifier'],
    ] as const) {
      const captureSortedList = spanTracker(harness.spanExporter, 'catalog.entity.list');
      await client.entities.list(
        { blueprint: 'widget', pageSize: 10, sort, order },
        { context: hostContext },
      );
      const sortedListSpan = captureSortedList();
      expect(
        sortedListSpan.attributes['tayzu.catalog.sort.field'],
        `catalog.entity.list sorted by ${sort} ${order} must record its sort field`,
      ).toBe(expectedField);
      expect(
        sortedListSpan.attributes['tayzu.catalog.sort.order'],
        `catalog.entity.list sorted by ${sort} ${order} must record its sort order`,
      ).toBe(order);
    }

    // entities.query (005 task 6.7, design "Observability contract"): the attributes of the list,
    // and the size of the filter. A group counts as a rule.
    const captureQuery = spanTracker(harness.spanExporter, 'catalog.entity.query');
    const queried = await client.entities.query(
      {
        blueprint: 'widget',
        query: and(
          rule('$identifier', '!=', 'nothing'),
          or(rule('status:health', 'isEmpty'), { relation: 'owner', operator: 'isEmpty' }),
        ),
        sort: 'updatedAt',
        order: 'desc',
        pageSize: 7,
      },
      { context: hostContext },
    );
    const querySpan = captureQuery();
    expect(queried.items.length).toBeGreaterThan(0);
    expect(querySpan.attributes).toMatchObject({
      'tayzu.catalog.operation': 'entity.query',
      'tayzu.catalog.blueprint.identifier': 'widget',
      'tayzu.catalog.page.size': 7,
      'tayzu.catalog.sort.field': 'updated_at',
      'tayzu.catalog.sort.order': 'desc',
      'tayzu.catalog.filter.rule.count': 4,
      'tayzu.catalog.filter.relation.count': 1,
      'tayzu.catalog.result.count': queried.items.length,
    });
    expectOnlyDeclaredAttributes(querySpan);

    // 13. search.entities (003 task 3.7, design "Observability contract"):
    // the span carries the *normalized* query length (trimmed, then NFC), the
    // limit and the result count, and nothing else beyond the common
    // attributes ("the operation's span MUST carry only the query length, the
    // limit and the result count").
    const captureSearch = spanTracker(harness.spanExporter, 'catalog.entity.search');
    const searchResult = await client.search.entities(
      { q: '  widget  ', limit: 10 },
      { context: hostContext },
    );
    const searchSpan = captureSearch();
    // Only widget-1 exists yet (widget-2 is created by step 8 below).
    expect(searchResult.items.map((item) => item.identifier)).toEqual(
      expect.arrayContaining(['widget-1']),
    );
    expect(searchResult.items.length).toBeGreaterThan(0);
    expect(searchSpan.status.code).not.toBe(2 /* SpanStatusCode.ERROR */);
    expect(searchSpan.attributes['error.type']).toBeUndefined();
    expect(searchSpan.attributes['tayzu.catalog.operation']).toBe('entity.search');
    for (const key of COMMON_OPERATION_SPAN_ATTRIBUTES) {
      expect(
        searchSpan.attributes[key],
        `catalog.entity.search missing common attribute ${key}`,
      ).not.toBeUndefined();
    }
    expectSearchQueryLength(searchSpan, 'widget'.length);
    expect(searchSpan.attributes['tayzu.catalog.page.size']).toBe(10);
    expect(searchSpan.attributes['tayzu.catalog.result.count']).toBe(searchResult.items.length);
    expectOnlySearchSpanAttributes(searchSpan);

    // 13 (again). The default limit (20, spec "Cross-blueprint entity search")
    // is the recorded page size, and the length is the NFC-normalized one:
    // `Cafe` + U+0301 is 5 code units raw, `Café` (4) after NFC.
    const captureNfcSearch = spanTracker(harness.spanExporter, 'catalog.entity.search');
    await client.search.entities({ q: ' Café ' }, { context: hostContext });
    const nfcSearchSpan = captureNfcSearch();
    expectSearchQueryLength(nfcSearchSpan, 4);
    expect(nfcSearchSpan.attributes['tayzu.catalog.page.size']).toBe(20);
    expectOnlySearchSpanAttributes(nfcSearchSpan);

    // 13 (again). A denied plan (a viewer with no list grant: a real
    // ALWAYS_DENIED plan) is no result, not an error: the span succeeds,
    // with its required attributes and a result count of 0.
    const viewerContext: CatalogContext = {
      tenantId,
      actor: { type: 'user', id: 'smoke-viewer-1' },
      principal: { roles: ['viewer'], teams: ['platform'], moderatedBlueprints: [] },
    };
    const captureDeniedSearch = spanTracker(harness.spanExporter, 'catalog.entity.search');
    const deniedResult = await client.search.entities(
      { q: 'widget', limit: 5 },
      { context: viewerContext },
    );
    const deniedSearchSpan = captureDeniedSearch();
    expect(deniedResult).toEqual({ items: [] });
    expect(deniedSearchSpan.status.code).not.toBe(2 /* SpanStatusCode.ERROR */);
    expect(deniedSearchSpan.attributes['error.type']).toBeUndefined();
    expectSearchQueryLength(deniedSearchSpan, 'widget'.length);
    expect(deniedSearchSpan.attributes['tayzu.catalog.page.size']).toBe(5);
    expect(deniedSearchSpan.attributes['tayzu.catalog.result.count']).toBe(0);
    expectOnlySearchSpanAttributes(deniedSearchSpan);

    // 8. entities.upsert -- created, then updated, then unchanged: the
    // conditional tayzu.catalog.mutation attribute must record all three
    // (design.md: "(`created`|`updated`|`unchanged`)").
    const captureUpsertCreated = spanTracker(harness.spanExporter, 'catalog.entity.upsert');
    const widget2Created = await client.entities.upsert(
      {
        blueprint: 'widget',
        identifier: 'widget-2',
        title: 'Widget Two',
        mode: 'replace',
        spec: { properties: { name: 'Widget Two' }, relations: { owner: 'team-b' } },
      },
      { context: hostContext },
    );
    const upsertCreatedSpan = captureUpsertCreated();
    expect(widget2Created.outcome).toBe('created');
    expect(upsertCreatedSpan.attributes['tayzu.catalog.upsert.mode']).toBe('replace');
    expect(upsertCreatedSpan.attributes['tayzu.catalog.mutation']).toBe('created');

    const captureUpsertUpdated = spanTracker(harness.spanExporter, 'catalog.entity.upsert');
    const widget2Updated = await client.entities.upsert(
      {
        blueprint: 'widget',
        identifier: 'widget-2',
        title: 'Widget Two',
        mode: 'replace',
        spec: { properties: { name: 'Widget Two', tag: 'beta' }, relations: { owner: 'team-b' } },
      },
      { context: hostContext },
    );
    const upsertUpdatedSpan = captureUpsertUpdated();
    expect(widget2Updated.outcome).toBe('updated');
    expect(upsertUpdatedSpan.attributes['tayzu.catalog.mutation']).toBe('updated');

    const captureUpsertUnchanged = spanTracker(harness.spanExporter, 'catalog.entity.upsert');
    const widget2Unchanged = await client.entities.upsert(
      {
        blueprint: 'widget',
        identifier: 'widget-2',
        title: 'Widget Two',
        mode: 'replace',
        spec: { properties: { name: 'Widget Two', tag: 'beta' }, relations: { owner: 'team-b' } },
      },
      { context: hostContext },
    );
    const upsertUnchangedSpan = captureUpsertUnchanged();
    expect(widget2Unchanged.outcome).toBe('unchanged');
    // This is the enumerated 'unchanged' value design.md's own Spans table
    // names for this exact attribute -- not an optional extra, but one of
    // the three values the conditional attribute must be able to record.
    expect(
      upsertUnchangedSpan.attributes['tayzu.catalog.mutation'],
      'catalog.entity.upsert must record tayzu.catalog.mutation = "unchanged" on an idempotent upsert, exactly as it does for "created" and "updated"',
    ).toBe('unchanged');

    // 9. entities.writeStatus -- relations are written: conditional
    // tayzu.catalog.relation.target.count.
    const captureStatusWrite = spanTracker(harness.spanExporter, 'catalog.entity.status.write');
    const widget2Status = await client.entities.writeStatus(
      {
        blueprint: 'widget',
        identifier: 'widget-2',
        properties: { health: 'green' },
        relations: { owner: 'team-b' },
        observedGeneration: widget2Updated.generation,
        source: 'github',
      },
      { context: hostContext },
    );
    const statusWriteSpan = captureStatusWrite();
    expect(statusWriteSpan.attributes['tayzu.catalog.status.source']).toBe('github');
    expect(statusWriteSpan.attributes['tayzu.catalog.relation.target.count']).toBe(1);
    expect(widget2Status.status?.properties['health']).toBe('green');

    // 10. entities.listRelated -- conditional tayzu.catalog.result.count.
    const captureRelatedList = spanTracker(harness.spanExporter, 'catalog.entity.related.list');
    const related = await client.entities.listRelated(
      { blueprint: 'widget', identifier: 'widget-2', direction: 'forward' },
      { context: hostContext },
    );
    const relatedListSpan = captureRelatedList();
    expect(relatedListSpan.attributes['tayzu.catalog.related.direction']).toBe('forward');
    expect(relatedListSpan.attributes['tayzu.catalog.related.scope']).toBe('both');
    expect(related.items.length).toBeGreaterThan(0);
    expect(relatedListSpan.attributes['tayzu.catalog.result.count']).toBe(related.items.length);

    // 11. entities.delete, with detachReferences -- conditional
    // tayzu.catalog.detached.count: widget-1's optional `owner` relation to
    // team-a is detached.
    const captureDetachDelete = spanTracker(harness.spanExporter, 'catalog.entity.delete');
    await client.entities.delete(
      { blueprint: 'team', identifier: 'team-a', detachReferences: true },
      { context: hostContext },
    );
    const detachDeleteSpan = captureDetachDelete();
    expect(detachDeleteSpan.attributes['tayzu.catalog.detach_references']).toBe(true);
    expect(detachDeleteSpan.attributes['tayzu.catalog.detached.count']).toBe(1);

    // entities.create + entities.delete, without detachReferences: the
    // conditional detached.count is correctly absent.
    await client.entities.create(
      {
        blueprint: 'widget',
        identifier: 'widget-scratch',
        title: 'Scratch Widget',
        spec: { properties: { name: 'Scratch' } },
      },
      { context: hostContext },
    );
    const captureScratchDelete = spanTracker(harness.spanExporter, 'catalog.entity.delete');
    await client.entities.delete(
      { blueprint: 'widget', identifier: 'widget-scratch' },
      { context: hostContext },
    );
    const scratchDeleteSpan = captureScratchDelete();
    expect(scratchDeleteSpan.attributes['tayzu.catalog.detach_references']).toBe(false);
    expect(scratchDeleteSpan.attributes['tayzu.catalog.detached.count']).toBeUndefined();

    // 12. blueprints.delete (an unreferenced, throwaway blueprint).
    await client.blueprints.create(
      { identifier: 'scratch', title: { en: 'Scratch' }, schema: { properties: {}, required: [] } },
      { context: hostContext },
    );
    const captureBlueprintDelete = spanTracker(harness.spanExporter, 'catalog.blueprint.delete');
    await client.blueprints.delete({ identifier: 'scratch' }, { context: hostContext });
    const blueprintDeleteSpan = captureBlueprintDelete();
    expect(blueprintDeleteSpan.attributes['tayzu.catalog.blueprint.identifier']).toBe('scratch');

    // 4. blueprints.update -- a compatible change (adds an optional
    // property): the child catalog.blueprint.compatibility_check span
    // records entities_checked, and its conditional violation.count is
    // correctly absent, since nothing is incompatible.
    const captureUpdate = spanTracker(harness.spanExporter, 'catalog.blueprint.update');
    const captureCompatibilityCheck = spanTracker(
      harness.spanExporter,
      'catalog.blueprint.compatibility_check',
    );
    const widgetV2 = await client.blueprints.update(
      { ...widgetDefinition({ includeNote: true }), expectedVersion: widgetV1.version },
      { context: hostContext },
    );
    const updateSpan = captureUpdate();
    const compatibilityCheckSpan = captureCompatibilityCheck();
    expect(widgetV2.version).toBe(widgetV1.version + 1);
    expect(updateSpan.attributes['tayzu.catalog.blueprint.identifier']).toBe('widget');
    expect(updateSpan.attributes['tayzu.catalog.compatibility.violation.count']).toBeUndefined();
    expect(
      compatibilityCheckSpan.attributes['tayzu.catalog.compatibility.entities_checked'],
    ).toBeGreaterThanOrEqual(2);
    expect(
      compatibilityCheckSpan.attributes['tayzu.catalog.compatibility.violation.count'],
    ).toBeUndefined();

    // ---------------------------------------------------------------
    // The ten customization operations (047 task 9.3), one success and each
    // error class. The last span of each name is a success, so the sweep
    // below finds its required attributes: a refused input has no blueprint.
    // ---------------------------------------------------------------
    const viewConfig = { formatVersion: 1 as const };
    const missingView = randomUUID();
    const inWidget = { blueprint: 'widget' };
    const refusedCalls: readonly (readonly [string, CatalogErrorCode, () => Promise<unknown>])[] = [
      [
        'layout.get',
        'CATALOG_NOT_FOUND',
        () => client.layouts.get({ blueprint: 'missing' }, { context: hostContext }),
      ],
      [
        'layout.set',
        'CATALOG_VERSION_CONFLICT',
        () =>
          client.layouts.set(
            { ...inWidget, layout: {}, expectedVersion: 9 },
            { context: hostContext },
          ),
      ],
      [
        'layout.set',
        'CATALOG_VALIDATION_FAILED',
        () =>
          client.layouts.set(
            {
              ...inWidget,
              layout: { table: { columns: [{ id: 'property:missing', hidden: false }] } },
            },
            { context: hostContext },
          ),
      ],
      [
        'layout.reset',
        'CATALOG_NOT_FOUND',
        () => client.layouts.reset({ blueprint: 'missing' }, { context: hostContext }),
      ],
      [
        'view.list',
        'CATALOG_NOT_FOUND',
        () => client.views.list({ blueprint: 'missing' }, { context: hostContext }),
      ],
      [
        'view.get',
        'CATALOG_NOT_FOUND',
        () => client.views.get({ view: missingView }, { context: hostContext }),
      ],
      [
        'view.create',
        'CATALOG_LIMIT_EXCEEDED',
        () =>
          client.views.create(
            {
              ...inWidget,
              visibility: 'shared',
              name: 'Wide',
              config: { ...viewConfig, pageSize: 501 },
            },
            { context: hostContext },
          ),
      ],
      [
        'view.update',
        'CATALOG_NOT_FOUND',
        () =>
          client.views.update(
            { view: missingView, name: 'Gone', config: viewConfig, expectedVersion: 1 },
            { context: hostContext },
          ),
      ],
      [
        'view.delete',
        'CATALOG_NOT_FOUND',
        () => client.views.delete({ view: missingView }, { context: hostContext }),
      ],
      [
        'appearance.set',
        'CATALOG_VERSION_CONFLICT',
        () => client.appearance.set({ expectedVersion: 9 }, { context: hostContext }),
      ],
    ];
    for (const [operation, code, call] of refusedCalls) {
      const captureRefused = spanTracker(harness.spanExporter, `catalog.${operation}`);
      await expectCatalogErrorCode(call(), code);
      const refusedSpan = captureRefused();
      expect(refusedSpan.status.code, `${operation} ${code}`).toBe(2 /* SpanStatusCode.ERROR */);
      expect(refusedSpan.attributes['error.type'], `${operation} ${code}`).toBe(code);
    }

    const captureCustomization = CUSTOMIZATION_OPERATIONS.map(
      (operation) =>
        [operation, spanTracker(harness.spanExporter, `catalog.${operation}`)] as const,
    );
    await client.layouts.set({ ...inWidget, layout: {} }, { context: hostContext });
    await client.layouts.get(inWidget, { context: hostContext });
    await client.layouts.reset(inWidget, { context: hostContext });
    const sharedView = await client.views.create(
      { ...inWidget, visibility: 'shared', name: 'Everyone', config: viewConfig },
      { context: hostContext },
    );
    await client.views.get({ view: sharedView.id }, { context: hostContext });
    await client.views.list(inWidget, { context: hostContext });
    await client.views.update(
      { view: sharedView.id, name: 'All', config: viewConfig, expectedVersion: 1 },
      { context: hostContext },
    );
    await client.views.delete({ view: sharedView.id }, { context: hostContext });
    await client.appearance.set({ displayName: 'Acme' }, { context: hostContext });
    await client.appearance.get({}, { context: hostContext });

    for (const [operation, capture] of captureCustomization) {
      const { attributes, status } = capture();
      expect(status.code, operation).not.toBe(2 /* SpanStatusCode.ERROR */);
      expect(attributes['tayzu.catalog.operation']).toBe(operation);
      expect(attributes['tayzu.catalog.blueprint.identifier'], operation).toBe(
        operation.startsWith('appearance.') ? undefined : 'widget',
      );
      expect(attributes['tayzu.catalog.view.visibility'], operation).toBe(
        operation.startsWith('view.') && operation !== 'view.list' ? 'shared' : undefined,
      );
      expectOnlyDeclaredAttributes(capture());
    }

    // ---------------------------------------------------------------
    // The eight operations on scorecards (012 task 5.2). The last span of each name is a
    // success, as above. A summary that is refused as a search has its own test below.
    // ---------------------------------------------------------------
    const host = { context: hostContext };
    const card = {
      ...inWidget,
      title: 'Readiness',
      rules: [
        {
          identifier: 'tagged',
          title: 'Tagged',
          level: 'Gold',
          query: {
            combinator: 'and' as const,
            conditions: [{ property: 'tag', operator: 'isNotEmpty' as const }],
          },
        },
      ],
    };
    const readiness = { ...inWidget, scorecard: 'readiness' };
    const change = { ...card, ...readiness, expectedVersion: 1 };
    const tooMany = Array.from({ length: 101 }, (_, index) => `e${String(index)}`);
    const refusedScorecardCalls: readonly (readonly [
      string,
      CatalogErrorCode,
      () => Promise<unknown>,
    ])[] = [
      [
        'scorecard.create',
        'CATALOG_VALIDATION_FAILED',
        () => client.scorecards.create({ ...card, identifier: 'readiness', rules: [] }, host),
      ],
      ['scorecard.get', 'CATALOG_NOT_FOUND', () => client.scorecards.get(readiness, host)],
      [
        'scorecard.list',
        'CATALOG_NOT_FOUND',
        () => client.scorecards.list({ blueprint: 'missing' }, host),
      ],
      ['scorecard.update', 'CATALOG_NOT_FOUND', () => client.scorecards.update(change, host)],
      ['scorecard.delete', 'CATALOG_NOT_FOUND', () => client.scorecards.delete(readiness, host)],
      ['scorecard.summary', 'CATALOG_NOT_FOUND', () => client.scorecards.summary(readiness, host)],
      [
        'scorecard.ofEntity',
        'CATALOG_NOT_FOUND',
        () => client.scorecards.ofEntity({ ...inWidget, entity: 'missing' }, host),
      ],
      [
        'scorecard.levels',
        'CATALOG_LIMIT_EXCEEDED',
        () => client.scorecards.levels({ ...inWidget, entities: tooMany }, host),
      ],
    ];
    for (const [operation, code, call] of refusedScorecardCalls) {
      const captureRefused = spanTracker(harness.spanExporter, `catalog.${operation}`);
      await expectCatalogErrorCode(call(), code);
      expect(captureRefused().attributes['error.type'], `${operation} ${code}`).toBe(code);
      expectOnlyDeclaredAttributes(captureRefused());
    }

    const captureScorecards = SCORECARD_OPERATIONS.map(
      (operation) =>
        [operation, spanTracker(harness.spanExporter, `catalog.${operation}`)] as const,
    );
    await client.scorecards.create({ ...card, identifier: 'readiness' }, host);
    await client.scorecards.get(readiness, host);
    await client.scorecards.list(inWidget, host);
    await client.scorecards.update(change, host);
    await client.scorecards.summary(readiness, host);
    await client.scorecards.ofEntity({ ...inWidget, entity: 'widget-1' }, host);
    await client.scorecards.levels({ ...inWidget, entities: ['widget-1', 'missing'] }, host);
    await client.scorecards.delete(readiness, host);
    for (const [operation, capture] of captureScorecards) {
      const { attributes, status } = capture();
      expect(status.code, operation).not.toBe(2 /* SpanStatusCode.ERROR */);
      expect(attributes['tayzu.catalog.operation']).toBe(operation);
      expect(attributes['tayzu.catalog.blueprint.identifier'], operation).toBe('widget');
      expect(attributes['tayzu.catalog.scorecard.identifier'], operation).toBe(
        ['scorecard.list', 'scorecard.ofEntity', 'scorecard.levels'].includes(operation)
          ? undefined
          : 'readiness',
      );
      expect(attributes['tayzu.catalog.scorecard.rule.count'], operation).toBe(
        ['scorecard.summary', 'scorecard.ofEntity', 'scorecard.levels'].includes(operation)
          ? 1
          : undefined,
      );
      expect(attributes['tayzu.catalog.result.count'], operation).toBe(
        operation === 'scorecard.levels' ? 1 : undefined,
      );
      expectOnlyDeclaredAttributes(capture());
    }

    // ---------------------------------------------------------------
    // The five operations on groups of scorecards (013 task 6.2). The last span of each name is a
    // success, as above.
    // ---------------------------------------------------------------
    const standard = { group: 'standard' };
    const group = { title: 'Standard', blueprints: ['widget'], rules: card.rules };
    const groupChange = { ...group, ...standard, title: 'Changed', expectedVersion: 1 };
    const refusedGroupCalls: readonly (readonly [
      string,
      CatalogErrorCode,
      () => Promise<unknown>,
    ])[] = [
      [
        'scorecard_group.create',
        'CATALOG_VALIDATION_FAILED',
        () => client.scorecardGroups.create({ ...group, identifier: 'standard', rules: [] }, host),
      ],
      [
        'scorecard_group.get',
        'CATALOG_NOT_FOUND',
        () => client.scorecardGroups.get(standard, host),
      ],
      [
        'scorecard_group.update',
        'CATALOG_NOT_FOUND',
        () => client.scorecardGroups.update(groupChange, host),
      ],
      [
        'scorecard_group.delete',
        'CATALOG_NOT_FOUND',
        () => client.scorecardGroups.delete(standard, host),
      ],
    ];
    for (const [operation, code, call] of refusedGroupCalls) {
      const captureRefused = spanTracker(harness.spanExporter, `catalog.${operation}`);
      await expectCatalogErrorCode(call(), code);
      expect(captureRefused().attributes['error.type'], `${operation} ${code}`).toBe(code);
      expectOnlyDeclaredAttributes(captureRefused());
    }

    const captureGroups = SCORECARD_GROUP_OPERATIONS.map(
      (operation) =>
        [operation, spanTracker(harness.spanExporter, `catalog.${operation}`)] as const,
    );
    await client.scorecardGroups.create({ ...group, identifier: 'standard' }, host);
    await client.scorecardGroups.get(standard, host);
    await client.scorecardGroups.list({}, host);
    await client.scorecardGroups.update(groupChange, host);
    await client.scorecardGroups.delete(standard, host);
    for (const [operation, capture] of captureGroups) {
      expect(capture().status.code, operation).not.toBe(2 /* SpanStatusCode.ERROR */);
      expect(capture().attributes['tayzu.catalog.operation']).toBe(operation);
      expectOnlyDeclaredAttributes(capture());
    }

    // ---------------------------------------------------------------
    // The results of the rules (013 task 6.2): the first time, a rule that is broken and passes
    // again, a step that fails, and one with nothing to do, which is the last span.
    // ---------------------------------------------------------------
    const results = await world.tenant({ api: GOOD });
    const ofTenant = { 'tayzu.tenant.id': results.tenantId };
    const captureFirstDone = logTracker(harness.logExporter, 'catalog.rule_result.first_done');
    await results.start();
    expect(captureFirstDone().attributes).toEqual({
      ...ofTenant,
      'tayzu.catalog.rule_result.entities': 1,
    });
    await results.put('api', NO_OWNER);
    await results.drain();
    await results.put('api', GOOD);
    await results.drain();

    const captureFailed = logTracker(harness.logExporter, 'catalog.rule_result.failed');
    const captureFailedStep = spanTracker(harness.spanExporter, 'catalog.rule_result.refresh');
    const { pool: failingPool } = observedPool(world.app, {
      statement: (_statement, connection) => connection.query('select 1 / 0'),
    });
    await expect(
      results.resultsWith(undefined, failingPool).refresh(results.tenantId),
    ).rejects.toThrow();
    const divisionByZero = { ...ofTenant, 'error.type': '22012' };
    expect(captureFailed().attributes).toEqual(divisionByZero);
    expect(captureFailedStep().attributes).toEqual(divisionByZero);
    expect(captureFailedStep().status).toEqual({ code: 2 /* SpanStatusCode.ERROR */ });
    await results.drain();

    const steps = finishedSpans(harness.spanExporter, 'catalog.rule_result.refresh').map(
      ({ attributes }) => attributes,
    );
    const stepOf = (entities: number, changed: number, reason?: string) => ({
      ...ofTenant,
      'tayzu.catalog.rule_result.entities': entities,
      'tayzu.catalog.rule_result.changed': changed,
      ...(reason === undefined ? {} : { 'tayzu.catalog.rule_result.reason': reason }),
    });
    expect(steps).toContainEqual(stepOf(1, 0, 'first'));
    expect(steps.filter((step) => step['tayzu.catalog.rule_result.changed'] === 1)).toEqual([
      stepOf(1, 1, 'change'),
      stepOf(1, 1, 'change'),
    ]);
    expect(steps.at(-1)).toEqual(stepOf(0, 0));

    // ---------------------------------------------------------------
    // The dates of the rules and their exceptions (057 tasks 2.3 to 4.5): the loop, the nine
    // operations, a reminder and an end, and a step of each one that fails. The last span of each
    // name is a success, as above.
    // ---------------------------------------------------------------
    const dated = await world.tenant({ api: NO_OWNER, web: NO_OWNER }, [
      {
        blueprint: 'service',
        identifier: 'production',
        title: 'Production',
        rules: [
          {
            ...ruleOf('has-owner', 'Silver', condition('owner', 'isNotEmpty')),
            deadline: { days: 30, remindDays: [7] },
          },
        ],
      },
    ]);
    const ofDated = { 'tayzu.tenant.id': dated.tenantId };
    const DAY_MS = 86_400_000;
    const loopAt = (now: number, own = world.app) =>
      createRuleDeadlines({ pool: own, now: () => new Date(now) }).refresh(dated.tenantId);
    const noticesAt = (now: number, own = world.app) =>
      createRuleNotices({ pool: own, now: () => new Date(now) }).tell(dated.tenantId, {
        isTold: true,
      });
    const broke = Date.now() - 10 * DAY_MS;
    const datesFail = async (step: () => Promise<unknown>): Promise<void> => {
      const captureDatesFailed = logTracker(harness.logExporter, 'catalog.rule_deadlines.failed');
      await expect(step()).rejects.toThrow();
      expect(captureDatesFailed().attributes).toEqual({ ...ofDated, 'error.type': '22012' });
    };
    await datesFail(() => loopAt(broke, failingPool));
    let loopSteps = 0;
    while ((await loopAt(broke)).outcome !== 'idle') {
      loopSteps += 1;
      expect(loopSteps, 'the loop ends').toBeLessThan(50);
    }

    const captureDates = RULE_DATE_OPERATIONS.map(
      (operation) =>
        [operation, spanTracker(harness.spanExporter, `catalog.${operation}`)] as const,
    );
    const asker = { context: ctx(dated.tenantId, { type: 'user', id: 'asker' }) };
    const decider = { context: ctx(dated.tenantId, { type: 'user', id: 'decider' }) };
    const production = { blueprint: 'service', scorecard: 'production' };
    const until = new Date(Date.now() + 60 * DAY_MS).toISOString();
    const askFor = (entity: string) =>
      client.ruleExceptions.ask(
        { ...production, entity, rule: 'has-owner', reason: 'Smoke-reason-marker', until },
        asker,
      );
    const { id: withdrawn } = await askFor('api');
    await client.ruleExceptions.withdraw({ exception: withdrawn }, asker);
    const { id: rejected } = await askFor('api');
    await client.ruleExceptions.reject({ exception: rejected }, decider);
    const { id: approved } = await askFor('api');
    await client.ruleExceptions.approve({ exception: approved }, decider);
    await client.ruleExceptions.list(production, decider);
    await client.ruleExceptions.waiting({}, decider);
    await client.ruleDeadlines.list(production, decider);
    await client.ruleDeadlines.ofEntity({ blueprint: 'service', entity: 'api' }, decider);
    await client.ruleExceptions.revoke({ exception: approved }, decider);
    for (const [operation, capture] of captureDates) {
      const { attributes, status } = capture();
      expect(status.code, operation).not.toBe(2 /* SpanStatusCode.ERROR */);
      expect(attributes['tayzu.catalog.operation']).toBe(operation);
      expect(attributes['tayzu.catalog.blueprint.identifier'], operation).toBe(
        operation === 'rule_exception.waiting' ? undefined : 'service',
      );
      expect(attributes['tayzu.catalog.scorecard.identifier'], operation).toBe(
        ['rule_exception.waiting', 'rule_deadline.ofEntity'].includes(operation)
          ? undefined
          : 'production',
      );
      expectOnlyDeclaredAttributes(capture());
    }

    // Both services are at the same point: two reminders, and two ends.
    const { pool: noEvents } = observedPool(world.app, {
      statement: ({ text }, connection) =>
        /insert into "?catalog_change_event/i.test(text)
          ? connection.query('select 1 / 0')
          : undefined,
    });
    await datesFail(() => noticesAt(broke + 23 * DAY_MS, noEvents));
    const captureNotices = spanTracker(harness.spanExporter, 'catalog.rule_deadlines.turn');
    expect(await noticesAt(broke + 23 * DAY_MS)).toEqual({ outcome: 'told', told: 2 });
    expect(captureNotices().attributes).toEqual({
      ...ofDated,
      'tayzu.catalog.rule_deadlines.count': 2,
    });
    expect(await noticesAt(broke + 30 * DAY_MS)).toEqual({ outcome: 'told', told: 2 });
    for (const name of ['catalog.rule_deadlines.refresh', 'catalog.rule_deadlines.turn']) {
      const datedSteps = finishedSpans(harness.spanExporter, name);
      expect(datedSteps[0]?.attributes, name).toEqual({ ...ofDated, 'error.type': '22012' });
      expect(datedSteps[0]?.status, name).toEqual({ code: 2 /* SpanStatusCode.ERROR */ });
      expect(datedSteps.at(-1)?.status.code, name).not.toBe(2 /* SpanStatusCode.ERROR */);
      for (const span of datedSteps) expectOnlyDeclaredAttributes(span);
    }

    // ---------------------------------------------------------------
    // The calculations (011 task 4.5): a step with a value that is good, one that fails and one that
    // is too large, one that never ends, a step that fails, and one with nothing to do, which is the
    // last span.
    // ---------------------------------------------------------------
    const calculated = await calculatedTenant({
      good: '.title',
      bad: 'error("no")',
      large: '"x" * 20000',
    });
    const endless = await calculatedTenant({ endless: 'last(repeat(1))' });
    const captureTurn = spanTracker(harness.spanExporter, 'catalog.calculations.turn');
    await drainCalculations(calculated);
    await drainCalculations(endless);
    expect(captureTurn().attributes).toEqual({
      'tayzu.tenant.id': calculated,
      'tayzu.catalog.calculations.outcome': 'moved',
      'tayzu.catalog.calculations.entities': 1,
    });
    // One for the step, and not for each value.
    expect(
      finishedLogRecords(harness.logExporter, 'catalog.calculations_failed').map(
        ({ attributes }) => attributes,
      ),
    ).toEqual([
      { 'tayzu.tenant.id': calculated, 'tayzu.catalog.calculations.count': 2 },
      { 'tayzu.tenant.id': endless, 'tayzu.catalog.calculations.count': 1 },
    ]);

    const captureFailedTurn = spanTracker(harness.spanExporter, 'catalog.calculations.turn');
    await expect(refreshWith(failingPool, calculated)).rejects.toThrow();
    expect(captureFailedTurn().attributes).toEqual({
      'tayzu.tenant.id': calculated,
      'error.type': '22012',
    });
    expect(captureFailedTurn().status).toEqual({ code: 2 /* SpanStatusCode.ERROR */ });

    const captureIdleTurn = spanTracker(harness.spanExporter, 'catalog.calculations.turn');
    expect(await refreshWith(pool, calculated)).toMatchObject({ outcome: 'idle' });
    expect(captureIdleTurn().attributes).toMatchObject({
      'tayzu.tenant.id': calculated,
      'tayzu.catalog.calculations.outcome': 'idle',
    });
    expect(captureIdleTurn().status.code).not.toBe(2 /* SpanStatusCode.ERROR */);
    for (const span of finishedSpans(harness.spanExporter, 'catalog.calculations.turn')) {
      expectOnlyDeclaredAttributes(span);
    }

    // ---------------------------------------------------------------
    // The timers (060 task 3.3): one that ended an hour ago, and one that was too old.
    // ---------------------------------------------------------------
    const timed = randomTenantId();
    const timer = { type: 'string', format: 'timer', title: { en: 'Timer' } } as const;
    await client.blueprints.create(
      {
        identifier: 'timed',
        title: { en: 'Timed' },
        schema: { properties: { trial: timer, access: timer }, required: [] },
      },
      { context: ctx(timed) },
    );
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    await client.entities.create(
      {
        blueprint: 'timed',
        identifier: 'timed-entity',
        title: 'Timed',
        spec: { properties: { trial: hoursAgo(1), access: hoursAgo(48) } },
      },
      { context: ctx(timed) },
    );
    const captureTimers = spanTracker(harness.spanExporter, 'catalog.timers.turn');
    expect(await createTimers({ pool }).end(timed)).toEqual({ outcome: 'ended', ended: 1 });
    const timersSpan = captureTimers();
    expect(timersSpan.attributes).toEqual({
      'tayzu.tenant.id': timed,
      'tayzu.catalog.timers.count': 1,
    });
    expectOnlyDeclaredAttributes(timersSpan);

    // ---------------------------------------------------------------
    // The five operations on teams (053 task 7.3), in an organization that has the
    // system blueprints. The last span of each name is a success, as above. What the
    // two security events say is in `./security-events-of-teams.int.test.ts`.
    // ---------------------------------------------------------------
    const seeds = teamSeeds(pool, db);
    const teamsTenantId = await seeds.newTenant('payments');
    const teamsContext = { context: ctx(teamsTenantId) };
    const person = await seeds.seedPerson(teamsTenantId);
    const serviceAccount = await seeds.seedPerson(teamsTenantId, { accountKind: 'service' });
    const refusedTeamCalls: readonly (readonly [
      string,
      CatalogErrorCode,
      () => Promise<unknown>,
    ])[] = [
      [
        'team.create',
        'CATALOG_ALREADY_EXISTS',
        () => client.teams.create({ identifier: 'payments', title: 'Again' }, teamsContext),
      ],
      [
        'team.update',
        'CATALOG_VERSION_CONFLICT',
        () =>
          client.teams.update({ team: 'payments', title: 'New', expectedVersion: 9 }, teamsContext),
      ],
      [
        'team.member.add',
        'CATALOG_VALIDATION_FAILED',
        () => client.teams.addMember({ team: 'payments', user: serviceAccount }, teamsContext),
      ],
      [
        'team.member.remove',
        'CATALOG_NOT_FOUND',
        () => client.teams.removeMember({ team: 'missing', user: person }, teamsContext),
      ],
      [
        'team.delete',
        'CATALOG_NOT_FOUND',
        () => client.teams.delete({ team: 'missing' }, teamsContext),
      ],
    ];
    for (const [operation, code, call] of refusedTeamCalls) {
      const captureRefused = spanTracker(harness.spanExporter, `catalog.${operation}`);
      await expectCatalogErrorCode(call(), code);
      expect(captureRefused().attributes['error.type'], `${operation} ${code}`).toBe(code);
    }

    const captureTeams = TEAM_OPERATIONS.map(
      (operation) =>
        [operation, spanTracker(harness.spanExporter, `catalog.${operation}`)] as const,
    );
    const createdTeam = await client.teams.create(
      { identifier: 'platform', title: 'Platform', description: 'Runs it' },
      teamsContext,
    );
    await client.teams.update(
      { team: 'platform', title: 'The Platform', expectedVersion: createdTeam.version },
      teamsContext,
    );
    const member = { team: 'platform', user: person };
    await client.teams.addMember(member, teamsContext);
    await client.teams.removeMember(member, teamsContext);
    await client.teams.addMember(member, teamsContext);
    await client.teams.delete({ team: 'platform' }, teamsContext);
    for (const [operation, capture] of captureTeams) {
      const { attributes, status } = capture();
      expect(status.code, operation).not.toBe(2 /* SpanStatusCode.ERROR */);
      expect(attributes['tayzu.catalog.operation']).toBe(operation);
      expect(attributes['tayzu.catalog.team.identifier'], operation).toBe('platform');
      expectOnlyDeclaredAttributes(capture());
    }

    // ---------------------------------------------------------------
    // The three operations on the permissions of a blueprint (014 task 6.3), in the same
    // organization, because the lists name its people.
    // ---------------------------------------------------------------
    await client.blueprints.create(
      { identifier: 'service', title: { en: 'Service' }, schema: { properties: {}, required: [] } },
      teamsContext,
    );
    const ofService = { blueprint: 'service' };
    const unregister = { teams: ['payments'], users: [person] };
    const captureStale = spanTracker(harness.spanExporter, 'catalog.blueprint.permissions.set');
    await expectCatalogErrorCode(
      client.blueprintPermissions.set(
        { ...ofService, permissions: { entities: {} }, expectedVersion: 9 },
        teamsContext,
      ),
      'CATALOG_VERSION_CONFLICT',
    );
    expect(captureStale().attributes['error.type']).toBe('CATALOG_VERSION_CONFLICT');
    const capturePermissions = PERMISSION_OPERATIONS.map(
      (operation) =>
        [operation, spanTracker(harness.spanExporter, `catalog.${operation}`)] as const,
    );
    await client.blueprintPermissions.set(
      { ...ofService, permissions: { entities: { unregister } } },
      teamsContext,
    );
    await client.blueprintPermissions.get(ofService, teamsContext);
    await client.blueprintPermissions.explain({ ...ofService, person }, teamsContext);
    for (const [operation, capture] of capturePermissions) {
      const { attributes, status } = capture();
      expect(status.code, operation).not.toBe(2 /* SpanStatusCode.ERROR */);
      expect(attributes['tayzu.catalog.operation']).toBe(operation);
      expect(attributes['tayzu.catalog.permissions.listed'], operation).toBe(1);
      expectOnlyDeclaredAttributes(capture());
      expect(JSON.stringify(attributes), operation).not.toContain(person);
    }

    // ---------------------------------------------------------------
    // The two reads of the audit log (015 tasks 3.2 and 3.3), in the same organization.
    // ---------------------------------------------------------------
    const captureLog = spanTracker(harness.spanExporter, 'catalog.audit_log.list');
    const captureLogRead = logTracker(harness.logExporter, 'catalog.audit.log_read');
    const records = await client.auditLog.list({ kinds: ['person'] }, teamsContext);
    const namesOfFilters = { 'tayzu.catalog.audit_log.filters': ['kinds'] };
    expect(records.items.length).toBeGreaterThan(0);
    const logSpan = captureLog();
    expect(logSpan.attributes).toMatchObject({
      ...namesOfFilters,
      'tayzu.catalog.operation': 'audit_log.list',
      'tayzu.catalog.result.count': records.items.length,
    });
    expectOnlyDeclaredAttributes(logSpan);
    expect(captureLogRead().attributes).toMatchObject(namesOfFilters);
    const captureHistory = spanTracker(harness.spanExporter, 'catalog.audit_log.of_entity');
    const history = await client.auditLog.ofEntity(
      { blueprint: '_user', entity: person },
      teamsContext,
    );
    expect(history.items.length).toBeGreaterThan(0);
    const historySpan = captureHistory();
    expect(historySpan.attributes['tayzu.catalog.result.count']).toBe(history.items.length);
    expectOnlyDeclaredAttributes(historySpan);
    expect(JSON.stringify(historySpan.attributes)).not.toContain(person);

    // ---------------------------------------------------------------
    // Error matrix: one scenario per applicable CATALOG_* code, plus the
    // context-required rejection (no span at all) and the forced,
    // unmapped internal error (below, its own scenario).
    // ---------------------------------------------------------------

    // context required (no span starts at all, design D3 step 1).
    const blueprintListSpansBefore = finishedSpans(
      harness.spanExporter,
      'catalog.blueprint.list',
    ).length;
    await expectCatalogErrorCode(
      client.blueprints.list({ pageSize: 1 }, { context: {} }),
      'CATALOG_CONTEXT_REQUIRED',
    );
    expect(finishedSpans(harness.spanExporter, 'catalog.blueprint.list')).toHaveLength(
      blueprintListSpansBefore,
    );
    // (tayzu.catalog.context.rejections is asserted below, generically,
    // against the flushed exporter at the end of this test.)

    // validation failed (a leading digit is an invalid blueprint identifier).
    const captureValidationError = spanTracker(harness.spanExporter, 'catalog.blueprint.create');
    const validationError = await expectCatalogErrorCode(
      client.blueprints.create(
        { identifier: '1bad', title: { en: 'Bad' }, schema: { properties: {}, required: [] } },
        { context: hostContext },
      ),
      'CATALOG_VALIDATION_FAILED',
    );
    const validationErrorSpan = captureValidationError();
    expect(validationErrorSpan.status.code).toBe(2 /* SpanStatusCode.ERROR */);
    expect(validationErrorSpan.attributes['error.type']).toBe('CATALOG_VALIDATION_FAILED');
    expect(validationError.code).toBe('CATALOG_VALIDATION_FAILED');

    // not found.
    const captureNotFound = spanTracker(harness.spanExporter, 'catalog.blueprint.get');
    await expectCatalogErrorCode(
      client.blueprints.get({ identifier: 'does-not-exist' }, { context: hostContext }),
      'CATALOG_NOT_FOUND',
    );
    const notFoundSpan = captureNotFound();
    expect(notFoundSpan.attributes['error.type']).toBe('CATALOG_NOT_FOUND');

    // already exists.
    const captureAlreadyExists = spanTracker(harness.spanExporter, 'catalog.blueprint.create');
    await expectCatalogErrorCode(
      client.blueprints.create(
        {
          identifier: 'team',
          title: { en: 'Duplicate' },
          schema: { properties: {}, required: [] },
        },
        { context: hostContext },
      ),
      'CATALOG_ALREADY_EXISTS',
    );
    const alreadyExistsSpan = captureAlreadyExists();
    expect(alreadyExistsSpan.attributes['error.type']).toBe('CATALOG_ALREADY_EXISTS');

    // version conflict.
    const captureVersionConflict = spanTracker(harness.spanExporter, 'catalog.blueprint.update');
    await expectCatalogErrorCode(
      client.blueprints.update(
        { ...widgetDefinition({ includeNote: true }), expectedVersion: 999 },
        { context: hostContext },
      ),
      'CATALOG_VERSION_CONFLICT',
    );
    const versionConflictSpan = captureVersionConflict();
    expect(versionConflictSpan.attributes['error.type']).toBe('CATALOG_VERSION_CONFLICT');

    // reference violation (blueprint-level: a relation to a nonexistent target blueprint).
    const captureBlueprintRefViolation = spanTracker(
      harness.spanExporter,
      'catalog.blueprint.create',
    );
    await expectCatalogErrorCode(
      client.blueprints.create(
        {
          identifier: 'orphan',
          title: { en: 'Orphan' },
          schema: { properties: {}, required: [] },
          relations: {
            link: {
              title: { en: 'Link' },
              target: 'does-not-exist-blueprint',
              many: false,
              required: false,
            },
          },
        },
        { context: hostContext },
      ),
      'CATALOG_REFERENCE_VIOLATION',
    );
    const blueprintRefViolationSpan = captureBlueprintRefViolation();
    expect(blueprintRefViolationSpan.attributes['error.type']).toBe('CATALOG_REFERENCE_VIOLATION');

    // reference violation (entity-level: a relation to a nonexistent target
    // entity), which also exercises catalog.relations.resolve's conditional
    // tayzu.catalog.relation.missing.count.
    const captureEntityRefViolation = spanTracker(harness.spanExporter, 'catalog.entity.create');
    const captureMissingResolve = spanTracker(harness.spanExporter, 'catalog.relations.resolve');
    await expectCatalogErrorCode(
      client.entities.create(
        {
          blueprint: 'widget',
          identifier: 'bad-relation-entity',
          title: 'Bad Relation',
          spec: { properties: { name: 'X' }, relations: { owner: 'does-not-exist-team' } },
        },
        { context: hostContext },
      ),
      'CATALOG_REFERENCE_VIOLATION',
    );
    const entityRefViolationSpan = captureEntityRefViolation();
    const missingResolveSpan = captureMissingResolve();
    expect(entityRefViolationSpan.attributes['error.type']).toBe('CATALOG_REFERENCE_VIOLATION');
    expect(missingResolveSpan.attributes['tayzu.catalog.relation.missing.count']).toBe(1);

    // schema incompatible (spec "Removing a property that has values is
    // incompatible": widget-1 and widget-2 both still have a value for
    // `name`), which also exercises the child compatibility_check span's
    // conditional violation.count.
    const captureIncompatibleUpdate = spanTracker(harness.spanExporter, 'catalog.blueprint.update');
    const captureIncompatibleCheck = spanTracker(
      harness.spanExporter,
      'catalog.blueprint.compatibility_check',
    );
    const incompatibleError = await expectCatalogErrorCode(
      client.blueprints.update(
        {
          ...widgetDefinition({ includeName: false, includeNote: true }),
          expectedVersion: widgetV2.version,
        },
        { context: hostContext },
      ),
      'CATALOG_SCHEMA_INCOMPATIBLE',
    );
    const incompatibleUpdateSpan = captureIncompatibleUpdate();
    const incompatibleCheckSpan = captureIncompatibleCheck();
    expect(incompatibleUpdateSpan.attributes['error.type']).toBe('CATALOG_SCHEMA_INCOMPATIBLE');
    expect(
      incompatibleUpdateSpan.attributes['tayzu.catalog.compatibility.violation.count'],
    ).toBeGreaterThan(0);
    expect(
      incompatibleCheckSpan.attributes['tayzu.catalog.compatibility.violation.count'],
    ).toBeGreaterThan(0);
    expect(incompatibleError.details?.['violations']).toBeDefined();

    // reserved identifier -- also emits the WARN log
    // catalog.security.reserved_identifier_denied.
    const captureReserved = spanTracker(harness.spanExporter, 'catalog.blueprint.create');
    const captureReservedLog = logTracker(
      harness.logExporter,
      'catalog.security.reserved_identifier_denied',
    );
    await expectCatalogErrorCode(
      client.blueprints.create(
        {
          identifier: '_reserved',
          title: { en: 'Reserved' },
          schema: { properties: {}, required: [] },
        },
        { context: hostContext },
      ),
      'CATALOG_RESERVED_IDENTIFIER',
    );
    const reservedSpan = captureReserved();
    const reservedLog = captureReservedLog();
    expect(reservedSpan.attributes['error.type']).toBe('CATALOG_RESERVED_IDENTIFIER');
    expect(reservedLog.severityNumber).toBe(SeverityNumber.WARN);
    expect(reservedLog.attributes['tayzu.catalog.blueprint.identifier']).toBe('_reserved');

    // limit exceeded (page size over the default 500 limit).
    const captureLimitExceeded = spanTracker(harness.spanExporter, 'catalog.blueprint.list');
    await expectCatalogErrorCode(
      client.blueprints.list({ pageSize: 501 }, { context: hostContext }),
      'CATALOG_LIMIT_EXCEEDED',
    );
    const limitExceededSpan = captureLimitExceeded();
    expect(limitExceededSpan.attributes['error.type']).toBe('CATALOG_LIMIT_EXCEEDED');

    // search.entities, one call per error class (003 task 3.7). Both
    // attributes are *required* on catalog.entity.search (design, Spans
    // table), so a rejected search records them too: the normalized length
    // of a rejected query, and the requested limit of a rejected limit.
    const searchErrorCases = [
      {
        label: 'a query too short after trimming (/q)',
        input: { q: '  a  ' },
        code: 'CATALOG_VALIDATION_FAILED',
        queryLength: 1,
        pageSize: 20,
      },
      {
        label: 'a 101-character query (/q)',
        input: { q: 'q'.repeat(101) },
        code: 'CATALOG_VALIDATION_FAILED',
        queryLength: 101,
        pageSize: 20,
      },
      {
        label: 'a limit of 51',
        input: { q: 'widget', limit: 51 },
        code: 'CATALOG_LIMIT_EXCEEDED',
        queryLength: 'widget'.length,
        pageSize: 51,
      },
    ] as const;
    for (const errorCase of searchErrorCases) {
      const captureSearchError = spanTracker(harness.spanExporter, 'catalog.entity.search');
      await expectCatalogErrorCode(
        client.search.entities(errorCase.input, { context: hostContext }),
        errorCase.code,
      );
      const searchErrorSpan = captureSearchError();
      expect(searchErrorSpan.status.code, errorCase.label).toBe(2 /* SpanStatusCode.ERROR */);
      expect(searchErrorSpan.attributes['error.type'], errorCase.label).toBe(errorCase.code);
      expect(searchErrorSpan.attributes['tayzu.catalog.operation'], errorCase.label).toBe(
        'entity.search',
      );
      expectSearchQueryLength(searchErrorSpan, errorCase.queryLength);
      expect(searchErrorSpan.attributes['tayzu.catalog.page.size'], errorCase.label).toBe(
        errorCase.pageSize,
      );
      expectOnlySearchSpanAttributes(searchErrorSpan);
    }

    // entities.query, one call per error class, and one per reason to refuse a search that is
    // right (005 task 6.7). The filter was read, so its size is known.
    const filter = and(rule('$identifier', '!=', 'nothing'));
    const queryInput = { blueprint: 'widget', query: filter };
    const captureQueryInvalid = spanTracker(harness.spanExporter, 'catalog.entity.query');
    await expectCatalogErrorCode(
      client.entities.query(
        { blueprint: 'widget', query: and(rule('no_such_property', '=', 'x')) },
        { context: hostContext },
      ),
      'CATALOG_VALIDATION_FAILED',
    );

    const captureQueryDuration = spanTracker(harness.spanExporter, 'catalog.entity.query');
    const { pool: slowPool } = observedPool(pool, {
      statement: (statement, connection) =>
        isPage(statement) ? connection.query('select pg_sleep(30)') : undefined,
    });
    const slow = createEntityService({ pool: slowPool, authz, query: { statementTimeoutMs: 100 } });
    expect(await refusal(slow.query(hostContext, queryInput))).toMatchObject({
      details: { limit: 'filter.duration' },
    });

    const captureQueryConcurrency = spanTracker(harness.spanExporter, 'catalog.entity.query');
    const { opened, open } = gate();
    const { pool: heldPool } = observedPool(pool, { connect: () => opened });
    const busy = createEntityService({ pool: heldPool, authz, query: { maxPerCaller: 1 } });
    const running = busy.query(hostContext, queryInput);
    expect(await refusal(busy.query(hostContext, queryInput))).toMatchObject({
      details: { limit: 'filter.concurrency' },
    });
    const refusedSpans = [
      ['CATALOG_VALIDATION_FAILED', captureQueryInvalid()],
      ['CATALOG_LIMIT_EXCEEDED', captureQueryDuration()],
      ['CATALOG_LIMIT_EXCEEDED', captureQueryConcurrency()],
    ] as const;
    open();
    await running;
    for (const [code, span] of refusedSpans) {
      expect(span.status.code).toBe(2 /* SpanStatusCode.ERROR */);
      expect(span.attributes).toMatchObject({
        'error.type': code,
        'tayzu.catalog.blueprint.identifier': 'widget',
        'tayzu.catalog.filter.rule.count': 1,
        'tayzu.catalog.filter.relation.count': 0,
      });
      expect(span.attributes['tayzu.catalog.result.count']).toBeUndefined();
      expectOnlyDeclaredAttributes(span);
    }

    // entity.compare (056 task 3.3), which no route has: refused with more than 100, and then right.
    const comparing = createEntityService({ pool, authz });
    const comparedEntity = (identifier: string) => ({
      blueprint: 'widget',
      identifier,
      properties: {},
      relations: {},
    });
    const captureRefusedCompare = spanTracker(harness.spanExporter, 'catalog.entity.compare');
    await expectCatalogErrorCode(
      comparing.compare(hostContext, {
        entities: Array.from({ length: 101 }, (_, index) => comparedEntity(`w-${String(index)}`)),
      }),
      'CATALOG_LIMIT_EXCEEDED',
    );
    const refusedCompareSpan = captureRefusedCompare();
    expect(refusedCompareSpan.status.code).toBe(2 /* SpanStatusCode.ERROR */);
    expect(refusedCompareSpan.attributes['error.type']).toBe('CATALOG_LIMIT_EXCEEDED');
    expect(refusedCompareSpan.attributes['tayzu.catalog.compare.unchanged']).toBeUndefined();
    expectOnlyDeclaredAttributes(refusedCompareSpan);

    const [existing] = queried.items;
    if (existing === undefined) throw new Error('unreachable: the search above found entities');
    const captureCompare = spanTracker(harness.spanExporter, 'catalog.entity.compare');
    const { results: compared } = await comparing.compare(hostContext, {
      entities: [comparedEntity(existing.identifier), comparedEntity('nobody')],
    });
    expect(compared.map(({ outcome }) => outcome)).toEqual(['unchanged', 'unknown']);
    const compareSpan = captureCompare();
    expect(compareSpan.attributes).toMatchObject({
      'tayzu.catalog.operation': 'entity.compare',
      'tayzu.catalog.compare.count': 2,
      'tayzu.catalog.compare.unchanged': 1,
    });
    expectOnlyDeclaredAttributes(compareSpan);

    // entity.computed (011), which no route has: right, and then once per reason to refuse it.
    await client.blueprints.create(
      {
        identifier: 'mirroring',
        title: { en: 'Mirroring' },
        schema: { properties: {}, required: [] },
        relations: { source: { title: { en: 'Source' }, target: 'widget', many: false } },
        mirrorProperties: { copy: { title: 'Copy', path: 'source.$title' } },
      },
      { context: hostContext },
    );
    await client.entities.create(
      {
        blueprint: 'widget',
        identifier: 'mirrored',
        title: 'Mirrored',
        spec: { properties: { name: 'mirrored' }, relations: {} },
      },
      { context: hostContext },
    );
    await client.entities.create(
      {
        blueprint: 'mirroring',
        identifier: 'm-1',
        title: 'M',
        spec: { properties: {}, relations: { source: 'mirrored' } },
      },
      { context: hostContext },
    );
    const computedInput = {
      blueprint: 'mirroring',
      identifiers: ['m-1', 'nobody'],
      properties: ['copy'],
    };
    const captureComputed = spanTracker(harness.spanExporter, 'catalog.entity.computed');
    expect(await comparing.computed(hostContext, computedInput)).toEqual({
      items: [{ identifier: 'm-1', values: { copy: { value: 'Mirrored' } } }],
    });
    const computedSpan = captureComputed();
    expect(computedSpan.attributes).toMatchObject({
      'tayzu.catalog.operation': 'entity.computed',
      'tayzu.catalog.computed.count': 2,
      'tayzu.catalog.computed.outcome': 'ok',
    });
    expectOnlyDeclaredAttributes(computedSpan);

    const { pool: slowComputedPool } = observedPool(pool, {
      // Every query of a worked out value starts from `base`.
      statement: ({ text }, connection) =>
        /\bbase\b/.test(text) ? connection.query('select pg_sleep(30)') : undefined,
    });
    const slowComputed = createEntityService({
      pool: slowComputedPool,
      authz,
      query: { statementTimeoutMs: 100 },
    });
    const fullComputed = createEntityService({ pool, authz, query: { places: () => undefined } });
    const tooManyIdentifiers = Array.from({ length: 1_000 }, (_, index) => `m-${String(index)}`);
    // The count is absent when the input is refused, and the outcome when nothing was worked out.
    const computedRefusals = [
      [comparing, { ...computedInput, blueprint: 'nothing' }, 'CATALOG_NOT_FOUND', 2, undefined],
      [
        comparing,
        { ...computedInput, properties: ['nothing'] },
        'CATALOG_VALIDATION_FAILED',
        2,
        undefined,
      ],
      [
        comparing,
        { ...computedInput, identifiers: tooManyIdentifiers },
        'CATALOG_LIMIT_EXCEEDED',
        undefined,
        undefined,
      ],
      [fullComputed, computedInput, 'CATALOG_LIMIT_EXCEEDED', 2, undefined],
      [slowComputed, computedInput, 'CATALOG_LIMIT_EXCEEDED', 2, 'timeout'],
    ] as const;
    for (const [service, input, code, count, outcome] of computedRefusals) {
      const captureRefusal = spanTracker(harness.spanExporter, 'catalog.entity.computed');
      await expectCatalogErrorCode(service.computed(hostContext, input), code);
      const span = captureRefusal();
      expect(span.status.code).toBe(2 /* SpanStatusCode.ERROR */);
      expect(span.attributes['error.type']).toBe(code);
      expect(span.attributes['tayzu.catalog.computed.count']).toBe(count);
      expect(span.attributes['tayzu.catalog.computed.outcome']).toBe(outcome);
      expectOnlyDeclaredAttributes(span);
    }

    // validation failed (entity-level: an entity property fails the
    // compiled Ajv schema), which also exercises catalog.entity.validate's
    // conditional tayzu.catalog.validation.issue.count.
    const captureEntityValidationError = spanTracker(harness.spanExporter, 'catalog.entity.create');
    const captureFailedValidate = spanTracker(harness.spanExporter, 'catalog.entity.validate');
    await expectCatalogErrorCode(
      client.entities.create(
        {
          blueprint: 'widget',
          identifier: 'bad-entity',
          title: 'Bad',
          spec: { properties: { name: 123 } },
        },
        { context: hostContext },
      ),
      'CATALOG_VALIDATION_FAILED',
    );
    const entityValidationErrorSpan = captureEntityValidationError();
    const failedValidateSpan = captureFailedValidate();
    expect(entityValidationErrorSpan.attributes['error.type']).toBe('CATALOG_VALIDATION_FAILED');
    expect(failedValidateSpan.attributes['tayzu.catalog.validation.issue.count']).toBeGreaterThan(
      0,
    );

    // ---------------------------------------------------------------
    // internal (a forced, unmapped Postgres constraint error), in its own
    // fresh tenant so `forceChangeEventPkCollision` can compute the next
    // seq deterministically.
    // ---------------------------------------------------------------
    const internalTenantId = randomTenantId();
    const internalContext = ctx(internalTenantId);
    await client.blueprints.create(
      {
        identifier: 'gadget',
        title: { en: 'Gadget' },
        schema: { properties: { note: { type: 'string', title: { en: 'Note' } } }, required: [] },
      },
      { context: internalContext },
    );
    await client.entities.create(
      {
        blueprint: 'gadget',
        identifier: 'gadget-1',
        title: 'Gadget One',
        spec: { properties: { note: 'x' } },
      },
      { context: internalContext },
    );
    await forceChangeEventPkCollision(db.$client, internalTenantId);

    const captureInternalUpsert = spanTracker(harness.spanExporter, 'catalog.entity.upsert');
    const captureInternalLog = logTracker(harness.logExporter, 'catalog.internal_error');
    const internalThrown = await client.entities
      .upsert(
        {
          blueprint: 'gadget',
          identifier: 'gadget-1',
          title: 'Gadget One',
          mode: 'replace',
          spec: { properties: { note: 'y' } },
        },
        { context: internalContext },
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(internalThrown, 'the forced constraint error must reject the call').toBeDefined();
    expect(
      isCatalogError(internalThrown),
      'an unmapped database error must not be fabricated into a CatalogError',
    ).toBe(false);

    const internalUpsertSpan = captureInternalUpsert();
    const internalLog = captureInternalLog();
    expect(internalUpsertSpan.status.code).toBe(2 /* SpanStatusCode.ERROR */);
    expect(internalUpsertSpan.attributes['error.type']).toBe('internal');
    const internalExceptionEvents = internalUpsertSpan.events.filter(
      (event) => event.name === 'exception',
    );
    expect(internalExceptionEvents).toHaveLength(1);
    expect(Object.keys(internalExceptionEvents[0]?.attributes ?? {}).sort()).toEqual(
      [
        'db.response.status_code',
        'exception.stacktrace',
        'exception.type',
        'tayzu.db.constraint',
      ].sort(),
    );
    expect(internalLog.severityNumber).toBe(SeverityNumber.ERROR);
    expect(internalLog.attributes['exception.type']).toBeDefined();

    // ---------------------------------------------------------------
    // Contract-driven completeness sweep (design.md, "Observability
    // contract"; the executable mirror is contract.ts). This is what makes
    // "removing one span in a scratch branch" (task 10.1's Verify clause)
    // fail: every name SPANS/METRICS/LOG_EVENTS declares must have been
    // observed at least once by this point, with its required attributes
    // (plus the common operation-span attributes, for an 'operation' span).
    // ---------------------------------------------------------------
    await harness.forceFlush();

    for (const spanContract of SPANS) {
      const spans = finishedSpans(harness.spanExporter, spanContract.name);
      expect(
        spans.length,
        `expected at least one span named "${spanContract.name}" (contract.ts)`,
      ).toBeGreaterThan(0);
      const span = spans[spans.length - 1];
      if (span === undefined) throw new Error('unreachable: length was just asserted > 0');
      const requiredKeys =
        spanContract.kind === 'operation'
          ? [...COMMON_OPERATION_SPAN_ATTRIBUTES, ...spanContract.requiredAttributes]
          : spanContract.requiredAttributes;
      for (const key of requiredKeys) {
        expect(
          span.attributes[key],
          `span "${spanContract.name}" is missing required attribute "${key}"`,
        ).not.toBeUndefined();
      }
    }

    for (const metricContract of METRICS) {
      const points = allMetricDataPointAttributes(harness.metricExporter, metricContract.name);
      expect(
        points.length,
        `expected at least one "${metricContract.name}" metric data point (contract.ts)`,
      ).toBeGreaterThan(0);
    }

    for (const logEventContract of LOG_EVENTS) {
      const records = finishedLogRecords(harness.logExporter, logEventContract.name);
      expect(
        records.length,
        `expected at least one "${logEventContract.name}" log record (contract.ts)`,
      ).toBeGreaterThan(0);
      const record = records[records.length - 1];
      if (record === undefined) throw new Error('unreachable: length was just asserted > 0');
      expect(record.severityNumber, `log "${logEventContract.name}" has the wrong severity`).toBe(
        SEVERITY_NUMBER_BY_NAME[logEventContract.severity],
      );
      for (const key of logEventContract.attributes) {
        if (CONDITIONAL_LOG_ATTRIBUTES.has(key)) continue;
        expect(
          record.attributes[key],
          `log "${logEventContract.name}" is missing declared attribute "${key}"`,
        ).not.toBeUndefined();
      }
    }

    // 047 design D9: every write of a saved view says whose it is, and nothing else does.
    const audits = finishedLogRecords(harness.logExporter, 'catalog.audit.mutation');
    const kindOf = (record: (typeof audits)[number]) =>
      record.attributes['tayzu.catalog.resource.kind'];
    expect(audits.filter((record) => kindOf(record) === 'saved_view')).toHaveLength(3);
    for (const record of audits) {
      expect(
        record.attributes['tayzu.catalog.view.visibility'],
        JSON.stringify(kindOf(record)),
      ).toBe(kindOf(record) === 'saved_view' ? 'shared' : undefined);
    }

    // 012 design D4: every write of a scorecard, with no change event. 013 design D4: also the ones
    // of a group, which has its own.
    const auditsOf = (kind: string) =>
      audits
        .filter((record) => kindOf(record) === kind)
        .filter(({ attributes }) => attributes['tayzu.tenant.id'] === tenantId)
        .map(({ attributes }) => [
          attributes['tayzu.catalog.mutation'],
          attributes['tayzu.catalog.resource.identifier'],
          attributes['tayzu.catalog.blueprint.identifier'],
          attributes['tayzu.catalog.version'],
          attributes['tayzu.catalog.change_event.seq'],
        ]);
    expect(auditsOf('scorecard')).toEqual([
      ['created', 'readiness', 'widget', 1, undefined],
      ['updated', 'readiness', 'widget', 2, undefined],
      ['deleted', 'readiness', 'widget', 2, undefined],
      ['created', 'widget_standard', 'widget', 1, undefined],
      ['updated', 'widget_standard', 'widget', 2, undefined],
      ['deleted', 'widget_standard', 'widget', 2, undefined],
    ]);
    expect(auditsOf('scorecard_group')).toEqual([
      ['created', 'standard', undefined, 1, undefined],
      ['updated', 'standard', undefined, 2, undefined],
      ['deleted', 'standard', undefined, 2, undefined],
    ]);

    // 057 design D5: every action on an exception, with who asked, and never why. Nothing else has
    // these attributes.
    const EXCEPTION = 'tayzu.catalog.rule_exception';
    const ofExceptions = audits.filter((record) => kindOf(record) === 'rule_exception');
    expect(
      ofExceptions.map(({ attributes }) => [
        attributes['tayzu.catalog.resource.identifier'],
        attributes[`${EXCEPTION}.state`],
        attributes['tayzu.actor.id'],
      ]),
    ).toEqual([
      [withdrawn, 'waiting', 'asker'],
      [withdrawn, 'withdrawn', 'asker'],
      [rejected, 'waiting', 'asker'],
      [rejected, 'rejected', 'decider'],
      [approved, 'waiting', 'asker'],
      [approved, 'approved', 'decider'],
      [approved, 'revoked', 'decider'],
    ]);
    for (const { attributes } of ofExceptions) {
      expect(attributes).toMatchObject({
        ...ofDated,
        [`${EXCEPTION}.until`]: until,
        [`${EXCEPTION}.entity.id`]: expect.any(String) as string,
        [`${EXCEPTION}.scorecard.id`]: expect.any(String) as string,
        [`${EXCEPTION}.asked_by.type`]: 'user',
        [`${EXCEPTION}.asked_by.id`]: 'asker',
      });
    }
    for (const record of audits) {
      if (kindOf(record) === 'rule_exception') continue;
      const keys = Object.keys(record.attributes).filter((key) => key.startsWith(EXCEPTION));
      expect(keys, JSON.stringify(kindOf(record))).toEqual([]);
    }
    expect(exportedTelemetry(harness)).not.toContain('Smoke-reason-marker');

    // 057 design, Observability contract.
    const byValue = (metric: string, key: string) => {
      const counted: Record<string, number> = {};
      for (const { attributes, value } of sumDataPoints(harness.metricExporter, metric)) {
        expect(Object.keys(attributes), metric).toEqual([key]);
        const name = String(attributes[key]);
        counted[name] = (counted[name] ?? 0) + value;
      }
      return counted;
    };
    expect(
      byValue('tayzu.catalog.rule_exceptions', 'tayzu.catalog.rule_exceptions.outcome'),
    ).toEqual({ requested: 3, withdrawn: 1, rejected: 1, approved: 1, revoked: 1 });
    expect(byValue('tayzu.catalog.rule_deadlines', 'tayzu.catalog.rule_deadlines.notice')).toEqual({
      reminder: 2,
      due: 2,
    });

    // 013 design, Observability contract: one rule was broken and passed again.
    const changePoints = sumDataPoints(harness.metricExporter, 'tayzu.catalog.rule_result.changes');
    for (const result of ['passed', 'not_passed']) {
      const counted = changePoints
        .filter((point) => point.attributes['tayzu.catalog.rule_result'] === result)
        .reduce((total, { value }) => total + value, 0);
      expect(counted, `changes to ${result}`).toBe(1);
    }

    // 011 design, Observability contract: each value once, and once more the one that did not end.
    const valuePoints = sumDataPoints(harness.metricExporter, 'tayzu.catalog.calculations');
    const valuesBy: Record<string, number> = {};
    for (const { attributes, value } of valuePoints) {
      expect(Object.keys(attributes)).toEqual(['tayzu.catalog.calculations.outcome']);
      const outcome = String(attributes['tayzu.catalog.calculations.outcome']);
      valuesBy[outcome] = (valuesBy[outcome] ?? 0) + value;
    }
    expect(valuesBy).toEqual({ stored: 1, failed: 2, too_large: 1, timeout: 1 });
    const lags = allMetricDataPointAttributes(
      harness.metricExporter,
      'tayzu.catalog.calculations.lag',
    );
    for (const attributes of lags) expect(attributes).toEqual({});

    // 060 design, Observability contract.
    const timerPoints = sumDataPoints(harness.metricExporter, 'tayzu.catalog.timers');
    expect(
      timerPoints.map(({ attributes }) => attributes['tayzu.catalog.timers.outcome']).sort(),
    ).toEqual(['ended', 'too_old']);
    for (const { attributes, value } of timerPoints) {
      expect(Object.keys(attributes)).toEqual(['tayzu.catalog.timers.outcome']);
      expect(value).toBe(1);
    }

    // Named anchor checks for the two counters this test's error scenarios
    // specifically drove (design.md, Metrics table: allowed error.type
    // values), in addition to the generic sweep above.
    const rejectionPoints = sumDataPoints(
      harness.metricExporter,
      'tayzu.catalog.context.rejections',
    );
    expect(
      rejectionPoints.some(
        (point) =>
          point.attributes['tayzu.catalog.operation'] === 'blueprint.list' &&
          point.attributes['tayzu.catalog.context.reason'] === 'missing_tenant',
      ),
      'expected a tayzu.catalog.context.rejections data point for the context-required rejection above',
    ).toBe(true);

    const validationFailurePoints = sumDataPoints(
      harness.metricExporter,
      'tayzu.catalog.validation.failures',
    );
    for (const expectedErrorType of [
      'CATALOG_VALIDATION_FAILED',
      'CATALOG_REFERENCE_VIOLATION',
      'CATALOG_SCHEMA_INCOMPATIBLE',
      'CATALOG_LIMIT_EXCEEDED',
      'CATALOG_RESERVED_IDENTIFIER',
    ]) {
      expect(
        validationFailurePoints.some(
          (point) => point.attributes['error.type'] === expectedErrorType,
        ),
        `expected a tayzu.catalog.validation.failures data point with error.type = ${expectedErrorType}`,
      ).toBe(true);
    }

    // 003 design, Metrics table: `tayzu.catalog.operation` gains the value
    // `entity.search` on both catalog metrics, on success and per error class.
    const searchDurationPoints = allMetricDataPointAttributes(
      harness.metricExporter,
      'tayzu.catalog.operation.duration',
    ).filter(
      (attributes) =>
        attributes['tayzu.catalog.operation'] === 'entity.search' &&
        attributes['tayzu.tenant.id'] === tenantId,
    );
    expect(
      searchDurationPoints.some(
        (attributes) =>
          attributes['tayzu.catalog.outcome'] === 'success' &&
          attributes['error.type'] === undefined,
      ),
      'expected a tayzu.catalog.operation.duration data point for a successful entity.search',
    ).toBe(true);
    for (const expectedErrorType of ['CATALOG_VALIDATION_FAILED', 'CATALOG_LIMIT_EXCEEDED']) {
      expect(
        searchDurationPoints.some(
          (attributes) =>
            attributes['tayzu.catalog.outcome'] === 'client_error' &&
            attributes['error.type'] === expectedErrorType,
        ),
        `expected a tayzu.catalog.operation.duration data point for entity.search with error.type = ${expectedErrorType}`,
      ).toBe(true);
      expect(
        validationFailurePoints.some(
          (point) =>
            point.attributes['tayzu.catalog.operation'] === 'entity.search' &&
            point.attributes['tayzu.tenant.id'] === tenantId &&
            point.attributes['error.type'] === expectedErrorType &&
            point.value > 0,
        ),
        `expected a tayzu.catalog.validation.failures data point for entity.search with error.type = ${expectedErrorType}`,
      ).toBe(true);
    }

    // 005 design, Observability contract: a refusal of entity.query and one of entity.computed (011) for each reason, and no other attribute.
    const refusalPoints = sumDataPoints(harness.metricExporter, 'tayzu.catalog.query.refusals');
    for (const reason of ['duration', 'concurrency']) {
      const values = refusalPoints
        .filter((point) => point.attributes['tayzu.catalog.query.refusal.reason'] === reason)
        .map(({ value }) => value);
      expect(Math.max(0, ...values), `refusals because of ${reason}`).toBe(2);
    }
    expect(
      refusalPoints.map(({ attributes }) => Object.keys(attributes)),
      'only the reason',
    ).toEqual(refusalPoints.map(() => ['tayzu.catalog.query.refusal.reason']));
    for (const [outcome, errorType] of [
      ['success', undefined],
      ['client_error', 'CATALOG_VALIDATION_FAILED'],
      ['client_error', 'CATALOG_LIMIT_EXCEEDED'],
    ] as const) {
      expect(
        allMetricDataPointAttributes(
          harness.metricExporter,
          'tayzu.catalog.operation.duration',
        ).some(
          (attributes) =>
            attributes['tayzu.catalog.operation'] === 'entity.query' &&
            attributes['tayzu.tenant.id'] === tenantId &&
            attributes['tayzu.catalog.outcome'] === outcome &&
            attributes['error.type'] === errorType,
        ),
        `a duration of entity.query, ${outcome} ${String(errorType)}`,
      ).toBe(true);
    }

    // 056 design, Observability contract: comparing is one operation of the duration.
    for (const outcome of ['success', 'client_error']) {
      expect(
        allMetricDataPointAttributes(
          harness.metricExporter,
          'tayzu.catalog.operation.duration',
        ).some(
          (attributes) =>
            attributes['tayzu.catalog.operation'] === 'entity.compare' &&
            attributes['tayzu.tenant.id'] === tenantId &&
            attributes['tayzu.catalog.outcome'] === outcome,
        ),
        `a duration of entity.compare, ${outcome}`,
      ).toBe(true);
    }

    // 011: and so is reading what Tayzu works out.
    for (const outcome of ['success', 'client_error']) {
      expect(
        allMetricDataPointAttributes(
          harness.metricExporter,
          'tayzu.catalog.operation.duration',
        ).some(
          (attributes) =>
            attributes['tayzu.catalog.operation'] === 'entity.computed' &&
            attributes['tayzu.tenant.id'] === tenantId &&
            attributes['tayzu.catalog.outcome'] === outcome,
        ),
        `a duration of entity.computed, ${outcome}`,
      ).toBe(true);
    }

    // 047 design, Metrics table: `tayzu.catalog.operation` gains the ten values. 012: and eight. 013: and five.
    const operationPoints = allMetricDataPointAttributes(
      harness.metricExporter,
      'tayzu.catalog.operation.duration',
    ).filter((attributes) => attributes['tayzu.tenant.id'] === tenantId);
    for (const operation of [
      ...CUSTOMIZATION_OPERATIONS,
      ...SCORECARD_OPERATIONS,
      ...SCORECARD_GROUP_OPERATIONS,
    ]) {
      expect(
        operationPoints.some(
          (attributes) =>
            attributes['tayzu.catalog.operation'] === operation &&
            attributes['tayzu.catalog.outcome'] === 'success',
        ),
        `expected a tayzu.catalog.operation.duration data point for a successful ${operation}`,
      ).toBe(true);
    }

    // 057 design, Observability contract: and the nine of the dates and the exceptions.
    const successfulDateOperations = allMetricDataPointAttributes(
      harness.metricExporter,
      'tayzu.catalog.operation.duration',
    )
      .filter(
        (attributes) =>
          attributes['tayzu.tenant.id'] === dated.tenantId &&
          attributes['tayzu.catalog.outcome'] === 'success',
      )
      .map((attributes) => attributes['tayzu.catalog.operation']);
    expect(successfulDateOperations).toEqual(expect.arrayContaining([...RULE_DATE_OPERATIONS]));

    // 053 design, Observability contract: and the five of teams.
    const successfulTeamOperations = allMetricDataPointAttributes(
      harness.metricExporter,
      'tayzu.catalog.operation.duration',
    )
      .filter(
        (attributes) =>
          attributes['tayzu.tenant.id'] === teamsTenantId &&
          attributes['tayzu.catalog.outcome'] === 'success',
      )
      .map((attributes) => attributes['tayzu.catalog.operation']);
    expect(successfulTeamOperations).toEqual(expect.arrayContaining([...TEAM_OPERATIONS]));
  }, 120_000);

  it('every metric data point carries only attribute keys in its declared allowed set — the cardinality guard (design.md, "Cardinality budget"; task 10.2)', async () => {
    // Reads the cumulative state the previous test already flushed
    // (the harness is never reset() in this file): every data point
    // recorded by *any* of the scenarios above is in scope.
    await harness.forceFlush();

    for (const metricContract of METRICS) {
      const points = allMetricDataPointAttributes(harness.metricExporter, metricContract.name);
      for (const attributes of points) {
        for (const key of Object.keys(attributes)) {
          expect(
            metricContract.attributes,
            `metric "${metricContract.name}" carries the undeclared attribute key "${key}". ` +
              `Its complete allowed set (contract.ts) is [${metricContract.attributes.join(', ')}].`,
          ).toContain(key);
        }
      }
    }
  });

  it('property values never reach any exported span, metric or log, including after a forced database constraint error, and The query text never reaches telemetry (spec "Property values never reach telemetry"; task 10.3; 003 spec "The query text never reaches telemetry", task 3.7)', async () => {
    const MARKER_PROPERTY_VALUE = 'secret-marker-123';
    const MARKER_TITLE = 'Title-marker-456';
    const MARKER_QUERY = 'Query-marker-789';

    const tenantId = randomTenantId();
    const hostContext = ctx(tenantId);

    await client.blueprints.create(
      {
        identifier: 'marker-bp',
        title: { en: 'Marker' },
        schema: {
          properties: { secretText: { type: 'string', title: { en: 'Secret' } } },
          required: [],
        },
      },
      { context: hostContext },
    );
    await client.entities.create(
      {
        blueprint: 'marker-bp',
        identifier: 'marker-entity',
        title: MARKER_TITLE,
        spec: { properties: { secretText: MARKER_PROPERTY_VALUE } },
      },
      { context: hostContext },
    );

    // Force a real, unmapped database constraint error on the *next*
    // write of this same entity (see forceChangeEventPkCollision's doc
    // comment).
    await forceChangeEventPkCollision(db.$client, tenantId);

    const thrown = await client.entities
      .upsert(
        {
          blueprint: 'marker-bp',
          identifier: 'marker-entity',
          title: MARKER_TITLE,
          mode: 'replace',
          spec: { properties: { secretText: `${MARKER_PROPERTY_VALUE}-updated` } },
        },
        { context: hostContext },
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(thrown, 'the forced constraint error must reject the call').toBeDefined();
    expect(
      isCatalogError(thrown),
      'an unmapped database error must not be fabricated into a CatalogError',
    ).toBe(false);

    // 003 task 3.7, spec "The query text never reaches telemetry": GIVEN a
    // query that contains a unique marker string, WHEN the search runs (on
    // success, with a result whose title is itself a marker, and rejected per
    // error class) and its telemetry is exported, THEN no span, metric or log
    // carries the marker, and the span carries the query length.
    const captureMarkerSearch = spanTracker(harness.spanExporter, 'catalog.entity.search');
    await client.search.entities({ q: MARKER_QUERY }, { context: hostContext });
    const markerSearchSpan = captureMarkerSearch();
    expectSearchQueryLength(markerSearchSpan, MARKER_QUERY.length);

    // A search that finds the entity titled with a marker: the title reaches
    // the result, never the telemetry.
    const captureTitleSearch = spanTracker(harness.spanExporter, 'catalog.entity.search');
    const titleSearch = await client.search.entities({ q: MARKER_TITLE }, { context: hostContext });
    const titleSearchSpan = captureTitleSearch();
    expect(titleSearch.items.map((item) => item.title)).toContain(MARKER_TITLE);
    expectSearchQueryLength(titleSearchSpan, MARKER_TITLE.length);
    expect(titleSearchSpan.attributes['tayzu.catalog.result.count']).toBe(titleSearch.items.length);

    // The same marker in a rejected query and with a rejected limit.
    const tooLongMarkerQuery = `${MARKER_QUERY} `.repeat(10).trim();
    expect(tooLongMarkerQuery.length).toBeGreaterThan(100);
    await expectCatalogErrorCode(
      client.search.entities({ q: tooLongMarkerQuery }, { context: hostContext }),
      'CATALOG_VALIDATION_FAILED',
    );
    await expectCatalogErrorCode(
      client.search.entities({ q: MARKER_QUERY, limit: 51 }, { context: hostContext }),
      'CATALOG_LIMIT_EXCEEDED',
    );

    await harness.forceFlush();

    // Task 1.4's deferred check: real pg.* spans (from
    // @opentelemetry/instrumentation-pg, enhancedDatabaseReporting: false)
    // must actually reach the exporter through this harness.
    const pgSpans = harness.spanExporter
      .getFinishedSpans()
      .filter((span) => span.name.startsWith('pg.'));
    expect(
      pgSpans.length,
      'expected at least one pg.* span from the real Postgres writes this scenario issued (task 1.4\'s deferred "pg spans reach the exporter" check)',
    ).toBeGreaterThan(0);

    // The forced failure must have gone through the pipeline's internal-
    // error path (design D3 step 5), which is what design.md forbids
    // leaking property values through in the first place.
    expect(
      finishedLogRecords(harness.logExporter, 'catalog.internal_error').length,
    ).toBeGreaterThan(0);

    // Every span, in full (name, attributes, every event's name and
    // attributes, and status), across the *entire* run so far -- not just
    // this scenario's own slice, per the spec scenario's "neither marker
    // appears in any exported span, metric, or log attribute".
    const allSpansText = JSON.stringify(
      harness.spanExporter.getFinishedSpans().map((span) => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events.map((event) => ({ name: event.name, attributes: event.attributes })),
        status: span.status,
      })),
    );
    const allMetricsText = JSON.stringify(
      harness.metricExporter
        .getMetrics()
        .flatMap((resourceMetrics) =>
          resourceMetrics.scopeMetrics.flatMap((scopeMetrics) =>
            scopeMetrics.metrics.flatMap((metric) =>
              metric.dataPoints.map((dataPoint) => dataPoint.attributes),
            ),
          ),
        ),
    );
    const allLogsText = JSON.stringify(
      [...harness.logExporter.getFinishedLogRecords()].map((record) => ({
        body: record.body,
        attributes: record.attributes,
      })),
    );

    for (const marker of [MARKER_PROPERTY_VALUE, MARKER_TITLE, MARKER_QUERY]) {
      expect(
        allSpansText,
        `the marker "${marker}" must never reach any exported span`,
      ).not.toContain(marker);
      expect(
        allMetricsText,
        `the marker "${marker}" must never reach any metric attribute`,
      ).not.toContain(marker);
      expect(allLogsText, `the marker "${marker}" must never reach any log record`).not.toContain(
        marker,
      );
    }
  }, 60_000);

  it('No name, value or identifier of a filter reaches telemetry (005 task 6.7)', async () => {
    const MARKERS = {
      property: 'markerText',
      relation: 'markerLead',
      unknown: 'marker-nowhere',
      value: 'Filter-marker-value-774',
      entity: 'filter-marker-entity-774',
      user: 'filter-marker-774@example.com',
      team: 'filter-marker-team-774',
      zone: 'Marker/Zone-774',
    };
    const { tenantId } = await seedCatalog(db, {
      _user: { [MARKERS.user]: {} },
      markerBlueprint: {
        found: {
          spec: { [MARKERS.property]: MARKERS.value },
          relations: { [MARKERS.relation]: MARKERS.user },
        },
      },
    });
    const context: CatalogContext = {
      ...ctx(tenantId),
      principal: { ...ADMIN_PRINCIPAL, userIdentifier: MARKERS.user, teams: [MARKERS.team] },
    };
    const { pool: brokenPool } = observedPool(pool, {
      statement: (statement, connection) =>
        isPage(statement) ? connection.query('select 1 / 0') : undefined,
    });
    const broken = createEntityService({ pool: brokenPool, authz });
    const text = rule(MARKERS.property, '=', MARKERS.value);
    const capture = spanTracker(harness.spanExporter, 'catalog.entity.query');

    // WHEN a search succeeds, is refused for each part of its filter, and fails in the database...
    const succeeded = await client.entities.query(
      {
        blueprint: 'markerBlueprint',
        query: and(text, {
          relation: MARKERS.relation,
          operator: '=',
          value: { context: 'user', property: '$identifier' },
        }),
      },
      { context },
    );
    const me = rule('$team', 'in', { context: 'userTeams', property: '$identifier' });
    const refused = [
      [and(rule(MARKERS.unknown, '=', 'x')), 'CATALOG_VALIDATION_FAILED'],
      [and(rule(MARKERS.property, '>', MARKERS.value)), 'CATALOG_VALIDATION_FAILED'],
      [and({ ...text, [MARKERS.unknown]: 1 }), 'CATALOG_VALIDATION_FAILED'],
      [
        and({ operator: 'relatedTo', blueprint: MARKERS.unknown, value: MARKERS.entity }),
        'CATALOG_VALIDATION_FAILED',
      ],
      [and(rule(MARKERS.property, '=', MARKERS.value.repeat(20))), 'CATALOG_LIMIT_EXCEEDED'],
    ] as const;
    for (const [query, code] of refused) {
      await expectCatalogErrorCode(
        client.entities.query({ blueprint: 'markerBlueprint', query }, { context }),
        code,
      );
    }
    await expectCatalogErrorCode(
      client.entities.query(
        { blueprint: 'markerBlueprint', query: and(text), timeZone: MARKERS.zone },
        { context },
      ),
      'CATALOG_VALIDATION_FAILED',
    );
    const failure = await broken
      .query(context, { blueprint: 'markerBlueprint', query: and(text, or(me, text)) })
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    // THEN they were recorded...
    expect(succeeded.items.map(({ identifier }) => identifier)).toEqual(['found']);
    expect(capture().attributes['tayzu.catalog.filter.rule.count']).toBe(2);
    expect(failure).toBeDefined();
    expect(isCatalogError(failure)).toBe(false);

    // ...and nothing of a filter is in any span, metric or log.
    await harness.forceFlush();
    const telemetry = exportedTelemetry(harness);
    expect(telemetry).toContain('catalog.entity.query');
    for (const [name, marker] of Object.entries(MARKERS)) {
      expect(telemetry.includes(marker), name).toBe(false);
    }
  }, 60_000);

  it('A filter value that looks like a stack frame reaches no telemetry when the database fails (005)', async () => {
    // `contains` binds the value as it is; `=` binds JSON, where the line break is escaped.
    const MARKER = 'leaked-frame-883';
    const value = `x\n    at ${MARKER} (/srv/app/filter.ts:1:1)`;
    const { tenantId } = await seedCatalog(db, {
      markerBlueprint: { found: { spec: { markerText: value } } },
    });
    const { pool: brokenPool } = observedPool(pool, {
      statement: (statement, connection) =>
        isPage(statement) ? connection.query('select 1 / 0') : undefined,
    });
    const brokenClient = createRouterClient(
      createCatalogRouter({
        blueprints: createBlueprintService({ pool: brokenPool, authz }),
        entities: createEntityService({ pool: brokenPool, authz }),
        ...customizationServices({ pool: brokenPool, authz }),
      }),
      { context: (raw: Record<string, unknown>) => raw },
    );
    const captureSpan = spanTracker(harness.spanExporter, 'catalog.entity.query');
    const captureLog = logTracker(harness.logExporter, 'catalog.internal_error');

    const answer = await errorAnswer(
      brokenClient.entities.query(
        { blueprint: 'markerBlueprint', query: and(rule('markerText', 'contains', value)) },
        { context: ctx(tenantId) },
      ),
    );

    expect(answer['code']).toBe('INTERNAL');
    const event = captureSpan().events.find(({ name }) => name === 'exception');
    for (const attributes of [event?.attributes, captureLog().attributes]) {
      expect(attributes).toMatchObject({
        'exception.type': 'DrizzleQueryError',
        'db.response.status_code': '22012',
      });
      // The real frames are still there.
      expect(attributes?.['exception.stacktrace']).toMatch(/^\s*at .*drizzle-orm/m);
    }
    await harness.forceFlush();
    expect(exportedTelemetry(harness)).not.toContain(MARKER);
    expect(JSON.stringify(answer)).not.toContain(MARKER);
  }, 60_000);

  it('A search whose filter has a refused shape has every required attribute and no count of the filter (005)', async () => {
    const { tenantId } = await seedCatalog(db, { markerBlueprint: { found: {} } });
    const capture = spanTracker(harness.spanExporter, 'catalog.entity.query');

    await expectCatalogErrorCode(
      client.entities.query(
        { blueprint: 'markerBlueprint', query: { combinator: 'neither', rules: [] } },
        { context: ctx(tenantId) },
      ),
      'CATALOG_VALIDATION_FAILED',
    );

    const { attributes } = capture();
    const declared = SPANS.find(({ name }) => name === 'catalog.entity.query');
    for (const key of ['tayzu.catalog.filter.rule.count', 'tayzu.catalog.filter.relation.count']) {
      expect(attributes).not.toHaveProperty([key]);
      expect(declared?.conditionalAttributes).toContain(key);
    }
    for (const key of [
      ...COMMON_OPERATION_SPAN_ATTRIBUTES,
      ...(declared?.requiredAttributes ?? []),
    ]) {
      expect(attributes, `required attribute ${key}`).toHaveProperty([key]);
    }
  }, 60_000);

  it('Comparing records no name, no value and no denial (056 task 3.3)', async () => {
    const MARKER = 'compare-marker-5b1e';
    const tenantId = randomTenantId();
    const admin = ctx(tenantId);
    await client.blueprints.create(teamDefinition(), { context: admin });
    await client.blueprints.create(widgetDefinition(), { context: admin });
    const spec = { properties: { name: MARKER }, relations: {} };
    await client.entities.create(
      { blueprint: 'widget', identifier: 'plain', title: MARKER, spec },
      { context: admin },
    );
    const comparing = createEntityService({ pool, authz });
    const entity = { blueprint: 'widget', title: MARKER, ...spec };
    const denials = () =>
      finishedLogRecords(harness.logExporter, 'catalog.security.authz_denied').filter(
        ({ attributes }) => attributes['tayzu.tenant.id'] === tenantId,
      );
    const capture = spanTracker(harness.spanExporter, 'catalog.entity.compare');

    const { results } = await comparing.compare(
      { ...admin, principal: { roles: ['integration'] } },
      {
        entities: [
          { ...entity, identifier: 'plain' },
          { ...entity, identifier: `${MARKER}-gone` },
        ],
      },
    );

    expect(results).toEqual([{ outcome: 'unknown' }, { outcome: 'unknown' }]);
    const { attributes } = capture();
    expect(attributes).toMatchObject({
      'tayzu.catalog.compare.count': 2,
      'tayzu.catalog.compare.unchanged': 0,
    });
    // Whoever writes it next is refused, and that is what is recorded.
    expect(denials()).toEqual([]);
    expect(JSON.stringify([attributes, capture().events])).not.toContain(MARKER);
  }, 60_000);

  it('Free text never reaches telemetry (047 task 9.3)', async () => {
    const MARKER = 'Customization-marker-321';
    const tenantId = randomTenantId();
    const hostContext = ctx(tenantId);
    const memberContext: CatalogContext = {
      tenantId,
      actor: { type: 'user', id: 'smoke-member-1' },
      principal: { roles: ['member'] },
    };
    await client.blueprints.create(teamDefinition(), { context: hostContext });

    const appearance = {
      displayName: `${MARKER} name`,
      icon: `${MARKER}-icon`,
      banner: { text: { en: `${MARKER} en`, es: `${MARKER} es` }, level: 'info' as const },
    };
    const view = {
      blueprint: 'team',
      visibility: 'shared' as const,
      name: `${MARKER} view`,
      config: { formatVersion: 1 as const },
    };

    // WHEN the operations succeed...
    const { id } = await client.views.create(view, { context: hostContext });
    await client.views.get({ view: id }, { context: hostContext });
    await client.views.list({ blueprint: 'team' }, { context: hostContext });
    const change = { view: id, name: `${MARKER} 2`, config: view.config, expectedVersion: 1 };
    await client.views.update(change, { context: hostContext });
    await client.appearance.set(appearance, { context: hostContext });
    const stored = await client.appearance.get({}, { context: hostContext });
    expect(JSON.stringify(stored), 'the text is stored and answered').toContain(MARKER);

    // ...or fail: refused by each check, then by the database. At the largest version the
    // next one is out of range, which no operation maps, and the failed query has the text.
    const refused = await Promise.all(
      [
        client.views.create({ ...view, name: `${MARKER} 2` }, { context: hostContext }),
        client.views.create(view, { context: memberContext }),
        client.views.create({ ...view, name: `${MARKER} `.repeat(10) }, { context: hostContext }),
        client.views.update(change, { context: hostContext }),
        client.appearance.set(appearance, { context: memberContext }),
        client.appearance.set(appearance, { context: hostContext }),
        client.appearance.set(
          { ...appearance, displayName: `${MARKER} `.repeat(10) },
          { context: hostContext },
        ),
        client.appearance.set({ ...appearance, icon: MARKER.repeat(10) }, { context: hostContext }),
        client.appearance.set(
          { ...appearance, banner: { text: { en: MARKER.repeat(20) }, level: 'info' } },
          { context: hostContext },
        ),
        client.appearance.set(
          { ...appearance, banner: { text: { en: MARKER.repeat(400) }, level: 'info' } },
          { context: hostContext },
        ),
      ].map(errorAnswer),
    );
    const maxVersion = 2_147_483_647;
    for (const table of ['catalog_saved_view', 'catalog_organization_appearance']) {
      await db.$client.query(`update ${table} set version = $1 where tenant_id = $2`, [
        maxVersion,
        tenantId,
      ]);
    }
    const internalLogsBefore = finishedLogRecords(
      harness.logExporter,
      'catalog.internal_error',
    ).length;
    const failed = [
      await errorAnswer(
        client.views.update({ ...change, expectedVersion: maxVersion }, { context: hostContext }),
      ),
      await errorAnswer(
        client.appearance.set(
          { ...appearance, expectedVersion: maxVersion },
          { context: hostContext },
        ),
      ),
    ];

    // Not vacuous: each call failed as it was meant to.
    expect([...refused, ...failed].map(({ code }) => code)).toEqual([
      'CATALOG_ALREADY_EXISTS',
      'AUTH_FORBIDDEN',
      'CATALOG_VALIDATION_FAILED',
      'CATALOG_VERSION_CONFLICT',
      'AUTH_FORBIDDEN',
      'CATALOG_VERSION_CONFLICT',
      'CATALOG_VALIDATION_FAILED',
      'CATALOG_VALIDATION_FAILED',
      'CATALOG_VALIDATION_FAILED',
      'CATALOG_LIMIT_EXCEEDED',
      'INTERNAL',
      'INTERNAL',
    ]);
    await harness.forceFlush();
    expect(finishedLogRecords(harness.logExporter, 'catalog.internal_error')).toHaveLength(
      internalLogsBefore + 2,
    );

    // THEN the marker appears in no span, metric, log or error response.
    expect(exportedTelemetry(harness)).not.toContain(MARKER);
    expect(JSON.stringify([refused, failed])).not.toContain(MARKER);
  }, 60_000);

  it('Nothing that a scorecard says reaches telemetry, and a refused summary counts as a search (012 task 5.2)', async () => {
    const MARKER = 'Scorecard-marker-612';
    const { tenantId } = await seedCatalog(db, {
      markerBlueprint: { found: { title: MARKER, spec: { markerText: MARKER } } },
    });
    const admin = ctx(tenantId);
    const member: CatalogContext = { ...admin, principal: { roles: ['member'] } };
    const inBlueprint = { blueprint: 'markerBlueprint' };
    const target = { ...inBlueprint, scorecard: 'readiness' };
    const page = { ...inBlueprint, entities: ['found'] };
    const isMarker = condition('markerText', '=', MARKER);
    const definition = {
      ...inBlueprint,
      identifier: 'readiness',
      title: `${MARKER} card`,
      filter: query(isMarker),
      levels: [
        { title: `${MARKER} low`, color: 'red' },
        { title: `${MARKER} high`, color: 'green' },
      ],
      rules: [{ ...ruleOf('one', `${MARKER} high`, isMarker), description: `${MARKER} text` }],
    };
    const change = { ...definition, scorecard: 'readiness', expectedVersion: 1 };
    const scorecards = scorecardService({ pool });

    // WHEN the operations succeed...
    await scorecards.create(admin, definition);
    await scorecards.get(admin, target);
    await scorecards.list(admin, {});
    await scorecards.update(admin, change);
    const answers = [
      await scorecards.summary(admin, target),
      await scorecards.ofEntity(admin, { ...inBlueprint, entity: 'found' }),
      await scorecards.levels(admin, page),
    ];
    for (const answer of answers) expect(JSON.stringify(answer)).toContain(`${MARKER} high`);

    // ...are refused...
    const unknown = { rules: [ruleOf('one', `${MARKER} high`, condition(MARKER, 'isEmpty'))] };
    const refused = [
      await scorecardRefusal(scorecards.create(admin, definition)),
      await scorecardRefusal(scorecards.create(member, { ...definition, identifier: 'other' })),
      await scorecardRefusal(
        scorecards.update(admin, { ...change, ...unknown, expectedVersion: 2 }),
      ),
      await scorecardRefusal(scorecards.update(admin, change)),
    ];
    expect(refused.map(({ code }) => code)).toEqual([
      'CATALOG_ALREADY_EXISTS',
      'AUTH_FORBIDDEN',
      'CATALOG_VALIDATION_FAILED',
      'CATALOG_VERSION_CONFLICT',
    ]);

    // ...and fail in the database, in the statement that has the value of the conditions.
    const failing = (statement: string, options: object = {}) =>
      scorecardService({
        pool: observedPool(pool, {
          statement: ({ values }, connection) =>
            JSON.stringify(values).includes(MARKER) ? connection.query(statement) : undefined,
        }).pool,
        ...options,
      });
    const broken = failing('select 1 / 0');
    const failures = await Promise.allSettled([
      broken.summary(admin, target),
      broken.ofEntity(admin, { ...inBlueprint, entity: 'found' }),
      broken.levels(admin, page),
    ]);
    for (const failure of failures) {
      expect(failure.status).toBe('rejected');
      if (failure.status === 'rejected') expect(isCatalogError(failure.reason)).toBe(false);
    }

    // A summary with no place, or over its time, is one more refused search.
    const refusals = async (): Promise<number[]> => {
      await harness.forceFlush();
      const points = sumDataPoints(harness.metricExporter, 'tayzu.catalog.query.refusals');
      return ['duration', 'concurrency'].map((reason) =>
        // The harness gives what each collection adds.
        points
          .filter((point) => point.attributes['tayzu.catalog.query.refusal.reason'] === reason)
          .reduce((total, { value }) => total + value, 0),
      );
    };
    const [duration = 0, concurrency = 0] = await refusals();
    const slow = failing('select pg_sleep(30)', { summaryTimeoutMs: 100, statementTimeoutMs: 100 });
    const full = scorecardService({ pool, places: () => undefined });
    expect((await scorecardRefusal(slow.summary(admin, target))).details).toEqual({
      limit: 'filter.duration',
    });
    expect((await scorecardRefusal(full.summary(admin, target))).details).toEqual({
      limit: 'filter.concurrency',
    });
    // It is not a search.
    expect((await scorecardRefusal(slow.levels(admin, page))).details).toEqual({
      limit: 'scorecard.duration',
    });
    expect(await refusals()).toEqual([duration + 1, concurrency + 1]);

    // THEN the marker is in no span, metric, log or refusal.
    await scorecards.delete(admin, target);
    await harness.forceFlush();
    const telemetry = exportedTelemetry(harness);
    for (const operation of SCORECARD_OPERATIONS) {
      expect(telemetry).toContain(`catalog.${operation}`);
    }
    expect(telemetry).not.toContain(MARKER);
    expect(JSON.stringify(refused)).not.toContain(MARKER);
  }, 60_000);

  it('Nothing that a group says, and no entity whose rule changes, reaches telemetry (013 task 6.2)', async () => {
    const MARKER = 'Results-marker-613';
    const EMAIL = 'results-owner-613@example.test';
    const ENTITY = 'results-entity-613';
    const CAUSE = 'results-cause-613';
    const tenant = await world.tenant({}, []);
    const host = { context: tenant.admin };
    const memberHost = { context: { ...tenant.admin, principal: { roles: ['member'] } } };
    const ownedBy = (owner: string) =>
      world.entities.upsert(tenant.admin, {
        blueprint: 'service',
        identifier: ENTITY,
        title: MARKER,
        spec: { properties: { owner, note: MARKER } },
        mode: 'replace',
      });
    const isOwned = condition('owner', '=', EMAIL);
    const document = {
      title: `${MARKER} group`,
      blueprints: ['service'],
      levels: [
        { title: `${MARKER} low`, color: 'red' as const },
        { title: `${MARKER} high`, color: 'green' as const },
      ],
      rules: [{ ...ruleOf('one', `${MARKER} high`, isOwned), title: `${MARKER} rule` }],
      filters: { service: query(condition('note', '=', MARKER)) },
    };
    const change = { ...document, group: 'marked', expectedVersion: 1 };

    // WHEN a group is written, and one of its rules is broken...
    await ownedBy(EMAIL);
    await client.scorecardGroups.create({ ...document, identifier: 'marked' }, host);
    await tenant.start();
    await ownedBy('nobody');
    await tenant.drain();
    const events = JSON.stringify(await tenant.events());
    for (const text of [MARKER, ENTITY]) expect(events, 'not vacuous').toContain(text);

    // ...the operations are refused...
    const unknown = { rules: [ruleOf('one', `${MARKER} high`, condition(MARKER, 'isEmpty'))] };
    const refused = await Promise.all(
      [
        client.scorecardGroups.create({ ...document, identifier: 'marked' }, host),
        client.scorecardGroups.create({ ...document, identifier: 'other' }, memberHost),
        client.scorecardGroups.update({ ...change, ...unknown }, host),
        client.scorecardGroups.update({ ...change, expectedVersion: 9 }, host),
      ].map(errorAnswer),
    );
    expect(refused.map(({ code }) => code)).toEqual([
      'CATALOG_ALREADY_EXISTS',
      'AUTH_FORBIDDEN',
      'CATALOG_VALIDATION_FAILED',
      'CATALOG_VERSION_CONFLICT',
    ]);

    // ...and a step fails, with a message of the database that has a text. The span of `pg` has it
    // too, until the application exports it (`apps/api/src/telemetry.ts`).
    const { pool: failingPool } = observedPool(world.app, {
      statement: (_statement, connection) => connection.query('select $1::int', [CAUSE]),
    });
    await expect(
      tenant.resultsWith(undefined, failingPool).refresh(tenant.tenantId),
    ).rejects.toThrow(CAUSE);
    await client.scorecardGroups.delete({ group: 'marked' }, host);

    // THEN no text is in any span, metric, log or refusal, nor the entity in any of the new ones.
    await harness.forceFlush();
    const telemetry = exportedTelemetry(harness);
    const signals = (JSON.parse(telemetry) as unknown[][])
      .flat()
      .map((signal) => JSON.stringify(signal))
      .filter((signal) => /rule_result|scorecard_group/.test(signal));
    for (const name of [
      ...SCORECARD_GROUP_OPERATIONS.map((operation) => `catalog.${operation}`),
      'catalog.rule_result.refresh',
      'catalog.rule_result.first_done',
      'catalog.rule_result.failed',
      'tayzu.catalog.rule_result.changes',
      'tayzu.catalog.rule_result.lag',
    ]) {
      expect(
        signals.some((signal) => signal.includes(`"${name}"`)),
        name,
      ).toBe(true);
    }
    for (const text of [MARKER, EMAIL]) expect(telemetry).not.toContain(text);
    for (const text of [ENTITY, CAUSE]) {
      expect(signals.filter((signal) => signal.includes(text))).toEqual([]);
    }
    expect(JSON.stringify(refused)).not.toContain(MARKER);
  }, 60_000);

  it('Nothing of a calculation reaches telemetry: no expression, value, title or name (011 task 4.5)', async () => {
    const MARKER = 'Calculation-marker-645';
    const NAME = 'calculation_name_645';
    const CAUSE = 'calculation-cause-645';
    const tenantId = await calculatedTenant(
      {
        [NAME]: `"${MARKER} " + .title`,
        [`${NAME}_bad`]: `error("${MARKER} " + .title)`,
        [`${NAME}_large`]: `"${MARKER}" * 2000`,
      },
      `${MARKER} title`,
    );

    // WHEN its values are worked out, and a step fails with a message of the database that has a text.
    await drainCalculations(tenantId);
    const { items } = await client.entities.computed(
      { blueprint: 'calculated', identifiers: ['calculated-entity'], properties: [NAME] },
      { context: ctx(tenantId) },
    );
    expect(JSON.stringify(items), 'not vacuous').toContain(`${MARKER} ${MARKER} title`);
    const { pool: failing } = observedPool(world.app, {
      statement: (_statement, connection) => connection.query('select $1::int', [CAUSE]),
    });
    await expect(refreshWith(failing, tenantId)).rejects.toThrow(CAUSE);

    // THEN no text is in any span, metric or log, nor the names and the entity in any of the new ones.
    await harness.forceFlush();
    const telemetry = exportedTelemetry(harness);
    const signals = (JSON.parse(telemetry) as unknown[][])
      .flat()
      .map((signal) => JSON.stringify(signal))
      .filter((signal) => signal.includes('catalog.calculations'));
    for (const name of [
      'catalog.calculations.turn',
      'catalog.calculations_failed',
      'tayzu.catalog.calculations',
      'tayzu.catalog.calculations.lag',
    ]) {
      expect(
        signals.some((signal) => signal.includes(`"${name}"`)),
        name,
      ).toBe(true);
    }
    for (const text of [MARKER, NAME]) expect(telemetry).not.toContain(text);
    for (const text of [CAUSE, 'calculated-entity']) {
      expect(signals.filter((signal) => signal.includes(text))).toEqual([]);
    }
  }, 60_000);

  it('authz.check and authz.plan spans, the cerbos call id correlation and the tayzu.authz.check.duration histogram appear on a representative operation (design "Observability contract"; task 9.4)', async () => {
    const tenantId = randomTenantId();
    const hostContext = ctx(tenantId);

    await client.blueprints.create(teamDefinition(), { context: hostContext });
    await client.entities.create(
      { blueprint: 'team', identifier: 'team-authz', title: 'Team Authz' },
      { context: hostContext },
    );

    const parentSpanId = (span: ReadableSpanLike): string | undefined => {
      const withParent = span as unknown as {
        parentSpanContext?: { spanId?: string };
        parentSpanId?: string;
      };
      return withParent.parentSpanContext?.spanId ?? withParent.parentSpanId;
    };

    // authz.check: child of the operation span, with its required attributes
    // and the conditional Cerbos call id.
    const checksBefore = finishedSpans(harness.spanExporter, 'authz.check').length;
    const captureGet = spanTracker(harness.spanExporter, 'catalog.entity.get');
    await client.entities.get(
      { blueprint: 'team', identifier: 'team-authz' },
      { context: hostContext },
    );
    const operationSpan = captureGet();
    const checkSpans = finishedSpans(harness.spanExporter, 'authz.check').slice(checksBefore);
    expect(checkSpans, 'exactly one authz.check span per operation').toHaveLength(1);
    const checkSpan = checkSpans[0];
    if (checkSpan === undefined) throw new Error('unreachable: length was just asserted');

    expect(parentSpanId(checkSpan), 'authz.check must be a child of the operation span').toBe(
      operationSpan.spanContext().spanId,
    );
    expect(checkSpan.attributes['tayzu.authz.resource.kind']).toBe('catalog_entity');
    expect(checkSpan.attributes['tayzu.authz.action']).toBe('view');
    const callId = checkSpan.attributes['tayzu.authz.cerbos.call_id'];
    expect(typeof callId).toBe('string');
    expect(callId).not.toBe('');

    // cerbosCallId correlation onto the enclosing operation span (design D14).
    expect(
      operationSpan.attributes['tayzu.authz.cerbos.call_id'],
      'the operation span must carry the same Cerbos call id as its authz.check child',
    ).toBe(callId);

    // authz.plan: child of entities.list only, with the plan kind.
    const plansBefore = finishedSpans(harness.spanExporter, 'authz.plan').length;
    const checksBeforeList = finishedSpans(harness.spanExporter, 'authz.check').length;
    const captureList = spanTracker(harness.spanExporter, 'catalog.entity.list');
    await client.entities.list({ blueprint: 'team', pageSize: 10 }, { context: hostContext });
    const listSpan = captureList();
    const planSpans = finishedSpans(harness.spanExporter, 'authz.plan').slice(plansBefore);
    expect(planSpans, 'entities.list emits exactly one authz.plan span').toHaveLength(1);
    const planSpan = planSpans[0];
    if (planSpan === undefined) throw new Error('unreachable: length was just asserted');
    expect(parentSpanId(planSpan), 'authz.plan must be a child of the list operation span').toBe(
      listSpan.spanContext().spanId,
    );
    expect(planSpan.attributes['tayzu.authz.resource.kind']).toBe('catalog_entity');
    expect(['always_allowed', 'always_denied', 'conditional']).toContain(
      planSpan.attributes['tayzu.authz.plan.kind'],
    );

    // authz.plan is for entities.list only: no other operation emits one.
    expect(
      finishedSpans(harness.spanExporter, 'authz.check').length,
      'entities.list still runs its authz.check',
    ).toBeGreaterThanOrEqual(checksBeforeList);
    const plansAfterList = finishedSpans(harness.spanExporter, 'authz.plan').length;
    await client.entities.get(
      { blueprint: 'team', identifier: 'team-authz' },
      { context: hostContext },
    );
    expect(finishedSpans(harness.spanExporter, 'authz.plan')).toHaveLength(plansAfterList);

    // tayzu.authz.check.duration: recorded, with only tayzu.authz.resource.kind.
    await harness.forceFlush();
    const durationPoints = allMetricDataPointAttributes(
      harness.metricExporter,
      'tayzu.authz.check.duration',
    );
    expect(durationPoints.length).toBeGreaterThan(0);
    expect(
      durationPoints.some(
        (attributes) => attributes['tayzu.authz.resource.kind'] === 'catalog_entity',
      ),
    ).toBe(true);
    for (const attributes of durationPoints) {
      expect(Object.keys(attributes)).toEqual(['tayzu.authz.resource.kind']);
    }
  }, 60_000);
});
