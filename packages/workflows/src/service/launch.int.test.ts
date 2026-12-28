/**
 * Integration tests for task 4.5 of 006-workflow-engine-core (design D5, D6, D12): launching a
 * workflow. They cover the scenarios of "A person launches a workflow" of `specs/workflows/spec.md`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  ANA,
  answer,
  codeOf,
  codesOf,
  definitionOf,
  openWorkflowWorld,
  person,
  securityEvent,
  simple,
  WORKFLOW,
  type Caller,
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

const launch = (caller: Caller, input: Json = {}) =>
  world.workflows.run(caller, { workflow: WORKFLOW, trigger: 'form', ...input });

/** A new tenant with a workflow whose trigger has no inputs. */
async function tenantWith(form: Json): Promise<string> {
  const tenantId = world.newTenant();
  await world.seedWorkflows(tenantId, simple(WORKFLOW, form));
  return tenantId;
}

describe('launching a workflow', () => {
  it('A member launches it', async () => {
    const { tenantId } = await world.openTenant();
    await world.seedWorkflows(tenantId, definitionOf());
    const member = person(tenantId, { role: 'member', teams: ['payments'] });
    await world.reset();

    const inputs = { service: 'api', reviewers: [ANA], team: 'platform' };
    const run = await launch(member, { inputs });

    expect(run).toEqual({
      id: expect.any(String) as string,
      workflow: WORKFLOW,
      workflowTitle: 'Deploy a service',
      version: 1,
      trigger: 'form',
      triggerType: 'manual',
      state: 'queued',
      reason: null,
      failedNode: null,
      launchedBy: member.actor,
      createdAt: new Date(run.createdAt).toISOString(),
      startedAt: null,
      finishedAt: null,
      cancelRequestedAt: null,
      retries: 0,
    });
    expect((await world.stored(tenantId)).runs).toMatchObject([
      {
        id: run.id,
        version: 1,
        state: 'queued',
        trigger_output: { ...inputs, replicas: 2 },
        launched_by_type: 'user',
        launched_by_id: member.actor.id,
        chain: 0,
        trace_parent: await world.traceParentOf('workflows.run'),
      },
    ]);
    expect((await world.events()).security).toEqual([securityEvent('launched', member)]);
    const telemetry = await world.telemetry();
    for (const text of [ANA, 'reviewers', 'replicas', 'Deploy a service']) {
      expect(telemetry).not.toContain(text);
    }
  });

  const member = { role: 'member' } as const;
  it.each([
    ['A member of the role', { roles: ['member'] }, member],
    ['A member of the team', { teams: ['payments'] }, { ...member, teams: ['web', 'payments'] }],
    ['The person that it names', { users: [ANA] }, { ...member, userIdentifier: ANA }],
    [
      'An agent of the team',
      { teams: ['payments'] },
      { ...member, type: 'agent', teams: ['payments'] },
    ],
    ['An administrator, without permissions', undefined, {}],
    ['An administrator that it does not name', { teams: ['payments'] }, {}],
  ] as const)('%s may launch it', async (_who, permissions, who) => {
    const caller = person(await tenantWith({ permissions }), who);
    expect(await launch(caller)).toMatchObject({ state: 'queued', launchedBy: caller.actor });
  });

  it.each([
    ['Somebody else', { teams: ['payments'] }, { ...member, teams: ['web'] }],
    [
      'Somebody else, with another name',
      { users: [ANA] },
      { ...member, userIdentifier: 'eva@example.com' },
    ],
    ['A machine, which has no name', { users: [ANA] }, { ...member, type: 'agent' }],
    ['Without permissions', undefined, { ...member, teams: ['payments'] }],
    ['Only for administrators', { roles: ['admin'] }, member],
  ] as const)('%s', async (_who, permissions, who) => {
    const tenantId = await tenantWith({ permissions });
    const caller = person(tenantId, who);

    // Not even a wrong input says that it is there.
    const given = await answer(launch(caller, { inputs: { unknown: 1 } }));

    expect(given).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    expect(await answer(launch(caller, { workflow: 'missing' }))).toEqual(given);
    expect(await answer(launch(caller, { trigger: 'missing' }))).toEqual(given);
    expect(await world.workflows.list(caller, {})).toEqual({ items: [] });
    expect((await world.stored(tenantId)).runs).toEqual([]);
    expect((await world.events()).security).toEqual([]);
  });

  it('a node that is not a manual trigger does not exist here', async () => {
    const tenantId = world.newTenant();
    await world.seedWorkflows(tenantId, definitionOf());
    const admin = person(tenantId);
    const missing = await answer(launch(admin, { trigger: 'missing' }));

    expect(missing).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    for (const trigger of ['changed', 'nightly', 'check']) {
      expect(await answer(launch(admin, { trigger }))).toEqual(missing);
    }
  });

  it('Not published', async () => {
    const tenantId = await tenantWith({ published: false });

    // Before its inputs, and only for who may launch it.
    const wrong = { inputs: { unknown: 1 } };
    expect(await answer(launch(person(tenantId), wrong))).toMatchObject({
      code: 'WORKFLOW_NOT_AVAILABLE',
      details: { reason: 'not_published' },
    });
    expect(await answer(launch(person(tenantId, member)))).toMatchObject({
      code: 'CATALOG_NOT_FOUND',
    });
    expect((await world.stored(tenantId)).runs).toEqual([]);
  });

  describe('An input that is wrong', () => {
    let admin: Caller;

    beforeAll(async () => {
      const other = await world.openTenant();
      await world.seedEntities(other.tenantId, 'service', [MARKER]);
      ({ admin } = await world.openTenant());
      await world.seedWorkflows(admin.tenantId, definitionOf());
    });

    it.each<[string, unknown, string]>([
      ['is missing', undefined, '/inputs/service'],
      ['is unknown', { service: 'api', other: MARKER }, '/inputs/other'],
      ['is of another type', { service: 'api', replicas: MARKER }, '/inputs/replicas'],
      ['names an entity of another organization', { service: MARKER }, '/inputs/service'],
      ['names an entity of another blueprint', { service: 'platform' }, '/inputs/service'],
      [
        'names a person that does not exist',
        { service: 'api', reviewers: [ANA, MARKER] },
        '/inputs/reviewers/1',
      ],
      ['names a team that does not exist', { service: 'api', team: MARKER }, '/inputs/team'],
    ])('%s', async (_what, inputs, path) => {
      const given = await answer(launch(admin, { inputs }));

      expect(given).toMatchObject({ code: 'WORKFLOW_INPUT_INVALID', issues: [{ path }] });
      expect(given['issues']).toHaveLength(1);
      expect(JSON.stringify(given) + (await world.telemetry())).not.toContain(MARKER);
      expect((await world.stored(admin.tenantId)).runs).toEqual([]);
      expect((await world.events()).security).toEqual([]);
    });
  });

  it('An agent launches it', async () => {
    const permissions = { teams: ['payments'] };
    const userInputs = { properties: { count: { type: 'integer', default: 2 } } };
    const tenantId = await tenantWith({ permissions, userInputs });
    await world.seedWorkflows(tenantId, simple('closed'));
    const callers = (['user', 'agent'] as const).map((type) =>
      person(tenantId, { ...member, type, teams: ['payments'] }),
    );
    const both = (input: Json) =>
      Promise.all(callers.map((caller) => answer(launch(caller, input))));

    const runs = await Promise.all(callers.map((caller) => launch(caller)));
    expect(runs.map(({ launchedBy }) => launchedBy)).toEqual(callers.map(({ actor }) => actor));
    const [first, second] = runs.map((run) => ({ ...run, id: '', launchedBy: '', createdAt: '' }));
    expect(second).toEqual(first);

    for (const [input, code] of [
      [{ inputs: { count: 'x' } }, 'WORKFLOW_INPUT_INVALID'],
      [{ workflow: 'closed' }, 'CATALOG_NOT_FOUND'],
    ] as const) {
      const [person_, agent] = await both(input);
      expect(person_).toMatchObject({ code });
      expect(agent).toEqual(person_);
    }
  });

  it('Cerbos gets the permissions and whether the caller is named, and never an email', async () => {
    const permissions = { roles: ['admin'], teams: ['payments'], users: [ANA] };
    const tenantId = await tenantWith({ permissions });
    const ana = person(tenantId, { ...member, userIdentifier: ANA });
    const eva = person(tenantId, { ...member, userIdentifier: 'eva@example.com' });

    for (const [caller, namedUser] of [
      [ana, true],
      [eva, false],
    ] as const) {
      world.seen.cerbos.length = 0;
      await answer(launch(caller));
      await world.workflows.list(caller, {});
      const checks = world.checks('workflow', 'execute');
      expect(checks.length).toBeGreaterThanOrEqual(2);
      for (const check of checks) {
        expect(check).toEqual({
          id: WORKFLOW,
          attr: {
            tenantId,
            executeRoles: ['admin'],
            executeTeams: ['payments'],
            namedUser,
            policyMatched: true,
          },
        });
      }
      expect(JSON.stringify(world.seen.cerbos)).not.toContain('@');
    }
  });
});

describe('the limits of the launches', () => {
  it('60 in a minute, also at the same time', async () => {
    const tenantId = await tenantWith({});
    const other = await tenantWith({});
    // What does not count: an older one, one that nobody launched, and those of another tenant.
    await world.seedRuns(tenantId, WORKFLOW, { count: 10, ageSeconds: 90 });
    await world.seedRuns(tenantId, WORKFLOW, { count: 10, ageSeconds: 5, triggerType: 'event' });
    await world.seedRuns(other, WORKFLOW, { count: 60, ageSeconds: 5 });
    await world.seedRuns(tenantId, WORKFLOW, { count: 57, ageSeconds: 5 });

    const six = Array.from({ length: 6 }, () => launch(person(tenantId)));
    const over = 'CATALOG_LIMIT_EXCEEDED';
    expect(await codesOf(six)).toEqual([over, over, over, 'ok', 'ok', 'ok']);
    expect(await answer(launch(person(tenantId)))).toMatchObject({
      code: over,
      details: { limit: 'workflows.launchesPerMinute' },
    });
    expect((await world.events()).security).toHaveLength(3);
  });

  it('Too many runs waiting, also at the same time', async () => {
    const tenantId = await tenantWith({});
    await world.seedRuns(tenantId, WORKFLOW, { count: 5, state: 'waiting' });
    await world.seedRuns(tenantId, WORKFLOW, { count: 998, state: 'queued', triggerType: 'event' });

    const five = Array.from({ length: 5 }, () => launch(person(tenantId)));
    const full = 'WORKFLOW_QUEUE_FULL';
    expect(await codesOf(five)).toEqual([full, full, full, 'ok', 'ok']);
    // The inputs come before the limits.
    expect(await answer(launch(person(tenantId), { inputs: { unknown: 1 } }))).toMatchObject({
      code: 'WORKFLOW_INPUT_INVALID',
    });
  });

  it('500 of the same launcher that wait: they launch no more, and the others do', async () => {
    const tenantId = await tenantWith({});
    const [ana, eva] = [person(tenantId), person(tenantId)];
    const seed = { state: 'waiting', launchedBy: ana.actor } as const;
    await world.seedRuns(tenantId, WORKFLOW, { ...seed, count: 499 });
    // What does not count: those that ended, and those of nobody.
    await world.seedRuns(tenantId, WORKFLOW, { count: 5, launchedBy: ana.actor });
    await world.seedRuns(tenantId, WORKFLOW, { count: 5, state: 'waiting', triggerType: 'event' });
    expect(await codeOf(launch(ana))).toBe('ok');

    // One that theirs called is of the same launcher.
    await world.seedRuns(tenantId, WORKFLOW, { ...seed, triggerType: 'workflow' });
    const { runs } = await world.stored(tenantId);
    expect(await codeOf(launch(ana))).toBe('WORKFLOW_QUEUE_FULL');
    expect((await world.stored(tenantId)).runs).toHaveLength(runs.length);
    expect(await codeOf(launch(eva))).toBe('ok');
  });
});
