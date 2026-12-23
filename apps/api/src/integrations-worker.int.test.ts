/**
 * Integration tests of the entry point of the integrations worker (task 9.1 of
 * 004-integrations-sdk-core, design D1, D7, D11): what it needs to start, its health, and how the
 * process ends. What the worker does with its work is tested in `packages/integrations/src/worker`.
 *
 * Assumed API of `./integrations-worker.js`: `start(env, { stopMs }?)`, where `stopMs` is the time that a
 * signal gives it to stop before it exits with 1. The process has the usual 25 seconds.
 */
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { mappingInput } from '../../../packages/integrations/src/mapping/__fixtures__/mapping.js';
import {
  openLiveWorld,
  REPOSITORY,
  REPOSITORY_BY_NAME,
  type LiveWorld,
} from '../../../packages/integrations/src/sync/__fixtures__/live-world.js';
import {
  APP_ROLE,
  freePort,
  healthOf,
  openDatabaseProxy,
  spawnWorker,
  WORKER_ROLE,
  type DatabaseProxy,
  type Env,
  type WorkerProcess,
} from './__fixtures__/worker-process.js';
import { start } from './integrations-worker.js';

const WAIT = { timeout: 15_000, interval: 25 };
const SIGNALS = ['SIGTERM', 'SIGINT'] as const;
/** Text of the source that nothing may repeat. */
const MARKER = 'source-marker-51c8';
/** Much less than the 25 seconds that it has. */
const SOON_MS = 10_000;

let world: LiveWorld;
let proxy: DatabaseProxy;
const cleanups: (() => unknown)[] = [];

beforeAll(async () => {
  world = await openLiveWorld();
  const { rows } = await world.db.owner.query<{ name: string }>('select current_database() name');
  proxy = await openDatabaseProxy(rows[0]?.name ?? '');
}, 120_000);
afterAll(async () => {
  await proxy.close();
  await world.close();
});
beforeEach(async () => {
  await world.db.empty();
  world.stub.clearRequests();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** All that the worker needs, and nothing else. */
const workerEnv = (own: Env = {}): Env => ({
  PORT: '0',
  HOST: '127.0.0.1',
  DATABASE_URL: proxy.urlAs(APP_ROLE),
  INTEGRATIONS_DATABASE_URL: proxy.urlAs(WORKER_ROLE),
  CERBOS_ADDRESS: 'localhost:3593',
  GITHUB_APP_ID: world.stub.appId,
  GITHUB_APP_PRIVATE_KEY: world.stub.privateKeyPem,
  ...own,
});

async function startHere(own: Env = {}) {
  const running = await start(workerEnv(own));
  cleanups.push(() => running.close());
  return running;
}

/** Another process, that ends with the test. */
async function startProcess(own: Env = {}, options: { readonly shortStop?: boolean } = {}) {
  const port = await freePort();
  const env = {
    NODE_ENV: 'production',
    TAYZU_TELEMETRY_DISABLED: 'true',
    TEST_GITHUB_STUB: world.stub.url,
    ...workerEnv({ PORT: String(port), ...own }),
  };
  const worker = spawnWorker(env, options);
  cleanups.push(async () => {
    worker.kill('SIGKILL');
    await worker.exited;
  });
  return { ...worker, port };
}

const healthy = (port: number): Promise<unknown> =>
  vi.waitFor(async () => {
    expect(await healthOf(port)).toBe(200);
  }, WAIT);

/** How it ended, or `null` when it did not end soon. */
const endOf = ({ exited }: WorkerProcess) => Promise.race([exited, delay(SOON_MS, null)]);

/** A run that waits, of an organization with one repository. */
async function waitingRun() {
  const tenant = await world.newTenant();
  const github = await tenant.connect({ mapping: mappingInput(REPOSITORY_BY_NAME) });
  world.stub.addRepository(github.account, { name: 'api', description: MARKER });
  return { tenant, github, runId: await github.queueRun() };
}

/** It waits as if no worker had taken it. */
async function expectInTheQueue(runId: string): Promise<void> {
  expect(await world.db.runRow(runId)).toMatchObject({
    state: 'queued',
    attempts: 0,
    lease_id: null,
    lease_until: null,
    finished_at: null,
    reason: null,
  });
}

/** No secret of the configuration, and no text of the source. */
function expectNoSecret(text: string): void {
  const { password } = new URL(proxy.urlAs());
  // The password of the tests is also a common word, so it is looked for as it is in an address.
  for (const value of [`:${password}@`, 'PRIVATE KEY-----', MARKER]) {
    expect(text).not.toContain(value);
  }
}

/** Nor an address, in what it says when something fails. */
function expectNoValue(text: string): void {
  expectNoSecret(text);
  expect(text).not.toContain(`localhost:${new URL(proxy.urlAs()).port}`);
}

describe('starting (9.1)', () => {
  it('needs only the id of the App and its private key', async () => {
    const { port } = await startHere();

    expect(port).toBeGreaterThan(0);
    expect(await healthOf(port)).toBe(200);
  });

  it.each([
    ['the two addresses are swapped', WORKER_ROLE, APP_ROLE],
    ['the first is of an administrator', undefined, WORKER_ROLE],
    ['the second is of an administrator', APP_ROLE, undefined],
    ['both are of the same role', APP_ROLE, APP_ROLE],
  ])('does not start when %s', async (_case, first, second) => {
    const { runId } = await waitingRun();
    const port = await freePort();
    const error: unknown = await startHere({
      PORT: String(port),
      DATABASE_URL: proxy.urlAs(first),
      INTEGRATIONS_DATABASE_URL: proxy.urlAs(second),
    }).then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(Error);
    const { message } = error as Error;
    expect(message).toMatch(/role/);
    expectNoValue(message);
    // It leaves nothing behind, and took nothing.
    expect(await healthOf(port)).toBeUndefined();
    await vi.waitFor(() => {
      expect(proxy.connections()).toBe(0);
    }, WAIT);
    await expectInTheQueue(runId);
  });
});

describe('its health (9.1)', () => {
  it('is 503 while the worker is not ready, and 200 after, with no body', async () => {
    const port = await freePort();
    const listening = proxy.holdAt(/listen tayzu_integrations_wake/);
    cleanups.push(listening.release);
    const starting = startHere({ PORT: String(port) });
    await Promise.race([listening.reached, starting]);

    const answer = async () => {
      const response = await fetch(`http://127.0.0.1:${String(port)}/healthz`);
      return [response.status, await response.text()];
    };
    expect(await answer()).toEqual([503, '']);
    listening.release();
    await starting;
    expect(await answer()).toEqual([200, '']);
  });

  it.each([
    ['GET', '/'],
    ['GET', '/healthz/'],
    ['GET', '/v1/integrations'],
    ['POST', '/healthz'],
    ['POST', '/v1/integrations/github/webhook'],
  ])('answers 404 to anything else, with no body: %s %s', async (method, path) => {
    const { port } = await startHere();
    const response = await fetch(`http://127.0.0.1:${String(port)}${path}`, { method });

    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
  });
});

describe('closing (9.1)', () => {
  it('closes its port and its connections, also when it is asked twice', async () => {
    const running = await startHere();
    expect(proxy.connections()).toBeGreaterThan(0);

    await Promise.all([running.close(), running.close()]);

    expect(await healthOf(running.port)).toBeUndefined();
    await vi.waitFor(() => {
      expect(proxy.connections()).toBe(0);
    }, WAIT);
  });
});

describe('the process (9.1)', () => {
  it.each(SIGNALS)('%s while it has nothing to do: it ends well', async (signal) => {
    const worker = await startProcess();
    await healthy(worker.port);

    worker.kill(signal);

    expect(await endOf(worker)).toEqual({ code: 0, signal: null });
    expect(await healthOf(worker.port)).toBeUndefined();
    expectNoValue(worker.output());
  });

  it.each(SIGNALS)('%s in the middle of a run: it goes back to the queue', async (signal) => {
    const { tenant, runId } = await waitingRun();
    const list = /^\/installation\/repositories/;
    const answerNow = world.stub.fail({ path: list, failure: { kind: 'slow', delayMs: 60_000 } });
    cleanups.push(answerNow);
    const worker = await startProcess();
    await vi.waitFor(() => {
      expect(world.stub.countRequests('GET', list)).toBe(1);
    }, WAIT);
    expect(await world.db.runRow(runId)).toMatchObject({ state: 'running' });

    worker.kill(signal);

    expect(await endOf(worker)).toEqual({ code: 0, signal: null });
    await expectInTheQueue(runId);
    expect(await tenant.identifiers(REPOSITORY)).toEqual([]);
    expectNoValue(worker.output());

    // Nothing was lost: the next worker does it.
    answerNow();
    await startProcess();
    await vi.waitFor(async () => {
      expect((await world.db.runRow(runId))?.state).toBe('succeeded');
    }, WAIT);
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);
  });

  it.each([
    ['it checks its roles', /select current_user/],
    ['it starts to listen', /listen tayzu_integrations_wake/],
  ])('a signal during the start, while %s: it ends and takes nothing', async (_when, query) => {
    const { runId } = await waitingRun();
    const step = proxy.holdAt(query);
    cleanups.push(step.release);
    const worker = await startProcess();
    await Promise.race([step.reached, worker.exited]);

    worker.kill('SIGTERM');
    // The signal arrives first, and then the database answers.
    await delay(300);
    step.release();

    // Before there is anything to give back, the signal itself can end it.
    expect([
      { code: 0, signal: null },
      { code: null, signal: 'SIGTERM' },
    ]).toContainEqual(await endOf(worker));
    await expectInTheQueue(runId);
    expect(world.stub.requests).toEqual([]);
  });

  it('exits with 1 when it cannot stop in time', async () => {
    await waitingRun();
    // A write that is under way is never cut, and this one does not end.
    const write = proxy.holdAt(/insert into catalog_entity/);
    cleanups.push(write.release);
    const worker = await startProcess({}, { shortStop: true });
    await Promise.race([write.reached, worker.exited]);

    worker.kill('SIGTERM');

    expect(await endOf(worker)).toEqual({ code: 1, signal: null });
    expect(worker.output()).toMatch(/did not stop in time/);
    expectNoValue(worker.output());
  });

  it.each<[string, Env, RegExp]>([
    ['without a variable', { GITHUB_APP_PRIVATE_KEY: undefined }, /GITHUB_APP_PRIVATE_KEY/],
    ['with a secret of the API', { GITHUB_APP_CLIENT_SECRET: MARKER }, /GITHUB_APP_CLIENT_SECRET/],
    ['without telemetry', { TAYZU_TELEMETRY_DISABLED: undefined }, /OTEL_EXPORTER_OTLP_ENDPOINT/],
  ])('exits with 1 %s, and says which one', async (_case, own, name) => {
    const worker = await startProcess(own);

    expect(await endOf(worker)).toEqual({ code: 1, signal: null });
    expect(worker.output()).toMatch(name);
    expectNoValue(worker.output());
  });

  it('exports what the worker measures, and nothing of the tenant', async () => {
    // An instrument that is created before the SDK starts never exports anything. The age of the queue
    // is not here: it is only exported each minute, while the worker runs.
    const received: string[] = [];
    const collector = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => (body += chunk.toString()));
      request.on('end', () => {
        received.push(body);
        response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      });
    }).listen(0, '127.0.0.1');
    await once(collector, 'listening');
    cleanups.push(() => collector.close());
    const { runId } = await waitingRun();
    const { port } = collector.address() as AddressInfo;
    const worker = await startProcess({
      TAYZU_TELEMETRY_DISABLED: undefined,
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${String(port)}`,
    });
    await vi.waitFor(async () => {
      expect((await world.db.runRow(runId))?.state).toBe('succeeded');
    }, WAIT);

    worker.kill('SIGTERM');
    expect(await endOf(worker)).toEqual({ code: 0, signal: null });

    const text = received.join('\n');
    const names = [
      'integrations.run',
      'tayzu.integrations.runs',
      'tayzu.integrations.run.duration',
      'tayzu.integrations.entities',
      'tayzu.integrations.source.requests',
    ];
    expect(names.filter((name) => !text.includes(`"${name}"`))).toEqual([]);
    expectNoSecret(text);
  });
});
