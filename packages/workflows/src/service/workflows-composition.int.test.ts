/**
 * Integration tests for the service part of task 3.2 of 055-workflow-approvals-and-composition
 * (design D3): what is checked when a workflow that calls another one is saved, and when the called
 * one changes or is deleted. They cover "A name that does not exist" and "Deleting one that is
 * called" of `specs/workflows/spec.md`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  answer,
  codeOf,
  manual,
  openWorkflowWorld,
  simple,
  type Caller,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import { link, webhook, type Json } from '../definition/__fixtures__/definition.js';

const CALLED = 'deploy';
const CALLER = 'release';
/** The node that calls, in `calling`. */
const CALL = '/definition/nodes/2/config';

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

/** A workflow that others can call at `start`. It also has a manual trigger, `form`. */
function callable(trigger: Json = {}, name = 'start'): Json {
  return {
    identifier: CALLED,
    title: 'Deploy',
    nodes: [
      manual('form'),
      { identifier: name, config: { type: 'WORKFLOW_TRIGGER', ...trigger } },
      webhook('hook'),
    ],
    connections: [link('form', 'hook'), link(name, 'hook')],
  };
}

function calling(config: Json = {}, form: Json = {}): Json {
  return {
    identifier: CALLER,
    title: 'Release',
    nodes: [
      manual('form', form),
      webhook('hook'),
      {
        identifier: 'call',
        config: {
          type: 'EXECUTE_WORKFLOW',
          workflowIdentifier: CALLED,
          triggerIdentifier: 'start',
          ...config,
        },
      },
    ],
    connections: [link('form', 'hook'), link('hook', 'call')],
  };
}

const create = (admin: Caller, definition: Json) => world.workflows.create(admin, { definition });
const update = (admin: Caller, definition: Json, expectedVersion = 1) =>
  world.workflows.update(admin, {
    workflow: definition['identifier'],
    definition,
    expectedVersion,
  });
const remove = (admin: Caller, workflow: string) => world.workflows.delete(admin, { workflow });

/** A tenant with these workflows, and nothing seen of their creation. */
async function tenantWith(...definitions: readonly Json[]) {
  const tenant = await world.openTenant();
  for (const definition of definitions) await create(tenant.admin, definition);
  await world.reset();
  return tenant;
}

/** The only problem of the definition is at `path`. */
const refusedAt = (path: string) => ({ code: 'CATALOG_VALIDATION_FAILED', issues: [{ path }] });

describe('saving a workflow that calls another one', () => {
  it.each([
    ['published', {}],
    ['not published', { published: false }],
  ])('is accepted when the trigger is %s', async (_what, trigger) => {
    const { admin } = await tenantWith(callable(trigger));

    expect(await create(admin, calling())).toMatchObject({ version: 1, definition: calling() });
  });

  it.each([
    ['A name that does not exist: another workflow', { workflowIdentifier: 'nowhere' }, 'workflow'],
    ['A name that does not exist: its trigger', { triggerIdentifier: 'nowhere' }, 'trigger'],
    ['a trigger of another type', { triggerIdentifier: 'form' }, 'trigger'],
    ['a node that is not a trigger', { triggerIdentifier: 'hook' }, 'trigger'],
  ])('%s', async (_what, config, field) => {
    const { admin, tenantId } = await tenantWith(callable(), simple(CALLER));
    const before = await world.stored(tenantId);
    const refused = refusedAt(`${CALL}/${field}Identifier`);

    const another = { ...calling(config), identifier: 'another' };
    expect(await answer(create(admin, another))).toMatchObject(refused);
    expect(await answer(update(admin, calling(config)))).toMatchObject(refused);
    expect(await world.stored(tenantId)).toEqual(before);
    expect(await world.events()).toEqual({ security: [], written: [] });
  });

  it('one of another organization looks as if it did not exist', async () => {
    await tenantWith(callable());
    const { admin } = await tenantWith();

    const foreign = await answer(create(admin, calling()));
    const absent = await answer(create(admin, calling({ workflowIdentifier: 'nowhere' })));

    expect(foreign).toMatchObject(refusedAt(`${CALL}/workflowIdentifier`));
    expect(foreign).toEqual(absent);
  });
});

describe('changing a workflow that is called', () => {
  it.each([
    ['removes', simple(CALLED)],
    ['renames', callable({}, 'begin')],
  ])('is accepted when it %s the trigger', async (_what, definition) => {
    const { admin } = await tenantWith(callable(), calling());

    expect(await update(admin, definition)).toMatchObject({ version: 2, definition });
  });
});

describe('Deleting one that is called', () => {
  it.each([
    ['published', {}],
    ['not published', { published: false }],
  ])('fails while another one that is %s names it, and changes nothing', async (_what, form) => {
    const { admin, tenantId } = await tenantWith(callable(), calling({}, form));
    const before = await world.stored(tenantId);

    expect(await answer(remove(admin, CALLED))).toMatchObject({
      code: 'WORKFLOW_IN_USE',
      details: { reason: 'used_by_workflows' },
    });
    expect(await world.stored(tenantId)).toEqual(before);
    expect(await world.events()).toEqual({ security: [], written: [] });
  });

  it('works after the other one stops naming it, also with a run of the version before', async () => {
    const { admin, tenantId } = await tenantWith(callable(), calling());
    // Its run keeps version 1, which names the called one.
    await world.seedRuns(tenantId, CALLER, { state: 'waiting' });
    expect(await codeOf(remove(admin, CALLED))).toBe('WORKFLOW_IN_USE');

    await update(admin, simple(CALLER));
    const { versions } = await world.stored(tenantId);
    expect(
      versions.filter(({ definition }) => (definition as Json)['title'] === 'Release'),
    ).toHaveLength(1);

    expect(await codeOf(remove(admin, CALLED))).toBe('ok');
    expect((await world.stored(tenantId)).workflows).toMatchObject([{ identifier: CALLER }]);
  });

  it('works after the other one is deleted', async () => {
    const { admin, tenantId } = await tenantWith(callable(), calling());
    expect(await codeOf(remove(admin, CALLED))).toBe('WORKFLOW_IN_USE');

    expect(await codeOf(remove(admin, CALLER))).toBe('ok');
    expect(await codeOf(remove(admin, CALLED))).toBe('ok');
    expect((await world.stored(tenantId)).workflows).toEqual([]);
  });

  it('works when only another organization names one with that identifier', async () => {
    await tenantWith(callable(), calling());
    const { admin, tenantId } = await tenantWith(callable());

    expect(await codeOf(remove(admin, CALLED))).toBe('ok');
    expect((await world.stored(tenantId)).workflows).toEqual([]);
  });
});

describe('A name that does not exist, in the nodes that ask and that are called', () => {
  const PROPERTIES = '/definition/nodes/1/config/userInputs/properties';
  const one = (blueprint: string) => ({
    properties: { service: { type: 'string', format: 'entity', blueprint } },
  });
  const many = (blueprint: string) => ({
    properties: {
      services: { type: 'array', items: { type: 'string', format: 'entity', blueprint } },
    },
  });

  function asking(userInputs: Json, teams: readonly string[] = ['platform']): Json {
    return {
      identifier: 'approve',
      title: 'Approve',
      nodes: [
        manual('form'),
        {
          identifier: 'ask',
          config: {
            type: 'INPUT',
            description: 'Deploy it?',
            userInputs: { ...userInputs, buttons: [{ identifier: 'yes', label: 'Yes' }] },
            outlets: [{ evaluationMethod: 'button', identifier: 'yes', numOfResponders: 1 }],
            responders: { teams },
          },
        },
        webhook('hook'),
      ],
      connections: [link('form', 'ask'), link('ask', 'hook', { sourceOutletIdentifier: 'yes' })],
    };
  }

  it.each([
    ['the form of `INPUT`', asking(one('service'))],
    ['a list in the form of `INPUT`', asking(many('service'))],
    ['the form of `WORKFLOW_TRIGGER`', callable({ userInputs: one('service') })],
  ])('accepts a blueprint that exists in %s', async (_where, definition) => {
    const { admin } = await tenantWith();

    expect(await answer(create(admin, definition))).toEqual({ code: 'ok' });
  });

  it.each([
    [
      'a blueprint in the form of `INPUT`',
      asking(one('nowhere')),
      `${PROPERTIES}/service/blueprint`,
    ],
    [
      'a blueprint of a list in the form of `INPUT`',
      asking(many('nowhere')),
      `${PROPERTIES}/services/items/blueprint`,
    ],
    [
      'a blueprint in the form of `WORKFLOW_TRIGGER`',
      callable({ userInputs: one('nowhere') }),
      `${PROPERTIES}/service/blueprint`,
    ],
    [
      'a team in the `responders`',
      asking({}, ['platform', 'nowhere']),
      '/definition/nodes/1/config/responders/teams/1',
    ],
  ])('refuses %s at its place', async (_what, definition, path) => {
    const { admin, tenantId } = await tenantWith();

    expect(await answer(create(admin, definition))).toMatchObject(refusedAt(path));
    expect((await world.stored(tenantId)).workflows).toEqual([]);
  });
});
