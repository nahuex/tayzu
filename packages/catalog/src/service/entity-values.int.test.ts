/**
 * Integration tests of `readEntityValues` (055-workflow-approvals-and-composition, design D5): what
 * the rules of a workflow read of an entity, with the real PostgreSQL and its row level security.
 */
import { runMigrations, withTenantTransaction } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { authz } from './__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  type TestDb,
} from './__fixtures__/blueprint-test-helpers.js';
import { caller, teamSeeds } from './__fixtures__/team-test-helpers.js';
import { createBlueprintService } from './blueprints.js';
import { readEntityValues } from './entity-values.js';

const TEAM = 'payments';
const PROPERTIES = { tier: 'gold', replicas: 3 };

let ownerDb: TestDb;
let db: TestDb;
let tenantId: string;
let otherTenant: string;

/** The team `payments`, and components: `owned` by it, `orphan`, and `squad-owned` by a squad. */
async function seedTenant(title: string): Promise<string> {
  const pool = db.$client;
  const seeds = teamSeeds(pool, ownerDb);
  const blueprints = createBlueprintService({ pool, authz });
  const tenant = await seeds.newTenant(TEAM);
  const admin = caller(tenant, 'admin');
  const schema = {
    properties: {
      tier: { type: 'string', title: { en: 'Tier' } },
      replicas: { type: 'integer', title: { en: 'Replicas' } },
    },
    required: [],
  };
  const relations = { ownerTeam: { title: { en: 'Owner team' }, target: '_team' } };
  await blueprints.create(admin, { identifier: 'squad', title: { en: 'Squad' }, schema });
  for (const identifier of ['component', 'planted']) {
    await blueprints.create(admin, { identifier, title: { en: identifier }, schema, relations });
  }
  // The API refuses an `ownerTeam` of another blueprint (053), so it is planted.
  const planted = await ownerDb.$client.query(
    `update catalog_relation_definition d set target_blueprint_id = squad.id
     from catalog_blueprint squad, catalog_blueprint source
     where d.tenant_id = $1 and d.identifier = 'ownerTeam' and d.source_blueprint_id = source.id
       and source.tenant_id = $1 and source.identifier = 'planted'
       and squad.tenant_id = $1 and squad.identifier = 'squad'`,
    [tenant],
  );
  expect(planted.rowCount, 'precondition: one relation definition planted').toBe(1);

  const ownerTeam = { ownerTeam: TEAM };
  for (const [blueprint, identifier, properties, of] of [
    ['squad', TEAM, {}, {}],
    ['component', 'owned', PROPERTIES, ownerTeam],
    ['component', 'orphan', {}, {}],
    ['planted', 'squad-owned', {}, ownerTeam],
  ] as const) {
    const spec = { properties, relations: of };
    await seeds.entities.create(admin, { blueprint, identifier, title, spec });
  }
  return tenant;
}

beforeAll(async () => {
  ownerDb = connectAsOwner(databaseUrl());
  await runMigrations(ownerDb.$client);
  db = connect(databaseUrl());
  tenantId = await seedTenant('Its title');
  otherTenant = await seedTenant('Of another tenant');
}, 60_000);

afterAll(async () => {
  await endQuietly(db.$client);
  await endQuietly(ownerDb.$client);
});

interface ReadOptions {
  readonly blueprint?: string;
  readonly of?: string;
  /** The tenant of the transaction, and `of` when absent. */
  readonly session?: string;
}

function read(
  identifier: string,
  { blueprint = 'component', of = tenantId, session = of }: ReadOptions = {},
) {
  return withTenantTransaction(db.$client, { tenantId: session }, (client) =>
    readEntityValues(client, { tenantId: of, blueprint, identifier }),
  );
}

describe('readEntityValues (055 design D5)', () => {
  it('gives the title, the team that owns it and the properties', async () => {
    expect(await read('owned')).toStrictEqual({
      title: 'Its title',
      team: TEAM,
      properties: PROPERTIES,
    });
  });

  it('has no team without an owner', async () => {
    expect(await read('orphan')).toStrictEqual({ title: 'Its title', properties: {} });
  });

  it('has `null` when the owner is not a team, although it has the identifier of one', async () => {
    expect(await read('squad-owned', { blueprint: 'planted' })).toStrictEqual({
      title: 'Its title',
      team: null,
      properties: {},
    });
  });

  it('gives of each tenant only what is its own', async () => {
    expect(await read('owned', { of: otherTenant })).toMatchObject({ title: 'Of another tenant' });
    expect(await read('owned', { of: otherTenant, session: tenantId })).toBeUndefined();
  });

  it('gives nothing when the entity or its blueprint does not exist', async () => {
    expect(await read('missing')).toBeUndefined();
    expect(await read('owned', { blueprint: 'missing' })).toBeUndefined();
    // It exists, in another blueprint.
    expect(await read('owned', { blueprint: 'squad' })).toBeUndefined();
  });
});
