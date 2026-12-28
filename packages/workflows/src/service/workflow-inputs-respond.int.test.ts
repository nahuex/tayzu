/**
 * Integration tests for task 4.3 of 055-workflow-approvals-and-composition (design D1, D2, D9):
 * answering what a run asks. They cover the scenarios of "A step waits for people" of
 * `specs/workflows/spec.md`, except "Nobody answers", which is of the engine.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  ANA,
  answer,
  openWorkflowWorld,
  person,
  type Caller,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import {
  approval,
  BUTTONS,
  openAsks,
  outcomeOf,
  outlet,
  PLATFORM,
  responder,
  type Ask,
  type Asks,
  type WorkflowInputs,
} from './__fixtures__/asks.js';
import { MARKER, type Json } from '../definition/__fixtures__/definition.js';
import { sumBy } from '../telemetry/__fixtures__/exported.js';
import { createWorkflowInputService } from './workflow-inputs.js';

const CLOSED = 'WORKFLOW_INPUT_CLOSED';
const NOTE = { note: 'Fine' };
const KIB = 1024;

let world: WorkflowWorld;
let asks: Asks;
let service: WorkflowInputs;

beforeAll(async () => {
  world = openWorkflowWorld();
  asks = openAsks();
  service = createWorkflowInputService({ pool: world.pool, authz: world.authz });
  await world.prepare();
});
beforeEach(async () => {
  await world.reset();
});
afterAll(async () => {
  await asks.close();
  await world.close();
});

const respond = (caller: Caller, { request }: Ask, button = 'approve', inputs: unknown = NOTE) =>
  service.respond(caller, { request, button, inputs });

async function newTenant(): Promise<string> {
  const tenantId = world.newTenant();
  await world.seedWorkflows(tenantId, approval());
  return tenantId;
}

/** It looks as if it did not exist, also with a wrong button, and nothing is stored. */
async function expectMissing(caller: Caller, ask: Ask): Promise<void> {
  const before = await asks.stored(ask);
  const missing = await answer(respond(caller, { ...ask, request: randomUUID() }));
  expect(missing).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
  expect(await answer(respond(caller, ask))).toEqual(missing);
  expect(await answer(respond(caller, ask, 'unknown', { unknown: 1 }))).toEqual(missing);
  expect(await asks.stored(ask)).toEqual(before);
}

describe('answering', () => {
  it('Two approvals', async () => {
    const tenantId = await newTenant();
    const ask = await asks.wait(tenantId);
    const [first, second] = [responder(tenantId), responder(tenantId)];
    const before = await asks.stored(ask);

    expect(await respond(first, ask, 'approve', { note: 'Go', tickets: 3 })).toEqual({
      decided: false,
    });
    const between = await asks.stored(ask);
    expect({ ...between, responses: [] }).toEqual(before);
    expect(between.responses).toHaveLength(1);

    expect(await respond(second, ask)).toEqual({ decided: true });

    const { run, node, responses } = await asks.stored(ask);
    const given = [
      { ...first.actor, inputs: { note: 'Go', tickets: 3 } },
      // With the default, as a launch.
      { ...second.actor, inputs: { note: 'Fine', tickets: 1 } },
    ];
    expect(responses).toEqual(
      given.map(({ type, id, inputs }) => ({
        tenant_id: tenantId,
        node_run_id: ask.request,
        responder_type: type,
        responder_id: id,
        button: 'approve',
        inputs,
        responded_at: expect.any(Date) as Date,
      })),
    );
    expect(node).toEqual({
      ...before.node,
      report: {
        selectedOutlet: { identifier: 'approve' },
        responses: given.map(({ type, id, inputs }, index) => ({
          buttonIdentifier: 'approve',
          inputs,
          submitterInfo: {
            type,
            id,
            respondedAt: (responses[index]?.['responded_at'] as Date).toISOString(),
          },
        })),
      },
      reported_at: expect.any(Date) as Date,
    });
    expect(run).toEqual({
      ...before.run,
      state: 'queued',
      wait_until: null,
      not_before: expect.any(Date) as Date,
    });
    expect((run?.['not_before'] as Date).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('Somebody rejects', async () => {
    const tenantId = await newTenant();
    const approved = { by: responder(tenantId).actor, button: 'approve' };
    const ask = await asks.wait(tenantId, { answers: [approved] });

    expect(await respond(responder(tenantId), ask, 'reject')).toEqual({ decided: true });

    const decided = await asks.stored(ask);
    expect(decided.run).toMatchObject({ state: 'queued' });
    // Every answer, also the one of the button that lost.
    expect(decided.node?.['report']).toMatchObject({
      selectedOutlet: { identifier: 'reject' },
      responses: [{ buttonIdentifier: 'approve' }, { buttonIdentifier: 'reject' }],
    });
    for (const button of ['approve', 'reject']) {
      expect(await outcomeOf(respond(responder(tenantId), ask, button))).toBe(CLOSED);
    }
    expect(await asks.stored(ask)).toEqual(decided);
  });

  it('a run that another branch keeps busy stays with its worker', async () => {
    const tenantId = await newTenant();
    const ask = await asks.wait(tenantId, { runState: 'running' });
    const { run } = await asks.stored(ask);

    expect(await respond(responder(tenantId), ask, 'reject')).toEqual({ decided: true });

    const decided = await asks.stored(ask);
    expect(decided.run).toEqual(run);
    expect(decided.node?.['report']).toMatchObject({ selectedOutlet: { identifier: 'reject' } });
  });

  it('inputs are optional when the form needs none', async () => {
    const tenantId = await newTenant();
    const userInputs = { properties: {}, buttons: BUTTONS };
    const { request } = await asks.wait(tenantId, { config: { userInputs } });
    const input = { request, button: 'approve' };
    expect(await service.respond(responder(tenantId), input)).toEqual({ decided: false });
  });
});

describe('who can answer', () => {
  it.each<[string, Json, Parameters<typeof person>[1]]>([
    ['a member of the role', { roles: ['member'] }, { role: 'member' }],
    ['an administrator, with their role', { roles: ['admin'] }, {}],
    ['a member of the team', { teams: ['web', PLATFORM] }, { role: 'member', teams: [PLATFORM] }],
    ['the person that it names', { users: [ANA] }, { role: 'member', userIdentifier: ANA }],
    [
      'the person that it names, with their email in another case',
      { users: ['Ana@Example.com'] },
      { role: 'member', userIdentifier: 'aNA@example.COM' },
    ],
  ])('%s', async (_who, responders, who) => {
    const tenantId = await newTenant();
    const ask = await asks.wait(tenantId, { config: { responders } });
    expect(await respond(person(tenantId, who), ask)).toEqual({ decided: false });
  });

  it.each<[string, Json, Parameters<typeof person>[1]]>([
    ['an administrator', { teams: [PLATFORM], users: [ANA], roles: ['member'] }, {}],
    ['a member of another team', { teams: [PLATFORM] }, { role: 'member', teams: ['payments'] }],
    ['a member, when it asks administrators', { roles: ['admin'] }, { role: 'member' }],
    ['another person', { users: [ANA] }, { role: 'member', userIdentifier: 'eva@example.com' }],
    ['somebody with no email', { users: [ANA] }, { role: 'member' }],
  ])('Somebody that the node does not name: %s', async (_who, responders, who) => {
    const tenantId = await newTenant();
    const ask = await asks.wait(tenantId, { config: { responders } });
    await expectMissing(person(tenantId, who), ask);
  });

  const everyList = { roles: ['admin', 'member'], teams: [PLATFORM], users: [ANA] };
  it.each(['member', 'admin'] as const)('Their own request: %s', async (role) => {
    const tenantId = await newTenant();
    const caller = responder(tenantId, { role, userIdentifier: ANA });
    const ask = await asks.wait(tenantId, {
      config: { responders: everyList },
      launchedBy: caller.actor,
      causedBy: [caller.actor],
    });
    await expectMissing(caller, ask);
  });

  const integration = { type: 'integration', id: 'github' };
  it.each([
    ['in the run that it started', 'event', []],
    ['with an integration, on behalf of them', 'event', [integration]],
    ['in a run that it called', 'workflow', []],
    ['in a run that started at its end', 'run', []],
  ] as const)('Their own change: %s', async (_where, triggerType, others) => {
    const tenantId = await newTenant();
    const caller = responder(tenantId);
    const causedBy = [...others, caller.actor];
    const ask = await asks.wait(tenantId, { triggerType, causedBy });
    await expectMissing(caller, ask);
    expect(await respond(responder(tenantId), ask)).toEqual({ decided: false });
  });

  it('Their own request, one workflow later', async () => {
    const tenantId = await newTenant();
    const caller = responder(tenantId);
    // It has nobody as launcher, and the cause of the run that it follows.
    const ask = await asks.wait(tenantId, { triggerType: 'run', causedBy: [caller.actor] });
    await expectMissing(caller, ask);
  });

  it('another actor with the same id is not who caused it', async () => {
    const tenantId = await newTenant();
    const caller = responder(tenantId);
    const causedBy = [{ type: 'agent', id: caller.actor.id }];
    const ask = await asks.wait(tenantId, { causedBy });
    expect(await respond(caller, ask)).toEqual({ decided: false });
  });

  it('who caused it can answer with `allowLauncher`, once, and only when it names them', async () => {
    const tenantId = await newTenant();
    const [caller, stranger] = [responder(tenantId), person(tenantId)];
    const ask = await asks.wait(tenantId, {
      config: { allowLauncher: true },
      launchedBy: caller.actor,
      causedBy: [caller.actor, stranger.actor],
    });
    await expectMissing(stranger, ask);
    expect(await respond(caller, ask)).toEqual({ decided: false });
    expect(await outcomeOf(respond(caller, ask))).toBe(CLOSED);
  });

  it.each(['member', 'admin'] as const)('An agent: %s', async (role) => {
    const tenantId = await newTenant();
    const config = { responders: everyList, allowLauncher: true };
    const ask = await asks.wait(tenantId, { config });
    await expectMissing(responder(tenantId, { type: 'agent', role }), ask);
  });

  it('another tenant', async () => {
    const ask = await asks.wait(await newTenant(), { config: { responders: everyList } });
    const other = await newTenant();
    await expectMissing(responder(other, { role: 'admin', userIdentifier: ANA }), ask);
  });

  it('a request that is not an id does not exist, and an unknown field is refused', async () => {
    const tenantId = await newTenant();
    const caller = responder(tenantId);
    const missing = await answer(respond(caller, { run: '', request: randomUUID() }));
    for (const request of ['not-an-id', "' or 1=1 --"]) {
      expect(await answer(respond(caller, { run: '', request }))).toEqual(missing);
    }
    const { request } = await asks.wait(tenantId);
    const input = { request, button: 'approve', inputs: NOTE, tenantId: 'other' };
    expect(await outcomeOf(service.respond(caller, input))).toBe('CATALOG_VALIDATION_FAILED');
  });

  it('Cerbos gets the lists and whether the caller is named, and never an email', async () => {
    const tenantId = await newTenant();
    const responders = { roles: ['admin'], teams: [PLATFORM], users: [ANA] };
    const ana = person(tenantId, { role: 'member', userIdentifier: ANA });
    const other = person(tenantId, { role: 'member' });
    const agent = person(tenantId, { role: 'member', type: 'agent' });
    const causedBy = [other.actor];
    const ask = await asks.wait(tenantId, { config: { responders }, causedBy });
    const open = await asks.wait(tenantId, {
      config: { responders, allowLauncher: true },
      causedBy,
    });

    for (const [caller, asked, namedUser, causedByCaller] of [
      [ana, ask, true, false],
      [other, ask, false, true],
      [other, open, false, false],
      [agent, ask, false, false],
    ] as const) {
      world.seen.cerbos.length = 0;
      await outcomeOf(respond(caller, asked));
      const checks = world.checks('workflow_input', 'respond');
      expect(checks.length).toBeGreaterThanOrEqual(1);
      for (const { attr } of checks) {
        expect(attr).toEqual({
          tenantId,
          respondRoles: ['admin'],
          respondTeams: [PLATFORM],
          namedUser,
          causedByCaller,
          responderType: caller.actor.type,
        });
      }
      expect(JSON.stringify(world.seen.cerbos)).not.toContain('@');
    }
  });
});

describe('what is closed', () => {
  it('Twice', async () => {
    const tenantId = await newTenant();
    const ask = await asks.wait(tenantId);
    const caller = responder(tenantId);
    await respond(caller, ask);
    const first = await asks.stored(ask);

    for (const button of ['approve', 'reject']) {
      expect(await outcomeOf(respond(caller, ask, button, { note: 'Again' }))).toBe(CLOSED);
    }
    expect(await asks.stored(ask)).toEqual(first);
  });

  it.each([
    ['its time passed', { endsInMs: -1000 }],
    ['the run failed, and its node is still open', { runState: 'failed' }],
    ['the run succeeded, and its node is still open', { runState: 'succeeded' }],
    ['the node failed', { state: 'failed' }],
    ['the node succeeded', { state: 'succeeded' }],
    [
      'others decided, and no worker took it yet',
      {
        runState: 'queued',
        report: { selectedOutlet: { identifier: 'approve' }, responses: [] },
      },
    ],
  ])('%s', async (_why, seed) => {
    const tenantId = await newTenant();
    const ask = await asks.wait(tenantId, seed);
    const before = await asks.stored(ask);

    expect(await outcomeOf(respond(responder(tenantId), ask, 'reject'))).toBe(CLOSED);
    expect(await asks.stored(ask)).toEqual(before);
    // Only for who could answer it.
    await expectMissing(person(tenantId), ask);
  });

  it('an answer that waits for the row past the deadline', async () => {
    const tenantId = await newTenant();
    const ask = await asks.wait(tenantId, { endsInMs: 1500 });
    const before = await asks.stored(ask);

    let pending: Promise<unknown> | undefined;
    await asks.whileHeld(ask, async (untilBlocked) => {
      pending = outcomeOf(respond(responder(tenantId), ask, 'reject'));
      await untilBlocked(1);
      // It came in time, and what follows is about the wait.
      expect(await asks.isLate(ask)).toBe(false);
      await expect.poll(() => asks.isLate(ask), { timeout: 5000, interval: 20 }).toBe(true);
    });

    expect(await pending).toBe(CLOSED);
    expect(await asks.stored(ask)).toEqual(before);
  });
});

describe('at the same time', () => {
  it('Two at once', async () => {
    const tenantId = await newTenant();
    const answers = ['approve', 'reject'].map((button) => ({
      by: responder(tenantId).actor,
      button,
    }));
    const config = { outlets: [outlet('approve', 2), outlet('reject', 2)] };
    const ask = await asks.wait(tenantId, { config, answers });

    let pending: readonly Promise<unknown>[] = [];
    await asks.whileHeld(ask, async (untilBlocked) => {
      pending = ['approve', 'reject'].map((button) =>
        outcomeOf(respond(responder(tenantId), ask, button)),
      );
      await untilBlocked(2);
    });

    const outcomes = await Promise.all(pending);
    expect(outcomes).toContainEqual({ decided: true });
    expect(outcomes).toContain(CLOSED);
    const winner = outcomes[0] === CLOSED ? 'reject' : 'approve';
    const { node, run, responses } = await asks.stored(ask);
    expect(responses.map(({ button }) => button)).toEqual(
      expect.arrayContaining(['approve', 'reject', winner]),
    );
    expect(responses).toHaveLength(3);
    expect(node?.['report']).toMatchObject({ selectedOutlet: { identifier: winner } });
    expect((node?.['report'] as { responses: unknown[] }).responses).toHaveLength(3);
    expect(run).toMatchObject({ state: 'queued' });
  });

  it('the same person twice counts once', async () => {
    const tenantId = await newTenant();
    const ask = await asks.wait(tenantId);
    const caller = responder(tenantId);

    let pending: readonly Promise<unknown>[] = [];
    await asks.whileHeld(ask, async (untilBlocked) => {
      pending = [1, 2].map(() => outcomeOf(respond(caller, ask)));
      await untilBlocked(2);
    });

    const outcomes = await Promise.all(pending);
    expect(outcomes).toContainEqual({ decided: false });
    expect(outcomes).toContain(CLOSED);
    const { node, run, responses } = await asks.stored(ask);
    expect(responses).toHaveLength(1);
    expect(node).toMatchObject({ report: null });
    expect(run).toMatchObject({ state: 'waiting' });
  });
});

describe('an answer that is wrong', () => {
  it.each<[string, string, unknown, string]>([
    ['a button that is not there', MARKER, NOTE, '/button'],
    ['one that is missing', 'approve', {}, '/inputs/note'],
    ['no inputs', 'approve', undefined, '/inputs/note'],
    ['one that is unknown', 'approve', { ...NOTE, other: MARKER }, '/inputs/other'],
    ['one of another type', 'approve', { ...NOTE, tickets: MARKER }, '/inputs/tickets'],
    ['one that is too small', 'approve', { ...NOTE, tickets: -1 }, '/inputs/tickets'],
  ])('%s', async (_what, button, inputs, path) => {
    const tenantId = await newTenant();
    const ask = await asks.wait(tenantId);
    const before = await asks.stored(ask);

    const input = { request: ask.request, button, ...(inputs !== undefined && { inputs }) };
    const given = await answer(service.respond(responder(tenantId), input));

    expect(given).toMatchObject({ code: 'WORKFLOW_INPUT_INVALID', issues: [{ path }] });
    expect(given['issues']).toHaveLength(1);
    expect(JSON.stringify(given) + (await world.telemetry())).not.toContain(MARKER);
    expect(await asks.stored(ask)).toEqual(before);
  });

  it('one that names an entity that does not exist', async () => {
    const { tenantId } = await world.openTenant();
    await world.seedWorkflows(tenantId, approval());
    const service_ = { type: 'string', format: 'entity', blueprint: 'service', title: 'Service' };
    const userInputs = { properties: { service: service_ }, buttons: BUTTONS };
    const ask = await asks.wait(tenantId, { config: { userInputs } });
    const caller = responder(tenantId);

    // `platform` exists, and is of another blueprint.
    const wrong = await answer(respond(caller, ask, 'approve', { service: 'platform' }));
    expect(wrong).toMatchObject({
      code: 'WORKFLOW_INPUT_INVALID',
      issues: [{ path: '/inputs/service' }],
    });
    expect((await asks.stored(ask)).responses).toEqual([]);
    expect(await respond(caller, ask, 'approve', { service: 'api' })).toEqual({ decided: false });
  });

  it('the answers of one node have at most 200 KiB', async () => {
    const tenantId = await newTenant();
    const over = 'CATALOG_LIMIT_EXCEEDED';
    const note = (kib: number) => ({ note: 'x'.repeat(kib * KIB) });
    const large = { by: responder(tenantId).actor, button: 'approve', inputs: note(150) };
    const ask = await asks.wait(tenantId, { answers: [large] });
    const before = await asks.stored(ask);

    const caller = responder(tenantId);
    expect(await outcomeOf(respond(caller, ask, 'approve', note(60)))).toBe(over);
    expect(await asks.stored(ask)).toEqual(before);
    // It did not count as their answer.
    expect(await respond(caller, ask, 'approve', note(40))).toEqual({ decided: true });

    const alone = await asks.wait(tenantId);
    expect(await outcomeOf(respond(caller, alone, 'approve', note(210)))).toBe(over);
    expect((await asks.stored(alone)).responses).toEqual([]);
  });
});

it('the log says who answered what, the counter how, and nothing has a text', async () => {
  const tenantId = await newTenant();
  const secret = `press-${MARKER}`;
  const config = {
    userInputs: {
      properties: { note: { type: 'string', title: MARKER } },
      buttons: [{ identifier: secret, label: MARKER }],
    },
    outlets: [outlet(secret, 2)],
    responders: { teams: [PLATFORM], users: [ANA] },
  };
  const ask = await asks.wait(tenantId, { config, description: MARKER });
  const [first, second] = [responder(tenantId), responder(tenantId, { userIdentifier: ANA })];

  // What is refused says nothing.
  await outcomeOf(respond(person(tenantId), ask, secret));
  await outcomeOf(respond(first, ask, 'unknown'));
  expect(await respond(first, ask, secret, { note: MARKER })).toEqual({ decided: false });
  await outcomeOf(respond(first, ask, secret, { note: MARKER }));
  expect(await respond(second, ask, secret, { note: MARKER })).toEqual({ decided: true });

  expect((await world.events()).security).toEqual(
    [first, second].map(({ actor }) => ({
      name: 'catalog.security.workflow_input_answered',
      level: 9,
      scope: '@tayzu/workflows',
      attributes: {
        'tayzu.tenant.id': tenantId,
        'tayzu.actor.type': 'user',
        'tayzu.actor.id': actor.id,
        'tayzu.workflow.run.id': ask.run,
        'tayzu.workflow.node_run.id': ask.request,
      },
    })),
  );
  expect(await sumBy('tayzu.workflows.responses', 'tayzu.workflow.outcome')).toEqual({
    counted: 1,
    decided: 1,
  });
  const telemetry = await world.telemetry();
  expect(telemetry).toContain('"workflowInputs.respond"');
  for (const text of [MARKER, ANA]) expect(telemetry).not.toContain(text);
});
