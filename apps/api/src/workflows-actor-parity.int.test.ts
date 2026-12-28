/**
 * Tasks 4.7 and 7.2 of 006-workflow-engine-core: the parity of actors for the workflows and their
 * secrets (design D12, root `CLAUDE.md` "Same path for humans and agents"), as `integrations-actor-
 * parity.int.test.ts`.
 *
 * The matrix calls the router in process, because every machine credential is a `member` today (002
 * Q28). `workflows.http.int.test.ts` has the real tokens.
 */
// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  openWorkflowWorld,
  simple,
  type Workflows,
  type WorkflowSecrets,
  type WorkflowWorld,
} from '../../../packages/workflows/src/service/__fixtures__/workflow-world.js';
import {
  APPROVAL,
  approval,
  openAsks,
  type Asks,
  type WorkflowInputs,
} from '../../../packages/workflows/src/service/__fixtures__/asks.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { createRouterClient } from '@orpc/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { authz } from '../../../packages/catalog/src/service/__fixtures__/authz-test-helpers.js';
import { createWorkflowRouter } from '../../../packages/workflows/src/api/router.js';
import { createWorkflowInputService } from '../../../packages/workflows/src/service/workflow-inputs.js';
import { createWorkflowSecretService } from '../../../packages/workflows/src/service/workflow-secrets.js';
import type { WorkflowService } from '../../../packages/workflows/src/service/workflows.js';
import { workflowKeys } from './__fixtures__/workflow-keys.js';

type Called<Service extends Record<keyof Service, (context: unknown, input: unknown) => unknown>> =
  {
    readonly [Name in keyof Service]: (input: unknown) => ReturnType<Service[Name]>;
  };
interface Operations {
  readonly workflows: Called<Workflows>;
  readonly workflowSecrets: Called<WorkflowSecrets>;
  readonly workflowInputs: Called<WorkflowInputs>;
}
type Kind = 'user' | 'agent' | 'integration';
type Role = 'admin' | 'member';

const MACHINES = ['agent', 'integration'] as const;

const OPEN_FORM = {
  permissions: { roles: ['member'] },
  userInputs: { properties: { count: { type: 'integer', default: 2 } } },
};

const { secrets: secretsKey } = workflowKeys();
const VALUE = 'a value only for this test';

let world: WorkflowWorld;
let asks: Asks;

beforeAll(async () => {
  world = openWorkflowWorld();
  asks = openAsks();
  await world.prepare();
}, 60_000);
afterAll(async () => {
  await asks.close();
  await world.close();
}, 60_000);

function operationsAs(caller: object): Operations {
  const router = createWorkflowRouter({
    workflows: world.service() as unknown as WorkflowService,
    secrets: createWorkflowSecretService({ pool: world.pool, authz, secretsKey }),
    inputs: createWorkflowInputService({ pool: world.pool, authz }),
  });
  const client = createRouterClient(router, { context: { ...caller } });
  return client as unknown as Operations;
}

/** The same calls, in the same state, for an actor in its own tenant. */
async function resultsFor(kind: Kind, role: Role): Promise<Record<string, unknown>> {
  const { tenantId } = await world.openTenant();
  const actor = { type: kind, id: `${kind}-${randomUUID()}` };
  const {
    workflows: operations,
    workflowSecrets: secrets,
    workflowInputs: inputs,
  } = operationsAs({
    tenantId,
    actor,
    principal: { roles: [role], teams: [] },
  });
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
        .replaceAll(/whsec_[A-Za-z0-9+/=]+/g, '<key>')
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
    setSecret: await resultOf(secrets.set({ name: 'made', value: VALUE })),
    replaceSecret: await resultOf(secrets.set({ name: 'DEPLOY', value: VALUE })),
    setSecretShort: await resultOf(secrets.set({ name: 'short', value: 'short-7' })),
    rotateSigningKey: await resultOf(secrets.rotateSigningKey({})),
    listSecrets: await resultOf(secrets.list({})),
    deleteSecret: await resultOf(secrets.delete({ name: 'made' })),
    deleteSecretMissing: await resultOf(secrets.delete({ name: 'missing' })),
    listInputs: await resultOf(inputs.list({})),
    respondMissing: await resultOf(inputs.respond({ request: randomUUID(), button: 'approve' })),
  };
  expect(JSON.stringify(results)).not.toContain(VALUE);
  const { workflows, runs } = await world.stored(tenantId);
  const own = runs.find((run) => run['launched_by_id'] === actor.id);
  return {
    ...results,
    getRun: await resultOf(operations.getRun({ run: own?.['id'] })),
    storedWorkflows: workflows.map(({ identifier, version }) => [identifier, version]),
    storedCallerIsActor: own?.['launched_by_type'] === kind,
    storedSecrets: (await world.secretRows(tenantId)).map((row) => [row.kind, row.name]),
  };
}

/** The same results, and its run says that nothing tells for which person it was (055 design D1). */
function launchedByProgram(results: Record<string, unknown>): Record<string, unknown> {
  const { value } = results['getRun'] as { readonly value: object };
  return { ...results, getRun: { value: { ...value, unknownCause: true } } };
}

const NOT_FOUND = { code: 'CATALOG_NOT_FOUND', status: 404 };
const FORBIDDEN = { code: 'AUTH_FORBIDDEN' };

describe('every actor gets the same results (tasks 4.7 and 7.2)', () => {
  it.each(MACHINES)(
    '%s as an administrator: every operation',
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
        getRun: { value: { launchedBy: '<caller>', unknownCause: false, nodes: [] } },
        getRunOfOthers: { value: { launchedBy: { id: 'u-other' }, nodes: [] } },
        getRunMissing: NOT_FOUND,
        deleteInUse: { code: 'WORKFLOW_IN_USE', status: 409 },
        storedWorkflows: [
          ['closed', 1],
          ['open', 2],
        ],
        storedCallerIsActor: true,
        setSecret: { value: { name: 'made', createdBy: '<caller>', updatedBy: '<caller>' } },
        replaceSecret: {
          value: { name: 'DEPLOY', createdBy: { id: 'u-seed' }, updatedBy: '<caller>' },
        },
        setSecretShort: { code: 'CATALOG_VALIDATION_FAILED', status: 400 },
        rotateSigningKey: { value: { key: '<key>' } },
        listSecrets: {
          value: {
            items: expect.arrayContaining([
              expect.objectContaining({ name: 'DEPLOY' }),
              expect.objectContaining({ name: 'made' }),
            ]) as unknown,
            signingKey: { createdBy: '<caller>' },
            available: true,
          },
        },
        deleteSecretMissing: NOT_FOUND,
        listInputs: { value: { items: [] } },
        respondMissing: NOT_FOUND,
        storedSecrets: [
          ['secret', 'DEPLOY'],
          ['signing_key', 'default'],
        ],
      });
      expect(person['delete']).toEqual({});
      expect(person['deleteSecret']).toEqual({});
      expect(await resultsFor(kind, 'admin')).toEqual(launchedByProgram(person));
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
        getRun: {
          value: { launchedBy: '<caller>', unknownCause: false, triggerOutput: { count: 3 } },
        },
        getRunOfOthers: NOT_FOUND,
        getRunMissing: NOT_FOUND,
        deleteInUse: FORBIDDEN,
        delete: FORBIDDEN,
        storedWorkflows: [
          ['closed', 1],
          ['open', 1],
        ],
        storedCallerIsActor: true,
        setSecret: FORBIDDEN,
        replaceSecret: FORBIDDEN,
        rotateSigningKey: FORBIDDEN,
        listSecrets: FORBIDDEN,
        deleteSecret: FORBIDDEN,
        deleteSecretMissing: FORBIDDEN,
        listInputs: { value: { items: [] } },
        respondMissing: NOT_FOUND,
        storedSecrets: [['secret', 'DEPLOY']],
      });
      expect(await resultsFor(kind, 'member')).toEqual(launchedByProgram(person));
    },
    60_000,
  );
});

/** The one difference, and the policy makes it: a program never answers for people (055 design D1). */
describe('only a person answers what a run asks (055 design D1)', () => {
  it.each(['admin', 'member'] as const)('as %s, that the node names', async (role) => {
    const { tenantId } = await world.openTenant();
    await world.seedWorkflows(tenantId, approval());
    const { request } = await asks.wait(tenantId, { config: { responders: { roles: [role] } } });
    const inputsAs = (type: Kind) =>
      operationsAs({
        tenantId,
        actor: { type, id: `${type}-${randomUUID()}` },
        principal: { roles: [role], teams: [] },
      }).workflowInputs;
    const respond = (type: Kind, id: string) =>
      inputsAs(type)
        .respond({ request: id, button: 'reject', inputs: { note: 'No' } })
        .catch((error: unknown) => {
          const { code, status, message, data } = error as Record<string, unknown>;
          return { code, status, message, data };
        });

    for (const machine of MACHINES) {
      expect(await inputsAs(machine).list({})).toEqual({ items: [] });
      const refused = await respond(machine, request);
      expect(refused).toMatchObject(NOT_FOUND);
      expect(refused).toEqual(await respond(machine, randomUUID()));
    }
    expect(await inputsAs('user').list({})).toMatchObject({
      items: [{ id: request, workflow: APPROVAL }],
    });
    expect(await respond('user', request)).toEqual({ decided: true });
  });
});
