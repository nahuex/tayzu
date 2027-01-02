/**
 * Task 9.3 of openspec/changes/archive/2026-11-30-048-production-hardening (design D10, "Closed attribute set"
 * and the "Cerbos attribute key inventory"; Resolved decisions Q15 and Q32).
 *
 * Task 9.3 Verify: "`apps/api/src/cerbos-attribute-keys.int.test.ts` covers "The decision log
 * carries no tenant free text" over the catalog operations and the identity operations through
 * a recording Cerbos client, with `CERBOS_PRINCIPAL_ATTRIBUTE_KEYS` and
 * `CERBOS_RESOURCE_ATTRIBUTE_KEYS` exported by `@tayzu/authz` (the inventory of design D10), and
 * with hostile values (Q32): a marker in the `identifier`, `blueprint` and `ownerTeam` inputs as
 * well as in the title, description and properties, asserted absent from every attribute value,
 * every resource id and every principal id, each of which matches an identifier, role or flag
 * shape."
 *
 * Scenario (specs/auth-and-rbac/spec.md, "The decision log carries no tenant free text"):
 * - GIVEN an entity whose title, description and properties hold a marker string
 * - WHEN it is created, read, updated and deleted through the catalog, and an identity
 *   operation targets a user
 * - THEN every principal and resource attribute key sent to the authorization engine is in the
 *   declared set, and the marker appears in no attribute value, no resource id and no
 *   principal id
 *
 * ## Harness
 *
 * The real app path: `createApp` (identity routes mounted) over the harness pools, the real
 * Better Auth and the real Cerbos container on `localhost:3593` with the repo's `policies/`,
 * driven by Fastify injection with an MFA-enrolled admin whose session carries a fresh
 * verification. `createApp` builds its one Cerbos client through `createCerbosClient` of
 * `@tayzu/authz`; the module mock below wraps every client it returns with a recorder, so the
 * catalog pipeline, the entity list plan, the referrer check, the redaction batch and the
 * identity wrapper all reach the real engine through it, and the recorder holds exactly what
 * the engine's decision log would hold. Seeding (the `_team` system blueprint and one team)
 * runs before recording starts.
 *
 * ## Production symbols expected
 *
 * - `CERBOS_PRINCIPAL_ATTRIBUTE_KEYS` and `CERBOS_RESOURCE_ATTRIBUTE_KEYS`, exported by
 *   `@tayzu/authz`, equal to the inventory of design D10.
 *
 * ## Why this fails right now
 *
 * `@tayzu/authz` does not export the two constants, so reading them from the mocked module
 * fails with vitest's "No ... export is defined on the "@tayzu/authz" mock".
 */
// Load-bearing import order (design D1): the telemetry harness registers
// before anything that loads `@tayzu/auth` creates its logger.
import './__fixtures__/link-telemetry.js';
import { randomInt, randomUUID } from 'node:crypto';

import { createRecordingEmailSender } from '@tayzu/auth';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  recording: false,
  calls: [] as unknown[],
}));

vi.mock('@tayzu/authz', async (importActual) => {
  const actual = await importActual<typeof import('@tayzu/authz')>();
  return {
    ...actual,
    createCerbosClient: (options: Parameters<typeof actual.createCerbosClient>[0]) => {
      const real = actual.createCerbosClient(options);
      return new Proxy(real, {
        get(target, prop) {
          const value: unknown = Reflect.get(target, prop, target);
          if (typeof value !== 'function') return value;
          const method = value as (...args: unknown[]) => unknown;
          if (
            prop === 'checkResources' ||
            prop === 'checkResource' ||
            prop === 'isAllowed' ||
            prop === 'planResources'
          ) {
            return (...args: unknown[]) => {
              if (state.recording) {
                // A deep, JSON-only snapshot taken before the request leaves the process.
                state.calls.push({
                  method: prop,
                  request: JSON.parse(JSON.stringify(args[0])) as unknown,
                });
              }
              return method.apply(target, args);
            };
          }
          return method.bind(target);
        },
      });
    },
  };
});

import {
  CERBOS_PRINCIPAL_ATTRIBUTE_KEYS,
  CERBOS_RESOURCE_ATTRIBUTE_KEYS,
  RESOURCE_KINDS,
  createCerbosClient,
} from '@tayzu/authz';
import { ENTITY_IDENTIFIER_PATTERN, createEntityService, createUserSync } from '@tayzu/catalog';

import {
  bootstrapTestTenant,
  testAppPool,
  type BootstrappedTenant,
} from '../../../packages/auth/src/__fixtures__/admin-user.js';
import { createRuleDeadlines } from '@tayzu/catalog/pipeline';
import { TEST_PASSWORD, TEST_SECRET } from '../../../packages/auth/src/__fixtures__/test-secret.js';
import { csrfHeaders } from './__fixtures__/csrf.js';
import { testEmailOptions } from './__fixtures__/email-options.js';
import { enrolledAdminSession } from './__fixtures__/fresh-mfa.js';
import { harnessPools, type HarnessPools } from './__fixtures__/pools.js';
import { createApp, type App } from './server.js';

const ORIGIN = 'https://app.tayzu.test';
const CERBOS_ADDRESS = 'localhost:3593';

/**
 * Design D10, the "Cerbos attribute key inventory": the exact declared sets.
 * `047-catalog-ui-customization` design D7 adds `visibility` and `viewOwnerId`.
 * `006-workflow-engine-core` design D6 adds the next four, and
 * `055-workflow-approvals-and-composition` design D2 and D5 the next five, and
 * `057-scorecard-deadlines` design D5 the next two, and
 * `014-governance-and-policy-simulation` design D3 the last four.
 */
const DESIGN_PRINCIPAL_KEYS = ['tenantId', 'teams', 'moderatedBlueprints'];
const DESIGN_RESOURCE_KEYS = [
  'tenantId',
  'blueprintId',
  'createdBy',
  'locked',
  'ownerTeam',
  'accountKind',
  'memberRole',
  'portRole',
  'moderatedBlueprints',
  'visibility',
  'viewOwnerId',
  'executeRoles',
  'executeTeams',
  'namedUser',
  'launchedByCaller',
  'policyMatched',
  'respondRoles',
  'respondTeams',
  'causedByCaller',
  'responderType',
  'isAsker',
  'deciderType',
  'isListed',
  'permittedRoles',
  'permittedTeams',
  'permitsOwner',
];

/**
 * The blueprint identifier pattern of design D10 (Q32), `^_?[A-Za-z][A-Za-z0-9_-]{0,63}$`
 * (`packages/catalog/src/domain/identifiers.ts`; `@tayzu/catalog` exports only the entity one).
 */
const BLUEPRINT_IDENTIFIER_SHAPE = /^_?[A-Za-z][A-Za-z0-9_-]{0,63}$/;
/** 012 design D1. */
const SCORECARD_IDENTIFIER_SHAPE = /^[A-Za-z0-9][A-Za-z0-9@_.:=-]{0,99}$/;
/** The guard's fixed placeholder (design D10, Q32). */
const PLACEHOLDER = '_';
/** The closed Cerbos principal roles (`toCerbosRole` of `@tayzu/auth`). */
const PRINCIPAL_ROLES = new Set(['admin', 'member']);
/** The target's tenant role string (Better Auth organization roles, possibly comma-joined). */
const MEMBER_ROLE_SHAPE = /^(owner|admin|member)(,(owner|admin|member))*$/;
/** The `_user` entity's `portRole` enum. */
const PORT_ROLES = new Set(['admin', 'member']);
/** `accountKind`: `service`, `standard` (the `_user` enum and the wrapper's defaults). */
const ACCOUNT_KINDS = new Set(['service', 'standard']);
/** `deciderType`: the type of an actor. */
const ACTOR_TYPES = new Set(['user', 'agent', 'integration', 'system', 'workflow']);
/** An opaque id (a Better Auth user or organization id, a `svc-…` identifier, a system actor). */
const OPAQUE_ID_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;
/** The fixed ids of the identity wrapper (a create and a listing). */
const IDENTITY_FIXED_IDS = new Set(['new', 'list']);
/** The id of a saved view (047 design D5). */
const UUID_SHAPE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** The redaction batch sends each candidate as its position. */
const POSITION_SHAPE = /^(0|[1-9][0-9]*)$/;

const IDENTITY_KINDS: ReadonlySet<string> = new Set([
  RESOURCE_KINDS.user,
  RESOURCE_KINDS.serviceAccount,
  RESOURCE_KINDS.credential,
  RESOURCE_KINDS.organization,
]);

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

interface RecordedResource {
  readonly kind: string;
  /** Absent for a `planResources` call, which names no resource. */
  readonly id: string | undefined;
  readonly attr: Readonly<Record<string, unknown>>;
}

interface RecordedCall {
  readonly method: string;
  readonly principalId: string;
  readonly roles: readonly string[];
  readonly principalAttr: Readonly<Record<string, unknown>>;
  readonly resources: readonly RecordedResource[];
  /** The whole request as serialized, for the deep marker scan. */
  readonly serialized: string;
}

interface RawRequest {
  readonly principal: {
    readonly id: string;
    readonly roles?: readonly string[];
    readonly attr?: Record<string, unknown>;
    readonly attributes?: Record<string, unknown>;
  };
  readonly resources?: readonly {
    readonly resource: RawResource;
  }[];
  readonly resource?: RawResource;
}

interface RawResource {
  readonly kind: string;
  readonly id?: string;
  readonly attr?: Record<string, unknown>;
  readonly attributes?: Record<string, unknown>;
}

function toRecordedCall(raw: unknown): RecordedCall {
  const { method, request } = raw as { method: string; request: RawRequest };
  const resources: RawResource[] =
    request.resources !== undefined
      ? request.resources.map((entry) => entry.resource)
      : request.resource !== undefined
        ? [request.resource]
        : [];
  return {
    method,
    principalId: request.principal.id,
    roles: [...(request.principal.roles ?? [])],
    principalAttr: { ...request.principal.attr, ...request.principal.attributes },
    resources: resources.map((resource) => ({
      kind: resource.kind,
      id: resource.id,
      attr: { ...resource.attr, ...resource.attributes },
    })),
    serialized: JSON.stringify(request),
  };
}

function recordedCalls(): RecordedCall[] {
  return state.calls.map(toRecordedCall);
}

function randomIp(): string {
  const octet = (): string => randomInt(1, 255).toString(10);
  return `10.${octet()}.${octet()}.${octet()}`;
}

/** Every string inside a JSON-like value, arrays and nested objects included. */
function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (typeof value === 'object' && value !== null) return Object.values(value).flatMap(stringsIn);
  return [];
}

/** Whether `value` is an array whose every item is a string matching `pattern`. */
function isArrayOf(value: unknown, pattern: RegExp): boolean {
  return (
    Array.isArray(value) &&
    value.every((item: unknown) => typeof item === 'string' && pattern.test(item))
  );
}

/**
 * The shape check of one resource attribute (design D10's "Value shape" column): an
 * identifier, a role or a flag, never free text.
 */
function resourceValueHasShape(key: string, value: unknown, tenantId: string): boolean {
  switch (key) {
    case 'tenantId':
      return value === tenantId;
    case 'blueprintId':
      return (
        typeof value === 'string' &&
        (value === PLACEHOLDER || BLUEPRINT_IDENTIFIER_SHAPE.test(value))
      );
    case 'createdBy':
      return typeof value === 'string' && OPAQUE_ID_SHAPE.test(value);
    case 'locked':
      return typeof value === 'boolean';
    case 'ownerTeam':
      return typeof value === 'string' && ENTITY_IDENTIFIER_PATTERN.test(value);
    case 'accountKind':
      return typeof value === 'string' && ACCOUNT_KINDS.has(value);
    case 'memberRole':
      return typeof value === 'string' && MEMBER_ROLE_SHAPE.test(value);
    case 'portRole':
      return typeof value === 'string' && PORT_ROLES.has(value);
    case 'moderatedBlueprints':
      return isArrayOf(value, BLUEPRINT_IDENTIFIER_SHAPE);
    case 'visibility':
      return value === 'shared' || value === 'personal' || value === PLACEHOLDER;
    case 'viewOwnerId':
      return typeof value === 'string' && OPAQUE_ID_SHAPE.test(value);
    case 'isAsker':
      return typeof value === 'boolean';
    case 'deciderType':
      return typeof value === 'string' && ACTOR_TYPES.has(value);
    case 'isListed':
    case 'permitsOwner':
    case 'namedUser':
      return typeof value === 'boolean';
    case 'permittedRoles':
      return isArrayOf(value, /^member$/);
    case 'permittedTeams':
      return isArrayOf(value, ENTITY_IDENTIFIER_PATTERN);
    default:
      return false;
  }
}

function principalValueHasShape(key: string, value: unknown, tenantId: string): boolean {
  switch (key) {
    case 'tenantId':
      return value === tenantId;
    case 'teams':
      return isArrayOf(value, ENTITY_IDENTIFIER_PATTERN);
    case 'moderatedBlueprints':
      return isArrayOf(value, BLUEPRINT_IDENTIFIER_SHAPE);
    default:
      return false;
  }
}

/** The shape check of a resource id: a fixed id, a position, an opaque id or an identifier. */
function resourceIdHasShape(kind: string, id: string): boolean {
  if (kind === RESOURCE_KINDS.catalogBlueprint || kind === RESOURCE_KINDS.blueprintLayout) {
    return id === PLACEHOLDER || BLUEPRINT_IDENTIFIER_SHAPE.test(id);
  }
  if (kind === RESOURCE_KINDS.catalogEntity) {
    // Entity identifiers (guarded, Q32), `_`, the masked `_user` placeholder and positions.
    return ENTITY_IDENTIFIER_PATTERN.test(id) || POSITION_SHAPE.test(id);
  }
  if (kind === RESOURCE_KINDS.savedView || kind === RESOURCE_KINDS.scorecardException) {
    // The placeholder stands for one that has no id yet, and for a list.
    return id === PLACEHOLDER || UUID_SHAPE.test(id);
  }
  if (kind === RESOURCE_KINDS.scorecard || kind === RESOURCE_KINDS.scorecardGroup) {
    return id === PLACEHOLDER || SCORECARD_IDENTIFIER_SHAPE.test(id);
  }
  if (kind === RESOURCE_KINDS.organizationAppearance) {
    return id === 'appearance';
  }
  if (kind === RESOURCE_KINDS.auditLog) return id === 'audit_log';
  if (IDENTITY_KINDS.has(kind)) {
    return IDENTITY_FIXED_IDS.has(id) || OPAQUE_ID_SHAPE.test(id);
  }
  return false;
}

describe('The decision log carries no tenant free text (task 9.3, design D10, Q15, Q32)', () => {
  let app: App;
  let pools: HarnessPools;

  beforeAll(async () => {
    pools = await harnessPools();
    app = await createApp({
      ...pools,
      authSecret: TEST_SECRET,
      cerbosAddress: CERBOS_ADDRESS,
      allowedOrigins: [ORIGIN],
      mountIdentityRoutes: true,
      identityTokenHmacSecret: 'attribute-keys-test-only-secret-0123456789-abcdef',
      email: testEmailOptions({
        sender: createRecordingEmailSender(),
        recipientKeySecret: 'attribute-keys-recipient-secret-0123456789-abcdef',
      }),
    });
  }, 60_000);

  afterAll(async () => {
    state.recording = false;
    await app.close();
  }, 60_000);

  async function freshAdmin(): Promise<BootstrappedTenant> {
    const suffix = randomUUID();
    const tenant = await bootstrapTestTenant(app.auth, {
      pool: testAppPool(),
      name: 'Attribute Keys Admin',
      email: `attribute-keys-${suffix}@example.test`,
      password: TEST_PASSWORD,
      organizationName: `Attribute Keys Org ${suffix}`,
      organizationSlug: `attribute-keys-${suffix}`,
      ip: randomIp(),
    });
    return await enrolledAdminSession(app, tenant, { password: TEST_PASSWORD, origin: ORIGIN });
  }

  /** The `_team` system blueprint (through the user sync) and team `platform`, as `system`. */
  async function seedTeam(tenantId: string): Promise<void> {
    const authz = createCerbosClient({ address: CERBOS_ADDRESS, tls: false });
    try {
      await createUserSync({ pool: pools.appPool, authz }).upsertUser({
        tenantId,
        email: `attribute-keys-bootstrap-${randomUUID()}@example.test`,
        name: 'Bootstrap',
      });
      await createEntityService({ pool: pools.appPool, authz }).create(
        {
          tenantId,
          actor: { type: 'system', id: 'attribute-keys-seed' },
          principal: { roles: ['admin'] },
        },
        { blueprint: '_team', identifier: 'platform', title: 'platform' },
      );
    } finally {
      authz.close();
    }
  }

  async function send(
    cookie: string,
    method: Method,
    url: string,
    body?: Record<string, unknown>,
  ): Promise<{ status: number; body: string }> {
    const response = await app.app.inject({
      method,
      url,
      headers: {
        cookie,
        origin: ORIGIN,
        'x-forwarded-for': randomIp(),
        ...csrfHeaders(method),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    return { status: response.statusCode, body: response.body };
  }

  it('exports the declared attribute key sets of the design D10 inventory', () => {
    expect([...CERBOS_PRINCIPAL_ATTRIBUTE_KEYS]).toEqual(DESIGN_PRINCIPAL_KEYS);
    expect([...CERBOS_RESOURCE_ATTRIBUTE_KEYS]).toEqual(DESIGN_RESOURCE_KEYS);
  });

  it('The decision log carries no tenant free text', async () => {
    // The declared sets are read first: the scenario is meaningless without them.
    const principalKeys: ReadonlySet<string> = new Set(CERBOS_PRINCIPAL_ATTRIBUTE_KEYS);
    const resourceKeys: ReadonlySet<string> = new Set(CERBOS_RESOURCE_ATTRIBUTE_KEYS);

    // Free text (titles, descriptions, property values, a user name, a search query).
    const marker = `tzfreetextmarker${randomUUID().slice(0, 8)}`;
    // Hostile caller identifiers (Q32): the marker inside a value that is not an identifier.
    const hostileMarker = `tzhostilemarker${randomUUID().slice(0, 8)}`;
    const hostile = `${hostileMarker} <x>!`;
    // In a path segment: the Q74 hook answers 404 to any `%`, so only raw characters that
    // neither identifier pattern allows (`!`, `(`, `)`) make it invalid.
    const hostilePath = `${hostileMarker}!(x)`;

    const admin = await freshAdmin();
    const tenantId = admin.organizationId;
    await seedTeam(tenantId);

    // The Better Auth id of the user the identity operation targets.
    let targetId = '';
    let exceptionId = '';
    const viewIds: string[] = [];
    state.calls.length = 0;
    state.recording = true;
    try {
      // GIVEN an entity whose title, description and properties hold a marker string.
      const properties = {
        description: { type: 'string', title: { en: 'Description' } },
        notes: { type: 'string', title: { en: 'Notes' } },
        tags: { type: 'array', title: { en: 'Tags' }, items: { type: 'string' } },
      };
      const service = await send(admin.cookie, 'POST', '/v1/blueprints', {
        identifier: 'service',
        title: { en: `Service ${marker}` },
        description: { en: `A blueprint described by ${marker}` },
        schema: { properties },
        relations: { ownerTeam: { title: { en: 'Owner team' }, target: '_team' } },
      });
      expect(service.status, service.body).toBe(200);
      const deployment = await send(admin.cookie, 'POST', '/v1/blueprints', {
        identifier: 'deployment',
        title: { en: `Deployment ${marker}` },
        schema: { properties },
        relations: {
          ownerTeam: { title: { en: 'Owner team' }, target: '_team' },
          runsOn: { title: { en: 'Runs on' }, target: 'service' },
        },
      });
      expect(deployment.status, deployment.body).toBe(200);

      // WHEN it is created, read, updated and deleted through the catalog...
      const created = await send(admin.cookie, 'POST', '/v1/blueprints/service/entities', {
        identifier: 'payments',
        title: `Payments ${marker}`,
        spec: {
          properties: {
            description: `An entity described by ${marker}`,
            notes: marker,
            tags: [marker, `second ${marker}`],
          },
          relations: { ownerTeam: 'platform' },
        },
      });
      expect(created.status, created.body).toBe(200);

      const read = await send(admin.cookie, 'GET', '/v1/blueprints/service/entities/payments');
      expect(read.status, read.body).toBe(200);
      expect(read.body, 'the marker is stored and answered').toContain(marker);

      const listed = await send(admin.cookie, 'GET', '/v1/blueprints/service/entities');
      expect(listed.status, listed.body).toBe(200);

      const searched = await send(
        admin.cookie,
        'GET',
        `/v1/search/entities?q=${encodeURIComponent(marker)}`,
      );
      expect(searched.status, searched.body).toBe(200);

      // 014 design D3: who can change it, which goes with the question.
      const whoUpdates = { roles: ['member'], teams: ['platform'], ownedByTeam: true };
      const permitted = await send(admin.cookie, 'PUT', '/v1/blueprints/service/permissions', {
        permissions: { entities: { update: whoUpdates } },
      });
      expect(permitted.status, permitted.body).toBe(200);

      const updated = await send(admin.cookie, 'PUT', '/v1/blueprints/service/entities/payments', {
        title: `Payments updated ${marker}`,
        mode: 'replace',
        spec: {
          properties: {
            description: `An updated entity described by ${marker}`,
            notes: `updated ${marker}`,
            tags: [marker],
          },
          relations: { ownerTeam: 'platform' },
        },
      });
      expect(updated.status, updated.body).toBe(200);

      // A referrer, so the delete runs the redaction batch and then the referrer check.
      const referrer = await send(admin.cookie, 'POST', '/v1/blueprints/deployment/entities', {
        identifier: 'payments-api',
        title: `Payments API ${marker}`,
        spec: {
          properties: { description: marker, notes: marker },
          relations: { ownerTeam: 'platform', runsOn: 'payments' },
        },
      });
      expect(referrer.status, referrer.body).toBe(200);

      const blocked = await send(
        admin.cookie,
        'DELETE',
        '/v1/blueprints/service/entities/payments',
      );
      expect(blocked.status, blocked.body).toBe(422);
      expect((JSON.parse(blocked.body) as { code: string }).code).toBe(
        'CATALOG_REFERENCE_VIOLATION',
      );

      const deleted = await send(
        admin.cookie,
        'DELETE',
        '/v1/blueprints/service/entities/payments?detachReferences=true',
      );
      expect(deleted.status, deleted.body).toBeLessThan(300);

      // ...with hostile `identifier`, `blueprint` and `ownerTeam` inputs (Q32): denied or
      // rejected, never forwarded as given.
      const hostileRequests: [Method, string, Record<string, unknown> | undefined][] = [
        [
          'POST',
          '/v1/blueprints/service/entities',
          { identifier: hostile, title: `Hostile ${marker}` },
        ],
        [
          'POST',
          `/v1/blueprints/${hostilePath}/entities`,
          { identifier: 'hostile-blueprint', title: `Hostile ${marker}` },
        ],
        [
          'POST',
          '/v1/blueprints/service/entities',
          {
            identifier: 'hostile-owner',
            title: `Hostile ${marker}`,
            spec: { relations: { ownerTeam: hostile } },
          },
        ],
        [
          'PUT',
          `/v1/blueprints/service/entities/${hostilePath}`,
          {
            title: `Hostile ${marker}`,
            mode: 'replace',
            spec: { relations: { ownerTeam: hostile } },
          },
        ],
        ['GET', `/v1/blueprints/${hostilePath}/entities/${hostilePath}`, undefined],
        ['GET', `/v1/blueprints/${hostilePath}`, undefined],
        ['DELETE', `/v1/blueprints/service/entities/${hostilePath}`, undefined],
      ];
      for (const [method, url, body] of hostileRequests) {
        const answer = await send(admin.cookie, method, url, body);
        expect(answer.status, `${method} ${url}: ${answer.body}`).toBeLessThan(500);
      }

      // ...with the ten customization operations (047 task 9.3), whose names, texts and icon
      // hold the marker...
      const customize = async (
        method: Method,
        url: string,
        body?: Record<string, unknown>,
      ): Promise<string> => {
        const answer = await send(admin.cookie, method, url, body);
        expect(answer.status, `${method} ${url}: ${answer.body}`).toBe(200);
        return answer.body;
      };
      const layoutUrl = '/v1/blueprints/service/layout';
      const viewsUrl = '/v1/blueprints/service/views';
      const config = { formatVersion: 1 };
      await customize('PUT', layoutUrl, { layout: {} });
      await customize('GET', layoutUrl);
      await customize('DELETE', layoutUrl);
      for (const visibility of ['personal', 'shared']) {
        const view = { visibility, name: `View ${marker}`, config };
        const { id } = JSON.parse(await customize('POST', viewsUrl, view)) as { id: string };
        viewIds.push(id);
        await customize('GET', `/v1/views/${id}`);
        const change = { name: `Renamed ${marker}`, config, expectedVersion: 1 };
        await customize('PUT', `/v1/views/${id}`, change);
        expect(await customize('GET', viewsUrl), 'the name is stored').toContain(marker);
        await customize('DELETE', `/v1/views/${id}`);
      }
      await customize('PUT', '/v1/appearance', {
        displayName: `Name ${marker}`,
        icon: marker,
        banner: { text: { en: `Banner ${marker}` }, level: 'info' },
      });
      await customize('GET', '/v1/appearance');

      // ...and the eight of scorecards (012 task 5.1), whose texts and values hold it too...
      const cardsUrl = '/v1/blueprints/service/scorecards';
      const card = {
        title: `Card ${marker}`,
        rules: [
          {
            identifier: 'marked',
            title: `Rule ${marker}`,
            description: `Text ${marker}`,
            level: 'Gold',
            query: {
              combinator: 'and',
              conditions: [{ property: '$title', operator: '!=', value: marker }],
            },
          },
        ],
      };
      await customize('POST', cardsUrl, { ...card, identifier: 'readiness' });
      expect(await customize('GET', `${cardsUrl}/readiness`), 'stored').toContain(marker);
      await customize('GET', '/v1/scorecards');
      await customize('PUT', `${cardsUrl}/readiness`, { ...card, expectedVersion: 1 });
      await customize('GET', `${cardsUrl}/readiness/summary`);
      // The entity of the first part is deleted by now.
      await customize('POST', '/v1/blueprints/service/entities', {
        identifier: 'payments',
        title: marker,
        spec: { properties: {}, relations: {} },
      });
      await customize('GET', '/v1/blueprints/service/entities/payments/scorecards');
      const page = { entities: ['payments', hostile] };
      await customize('POST', '/v1/blueprints/service/entities/scorecards', page);

      // ...the nine of the dates and the exceptions (057 tasks 4.2 to 4.5), whose reason holds it:
      // the entity has the marker in its title, so it does not pass the rule...
      const dated = {
        ...card,
        rules: card.rules.map((own) => ({ ...own, deadline: { days: 30 } })),
      };
      await customize('PUT', `${cardsUrl}/readiness`, { ...dated, expectedVersion: 2 });
      const loop = createRuleDeadlines({ pool: pools.appPool });
      for (let step = 0; (await loop.refresh(tenantId)).outcome !== 'idle'; step += 1) {
        expect(step, 'the loop ends').toBeLessThan(50);
      }
      const entityUrl = '/v1/blueprints/service/entities/payments';
      const asked = await customize('POST', `${entityUrl}/exceptions`, {
        scorecard: 'readiness',
        rule: 'marked',
        reason: `Reason ${marker}`,
        until: new Date(Date.now() + 60 * 86_400_000).toISOString(),
      });
      exceptionId = (JSON.parse(asked) as { id: string }).id;
      expect(await customize('GET', `${entityUrl}/deadlines`), 'stored').toContain(marker);
      await customize('GET', `${cardsUrl}/readiness/deadlines`);
      expect(await customize('GET', `${cardsUrl}/readiness/exceptions`), 'stored').toContain(
        marker,
      );
      await customize('GET', '/v1/exceptions/waiting');
      expect(await customize('GET', `${entityUrl}/history`), 'stored').toContain(marker);
      expect(await customize('POST', '/v1/audit-log/search', {}), 'stored').toContain(marker);
      // Who asked does not decide.
      for (const action of ['approve', 'reject', 'revoke']) {
        const answer = await send(
          admin.cookie,
          'POST',
          `/v1/exceptions/${exceptionId}/${action}`,
          {},
        );
        expect(answer.status, `${action}: ${answer.body}`).toBeGreaterThanOrEqual(400);
        expect(answer.status, `${action}: ${answer.body}`).toBeLessThan(500);
      }
      await customize('POST', `/v1/exceptions/${exceptionId}/withdraw`, {});
      await customize('DELETE', `${cardsUrl}/readiness`);

      // ...the five of their groups (013 task 6.1)...
      const groupsUrl = '/v1/scorecard-groups';
      const group = { ...card, identifier: 'standard', blueprints: ['service'] };
      await customize('POST', groupsUrl, group);
      expect(await customize('GET', `${groupsUrl}/standard`), 'stored').toContain(marker);
      await customize('GET', groupsUrl);
      await customize('PUT', `${groupsUrl}/standard`, { ...group, expectedVersion: 1 });
      await customize('DELETE', `${groupsUrl}/standard`);

      // ...and with hostile identifiers of a blueprint, of a view, of a scorecard and of a group.
      const hostileView = { visibility: hostile, name: marker, config };
      const hostileCustomizations: [Method, string, Record<string, unknown> | undefined][] = [
        ['GET', `/v1/blueprints/${hostilePath}/layout`, undefined],
        ['PUT', `/v1/blueprints/${hostilePath}/layout`, { layout: {} }],
        ['DELETE', `/v1/blueprints/${hostilePath}/layout`, undefined],
        ['GET', `/v1/blueprints/${hostilePath}/views`, undefined],
        ['POST', `/v1/blueprints/${hostilePath}/views`, { ...hostileView, visibility: 'shared' }],
        ['POST', viewsUrl, hostileView],
        ['GET', `/v1/views/${hostilePath}`, undefined],
        ['DELETE', `/v1/views/${hostilePath}`, undefined],
        ['GET', `/v1/blueprints/${hostilePath}/scorecards/${hostilePath}`, undefined],
        ['POST', cardsUrl, { ...card, identifier: hostile }],
        ['PUT', `${cardsUrl}/${hostilePath}`, { ...card, expectedVersion: 1 }],
        ['DELETE', `${cardsUrl}/${hostilePath}`, undefined],
        ['POST', `/v1/exceptions/${hostilePath}/approve`, {}],
        ['GET', `${cardsUrl}/${hostilePath}/exceptions`, undefined],
        ['GET', `${groupsUrl}/${hostilePath}`, undefined],
        ['POST', groupsUrl, { ...group, identifier: hostile }],
        ['PUT', `${groupsUrl}/${hostilePath}`, { ...group, expectedVersion: 1 }],
        ['DELETE', `${groupsUrl}/${hostilePath}`, undefined],
      ];
      for (const [method, url, body] of hostileCustomizations) {
        const answer = await send(admin.cookie, method, url, body);
        expect(answer.status, `${method} ${url}: ${answer.body}`).toBeGreaterThanOrEqual(400);
        expect(answer.status, `${method} ${url}: ${answer.body}`).toBeLessThan(500);
      }

      // ...and an identity operation targets a user.
      const createdUser = await send(admin.cookie, 'POST', '/v1/users', {
        email: `attribute-keys-target-${randomUUID()}@example.test`,
        name: `Target ${marker}`,
        role: 'member',
      });
      expect(createdUser.status, createdUser.body).toBe(200);
      targetId = (JSON.parse(createdUser.body) as { userId: string }).userId;

      const disabled = await send(admin.cookie, 'PUT', `/v1/users/${targetId}/status`, {
        status: 'Disabled',
      });
      expect(disabled.status, disabled.body).toBeLessThan(300);

      const hostileTarget = await send(admin.cookie, 'PUT', `/v1/users/${hostilePath}/status`, {
        status: 'Disabled',
      });
      expect(hostileTarget.status, hostileTarget.body).toBeLessThan(500);

      const credentials = await send(admin.cookie, 'GET', '/v1/credentials');
      expect(credentials.status, credentials.body).toBe(200);
    } finally {
      state.recording = false;
    }

    const calls = recordedCalls();

    // The recorder saw the catalog and the identity operations (not vacuous).
    const resources = calls.flatMap((call) => call.resources);
    expect(
      resources.some(
        (resource) => resource.kind === RESOURCE_KINDS.catalogEntity && resource.id === 'payments',
      ),
      'a catalog entity check on the marked entity',
    ).toBe(true);
    expect(
      calls.some((call) => call.method === 'planResources'),
      'the entity list plan',
    ).toBe(true);
    expect(
      resources.some(
        (resource) =>
          resource.kind === RESOURCE_KINDS.catalogEntity &&
          resource.id !== undefined &&
          POSITION_SHAPE.test(resource.id),
      ),
      'the redaction batch of the blocked delete',
    ).toBe(true);
    // The hostile inputs reached the engine, as the guard's placeholder (Q32).
    expect(
      resources.some(
        (resource) => resource.kind === RESOURCE_KINDS.catalogEntity && resource.id === PLACEHOLDER,
      ),
      'the hostile entity identifier, as the placeholder',
    ).toBe(true);
    expect(
      resources.some((resource) => resource.attr['blueprintId'] === PLACEHOLDER),
      'the hostile blueprint, as the placeholder',
    ).toBe(true);
    expect(
      resources.some((resource) => resource.attr['ownerTeam'] === PLACEHOLDER),
      'the hostile owner team, as the placeholder',
    ).toBe(true);
    // The lists of the permissions reached the engine (014 design D3).
    expect(resources.map(({ attr }) => attr)).toContainEqual(
      expect.objectContaining({
        isListed: true,
        permittedRoles: ['member'],
        permittedTeams: ['platform'],
        permitsOwner: true,
      }),
    );
    // The customization operations reached the engine too (047 design D7).
    const idsOf = (kind: string) =>
      new Set(resources.filter((resource) => resource.kind === kind).map(({ id }) => id));
    expect([...idsOf(RESOURCE_KINDS.blueprintLayout)].sort()).toEqual([PLACEHOLDER, 'service']);
    expect([...idsOf(RESOURCE_KINDS.organizationAppearance)]).toEqual(['appearance']);
    const checkedCards = [...idsOf(RESOURCE_KINDS.scorecard)];
    expect(checkedCards).toEqual(expect.arrayContaining([PLACEHOLDER, 'readiness']));
    const checkedGroups = [...idsOf(RESOURCE_KINDS.scorecardGroup)];
    expect(checkedGroups).toEqual(expect.arrayContaining([PLACEHOLDER, 'standard']));
    // 057 design D5: with who asked, and the type of who decides.
    expect([...idsOf(RESOURCE_KINDS.scorecardException)]).toContain(exceptionId);
    const checkedExceptions = resources.filter(
      ({ kind, id }) => kind === RESOURCE_KINDS.scorecardException && id === exceptionId,
    );
    for (const { attr } of checkedExceptions) expect(attr['isAsker']).toBe(true);
    expect(checkedExceptions.some(({ attr }) => attr['deciderType'] === 'user')).toBe(true);
    const checkedViews = idsOf(RESOURCE_KINDS.savedView);
    expect(viewIds).toHaveLength(2);
    for (const id of viewIds) expect(checkedViews.has(id), 'a check on each view').toBe(true);
    const views = resources.filter((resource) => resource.kind === RESOURCE_KINDS.savedView);
    for (const visibility of ['personal', 'shared']) {
      expect(views.some((view) => view.attr['visibility'] === visibility)).toBe(true);
    }
    expect(
      views.some((view) => view.attr['viewOwnerId'] === admin.userId),
      'the owner of the personal view',
    ).toBe(true);
    expect(
      resources.some((resource) => resource.kind === RESOURCE_KINDS.user && resource.id === 'new'),
      'the identity caller check',
    ).toBe(true);
    expect(
      resources.some(
        (resource) => resource.kind === RESOURCE_KINDS.user && resource.id === targetId,
      ),
      'the identity target check on the targeted user',
    ).toBe(true);

    for (const call of calls) {
      const where = `${call.method} ${call.serialized}`;

      // The marker appears nowhere in what the engine receives, at any depth.
      expect(call.serialized, where).not.toContain(marker);
      expect(call.serialized, where).not.toContain(hostileMarker);

      // THEN every principal attribute key is in the declared set...
      for (const [key, value] of Object.entries(call.principalAttr)) {
        expect(principalKeys.has(key), `principal attribute key "${key}" in ${where}`).toBe(true);
        expect(
          principalValueHasShape(key, value, tenantId),
          `principal attribute "${key}" has an identifier shape in ${where}`,
        ).toBe(true);
        for (const text of stringsIn(value)) {
          expect(text, where).not.toContain(marker);
          expect(text, where).not.toContain(hostileMarker);
        }
      }

      // ...the principal id is an opaque id and the roles are the closed role names...
      expect(call.principalId, where).not.toContain(marker);
      expect(call.principalId, where).not.toContain(hostileMarker);
      expect(OPAQUE_ID_SHAPE.test(call.principalId), `principal id shape in ${where}`).toBe(true);
      for (const role of call.roles) {
        expect(PRINCIPAL_ROLES.has(role), `principal role "${role}" in ${where}`).toBe(true);
      }

      for (const resource of call.resources) {
        // ...every resource attribute key is in the declared set, with an identifier, role or
        // flag value...
        for (const [key, value] of Object.entries(resource.attr)) {
          expect(resourceKeys.has(key), `resource attribute key "${key}" in ${where}`).toBe(true);
          expect(
            resourceValueHasShape(key, value, tenantId),
            `resource attribute "${key}" has an identifier, role or flag shape in ${where}`,
          ).toBe(true);
          for (const text of stringsIn(value)) {
            expect(text, where).not.toContain(marker);
            expect(text, where).not.toContain(hostileMarker);
          }
        }

        // ...and the resource id is a fixed id, a position, an opaque id or an identifier.
        if (resource.id !== undefined) {
          expect(resource.id, where).not.toContain(marker);
          expect(resource.id, where).not.toContain(hostileMarker);
          expect(
            resourceIdHasShape(resource.kind, resource.id),
            `resource id of kind "${resource.kind}" has an identifier shape in ${where}`,
          ).toBe(true);
        }
      }
    }
  }, 180_000);
});
