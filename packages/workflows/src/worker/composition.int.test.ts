/**
 * End-to-end test for tasks 5.1 and 5.2 of 055-workflow-approvals-and-composition (design D3, D4): the
 * process that a deploy starts, with workflows that the real service saved. One calls another and
 * waits, and a third one starts at its end. Also for task 4.5 of 011-catalog-advanced-properties
 * (design D4): the same process works out the calculations, and slow ones hold back no workflow. And
 * for task 3.4 of 060-catalog-timer-and-page-properties: it ends the timers.
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

import { condition, graph, link, type Json } from '../definition/__fixtures__/definition.js';
import { entity } from '../engine/__fixtures__/engine-world.js';
import { ENDLESS, onEvent } from '../triggers/__fixtures__/trigger-world.js';
import { openProcessWorld, type ProcessWorld } from './__fixtures__/process-world.js';

const WAIT = { timeout: 15_000, interval: 20 };
const NEVER_MS = 3_600_000;

let world: ProcessWorld;

beforeAll(async () => {
  world = await openProcessWorld();
}, 120_000);
afterAll(async () => {
  await world.close();
});
afterEach(async () => {
  await world.stopAll();
  await world.forgetCalculations();
});

const NAME = { userInputs: { properties: { name: { type: 'string' } }, required: ['name'] } };

/** Creates the service that it is told, and gives its address. */
const CREATE_ENVIRONMENT: Json = {
  ...graph(
    [
      {
        identifier: 'start',
        config: {
          type: 'WORKFLOW_TRIGGER',
          ...NAME,
          output: { address: '{{ .outputs.build.identifier }}.example.com' },
        },
      },
      entity('build', { mapping: { identifier: '{{ .outputs.trigger.name }}' } }),
    ],
    [link('start', 'build')],
  ),
  identifier: 'create-environment',
};

/** Calls the one above, and writes its address in `api`. */
const DEPLOY: Json = {
  ...graph(
    [
      {
        identifier: 'form',
        config: { type: 'SELF_SERVE_TRIGGER', ...NAME, permissions: { roles: ['member'] } },
      },
      {
        identifier: 'call',
        config: {
          type: 'EXECUTE_WORKFLOW',
          workflowIdentifier: 'create-environment',
          triggerIdentifier: 'start',
          input: { name: '{{ .outputs.trigger.name }}' },
        },
      },
      entity('write', {
        mapping: { identifier: 'api', properties: { language: '{{ .outputs.call.address }}' } },
      }),
    ],
    [link('form', 'call'), link('call', 'write')],
  ),
  identifier: 'deploy',
};

/** Starts when `deploy` succeeds, and writes which run it was. */
const RECORD: Json = {
  ...graph(
    [
      {
        identifier: 'ended',
        config: {
          type: 'WORKFLOW_RUN_CONCLUDED_TRIGGER',
          workflowIdentifier: 'deploy',
          results: ['SUCCESS'],
        },
      },
      entity('write', {
        mapping: {
          identifier: 'last-deploy',
          properties: {
            tier: '{{ .outputs.trigger.workflowRun.identifier }}',
            language: '{{ .outputs.trigger.workflowRun.result }}',
          },
        },
      }),
    ],
    [link('ended', 'write')],
  ),
  identifier: 'record',
};

it('a workflow calls another one and waits, and a third one starts at its end (5.1, 5.2)', async () => {
  const tenantId = await world.tenant();
  const admin = world.admin(tenantId);
  for (const definition of [CREATE_ENVIRONMENT, DEPLOY, RECORD]) {
    await world.workflows.create(admin, { definition });
  }
  const member = (id: string) => ({
    tenantId,
    actor: { type: 'user', id } as const,
    principal: { roles: ['member'], teams: [] },
  });
  const ana = member('ana');
  const { id } = await world.workflows.run(ana, {
    workflow: 'deploy',
    trigger: 'form',
    inputs: { name: 'preview' },
  });

  // Without the rounds: the worker concludes a run when it ends.
  await world.start({ intervals: { conclusionsMs: NEVER_MS } });
  const runsOf = async () => {
    const { items } = await world.workflows.listRuns(admin, {});
    return [...items].reverse();
  };
  await vi.waitFor(async () => {
    expect((await runsOf()).map(({ workflow, state }) => [workflow, state])).toEqual([
      ['deploy', 'succeeded'],
      ['create-environment', 'succeeded'],
      ['record', 'succeeded'],
    ]);
  }, WAIT);
  await world.stopAll();

  const propertiesOf = async (identifier: string): Promise<unknown> => {
    const { spec } = await world.entities.get(admin, { blueprint: 'service', identifier });
    return spec.properties;
  };
  await expect(propertiesOf('preview')).resolves.toBeDefined();
  expect(await propertiesOf('api')).toMatchObject({ language: 'preview.example.com' });
  expect(await propertiesOf('last-deploy')).toEqual({ tier: id, language: 'SUCCESS' });

  const [, called, followed] = await runsOf();
  expect(called).toMatchObject({ launchedBy: { type: 'user', id: 'ana' } });
  expect(followed).toMatchObject({ launchedBy: null });
  // Who launched the first one sees the one that it called, and nobody else does.
  const run = called?.id ?? '';
  expect(await world.workflows.getRun(ana, { run })).toMatchObject({ id: run });
  await expect(world.workflows.getRun(member('eva'), { run })).rejects.toMatchObject({
    code: 'CATALOG_NOT_FOUND',
  });
});

it('the value of a calculation appears by itself, and again after a change (011 task 4.5)', async () => {
  const tenantId = await world.tenant();
  await world.calculation(tenantId, '"is " + .identifier');
  expect(await world.sizeOf(tenantId)).toEqual({ problem: 'not_ready' });

  await world.start({ intervals: { calculationsMs: 50 } });
  await vi.waitFor(async () => {
    expect(await world.sizeOf(tenantId)).toEqual({ value: 'is one' });
  }, WAIT);

  await world.change(tenantId, {}, { blueprint: 'measured', identifier: 'two' });
  await vi.waitFor(async () => {
    expect(await world.sizeOf(tenantId, 'two')).toEqual({ value: 'is two' });
  }, WAIT);
});

it('a workflow starts by itself when a timer ends (060 task 3.4)', async () => {
  const tenantId = await world.tenant();
  const admin = world.admin(tenantId);
  const trigger = onEvent('ended', { type: 'TIMER_PROPERTY_EXPIRED' });
  const write = entity('write', { mapping: { identifier: 'after-the-end' } });
  await world.workflows.create(admin, {
    definition: graph([trigger, write], [link('ended', 'write')]),
  });
  await world.start({ intervals: { timersMs: 50, eventsMs: 50 } });

  const expiresAt = new Date(Date.now() + 1_000).toISOString();
  await world.change(tenantId, { expiresAt });

  await vi.waitFor(async () => {
    const { items } = await world.workflows.listRuns(admin, {});
    expect(items.map(({ state }) => state)).toEqual(['succeeded']);
  }, WAIT);
  const written = { blueprint: 'service', identifier: 'after-the-end' };
  await expect(world.entities.get(admin, written)).resolves.toBeDefined();
});

/** Starts with a change of a service that is critical, and asks jq again before it writes. */
const CHECK: Json = {
  ...graph(
    [
      onEvent('changed', { condition: ['.diff.after.properties.tier == "critical"'] }),
      condition('check', 'yes'),
      entity('write', { mapping: { identifier: 'checked' } }),
    ],
    [link('changed', 'check'), link('check', 'write', { sourceOutletIdentifier: 'yes' })],
  ),
  identifier: 'check',
};

it('three organizations whose calculations never end do not hold back a workflow of another one (011 task 4.5)', async () => {
  const slow = await Promise.all([world.tenant(), world.tenant(), world.tenant()]);
  for (const tenantId of slow) await world.calculation(tenantId, ENDLESS);
  const tenantId = await world.tenant();
  const admin = world.admin(tenantId);
  await world.workflows.create(admin, { definition: CHECK });

  await world.start({ intervals: { calculationsMs: 50, eventsMs: 50 } });
  // The first of the slow ones is in jq by then.
  await new Promise((resolve) => setTimeout(resolve, 500));
  await world.change(tenantId, { tier: 'critical' });
  await vi.waitFor(
    async () => {
      const { items } = await world.workflows.listRuns(admin, {});
      expect(items.map(({ state }) => state)).toEqual(['succeeded']);
    },
    { timeout: 5_000, interval: 20 },
  );

  // They were still at it.
  const sizes = await Promise.all(slow.map((each) => world.sizeOf(each)));
  expect(sizes).toContainEqual({ problem: 'not_ready' });
}, 60_000);
