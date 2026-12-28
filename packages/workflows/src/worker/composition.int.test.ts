/**
 * End-to-end test for tasks 5.1 and 5.2 of 055-workflow-approvals-and-composition (design D3, D4): the
 * process that a deploy starts, with workflows that the real service saved. One calls another and
 * waits, and a third one starts at its end.
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

import { graph, link, type Json } from '../definition/__fixtures__/definition.js';
import { entity } from '../engine/__fixtures__/engine-world.js';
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
