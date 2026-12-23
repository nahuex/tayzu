/**
 * Integration tests for task 7.4 (openspec/changes/archive/2026-09-28-001-catalog-core, design
 * D7, D9; spec "Safe blueprint schema evolution"). See
 * `blueprints.int.test.ts` for `./blueprints.js`'s full assumed API
 * (`createBlueprintService`, `BlueprintService`, `CreateBlueprintInput` /
 * `UpdateBlueprintInput`, `BlueprintOutput`); this file only adds the shape
 * of a `CATALOG_SCHEMA_INCOMPATIBLE` error's `details`, which design D7
 * needs and `blueprints.int.test.ts` never triggers:
 *
 * ```ts
 * // Mirrors domain/compatibility.js's own CompatibilityViolation exactly
 * // (checkCompatibility(newDefinition, entities) already returns exactly
 * // this shape per violation; the service is assumed to pass it through
 * // verbatim into the CatalogError it throws).
 * interface SchemaIncompatibleDetails {
 *   readonly violations: readonly {
 *     readonly entityIdentifier: string;
 *     readonly issues: readonly { readonly path: string; readonly message: string }[];
 *   }[];
 * }
 * ```
 *
 * `update` is assumed to run design D7's steps: lock the blueprint row `FOR
 * UPDATE`, compile the proposed validator, stream the blueprint's entities
 * (assembling their relations), and run `checkCompatibility` (see
 * `domain/compatibility.ts`) against the *proposed* definition before
 * committing anything. On incompatibility, the blueprint row is left
 * unchanged (still its previous `version` and `schema`) and no change event
 * is appended. `checkCompatibility` is wrapped in a child span
 * `catalog.blueprint.compatibility_check` (design.md, Spans table):
 * `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.compatibility.entities_checked`
 * (required, the number of entities actually validated), and
 * `tayzu.catalog.compatibility.violation.count` (conditional: present only
 * when at least one violation was found).
 *
 * Entities are seeded with raw parameterized SQL directly into
 * `catalog_entity` (`./__fixtures__/blueprint-test-helpers.js`'s
 * `seedEntity`), exactly like `blueprints.int.test.ts` does for task 7.5:
 * entity *operations* (task 8.x) do not exist yet.
 */
import { ADMIN_PRINCIPAL, authz } from './__fixtures__/authz-test-helpers.js';
import { runMigrations } from '@tayzu/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// Import order is load-bearing: see `blueprints.int.test.ts`'s module doc
// comment (design D1, "Import order").
import { registration, type TelemetryTestHarness } from './__fixtures__/registered-harness.js';
import {
  blueprintRowId,
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  expectCatalogErrorCode,
  randomTenantId,
  seedEntity,
  selectEntitySpecs,
  type TestDb,
} from './__fixtures__/blueprint-test-helpers.js';
import { onlySpan } from './__fixtures__/telemetry-assertions.js';
import { redactingAuthz } from './__fixtures__/redaction-authz.js';
import type { CatalogContext } from '../domain/context.js';
import {
  createBlueprintService,
  type BlueprintService,
  type CreateBlueprintInput,
} from './blueprints.js';
import { createEntityService } from './entities.js';

function registeredHarness(): TelemetryTestHarness {
  if ('error' in registration) {
    throw new Error(
      `createTelemetryTestHarness() failed while the test module graph loaded: ${String(registration.error)}`,
      { cause: registration.error },
    );
  }
  return registration.harness;
}

const DEFAULT_ACTOR: CatalogContext['actor'] = { type: 'user', id: 'user-1' };

function ctx(tenantId: string, actor: CatalogContext['actor'] = DEFAULT_ACTOR): CatalogContext {
  return { tenantId, actor, principal: ADMIN_PRINCIPAL };
}

function blueprintInput(
  identifier: string,
  overrides: Partial<CreateBlueprintInput> = {},
): CreateBlueprintInput {
  return {
    identifier,
    title: { en: identifier },
    schema: { properties: {}, required: [] },
    ...overrides,
  };
}

const LANGUAGE_ONLY_SCHEMA = {
  properties: { language: { type: 'string', title: { en: 'Language' } } },
  required: [],
} as const;

interface SchemaIncompatibleViolation {
  readonly entityIdentifier: string;
}

describe('blueprints.update: safe schema evolution (task 7.4; design D7; spec "Safe blueprint schema evolution")', () => {
  let db: TestDb;
  let pool: TestDb['$client'];
  let harness: TelemetryTestHarness;
  let service: BlueprintService;

  beforeAll(async () => {
    // Raw seeding/introspection only (blueprintRowId, seedEntity,
    // selectEntitySpecs below run outside withTenantTransaction, with no
    // app.tenant_id session setting): the owner connection bypasses RLS,
    // task 6.3, design D6 Q1a.
    db = connectAsOwner(databaseUrl());
    await runMigrations(db.$client);
    // The service under test runs through the real tenant_isolation RLS
    // policy, exactly like production.
    pool = connect(databaseUrl()).$client;
    harness = registeredHarness();
    service = createBlueprintService({ pool, authz });
  }, 60_000);

  afterEach(async () => {
    await harness.reset();
  });

  afterAll(async () => {
    await harness.shutdown();
    await endQuietly(pool);
    await endQuietly(db.$client);
  }, 60_000);

  it('Adding an optional property is compatible', async () => {
    const tenantId = randomTenantId();
    const c = ctx(tenantId);
    await service.create(c, blueprintInput('service', { schema: LANGUAGE_ONLY_SCHEMA }));
    const blueprintId = await blueprintRowId(db, tenantId, 'service');

    const seededIdentifiers = ['e0', 'e1', 'e2', 'e3', 'e4'];
    for (const identifier of seededIdentifiers) {
      await seedEntity(db, tenantId, blueprintId, identifier, {
        specProperties: { language: 'go' },
      });
    }
    const before = await selectEntitySpecs(db, tenantId, blueprintId);
    expect(before).toHaveLength(5);

    const updated = await service.update(c, {
      identifier: 'service',
      title: { en: 'service' },
      schema: {
        properties: {
          language: { type: 'string', title: { en: 'Language' } },
          tier: { type: 'string', title: { en: 'Tier' } },
        },
        required: [],
      },
    });

    expect(updated.version).toBe(2);
    expect(Object.keys(updated.schema.properties).sort()).toEqual(['language', 'tier']);

    // "the existing entities are unchanged": the seeded rows are not
    // rewritten by a compatible update.
    const after = await selectEntitySpecs(db, tenantId, blueprintId);
    expect(after).toEqual(before);

    await harness.forceFlush();
    const span = onlySpan(harness.spanExporter, 'catalog.blueprint.compatibility_check');
    expect(span.attributes['tayzu.catalog.blueprint.identifier']).toBe('service');
    expect(span.attributes['tayzu.catalog.compatibility.entities_checked']).toBe(5);
    expect(
      span.attributes['tayzu.catalog.compatibility.violation.count'],
      'no violation.count attribute when the update is compatible',
    ).toBeUndefined();
  });

  it('Colors never change what an entity may hold (047 task 2.3; design D3)', async () => {
    const tenantId = randomTenantId();
    const c = ctx(tenantId);
    const entities = createEntityService({ pool, authz });
    const tier = { type: 'string', title: { en: 'Tier' }, enum: ['low', 'high'] };
    const levels = {
      type: 'array',
      title: { en: 'Levels' },
      items: { type: 'integer', enum: [1, 2] },
    };
    const values = { tier: 'high', levels: [1, 2] };

    // GIVEN a blueprint with entities
    await service.create(
      c,
      blueprintInput('service', { schema: { properties: { tier, levels }, required: ['tier'] } }),
    );
    const blueprintId = await blueprintRowId(db, tenantId, 'service');
    await entities.create(c, {
      blueprint: 'service',
      identifier: 'before',
      title: 'Before',
      spec: { properties: values },
    });
    const before = await selectEntitySpecs(db, tenantId, blueprintId);
    expect(before).toHaveLength(1);

    // WHEN an update only adds `enumColors`
    const colored = {
      tier: { ...tier, enumColors: { high: 'red' } },
      levels: { ...levels, items: { ...levels.items, enumColors: { '1': 'green' } } },
    };
    const updated = await service.update(
      c,
      blueprintInput('service', { schema: { properties: colored, required: ['tier'] } }),
    );

    // THEN it succeeds
    expect(updated.version).toBe(2);
    expect(updated.schema.properties).toEqual(colored);
    expect(await selectEntitySpecs(db, tenantId, blueprintId)).toEqual(before);

    // AND the same entity values stay valid
    for (const identifier of ['before', 'after']) {
      const written = await entities.upsert(c, {
        blueprint: 'service',
        identifier,
        title: 'Written after the colors',
        spec: { properties: values },
        mode: 'replace',
      });
      expect(written.spec.properties).toEqual(values);
    }

    // AND a value outside the enum is still refused
    await expectCatalogErrorCode(
      entities.create(c, {
        blueprint: 'service',
        identifier: 'refused',
        title: 'Refused',
        spec: { properties: { tier: 'medium' } },
      }),
      'CATALOG_VALIDATION_FAILED',
    );
  });

  it('Adding a required property without values is incompatible', async () => {
    const tenantId = randomTenantId();
    const c = ctx(tenantId);
    await service.create(c, blueprintInput('service', { schema: LANGUAGE_ONLY_SCHEMA }));
    const blueprintId = await blueprintRowId(db, tenantId, 'service');
    await seedEntity(db, tenantId, blueprintId, 'e1', { specProperties: { language: 'go' } });
    await seedEntity(db, tenantId, blueprintId, 'e2', { specProperties: { language: 'rust' } });

    const error = await expectCatalogErrorCode(
      service.update(c, {
        identifier: 'service',
        title: { en: 'service' },
        schema: {
          properties: {
            language: { type: 'string', title: { en: 'Language' } },
            tier: { type: 'string', title: { en: 'Tier' } },
          },
          required: ['tier'],
        },
      }),
      'CATALOG_SCHEMA_INCOMPATIBLE',
    );

    const violations = error.details?.['violations'] as
      readonly SchemaIncompatibleViolation[] | undefined;
    expect(violations?.map((violation) => violation.entityIdentifier).sort()).toEqual(['e1', 'e2']);

    // "the blueprint stays at its previous version"
    const stillCurrent = await service.get(c, { identifier: 'service' });
    expect(stillCurrent.version).toBe(1);
    expect(stillCurrent.schema.required).toEqual([]);
    expect(Object.keys(stillCurrent.schema.properties)).toEqual(['language']);

    await harness.forceFlush();
    const span = onlySpan(harness.spanExporter, 'catalog.blueprint.compatibility_check');
    expect(span.attributes['tayzu.catalog.blueprint.identifier']).toBe('service');
    expect(span.attributes['tayzu.catalog.compatibility.entities_checked']).toBe(2);
    expect(span.attributes['tayzu.catalog.compatibility.violation.count']).toBe(2);
  });

  it('Removing a property that has values is incompatible', async () => {
    const tenantId = randomTenantId();
    const c = ctx(tenantId);
    await service.create(c, blueprintInput('service', { schema: LANGUAGE_ONLY_SCHEMA }));
    const blueprintId = await blueprintRowId(db, tenantId, 'service');
    await seedEntity(db, tenantId, blueprintId, 'payments', { specProperties: { language: 'go' } });

    const error = await expectCatalogErrorCode(
      service.update(c, {
        identifier: 'service',
        title: { en: 'service' },
        schema: { properties: {}, required: [] },
      }),
      'CATALOG_SCHEMA_INCOMPATIBLE',
    );

    const violations = error.details?.['violations'] as
      readonly SchemaIncompatibleViolation[] | undefined;
    expect(violations?.map((violation) => violation.entityIdentifier)).toEqual(['payments']);
  });

  it('Stale expected version', async () => {
    const tenantId = randomTenantId();
    const c = ctx(tenantId);
    await service.create(c, blueprintInput('service'));
    await service.update(c, {
      identifier: 'service',
      title: { en: 'service' },
      schema: { properties: {}, required: [] },
    }); // version 2
    const atVersionThree = await service.update(c, {
      identifier: 'service',
      title: { en: 'service' },
      schema: { properties: {}, required: [] },
    }); // version 3
    expect(atVersionThree.version).toBe(3);

    await expectCatalogErrorCode(
      service.update(c, {
        identifier: 'service',
        title: { en: 'service' },
        schema: { properties: {}, required: [] },
        expectedVersion: 2,
      }),
      'CATALOG_VERSION_CONFLICT',
    );
  });

  it('Incompatible entities the caller cannot read are redacted', async () => {
    // GIVEN blueprint `service` has 2 incompatible entities the caller can
    // read and 3 incompatible entities the caller cannot read (task 10.2,
    // design D12)
    const tenantId = randomTenantId();
    const c = ctx(tenantId);
    await service.create(c, blueprintInput('service', { schema: LANGUAGE_ONLY_SCHEMA }));
    const blueprintId = await blueprintRowId(db, tenantId, 'service');
    const visible = ['visible-1', 'visible-2'];
    const hidden = ['hidden-1', 'hidden-2', 'hidden-3'];
    const seeded: { identifier: string; id: string }[] = [];
    for (const identifier of [...visible, ...hidden]) {
      const id = await seedEntity(db, tenantId, blueprintId, identifier, {
        specProperties: { language: 'go' },
      });
      seeded.push({ identifier, id });
    }
    // The compatibility check streams entities `order by id` (random UUIDs), so
    // the readable positions are derived from the rows in id order (Q130).
    // Lowercase hyphenated UUIDs compare as Postgres orders them.
    const inStreamOrder = [...seeded].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const readablePositions = inStreamOrder.flatMap((row, position) =>
      visible.includes(row.identifier) ? [String(position)] : [],
    );
    expect(readablePositions).toHaveLength(visible.length);
    const spy = redactingAuthz(new Set(readablePositions));
    const redacting = createBlueprintService({ pool, authz: spy.client });

    // WHEN the caller updates it with an incompatible schema change
    const error = await expectCatalogErrorCode(
      redacting.update(c, {
        identifier: 'service',
        title: { en: 'service' },
        schema: {
          properties: {
            language: { type: 'string', title: { en: 'Language' } },
            tier: { type: 'string', title: { en: 'Tier' } },
          },
          required: ['tier'],
        },
      }),
      'CATALOG_SCHEMA_INCOMPATIBLE',
    );

    // THEN the 2 readable entities are named and "+3 not visible" is reported
    const violations = error.details?.['violations'] as
      readonly SchemaIncompatibleViolation[] | undefined;
    expect(violations?.map((violation) => violation.entityIdentifier).sort()).toEqual(visible);
    expect(error.details?.['notVisible']).toBe(3);

    // AND no unreadable identifier leaks anywhere in the error
    const serialized = JSON.stringify({
      message: error.message,
      issues: error.issues,
      details: error.details,
    });
    for (const identifier of hidden) {
      expect(serialized).not.toContain(identifier);
    }

    // AND the redaction was one batch check over the offending entities, in this tenant
    expect(spy.batches).toHaveLength(1);
    // Rewritten (Q119, Q130; stricter): the ids are positions and no candidate
    // identifier is in the request.
    expect(spy.batches[0]?.ids).toEqual(inStreamOrder.map((_row, position) => String(position)));
    for (const identifier of [...visible, ...hidden]) {
      expect(JSON.stringify(spy.batches[0])).not.toContain(identifier);
    }
    expect(new Set(spy.batches[0]?.attrTenantIds)).toEqual(new Set([tenantId]));

    // AND the blueprint is unchanged
    expect((await service.get(c, { identifier: 'service' })).version).toBe(1);
  });
});
