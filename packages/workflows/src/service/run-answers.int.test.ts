/**
 * Integration tests of what `getRun` adds in 055-workflow-approvals-and-composition (design D1, D3,
 * D8): what a node asks, who answered, and the runs that call and are called.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
import {
  approval,
  BUTTONS,
  openAsks,
  PLATFORM,
  type Asks,
  type AskSeed,
} from './__fixtures__/asks.js';
import type { Json } from '../definition/__fixtures__/definition.js';
import type { ReadNames } from './workflow-operation.js';

const CALLED = 'create-environment';

let world: WorkflowWorld;
let asks: Asks;

beforeAll(async () => {
  world = openWorkflowWorld();
  asks = openAsks();
  await world.prepare();
});
beforeEach(async () => {
  await world.reset();
});
afterAll(async () => {
  await asks.close();
  await world.close();
});

async function newTenant(): Promise<string> {
  const tenantId = world.newTenant();
  await world.seedWorkflows(tenantId, approval(), simple(CALLED));
  return tenantId;
}

async function detailOf(caller: Caller, run: string) {
  const detail = await world.workflows.getRun(caller, { run });
  const node = (name: string): Json | undefined => detail.nodes.find((one) => one['node'] === name);
  return { detail, node };
}

describe('what a node asks', () => {
  it('has its text, its buttons, who can answer and the answers, the oldest first', async () => {
    const tenantId = await newTenant();
    const launcher = person(tenantId, { role: 'member' });
    const [first, second] = [person(tenantId).actor, person(tenantId).actor];
    const ask = await asks.wait(tenantId, {
      config: {
        responders: { roles: ['Admin'], teams: [PLATFORM], users: [ANA] },
        allowLauncher: true,
      },
      description: 'Deploy api to production?',
      launchedBy: launcher.actor,
      causedBy: [launcher.actor],
      answers: [
        { by: second, button: 'reject', inputs: { note: 'No', tickets: 1 }, ageSeconds: 20 },
        { by: first, button: 'approve', inputs: { note: 'Go', tickets: 4 }, ageSeconds: 40 },
      ],
    });
    const { responses } = await asks.stored(ask);

    // Who launched it sees it too.
    for (const caller of [launcher, person(tenantId)]) {
      const { node } = await detailOf(caller, ask.run);
      expect(node('approve')).toMatchObject({
        type: 'INPUT',
        state: 'waiting',
        asks: {
          description: 'Deploy api to production?',
          buttons: BUTTONS,
          responders: { roles: ['admin'], teams: [PLATFORM], users: [ANA] },
          allowLauncher: true,
        },
        responses: [
          {
            button: 'approve',
            inputs: { note: 'Go', tickets: 4 },
            responder: { ...first, name: null },
          },
          {
            button: 'reject',
            inputs: { note: 'No', tickets: 1 },
            responder: { ...second, name: null },
          },
        ].map((given, index) => ({
          ...given,
          respondedAt: (responses[index]?.['responded_at'] as Date).toISOString(),
        })),
        calledRun: null,
      });
      expect(Object.keys(node('approve')?.['asks'] as Json).sort()).toEqual([
        'allowLauncher',
        'buttons',
        'description',
        'responders',
      ]);
      // One that asks nothing.
      expect(node('hook')).toMatchObject({ asks: null, responses: [], calledRun: null });
    }
  });

  it('stays when the node ended, and each node has its own answers', async () => {
    const tenantId = await newTenant();
    const [one, other] = [person(tenantId).actor, person(tenantId).actor];
    const ended = await asks.wait(tenantId, {
      state: 'succeeded',
      ageSeconds: 100,
      answers: [{ by: one, button: 'approve' }],
    });
    await asks.wait(tenantId, {
      run: ended.run,
      node: 'confirm',
      description: 'Sure?',
      answers: [{ by: other, button: 'reject' }],
    });

    const { node } = await detailOf(person(tenantId), ended.run);

    expect(node('approve')).toMatchObject({
      state: 'succeeded',
      asks: { description: 'Deploy api?', allowLauncher: false },
      responses: [{ button: 'approve', responder: { ...one, name: null } }],
    });
    expect(node('confirm')).toMatchObject({
      asks: { description: 'Sure?' },
      responses: [{ button: 'reject', responder: { ...other, name: null } }],
    });
  });

  it('has the names of who answered, asked for the caller and only for that run', async () => {
    const tenantId = await newTenant();
    const [caller, launcher] = [person(tenantId), person(tenantId).actor];
    const [known, gone, elsewhere] = [
      person(tenantId).actor,
      person(tenantId).actor,
      person(tenantId).actor,
    ];
    const readNames = vi.fn<ReadNames>(() => Promise.resolve(new Map([[known.id, 'Ana Known']])));
    const { run } = await asks.wait(tenantId, {
      launchedBy: launcher,
      answers: [
        { by: known, button: 'approve', ageSeconds: 40 },
        { by: gone, button: 'approve', ageSeconds: 20 },
      ],
    });
    await asks.wait(tenantId, { answers: [{ by: elsewhere, button: 'approve' }] });

    const detail = await world.service({ readNames }).getRun(caller, { run });

    const asked = detail.nodes.find(({ node }) => node === 'approve');
    expect(asked).toMatchObject({
      responses: [
        { responder: { ...known, name: 'Ana Known' } },
        { responder: { ...gone, name: null } },
      ],
    });
    expect(readNames).toHaveBeenCalledTimes(1);
    const [context, ids] = readNames.mock.calls[0] ?? [];
    expect(context).toMatchObject({ tenantId, actor: caller.actor });
    expect(new Set(ids)).toEqual(new Set([known.id, gone.id]));
  });
});

describe('the cause of a run', () => {
  const integration = { type: 'integration', id: 'hidden-cause' };
  const agent = { type: 'agent', id: 'hidden-cause' };
  const user = { type: 'user', id: 'hidden-cause' };
  it.each<[string, AskSeed, boolean]>([
    ['an integration', { triggerType: 'event', causedBy: [integration] }, true],
    ['a run that an integration caused', { triggerType: 'run', causedBy: [integration] }, true],
    ['an agent', { triggerType: 'event', causedBy: [agent] }, true],
    ['an agent, for a person', { triggerType: 'event', causedBy: [agent, user] }, false],
    ['a person', { triggerType: 'event', causedBy: [user] }, false],
    ['a schedule', { triggerType: 'schedule' }, false],
  ])('%s', async (_who, seed, unknownCause) => {
    const tenantId = await newTenant();
    const { run } = await asks.wait(tenantId, seed);

    const { detail } = await detailOf(person(tenantId), run);

    expect(detail).toMatchObject({ launchedBy: null, unknownCause, calledBy: null });
    // Not even an administrator sees who it was.
    expect(JSON.stringify(detail)).not.toContain('hidden-cause');
  });

  it.each<[string, AskSeed, boolean]>([
    ['an agent', { launchedBy: agent, causedBy: [agent] }, true],
    ['an integration', { launchedBy: integration, causedBy: [integration] }, true],
    ['an agent, for a person', { launchedBy: agent, causedBy: [agent, user] }, false],
    ['a person', { launchedBy: user, causedBy: [user] }, false],
  ])('%s launched it', async (_who, seed, unknownCause) => {
    const tenantId = await newTenant();
    const { run } = await asks.wait(tenantId, seed);

    const { detail } = await detailOf(person(tenantId), run);

    expect(detail).toMatchObject({ launchedBy: seed.launchedBy, unknownCause });
  });
});

describe('a run that calls another', () => {
  it('each one has the id of the other, for who launched the first', async () => {
    const tenantId = await newTenant();
    const launcher = person(tenantId, { role: 'member' });
    const { run } = await asks.wait(tenantId, { launchedBy: launcher.actor });
    const { id, create } = await asks.called(tenantId, run, CALLED, launcher.actor);

    // The node started, and there is no run yet.
    const before = await detailOf(launcher, run);
    expect(before.node('call')).toMatchObject({ type: 'EXECUTE_WORKFLOW', calledRun: null });

    await create();

    for (const caller of [launcher, person(tenantId)]) {
      const caller_ = await detailOf(caller, run);
      expect(caller_.detail).toMatchObject({ calledBy: null });
      expect(caller_.node('call')).toMatchObject({ calledRun: id, asks: null, responses: [] });
      const { detail } = await detailOf(caller, id);
      expect(detail).toMatchObject({ id, workflow: CALLED, calledBy: run });
    }
  });

  it('another member and another tenant see neither', async () => {
    const tenantId = await newTenant();
    const launcher = person(tenantId, { role: 'member' });
    const { run } = await asks.wait(tenantId, { launchedBy: launcher.actor });
    const { id, create } = await asks.called(tenantId, run, CALLED, launcher.actor);
    await create();

    for (const caller of [person(tenantId, { role: 'member' }), person(await newTenant())]) {
      for (const one of [run, id]) {
        const given = await answer(world.workflows.getRun(caller, { run: one }));
        expect(given).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
      }
    }
  });
});
