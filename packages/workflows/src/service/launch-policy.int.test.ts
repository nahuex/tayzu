/**
 * Integration tests for task 6.1 of 055-workflow-approvals-and-composition (design D5): launching a
 * workflow whose trigger has a policy. They cover "Who launches a workflow can depend on data" of
 * `specs/workflows/spec.md`, except "Rules with no list", which is of the definition.
 */
import { createEntityService } from '@tayzu/catalog';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  ANA,
  answer,
  openWorkflowWorld,
  person,
  simple,
  type Caller,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import { outcomeOf } from './__fixtures__/asks.js';
import {
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from '../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import { MARKER, type Json } from '../definition/__fixtures__/definition.js';

const NOT_ALLOWED = 'WORKFLOW_NOT_ALLOWED';
/** Of the entity `api`. */
const TITLE = `Api ${MARKER}`;
const TIER = 'gold-tier-7f3a';

const form = (property: string) => ({ context: 'form', property });
const TEAMS = { context: 'userTeams', property: '$identifier' };
const USER = { context: 'user', property: '$identifier' };
const OWNER = { property: form('component.$team'), operator: 'in', value: TEAMS };

const MEMBER = { role: 'member' } as const;
const OF_PAYMENTS = { ...MEMBER, teams: ['web', 'payments'] } as const;

let world: WorkflowWorld;
let tenantId: string;

/** A tenant with `api`, of `payments`, and `orphan`, with no team and no tier. */
async function openTenant(): Promise<string> {
  const { tenantId: id, admin } = await world.openTenant();
  await world.blueprints.create(admin, {
    identifier: 'component',
    title: { en: 'Component' },
    schema: { properties: { tier: { type: 'string', title: { en: 'Tier' } } }, required: [] },
    relations: { ownerTeam: { title: { en: 'Owner team' }, target: '_team' } },
  });
  const entities = createEntityService({ pool: world.pool, authz: world.authz });
  const create = (identifier: string, title: string, spec: Json) =>
    entities.create(admin, { blueprint: 'component', identifier, title, spec });
  await create('api', TITLE, { properties: { tier: TIER }, relations: { ownerTeam: 'payments' } });
  await create('orphan', 'Orphan', { properties: {}, relations: {} });
  return id;
}

beforeAll(async () => {
  world = openWorkflowWorld();
  await world.prepare();
  tenantId = await openTenant();
});
beforeEach(async () => {
  await world.reset();
});
afterAll(async () => {
  await world.close();
});

let count = 0;

/** A new workflow for every member, with these rules. Returns its identifier. */
async function withRules(
  rules: readonly unknown[],
  {
    combinator = 'and',
    permissions = { roles: ['member'] },
    of = tenantId,
  }: {
    readonly combinator?: string;
    readonly permissions?: Json;
    /** The tenant, that of the file when absent. */
    readonly of?: string;
  } = {},
): Promise<string> {
  count += 1;
  const identifier = `policy-${String(count)}`;
  const userInputs = {
    properties: {
      component: { type: 'string', format: 'entity', blueprint: 'component' },
      replicas: { type: 'integer', default: 2 },
      environment: { type: 'string' },
      owner: { type: 'string', format: 'team' },
    },
  };
  const policy = { combinator, rules };
  const definition = simple(identifier, {
    userInputs,
    permissions: { ...permissions, policy },
  });
  await world.seedWorkflows(of, definition);
  return identifier;
}

const launch = (caller: Caller, workflow: string, inputs: Json = {}) =>
  world.workflows.run(caller, { workflow, trigger: 'form', inputs });

/** `ok`, or the code of the error. */
async function launched(caller: Caller, workflow: string, inputs: Json = {}): Promise<unknown> {
  return (await answer(launch(caller, workflow, inputs)))['code'];
}

async function runsOf(workflow: string): Promise<unknown[]> {
  const { items } = await world.workflows.listRuns(person(tenantId), { workflow });
  return items.map(({ launchedBy }) => launchedBy);
}

describe('a policy over data', () => {
  it('The owner of the service', async () => {
    const workflow = await withRules([OWNER]);
    const owner = person(tenantId, OF_PAYMENTS);
    const other = person(tenantId, { ...MEMBER, teams: ['platform'] });
    const inputs = { component: 'api' };

    expect(await launch(owner, workflow, inputs)).toMatchObject({
      state: 'queued',
      launchedBy: owner.actor,
    });
    expect(await launched(other, workflow, inputs)).toBe(NOT_ALLOWED);

    expect(await runsOf(workflow)).toEqual([owner.actor]);
    expect((await world.events()).security).toMatchObject([
      {
        name: 'catalog.security.workflow_launched',
        attributes: { 'tayzu.actor.id': owner.actor.id },
      },
    ]);
  });

  it('A service with no team', async () => {
    const workflow = await withRules([OWNER]);
    const admin = person(tenantId);
    const inputs = { component: 'orphan' };

    expect(await launched(person(tenantId, OF_PAYMENTS), workflow, inputs)).toBe(NOT_ALLOWED);
    expect(await launch(admin, workflow, inputs)).toMatchObject({ launchedBy: admin.actor });
    expect(await runsOf(workflow)).toEqual([admin.actor]);
  });

  it('an owner that is not one team: it is not empty, and no other rule is sure of it', async () => {
    const tenant = await openTenant();
    // The API refuses an `ownerTeam` that is of another blueprint (053), so it is planted.
    const owner = connectAsOwner(databaseUrl()).$client;
    const planted = await owner.query(
      `update catalog_relation_definition set target_blueprint_id = source_blueprint_id
        where tenant_id = $1 and identifier = 'ownerTeam' and source_blueprint_id =
          (select id from catalog_blueprint where tenant_id = $1 and identifier = 'component')`,
      [tenant],
    );
    await endQuietly(owner);
    expect(planted.rowCount, 'precondition: one relation definition planted').toBe(1);
    const member = person(tenant, OF_PAYMENTS);
    const property = form('component.$team');

    const empty = await withRules([{ property, operator: 'empty' }], { of: tenant });
    expect(await launched(member, empty, { component: 'api' })).toBe(NOT_ALLOWED);
    expect(await launched(member, empty, { component: 'orphan' })).toBe('ok');
    for (const [operator, value] of [
      ['=', 'payments'],
      ['=', '_'],
      ['!=', 'web'],
      ['in', TEAMS],
      ['in', ['_']],
      ['notIn', ['web']],
      ['contains', 'payments'],
      ['notContains', 'web'],
    ] as const) {
      const workflow = await withRules([{ property, operator, value }], { of: tenant });
      const code = await launched(member, workflow, { component: 'api' });
      expect(code, `${operator} ${JSON.stringify(value)}`).toBe(NOT_ALLOWED);
    }
  });

  const api = { component: 'api' };
  const orphan = { component: 'orphan' };
  it.each<[string, unknown, Json, Json]>([
    [
      'a property of the entity',
      { property: form('component.tier'), operator: '=', value: TIER },
      api,
      orphan,
    ],
    [
      'the title of the entity',
      { property: form('component.$title'), operator: 'contains', value: MARKER },
      api,
      orphan,
    ],
    [
      'the identifier of the entity',
      { property: form('component.$identifier'), operator: 'in', value: ['api', 'web'] },
      api,
      orphan,
    ],
    [
      'an entity that is not chosen',
      { property: form('component.$identifier'), operator: '!=', value: 'orphan' },
      api,
      {},
    ],
    [
      'an input, with its default',
      { property: form('replicas'), operator: '<=', value: 3 },
      {},
      { replicas: 4 },
    ],
    [
      'an input that is missing',
      { property: form('environment'), operator: '!=', value: 'production' },
      { environment: 'test' },
      {},
    ],
    [
      'the team of the entity and an input',
      { property: form('component.$team'), operator: '=', value: form('owner') },
      { ...api, owner: 'payments' },
      { ...api, owner: 'platform' },
    ],
  ])('%s', async (_what, rule, matching, other) => {
    const workflow = await withRules([rule]);
    const member = person(tenantId, MEMBER);
    expect(await launched(member, workflow, matching)).toBe('ok');
    expect(await launched(member, workflow, other)).toBe(NOT_ALLOWED);
    // The policy does not hold an administrator.
    expect(await launched(person(tenantId), workflow, other)).toBe('ok');
  });

  it.each<[string, unknown, Parameters<typeof person>[1], Parameters<typeof person>[1]]>([
    [
      'the person',
      { property: USER, operator: '=', value: ANA },
      { ...MEMBER, userIdentifier: ANA },
      { ...MEMBER, userIdentifier: 'eva@example.com' },
    ],
    [
      'somebody with no email',
      { property: USER, operator: '!=', value: 'eva@example.com' },
      { ...MEMBER, userIdentifier: ANA },
      MEMBER,
    ],
    [
      'their teams',
      { property: TEAMS, operator: 'containsAny', value: ['payments', 'data'] },
      OF_PAYMENTS,
      { ...MEMBER, teams: ['web'] },
    ],
  ])('%s', async (_what, rule, matching, other) => {
    const workflow = await withRules([rule]);
    expect(await launched(person(tenantId, matching), workflow)).toBe('ok');
    expect(await launched(person(tenantId, other), workflow)).toBe(NOT_ALLOWED);
  });

  it('needs every rule, or one of them with `or`', async () => {
    const rules = [OWNER, { property: form('replicas'), operator: '<', value: 3 }];
    const every = await withRules(rules);
    const some = await withRules(rules, { combinator: 'or' });
    const owner = person(tenantId, OF_PAYMENTS);
    const other = person(tenantId, MEMBER);

    for (const [caller, replicas, ofEvery, ofSome] of [
      [owner, 2, 'ok', 'ok'],
      [owner, 9, NOT_ALLOWED, 'ok'],
      [other, 2, NOT_ALLOWED, 'ok'],
      [other, 9, NOT_ALLOWED, NOT_ALLOWED],
    ] as const) {
      const inputs = { component: 'api', replicas };
      expect(await launched(caller, every, inputs)).toBe(ofEvery);
      expect(await launched(caller, some, inputs)).toBe(ofSome);
    }
  });
});

it('the lists give and the policy takes away', async () => {
  const workflow = await withRules([OWNER], { permissions: { teams: ['platform'] } });
  // They match the rule, and no list names them.
  const owner = person(tenantId, OF_PAYMENTS);
  const missing = await answer(launch(owner, 'missing', { component: 'api' }));
  expect(missing).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
  for (const inputs of [{ component: 'api' }, { component: 'orphan' }, { unknown: 1 }]) {
    expect(await answer(launch(owner, workflow, inputs))).toEqual(missing);
  }
  const both = person(tenantId, { ...MEMBER, teams: ['platform', 'payments'] });
  expect(await launched(both, workflow, { component: 'api' })).toBe('ok');
});

it('the refusal does not say which rule, nor any value', async () => {
  const rules = [
    OWNER,
    { property: form('component.tier'), operator: '=', value: `other-${MARKER}` },
  ];
  const refusals = [];
  for (const [rule, teams] of [
    [rules[0], []],
    [rules[1], ['payments']],
  ] as const) {
    const workflow = await withRules([rule]);
    const caller = person(tenantId, { ...MEMBER, teams });
    refusals.push(await answer(launch(caller, workflow, { component: 'api' })));
    expect(await runsOf(workflow)).toEqual([]);
  }
  expect(refusals[0]).toMatchObject({ code: NOT_ALLOWED });
  expect(refusals[1]).toEqual(refusals[0]);
  expect(refusals[0]?.['issues']).toBeUndefined();

  const text = JSON.stringify(refusals) + (await world.telemetry());
  for (const value of [MARKER, TIER, '$team']) expect(text).not.toContain(value);
  expect((await world.events()).security).toEqual([]);
});

it('An entity that does not exist, and other inputs that are wrong', async () => {
  const workflow = await withRules([OWNER]);
  for (const caller of [person(tenantId, OF_PAYMENTS), person(tenantId, MEMBER)]) {
    for (const [inputs, path] of [
      [{ component: 'missing' }, '/inputs/component'],
      // Of another blueprint.
      [{ component: 'web' }, '/inputs/component'],
      [{ component: 'api', replicas: 'x' }, '/inputs/replicas'],
    ] as const) {
      const given = await answer(launch(caller, workflow, inputs));
      expect(given).toMatchObject({ code: 'WORKFLOW_INPUT_INVALID', issues: [{ path }] });
    }
  }
  expect(await runsOf(workflow)).toEqual([]);
});

it('An agent and a person get the same', async () => {
  const workflow = await withRules([OWNER]);
  const inputs = { component: 'api' };
  for (const [teams, code] of [
    [['payments'], 'ok'],
    [['platform'], NOT_ALLOWED],
  ] as const) {
    const [given, ofAgent] = await Promise.all(
      (['user', 'agent'] as const).map((type) =>
        answer(launch(person(tenantId, { ...MEMBER, type, teams }), workflow, inputs)),
      ),
    );
    expect(given).toMatchObject({ code });
    expect(ofAgent).toEqual(given);
  }
  // An administrator too.
  const admin = person(tenantId, { type: 'agent' });
  expect(await launched(admin, workflow, { component: 'orphan' })).toBe('ok');
});

describe('Cerbos', () => {
  const attributes = { executeRoles: ['member'], executeTeams: [], namedUser: false };

  it('gets whether the policy matched, and no value and no email', async () => {
    const environment = 'environment-7f3a';
    const workflow = await withRules([
      OWNER,
      { property: form('component.tier'), operator: '=', value: TIER },
      { property: form('component.$title'), operator: 'contains', value: MARKER },
      { property: form('environment'), operator: '=', value: environment },
      { property: USER, operator: '=', value: ANA },
    ]);
    const ana = person(tenantId, { ...OF_PAYMENTS, userIdentifier: ANA });
    const eva = person(tenantId, { ...OF_PAYMENTS, userIdentifier: 'eva@example.com' });

    for (const [caller, code] of [
      [ana, 'ok'],
      [eva, NOT_ALLOWED],
    ] as const) {
      world.seen.cerbos.length = 0;
      expect(await launched(caller, workflow, { component: 'api', environment })).toBe(code);

      const checks = world.checks('workflow', 'execute');
      for (const { attr } of checks) {
        expect(attr).toEqual({
          tenantId,
          ...attributes,
          policyMatched: expect.any(Boolean) as boolean,
        });
      }
      const matched = checks.map(({ attr }) => attr?.['policyMatched']);
      expect(matched).toContain(true);
      // Only then does it matter whether they are an administrator.
      if (code !== 'ok') expect(matched).toContain(false);
      const sent = JSON.stringify(world.seen.cerbos);
      for (const value of [MARKER, TIER, environment, '@', '"api"', 'component']) {
        expect(sent).not.toContain(value);
      }
    }
  });

  it('is asked as today for a workflow with no policy', async () => {
    const permissions = { roles: ['member'] };
    await world.seedWorkflows(tenantId, simple('without-policy', { permissions }));

    for (const who of [MEMBER, {}, { ...MEMBER, type: 'agent' }] as const) {
      expect(await launched(person(tenantId, who), 'without-policy')).toBe('ok');
    }
    const checks = world.checks('workflow', 'execute');
    expect(checks.length).toBeGreaterThanOrEqual(3);
    for (const { attr } of checks) {
      expect(attr).toEqual({ tenantId, ...attributes, policyMatched: true });
    }
  });
});

it('an entity of another tenant decides nothing', async () => {
  const workflow = await withRules([OWNER]);
  const other = await world.openTenant();
  const caller = person(other.tenantId, OF_PAYMENTS);
  expect(await outcomeOf(launch(caller, workflow, { component: 'api' }))).toBe('CATALOG_NOT_FOUND');
});
