/**
 * Integration test for task 2.5 of 006-workflow-engine-core (design D7), against the real Cerbos
 * and the real database, through the entity service: the scenarios "A workflow in the history" and
 * "A reserved blueprint" of `specs/catalog-core/spec.md`, "A locked entity", and a blueprint that
 * the version does not name.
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
import { selectChangeEventActors } from '../../../catalog/src/service/__fixtures__/entity-b-test-helpers.js';
import { bootstrapSystemBlueprints } from '../../../catalog/src/service/system-blueprints.js';
import { graph, link, trigger } from '../definition/__fixtures__/definition.js';
import { parseDefinition, type WorkflowDefinition } from '../definition/parse.js';
import { workflowPrincipal } from './principal.js';

const WORKFLOW = 'deploy-service';
/** Two blueprints that the definition names, and one of the same shape that it does not. */
const NAMED = 'deployment';
const ALSO_NAMED = 'release';
const OTHER = 'service';
const LAUNCHER = { type: 'user', id: 'user-1' } as const;

/** A definition with one `UPSERT_ENTITY` for each blueprint. */
function definitionOf(...blueprints: readonly string[]): WorkflowDefinition {
  const nodes = blueprints.map((blueprintIdentifier, index) => ({
    identifier: `write-${String(index)}`,
    config: { type: 'UPSERT_ENTITY', blueprintIdentifier, mapping: { identifier: 'api' } },
  }));
  return parseDefinition(
    graph(
      [trigger('form'), ...nodes],
      nodes.map(({ identifier }) => link('form', identifier)),
    ),
  );
}

/** One that names `_user`, which `parseDefinition` refuses. */
function definitionOfUsers(): WorkflowDefinition {
  const definition = definitionOf(NAMED);
  return {
    ...definition,
    nodes: definition.nodes.map((node) =>
      node.config.type === 'UPSERT_ENTITY'
        ? { ...node, config: { ...node.config, blueprintIdentifier: '_user' } }
        : node,
    ),
  };
}

function entity(blueprint: string, title: string, locked = false) {
  const spec = { properties: locked ? { locked } : {}, relations: {} };
  return { blueprint, identifier: 'api', title, spec, mode: 'merge' as const };
}

/** The code of the refusal, or `undefined` when the operation ran. */
async function codeOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => (error as { code?: unknown }).code ?? error,
  );
}

describe('the principal of a workflow (design D7)', () => {
  const pool = connect(databaseUrl()).$client;
  const owner = connectAsOwner(databaseUrl());
  const entities = createEntityService({ pool, authz });
  const blueprints = createBlueprintService({ pool, authz });

  beforeAll(async () => {
    await runMigrations(owner.$client);
  });

  afterAll(async () => {
    await endQuietly(pool);
    await endQuietly(owner.$client);
  });

  const admin = (tenantId: string) => ({
    tenantId,
    actor: { type: 'user', id: 'admin-1' },
    principal: ADMIN_PRINCIPAL,
  });

  const stored = (tenantId: string, blueprint: string) =>
    entities.get(admin(tenantId), { blueprint, identifier: 'api' });

  /** A tenant with the three blueprints, and a run of a workflow that names two of them. */
  async function newRun() {
    const tenantId = randomTenantId();
    await bootstrapSystemBlueprints({ pool, authz }, tenantId);
    for (const identifier of [NAMED, ALSO_NAMED, OTHER]) {
      await blueprints.create(admin(tenantId), {
        identifier,
        title: { en: identifier },
        schema: {
          properties: { locked: { type: 'boolean', title: { en: 'Locked' } } },
          required: [],
        },
      });
    }
    const run = {
      tenantId,
      workflow: WORKFLOW,
      runId: randomUUID(),
      definition: definitionOf(NAMED, ALSO_NAMED, NAMED),
    };
    return { tenantId, run, actor: { type: 'workflow', id: `${WORKFLOW}:${run.runId}` } };
  }

  it('moderates each blueprint that its definition writes, once, and has nothing else', () => {
    const run = {
      tenantId: 'tenant-1',
      workflow: WORKFLOW,
      runId: randomUUID(),
      definition: definitionOf(NAMED, ALSO_NAMED, NAMED),
    };
    const actor = { type: 'workflow', id: `${WORKFLOW}:${run.runId}` };
    const principal = {
      roles: ['workflow'],
      teams: [],
      moderatedBlueprints: [NAMED, ALSO_NAMED],
    };

    expect(workflowPrincipal(run)).toEqual({ tenantId: 'tenant-1', actor, principal });
    expect(workflowPrincipal({ ...run, launchedBy: LAUNCHER })).toEqual({
      tenantId: 'tenant-1',
      actor: { ...actor, onBehalfOf: LAUNCHER },
      principal,
    });
  });

  it.each([
    { who: 'a person', launchedBy: LAUNCHER },
    { who: 'an agent', launchedBy: { type: 'agent', id: 'agent-1' } as const },
    { who: 'nobody', launchedBy: undefined },
  ])('A workflow in the history, launched by $who', async ({ launchedBy }) => {
    const { tenantId, run, actor } = await newRun();
    const workflow = workflowPrincipal({ ...run, ...(launchedBy && { launchedBy }) });

    await entities.upsert(workflow, entity(NAMED, 'Created'));
    await entities.upsert(workflow, entity(NAMED, 'Updated'));

    const { title, createdBy, updatedBy } = await stored(tenantId, NAMED);
    expect({ title, createdBy, updatedBy }).toEqual({
      title: 'Updated',
      createdBy: actor,
      updatedBy: actor,
    });
    const written = {
      actor_type: 'workflow',
      actor_id: actor.id,
      on_behalf_of_type: launchedBy?.type ?? null,
      on_behalf_of_id: launchedBy?.id ?? null,
    };
    expect(await selectChangeEventActors(owner, tenantId, 'api')).toMatchObject([
      { action: 'created', ...written },
      { action: 'updated', ...written },
    ]);
  });

  it.each([
    { name: 'A locked entity', blueprint: NAMED, locked: true },
    { name: 'An entity of a blueprint that the version does not name', blueprint: OTHER },
  ])('$name is refused and stays as it is', async ({ blueprint, locked }) => {
    const { tenantId, run } = await newRun();
    await entities.upsert(admin(tenantId), entity(blueprint, 'By hand', locked));
    const before = await stored(tenantId, blueprint);

    const update = entities.upsert(workflowPrincipal(run), entity(blueprint, 'Updated'));

    expect(await codeOf(update)).toBe('AUTH_FORBIDDEN');
    expect(await stored(tenantId, blueprint)).toEqual(before);
  });

  it('creating an entity of a blueprint that the version does not name is refused', async () => {
    const { tenantId, run } = await newRun();

    const create = entities.upsert(workflowPrincipal(run), entity(OTHER, 'Created'));

    expect(await codeOf(create)).toBe('AUTH_FORBIDDEN');
    expect(await codeOf(stored(tenantId, OTHER))).toBe('CATALOG_NOT_FOUND');
  });

  it.each([
    { name: 'that it does not name', definition: undefined, code: 'AUTH_FORBIDDEN' },
    {
      name: 'also if it named it',
      definition: definitionOfUsers(),
      code: 'CATALOG_RESERVED_IDENTIFIER',
    },
  ])('A reserved blueprint, $name: `_user` is refused', async ({ definition, code }) => {
    const { tenantId, run } = await newRun();
    const workflow = workflowPrincipal({ ...run, ...(definition && { definition }) });

    expect(await codeOf(entities.upsert(workflow, entity('_user', 'Created')))).toBe(code);
    expect(await codeOf(stored(tenantId, '_user'))).toBe('CATALOG_NOT_FOUND');
  });
});
