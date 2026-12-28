/**
 * Integration tests for the rest of task 3.2 of 055-workflow-approvals-and-composition (design D3, D4,
 * D6): the rows of the two triggers that it adds, when a workflow is saved.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  answer,
  manual,
  openWorkflowWorld,
  simple,
  type Caller,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import { link, webhook, type Json } from '../definition/__fixtures__/definition.js';

const NAME = 'follower';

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

/** With the manual trigger `form`, and `start`, which has this configuration. */
function startedBy(config: Json): Json {
  return {
    identifier: NAME,
    title: 'Follower',
    nodes: [manual('form'), { identifier: 'start', config }, webhook('hook')],
    connections: [link('form', 'hook'), link('start', 'hook')],
  };
}

const atTheEndOf = (workflowIdentifier: string, config: Json = {}): Json =>
  startedBy({ type: 'WORKFLOW_RUN_CONCLUDED_TRIGGER', workflowIdentifier, ...config });
const called = (config: Json = {}): Json => startedBy({ type: 'WORKFLOW_TRIGGER', ...config });

const create = (admin: Caller, definition: Json) => world.workflows.create(admin, { definition });
const update = (admin: Caller, definition: Json, expectedVersion: number) =>
  world.workflows.update(admin, { workflow: NAME, definition, expectedVersion });

/** A tenant with the workflows `deploy` and `build`. */
async function openTenant() {
  const tenant = await world.openTenant();
  for (const name of ['deploy', 'build']) await create(tenant.admin, simple(name));
  return tenant;
}

/** The rows of the triggers of `follower`, without who has them. */
async function triggersOf(tenantId: string): Promise<readonly Json[]> {
  const { workflows, triggers } = await world.stored(tenantId);
  const id = workflows.find(({ identifier }) => identifier === NAME)?.['id'];
  return triggers
    .filter((row) => row['workflow_id'] === id)
    .map((row) =>
      Object.fromEntries(
        Object.entries(row).filter(([name]) => !['tenant_id', 'workflow_id'].includes(name)),
      ),
    );
}

const row = (identifier: string, type: string, own: Json = {}): Json => ({
  identifier,
  type,
  published: true,
  blueprint_identifier: null,
  after_seq: null,
  next_at: null,
  source_workflow: null,
  ...own,
});
const FORM = row('form', 'manual');

const PUBLISHED = [
  ['published, when it says nothing', {}, true],
  ['published', { published: true }, true],
  ['not published', { published: false }, false],
] as const;

describe('saving a trigger for the end of a run', () => {
  it.each(PUBLISHED)('%s: its row says of which workflow', async (_what, config, published) => {
    const { admin, tenantId } = await openTenant();

    await create(admin, atTheEndOf('deploy', config));

    expect(await triggersOf(tenantId)).toEqual([
      FORM,
      row('start', 'run', { published, source_workflow: 'deploy' }),
    ]);
  });

  it('a new version changes the workflow, and the trigger goes when it is removed', async () => {
    const { admin, tenantId } = await openTenant();
    await create(admin, atTheEndOf('deploy'));

    await update(admin, atTheEndOf('build', { published: false }), 1);
    expect(await triggersOf(tenantId)).toEqual([
      FORM,
      row('start', 'run', { published: false, source_workflow: 'build' }),
    ]);

    await update(admin, simple(NAME), 2);
    expect(await triggersOf(tenantId)).toEqual([FORM]);
  });

  it('A name that does not exist: the workflow whose end it waits for', async () => {
    const { admin, tenantId } = await openTenant();

    expect(await answer(create(admin, atTheEndOf('nowhere')))).toMatchObject({
      code: 'CATALOG_VALIDATION_FAILED',
      issues: [{ path: '/definition/nodes/1/config/workflowIdentifier' }],
    });
    expect(await triggersOf(tenantId)).toEqual([]);
  });

  it('a workflow whose end another one waits for is not deleted', async () => {
    const { admin } = await openTenant();
    await create(admin, atTheEndOf('deploy', { published: false }));

    expect(await answer(world.workflows.delete(admin, { workflow: 'deploy' }))).toMatchObject({
      code: 'WORKFLOW_IN_USE',
      details: { reason: 'used_by_workflows' },
    });
  });
});

describe('saving a trigger that other workflows call', () => {
  it.each(PUBLISHED)('%s', async (_what, config, published) => {
    const { admin, tenantId } = await openTenant();

    await create(admin, called(config));

    expect(await triggersOf(tenantId)).toEqual([FORM, row('start', 'workflow', { published })]);
  });
});
