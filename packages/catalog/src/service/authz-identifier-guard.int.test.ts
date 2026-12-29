/**
 * Integration test for task 9.2a of openspec/changes/archive/2026-11-30-048-production-hardening (design D10,
 * "Caller identifiers are shape-guarded before the check (Q32)"; spec auth-and-rbac, scenario
 * "A caller-supplied identifier that is not a valid identifier never reaches the decision log").
 *
 * Every test runs through the real catalog services (`createBlueprintService`,
 * `createEntityService`), a real PostgreSQL and the real Cerbos container on localhost:3593
 * with the repo's `policies/`. The Cerbos client is the real one wrapped by a recorder, so
 * every decision still comes from the real engine and policies, and the recorder holds
 * exactly what the engine's decision log would hold.
 *
 * ## Production behavior assumed (design D10)
 *
 * - In `authorize()` of `pipeline.ts` (every declaration, `authorizationWhenMissing` and
 *   `additionalAuthorization` included) and in the entity referrer check of a detaching
 *   delete (`mayUpdateReferrer` in `entities.ts`), a value that does not match its identifier
 *   pattern is replaced with the fixed `_` before the Cerbos call:
 *   - a `catalog_blueprint` resource id and a `blueprintId` attribute against the blueprint
 *     identifier pattern (`^_?[A-Za-z][A-Za-z0-9_-]{0,63}$`);
 *   - a `catalog_entity` resource id and an `ownerTeam` attribute against
 *     `ENTITY_IDENTIFIER_PATTERN` (`^[A-Za-z0-9@_.:/=-]{1,256}$`).
 * - The fixed ids (`_`, the redaction positions) and the masked `_user` placeholder pass as
 *   today, and so does every valid identifier (an email-shaped entity identifier included:
 *   the residual D10 accepts).
 * - A `_` blueprint or team matches no grant, so the check fails closed; no answer, no error
 *   code and no error ordering changes. The expected codes below are the ones each operation
 *   answers today for the same input.
 */
import { createCerbosClient, RESOURCE_KINDS, type CerbosClient } from '@tayzu/authz';
import { runMigrations } from '@tayzu/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  randomTenantId,
} from './__fixtures__/blueprint-test-helpers.js';
import { blueprintInput, entityInput } from './__fixtures__/entity-a-test-helpers.js';
import { USER_ENTITY_IDENTIFIER_PLACEHOLDER } from '../telemetry/contract.js';
import { createBlueprintService } from './blueprints.js';
import { createEntityService } from './entities.js';
import {
  defineCatalogOperation,
  guardCheckResource,
  type AuthorizationDeclaration,
} from './pipeline.js';
import { bootstrapSystemBlueprints } from './system-blueprints.js';

const CERBOS_ADDRESS = 'localhost:3593';
const PLACEHOLDER = '_';

interface RecordedCheck {
  readonly kind: string;
  readonly id: string;
  readonly actions: readonly string[];
  readonly attr: Readonly<Record<string, unknown>>;
}

interface RecordedRequest {
  readonly principalId: string;
  readonly principalAttr: Readonly<Record<string, unknown>>;
  readonly resources: readonly RecordedCheck[];
}

interface CheckRequestShape {
  readonly principal: { readonly id: string; readonly attr?: Record<string, unknown> };
  readonly resources: readonly {
    readonly resource: { kind: string; id: string; attr?: Record<string, unknown> };
    readonly actions: readonly string[];
  }[];
}

/** Wraps the real client: records every `checkResources` request it forwards (a decision log). */
function recordingAuthz(real: CerbosClient, recorded: RecordedRequest[]): CerbosClient {
  return new Proxy(real, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      if (prop === 'checkResources') {
        return (request: CheckRequestShape) => {
          recorded.push({
            principalId: request.principal.id,
            principalAttr: { ...request.principal.attr },
            resources: request.resources.map((entry) => ({
              kind: entry.resource.kind,
              id: entry.resource.id,
              actions: [...entry.actions],
              attr: { ...entry.resource.attr },
            })),
          });
          return method.call(target, request);
        };
      }
      return method.bind(target);
    },
  });
}

type Principal = {
  roles: string[];
  teams?: string[];
  moderatedBlueprints?: string[];
};

const ADMIN: Principal = { roles: ['admin'] };

function ctx(tenantId: string, actorId: string, principal: Principal): Record<string, unknown> {
  return { tenantId, actor: { type: 'user', id: actorId }, principal };
}

/** `'ok'` on success, otherwise the thrown value's `code` (whatever its class). */
async function outcome(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => 'ok',
    (error: unknown) => (error as { code?: unknown }).code ?? error,
  );
}

interface HostileValue {
  readonly name: string;
  readonly value: string;
  /** A substring of `value` that must never reach Cerbos. */
  readonly marker: string;
}

/** Hostile entity identifiers and owner teams: invalid for `ENTITY_IDENTIFIER_PATTERN`. */
const HOSTILE_ENTITY_VALUES: readonly HostileValue[] = [
  { name: 'a marker', value: 'q32-entity-marker <x>!', marker: 'q32-entity-marker' },
  { name: 'a newline', value: 'payments\nq32-newline-marker', marker: 'q32-newline-marker' },
  {
    name: 'an over-long string',
    value: `q32-overlong-marker-${'a'.repeat(300)}`,
    marker: 'q32-overlong-marker',
  },
];

/** Hostile blueprint identifiers: invalid for the blueprint identifier pattern. */
const HOSTILE_BLUEPRINT_VALUES: readonly HostileValue[] = [
  { name: 'a marker', value: 'q32-blueprint-marker <x>!', marker: 'q32-blueprint-marker' },
  { name: 'a newline', value: 'service\nq32-newline-marker', marker: 'q32-newline-marker' },
  {
    // Every character is allowed; only the length (80 > 64) makes it invalid.
    name: 'an over-long string',
    value: `q32-overlong-marker-${'a'.repeat(60)}`,
    marker: 'q32-overlong-marker',
  },
];

describe('A caller-supplied identifier that is not a valid identifier never reaches the decision log (task 9.2a, D10, Q32)', () => {
  const url = databaseUrl();
  const pool = connect(url).$client;
  const ownerDb = connectAsOwner(url);
  const recorded: RecordedRequest[] = [];
  const real = createCerbosClient({ address: CERBOS_ADDRESS, tls: false });
  const authz = recordingAuthz(real, recorded);
  const blueprints = createBlueprintService({ pool, authz });
  const entities = createEntityService({ pool, authz });
  // Seeding goes through the real client, so the recorder holds only the operation under test.
  const seedBlueprints = createBlueprintService({ pool, authz: real });
  const seedEntities = createEntityService({ pool, authz: real });

  beforeAll(async () => {
    await runMigrations(ownerDb.$client);
  }, 60_000);

  afterAll(async () => {
    real.close();
    await endQuietly(pool);
    await endQuietly(ownerDb.$client);
  });

  beforeEach(() => {
    recorded.splice(0);
  });

  /**
   * A tenant with the system blueprints, teams `platform` and `rogue`, blueprint `service`
   * (relation `ownerTeam` -> `_team`), blueprint `deployment` (relations `ownerTeam` -> `_team`
   * and `runsOn` -> `service`) and entity `service/payments` owned by `platform`, created by
   * `admin-1`.
   */
  async function newTenant(): Promise<string> {
    const tenantId = randomTenantId();
    await bootstrapSystemBlueprints({ pool, authz: real }, tenantId);
    const system = {
      tenantId,
      actor: { type: 'system', id: 'authz-guard-seed' },
      principal: ADMIN,
    };
    for (const team of ['platform', 'rogue']) {
      await seedEntities.create(system, { blueprint: '_team', identifier: team, title: team });
    }
    const admin = ctx(tenantId, 'admin-1', ADMIN);
    await seedBlueprints.create(
      admin,
      blueprintInput('service', {
        relations: { ownerTeam: { title: { en: 'Owner team' }, target: '_team' } },
      }),
    );
    await seedBlueprints.create(
      admin,
      blueprintInput('deployment', {
        relations: {
          ownerTeam: { title: { en: 'Owner team' }, target: '_team' },
          runsOn: { title: { en: 'Runs on' }, target: 'service' },
        },
      }),
    );
    await seedEntities.create(
      admin,
      entityInput('service', 'payments', {
        spec: { properties: {}, relations: { ownerTeam: 'platform' } },
      }),
    );
    return tenantId;
  }

  /** Runs `operation` against a cleared recorder and returns its answer and what Cerbos received. */
  async function act(
    operation: () => Promise<unknown>,
  ): Promise<{ answer: unknown; requests: RecordedRequest[]; checks: RecordedCheck[] }> {
    recorded.splice(0);
    const answer = await outcome(operation());
    const requests = [...recorded];
    return { answer, requests, checks: requests.flatMap((request) => request.resources) };
  }

  function ofKind(checks: readonly RecordedCheck[], kind: string): RecordedCheck[] {
    return checks.filter((check) => check.kind === kind);
  }

  function expectMarkerAbsent(requests: readonly RecordedRequest[], marker: string): void {
    expect(JSON.stringify(requests)).not.toContain(marker);
  }

  describe('a hostile blueprint `identifier` reaches Cerbos as `_` on every blueprint operation', () => {
    for (const hostile of HOSTILE_BLUEPRINT_VALUES) {
      const operations = [
        {
          name: 'blueprint.create',
          action: 'create',
          code: 'CATALOG_VALIDATION_FAILED',
          run: (c: Record<string, unknown>) => blueprints.create(c, blueprintInput(hostile.value)),
        },
        {
          name: 'blueprint.get',
          action: 'view',
          code: 'CATALOG_NOT_FOUND',
          run: (c: Record<string, unknown>) => blueprints.get(c, { identifier: hostile.value }),
        },
        {
          name: 'blueprint.update',
          action: 'update',
          code: 'CATALOG_VALIDATION_FAILED',
          run: (c: Record<string, unknown>) => blueprints.update(c, blueprintInput(hostile.value)),
        },
        {
          name: 'blueprint.delete',
          action: 'delete',
          code: 'CATALOG_NOT_FOUND',
          run: (c: Record<string, unknown>) => blueprints.delete(c, { identifier: hostile.value }),
        },
      ] as const;

      for (const operation of operations) {
        it(`${operation.name} with ${hostile.name}: the resource id is \`_\`, the marker is absent and the answer is ${operation.code}`, async () => {
          // GIVEN a catalog request whose blueprint identifier holds a marker that is not a valid identifier
          const tenantId = await newTenant();

          // WHEN the request is authorized
          const { answer, requests, checks } = await act(() =>
            operation.run(ctx(tenantId, 'admin-1', ADMIN)),
          );

          // THEN the authorization engine receives the fixed placeholder in its place
          const blueprintChecks = ofKind(checks, 'catalog_blueprint');
          expect(blueprintChecks).toHaveLength(1);
          expect(blueprintChecks[0]?.id).toBe(PLACEHOLDER);
          expect(blueprintChecks[0]?.actions).toEqual([operation.action]);
          // AND the marker appears in no resource id and no attribute sent to it
          expectMarkerAbsent(requests, hostile.marker);
          // AND the answer is the same as without the placeholder
          expect(answer).toBe(operation.code);
        });
      }
    }
  });

  /** Every entity operation that authorizes through `authorize()` with an input `blueprint` and `identifier`. */
  function entityOperations(blueprint: string, identifier: string) {
    return [
      {
        name: 'entity.create',
        run: (c: Record<string, unknown>) => entities.create(c, entityInput(blueprint, identifier)),
      },
      {
        name: 'entity.upsert',
        run: (c: Record<string, unknown>) =>
          entities.upsert(c, entityInput(blueprint, identifier, { mode: 'merge' })),
      },
      {
        name: 'entity.status.write',
        run: (c: Record<string, unknown>) =>
          entities.writeStatus(c, {
            blueprint,
            identifier,
            observedGeneration: 1,
            source: 'ci',
          }),
      },
      {
        name: 'entity.get',
        run: (c: Record<string, unknown>) => entities.get(c, { blueprint, identifier }),
      },
      {
        name: 'entity.delete',
        run: (c: Record<string, unknown>) => entities.delete(c, { blueprint, identifier }),
      },
      {
        name: 'entity.related.list',
        run: (c: Record<string, unknown>) =>
          entities.listRelated(c, { blueprint, identifier, direction: 'forward' }),
      },
    ] as const;
  }

  /** Today's answer of each entity operation, for an admin, to a hostile `identifier` on `service`. */
  const HOSTILE_IDENTIFIER_CODES: Readonly<Record<string, string>> = {
    'entity.create': 'CATALOG_VALIDATION_FAILED',
    'entity.upsert': 'CATALOG_VALIDATION_FAILED',
    'entity.status.write': 'CATALOG_VALIDATION_FAILED',
    'entity.get': 'CATALOG_NOT_FOUND',
    'entity.delete': 'CATALOG_NOT_FOUND',
    'entity.related.list': 'CATALOG_NOT_FOUND',
  };

  /** Today's answer of each entity operation, for an admin, to a hostile `blueprint` with identifier `payments`. */
  const HOSTILE_BLUEPRINT_CODES: Readonly<Record<string, string>> = {
    'entity.create': 'CATALOG_NOT_FOUND',
    'entity.upsert': 'CATALOG_NOT_FOUND',
    'entity.status.write': 'CATALOG_NOT_FOUND',
    'entity.get': 'CATALOG_NOT_FOUND',
    'entity.delete': 'CATALOG_NOT_FOUND',
    'entity.related.list': 'CATALOG_NOT_FOUND',
  };

  describe('a hostile entity `identifier` reaches Cerbos as `_` on every entity operation', () => {
    for (const hostile of HOSTILE_ENTITY_VALUES) {
      for (const operation of entityOperations('service', hostile.value)) {
        const code = HOSTILE_IDENTIFIER_CODES[operation.name];
        it(`${operation.name} with ${hostile.name}: the resource id is \`_\`, the blueprint passes unchanged and the answer is ${String(code)}`, async () => {
          // GIVEN a catalog request whose entity identifier holds a marker that is not a valid identifier
          const tenantId = await newTenant();

          // WHEN the request is authorized
          const { answer, requests, checks } = await act(() =>
            operation.run(ctx(tenantId, 'admin-1', ADMIN)),
          );

          // THEN the authorization engine receives the fixed placeholder in its place
          const entityChecks = ofKind(checks, 'catalog_entity');
          expect(entityChecks.length).toBeGreaterThan(0);
          for (const check of entityChecks) {
            expect(check.id).toBe(PLACEHOLDER);
            // AND a valid blueprint passes unchanged
            expect(check.attr['blueprintId']).toBe('service');
          }
          // AND the marker appears in no resource id and no attribute sent to it
          expectMarkerAbsent(requests, hostile.marker);
          // AND the answer is the same as without the placeholder
          expect(answer).toBe(code);
        });
      }
    }
  });

  describe('a hostile `blueprint` reaches Cerbos as `_` on every entity operation', () => {
    for (const hostile of HOSTILE_BLUEPRINT_VALUES) {
      for (const operation of entityOperations(hostile.value, 'payments')) {
        const code = HOSTILE_BLUEPRINT_CODES[operation.name];
        it(`${operation.name} with ${hostile.name}: \`blueprintId\` is \`_\`, the identifier passes unchanged and the answer is ${String(code)}`, async () => {
          // GIVEN a catalog request whose blueprint holds a marker that is not a valid identifier
          const tenantId = await newTenant();

          // WHEN the request is authorized
          const { answer, requests, checks } = await act(() =>
            operation.run(ctx(tenantId, 'admin-1', ADMIN)),
          );

          // THEN the authorization engine receives the fixed placeholder in its place
          const entityChecks = ofKind(checks, 'catalog_entity');
          expect(entityChecks.length).toBeGreaterThan(0);
          for (const check of entityChecks) {
            expect(check.attr['blueprintId']).toBe(PLACEHOLDER);
            // AND a valid identifier passes unchanged
            expect(check.id).toBe('payments');
          }
          // AND the marker appears in no resource id and no attribute sent to it
          expectMarkerAbsent(requests, hostile.marker);
          // AND the answer is the same as without the placeholder
          expect(answer).toBe(code);
        });
      }
    }
  });

  describe('a hostile `spec.relations.ownerTeam` reaches Cerbos as `_` on create and upsert', () => {
    for (const hostile of HOSTILE_ENTITY_VALUES) {
      const spec = { properties: {}, relations: { ownerTeam: hostile.value } };

      it(`entity.create with ${hostile.name}: \`ownerTeam\` is \`_\` and the answer is CATALOG_REFERENCE_VIOLATION`, async () => {
        const tenantId = await newTenant();

        const { answer, requests, checks } = await act(() =>
          entities.create(
            ctx(tenantId, 'admin-1', ADMIN),
            entityInput('service', 'orders', { spec }),
          ),
        );

        const entityChecks = ofKind(checks, 'catalog_entity');
        expect(
          entityChecks.map((check) => [check.actions, check.id, check.attr['ownerTeam']]),
        ).toEqual([[['create'], 'orders', PLACEHOLDER]]);
        expectMarkerAbsent(requests, hostile.marker);
        expect(answer).toBe('CATALOG_REFERENCE_VIOLATION');
      });

      it(`entity.upsert of a missing entity with ${hostile.name}: \`ownerTeam\` is \`_\` and the answer is CATALOG_REFERENCE_VIOLATION`, async () => {
        const tenantId = await newTenant();

        const { answer, requests, checks } = await act(() =>
          entities.upsert(
            ctx(tenantId, 'admin-1', ADMIN),
            entityInput('service', 'orders', { mode: 'merge', spec }),
          ),
        );

        const entityChecks = ofKind(checks, 'catalog_entity');
        expect(
          entityChecks.map((check) => [check.actions, check.id, check.attr['ownerTeam']]),
        ).toEqual([[['create'], 'orders', PLACEHOLDER]]);
        expectMarkerAbsent(requests, hostile.marker);
        expect(answer).toBe('CATALOG_REFERENCE_VIOLATION');
      });

      it(`entity.upsert of an owned entity with ${hostile.name}: the stored team passes unchanged, the handover check gets \`_\` and the answer is CATALOG_REFERENCE_VIOLATION`, async () => {
        const tenantId = await newTenant();

        const { answer, requests, checks } = await act(() =>
          entities.upsert(
            ctx(tenantId, 'admin-1', ADMIN),
            entityInput('service', 'payments', { mode: 'merge', spec }),
          ),
        );

        const entityChecks = ofKind(checks, 'catalog_entity');
        expect(
          entityChecks.map((check) => [check.actions, check.id, check.attr['ownerTeam']]),
        ).toEqual([
          [['update'], 'payments', 'platform'],
          [['create'], 'payments', PLACEHOLDER],
        ]);
        expectMarkerAbsent(requests, hostile.marker);
        expect(answer).toBe('CATALOG_REFERENCE_VIOLATION');
      });
    }
  });

  describe('a `_` blueprint or team is denied (fail closed), with the same answer', () => {
    it('a member of `platform` creating an entity with a hostile ownerTeam is denied with AUTH_FORBIDDEN, and Cerbos saw `_`', async () => {
      const tenantId = await newTenant();
      const member = ctx(tenantId, 'member-1', { roles: ['member'], teams: ['platform'] });
      const hostile = HOSTILE_ENTITY_VALUES[0];
      if (hostile === undefined) throw new Error('unreachable: no hostile values');

      const denied = await act(() =>
        entities.create(
          member,
          entityInput('service', 'orders', {
            spec: { properties: {}, relations: { ownerTeam: hostile.value } },
          }),
        ),
      );
      expect(
        ofKind(denied.checks, 'catalog_entity').map((check) => check.attr['ownerTeam']),
      ).toEqual([PLACEHOLDER]);
      expectMarkerAbsent(denied.requests, hostile.marker);
      expect(denied.answer).toBe('AUTH_FORBIDDEN');

      // Control: the same principal naming its own team is allowed, so the deny comes from the team value.
      const allowed = await act(() =>
        entities.create(
          member,
          entityInput('service', 'orders', {
            spec: { properties: {}, relations: { ownerTeam: 'platform' } },
          }),
        ),
      );
      expect(
        ofKind(allowed.checks, 'catalog_entity').map((check) => check.attr['ownerTeam']),
      ).toEqual(['platform']);
      expect(allowed.answer).toBe('ok');
    });

    it('a member of `platform` handing its entity to a hostile ownerTeam is denied with AUTH_FORBIDDEN, and Cerbos saw `_`', async () => {
      const tenantId = await newTenant();
      const member = ctx(tenantId, 'member-1', { roles: ['member'], teams: ['platform'] });
      const hostile = HOSTILE_ENTITY_VALUES[1];
      if (hostile === undefined) throw new Error('unreachable: no hostile values');

      const { answer, requests, checks } = await act(() =>
        entities.upsert(
          member,
          entityInput('service', 'payments', {
            mode: 'merge',
            spec: { properties: {}, relations: { ownerTeam: hostile.value } },
          }),
        ),
      );
      expect(
        ofKind(checks, 'catalog_entity').map((check) => [check.actions, check.attr['ownerTeam']]),
      ).toEqual([
        [['update'], 'platform'],
        [['create'], PLACEHOLDER],
      ]);
      expectMarkerAbsent(requests, hostile.marker);
      expect(answer).toBe('AUTH_FORBIDDEN');
    });

    it('a moderator of `service` deleting through a hostile blueprint is denied with AUTH_FORBIDDEN, and Cerbos saw `_`', async () => {
      const tenantId = await newTenant();
      const moderator = ctx(tenantId, 'moderator-1', {
        roles: ['member'],
        moderatedBlueprints: ['service'],
      });
      const hostile = HOSTILE_BLUEPRINT_VALUES[0];
      if (hostile === undefined) throw new Error('unreachable: no hostile values');

      const denied = await act(() =>
        entities.delete(moderator, { blueprint: hostile.value, identifier: 'payments' }),
      );
      expect(
        ofKind(denied.checks, 'catalog_entity').map((check) => check.attr['blueprintId']),
      ).toEqual([PLACEHOLDER]);
      expectMarkerAbsent(denied.requests, hostile.marker);
      expect(denied.answer).toBe('AUTH_FORBIDDEN');

      // Control: the same moderator through the real blueprint deletes another actor's entity.
      const allowed = await act(() =>
        entities.delete(moderator, { blueprint: 'service', identifier: 'payments' }),
      );
      expect(
        ofKind(allowed.checks, 'catalog_entity').map((check) => check.attr['blueprintId']),
      ).toEqual(['service']);
      expect(allowed.answer).toBe('ok');
    });
  });

  describe('valid identifiers, the fixed ids and the masked `_user` placeholder pass unchanged', () => {
    it('a valid blueprint identifier, a reserved `_` blueprint and the fixed list id `_` pass unchanged', async () => {
      const tenantId = await newTenant();
      const admin = ctx(tenantId, 'admin-1', ADMIN);

      const got = await act(() => blueprints.get(admin, { identifier: 'service' }));
      expect(ofKind(got.checks, 'catalog_blueprint').map((check) => check.id)).toEqual(['service']);
      expect(got.answer).toBe('ok');

      const reserved = await act(() => blueprints.get(admin, { identifier: '_team' }));
      expect(ofKind(reserved.checks, 'catalog_blueprint').map((check) => check.id)).toEqual([
        '_team',
      ]);
      expect(reserved.answer).toBe('ok');

      const longest = `b${'x'.repeat(63)}`;
      const boundary = await act(() => blueprints.get(admin, { identifier: longest }));
      expect(ofKind(boundary.checks, 'catalog_blueprint').map((check) => check.id)).toEqual([
        longest,
      ]);
      expect(boundary.answer).toBe('CATALOG_NOT_FOUND');

      const listed = await act(() => blueprints.list(admin, {}));
      expect(ofKind(listed.checks, 'catalog_blueprint').map((check) => check.id)).toEqual([
        PLACEHOLDER,
      ]);
      expect(listed.answer).toBe('ok');
    });

    it('a valid entity identifier, its blueprint and its stored owner team pass unchanged', async () => {
      const tenantId = await newTenant();
      const admin = ctx(tenantId, 'admin-1', ADMIN);

      const got = await act(() =>
        entities.get(admin, { blueprint: 'service', identifier: 'payments' }),
      );
      expect(
        ofKind(got.checks, 'catalog_entity').map((check) => [
          check.id,
          check.attr['blueprintId'],
          check.attr['ownerTeam'],
        ]),
      ).toEqual([['payments', 'service', 'platform']]);
      expect(got.answer).toBe('ok');
    });

    it('an email-shaped and a 256-character entity identifier pass unchanged (the D10 residual)', async () => {
      const tenantId = await newTenant();
      const admin = ctx(tenantId, 'admin-1', ADMIN);

      const email = await act(() =>
        entities.create(
          admin,
          entityInput('service', 'ops@example.com', {
            spec: { properties: {}, relations: { ownerTeam: 'rogue' } },
          }),
        ),
      );
      expect(
        ofKind(email.checks, 'catalog_entity').map((check) => [check.id, check.attr['ownerTeam']]),
      ).toEqual([['ops@example.com', 'rogue']]);
      expect(email.answer).toBe('ok');

      const longest = `e${'x'.repeat(255)}`;
      const boundary = await act(() =>
        entities.get(admin, { blueprint: 'service', identifier: longest }),
      );
      expect(ofKind(boundary.checks, 'catalog_entity').map((check) => check.id)).toEqual([longest]);
      expect(boundary.answer).toBe('CATALOG_NOT_FOUND');
    });

    it('a `_user` entity keeps the masked placeholder, for a valid and for a hostile identifier', async () => {
      const tenantId = await newTenant();
      const admin = ctx(tenantId, 'admin-1', ADMIN);

      for (const identifier of ['someone@example.test', 'q32-user-marker <x>!']) {
        const got = await act(() => entities.get(admin, { blueprint: '_user', identifier }));
        expect(
          ofKind(got.checks, 'catalog_entity').map((check) => [
            check.id,
            check.attr['blueprintId'],
          ]),
        ).toEqual([[USER_ENTITY_IDENTIFIER_PLACEHOLDER, '_user']]);
        expectMarkerAbsent(got.requests, 'q32-user-marker');
        expect(got.answer).toBe('CATALOG_NOT_FOUND');
      }
    });

    it('the redaction positions of a blocked delete pass unchanged', async () => {
      const tenantId = await newTenant();
      const admin = ctx(tenantId, 'admin-1', ADMIN);
      await seedEntities.create(
        admin,
        entityInput('deployment', 'consumer', {
          spec: { properties: {}, relations: { runsOn: 'payments' } },
        }),
      );

      const blocked = await act(() =>
        entities.delete(admin, { blueprint: 'service', identifier: 'payments' }),
      );
      const views = ofKind(blocked.checks, 'catalog_entity').filter((check) =>
        check.actions.includes('view'),
      );
      expect(views.map((check) => check.id)).toEqual(['0']);
      expect(blocked.answer).toBe('CATALOG_REFERENCE_VIOLATION');
    });
  });

  describe('the entity referrer check of a detaching delete', () => {
    /** Adds `deployment/consumer` (owner `rogue`, `runsOn` -> `payments`), then optionally renames its stored identifiers to hostile values. */
    async function seedReferrer(
      tenantId: string,
      planted?: { readonly entity: string; readonly blueprint: string; readonly team: string },
    ): Promise<void> {
      await seedEntities.create(
        ctx(tenantId, 'admin-1', ADMIN),
        entityInput('deployment', 'consumer', {
          spec: { properties: {}, relations: { runsOn: 'payments', ownerTeam: 'rogue' } },
        }),
      );
      if (planted === undefined) return;
      // Values that validation would never store: planted directly, so only the guard stands
      // between them and the engine.
      const client = ownerDb.$client;
      await client.query(
        'update catalog_entity set identifier = $3 where tenant_id = $1 and identifier = $2',
        [tenantId, 'consumer', planted.entity],
      );
      await client.query(
        'update catalog_entity set identifier = $3 where tenant_id = $1 and identifier = $2',
        [tenantId, 'rogue', planted.team],
      );
      await client.query(
        'update catalog_blueprint set identifier = $3 where tenant_id = $1 and identifier = $2',
        [tenantId, 'deployment', planted.blueprint],
      );
    }

    const PLANTED = {
      entity: 'q32-referrer-marker <x>!',
      blueprint: 'q32-referrer-blueprint-marker <x>!',
      team: 'q32-referrer-team-marker\nrogue',
    } as const;

    function referrerChecks(checks: readonly RecordedCheck[]): RecordedCheck[] {
      return ofKind(checks, 'catalog_entity').filter(
        (check) => check.actions.includes('update') && check.id !== 'payments',
      );
    }

    it('valid stored referrer values pass unchanged', async () => {
      const tenantId = await newTenant();
      await seedReferrer(tenantId);

      const { answer, checks } = await act(() =>
        entities.delete(ctx(tenantId, 'admin-1', ADMIN), {
          blueprint: 'service',
          identifier: 'payments',
          detachReferences: true,
        }),
      );

      expect(
        referrerChecks(checks).map((check) => [
          check.id,
          check.attr['blueprintId'],
          check.attr['ownerTeam'],
        ]),
      ).toEqual([['consumer', 'deployment', 'rogue']]);
      expect(answer).toBe('ok');
    });

    it('invalid stored referrer identifier, blueprint and owner team reach Cerbos as `_`, with the same answer', async () => {
      const tenantId = await newTenant();
      await seedReferrer(tenantId, PLANTED);

      const { answer, requests, checks } = await act(() =>
        entities.delete(ctx(tenantId, 'admin-1', ADMIN), {
          blueprint: 'service',
          identifier: 'payments',
          detachReferences: true,
        }),
      );

      expect(
        referrerChecks(checks).map((check) => [
          check.id,
          check.attr['blueprintId'],
          check.attr['ownerTeam'],
        ]),
      ).toEqual([[PLACEHOLDER, PLACEHOLDER, PLACEHOLDER]]);
      for (const marker of [
        'q32-referrer-marker',
        'q32-referrer-blueprint-marker',
        'q32-referrer-team-marker',
      ]) {
        expectMarkerAbsent(requests, marker);
      }
      expect(answer).toBe('ok');
    });

    it('a `_` referrer team fails closed for a moderator of the target blueprint: CATALOG_REFERENCE_VIOLATION, as today', async () => {
      const tenantId = await newTenant();
      await seedReferrer(tenantId, PLANTED);
      const moderator = ctx(tenantId, 'moderator-1', {
        roles: ['member'],
        teams: ['platform'],
        moderatedBlueprints: ['service'],
      });

      const { answer, checks } = await act(() =>
        entities.delete(moderator, {
          blueprint: 'service',
          identifier: 'payments',
          detachReferences: true,
        }),
      );

      expect(
        referrerChecks(checks).map((check) => [
          check.id,
          check.attr['blueprintId'],
          check.attr['ownerTeam'],
        ]),
      ).toEqual([[PLACEHOLDER, PLACEHOLDER, PLACEHOLDER]]);
      expect(answer).toBe('CATALOG_REFERENCE_VIOLATION');
    });
  });
});

/**
 * `047-catalog-ui-customization` task 5.5 (design D7, "Closed lists"): "The guard that keeps raw
 * caller text out of the Cerbos decision log covers each new kind: a blueprint identifier for a
 * layout, a UUID for a view, a literal for the appearance." The operations do not exist yet, so
 * these tests call the pure guard that `authorize()` applies to every check.
 */
describe('the guard covers the layout, the saved view and the appearance (047 task 5.5, D7)', () => {
  const VIEW_ID = '3f2b8c1e-5d47-4a9b-8e60-1c2d3e4f5a6b';

  it('blueprint_layout: a blueprint identifier passes, anything else becomes `_`', () => {
    const guardedId = (id: string): string =>
      guardCheckResource(RESOURCE_KINDS.blueprintLayout, id, undefined).id;

    for (const id of ['service', '_user', '_team', PLACEHOLDER]) {
      expect(guardedId(id)).toBe(id);
    }
    for (const { name, value } of HOSTILE_BLUEPRINT_VALUES) {
      expect(guardedId(value), name).toBe(PLACEHOLDER);
    }
    // Valid as an entity identifier, not as a blueprint one.
    expect(guardedId('person@example.com')).toBe(PLACEHOLDER);
  });

  it('saved_view: a UUID and the fixed `_` of `list` and `create` pass, anything else becomes `_`', () => {
    const guardedId = (id: string): string =>
      guardCheckResource(RESOURCE_KINDS.savedView, id, undefined).id;

    expect(guardedId(VIEW_ID)).toBe(VIEW_ID);
    expect(guardedId(PLACEHOLDER)).toBe(PLACEHOLDER);
    for (const id of [
      'my-view',
      'person@example.com',
      `${VIEW_ID} q32-view-marker`,
      `q32-view-marker ${VIEW_ID}`,
      `${VIEW_ID}\n`,
      VIEW_ID.slice(0, -1),
      VIEW_ID.replace('3', 'g'),
      '',
    ]) {
      expect(guardedId(id), JSON.stringify(id)).toBe(PLACEHOLDER);
    }
  });

  it('team: an entity identifier passes, anything else becomes `_` (053 design D2)', () => {
    const guardedId = (id: string): string =>
      guardCheckResource(RESOURCE_KINDS.team, id, undefined).id;

    for (const id of ['payments', 'platform/core', PLACEHOLDER]) {
      expect(guardedId(id)).toBe(id);
    }
    for (const { name, value } of HOSTILE_ENTITY_VALUES) {
      expect(guardedId(value), name).toBe(PLACEHOLDER);
    }
  });

  it('scorecard: its own identifier passes, anything else becomes `_` (012 design D1, D6)', () => {
    const guarded = (id: string) =>
      guardCheckResource(RESOURCE_KINDS.scorecard, id, { blueprintId: `${id} <x>` });

    for (const id of ['readiness', '7', 'A.b:c=d@e_f-g', 'x'.repeat(100), PLACEHOLDER]) {
      expect(guarded(id).id).toBe(id);
    }
    for (const id of ['', '.a', '_a', 'a b', 'a/b', 'a\n', 'x'.repeat(101)]) {
      expect(guarded(id).id, JSON.stringify(id)).toBe(PLACEHOLDER);
      expect(guarded(id).attributes['blueprintId']).toBe(PLACEHOLDER);
    }
  });

  it('scorecard_group: its own identifier passes, anything else becomes `_` (013 design D4, D6)', () => {
    const guardedId = (id: string): string =>
      guardCheckResource(RESOURCE_KINDS.scorecardGroup, id, undefined).id;

    for (const id of ['readiness', '7', 'A_b-c', 'x'.repeat(35), PLACEHOLDER]) {
      expect(guardedId(id)).toBe(id);
    }
    for (const id of ['', '_a', '-a', 'a.b', 'a b', 'a/b', 'a\n', 'x'.repeat(36)]) {
      expect(guardedId(id), JSON.stringify(id)).toBe(PLACEHOLDER);
    }
  });

  it('scorecard_exception: only a UUID passes, anything else becomes `_`, and its attributes are guarded (057 design D5)', () => {
    const guarded = (id: string) =>
      guardCheckResource(RESOURCE_KINDS.scorecardException, id, {
        blueprintId: 'q32 <x>!',
        isAsker: false,
        deciderType: 'user',
      });

    for (const id of [VIEW_ID, PLACEHOLDER]) expect(guarded(id).id).toBe(id);
    for (const id of ['', 'readiness', `${VIEW_ID}\n`, VIEW_ID.slice(0, -1), `x${VIEW_ID}`]) {
      expect(guarded(id).id, JSON.stringify(id)).toBe(PLACEHOLDER);
    }
    expect({ ...guarded(VIEW_ID).attributes }).toEqual({
      blueprintId: PLACEHOLDER,
      isAsker: false,
      deciderType: 'user',
    });
  });

  it('organization_appearance: only the literal `appearance` passes, anything else becomes `_`', () => {
    const guardedId = (id: string): string =>
      guardCheckResource(RESOURCE_KINDS.organizationAppearance, id, undefined).id;

    expect(guardedId('appearance')).toBe('appearance');
    for (const id of [
      'Appearance',
      'appearance2',
      'my-appearance',
      'appearance\n',
      'service',
      '',
    ]) {
      expect(guardedId(id), JSON.stringify(id)).toBe(PLACEHOLDER);
    }
  });

  it('`visibility` passes only as `shared` or `personal`; `viewOwnerId` passes unchanged and `blueprintId` stays guarded', () => {
    const guardedAttributes = (
      attributes: Readonly<Record<string, string | number | boolean>>,
    ): Record<string, unknown> => ({
      ...guardCheckResource(RESOURCE_KINDS.savedView, VIEW_ID, attributes).attributes,
    });

    for (const visibility of ['shared', 'personal']) {
      for (const viewOwnerId of ['kX9pQ2mZ7rT4vB1nC8sD5fG3hJ6kL0wY', `svc-${VIEW_ID}`]) {
        const attributes = { blueprintId: 'service', visibility, viewOwnerId };
        expect(guardedAttributes(attributes)).toEqual(attributes);
      }
    }
    for (const visibility of ['Shared', 'shared ', 'shared\n', 'public', 'not-shared', '', true]) {
      expect(
        guardedAttributes({ blueprintId: 'q32 <x>!', visibility, viewOwnerId: 'user-1' }),
        JSON.stringify(visibility),
      ).toEqual({
        blueprintId: PLACEHOLDER,
        visibility: PLACEHOLDER,
        viewOwnerId: 'user-1',
      });
    }
  });
});

/** 006 task 2.6 (design D6, D11): the kinds of the workflows, and attributes that are lists. */
describe('the guard covers the workflows, their runs and their secrets (006 task 2.6)', () => {
  const RUN_ID = '3f2b8c1e-5d47-4a9b-8e60-1c2d3e4f5a6b';

  it.each([
    {
      kind: 'workflow',
      valid: ['deploy-service', 'Deploy_1', 'a', 'a'.repeat(64), PLACEHOLDER],
      invalid: ['_deploy', '1deploy', 'a'.repeat(65), 'deploy\n', 'a b', 'ana@example.com', ''],
    },
    {
      kind: 'workflow_run',
      valid: [RUN_ID, PLACEHOLDER],
      invalid: ['deploy-service', `${RUN_ID}\n`, `deploy:${RUN_ID}`, RUN_ID.slice(0, -1), ''],
    },
    {
      kind: 'workflow_secret',
      valid: ['secrets', PLACEHOLDER],
      invalid: ['deploy-token', 'URL_KEY', 'Secrets', 'secrets2', 'secrets\n', ''],
    },
    // 055 design D2: the id of the node that waits, and `_` for `list`.
    {
      kind: 'workflow_input',
      valid: [RUN_ID, PLACEHOLDER],
      invalid: ['approve', `${RUN_ID}\n`, `approve:${RUN_ID}`, RUN_ID.slice(0, -1), ''],
    },
  ] as const)('$kind: any other id becomes `_`', ({ kind, valid, invalid }) => {
    const guardedId = (id: string): string => guardCheckResource(kind, id, undefined).id;

    for (const id of valid) expect(guardedId(id)).toBe(id);
    for (const id of invalid) expect(guardedId(id), JSON.stringify(id)).toBe(PLACEHOLDER);
  });

  it('a list is copied as it is', () => {
    const executeRoles = ['admin', 'member'];
    const executeTeams: string[] = [];

    const { attributes } = guardCheckResource('workflow', 'deploy', {
      executeRoles,
      executeTeams,
      namedUser: false,
    });

    expect({ ...attributes }).toEqual({ executeRoles, executeTeams, namedUser: false });
    expect(attributes['executeRoles']).not.toBe(executeRoles);
    expect(attributes['executeTeams']).not.toBe(executeTeams);
  });

  describe('Cerbos receives the lists and decides with them', () => {
    // Without `policyMatched` Cerbos lets only an administrator launch (055 design D5).
    const NOBODY = { executeRoles: [], executeTeams: [], namedUser: false, policyMatched: true };
    const recorded: RecordedRequest[] = [];
    const real = createCerbosClient({ address: CERBOS_ADDRESS, tls: false });
    const pool = connect(databaseUrl()).$client;

    afterAll(async () => {
      real.close();
      await endQuietly(pool);
    });

    it.each([
      { name: 'its role', attributes: { ...NOBODY, executeRoles: ['member'] }, answer: 'ok' },
      {
        name: 'one of its teams',
        attributes: { ...NOBODY, executeTeams: ['payments', 'platform'] },
        answer: 'ok',
      },
      {
        name: 'other roles and teams',
        attributes: { ...NOBODY, executeRoles: ['admin'], executeTeams: ['payments'] },
        answer: 'AUTH_FORBIDDEN',
      },
      { name: 'nobody', attributes: NOBODY, answer: 'AUTH_FORBIDDEN' },
    ])('a member launches a workflow that names $name: $answer', async (each) => {
      recorded.splice(0);
      const declaration: AuthorizationDeclaration = {
        kind: 'workflow',
        action: 'execute',
        resourceId: 'deploy-service',
        attributes: each.attributes,
      };
      const launch = defineCatalogOperation<undefined, string>({
        name: 'list_attributes_test',
        pool,
        authz: recordingAuthz(real, recorded),
        authorization: () => declaration,
        compose: () => Promise.resolve('ran'),
      });
      const tenantId = randomTenantId();
      const member = ctx(tenantId, 'user-1', { roles: ['member'], teams: ['platform'] });

      expect(await outcome(launch(member, undefined))).toBe(each.answer);

      expect(recorded.flatMap(({ resources }) => resources)).toEqual([
        {
          kind: 'workflow',
          id: 'deploy-service',
          actions: ['execute'],
          attr: { tenantId, ...each.attributes },
        },
      ]);
    });
  });
});
