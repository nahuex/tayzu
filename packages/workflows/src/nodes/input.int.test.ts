/**
 * Integration tests for task 4.2 of 055-workflow-approvals-and-composition (design D1): the node that
 * asks people, through `executeRun` with the real PostgreSQL and jq. It covers "Nobody answers" and
 * what the run does with an answer in "Two approvals" and "Somebody rejects" of
 * `specs/workflows/spec.md`.
 *
 * An answer is written in its row, as the operation leaves it: the operation is of task 4.3.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { graph, link, trigger, webhook, type Json } from '../definition/__fixtures__/definition.js';
import {
  after,
  type Answer,
  before,
  fakeExecutors,
  gate,
  minutes,
} from '../engine/__fixtures__/engine-world.js';
import { heldAtTheEnd, type NodeWorld, openNodeWorld, reads } from './__fixtures__/node-world.js';
import { inputExecutor } from './input.js';

const KIB = 1024;
const REPLICAS = '{{ .outputs.trigger.replicas }}';
const BUTTONS = [
  { identifier: 'approve', label: 'Approve', variant: 'primary' },
  { identifier: 'reject', label: 'Reject', variant: 'danger' },
];
const OUTLETS = [
  { evaluationMethod: 'button', identifier: 'approve', numOfResponders: 2 },
  { evaluationMethod: 'button', identifier: 'reject', numOfResponders: 1 },
];

let world: NodeWorld;

beforeAll(async () => {
  world = await openNodeWorld();
}, 120_000);
afterAll(async () => {
  await world.db.close();
});
beforeEach(async () => {
  await world.reset();
});

const ask = (config: Json = {}): Json => ({
  identifier: 'ask',
  config: {
    type: 'INPUT',
    description: `Deploy ${REPLICAS} replicas?`,
    userInputs: {
      properties: { why: { type: 'string', title: { en: 'Why' } } },
      required: ['why'],
      buttons: BUTTONS,
    },
    outlets: OUTLETS,
    responders: { teams: ['platform'] },
    ...config,
  },
});

/** `ask` leads to `approved`, to `rejected`, and to `late` when nobody answered and it goes on. */
function asking(config: Json = {}): Json {
  const goesOn = config['onTimeout'] === 'continue';
  return graph(
    [
      trigger('form'),
      ask(config),
      webhook('approved'),
      webhook('rejected'),
      ...(goesOn ? [webhook('late')] : []),
    ],
    [
      link('form', 'ask'),
      link('ask', 'approved', { sourceOutletIdentifier: 'approve' }),
      link('ask', 'rejected', { sourceOutletIdentifier: 'reject' }),
      ...(goesOn ? [link('ask', 'late', { fallback: true })] : []),
    ],
  );
}

/** What an answer that decides leaves in the row: the button, and who answered, the oldest first. */
const decision = (button: string, ...people: readonly string[]) => ({
  selectedOutlet: { identifier: button },
  responses: people.map((id, index) => ({
    buttonIdentifier: button,
    inputs: { why: `because ${id}` },
    submitterInfo: {
      type: 'user',
      id,
      respondedAt: `2026-12-28T10:0${String(index)}:00.000Z`,
    },
  })),
});
const APPROVED = decision('approve', 'ana', 'luis');

/** A queued run, and the workers that execute it. The nodes that are not `ask` are fakes. */
async function start(definition: Json, answers: Readonly<Record<string, Answer>> = {}) {
  const queued = await world.queued(definition);
  const fakes = fakeExecutors(answers);
  const executors = { ...fakes.executors, INPUT: inputExecutor };
  const stored = async () => {
    const { run, nodes } = await world.stored(queued.runId);
    const { asks } = { asks: null, ...nodes['ask'] } as { readonly asks: Json | null };
    return { run, nodes, node: nodes['ask'], asks };
  };
  return {
    ...queued,
    fakes,
    executors,
    stored,
    work: (worker?: 0 | 1) => world.work(executors, worker),
    answer: async (report: unknown) => {
      await world.db.report((await stored()).node?.id ?? '', report);
    },
  };
}

/** One that already waits. */
async function waiting(...args: Parameters<typeof start>) {
  const started = await start(...args);
  await started.work();
  expect((await started.stored()).run).toMatchObject({ state: 'waiting' });
  return started;
}

/** When its time ends. */
async function deadlineOf({ stored }: Awaited<ReturnType<typeof start>>): Promise<Date> {
  const deadline = (await stored()).node?.deadline;
  if (!deadline) throw new Error('the node has no deadline');
  return deadline;
}

describe('what it asks (4.2)', () => {
  it('stores the text with its values, the form, the buttons and who may answer', async () => {
    const { stored, fakes } = await waiting(asking());

    const { node, asks } = await stored();
    expect(node).toMatchObject({ state: 'waiting', outlet: null, report: null });
    expect(Object.keys(asks ?? {}).sort()).toEqual([
      'allowLauncher',
      'buttons',
      'description',
      'outlets',
      'responders',
      'userInputs',
    ]);
    expect(asks).toMatchObject({
      description: 'Deploy 3 replicas?',
      userInputs: {
        properties: { why: { definition: { type: 'string' } } },
        required: ['why'],
        order: ['why'],
      },
      buttons: BUTTONS,
      outlets: OUTLETS,
      responders: { roles: [], users: [], teams: ['platform'] },
      allowLauncher: false,
    });
    expect(fakes.names()).toEqual([]);
  });

  it('allowLauncher: true is stored too', async () => {
    const { stored } = await waiting(asking({ allowLauncher: true }));

    expect((await stored()).asks).toMatchObject({ allowLauncher: true });
  });

  it.each([
    ['of the definition', { timeoutMinutes: 30 }, minutes(30)],
    ['of 7 days', {}, minutes(7 * 24 * 60)],
  ])('waits a time %s', async (_name, config, wait) => {
    const started = await waiting(asking(config));

    // The node has no clock of the test, so it is between the start of the test and now.
    const deadline = await deadlineOf(started);
    expect(deadline.getTime()).toBeGreaterThanOrEqual(world.clock.at.getTime() + wait);
    expect(deadline.getTime()).toBeLessThanOrEqual(Date.now() + wait);
    expect((await started.stored()).run.wait_until).toEqual(deadline);
  });

  // Two bytes each: the limit is of bytes, and of the text with its values.
  const long = (count: number) => `{{ "ñ" * ${String(count)} }}`;

  it('a text of 4 KiB after it is evaluated', async () => {
    const { stored } = await waiting(asking({ description: long(2 * KIB) }));

    expect((await stored()).asks).toMatchObject({ description: 'ñ'.repeat(2 * KIB) });
  });

  it.each([
    ['a text over 4 KiB', `${long(2 * KIB)}.`],
    ['an expression that fails', '{{ error("no") }}'],
  ])('%s fails the node, and nobody is asked', async (_name, description) => {
    const { work, stored, fakes } = await start(asking({ description }));
    await work();

    const { run, node, asks } = await stored();
    expect(run).toMatchObject({ state: 'failed', failed_node: 'ask' });
    // A code. That it is not an internal error is checked by `work`.
    expect(run.reason).toMatch(/^[a-z_]+$/);
    expect(node).toMatchObject({ state: 'failed', reason: run.reason });
    expect(asks).toBeNull();
    expect(fakes.names()).toEqual([]);
  });
});

describe('an answer (4.2)', () => {
  it.each([
    ['Two approvals', APPROVED, 'approved'],
    ['Somebody rejects', decision('reject', 'ana'), 'rejected'],
  ])(
    '%s: it goes on through that outlet, and the next node reads it',
    async (_name, report, next) => {
      const { work, answer, stored, fakes } = await waiting(asking(), {
        [next]: reads('.outputs.ask'),
      });
      const { asks: asked } = await stored();
      await answer(report);
      await work(1);

      const { run, nodes, node, asks } = await stored();
      expect(run).toMatchObject({ state: 'succeeded', reason: null });
      expect(node).toMatchObject({
        state: 'succeeded',
        outlet: report.selectedOutlet.identifier,
        reason: null,
      });
      expect(node?.output).toEqual(report);
      expect(nodes[next]?.output).toEqual(report);
      expect(fakes.names()).toEqual([next]);
      // Who could answer stays in the history.
      expect(asks).toEqual(asked);
    },
  );

  it('one that arrives while the run executes another branch is not lost', async () => {
    const definition = graph(
      [trigger('form'), ask(), webhook('slow'), webhook('approved')],
      [
        link('form', 'ask'),
        link('form', 'slow'),
        link('ask', 'approved', { sourceOutletIdentifier: 'approve' }),
      ],
    );
    const started = await start(definition, {
      slow: async () => {
        expect((await started.stored()).node).toMatchObject({ state: 'waiting' });
        await started.answer(APPROVED);
        return { state: 'succeeded', output: null };
      },
    });
    await started.work();
    expect((await started.stored()).run).toMatchObject({ state: 'queued' });

    await started.work(1);

    const { run, node } = await started.stored();
    expect(run).toMatchObject({ state: 'succeeded' });
    expect(node?.output).toEqual(APPROVED);
    expect(started.fakes.names()).toEqual(['slow', 'approved']);
  });

  it('one that was stored in time counts when the worker comes after the deadline', async () => {
    const started = await waiting(asking({ timeoutMinutes: 5 }));
    const { work, answer, stored, fakes } = started;
    await answer(APPROVED);
    world.clock.at = after(await deadlineOf(started), minutes(1));
    await work();

    expect((await stored()).run).toMatchObject({ state: 'succeeded' });
    expect(fakes.names()).toEqual(['approved']);
  });
});

describe('Nobody answers (4.2)', () => {
  it.each([
    ['fail', { state: 'failed', reason: 'timeout', failed_node: 'ask' }, []],
    ['continue', { state: 'succeeded', reason: null, failed_node: null }, ['late']],
  ])('with onTimeout: %s', async (onTimeout, end, followed) => {
    const started = await waiting(asking({ onTimeout, timeoutMinutes: 5 }), {
      late: reads('.outputs.ask.error.reason'),
    });
    const { work, stored, fakes } = started;
    const deadline = await deadlineOf(started);
    world.clock.at = before(deadline, 1);
    await expect(work(), 'before its time ends').rejects.toThrow('no run was taken');
    world.clock.at = deadline;
    await work(1);

    const { run, nodes, node } = await stored();
    expect(run).toMatchObject(end);
    expect(node).toMatchObject({ state: 'failed', reason: 'timeout', outlet: null });
    expect(node?.output).toEqual({ error: { reason: 'timeout' } });
    expect(fakes.names()).toEqual(followed);
    for (const name of followed) expect(nodes[name]?.output).toBe('timeout');
  });
});

describe('a worker that dies (4.2)', () => {
  it('before it waits: another one asks, once', async () => {
    const { executors, work, stored, answer, fakes } = await start(asking());
    const first = heldAtTheEnd(inputExecutor);
    const dying = world.work({ ...executors, INPUT: first.executor });
    await Promise.race([first.reached, dying]);
    const { node: started } = await stored();
    expect(started).toMatchObject({ state: 'started' });

    world.loseTheLease();
    await work(1);
    const asked = await stored();
    first.open();
    await dying;

    expect(asked.run).toMatchObject({ state: 'waiting' });
    expect(asked.node).toMatchObject({ id: started?.id, state: 'waiting' });
    expect(asked.asks).toMatchObject({ description: 'Deploy 3 replicas?' });
    expect(await stored(), 'the first worker changes nothing').toEqual(asked);
    await answer(APPROVED);
    await work();
    expect((await stored()).run).toMatchObject({ state: 'succeeded' });
    expect(fakes.names()).toEqual(['approved']);
  });

  it('after it waits, with the answer in its hands: another one goes on, once', async () => {
    const { executors, work, stored, answer, fakes } = await waiting(asking());
    await answer(APPROVED);
    const held = gate();
    const dying = world.work({
      ...executors,
      INPUT: {
        ...inputExecutor,
        resume: async (...args) => {
          await held.pass();
          if (inputExecutor.resume === undefined) throw new Error('it never goes on');
          return inputExecutor.resume(...args);
        },
      },
    });
    await Promise.race([held.reached, dying]);

    world.loseTheLease();
    await work(1);
    const ended = await stored();
    held.open();
    await dying;

    expect(ended.run).toMatchObject({ state: 'succeeded' });
    expect(ended.node?.output).toEqual(APPROVED);
    expect(await stored()).toEqual(ended);
    expect(fakes.names()).toEqual(['approved']);
  });
});

describe('a later version (4.2)', () => {
  it('that changes the text and the responders does not change what was asked', async () => {
    const started = await waiting(asking());
    const { asks } = await started.stored();
    await world.db.addVersion(
      started,
      2,
      asking({ description: 'Another text', responders: { users: ['eva'] }, allowLauncher: true }),
    );
    expect((await started.stored()).asks).toEqual(asks);

    await started.answer(APPROVED);
    await started.work(1);

    const ended = await started.stored();
    expect(ended.run).toMatchObject({ state: 'succeeded' });
    expect(ended.asks).toEqual(asks);
    expect(ended.asks).toMatchObject({
      description: 'Deploy 3 replicas?',
      responders: { teams: ['platform'] },
    });
  });
});
