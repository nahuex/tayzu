/**
 * Task 7.7 of 004-integrations-sdk-core: the operations of the integrations over HTTP (design D2,
 * D9), with real sessions, the real Cerbos and the stub of GitHub. They cover "Only administrators
 * manage integrations" of `specs/auth-and-rbac/spec.md`, and what only the host can prove of the
 * connection: that its `state` belongs to the session. The rest of each operation is tested in
 * `packages/integrations/src/service`.
 */
import {
  openIntegrationsApp,
  requestsFor,
  telemetry,
  telemetryText,
  type Admin,
  type Answer,
  type IntegrationsApp,
  type Request,
} from './__fixtures__/integrations-app.js';
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const START: Request = requestsFor('').startConnection;
const FINISH_URL = requestsFor('').finishConnection.url;
const REFUSED = { status: 403, code: 'INTEGRATION_CONNECTION_REFUSED' };

let api: IntegrationsApp;

beforeAll(async () => {
  api = await openIntegrationsApp();
}, 120_000);
afterAll(async () => {
  await api.close();
}, 60_000);

const outcome = ({ status, json }: Answer) => ({ status, code: json['code'] });

function expectOk(answer: Answer): Answer {
  expect(answer.status, answer.body).toBeGreaterThanOrEqual(200);
  expect(answer.status, answer.body).toBeLessThan(300);
  return answer;
}

/** The administrator starts, installs the App in GitHub, and comes back with this body. */
async function comeBack(admin: Admin, answers: Answer[] = []) {
  const started = expectOk(await api.send(admin, START));
  answers.push(started);
  const installation = api.organization();
  api.stub.setBrowser({ persona: 'owner', installationId: installation.id });
  const response = await fetch(String(started.json['url']), { redirect: 'manual' });
  const back = new URL(response.headers.get('location') ?? '').searchParams;
  return {
    state: back.get('state'),
    code: back.get('code'),
    installationId: back.get('installation_id'),
  };
}

const finish = (body: unknown): Request => ({ method: 'POST', url: FINISH_URL, body });

describe('Only administrators manage integrations (spec, task 7.7)', () => {
  it('A member opens the integrations: each operation fails with AUTH_FORBIDDEN', async () => {
    const admin = await api.newAdmin();
    const member = await api.newMember(admin);
    const id = await api.seedIntegration(admin.tenantId);
    for (const [name, request] of Object.entries(requestsFor(id))) {
      const answer = await api.send(member, request);
      expect(outcome(answer), name).toEqual({ status: 403, code: 'AUTH_FORBIDDEN' });
    }
    expect(await api.rowsOf('integration', admin.tenantId)).toMatchObject([{ id, version: 1 }]);
    expect(await api.rowsOf('integration_run', admin.tenantId)).toEqual([]);
  }, 60_000);

  it.each(['startConnection', 'updateMapping', 'acceptDeletions', 'disconnect'] as const)(
    'An old session: %s fails with AUTH_STEP_UP_REQUIRED',
    async (name) => {
      const admin = await api.newAdmin();
      const id = await api.seedIntegration(admin.tenantId);
      await api.ageVerification(admin, 10);

      const answer = await api.send(admin, requestsFor(id)[name]);
      expect(outcome(answer)).toEqual({ status: 403, code: 'AUTH_STEP_UP_REQUIRED' });
      expect(answer.json['url']).toBeUndefined();
      expect(await api.rowsOf('integration', admin.tenantId)).toMatchObject([{ id, version: 1 }]);
      expect(await api.rowsOf('integration_run', admin.tenantId)).toEqual([]);
    },
    60_000,
  );

  it('An old session: reading, syncing and finishing a connection need no new verification', async () => {
    const admin = await api.newAdmin();
    const id = await api.seedIntegration(admin.tenantId);
    const back = await comeBack(admin);
    await api.ageVerification(admin, 10);

    const { list, get, listRuns, sync } = requestsFor(id);
    for (const request of [list, get, listRuns, sync, finish(back)]) {
      expectOk(await api.send(admin, request));
    }
    expect(await api.rowsOf('integration', admin.tenantId)).toHaveLength(2);
  }, 60_000);

  it('An integration of another organization: exactly as one that does not exist', async () => {
    const [admin, other] = [await api.newAdmin(), await api.newAdmin()];
    const foreign = await api.seedIntegration(other.tenantId);
    const visible = ({ status, body, headers }: Answer) => ({
      status,
      body,
      headers: Object.keys(headers).sort(),
      type: headers['content-type'],
    });

    for (const name of [
      'get',
      'updateMapping',
      'sync',
      'acceptDeletions',
      'listRuns',
      'disconnect',
    ] as const) {
      const theirs = await api.send(admin, requestsFor(foreign)[name]);
      const nobodys = await api.send(admin, requestsFor(randomUUID())[name]);
      expect(outcome(theirs), name).toEqual({ status: 404, code: 'CATALOG_NOT_FOUND' });
      expect(visible(theirs), name).toEqual(visible(nobodys));
    }
    const listed = expectOk(await api.send(admin, requestsFor(foreign).list));
    expect(listed.json['items']).toEqual([]);
    const stored = await api.rowsOf('integration', other.tenantId);
    expect(stored).toMatchObject([{ id: foreign, version: 1 }]);
    expect(await api.rowsOf('integration_run', other.tenantId)).toEqual([]);
  }, 60_000);

  it('nobody without a credential reaches them', async () => {
    for (const [name, request] of Object.entries(requestsFor(randomUUID()))) {
      const answer = await api.send({ cookie: '' }, request);
      expect(outcome(answer), name).toEqual({ status: 401, code: 'CATALOG_CONTEXT_REQUIRED' });
    }
  });

  it('A connection that is not from the page is refused: no CSRF header', async () => {
    const admin = await api.newAdmin();
    const id = await api.seedIntegration(admin.tenantId);
    const { method, url } = requestsFor(id).disconnect;
    const answer = await api.app.app.inject({ method, url, headers: { cookie: admin.cookie } });
    expect(answer.statusCode).toBe(403);
    expect(await api.rowsOf('integration', admin.tenantId)).toHaveLength(1);
  }, 60_000);
});

describe('an administrator connects, manages and disconnects (spec, task 7.7)', () => {
  it('A first connection, with the same session from start to finish', async () => {
    await telemetry().reset();
    const admin = await api.newAdmin();
    const answers: Answer[] = [];
    const call = async (request: Request): Promise<Answer> => {
      const answer = expectOk(await api.send(admin, request));
      answers.push(answer);
      return answer;
    };

    const connected = await call(finish(await comeBack(admin, answers)));
    const id = String(connected.json['id']);
    const requests = requestsFor(id);
    expect(connected.json).toMatchObject({ kind: 'github', state: 'active', version: 1 });

    const list = await call(requests.list);
    expect(list.json).toMatchObject({
      items: [{ id, lastRun: { state: 'queued' } }],
      sources: [{ kind: 'github', available: true }],
    });
    expect((await call(requests.get)).json).toEqual(connected.json);
    expect((await call(requests.listRuns)).json).toMatchObject({ items: [{ state: 'queued' }] });
    const blueprints = await call({ method: 'GET', url: '/v1/blueprints' });
    for (const identifier of ['githubPullRequest', 'githubRepository', 'githubTeam']) {
      expect(blueprints.body).toContain(`"${identifier}"`);
    }

    const updated = await call(requests.updateMapping);
    expect(updated.json).toMatchObject({ id, version: 2 });
    await call(requests.disconnect);
    expect(await api.rowsOf('integration', admin.tenantId)).toEqual([]);

    // The session is only in the signature of the state.
    const session = await api.sessionIdOf(admin.cookie);
    for (const { body, headers } of answers) {
      expect(body).not.toContain(session);
      expect(JSON.stringify(headers)).not.toContain(session);
    }
    expect(await telemetryText()).not.toContain(session);
  }, 60_000);

  it('accepts the deletions only in their own operation, and the run says who did', async () => {
    const admin = await api.newAdmin();
    const { sync, acceptDeletions } = requestsFor(await api.seedIntegration(admin.tenantId));

    const refused = await api.send(admin, { ...sync, body: { acceptDeletions: true } });
    expect(refused.status, refused.body).toBe(400);
    expect(await api.rowsOf('integration_run', admin.tenantId)).toEqual([]);

    const accepted = expectOk(await api.send(admin, acceptDeletions));
    expect(accepted.json).toMatchObject({ state: 'queued', acceptDeletions: true });
    expect(await api.rowsOf('integration_run', admin.tenantId)).toMatchObject([
      { id: accepted.json['id'], accept_deletions: true, requested_by_id: admin.userId },
    ]);
  }, 60_000);

  it('A state that is not theirs: another session of the same person is refused', async () => {
    const admin = await api.newAdmin();
    const back = await comeBack(admin);
    const cookie = await admin.signInAgain();
    api.stub.clearRequests();

    expect(outcome(await api.send({ cookie }, finish(back)))).toEqual(REFUSED);
    expect(api.stub.requests).toEqual([]);
    expect(await api.rowsOf('integration', admin.tenantId)).toEqual([]);

    // The session that started can still finish.
    expectOk(await api.send(admin, finish(back)));
  }, 60_000);

  it('the session never comes from the request', async () => {
    const admin = await api.newAdmin();
    const back = await comeBack(admin);
    const cookie = await admin.signInAgain();
    const sessionId = await api.sessionIdOf(admin.cookie);
    api.stub.clearRequests();

    const answer = await api.send({ cookie }, finish({ ...back, sessionId }));
    expect([400, 403]).toContain(answer.status);
    expect(answer.body).not.toContain(sessionId);
    expect(api.stub.requests).toEqual([]);
    expect(await api.rowsOf('integration', admin.tenantId)).toEqual([]);
  }, 60_000);

  it('Two administrators at once: the second mapping is a conflict', async () => {
    const admin = await api.newAdmin();
    const { updateMapping } = requestsFor(await api.seedIntegration(admin.tenantId));
    expectOk(await api.send(admin, updateMapping));
    const second = await api.send(admin, updateMapping);
    expect(outcome(second)).toEqual({ status: 409, code: 'CATALOG_VERSION_CONFLICT' });
  }, 60_000);
});
