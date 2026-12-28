/**
 * Tasks 4.7 and 7.2 of 006-workflow-engine-core: the operations of the workflows and of their
 * secrets over HTTP (design D12), with real sessions, the real Cerbos and the real database. They
 * cover "Without a recent verification" and "Another organization" of `specs/auth-and-
 * rbac/spec.md`, and the errors that only these operations have. The rest of each operation is
 * tested in `packages/workflows/src/service`.
 *
 * Task 7.1 of 055-workflow-approvals-and-composition adds the answers of people (design D1, D2) and the
 * rules of a launch (D5). The API has no worker, so the run that waits is seeded.
 */
// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  openIntegrationsApp,
  ORIGIN,
  randomIp,
  type Admin,
  type Answer,
  type IntegrationsApp,
  type Person,
  type Request,
} from './__fixtures__/integrations-app.js';
import { randomUUID } from 'node:crypto';

import { createMachineCredential } from '@tayzu/auth/machine-credentials';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { simple } from '../../../packages/workflows/src/service/__fixtures__/workflow-world.js';
import {
  APPROVAL,
  approval,
  openAsks,
  type Ask,
  type Asks,
} from '../../../packages/workflows/src/service/__fixtures__/asks.js';
import { csrfHeaders } from './__fixtures__/csrf.js';
import { testEmailOptions } from './__fixtures__/email-options.js';
import { harnessPools } from './__fixtures__/pools.js';
import { workflowKeys } from './__fixtures__/workflow-keys.js';

/** Every member may launch it. */
const FORM = {
  permissions: { roles: ['member'] },
  userInputs: { properties: { count: { type: 'integer', default: 2 } } },
};
const NOT_FOUND = { status: 404, code: 'CATALOG_NOT_FOUND' };
const FORBIDDEN = { status: 403, code: 'AUTH_FORBIDDEN' };

let api: IntegrationsApp;
let asks: Asks;

beforeAll(async () => {
  asks = openAsks();
  api = await openIntegrationsApp({
    withGithub: false,
    mountIdentityRoutes: true,
    identityTokenHmacSecret: 'mount-wiring-test-only-secret-0123456789-abcdef',
    email: testEmailOptions(),
    workflows: { keys: workflowKeys() },
  });
}, 120_000);
afterAll(async () => {
  await asks.close();
  await api.close();
}, 60_000);

/** One valid request for each operation. */
function requestsFor(workflow: string, run: string = randomUUID()) {
  const url = `/v1/workflows/${workflow}`;
  return {
    list: { method: 'GET', url: '/v1/workflows' },
    get: { method: 'GET', url },
    create: { method: 'POST', url: '/v1/workflows', body: { definition: simple(workflow, FORM) } },
    update: {
      method: 'PUT',
      url,
      body: {
        definition: { ...simple(workflow, FORM), title: 'Another title' },
        expectedVersion: 1,
      },
    },
    delete: { method: 'DELETE', url },
    run: { method: 'POST', url: `${url}/runs`, body: { trigger: 'form', inputs: { count: 3 } } },
    listRuns: { method: 'GET', url: '/v1/workflow-runs' },
    getRun: { method: 'GET', url: `/v1/workflow-runs/${run}` },
    cancelRun: { method: 'POST', url: `/v1/workflow-runs/${run}/cancellation`, body: {} },
    retryRun: { method: 'POST', url: `/v1/workflow-runs/${run}/attempts`, body: {} },
    listRunLogs: { method: 'GET', url: `/v1/workflow-runs/${run}/logs` },
    listEntityRuns: { method: 'GET', url: '/v1/blueprints/service/entities/x/workflow-runs' },
  } satisfies Record<string, Request>;
}

const VALUE = 'a value only for this test';

/** One valid request for each operation of the secrets. */
function secretRequestsFor(name: string) {
  const url = `/v1/workflow-secrets/${name}`;
  return {
    list: { method: 'GET', url: '/v1/workflow-secrets' },
    set: { method: 'PUT', url, body: { value: VALUE } },
    delete: { method: 'DELETE', url },
    rotateSigningKey: { method: 'POST', url: '/v1/workflow-signing-key', body: {} },
  } satisfies Record<string, Request>;
}

/** One valid request for each operation of the answers. */
function inputRequestsFor(request: string) {
  return {
    list: { method: 'GET', url: '/v1/workflow-inputs' },
    respond: {
      method: 'POST',
      url: `/v1/workflow-inputs/${request}/responses`,
      body: { button: 'reject', inputs: { note: 'Not today' } },
    },
  } satisfies Record<string, Request>;
}

const newName = () => `w-${randomUUID()}`;
const outcome = ({ status, json }: Answer) => ({ status, code: json['code'] });

function expectOk(answer: Answer): Answer {
  expect(answer.status, answer.body).toBeGreaterThanOrEqual(200);
  expect(answer.status, answer.body).toBeLessThan(300);
  return answer;
}

/** The administrator saves a workflow. Returns its identifier. */
async function saved(admin: Admin, form: object = FORM): Promise<string> {
  const name = newName();
  const definition = simple(name, { ...form });
  expectOk(await api.send(admin, { ...requestsFor(name).create, body: { definition } }));
  return name;
}

/** A machine of the organization, with its token. */
async function newAgent({ userId, tenantId }: Admin): Promise<{ readonly token: string }> {
  const { id, secret } = await createMachineCredential(api.app.auth, {
    userId,
    organizationId: tenantId,
    name: 'Workflows',
    actorKind: 'agent',
  });
  const response = await api.app.app.inject({
    method: 'POST',
    url: '/v1/auth/token',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'x-forwarded-for': randomIp(),
      ...csrfHeaders('POST'),
    },
    payload: JSON.stringify({ clientId: id, clientSecret: secret }),
  });
  expect(response.statusCode).toBe(200);
  return { token: response.json<{ accessToken: string }>().accessToken };
}

async function rowsOf(table: 'workflow' | 'workflow_run', { tenantId }: Person) {
  const { authPool: owner } = await harnessPools();
  const { rows } = await owner.query<Record<string, unknown>>(
    `select * from ${table} where tenant_id = $1 order by id`,
    [tenantId],
  );
  return rows;
}

/** The secrets and the signing key, as they are stored. */
async function secretRowsOf({ tenantId }: Person) {
  const { authPool: owner } = await harnessPools();
  const { rows } = await owner.query<Record<string, unknown>>(
    'select * from workflow_secret where tenant_id = $1 order by kind, name',
    [tenantId],
  );
  return rows;
}

/** Runs of an event from an hour ago, that wait in the queue. */
async function seedQueuedRuns({ tenantId }: Person, workflow: string, count: number) {
  const { authPool: owner } = await harnessPools();
  const { rowCount } = await owner.query(
    `insert into workflow_run (id, tenant_id, workflow_id, version, trigger, trigger_type, state,
       trigger_output, created_at)
     select gen_random_uuid(), $1, w.id, 1, 'form', 'event', 'queued', '{}',
            now() - interval '1 hour'
       from workflow w, generate_series(1, $3::integer)
      where w.tenant_id = $1 and w.identifier = $2`,
    [tenantId, workflow, count],
  );
  expect(rowCount).toBe(count);
}

describe('the workflows over HTTP (task 4.7)', () => {
  it('an administrator creates one, and a member launches it and reads their run', async () => {
    const admin = await api.newAdmin();
    const member = await api.newMember(admin);
    const name = newName();
    const requests = requestsFor(name);

    const created = expectOk(await api.send(admin, requests.create));
    const definition = simple(name, FORM);
    expect(created.json).toMatchObject({ identifier: name, version: 1, definition });
    expect(expectOk(await api.send(admin, requests.get)).json).toEqual(created.json);

    const listed = expectOk(await api.send(member, requests.list));
    expect(listed.json).toMatchObject({
      items: [{ identifier: name, triggers: [{ identifier: 'form' }], management: null }],
    });
    expect(listed.body).not.toContain('hook');

    const launched = expectOk(await api.send(member, requests.run));
    const launchedBy = { type: 'user', id: member.userId };
    expect(launched.json).toMatchObject({ workflow: name, state: 'queued', launchedBy });
    const { getRun, listRuns } = requestsFor(name, String(launched.json['id']));
    for (const reader of [member, admin]) {
      const run = expectOk(await api.send(reader, getRun));
      expect(run.json).toEqual({
        ...launched.json,
        triggerOutput: { count: 3 },
        unknownCause: false,
        calledBy: null,
        cancelledBy: null,
        canCancel: true,
        retry: null,
        // What people read of its version, and not the address of the webhook.
        graph: {
          steps: [
            { node: 'form', title: null, type: 'SELF_SERVE_TRIGGER' },
            { node: 'hook', title: null, type: 'WEBHOOK' },
          ],
          connections: [
            { source: 'form', target: 'hook', outlet: null, outletTitle: null, fallback: false },
          ],
        },
        nodes: [],
      });
      const runs = expectOk(await api.send(reader, listRuns));
      expect(runs.json).toEqual({ items: [launched.json] });
    }
  }, 60_000);

  it('an administrator updates and deletes one', async () => {
    const admin = await api.newAdmin();
    const requests = requestsFor(await saved(admin));

    const updated = expectOk(await api.send(admin, requests.update));
    expect(updated.json).toMatchObject({ title: 'Another title', version: 2 });
    expect(outcome(await api.send(admin, requests.update))).toEqual({
      status: 409,
      code: 'CATALOG_VERSION_CONFLICT',
    });
    expectOk(await api.send(admin, requests.delete));
    expect(await rowsOf('workflow', admin)).toEqual([]);
  }, 60_000);

  it('the query of a list has its filter, its size and its cursor', async () => {
    const admin = await api.newAdmin();
    const [name, other] = [await saved(admin), await saved(admin)];
    await seedQueuedRuns(admin, name, 2);
    await seedQueuedRuns(admin, other, 1);
    const read = async (url: string) => {
      const { json } = expectOk(await api.send(admin, { method: 'GET', url }));
      return json as { items: { id: string }[]; cursor?: string };
    };

    expect(await read(`/v1/workflows?workflow=${name}`)).toMatchObject({
      items: [{ identifier: name }],
    });
    const url = `/v1/workflow-runs?workflow=${name}&pageSize=1`;
    const first = await read(url);
    const second = await read(`${url}&cursor=${encodeURIComponent(String(first.cursor))}`);
    expect(first).toMatchObject({ items: [{ workflow: name }] });
    expect(second).toMatchObject({ items: [{ workflow: name }] });
    expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
    expect(second.cursor).toBeUndefined();
  }, 60_000);

  it('A member: each operation that writes fails with AUTH_FORBIDDEN', async () => {
    const admin = await api.newAdmin();
    const member = await api.newMember(admin);
    const requests = requestsFor(await saved(admin));
    const { create } = requestsFor(newName());
    for (const request of [create, requests.update, requests.delete, requests.get]) {
      expect(outcome(await api.send(member, request)), request.method).toEqual(FORBIDDEN);
    }
    expect(await rowsOf('workflow', admin)).toMatchObject([{ version: 1 }]);
  }, 60_000);

  it('nobody without a credential reaches them', async () => {
    const requests = [
      ...Object.entries(requestsFor(newName())),
      ...Object.entries(secretRequestsFor('DEPLOY')),
      ...Object.entries(inputRequestsFor(randomUUID())),
    ];
    for (const [name, request] of requests) {
      const answer = await api.send({ cookie: '' }, request);
      expect(outcome(answer), name).toEqual({ status: 401, code: 'CATALOG_CONTEXT_REQUIRED' });
    }
  });
});

describe('the secrets over HTTP (task 7.2)', () => {
  it('an administrator sets, lists and deletes one, and no answer has its value', async () => {
    const admin = await api.newAdmin();
    const requests = secretRequestsFor('DEPLOY');

    const set = expectOk(await api.send(admin, requests.set));
    expect(set.json).toMatchObject({
      name: 'DEPLOY',
      createdBy: { type: 'user', id: admin.userId },
    });
    const listed = expectOk(await api.send(admin, requests.list));
    expect(listed.json).toEqual({ items: [set.json], signingKey: null, available: true });
    const stored = await secretRowsOf(admin);
    expect(stored).toMatchObject([{ kind: 'secret', name: 'DEPLOY' }]);
    expect((stored[0]?.['ciphertext'] as Buffer).includes(VALUE)).toBe(false);

    const removed = expectOk(await api.send(admin, requests.delete));
    for (const { body } of [set, listed, removed]) expect(body).not.toContain(VALUE);
    expect(await secretRowsOf(admin)).toEqual([]);
  }, 60_000);

  it('an administrator asks for a signing key, that is shown once', async () => {
    const admin = await api.newAdmin();
    const { rotateSigningKey, list } = secretRequestsFor('DEPLOY');
    const { json } = expectOk(await api.send(admin, rotateSigningKey));
    expect(json).toEqual({ key: expect.stringMatching(/^whsec_/) as string });
    const listed = expectOk(await api.send(admin, list));
    expect(listed.json).toMatchObject({ signingKey: { createdBy: { id: admin.userId } } });
    expect(listed.body).not.toContain(json['key']);
  }, 60_000);

  it('a value that is refused is not in the answer', async () => {
    const admin = await api.newAdmin();
    const { set } = secretRequestsFor('DEPLOY');
    const answer = await api.send(admin, { ...set, body: { value: 'short-7' } });
    expect(outcome(answer)).toEqual({ status: 400, code: 'CATALOG_VALIDATION_FAILED' });
    expect(answer.json).toMatchObject({ data: { issues: [{ path: '/value' }] } });
    expect(answer.body).not.toContain('short-7');
  }, 60_000);

  it('WORKFLOW_IN_USE is a 409 that says which workflow', async () => {
    const admin = await api.newAdmin();
    const requests = secretRequestsFor('DEPLOY');
    expectOk(await api.send(admin, requests.set));
    const name = newName();
    const definition = simple(name);
    const nodes = (definition['nodes'] as { identifier: string; config: object }[]).map((node) =>
      node.identifier === 'hook'
        ? { ...node, config: { ...node.config, body: '{{ .secrets.DEPLOY }}' } }
        : node,
    );
    const body = { definition: { ...definition, nodes } };
    expectOk(await api.send(admin, { ...requestsFor(name).create, body }));

    const answer = await api.send(admin, requests.delete);
    expect(outcome(answer)).toEqual({ status: 409, code: 'WORKFLOW_IN_USE' });
    expect(answer.json).toMatchObject({
      data: { details: { reason: 'secret_in_use', workflow: name } },
    });
    expect(await secretRowsOf(admin)).toHaveLength(1);
  }, 60_000);

  it('A member: each operation fails with AUTH_FORBIDDEN', async () => {
    const admin = await api.newAdmin();
    const member = await api.newMember(admin);
    for (const [name, request] of Object.entries(secretRequestsFor('DEPLOY'))) {
      expect(outcome(await api.send(member, request)), name).toEqual(FORBIDDEN);
    }
    expect(await secretRowsOf(admin)).toEqual([]);
  }, 60_000);

  it('Without a recent verification: writing asks for it again, and reading does not', async () => {
    const admin = await api.newAdmin();
    const requests = secretRequestsFor('DEPLOY');
    expectOk(await api.send(admin, requests.set));
    const before = await secretRowsOf(admin);
    await api.ageVerification(admin, 10);

    for (const name of ['set', 'delete', 'rotateSigningKey'] as const) {
      expect(outcome(await api.send(admin, requests[name])), name).toEqual({
        status: 403,
        code: 'AUTH_STEP_UP_REQUIRED',
      });
    }
    expect(await secretRowsOf(admin)).toEqual(before);
    expectOk(await api.send(admin, requests.list));
  }, 60_000);

  it('Another organization: its secret is exactly as one that does not exist', async () => {
    const [admin, other] = [await api.newAdmin(), await api.newAdmin()];
    const theirs = secretRequestsFor('THEIRS');
    expectOk(await api.send(other, theirs.set));
    const before = await secretRowsOf(other);

    const answer = await api.send(admin, theirs.delete);
    const missing = await api.send(admin, secretRequestsFor('MISSING').delete);
    expect(outcome(answer)).toEqual({ status: 404, code: 'CATALOG_NOT_FOUND' });
    expect({ status: answer.status, body: answer.body }).toEqual({
      status: missing.status,
      body: missing.body,
    });
    expect(expectOk(await api.send(admin, theirs.list)).json).toMatchObject({ items: [] });
    expect(await secretRowsOf(other)).toEqual(before);
  }, 60_000);
});

describe('Without a recent verification (spec, task 4.7)', () => {
  it('an administrator who verified 10 minutes ago is asked again to create, update and delete', async () => {
    const admin = await api.newAdmin();
    const name = await saved(admin);
    await api.ageVerification(admin, 10);

    const { update, delete: remove } = requestsFor(name);
    for (const request of [requestsFor(newName()).create, update, remove]) {
      const answer = await api.send(admin, request);
      expect(outcome(answer), request.method).toEqual({
        status: 403,
        code: 'AUTH_STEP_UP_REQUIRED',
      });
    }
    expect(await rowsOf('workflow', admin)).toMatchObject([{ identifier: name, version: 1 }]);
  }, 60_000);

  it('reading and launching need no new verification', async () => {
    const admin = await api.newAdmin();
    const name = await saved(admin);
    await api.ageVerification(admin, 10);

    const { list, get, run, listRuns } = requestsFor(name);
    for (const request of [list, get, listRuns]) expectOk(await api.send(admin, request));
    const launched = expectOk(await api.send(admin, run));
    expectOk(await api.send(admin, requestsFor(name, String(launched.json['id'])).getRun));
  }, 60_000);
});

describe('Another organization (spec, task 4.7)', () => {
  it('its workflow and its run are exactly as ones that do not exist', async () => {
    const [admin, other] = [await api.newAdmin(), await api.newAdmin()];
    const foreign = await saved(other);
    const launched = expectOk(await api.send(other, requestsFor(foreign).run));
    const theirs = requestsFor(foreign, String(launched.json['id']));
    const nobodys = requestsFor(newName());
    const visible = ({ status, body, headers }: Answer) => ({
      status,
      body,
      headers: Object.keys(headers).sort(),
      type: headers['content-type'],
    });

    for (const name of [
      'get',
      'update',
      'delete',
      'run',
      'getRun',
      'cancelRun',
      'retryRun',
    ] as const) {
      const answer = await api.send(admin, theirs[name]);
      expect(outcome(answer), name).toEqual({ status: 404, code: 'CATALOG_NOT_FOUND' });
      expect(visible(answer), name).toEqual(visible(await api.send(admin, nobodys[name])));
    }
    for (const request of [theirs.list, theirs.listRuns]) {
      expect(expectOk(await api.send(admin, request)).json).toEqual({ items: [] });
    }
    expect(await rowsOf('workflow', other)).toMatchObject([{ identifier: foreign, version: 1 }]);
    expect(await rowsOf('workflow_run', other)).toHaveLength(1);
    expect(await rowsOf('workflow_run', admin)).toEqual([]);
  }, 60_000);
});

describe('the errors of the workflows (task 4.7)', () => {
  it('WORKFLOW_INPUT_INVALID is a 400 with the place of its issue', async () => {
    const admin = await api.newAdmin();
    const { run } = requestsFor(await saved(admin));
    const body = { trigger: 'form', inputs: { count: 'tenant-text' } };
    const answer = await api.send(admin, { ...run, body });

    expect(outcome(answer)).toEqual({ status: 400, code: 'WORKFLOW_INPUT_INVALID' });
    expect(answer.json).toMatchObject({ data: { issues: [{ path: '/inputs/count' }] } });
    expect(answer.body).not.toContain('tenant-text');
    expect(await rowsOf('workflow_run', admin)).toEqual([]);
  }, 60_000);

  it('WORKFLOW_NOT_AVAILABLE is a 409: the trigger is not published', async () => {
    const admin = await api.newAdmin();
    const { run } = requestsFor(await saved(admin, { ...FORM, published: false }));
    const answer = await api.send(admin, run);

    expect(outcome(answer)).toEqual({ status: 409, code: 'WORKFLOW_NOT_AVAILABLE' });
    expect(answer.json).toMatchObject({ data: { details: { reason: 'not_published' } } });
    expect(await rowsOf('workflow_run', admin)).toEqual([]);
  }, 60_000);

  it('WORKFLOW_IN_USE is a 409: a run has not ended', async () => {
    const admin = await api.newAdmin();
    const name = await saved(admin);
    await seedQueuedRuns(admin, name, 1);
    const answer = await api.send(admin, requestsFor(name).delete);

    expect(outcome(answer)).toEqual({ status: 409, code: 'WORKFLOW_IN_USE' });
    expect(await rowsOf('workflow', admin)).toHaveLength(1);
  }, 60_000);

  it('WORKFLOW_QUEUE_FULL is a 409: 1,000 runs wait', async () => {
    const admin = await api.newAdmin();
    const name = await saved(admin);
    await seedQueuedRuns(admin, name, 1000);
    const answer = await api.send(admin, requestsFor(name).run);

    expect(outcome(answer)).toEqual({ status: 409, code: 'WORKFLOW_QUEUE_FULL' });
    expect(await rowsOf('workflow_run', admin)).toHaveLength(1000);
  }, 60_000);
});

describe('a run that is managed over HTTP (007 task 7.1, design D1, D2, D4 to D6)', () => {
  it.each(['a session', 'a machine'])(
    '%s launches one, finds it and cancels it',
    async (who) => {
      const admin = await api.newAdmin();
      const name = await saved(admin);
      const caller = who === 'a session' ? await api.newMember(admin) : await newAgent(admin);
      const launched = expectOk(await api.send(caller, requestsFor(name).run));
      const id = String(launched.json['id']);
      const requests = requestsFor(name, id);
      const listed = async (query: string) => {
        const url = `/v1/workflow-runs?${query}`;
        return expectOk(await api.send(caller, { method: 'GET', url })).json;
      };

      const tomorrow = encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString());
      expect(
        await listed(`state=queued&triggerType=manual&mine=true&to=${tomorrow}`),
      ).toMatchObject({
        items: [{ id }],
      });
      expect(await listed(`from=${tomorrow}`)).toEqual({ items: [] });
      const wrong = { method: 'GET', url: '/v1/workflow-runs?mine=perhaps' } as const;
      expect(outcome(await api.send(caller, wrong))).toMatchObject({ status: 400 });

      const logs = expectOk(await api.send(caller, requests.listRunLogs));
      expect(logs.json).toEqual({ items: [], cursor: null, hasMore: false });
      expect(outcome(await api.send(caller, requests.listEntityRuns))).toEqual(NOT_FOUND);

      // The second one changes nothing.
      for (const request of [requests.cancelRun, requests.cancelRun]) {
        const { json } = expectOk(await api.send(caller, request));
        expect(json).toMatchObject({ id, state: 'cancelled' });
      }
      expect(outcome(await api.send(caller, requests.retryRun))).toEqual({
        status: 409,
        code: 'WORKFLOW_RUN_NOT_RETRYABLE',
      });
      expect(await listed('state=cancelled')).toMatchObject({ items: [{ id }] });
    },
    60_000,
  );

  it('another member and another organization find nothing of it', async () => {
    const admin = await api.newAdmin();
    const name = await saved(admin);
    const launched = expectOk(await api.send(admin, requestsFor(name).run));
    const { cancelRun, retryRun, listRunLogs } = requestsFor(name, String(launched.json['id']));
    for (const reader of [await api.newMember(admin), await api.newAdmin()]) {
      for (const request of [cancelRun, retryRun, listRunLogs]) {
        expect(outcome(await api.send(reader, request)), request.url).toEqual(NOT_FOUND);
      }
    }
    expect(await rowsOf('workflow_run', admin)).toMatchObject([{ state: 'queued' }]);
  }, 60_000);
});

describe('the token of a machine (task 4.7)', () => {
  it('launches and reads its run as a member does, and writes nothing', async () => {
    const admin = await api.newAdmin();
    const name = await saved(admin);
    const machine = await newAgent(admin);
    const requests = requestsFor(name);

    const launched = expectOk(await api.send(machine, requests.run));
    expect(launched.json).toMatchObject({ state: 'queued', launchedBy: { type: 'agent' } });
    const { getRun } = requestsFor(name, String(launched.json['id']));
    expect(expectOk(await api.send(machine, getRun)).json).toMatchObject({
      ...launched.json,
      // A program did it, and nothing says for which person (055 design D1).
      unknownCause: true,
    });

    // Never a step-up: that is only for people.
    for (const request of [
      requestsFor(newName()).create,
      requests.update,
      requests.delete,
      ...Object.values(secretRequestsFor('DEPLOY')),
    ]) {
      expect(outcome(await api.send(machine, request)), request.url).toEqual(FORBIDDEN);
    }
    expect(await rowsOf('workflow', admin)).toMatchObject([{ identifier: name, version: 1 }]);
  }, 60_000);
});

describe('the answers of people over HTTP (055 task 7.1)', () => {
  interface Waiting {
    readonly admin: Admin;
    readonly member: Person;
    readonly launcherName: string;
    readonly ask: Ask;
  }

  /** A run that the administrator launched, and that waits for one member or administrator. */
  async function waiting(): Promise<Waiting> {
    const admin = await api.newAdmin();
    const member = await api.newMember(admin);
    const launcherName = `Launcher ${randomUUID()}`;
    const { authPool: owner } = await harnessPools();
    await owner.query('update auth."user" set name = $2 where id = $1', [
      admin.userId,
      launcherName,
    ]);
    const config = { responders: { roles: ['admin', 'member'] } };
    const whole = approval(config);
    // Without the workflow that it calls, which is not there.
    const definition = {
      ...whole,
      nodes: (whole['nodes'] as unknown[]).slice(0, 2),
      connections: (whole['connections'] as unknown[]).slice(0, 1),
    };
    expectOk(await api.send(admin, { ...requestsFor(APPROVAL).create, body: { definition } }));
    const launcher = { type: 'user', id: admin.userId };
    const seed = { config, launchedBy: launcher, causedBy: [launcher] };
    return { admin, member, launcherName, ask: await asks.wait(admin.tenantId, seed) };
  }

  /** It is as one that does not exist, and nothing is stored. */
  async function expectMissing(
    credential: Parameters<IntegrationsApp['send']>[0],
    ask: Ask,
  ): Promise<void> {
    const before = await asks.stored(ask);
    const { list, respond } = inputRequestsFor(ask.request);
    expect(expectOk(await api.send(credential, list)).json).toEqual({ items: [] });
    const answer = await api.send(credential, respond);
    expect(outcome(answer)).toEqual(NOT_FOUND);
    const missing = await api.send(credential, inputRequestsFor(randomUUID()).respond);
    expect({ status: answer.status, body: answer.body }).toEqual({
      status: missing.status,
      body: missing.body,
    });
    expect(await asks.stored(ask)).toEqual(before);
  }

  it('who the step names lists it, with who launched it, and answers it once', async () => {
    const { admin, member, launcherName, ask } = await waiting();
    const { list, respond } = inputRequestsFor(ask.request);

    const listed = expectOk(await api.send(member, list));
    expect(listed.json).toMatchObject({
      items: [
        {
          id: ask.request,
          workflow: APPROVAL,
          launchedBy: { type: 'user', id: admin.userId, name: launcherName },
        },
      ],
    });
    expect(expectOk(await api.send(member, respond)).json).toEqual({ decided: true });

    expect(expectOk(await api.send(member, list)).json).toEqual({ items: [] });
    expect(outcome(await api.send(member, respond))).toEqual({
      status: 409,
      code: 'WORKFLOW_INPUT_CLOSED',
    });
    const { run, responses } = await asks.stored(ask);
    expect(run).toMatchObject({ state: 'queued' });
    expect(responses).toMatchObject([
      { responder_type: 'user', responder_id: member.userId, button: 'reject' },
    ]);
    const { getRun } = requestsFor(APPROVAL, ask.run);
    const { json } = expectOk(await api.send(admin, getRun));
    const node = (json['nodes'] as Record<string, unknown>[]).find(
      (one) => one['node'] === 'approve',
    );
    expect(node).toMatchObject({
      responses: [
        {
          button: 'reject',
          responder: { type: 'user', id: member.userId, name: 'Integrations Member' },
        },
      ],
    });
  }, 60_000);

  it('who caused it, a machine and another organization do not see it', async () => {
    const { admin, ask } = await waiting();

    await expectMissing(admin, ask);
    await expectMissing(await newAgent(admin), ask);
    await expectMissing(await api.newAdmin(), ask);
  }, 60_000);

  it('WORKFLOW_INPUT_INVALID is a 400 with the place of its issue, and it still waits', async () => {
    const { member, ask } = await waiting();
    const before = await asks.stored(ask);
    const { respond } = inputRequestsFor(ask.request);
    for (const [body, path] of [
      [{ button: 'reject', inputs: { note: 'Fine', tickets: 'tenant-text' } }, '/inputs/tickets'],
      [{ button: 'tenant-text', inputs: { note: 'Fine' } }, '/button'],
    ] as const) {
      const answer = await api.send(member, { ...respond, body });
      expect(outcome(answer), path).toEqual({ status: 400, code: 'WORKFLOW_INPUT_INVALID' });
      expect(answer.json).toMatchObject({ data: { issues: [{ path }] } });
      expect(answer.body).not.toContain('tenant-text');
    }
    expect(await asks.stored(ask)).toEqual(before);
  }, 60_000);

  it('an answer without the CSRF header is refused, and stores nothing', async () => {
    const { member, ask } = await waiting();
    const before = await asks.stored(ask);
    const { method, url, body } = inputRequestsFor(ask.request).respond;
    const send = (headers: Record<string, string>) =>
      api.app.app.inject({
        method,
        url,
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          cookie: member.cookie,
          'x-forwarded-for': randomIp(),
          ...headers,
        },
        payload: JSON.stringify(body),
      });

    expect((await send({})).statusCode).toBe(403);
    expect(await asks.stored(ask)).toEqual(before);
    // The same request with it.
    expect((await send(csrfHeaders(method))).statusCode).toBe(200);
  }, 60_000);
});

it('WORKFLOW_NOT_ALLOWED is a 403: the rules of the workflow refuse the launch (055 task 7.1)', async () => {
  const admin = await api.newAdmin();
  const member = await api.newMember(admin);
  const rule = { property: { context: 'form', property: 'count' }, operator: '=', value: 1 };
  const policy = { combinator: 'and', rules: [rule] };
  const { run } = requestsFor(
    await saved(admin, { ...FORM, permissions: { ...FORM.permissions, policy } }),
  );
  const launch = (count: number) =>
    api.send(member, { ...run, body: { trigger: 'form', inputs: { count } } });

  expect(outcome(await launch(3))).toEqual({ status: 403, code: 'WORKFLOW_NOT_ALLOWED' });
  expect(await rowsOf('workflow_run', admin)).toEqual([]);
  expectOk(await launch(1));
}, 60_000);
