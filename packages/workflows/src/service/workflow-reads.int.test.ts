/**
 * Integration tests for task 4.6 of 006-workflow-engine-core (design D6, D12): the lists, the
 * detail and a run, and who can use every operation. They cover "A member", "What a member sees of
 * a workflow", "Another organization", "Another member" and "A run that nobody launched" of
 * `specs/auth-and-rbac/spec.md`.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  allPages,
  answer,
  codeOf,
  definitionOf,
  manual,
  openWorkflowWorld,
  person,
  simple,
  USER_INPUTS,
  WORKFLOW,
  type Caller,
  type Workflows,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import { MARKER, type Json } from '../definition/__fixtures__/definition.js';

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

const MEMBER = { role: 'member' } as const;
const FOR_MEMBERS = { permissions: { roles: ['member'] } };

/** Inputs that are valid except for the name of the workflow. */
const MANAGE: Readonly<Record<string, (workflow: string) => Json>> = {
  get: (workflow) => ({ workflow }),
  update: (workflow) => ({ workflow, definition: simple(workflow), expectedVersion: 1 }),
  delete: (workflow) => ({ workflow }),
};
const CREATE: typeof MANAGE = { create: (workflow) => ({ definition: simple(workflow) }) };
const RUN: typeof MANAGE = { run: (workflow) => ({ workflow, trigger: 'form' }) };
const READ: typeof MANAGE = {
  list: () => ({}),
  listRuns: () => ({}),
  getRun: () => ({ run: randomUUID() }),
};

function call(name: string, caller: Caller, input: unknown): Promise<unknown> {
  return world.workflows[name as keyof Workflows](caller, input);
}

async function tenantWith(...definitions: readonly Json[]): Promise<string> {
  const tenantId = world.newTenant();
  await world.seedWorkflows(tenantId, ...definitions);
  return tenantId;
}

const names = (items: readonly { readonly identifier: string }[]) =>
  items.map(({ identifier }) => identifier);
const ids = (items: readonly { readonly id: string }[]) => items.map(({ id }) => id);

describe('who can use the operations', () => {
  it.each(Object.entries({ ...MANAGE, ...CREATE }))('A member: %s', async (name, inputOf) => {
    const tenantId = await tenantWith(simple(WORKFLOW, FOR_MEMBERS));
    const before = await world.stored(tenantId);

    for (const type of ['user', 'agent'] as const) {
      const caller = person(tenantId, { ...MEMBER, type });
      const given = await answer(call(name, caller, inputOf(WORKFLOW)));
      expect(given).toMatchObject({ code: 'AUTH_FORBIDDEN' });
      expect(await answer(call(name, caller, inputOf('missing')))).toEqual(given);
    }
    expect(world.seen.heldInJq).toEqual([]);
    expect(await world.stored(tenantId)).toEqual(before);
  });

  it.each(Object.entries({ ...MANAGE, ...RUN }))(
    'Another organization: %s',
    async (name, inputOf) => {
      const theirs = await tenantWith(simple(WORKFLOW));
      const before = await world.stored(theirs);
      const admin = person(world.newTenant());

      const given = await answer(call(name, admin, inputOf(WORKFLOW)));
      expect(given).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
      expect(await answer(call(name, admin, inputOf('missing')))).toEqual(given);
      expect(await world.stored(theirs)).toEqual(before);
    },
  );

  it.each(Object.entries({ ...MANAGE, ...CREATE, ...RUN, ...READ }))(
    'an unknown field is refused, and the span has the name of the operation: %s',
    async (name, inputOf) => {
      const admin = person(await tenantWith(simple(WORKFLOW)));
      const attempt = call(name, admin, { ...inputOf(WORKFLOW), tenantId: 'other' });
      expect(await codeOf(attempt)).toBe('CATALOG_VALIDATION_FAILED');
      expect(await world.telemetry()).toContain(`"workflows.${name}"`);
    },
  );
});

describe('the workflows', () => {
  /** `form` for a team, one for administrators, and one that is not published. */
  const definition = definitionOf(
    { userInputs: USER_INPUTS },
    manual('admins'),
    manual('draft', { published: false, ...FOR_MEMBERS }),
  );
  /** A form with nothing of `010`. */
  const PLAIN = {
    isLive: false,
    steps: null,
    offers: [],
    isListed: true,
    variant: 'default',
    openText: null,
    launchText: null,
  };
  const form = {
    ...PLAIN,
    identifier: 'form',
    title: null,
    inputs: [
      {
        identifier: 'service',
        definition: { type: 'string', title: { en: 'Service' } },
        description: null,
        required: true,
        sort: null,
        reference: { type: 'entity', blueprint: 'service' },
      },
      {
        identifier: 'replicas',
        definition: { type: 'integer', title: { en: 'Replicas' }, minimum: 1, default: 2 },
        description: null,
        required: false,
        sort: null,
        reference: null,
      },
      {
        identifier: 'reviewers',
        definition: { type: 'array', title: { en: 'reviewers' }, items: { type: 'string' } },
        description: null,
        required: false,
        sort: null,
        reference: { type: 'user' },
      },
      {
        identifier: 'team',
        definition: { type: 'string', title: { en: 'Team' } },
        description: 'Who is told',
        required: false,
        sort: null,
        reference: { type: 'team' },
      },
    ],
  };
  const empty = (identifier: string) => ({ ...PLAIN, identifier, title: null, inputs: [] });
  const summary = {
    identifier: WORKFLOW,
    title: 'Deploy a service',
    description: 'Deploys and records it',
    icon: 'Rocket',
  };

  it('What a member sees of a workflow', async () => {
    const tenantId = await tenantWith(definition, simple('closed'));
    const member = person(tenantId, { ...MEMBER, teams: ['payments'] });

    const page = await world.workflows.list(member, {});

    expect(page).toEqual({ items: [{ ...summary, triggers: [form], management: null }] });
    for (const text of [MARKER, 'webhook', 'WEBHOOK', 'DEPLOY', 'permissions', 'check']) {
      expect(JSON.stringify(page)).not.toContain(text);
    }
  });

  it('an administrator sees all of them, how they are, and one by its name', async () => {
    const tenantId = await tenantWith(definition, simple('closed'));
    const admin = person(tenantId);

    const { items } = await world.workflows.list(admin, {});
    expect(names(items)).toEqual(['closed', WORKFLOW]);
    expect(items[0]).toMatchObject({ description: null, icon: null });
    const { createdAt, updatedAt } = await world.workflows.get(admin, { workflow: WORKFLOW });
    expect(items[1]).toEqual({
      ...summary,
      triggers: [form, empty('admins')],
      management: {
        version: 1,
        triggerTypes: expect.arrayContaining(['manual', 'event', 'schedule']) as string[],
        writesTo: ['service'],
        createdAt,
        updatedAt,
        lastProblem: null,
        skippedEvents: 0,
      },
    });
    const { triggerTypes } = items[1]?.management as { triggerTypes: string[] };
    expect(triggerTypes).toHaveLength(3);

    const one = await world.workflows.list(admin, { workflow: WORKFLOW });
    expect(one).toEqual({ items: [items[1]] });
  });

  it('tells an administrator the blueprints that each one writes to, each once', async () => {
    const plain = simple('writes');
    const writers = ['service', 'deployment', 'service'].map((blueprintIdentifier, index) => ({
      identifier: `write-${String(index)}`,
      config: { type: 'UPSERT_ENTITY', blueprintIdentifier, mapping: { identifier: 'api' } },
    }));
    const writes = { ...plain, nodes: [...(plain['nodes'] as readonly Json[]), ...writers] };
    const tenantId = await tenantWith(simple('closed'), writes);

    const { items } = await world.workflows.list(person(tenantId), {});

    expect(items.map(({ identifier, management }) => [identifier, management])).toEqual([
      ['closed', expect.objectContaining({ writesTo: [] })],
      ['writes', expect.objectContaining({ writesTo: ['deployment', 'service'] })],
    ]);
  });

  it('gives an administrator the definition as it was saved, and every form of it', async () => {
    const admin = person(await tenantWith(definition));
    const detail = await world.workflows.get(admin, { workflow: WORKFLOW });
    expect(detail).toEqual({
      identifier: WORKFLOW,
      title: 'Deploy a service',
      version: 1,
      createdAt: new Date(detail.createdAt).toISOString(),
      updatedAt: new Date(detail.updatedAt).toISOString(),
      lastProblem: null,
      skippedEvents: 0,
      definition,
      // Also the one that is not published, which no list has.
      forms: [form, empty('admins'), empty('draft')],
    });
  });

  it('come by pages of 25, and Cerbos gets at most 50 resources at once', async () => {
    const all = Array.from({ length: 60 }, (_, index) => `w-${String(index).padStart(2, '0')}`);
    // Three triggers for each. A member may launch one workflow of each three.
    const definitions = all.map((name, index) => ({
      ...definitionOf(
        { userInputs: undefined, permissions: index % 3 === 0 ? FOR_MEMBERS.permissions : {} },
        manual('second'),
        manual('third'),
      ),
      identifier: name,
    }));
    const tenantId = await tenantWith(...definitions.toReversed());

    const pages = await allPages((cursor) => world.workflows.list(person(tenantId), cursor));
    expect(pages.map(({ length }) => length)).toEqual([25, 25, 10]);
    expect(names(pages.flat())).toEqual(all);

    const member = person(tenantId, MEMBER);
    const theirs = (await allPages((cursor) => world.workflows.list(member, cursor))).flat();
    expect(names(theirs)).toEqual(all.filter((_name, index) => index % 3 === 0));
    expect(world.checks('workflow', 'execute').length).toBeGreaterThan(75);
    const sizes = world.seen.cerbos.map(({ resources = [] }) => resources.length);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(50);
  });
});

describe('the runs', () => {
  it('Another member, and A run that nobody launched', async () => {
    const tenantId = await tenantWith(simple(WORKFLOW, FOR_MEMBERS));
    const member = person(tenantId, MEMBER);
    const seed = (launchedBy?: Caller['actor'], triggerType: 'manual' | 'event' = 'manual') =>
      world.seedRuns(tenantId, WORKFLOW, { triggerType, ...(launchedBy && { launchedBy }) });
    const mine = await seed(member.actor);
    const others = [
      ...(await seed(person(tenantId, MEMBER).actor)),
      // The same id, and another type of actor.
      ...(await seed({ type: 'agent', id: member.actor.id })),
      ...(await seed(undefined, 'event')),
    ];

    const listed = await world.workflows.listRuns(member, {});
    expect(ids(listed.items)).toEqual(mine);
    expect(await world.workflows.getRun(member, { run: mine[0] })).toMatchObject({ id: mine[0] });
    expect(world.checks('workflow_run', 'view').at(-1)).toEqual({
      id: mine[0],
      attr: { tenantId, launchedByCaller: true },
    });

    const missing = await answer(world.workflows.getRun(member, { run: randomUUID() }));
    expect(missing).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    for (const run of others) {
      expect(await answer(world.workflows.getRun(member, { run }))).toEqual(missing);
    }

    const all = await world.workflows.listRuns(person(tenantId), {});
    expect(ids(all.items).toSorted()).toEqual([...mine, ...others].toSorted());
    for (const run of others) {
      expect(await codeOf(world.workflows.getRun(person(tenantId), { run }))).toBe('ok');
    }
  });

  it('Another organization, and an id that is not a UUID', async () => {
    const theirs = await tenantWith(simple(WORKFLOW));
    const [run] = await world.seedRuns(theirs, WORKFLOW);
    const admin = person(await tenantWith(simple(WORKFLOW)));

    const missing = await answer(world.workflows.getRun(admin, { run: randomUUID() }));
    expect(missing).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    for (const id of [run, 'not-an-id', "' or 1=1 --"]) {
      expect(await answer(world.workflows.getRun(admin, { run: id }))).toEqual(missing);
    }
    expect(await world.workflows.listRuns(admin, {})).toEqual({ items: [] });
    expect(names((await world.workflows.list(admin, {})).items)).toEqual([WORKFLOW]);
  });

  it('come by pages, the newest first, with none lost when their times are equal', async () => {
    const tenantId = await tenantWith(simple(WORKFLOW), simple('other'));
    const admin = person(tenantId);
    const old = await world.seedRuns(tenantId, WORKFLOW, { ageSeconds: 500 });
    const same = await world.seedRuns(tenantId, WORKFLOW, { ageSeconds: 300, count: 3 });
    const recent = await world.seedRuns(tenantId, WORKFLOW, { ageSeconds: 100 });
    const [other] = await world.seedRuns(tenantId, 'other', { ageSeconds: 200, count: 26 });

    const list = (input: Json) => world.workflows.listRuns(admin, input);
    const pages = await allPages((cursor) => list({ workflow: WORKFLOW, pageSize: 2, ...cursor }));
    expect(pages.map(({ length }) => length)).toEqual([2, 2, 1]);
    const found = ids(pages.flat());
    expect([found[0], found[4]]).toEqual([...recent, ...old]);
    expect(found.slice(1, 4).toSorted()).toEqual(same.toSorted());

    const first = await list({});
    expect(first.items).toHaveLength(25);
    expect(first.items[0]).toMatchObject({ id: recent[0], workflow: WORKFLOW });
    expect(first.items[1]).toMatchObject({ workflow: 'other', workflowTitle: 'Title of other' });
    expect(ids((await list({ pageSize: 100 })).items)).toContain(other);
    expect(await list({ workflow: 'missing' })).toEqual({ items: [] });
  });

  it('refuse a cursor that is not theirs, and a page of a wrong size', async () => {
    const admin = person(await tenantWith(simple(WORKFLOW)));
    const cursor = Buffer.from(JSON.stringify({ k: "'" })).toString('base64url');
    for (const input of [{ cursor }, { cursor: 'nothing' }]) {
      expect(await answer(world.workflows.listRuns(admin, input))).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        issues: [{ path: '/cursor' }],
      });
    }
    for (const [pageSize, code] of [
      [0, 'CATALOG_VALIDATION_FAILED'],
      [1.5, 'CATALOG_VALIDATION_FAILED'],
      [101, 'CATALOG_LIMIT_EXCEEDED'],
    ] as const) {
      expect(await codeOf(world.workflows.listRuns(admin, { pageSize }))).toBe(code);
    }
  });

  it('one has its nodes as they started, with those of its version, and no report', async () => {
    const { admin, tenantId } = await world.openTenant();
    const first = definitionOf();
    await world.workflows.create(admin, { definition: first });
    const [run] = await world.seedRuns(tenantId, WORKFLOW, {
      state: 'failed',
      reason: 'timeout',
      failedNode: 'deploy',
      launchedBy: admin.actor,
    });
    const request = { method: 'POST', host: 'deploy.example.com', status: 202 };
    await world.seedNode(tenantId, run, 'deploy', {
      ageSeconds: 10,
      state: 'failed',
      columns: { request, reason: 'timeout', report: { text: MARKER } },
    });
    await world.seedNode(tenantId, run, 'check', {
      ageSeconds: 20,
      columns: { outlet: 'yes', output: { ok: true } },
    });
    // Version 2 has none of these nodes.
    const next = { ...simple(WORKFLOW), title: 'Another title' };
    await world.workflows.update(admin, {
      workflow: WORKFLOW,
      definition: next,
      expectedVersion: 1,
    });

    const detail = await world.workflows.getRun(admin, { run });

    expect(detail).toMatchObject({
      id: run,
      workflowTitle: 'Another title',
      version: 1,
      state: 'failed',
      reason: 'timeout',
      failedNode: 'deploy',
      launchedBy: admin.actor,
      triggerOutput: { replicas: 3 },
      unknownCause: false,
      calledBy: null,
    });
    const node = {
      title: null,
      attempt: 1,
      deadline: null,
      finishedAt: null,
      asks: null,
      responses: [],
      calledRun: null,
      links: [],
      entity: null,
    };
    const startedAt = expect.any(String) as string;
    expect(detail.nodes).toEqual([
      {
        ...node,
        node: 'check',
        type: 'CONDITION',
        state: 'succeeded',
        output: { ok: true },
        outlet: 'yes',
        request: null,
        reason: null,
        startedAt,
      },
      {
        ...node,
        node: 'deploy',
        type: 'WEBHOOK',
        state: 'failed',
        output: null,
        outlet: null,
        request,
        reason: 'timeout',
        startedAt,
      },
    ]);
    const { items } = await world.workflows.listRuns(admin, {});
    expect(JSON.stringify([detail, items])).not.toContain(MARKER);
  });
});
