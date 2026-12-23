/**
 * Integration test for task 2.5 of 004-integrations-sdk-core (design D8), against the real Cerbos
 * and the real database, through the entity service. It covers the scenario "A blueprint outside
 * its mapping" of `specs/integrations/spec.md`:
 *
 * > - **WHEN** the principal of an integration creates or updates an entity of a blueprint that its
 * >   mapping does not name, also one without an owner team
 * > - **THEN** it is refused
 *
 * and what D8 says of that principal: "it can update an entity that got an owner team, a locked one
 * stays as it is, and any other blueprint is denied".
 */
import { randomUUID } from 'node:crypto';

import { createBlueprintService, createEntityService } from '@tayzu/catalog';
import { runMigrations } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ADMIN_PRINCIPAL,
  authz,
} from '../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  randomTenantId,
} from '../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import { bootstrapSystemBlueprints } from '../../../catalog/src/service/system-blueprints.js';
import { KINDS, mappingInput } from '../mapping/__fixtures__/mapping.js';
import { parseMapping } from '../mapping/parse.js';
import { integrationPrincipal } from './principal.js';

/** The blueprint that the mapping names, and one of the same shape that it does not. */
const MAPPED = 'service';
const OTHER = 'deployment';
const TEAM = 'platform';

/** What an entity has, for each case of ownership. */
const OWNERSHIP: readonly { owner: string; relations: Record<string, string> }[] = [
  { owner: 'with no owner team', relations: {} },
  { owner: 'with an owner team', relations: { ownerTeam: TEAM } },
];

interface EntityParts {
  readonly title?: string;
  readonly locked?: boolean;
  readonly relations?: Record<string, string>;
}

function entity(blueprint: string, identifier: string, parts: EntityParts = {}) {
  const { title = identifier, locked, relations = {} } = parts;
  return {
    blueprint,
    identifier,
    title,
    spec: { properties: locked === undefined ? {} : { locked }, relations },
  };
}

/** The code of the refusal, or `undefined` when the operation ran. */
async function codeOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => (error as { code?: unknown }).code ?? error,
  );
}

describe('the principal of an integration, in the entity service (design D8)', () => {
  const pool = connect(databaseUrl()).$client;
  const owner = connectAsOwner(databaseUrl()).$client;
  const entities = createEntityService({ pool, authz });
  const blueprints = createBlueprintService({ pool, authz });

  beforeAll(async () => {
    await runMigrations(owner);
  });

  afterAll(async () => {
    await endQuietly(pool);
    await endQuietly(owner);
  });

  const admin = (tenantId: string) => ({
    tenantId,
    actor: { type: 'user', id: 'admin-1' },
    principal: ADMIN_PRINCIPAL,
  });

  const stored = (tenantId: string, blueprint: string, identifier: string) =>
    entities.get(admin(tenantId), { blueprint, identifier });

  /** A tenant with a team, the two blueprints, and the principal of its integration. */
  async function newTenant() {
    const tenantId = randomTenantId();
    await bootstrapSystemBlueprints({ pool, authz }, tenantId);
    await entities.create(
      { tenantId, actor: { type: 'system', id: 'seed' }, principal: ADMIN_PRINCIPAL },
      { blueprint: '_team', identifier: TEAM, title: TEAM },
    );
    for (const identifier of [MAPPED, OTHER]) {
      await blueprints.create(admin(tenantId), {
        identifier,
        title: { en: identifier },
        schema: {
          properties: { locked: { type: 'boolean', title: { en: 'Locked' } } },
          required: [],
        },
        relations: { ownerTeam: { title: { en: 'Owner team' }, target: '_team' } },
      });
    }
    const id = randomUUID();
    const mapping = parseMapping(mappingInput({ blueprint: JSON.stringify(MAPPED) }), {
      kinds: KINDS,
    });
    return { tenantId, id, integration: integrationPrincipal({ id, tenantId, mapping }) };
  }

  describe('an entity of its blueprint', () => {
    it.each(OWNERSHIP)('is created and updated, $owner', async ({ relations }) => {
      const { tenantId, id, integration } = await newTenant();

      await entities.create(integration, entity(MAPPED, 'by-create', { relations }));
      await entities.upsert(integration, {
        ...entity(MAPPED, 'by-upsert', { relations }),
        mode: 'merge',
      });
      for (const identifier of ['by-create', 'by-upsert']) {
        await entities.upsert(integration, {
          ...entity(MAPPED, identifier, { title: 'Updated' }),
          mode: 'merge',
        });

        const { title, spec, createdBy, updatedBy } = await stored(tenantId, MAPPED, identifier);
        expect(title).toBe('Updated');
        expect(spec.relations).toEqual(relations);
        expect(createdBy).toEqual({ type: 'integration', id });
        expect(updatedBy).toEqual({ type: 'integration', id });
      }
    });

    it('is updated after a person gives it an owner team', async () => {
      const { tenantId, integration } = await newTenant();
      await entities.create(integration, entity(MAPPED, 'api'));
      await entities.upsert(admin(tenantId), {
        ...entity(MAPPED, 'api', { relations: { ownerTeam: TEAM } }),
        mode: 'merge',
      });

      await entities.upsert(integration, {
        ...entity(MAPPED, 'api', { title: 'Updated' }),
        mode: 'merge',
      });

      const after = await stored(tenantId, MAPPED, 'api');
      expect(after.title).toBe('Updated');
      expect(after.spec.relations).toEqual({ ownerTeam: TEAM });
    });

    it.each(OWNERSHIP)('is refused and stays as it is when it is locked, $owner', async (each) => {
      const { tenantId, integration } = await newTenant();
      await entities.create(
        admin(tenantId),
        entity(MAPPED, 'api', { locked: true, relations: each.relations }),
      );
      const before = await stored(tenantId, MAPPED, 'api');

      const code = await codeOf(
        entities.upsert(integration, {
          ...entity(MAPPED, 'api', { title: 'Updated' }),
          mode: 'merge',
        }),
      );

      expect(code).toBe('AUTH_FORBIDDEN');
      expect(await stored(tenantId, MAPPED, 'api')).toEqual(before);
    });
  });

  describe('A blueprint outside its mapping', () => {
    it.each(OWNERSHIP)('creating an entity is refused, $owner', async ({ relations }) => {
      const { tenantId, integration } = await newTenant();
      const input = entity(OTHER, 'api', { relations });

      expect(await codeOf(entities.create(integration, input))).toBe('AUTH_FORBIDDEN');
      expect(await codeOf(entities.upsert(integration, { ...input, mode: 'merge' }))).toBe(
        'AUTH_FORBIDDEN',
      );

      expect(await codeOf(stored(tenantId, OTHER, 'api'))).toBe('CATALOG_NOT_FOUND');
    });

    it.each(OWNERSHIP)('updating an entity is refused, $owner', async ({ relations }) => {
      const { tenantId, integration } = await newTenant();
      await entities.create(admin(tenantId), entity(OTHER, 'api', { relations }));
      const before = await stored(tenantId, OTHER, 'api');

      const code = await codeOf(
        entities.upsert(integration, {
          ...entity(OTHER, 'api', { title: 'Updated' }),
          mode: 'merge',
        }),
      );

      expect(code).toBe('AUTH_FORBIDDEN');
      expect(await stored(tenantId, OTHER, 'api')).toEqual(before);
    });
  });

  it('an entity of another tenant is not found, as one that does not exist', async () => {
    const { integration } = await newTenant();
    const other = await newTenant();
    await entities.create(other.integration, entity(MAPPED, 'theirs'));
    const before = await stored(other.tenantId, MAPPED, 'theirs');

    for (const identifier of ['theirs', 'nobodys']) {
      const target = { blueprint: MAPPED, identifier };
      expect(await codeOf(entities.get(integration, target))).toBe('CATALOG_NOT_FOUND');
      expect(await codeOf(entities.delete(integration, target))).toBe('CATALOG_NOT_FOUND');
    }

    expect(await stored(other.tenantId, MAPPED, 'theirs')).toEqual(before);
  });
});
