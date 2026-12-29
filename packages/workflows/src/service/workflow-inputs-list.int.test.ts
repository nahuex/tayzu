/**
 * Integration tests for task 4.4 of 055-workflow-approvals-and-composition (design D1, D2): what
 * waits for the caller. They cover the list of "A step waits for people" of `specs/workflows/spec.md`.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  ANA,
  openWorkflowWorld,
  person,
  type Caller,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import {
  APPROVAL,
  approval,
  BUTTONS,
  openAsks,
  outcomeOf,
  PLATFORM,
  responder,
  type Ask,
  type Asks,
  type AskSeed,
  type WorkflowInputs,
} from './__fixtures__/asks.js';
import { MARKER } from '../definition/__fixtures__/definition.js';
import { createWorkflowInputService } from './workflow-inputs.js';
import type { ReadNames } from './workflow-operation.js';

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

async function newTenant(): Promise<string> {
  const tenantId = world.newTenant();
  await world.seedWorkflows(tenantId, approval());
  return tenantId;
}

async function listed(caller: Caller): Promise<unknown[]> {
  return (await service.list(caller, {})).items.map(({ id }) => id);
}

const requests = (all: readonly Ask[]) => all.map(({ request }) => request);

it('gives the text, the form and the buttons, and nothing of the run', async () => {
  const tenantId = await newTenant();
  const [caller, launcher, author] = [
    responder(tenantId),
    person(tenantId).actor,
    person(tenantId).actor,
  ];
  const first = await asks.wait(tenantId, {
    ageSeconds: 300,
    launchedBy: launcher,
    causedBy: [launcher],
    description: 'Deploy api to production?',
    answers: [{ by: author, button: 'approve', inputs: { note: MARKER } }],
  });
  const second = await asks.wait(tenantId, {
    ageSeconds: 200,
    node: 'confirm',
    triggerType: 'event',
    causedBy: [{ type: 'integration', id: 'hidden-integration' }],
  });
  const third = await asks.wait(tenantId, {
    ageSeconds: 100,
    triggerType: 'event',
    causedBy: [author],
  });
  const fourth = await asks.wait(tenantId, { ageSeconds: 50, triggerType: 'schedule' });

  const page = await service.list(caller, {});

  const moments = async (ask: Ask) => {
    const { node } = await asks.stored(ask);
    return {
      waitingSince: (node?.['started_at'] as Date).toISOString(),
      deadline: (node?.['deadline'] as Date).toISOString(),
    };
  };
  const common = {
    workflow: APPROVAL,
    workflowTitle: 'Deploy with approval',
    node: 'approve',
    title: 'Approve the deploy',
    description: 'Deploy api?',
    inputs: [
      {
        identifier: 'note',
        definition: { type: 'string', title: { en: 'Note' } },
        description: 'Why',
        required: true,
        reference: null,
        sort: null,
      },
      {
        identifier: 'tickets',
        definition: { type: 'integer', title: { en: 'Tickets' }, minimum: 0, default: 1 },
        description: null,
        required: false,
        reference: null,
        sort: null,
      },
    ],
    buttons: BUTTONS,
    launchedBy: null,
    unknownCause: false,
  };
  expect(page).toEqual({
    items: [
      {
        ...common,
        id: first.request,
        description: 'Deploy api to production?',
        // The host that gives no names.
        launchedBy: { ...launcher, name: null },
        ...(await moments(first)),
      },
      {
        ...common,
        id: second.request,
        node: 'confirm',
        title: null,
        unknownCause: true,
        ...(await moments(second)),
      },
      { ...common, id: third.request, ...(await moments(third)) },
      { ...common, id: fourth.request, ...(await moments(fourth)) },
    ],
  });
  // A person that made a change can be one that nobody may see.
  for (const text of [MARKER, author.id, 'hidden-integration']) {
    expect(JSON.stringify(page)).not.toContain(text);
  }
});

it('says when nobody knows for which person it was, also with a launcher', async () => {
  const tenantId = await newTenant();
  const agent = person(tenantId, { type: 'agent' }).actor;
  const { actor } = person(tenantId);
  await asks.wait(tenantId, { ageSeconds: 200, launchedBy: agent, causedBy: [agent] });
  await asks.wait(tenantId, { ageSeconds: 100, launchedBy: agent, causedBy: [agent, actor] });

  const { items } = await service.list(responder(tenantId), {});

  const launchedBy = { ...agent, name: null };
  expect(items).toMatchObject([
    { launchedBy, unknownCause: true },
    { launchedBy, unknownCause: false },
  ]);
  expect(JSON.stringify(items)).not.toContain(actor.id);
});

it('has the name of who launched it, asked for the caller and only for what they see', async () => {
  const tenantId = await newTenant();
  const caller = responder(tenantId);
  const [known, gone, hidden] = [
    person(tenantId).actor,
    person(tenantId).actor,
    person(tenantId).actor,
  ];
  const readNames = vi.fn<ReadNames>(() => Promise.resolve(new Map([[known.id, 'Ana Known']])));
  await asks.wait(tenantId, { ageSeconds: 300, launchedBy: known, causedBy: [known] });
  await asks.wait(tenantId, { ageSeconds: 200, launchedBy: gone, causedBy: [gone] });
  await asks.wait(tenantId, { ageSeconds: 100, triggerType: 'schedule' });
  // They caused this one, so it does not wait for them.
  await asks.wait(tenantId, { launchedBy: hidden, causedBy: [hidden, caller.actor] });
  const named = createWorkflowInputService({ pool: world.pool, authz: world.authz, readNames });

  const { items } = await named.list(caller, {});

  expect(items.map(({ launchedBy }) => launchedBy)).toEqual([
    { ...known, name: 'Ana Known' },
    { ...gone, name: null },
    null,
  ]);
  expect(readNames).toHaveBeenCalledTimes(1);
  const [context, ids] = readNames.mock.calls[0] ?? [];
  expect(context).toMatchObject({ tenantId, actor: caller.actor });
  expect(new Set(ids)).toEqual(new Set([known.id, gone.id]));

  // A machine that the node names sees none, so no name is asked for.
  const agent = responder(tenantId, { type: 'agent' });
  expect(await named.list(agent, {})).toEqual({ items: [] });
  expect(readNames.mock.calls.slice(1).flatMap(([, more]) => more)).toEqual([]);
});

it('has what names them by role, by team or by email, in any case', async () => {
  const tenantId = await newTenant();
  const naming = (responders: AskSeed['config'], ageSeconds: number) =>
    asks.wait(tenantId, { config: { responders }, ageSeconds });
  const members = await naming({ roles: ['member'] }, 500);
  const admins = await naming({ roles: ['admin'] }, 400);
  const team = await naming({ teams: ['web', PLATFORM] }, 300);
  const ana = await naming({ users: ['Ana@Example.com'] }, 200);
  const all = await naming({ roles: ['admin', 'member'], teams: [PLATFORM], users: [ANA] }, 100);

  const member = { role: 'member' } as const;
  for (const [who, expected] of [
    [member, [members, all]],
    [{ ...member, teams: [PLATFORM] }, [members, team, all]],
    [{ ...member, userIdentifier: 'aNA@example.COM' }, [members, ana, all]],
    [{ ...member, userIdentifier: 'eva@example.com' }, [members, all]],
    // Being one is not enough for the others.
    [{ role: 'admin' }, [admins, all]],
    // Only a person answers.
    [{ ...member, type: 'agent', teams: [PLATFORM] }, []],
    [{ role: 'admin', type: 'agent' }, []],
  ] as const) {
    expect(await listed(person(tenantId, who)), JSON.stringify(who)).toEqual(requests(expected));
  }
  expect(JSON.stringify(world.seen.cerbos)).not.toContain('@');
});

it('has only what they may answer, and did not', async () => {
  const tenantId = await newTenant();
  const caller = responder(tenantId);
  const causedBy = [{ type: 'agent', id: 'a-1' }, caller.actor];
  const seeds: readonly AskSeed[] = [
    { config: { responders: { teams: ['payments'] } } },
    { causedBy, launchedBy: caller.actor },
    { causedBy, triggerType: 'run' },
    { answers: [{ by: caller.actor, button: 'approve' }] },
    { runState: 'failed' },
    { runState: 'succeeded' },
    { state: 'succeeded' },
    { state: 'failed' },
    { endsInMs: -60_000 },
    { runState: 'queued', report: { selectedOutlet: { identifier: 'approve' }, responses: [] } },
  ];
  for (const seed of seeds) await asks.wait(tenantId, seed);
  const sameId = { type: 'agent', id: caller.actor.id };
  const theirs = [
    await asks.wait(tenantId, { ageSeconds: 90, causedBy, config: { allowLauncher: true } }),
    // Another actor with the same id caused it.
    await asks.wait(tenantId, { ageSeconds: 80, causedBy: [sameId] }),
    // Another branch of the run is under way.
    await asks.wait(tenantId, { ageSeconds: 70, runState: 'running' }),
  ];
  const both = await asks.wait(tenantId, { ageSeconds: 60 });
  const next = await asks.wait(tenantId, { ageSeconds: 50, run: both.run, node: 'confirm' });

  expect(await listed(caller)).toEqual(requests([...theirs, both, next]));

  // It says the same as answering.
  const respond = ({ request }: Ask) =>
    service.respond(caller, { request, button: 'approve', inputs: { note: 'Fine' } });
  for (const ask of [...theirs, both]) {
    expect(await outcomeOf(respond(ask))).toEqual({ decided: false });
  }
  expect(await listed(caller)).toEqual([next.request]);
});

it('many requests for others before theirs hide nothing', async () => {
  const tenantId = await newTenant();
  const caller = responder(tenantId);
  const others: readonly AskSeed[] = [
    { config: { responders: { teams: ['payments'] } } },
    { causedBy: [caller.actor] },
    { answers: [{ by: caller.actor, button: 'approve' }] },
  ];
  await Promise.all(
    others.flatMap((seed) =>
      Array.from({ length: 55 }, () => asks.wait(tenantId, { ...seed, ageSeconds: 5000 })),
    ),
  );
  const theirs = await asks.wait(tenantId, { ageSeconds: 10 });

  expect(await listed(caller)).toEqual([theirs.request]);
});

it('gives the 50 oldest, and Cerbos gets at most 50 at once', async () => {
  const tenantId = await newTenant();
  const all = await Promise.all(
    Array.from({ length: 53 }, (_, index) =>
      asks.wait(tenantId, { ageSeconds: 1000 + index * 10 }),
    ),
  );

  const oldest = all.toReversed().slice(0, 50);
  expect(await listed(responder(tenantId))).toEqual(requests(oldest));
  const sizes = world.seen.cerbos.map(({ resources = [] }) => resources.length);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(50);
});

it('another tenant has nothing, and an unknown field is refused', async () => {
  await asks.wait(await newTenant(), { config: { responders: { roles: ['admin', 'member'] } } });
  const other = await newTenant();
  for (const caller of [person(other), responder(other)]) {
    expect(await service.list(caller, {})).toEqual({ items: [] });
  }
  expect(await outcomeOf(service.list(person(other), { tenantId: 'other' }))).toBe(
    'CATALOG_VALIDATION_FAILED',
  );
});
