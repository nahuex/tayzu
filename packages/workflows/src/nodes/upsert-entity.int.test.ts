/**
 * Integration tests for task 6.2 of 006-workflow-engine-core (design D7, D8): writing an entity,
 * through `executeRun` with the real PostgreSQL, Cerbos, jq and entity service. The scenarios are of
 * `specs/workflows/spec.md`.
 */
import { CatalogError, createBlueprintService, createEntityService } from '@tayzu/catalog';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  ADMIN_PRINCIPAL,
  authz,
} from '../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import { randomTenantId } from '../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import { bootstrapSystemBlueprints } from '../../../catalog/src/service/system-blueprints.js';
import type { Json } from '../definition/__fixtures__/definition.js';
import { chain, entity, gate, type RunSeed } from '../engine/__fixtures__/engine-world.js';
import { type NodeWorld, openNodeWorld } from './__fixtures__/node-world.js';
import { createUpsertEntityExecutor } from './upsert-entity.js';

type Entities = ReturnType<typeof createEntityService>;

const BLUEPRINT = 'service';
const MEMBER = { type: 'user', id: 'member-1' } as const;
/** A template that gives null. */
const NOTHING = '{{ null }}';

let world: NodeWorld;
let entities: Entities;

beforeAll(async () => {
  world = await openNodeWorld();
  entities = createEntityService({ pool: world.db.app, authz });
}, 120_000);

afterAll(async () => {
  await world.db.close();
});

beforeEach(async () => {
  await world.reset();
});

const admin = (tenantId: string) => ({
  tenantId,
  actor: { type: 'user', id: 'admin-1' },
  principal: ADMIN_PRINCIPAL,
});

/** A tenant with two teams and the blueprint `service`. */
async function newTenant(): Promise<string> {
  const pool = world.db.app;
  const tenantId = randomTenantId();
  await bootstrapSystemBlueprints({ pool, authz }, tenantId);
  const system = { ...admin(tenantId), actor: { type: 'system', id: 'seed' } };
  for (const identifier of ['platform', 'payments']) {
    await entities.create(system, { blueprint: '_team', identifier, title: identifier });
  }
  await createBlueprintService({ pool, authz }).create(admin(tenantId), {
    identifier: BLUEPRINT,
    title: { en: 'Service' },
    schema: {
      properties: {
        replicas: { type: 'number', title: { en: 'Replicas' } },
        link: { type: 'string', title: { en: 'Link' } },
        locked: { type: 'boolean', title: { en: 'Locked' } },
      },
      required: [],
    },
    relations: {
      ownerTeam: { title: { en: 'Owner team' }, target: '_team' },
      parent: { title: { en: 'Parent' }, target: BLUEPRINT },
    },
  });
  return tenantId;
}

interface Written {
  readonly title?: string;
  readonly icon?: string;
  readonly properties?: Json;
  readonly relations?: Json;
}

/** What an administrator wrote by hand. */
async function byHand(tenantId: string, identifier: string, written: Written = {}): Promise<void> {
  const { title = 'By hand', icon, properties = {}, relations = {} } = written;
  await entities.create(admin(tenantId), {
    blueprint: BLUEPRINT,
    identifier,
    title,
    ...(icon !== undefined && { icon }),
    spec: { properties, relations },
  });
}

const entityOf = (tenantId: string, identifier = 'api') =>
  entities.get(admin(tenantId), { blueprint: BLUEPRINT, identifier });

/** The identifiers of all the entities of `service`. */
async function identifiersOf(tenantId: string): Promise<readonly string[]> {
  const { rows } = await world.db.owner.query<{ identifier: string }>(
    `select e.identifier from catalog_entity e
       join catalog_blueprint b on b.tenant_id = e.tenant_id and b.id = e.blueprint_id
      where e.tenant_id = $1 and b.identifier = $2 order by e.identifier`,
    [tenantId, BLUEPRINT],
  );
  return rows.map(({ identifier }) => identifier);
}

async function historyOf(tenantId: string, identifier: string): Promise<readonly unknown[]> {
  const { rows } = await world.db.owner.query<Json>(
    `select action, actor_type, actor_id, on_behalf_of_type, on_behalf_of_id
       from catalog_change_event where tenant_id = $1 and resource_identifier = $2 order by seq`,
    [tenantId, identifier],
  );
  return rows;
}

const executors = (service: Entities = entities) => ({
  UPSERT_ENTITY: createUpsertEntityExecutor({ entities: service }),
});

/** Executes a run with one node, `write`. */
async function write(
  tenantId: string,
  mapping: Json,
  {
    service,
    config,
    ...seed
  }: Partial<RunSeed> & { readonly service?: Entities; readonly config?: Json } = {},
) {
  const definition = chain(entity('write', { mapping, ...config }));
  const { runId } = await world.queued(definition, { tenantId, ...seed });
  await world.work(executors(service));
  const { run, nodes } = await world.stored(runId);
  return { runId, run, node: nodes['write'] };
}

function expectFailed({ run, node }: Awaited<ReturnType<typeof write>>, reason: string, more = {}) {
  expect(run).toMatchObject({ state: 'failed', reason, failed_node: 'write' });
  expect(node).toMatchObject({ state: 'failed', reason });
  expect(node?.output).toEqual({ ...more, error: { reason } });
}

describe('6.2 writing an entity', () => {
  it('can execute again', () => {
    expect(executors().UPSERT_ENTITY.repeatable).toBe(true);
  });

  it('Who changed it: the history names the workflow, the run and the member', async () => {
    const tenantId = await newTenant();

    const { runId, run } = await write(tenantId, { identifier: 'api' }, { launchedBy: MEMBER });

    expect(run.state).toBe('succeeded');
    expect(await historyOf(tenantId, 'api')).toEqual([
      {
        action: 'created',
        actor_type: 'workflow',
        actor_id: `graph:${runId}`,
        on_behalf_of_type: MEMBER.type,
        on_behalf_of_id: MEMBER.id,
      },
    ]);
  });

  it.each([
    ['a person', 'event', [MEMBER], false],
    ['nobody, for a schedule', 'schedule', null, false],
    ['a person and somebody not known', 'event', [MEMBER], true],
  ] as const)(
    'the change keeps who caused its run: %s (060 task 3.6)',
    async (_who, triggerType, by, unknown) => {
      const tenantId = await newTenant();
      const definition = chain(entity('write'));
      const { runId } = await world.queued(definition, { tenantId, triggerType });
      await world.db.owner.query(
        'update workflow_run set caused_by = $2, cause_unknown = $3 where id = $1',
        [runId, by && JSON.stringify(by), unknown],
      );

      await world.work(executors());

      expect((await world.stored(runId)).run.state).toBe('succeeded');
      const { rows } = await world.db.owner.query(
        `select actor_id, cause from catalog_change_event
          where tenant_id = $1 and resource_identifier = 'api'`,
        [tenantId],
      );
      expect(rows).toEqual([{ actor_id: `graph:${runId}`, cause: { by, unknown } }]);
    },
  );

  it('What the member could not do: the entity of another team changes', async () => {
    const tenantId = await newTenant();
    await byHand(tenantId, 'api', { relations: { ownerTeam: 'payments' } });
    const member = {
      tenantId,
      actor: MEMBER,
      principal: { roles: ['member'], teams: ['platform'] },
    };
    const spec = { properties: { replicas: 5 }, relations: {} };
    await expect(
      entities.upsert(member, {
        ...{ blueprint: BLUEPRINT, identifier: 'api', title: 'By hand' },
        ...{ spec, mode: 'merge' },
      }),
    ).rejects.toMatchObject({ code: 'AUTH_FORBIDDEN' });

    const mapping = { identifier: 'api', properties: { replicas: 5 } };
    const { run } = await write(tenantId, mapping, { launchedBy: MEMBER });

    expect(run.state).toBe('succeeded');
    expect((await entityOf(tenantId)).spec).toEqual({
      properties: { replicas: 5 },
      relations: { ownerTeam: 'payments' },
    });
  });

  it('A worker that dies while it writes an entity: there is one entity and one change', async () => {
    const tenantId = await newTenant();
    // Without an identifier, so that the second time could give it another one.
    const definition = chain(entity('write', { mapping: { properties: { replicas: 5 } } }));
    const { runId } = await world.queued(definition, { tenantId });
    const written = gate();
    const dying = world.work(
      executors({
        ...entities,
        create: async (...args) => {
          const created = await entities.create(...args);
          await written.pass();
          return created;
        },
      }),
    );
    await Promise.race([written.reached, dying]);
    const before = (await world.stored(runId)).nodes['write'];
    expect(before?.state).toBe('started');

    world.loseTheLease();
    await world.work(executors(), 1);
    const ended = await world.stored(runId);
    written.open();
    await dying;

    const identifier = before?.id ?? '';
    expect(ended.run.state).toBe('succeeded');
    expect(ended.nodes['write']).toMatchObject({
      id: identifier,
      state: 'succeeded',
      output: { blueprint: BLUEPRINT, identifier, outcome: 'unchanged' },
    });
    expect(await world.stored(runId)).toEqual(ended);
    expect(await identifiersOf(tenantId)).toEqual([identifier]);
    expect(await historyOf(tenantId, identifier)).toHaveLength(1);
  });

  it('A locked entity: the node fails and the entity stays as it was', async () => {
    const tenantId = await newTenant();
    await byHand(tenantId, 'api', { properties: { locked: true, replicas: 1 } });
    const before = await entityOf(tenantId);

    const result = await write(tenantId, { identifier: 'api', properties: { replicas: 5 } });

    expectFailed(result, 'entity_locked');
    expect(await entityOf(tenantId)).toEqual(before);
  });

  it('The type of a value: the entity gets the number 3, not a text', async () => {
    const tenantId = await newTenant();
    const properties = {
      replicas: '{{ .outputs.trigger.replicas }}',
      link: 'https://example.com/{{ .outputs.trigger.replicas }}',
    };

    await write(tenantId, { identifier: 'api', properties }, { triggerOutput: { replicas: 3 } });

    expect((await entityOf(tenantId)).spec.properties).toEqual({
      replicas: 3,
      link: 'https://example.com/3',
    });
  });

  it('says whether it created, updated or changed nothing', async () => {
    const tenantId = await newTenant();
    const outputs: unknown[] = [];
    for (const replicas of [1, 2, 2]) {
      // The workflow of the turn before has the same identifier.
      await world.reset();
      const { node } = await write(tenantId, { identifier: 'api', properties: { replicas } });
      outputs.push(node?.output);
    }

    expect(outputs).toEqual(
      ['created', 'updated', 'unchanged'].map((outcome) => ({
        blueprint: BLUEPRINT,
        identifier: 'api',
        outcome,
      })),
    );
    expect(await historyOf(tenantId, 'api')).toHaveLength(2);
  });

  it('writes the title as a text, the icon and the owner team', async () => {
    const tenantId = await newTenant();
    const title = '{{ .outputs.trigger.replicas }}';

    await write(tenantId, { identifier: 'api', title, icon: 'Rocket', team: 'platform' });

    expect(await entityOf(tenantId)).toMatchObject({
      title: '3',
      icon: 'Rocket',
      spec: { relations: { ownerTeam: 'platform' } },
    });
  });

  it('null leaves the title and the icon, and removes a property and a relation', async () => {
    const tenantId = await newTenant();
    await byHand(tenantId, 'parent');
    await byHand(tenantId, 'api', {
      title: 'The API',
      icon: 'Rocket',
      properties: { replicas: 1, link: 'https://example.com/' },
      relations: { parent: 'parent', ownerTeam: 'payments' },
    });

    const { run } = await write(tenantId, {
      identifier: 'api',
      title: NOTHING,
      icon: NOTHING,
      properties: { link: NOTHING },
      relations: { parent: NOTHING },
    });

    expect(run.state).toBe('succeeded');
    expect(await entityOf(tenantId)).toMatchObject({ title: 'The API', icon: 'Rocket' });
    expect((await entityOf(tenantId)).spec).toEqual({
      properties: { replicas: 1 },
      relations: { ownerTeam: 'payments' },
    });
  });

  it.each([
    ['null', NOTHING],
    ['empty', '{{ "" }}'],
  ])('an identifier that gives %s is not replaced by another', async (_name, identifier) => {
    const tenantId = await newTenant();

    expectFailed(await write(tenantId, { identifier }), 'entity_invalid', { field: 'identifier' });
    expect(await identifiersOf(tenantId)).toEqual([]);
  });

  it.each([
    ['entity_invalid', { properties: { replicas: 'many' } }, 'properties.replicas'],
    ['target_not_found', { relations: { parent: 'nobody' } }, 'relations.parent'],
  ])('says which part is wrong: %s', async (reason, mapping, field) => {
    const tenantId = await newTenant();

    expectFailed(await write(tenantId, { identifier: 'api', ...mapping }), reason, { field });
    expect(await identifiersOf(tenantId)).toEqual([]);
  });

  it('a blueprint that does not exist any more', async () => {
    const tenantId = await newTenant();
    const config = { blueprintIdentifier: 'deleted' };

    expectFailed(await write(tenantId, { identifier: 'api' }, { config }), 'blueprint_not_found');
  });

  it.each([
    ['entity_conflict', new CatalogError('CATALOG_ALREADY_EXISTS', 'It exists')],
    ['entity_forbidden', Object.assign(new Error('Refused'), { code: 'AUTH_FORBIDDEN' })],
  ])('a catalog that keeps refusing it: %s', async (reason, refusal) => {
    const tenantId = await newTenant();
    const service = { ...entities, create: () => Promise.reject(refusal) };

    expectFailed(await write(tenantId, { identifier: 'api' }, { service }), reason);
  });
});
