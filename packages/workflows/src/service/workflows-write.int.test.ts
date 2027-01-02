/**
 * Integration tests for tasks 4.1 to 4.3 of 006-workflow-engine-core (design D2, D12): creating,
 * changing and deleting a workflow, with its versions, its triggers and its entity of `_workflow`.
 * They cover "A first workflow", "A node that is not supported", "A name that does not exist",
 * "Over a limit" and "Two administrators at once" of `specs/workflows/spec.md`.
 */
import { createEntityService } from '@tayzu/catalog';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  answer,
  codeOf,
  codesOf,
  definitionOf,
  manual,
  NOTHING_STORED,
  openWorkflowWorld,
  person,
  securityEvent,
  simple,
  WORKFLOW,
  type Break,
  type Caller,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import { authz } from '../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import { changed, MARKER, type Json } from '../definition/__fixtures__/definition.js';

const BREAKS: readonly Break[] = ['after the entity', 'at the triggers', 'at the commit'];
const FORM = '/nodes/0/config';
const EVENT = '/nodes/4/config';
const SCHEDULE = '/nodes/5/config';

let world: WorkflowWorld;

beforeAll(async () => {
  world = openWorkflowWorld();
  await world.prepare();
});
beforeEach(async () => {
  await world.reset();
});
afterAll(async () => {
  await world.close();
});

/** A tenant with the workflow of `definition`, and nothing seen of its creation. */
async function created(definition = definitionOf()) {
  const tenant = await world.openTenant();
  await world.workflows.create(tenant.admin, { definition });
  await world.reset();
  const update = (change: Json, caller: Caller = tenant.admin, from = world.workflows) =>
    from.update(caller, { workflow: WORKFLOW, definition, expectedVersion: 1, ...change });
  return { ...tenant, definition, update };
}

describe('creating a workflow (task 4.1)', () => {
  it('A first workflow', async () => {
    const { admin, tenantId } = await world.openTenant();
    // The people of the permissions are not checked.
    const permissions = { teams: ['payments'], users: ['nobody@example.com'] };
    const definition = definitionOf({ permissions }, manual('again'));
    await world.reset();

    const saved = await world.workflows.create(admin, { definition });

    expect(saved).toMatchObject({
      identifier: WORKFLOW,
      title: 'Deploy a service',
      version: 1,
      lastProblem: null,
      skippedEvents: 0,
      definition,
      forms: [{ identifier: 'form' }, { identifier: 'again', inputs: [] }],
    });
    expect(new Date(saved.createdAt).toISOString()).toBe(saved.createdAt);
    expect(await world.workflows.get(admin, { workflow: WORKFLOW })).toEqual(saved);

    const { versions, triggers, entities } = await world.stored(tenantId);
    expect(versions).toMatchObject([{ version: 1, definition, created_by_id: admin.actor.id }]);
    expect(triggers).toMatchObject([
      { identifier: 'again', type: 'manual', published: true },
      { identifier: 'changed', type: 'event', blueprint_identifier: 'service' },
      { identifier: 'form', type: 'manual', published: true },
      { identifier: 'nightly', type: 'schedule' },
    ]);
    expect(entities).toMatchObject([
      {
        identifier: WORKFLOW,
        title: 'Deploy a service',
        icon: 'Rocket',
        owner_team: 'platform',
        spec_properties: { description: 'Deploys and records it' },
      },
    ]);
    const { triggers: kinds } = entities[0]?.['spec_properties'] as { triggers: string[] };
    expect(kinds.toSorted()).toEqual(['event', 'manual', 'schedule']);
    expect(await world.history(tenantId, WORKFLOW)).toEqual([
      {
        action: 'created',
        actor_type: 'system',
        actor_id: 'workflows',
        on_behalf_of_type: 'user',
        on_behalf_of_id: admin.actor.id,
      },
    ]);

    // jq can take seconds: it runs with no connection held.
    expect(world.seen.heldInJq.length).toBeGreaterThan(0);
    expect(new Set(world.seen.heldInJq)).toEqual(new Set([0]));
    expect(await world.events()).toEqual({
      security: [securityEvent('changed', admin)],
      written: [WORKFLOW],
    });
    const telemetry = await world.telemetry();
    expect(telemetry).toContain('workflows.create');
    for (const text of [MARKER, 'Deploy a service', 'replicas']) {
      expect(telemetry).not.toContain(text);
    }
  });

  it('makes the blueprint `_workflow` in a new tenant, also with two at once', async () => {
    const { admin, tenantId } = await world.openTenant();
    const names = ['first', 'second'];
    const both = names.map((name) =>
      world.workflows.create(person(tenantId), { definition: simple(name) }),
    );

    expect(await codesOf(both)).toEqual(['ok', 'ok']);
    const { entities } = await world.stored(tenantId);
    expect(entities.map(({ identifier }) => identifier)).toEqual(names);
    const blueprint = await world.blueprints.get(admin, { identifier: '_workflow' });
    expect(blueprint).toMatchObject({
      title: { en: 'Workflow' },
      schema: {
        properties: {
          description: { type: 'string' },
          triggers: {
            type: 'array',
            items: { enum: ['manual', 'event', 'schedule', 'workflow', 'run'] },
          },
        },
      },
      relations: { ownerTeam: { target: '_team', required: false } },
    });
  });

  it('refuses an identifier that is in use, also with two at once', async () => {
    const { admin, tenantId } = await world.openTenant();
    const create = () => world.workflows.create(admin, { definition: simple(WORKFLOW) });

    expect(await codesOf([create(), create()])).toEqual(['CATALOG_ALREADY_EXISTS', 'ok']);
    expect(await codeOf(create())).toBe('CATALOG_ALREADY_EXISTS');
    expect((await world.stored(tenantId)).versions).toHaveLength(1);
    expect((await world.events()).security).toHaveLength(1);
  });

  it('refuses the workflow 101 of a tenant', async () => {
    const { admin, tenantId } = await world.openTenant();
    const names = Array.from({ length: 100 }, (_, index) => `w-${String(index)}`);
    await world.seedWorkflows(tenantId, ...names.map((name) => simple(name)));

    const create = world.workflows.create(admin, { definition: simple(WORKFLOW) });
    expect(await answer(create)).toMatchObject({
      code: 'CATALOG_LIMIT_EXCEEDED',
      details: { limit: 'workflows.maxPerTenant' },
    });
  });

  it.each(BREAKS)('leaves neither the workflow nor its entity when it fails %s', async (at) => {
    const { admin, tenantId } = await world.openTenant();
    // The blueprint is there, so that what fails is the save.
    await world.workflows.create(admin, { definition: simple('other') });
    const before = await world.stored(tenantId);
    await world.reset();

    await world.broken(at, (from) => from.create(admin, { definition: definitionOf() }));

    expect(await world.stored(tenantId)).toEqual(before);
    expect(await world.events()).toEqual({ security: [], written: [] });
  });

  describe('stores nothing of a definition that is refused', () => {
    let admin: Caller;

    beforeAll(async () => {
      ({ admin } = await world.openTenant());
    });

    it.each([
      ['A node that is not supported', '/nodes/1/config/type', 'INTEGRATION_ACTION'],
      ['An expression that does not compile', '/nodes/1/config/outlets/0/expression', '.a |'],
      ['the blueprint of an action', '/nodes/3/config/blueprintIdentifier', MARKER],
      ['the blueprint of an event', `${EVENT}/event/blueprintIdentifier`, MARKER],
      ['the blueprint of an input', `${FORM}/userInputs/properties/service/blueprint`, MARKER],
      ['a secret', '/nodes/2/config/headers/Authorization', `{{ .secrets["${MARKER}"] }}`],
      ['the owner team', '/ownerTeam', MARKER],
      ['a team that may launch it', `${FORM}/permissions/teams/0`, MARKER],
    ])('A name that does not exist, or a wrong part: %s', async (_what, pointer, value) => {
      const definition = changed(definitionOf(), pointer, value);
      const given = await answer(world.workflows.create(admin, { definition }));

      expect(given).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        issues: [{ path: `/definition${pointer}` }],
      });
      expect(JSON.stringify(given)).not.toContain(MARKER);
      expect(await world.stored(admin.tenantId)).toEqual(NOTHING_STORED);
      expect(await world.events()).toEqual({ security: [], written: [] });
    });

    // 010 tasks 2.3 and 2.4.
    it.each<[string, string, unknown, string]>([
      [
        'a property in the filter of a list',
        '/dataset',
        { combinator: 'and', rules: [{ property: MARKER, operator: '=', value: 'x' }] },
        '/dataset/rules/0/property',
      ],
      [
        'an operator that its property does not take, for a value that comes later',
        '/dataset',
        {
          combinator: 'and',
          rules: [
            { property: '$title', operator: '=', value: 'x' },
            {
              property: '$createdAt',
              operator: 'contains',
              value: { jqQuery: '.trigger.by.user.email' },
            },
          ],
        },
        '/dataset/rules/1/operator',
      ],
    ])('A list of entities that cannot work: %s', async (_what, pointer, value, at) => {
      const service = `${FORM}/userInputs/properties/service`;
      const definition = changed(definitionOf(), service + pointer, value);
      const given = await answer(world.workflows.create(admin, { definition }));

      expect(given).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        issues: [{ path: `/definition${service}${at}` }],
      });
      expect(JSON.stringify(given)).not.toContain(MARKER);
      expect(await world.stored(admin.tenantId)).toEqual(NOTHING_STORED);
    });

    it('A form that is offered where a blueprint that does not exist is created', async () => {
      const contexts = [{ on: 'CREATE_ENTITY', blueprintIdentifier: MARKER }];
      const definition = definitionOf({ contexts });
      expect(await answer(world.workflows.create(admin, { definition }))).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        issues: [{ path: `/definition${FORM}/contexts/0/blueprintIdentifier` }],
      });
    });

    it('Over a limit', async () => {
      const triggers = Array.from({ length: 11 }, (_, index) => manual(`t-${String(index)}`));
      const create = world.workflows.create(admin, { definition: definitionOf({}, ...triggers) });

      expect(await codeOf(create)).toBe('CATALOG_LIMIT_EXCEEDED');
      expect(world.seen.heldInJq).toEqual([]);
    });
  });
});

it('saves a form with everything of 010, as it was written', async () => {
  const { admin } = await world.openTenant();
  const fits = {
    combinator: 'and',
    rules: [{ property: '$title', operator: 'contains', value: { jqQuery: '.form.name' } }],
  };
  const text = { type: 'string' };
  const definition = simple('answers', {
    userInputs: {
      properties: {
        name: text,
        service: { type: 'string', format: 'entity', blueprint: 'service', dataset: fits },
      },
      steps: [
        { title: 'One', order: ['name'] },
        {
          title: 'Two',
          order: ['service'],
          validations: [{ constraint: '.form.service != null', message: 'Choose one' }],
        },
      ],
    },
    contexts: [
      { on: 'ENTITY', userInput: 'service' },
      { on: 'CREATE_ENTITY', blueprintIdentifier: 'service' },
    ],
    variant: 'ALERT',
  });
  expect(await world.workflows.create(admin, { definition })).toMatchObject({ definition });
});

it('gives the forms that are not published, with no expression of them (010 task 6.4)', async () => {
  const { admin } = await world.openTenant();
  const hidden = { jqQuery: `"${MARKER}"` };
  const text = { type: 'string', title: 'Name' };
  const form = {
    published: false,
    userInputs: {
      properties: {
        name: { ...text, default: hidden, visible: hidden, disabled: hidden, readOnly: hidden },
        service: {
          ...{ type: 'string', format: 'entity', blueprint: 'service' },
          dataset: {
            combinator: 'and',
            rules: [{ property: '$title', operator: '=', value: hidden }],
          },
        },
      },
      order: ['name', 'service'],
      validations: [{ constraint: hidden.jqQuery, message: 'Does not fit' }],
    },
  };
  const definition = simple(WORKFLOW, form);
  const inputs = [{ identifier: 'name' }, { identifier: 'service' }];

  const made = await world.workflows.create(admin, { definition });
  const changedOne = await world.workflows.update(admin, {
    ...{ workflow: WORKFLOW, expectedVersion: 1 },
    definition: { ...definition, title: 'Another title' },
  });
  const read = await world.workflows.get(admin, { workflow: WORKFLOW });

  for (const { forms } of [made, changedOne, read]) {
    expect(forms).toMatchObject([{ identifier: 'form', isLive: true, inputs }]);
    for (const secret of [MARKER, 'jqQuery']) expect(JSON.stringify(forms)).not.toContain(secret);
  }
});

describe('changing a workflow (task 4.2)', () => {
  it('makes a version, and its triggers and its entity follow', async () => {
    const { admin, tenantId, definition, update } = await created();
    const next: Json = { ...simple(WORKFLOW), title: 'Another title' };
    const before = await world.workflows.get(admin, { workflow: WORKFLOW });
    const colleague = person(tenantId);

    const saved = await update({ definition: next }, colleague);

    expect(saved).toMatchObject({ version: 2, title: 'Another title', definition: next });
    expect(saved.forms).toMatchObject([{ identifier: 'form', inputs: [] }]);
    expect(saved.definition).not.toEqual(definition);
    expect(saved.createdAt).toBe(before.createdAt);
    expect(await world.workflows.get(admin, { workflow: WORKFLOW })).toEqual(saved);
    const { workflows, triggers, entities } = await world.stored(tenantId);
    expect(workflows).toMatchObject([
      { created_by_id: admin.actor.id, updated_by_id: colleague.actor.id },
    ]);
    expect(triggers.map(({ identifier }) => identifier)).toEqual(['form']);
    expect(entities).toMatchObject([
      {
        title: 'Another title',
        icon: null,
        owner_team: null,
        spec_properties: { triggers: ['manual'] },
      },
    ]);
    expect(entities[0]?.['spec_properties']).not.toHaveProperty('description');
    expect(await world.history(tenantId, WORKFLOW)).toMatchObject([
      { action: 'created', on_behalf_of_id: admin.actor.id },
      { action: 'updated', actor_id: 'workflows', on_behalf_of_id: colleague.actor.id },
    ]);
    expect(await world.events()).toEqual({
      security: [securityEvent('changed', colleague)],
      written: [WORKFLOW],
    });
  });

  it('Two administrators at once', async () => {
    const { admin, tenantId, definition, update } = await created();
    await update({ expectedVersion: 1 });
    await update({ expectedVersion: 2 });
    // Alone, so nobody else has a connection.
    expect(new Set(world.seen.heldInJq)).toEqual(new Set([0]));
    await world.reset();

    const both = [admin, person(tenantId)].map((caller, index) => {
      const change = { ...definition, title: `Title ${String(index)}` };
      return update({ expectedVersion: 3, definition: change }, caller);
    });

    expect(await codesOf(both)).toEqual(['CATALOG_VERSION_CONFLICT', 'ok']);
    expect(await codeOf(update({ expectedVersion: 3 }))).toBe('CATALOG_VERSION_CONFLICT');
    expect(await world.workflows.get(admin, { workflow: WORKFLOW })).toMatchObject({ version: 4 });
    const { security, written } = await world.events();
    expect([security.length, written.length]).toEqual([1, 1]);
  });

  it.each(['waiting', 'succeeded'])(
    'keeps the version of a run that is %s, and deletes the others',
    async (state) => {
      const { tenantId, update } = await created();
      await update({ expectedVersion: 1 });
      await world.seedRuns(tenantId, WORKFLOW, { version: 2, state });
      await update({ expectedVersion: 2 });
      await update({ expectedVersion: 3 });

      const { versions } = await world.stored(tenantId);
      expect(versions.map(({ version }) => version)).toEqual([2, 4]);
    },
  );

  it.each([
    ['another identifier', { definition: definitionOfAnother() }, '/definition/identifier'],
    [
      'a wrong definition',
      { definition: changed(definitionOf(), '/ownerTeam', 'nobody') },
      '/definition/ownerTeam',
    ],
    ['no version', { expectedVersion: undefined }, '/expectedVersion'],
    ['a version that is a text', { expectedVersion: '1' }, '/expectedVersion'],
  ])('changes nothing with %s', async (_what, change, path) => {
    const { tenantId, update } = await created();
    const before = await world.stored(tenantId);

    expect(await answer(update(change))).toMatchObject({
      code: 'CATALOG_VALIDATION_FAILED',
      issues: [{ path }],
    });
    expect(await world.stored(tenantId)).toEqual(before);
    expect(await world.events()).toEqual({ security: [], written: [] });
  });

  it.each(BREAKS)('changes neither the workflow nor its entity when it fails %s', async (at) => {
    const { admin, tenantId, definition, update } = await created();
    const before = await world.stored(tenantId);

    const next = { ...definition, title: 'Another title' };
    await world.broken(at, (from) => update({ definition: next }, admin, from));

    expect(await world.stored(tenantId)).toEqual(before);
    expect(await world.events()).toEqual({ security: [], written: [] });
  });

  const unpublished = changed(
    changed(definitionOf(), `${EVENT}/published`, false),
    `${SCHEDULE}/published`,
    false,
  );
  const others = changed(
    changed(definitionOf(), `${EVENT}/event/blueprintIdentifier`, 'release'),
    `${SCHEDULE}/cron`,
    '0 9 * * *',
  );
  it.each([
    ['were published keep', definitionOf(), definitionOf(), '2030-01-01T08:00:00.000Z'],
    ['are for something else start', definitionOf(), others, '2030-01-03T09:00:00.000Z'],
    ['were not published start', unpublished, definitionOf(), '2030-01-03T08:00:00.000Z'],
  ])('the event and the schedule that %s their place', async (what, first, second, nextAt) => {
    let now = '2030-01-01T00:00:00Z';
    const from = world.service({ now: () => new Date(now) });
    const { admin, tenantId } = await world.openTenant();
    const places = async () => {
      const { triggers } = await world.stored(tenantId);
      const [event, , schedule] = triggers;
      return [event?.['after_seq'], schedule?.['next_at']];
    };

    await from.create(admin, { definition: first });
    const saved = await world.lastChangeSeq(tenantId);
    expect(await places()).toEqual([saved, new Date('2030-01-01T08:00:00Z')]);

    await world.addBlueprint(tenantId, 'release');
    now = '2030-01-03T00:00:00Z';
    await from.update(admin, { workflow: WORKFLOW, definition: second, expectedVersion: 1 });

    const afterSeq = what.endsWith('keep') ? saved : await world.lastChangeSeq(tenantId);
    expect(await places()).toEqual([afterSeq, new Date(nextAt)]);
  });
});

function definitionOfAnother(): Json {
  return { ...definitionOf(), identifier: 'another' };
}

describe('deleting a workflow (task 4.3)', () => {
  it.each(['queued', 'running', 'waiting'])('is refused with a run that is %s', async (state) => {
    const { admin, tenantId } = await created();
    await world.seedRuns(tenantId, WORKFLOW, { state });
    const before = await world.stored(tenantId);

    expect(await answer(world.workflows.delete(admin, { workflow: WORKFLOW }))).toMatchObject({
      code: 'WORKFLOW_IN_USE',
      details: { reason: 'runs_in_progress' },
    });
    expect(await world.stored(tenantId)).toEqual(before);
    expect(await world.events()).toEqual({ security: [], written: [] });
  });

  it('takes its versions, triggers, runs and entity, and nothing of another one', async () => {
    const { admin, tenantId } = await created();
    await world.workflows.create(admin, { definition: simple('other') });
    for (const state of ['succeeded', 'failed']) {
      const [run] = await world.seedRuns(tenantId, WORKFLOW, { state });
      await world.seedNode(tenantId, run, 'check', { ageSeconds: 60 });
    }
    await world.reset();

    expect(await world.workflows.delete(admin, { workflow: WORKFLOW })).toBeUndefined();

    const left = await world.stored(tenantId);
    expect(left).toMatchObject({
      workflows: [{ identifier: 'other' }],
      versions: [{ version: 1 }],
      triggers: [{ identifier: 'form' }],
      runs: [],
      nodes: [],
      entities: [{ identifier: 'other' }],
    });
    expect(await world.events()).toEqual({
      security: [securityEvent('deleted', admin)],
      written: [WORKFLOW],
    });
    expect((await world.history(tenantId, WORKFLOW)).at(-1)).toMatchObject({
      action: 'deleted',
      actor_id: 'workflows',
      on_behalf_of_id: admin.actor.id,
    });
    expect(await codeOf(world.workflows.get(admin, { workflow: WORKFLOW }))).toBe(
      'CATALOG_NOT_FOUND',
    );
  });

  it('is refused while another entity points to it', async () => {
    const { admin, tenantId } = await created();
    await world.addBlueprint(tenantId, 'runbook', {
      uses: { title: { en: 'Uses' }, target: '_workflow', required: false, many: false },
    });
    await createEntityService({ pool: world.pool, authz }).upsert(admin, {
      blueprint: 'runbook',
      identifier: 'one',
      title: 'One',
      spec: { properties: {}, relations: { uses: WORKFLOW } },
      mode: 'merge',
    });
    await world.seedRuns(tenantId, WORKFLOW);
    const before = await world.stored(tenantId);
    await world.reset();

    expect(await codeOf(world.workflows.delete(admin, { workflow: WORKFLOW }))).toBe(
      'CATALOG_REFERENCE_VIOLATION',
    );
    expect(await world.stored(tenantId)).toEqual(before);
    expect(await world.events()).toEqual({ security: [], written: [] });
  });
});
