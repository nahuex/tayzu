/**
 * Integration tests for task 6.2 of 007-workflow-runs-and-execution (design D6): the runs that
 * changed an entity, and the entity and the links of a step. The scenarios are of "An entity says
 * which runs changed it" of `specs/workflows/spec.md`. The changes are written by the real entity
 * service, as a run does, and seeded only for volume and for odd actors.
 */
import { randomUUID } from 'node:crypto';

import { createEntityService } from '@tayzu/catalog';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  answer,
  definitionOf,
  openWorkflowWorld,
  person,
  WORKFLOW,
  type Caller,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import { ago, openManagedRuns, type ManagedRuns } from './__fixtures__/managed-runs.js';
import type { Json } from '../definition/__fixtures__/definition.js';
import { parseDefinition } from '../definition/parse.js';
import { workflowPrincipal } from '../engine/principal.js';

const TITLE = 'Deploy a service';
const API = { blueprint: 'service', entity: 'api' };
const MAX_CHANGES = 1000;
const MAX_RUNS = 100;

let world: WorkflowWorld;
let managed: ManagedRuns;
let entities: ReturnType<typeof createEntityService>;

beforeAll(async () => {
  world = openWorkflowWorld();
  managed = openManagedRuns();
  await world.prepare();
  entities = createEntityService({ pool: world.pool, authz: world.authz });
});
afterAll(async () => {
  await managed.close();
  await world.close();
});

async function openTenant() {
  const { tenantId, admin } = await world.openTenant();
  await world.seedWorkflows(tenantId, definitionOf());
  const run = (launchedBy?: Caller, columns: Json = {}) =>
    managed.run(tenantId, WORKFLOW, {
      state: 'succeeded',
      reason: null,
      failed_node: null,
      ...(launchedBy && {
        launched_by_type: launchedBy.actor.type,
        launched_by_id: launchedBy.actor.id,
      }),
      ...columns,
    });
  /** What `UPSERT_ENTITY` does in a run. Returns when it was. */
  const write = async (runId: string, identifier = 'api'): Promise<string> => {
    const by = workflowPrincipal({
      tenantId,
      workflow: WORKFLOW,
      runId,
      definition: parseDefinition(definitionOf()),
    });
    await entities.upsert(by, {
      blueprint: 'service',
      identifier,
      title: `Changed ${randomUUID()}`,
      spec: { properties: {} },
      mode: 'merge',
    });
    return managed.lastChangeAt(tenantId);
  };
  return { tenantId, admin, member: person(tenantId, { role: 'member' }), run, write };
}

const actorOf = (run: string) => ({ type: 'workflow', id: `${WORKFLOW}:${run}` });
const runsOf = async (caller: Caller, input: Json = API) =>
  (await world.workflows.listEntityRuns(caller, input)).items;
const idsOf = async (caller: Caller) => (await runsOf(caller)).map(({ run }) => run?.id);

describe('the runs of an entity (task 6.2)', () => {
  it('A member looks at a service: the workflow and when, and the id only of their own run', async () => {
    const { tenantId, admin, member, run, write } = await openTenant();
    const [ofAdmin, ofMember, ofNobody] = [
      await run(admin),
      await run(member, { state: 'running', finished_at: null }),
      await run(undefined, { trigger_type: 'event', trigger: 'changed' }),
    ];
    await write(ofAdmin);
    const nobodyAt = await write(ofNobody);
    const memberAt = await write(ofMember);
    // Each run once, where its last change is.
    const adminAt = await write(ofAdmin);
    // None of these is a run that changed `api`.
    await write(await run(admin), 'web');
    const other = await run(admin);
    await managed.history(tenantId, {
      by: [{ type: 'user', id: actorOf(other).id }, admin.actor, actorOf(randomUUID())],
    });
    await managed.history(tenantId, { by: [actorOf(other)], kind: 'blueprint' });

    const given = (changedAt: string, id: string, state = 'succeeded') => ({
      workflowTitle: TITLE,
      changedAt,
      run: { id, state },
    });
    expect(await runsOf(admin)).toEqual([
      given(adminAt, ofAdmin),
      given(memberAt, ofMember, 'running'),
      given(nobodyAt, ofNobody),
    ]);
    const seen = await world.workflows.listEntityRuns(member, API);
    expect(seen).toEqual({
      items: [
        { ...given(adminAt, ofAdmin), run: null },
        given(memberAt, ofMember, 'running'),
        { ...given(nobodyAt, ofNobody), run: null },
      ],
    });
    for (const id of [ofAdmin, ofNobody]) expect(JSON.stringify(seen)).not.toContain(id);
  });

  it('An entity that they cannot see, one that was deleted, and another organization', async () => {
    const { tenantId, admin, run, write } = await openTenant();
    await write(await run(admin));
    await world.addBlueprint(tenantId, 'library', {
      ownerTeam: { title: { en: 'Owner team' }, target: '_team' },
    });
    await entities.upsert(admin, {
      blueprint: 'library',
      identifier: 'ui',
      title: 'UI',
      spec: { properties: {}, relations: { ownerTeam: 'payments' } },
      mode: 'merge',
    });
    const by = [actorOf(await run(admin))];
    await managed.history(tenantId, { by, blueprint: 'library', identifier: 'ui' });
    // No role lets them see an entity: only their team does.
    const contractor = {
      ...person(tenantId),
      principal: { roles: ['contractor'], teams: ['payments'] },
    };
    const ui = { blueprint: 'library', entity: 'ui' };
    expect(await runsOf(contractor, ui)).toMatchObject([{ workflowTitle: TITLE, run: null }]);

    const missing = await answer(runsOf(contractor, { ...API, entity: 'missing' }));
    expect(missing).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    expect(await answer(runsOf(contractor))).toEqual(missing);
    expect(await answer(runsOf(admin, { ...API, blueprint: 'missing' }))).toMatchObject({
      code: 'CATALOG_NOT_FOUND',
    });
    // Another organization has an entity with the same name, and no run.
    expect(await runsOf((await openTenant()).admin)).toEqual([]);
    expect(await answer(runsOf(person(world.newTenant())))).toMatchObject({
      code: 'CATALOG_NOT_FOUND',
    });

    await entities.delete(admin, { blueprint: 'service', identifier: 'api' });
    expect(await answer(runsOf(admin))).toEqual(missing);
  });

  it('a system blueprint gives nothing, and an unknown field is refused', async () => {
    const { tenantId, admin, run } = await openTenant();
    const by = [actorOf(await run(admin))];
    await managed.history(tenantId, { by, blueprint: '_team', identifier: 'platform' });

    const team = { blueprint: '_team', entity: 'platform' };
    expect(await world.workflows.listEntityRuns(admin, team)).toEqual({ items: [] });
    expect(await answer(runsOf(admin, { ...API, tenantId }))).toMatchObject({
      code: 'CATALOG_VALIDATION_FAILED',
    });
  });

  it('reads the last 1,000 changes, and gives at most 100 runs', async () => {
    const { tenantId, admin, run } = await openTenant();
    const [older, old] = [await run(admin), await run(admin)];
    const people = Array.from({ length: MAX_CHANGES - 1 }, () => admin.actor);
    await managed.history(tenantId, { by: [older, old].map(actorOf), at: ago(60_000) });
    await managed.history(tenantId, { by: people, at: ago(30_000) });
    expect(await idsOf(admin)).toEqual([old]);

    const many: string[] = [];
    for (let count = 0; count <= MAX_RUNS; count += 1) many.push(await run(admin));
    await managed.history(tenantId, { by: many.map(actorOf) });
    // The first one of them is the one that has no place.
    expect(await idsOf(admin)).toEqual(many.slice(1).toReversed());
  });
});

describe('the entity and the links of a step (task 6.2)', () => {
  it('only a step that wrote an entity says which one, and the links are its own and then the received', async () => {
    const { tenantId, admin, run } = await openTenant();
    const output = { blueprint: 'service', identifier: 'api', outcome: 'updated' };
    const [own, received] = [['https://a.example.com/1'], ['https://b.example.com/2']];
    const id = await run(admin);
    await managed.node(tenantId, id, 'record', { state: 'failed', output });
    await managed.node(tenantId, id, 'record', { attempt: 2, output, started_at: ago(300_000) });
    await managed.node(tenantId, id, 'record', {
      attempt: 3,
      output: { blueprint: 'service' },
      started_at: ago(200_000),
    });
    // The receiver of a webhook can answer anything.
    await managed.node(tenantId, id, 'deploy', {
      output,
      links: { own, received },
      started_at: ago(100_000),
    });
    await managed.node(tenantId, id, 'deploy', {
      attempt: 2,
      links: { received },
      started_at: ago(50_000),
    });

    const { nodes } = await world.workflows.getRun(admin, { run: id });
    expect(nodes.map(({ node, attempt, entity, links }) => [node, attempt, entity, links])).toEqual(
      [
        ['record', 1, null, []],
        ['record', 2, { blueprint: 'service', identifier: 'api' }, []],
        ['record', 3, null, []],
        ['deploy', 1, null, [...own, ...received]],
        ['deploy', 2, null, received],
      ],
    );
  });
});
