/**
 * Task 4.7 of 006-workflow-engine-core: the parity of actors for the workflows (design D12, root
 * `CLAUDE.md` "Same path for humans and agents"), as `integrations-actor-parity.int.test.ts`.
 *
 * The matrix calls the router in process, because every machine credential is a `member` today (002
 * Q28). `workflows.http.int.test.ts` has the real tokens.
 */
// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  openWorkflowWorld,
  simple,
  type Workflows,
  type WorkflowWorld,
} from '../../../packages/workflows/src/service/__fixtures__/workflow-world.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { createRouterClient } from '@orpc/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createWorkflowRouter } from '../../../packages/workflows/src/api/router.js';
import type { WorkflowService } from '../../../packages/workflows/src/service/workflows.js';

type Operations = {
  readonly [Name in keyof Workflows]: (input: unknown) => ReturnType<Workflows[Name]>;
};
type Kind = 'user' | 'agent' | 'integration';
type Role = 'admin' | 'member';

const MACHINES = ['agent', 'integration'] as const;

const OPEN_FORM = {
  permissions: { roles: ['member'] },
  userInputs: { properties: { count: { type: 'integer', default: 2 } } },
};

let world: WorkflowWorld;

beforeAll(async () => {
  world = openWorkflowWorld();
  await world.prepare();
}, 60_000);
afterAll(async () => {
  await world.close();
}, 60_000);

function operationsAs(caller: object): Operations {
  const router = createWorkflowRouter({
    workflows: world.service() as unknown as WorkflowService,
  });
  const client = createRouterClient(router, { context: { ...caller } });
  return client.workflows as unknown as Operations;
}

/** The same calls, in the same state, for an actor in its own tenant. */
async function resultsFor(kind: Kind, role: Role): Promise<Record<string, unknown>> {
  const { tenantId } = await world.openTenant();
  const actor = { type: kind, id: `${kind}-${randomUUID()}` };
  const operations = operationsAs({ tenantId, actor, principal: { roles: [role], teams: [] } });
  await world.seedWorkflows(tenantId, simple('open', OPEN_FORM), simple('closed'));
  const [othersRun] = await world.seedRuns(tenantId, 'closed', {
    launchedBy: { type: 'user', id: 'u-other' },
  });

  /** The answer or the error, without who calls and the ids and the times of the tenant. */
  async function resultOf(call: Promise<unknown>): Promise<unknown> {
    const result = await call.then(
      (value) => ({ value }),
      (error: unknown) => {
        const { code, status, message, data } = error as Record<string, unknown>;
        return { code, status, message, data };
      },
    );
    const text = JSON.stringify(result, (_key, value: unknown) =>
      isDeepStrictEqual(value, actor) ? '<caller>' : value,
    );
    expect(text).not.toContain(actor.id);
    return JSON.parse(
      text
        .replaceAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '<id>')
        .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>'),
    ) as unknown;
  }

  const made = { definition: simple('made') };
  const changed = {
    workflow: 'open',
    definition: { ...simple('open', OPEN_FORM), title: 'Another title' },
    expectedVersion: 1,
  };
  const launch = { workflow: 'open', trigger: 'form' };
  const results = {
    create: await resultOf(operations.create(made)),
    createAgain: await resultOf(operations.create(made)),
    createInvalid: await resultOf(operations.create({ definition: { identifier: 'empty' } })),
    list: await resultOf(operations.list({})),
    get: await resultOf(operations.get({ workflow: 'open' })),
    getMissing: await resultOf(operations.get({ workflow: 'missing' })),
    update: await resultOf(operations.update(changed)),
    updateAgain: await resultOf(operations.update(changed)),
    run: await resultOf(operations.run({ ...launch, inputs: { count: 3 } })),
    runWrongInput: await resultOf(operations.run({ ...launch, inputs: { count: 'x' } })),
    runClosed: await resultOf(operations.run({ ...launch, workflow: 'closed' })),
    runMissing: await resultOf(operations.run({ ...launch, workflow: 'missing' })),
    listRuns: await resultOf(operations.listRuns({})),
    listRunsBadPage: await resultOf(operations.listRuns({ pageSize: 0 })),
    getRunOfOthers: await resultOf(operations.getRun({ run: othersRun })),
    getRunMissing: await resultOf(operations.getRun({ run: randomUUID() })),
    deleteInUse: await resultOf(operations.delete({ workflow: 'open' })),
    delete: await resultOf(operations.delete({ workflow: 'made' })),
  };
  const { workflows, runs } = await world.stored(tenantId);
  const own = runs.find((run) => run['launched_by_id'] === actor.id);
  return {
    ...results,
    getRun: await resultOf(operations.getRun({ run: own?.['id'] })),
    storedWorkflows: workflows.map(({ identifier, version }) => [identifier, version]),
    storedCallerIsActor: own?.['launched_by_type'] === kind,
  };
}

const NOT_FOUND = { code: 'CATALOG_NOT_FOUND', status: 404 };
const FORBIDDEN = { code: 'AUTH_FORBIDDEN' };

describe('every actor gets the same results (task 4.7)', () => {
  it.each(MACHINES)(
    '%s as an administrator: the eight operations',
    async (kind) => {
      const person = await resultsFor('user', 'admin');
      expect(person).toMatchObject({
        create: { value: { identifier: 'made', version: 1, definition: simple('made') } },
        createAgain: { code: 'CATALOG_ALREADY_EXISTS', status: 409 },
        createInvalid: { code: 'CATALOG_VALIDATION_FAILED', status: 400 },
        list: {
          value: {
            items: [
              { identifier: 'closed', management: { version: 1 } },
              { identifier: 'made', management: { version: 1 } },
              { identifier: 'open', management: { version: 1 } },
            ],
          },
        },
        get: { value: { identifier: 'open', definition: simple('open', OPEN_FORM) } },
        getMissing: NOT_FOUND,
        update: { value: { title: 'Another title', version: 2 } },
        updateAgain: { code: 'CATALOG_VERSION_CONFLICT', status: 409 },
        run: { value: { workflow: 'open', state: 'queued', launchedBy: '<caller>' } },
        runWrongInput: { code: 'WORKFLOW_INPUT_INVALID', status: 400 },
        runClosed: { value: { workflow: 'closed', state: 'queued', launchedBy: '<caller>' } },
        runMissing: NOT_FOUND,
        listRuns: {
          value: {
            items: [
              { workflow: 'closed' },
              { workflow: 'open' },
              { launchedBy: { id: 'u-other' } },
            ],
          },
        },
        listRunsBadPage: { code: 'CATALOG_VALIDATION_FAILED', status: 400 },
        getRun: { value: { launchedBy: '<caller>', nodes: [] } },
        getRunOfOthers: { value: { launchedBy: { id: 'u-other' }, nodes: [] } },
        getRunMissing: NOT_FOUND,
        deleteInUse: { code: 'WORKFLOW_IN_USE', status: 409 },
        storedWorkflows: [
          ['closed', 1],
          ['open', 2],
        ],
        storedCallerIsActor: true,
      });
      expect(person['delete']).toEqual({});
      expect(await resultsFor(kind, 'admin')).toEqual(person);
    },
    60_000,
  );

  it.each(MACHINES)(
    '%s as a member: the same launches and the same refusals',
    async (kind) => {
      const person = await resultsFor('user', 'member');
      expect(person).toMatchObject({
        create: FORBIDDEN,
        createAgain: FORBIDDEN,
        list: { value: { items: [{ identifier: 'open', management: null }] } },
        get: FORBIDDEN,
        getMissing: FORBIDDEN,
        update: FORBIDDEN,
        updateAgain: FORBIDDEN,
        run: { value: { workflow: 'open', state: 'queued', launchedBy: '<caller>' } },
        runWrongInput: { code: 'WORKFLOW_INPUT_INVALID', status: 400 },
        runClosed: NOT_FOUND,
        runMissing: NOT_FOUND,
        listRuns: { value: { items: [{ workflow: 'open', launchedBy: '<caller>' }] } },
        getRun: { value: { launchedBy: '<caller>', triggerOutput: { count: 3 } } },
        getRunOfOthers: NOT_FOUND,
        getRunMissing: NOT_FOUND,
        deleteInUse: FORBIDDEN,
        delete: FORBIDDEN,
        storedWorkflows: [
          ['closed', 1],
          ['open', 1],
        ],
        storedCallerIsActor: true,
      });
      expect(await resultsFor(kind, 'member')).toEqual(person);
    },
    60_000,
  );
});
