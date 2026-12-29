/** Integration tests of the graph that `getRun` gives (008 design D6). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  answer,
  openWorkflowWorld,
  person,
  simple,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';

const SECRET_ADDRESS = 'https://private.example.com/hook';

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

/** Two steps, and a title that says the version. */
function deploy(title: string, more: readonly unknown[] = []) {
  const definition = simple('deploy', { permissions: { roles: ['member'] } });
  const nodes = definition['nodes'] as readonly Record<string, unknown>[];
  return {
    ...definition,
    nodes: [
      nodes[0],
      { ...nodes[1], title, config: { type: 'WEBHOOK', url: SECRET_ADDRESS } },
      ...more,
    ],
  };
}

async function launched() {
  const { tenantId, admin } = await world.openTenant();
  const member = person(tenantId, { role: 'member' });
  await world.seedWorkflows(tenantId, deploy('First'));
  const run = await world.workflows.run(member, { workflow: 'deploy', trigger: 'form' });
  return { tenantId, admin, member, run: run.id };
}

describe('the graph of a run', () => {
  it('is the one of its version, after the workflow changed', async () => {
    const { admin, member, run } = await launched();
    await world.workflows.update(admin, {
      workflow: 'deploy',
      definition: deploy('Second'),
      expectedVersion: 1,
    });

    const detail = await world.workflows.getRun(member, { run });

    expect(detail).toMatchObject({
      version: 1,
      graph: {
        steps: [
          { node: 'form', title: null, type: 'SELF_SERVE_TRIGGER' },
          { node: 'hook', title: 'First', type: 'WEBHOOK' },
        ],
        connections: [{ source: 'form', target: 'hook', outlet: null, fallback: false }],
      },
    });
    expect(JSON.stringify(detail)).not.toContain('private.example.com');
  });

  it('is not given to who may not see the run, nor to another tenant', async () => {
    const { tenantId, run } = await launched();
    const unknown = await answer(
      world.workflows.getRun(person(tenantId, { role: 'member' }), { run: crypto.randomUUID() }),
    );
    const others = [
      person(tenantId, { role: 'member' }),
      person(world.newTenant(), { role: 'admin' }),
    ];
    for (const other of others) {
      expect(await answer(world.workflows.getRun(other, { run }))).toEqual(unknown);
    }
  });
});
