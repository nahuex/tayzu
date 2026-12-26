/**
 * Integration tests of the entry point of the worker of the workflows (task 10.1 of
 * 006-workflow-engine-core, design D1, D4): what it needs to start, its health, how the process ends,
 * and a stop in the middle of a run. What the worker does with its work is tested in
 * `packages/workflows/src/worker`.
 *
 * `start(env, { stopMs }?)` of `./workflows-worker.js`: `stopMs` is the time that a signal gives it to
 * stop before it exits with 1. The process has the usual 25 seconds.
 */
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import { createWorkflowSecretService } from '@tayzu/workflows';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  graph,
  link,
  trigger,
  webhook,
  type Json,
} from '../../../packages/workflows/src/definition/__fixtures__/definition.js';
import { entity, gate } from '../../../packages/workflows/src/engine/__fixtures__/engine-world.js';
import {
  answer,
  HOST,
  neverAnswers,
  type Receiver,
  startReceiver,
} from '../../../packages/workflows/src/nodes/__fixtures__/receiver.js';
import {
  callbackKeyText,
  vaultPair,
} from '../../../packages/workflows/src/secrets/__fixtures__/keys.js';
import { readPublicKey } from '../../../packages/workflows/src/secrets/vault.js';
import {
  openTriggerWorld,
  type TriggerWorld,
} from '../../../packages/workflows/src/triggers/__fixtures__/trigger-world.js';
import {
  APP_ROLE,
  freePort,
  healthOf,
  openDatabaseProxy,
  spawnWorker,
  WORKFLOWS_ROLE,
  type DatabaseProxy,
  type Env,
  type SpawnOptions,
  type WorkerProcess,
} from './__fixtures__/worker-process.js';
import { start } from './workflows-worker.js';

const WAIT = { timeout: 15_000, interval: 25 };
const SIGNALS = ['SIGTERM', 'SIGINT'] as const;
/** Text of the tenant that nothing may repeat. */
const MARKER = 'tenant-marker-51c8';
/** Much less than the 25 seconds that it has. */
const SOON_MS = 10_000;
const LISTENS = /listen tayzu_workflows_wake/;
const PAIR = vaultPair();
const CALLBACK_KEY = callbackKeyText();

let world: TriggerWorld;
let receiver: Receiver;
let proxy: DatabaseProxy;
const cleanups: (() => unknown)[] = [];

beforeAll(async () => {
  [world, receiver] = await Promise.all([openTriggerWorld(), startReceiver()]);
  const { rows } = await world.db.owner.query<{ name: string }>('select current_database() name');
  proxy = await openDatabaseProxy(rows[0]?.name ?? '');
}, 120_000);
afterAll(async () => {
  await proxy.close();
  await Promise.all([world.close(), receiver.close()]);
});
beforeEach(async () => {
  await world.db.empty();
  receiver.reset();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** All that the worker needs, and nothing else. */
const workerEnv = (own: Env = {}): Env => ({
  PORT: '0',
  HOST: '127.0.0.1',
  DATABASE_URL: proxy.urlAs(APP_ROLE),
  WORKFLOWS_DATABASE_URL: proxy.urlAs(WORKFLOWS_ROLE),
  CERBOS_ADDRESS: '127.0.0.1:3593',
  WORKFLOW_CALLBACK_BASE_URL: 'https://api.example.com',
  WORKFLOW_SECRETS_PRIVATE_KEY: PAIR.privateKey,
  WORKFLOW_CALLBACK_KEY: CALLBACK_KEY,
  ...own,
});

async function startHere(own: Env = {}) {
  const running = await start(workerEnv(own));
  cleanups.push(() => running.close());
  return running;
}

/** Another process, that ends with the test. */
async function startProcess(own: Env = {}, options: SpawnOptions = {}) {
  const port = await freePort();
  const env = {
    NODE_ENV: 'production',
    TAYZU_TELEMETRY_DISABLED: 'true',
    TEST_RECEIVER: JSON.stringify(receiver.connection),
    ...workerEnv({ PORT: String(port), ...own }),
  };
  const worker = spawnWorker(env, { worker: 'workflows', ...options });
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

const succeeds = (runId: string): Promise<unknown> =>
  vi.waitFor(async () => {
    expect((await world.db.runRow(runId)).state).toBe('succeeded');
  }, WAIT);

/** How it ended, or `null` when it did not end soon. */
const endOf = ({ exited }: WorkerProcess) => Promise.race([exited, delay(SOON_MS, null)]);

/** A run that waits: a webhook with `config`, and then the service `api` with another tier. */
async function waitingRun(config: Json = {}) {
  const tenantId = await world.tenant();
  const write = entity('write', {
    mapping: { identifier: 'api', title: MARKER, properties: { tier: 'written' } },
  });
  const definition = graph(
    [trigger('form'), webhook('hook', { body: MARKER, ...config }), write],
    [link('form', 'hook'), link('hook', 'write')],
  );
  const target = await world.db.workflow({ tenantId, definition });
  return { tenantId, runId: await world.db.run(target, { createdAt: new Date() }) };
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

/** What the run wrote in the history of the catalog. */
async function changesOf(tenantId: string, runId: string): Promise<number> {
  const { rows } = await world.db.owner.query<{ count: number }>(
    `select count(*)::int as count from catalog_change_event
      where tenant_id = $1 and actor_type = 'workflow' and actor_id = $2`,
    [tenantId, `graph:${runId}`],
  );
  return rows[0]?.count ?? 0;
}

/** No secret of the configuration, and no text of the tenant. */
function expectNoSecret(text: string): void {
  const { password } = new URL(proxy.urlAs());
  // The password of the tests is also a common word, so it is looked for as it is in an address.
  for (const value of [`:${password}@`, 'PRIVATE KEY-----', CALLBACK_KEY, MARKER]) {
    expect(text).not.toContain(value);
  }
}

/** Nor an address, in what it says when something fails. */
function expectNoValue(text: string): void {
  expectNoSecret(text);
  expect(text).not.toContain(`localhost:${new URL(proxy.urlAs()).port}`);
}

const noConnections = (): Promise<unknown> =>
  vi.waitFor(() => {
    expect(proxy.connections()).toBe(0);
  }, WAIT);

describe('starting (10.1)', () => {
  it.each([
    ['the two addresses are swapped', WORKFLOWS_ROLE, APP_ROLE],
    ['the first is of an administrator', undefined, WORKFLOWS_ROLE],
    ['the second is of an administrator', APP_ROLE, undefined],
    ['both are of the same role', APP_ROLE, APP_ROLE],
  ])('does not start when %s', async (_case, first, second) => {
    const { runId } = await waitingRun();
    const port = await freePort();
    const error: unknown = await startHere({
      PORT: String(port),
      DATABASE_URL: proxy.urlAs(first),
      WORKFLOWS_DATABASE_URL: proxy.urlAs(second),
    }).then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(Error);
    const { message } = error as Error;
    expect(message).toMatch(/role/);
    expect(message).toMatch(/workflows worker/);
    expectNoValue(message);
    // It leaves nothing behind, and took nothing.
    expect(await healthOf(port)).toBeUndefined();
    await noConnections();
    await expectInTheQueue(runId);
  });
});

describe('its health (10.1)', () => {
  it('is 503 while the worker is not ready, and 200 after, with no body', async () => {
    const port = await freePort();
    const listening = proxy.holdAt(LISTENS);
    cleanups.push(listening.release);
    const starting = startHere({ PORT: String(port) });
    await Promise.race([listening.reached, starting]);

    const health = async () => {
      const response = await fetch(`http://127.0.0.1:${String(port)}/healthz`);
      return [response.status, await response.text()];
    };
    expect(await health()).toEqual([503, '']);
    listening.release();
    await starting;
    expect(await health()).toEqual([200, '']);
  });

  it.each([
    ['GET', '/'],
    ['GET', '/v1/workflows'],
    ['POST', '/healthz'],
    ['POST', '/v1/workflow-callbacks'],
  ])('answers 404 to anything else, with no body: %s %s', async (method, path) => {
    const { port } = await startHere();
    const response = await fetch(`http://127.0.0.1:${String(port)}${path}`, { method });

    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
  });
});

describe('closing (10.1)', () => {
  it('closes its port and its connections, also when it is asked twice', async () => {
    const running = await startHere();
    expect(proxy.connections()).toBeGreaterThan(0);

    await Promise.all([running.close(), running.close()]);

    expect(await healthOf(running.port)).toBeUndefined();
    await noConnections();
  });
});

describe('the process (10.1)', () => {
  it.each(SIGNALS)('%s while it has nothing to do: it ends well', async (signal) => {
    const worker = await startProcess();
    await healthy(worker.port);

    worker.kill(signal);

    expect(await endOf(worker)).toEqual({ code: 0, signal: null });
    expect(await healthOf(worker.port)).toBeUndefined();
    expectNoValue(worker.output());
  });

  it.each(SIGNALS)(
    '%s in the middle of a run: its node ends, another worker continues, and no node executes twice',
    async (signal) => {
      const { tenantId, runId } = await waitingRun();
      const held = gate();
      cleanups.push(held.open);
      receiver.answers(async (response, received) => {
        await held.pass();
        await answer(200, {})(response, received);
      });
      const worker = await startProcess();
      await Promise.race([held.reached, worker.exited]);
      expect(await world.db.runRow(runId)).toMatchObject({ state: 'running' });

      worker.kill(signal);
      held.open();

      expect(await endOf(worker)).toEqual({ code: 0, signal: null });
      await expectInTheQueue(runId);
      const before = await world.db.nodesOf(runId);
      expect(Object.keys(before)).toEqual(['hook']);
      expect(before['hook']).toMatchObject({ state: 'succeeded' });
      expect(await changesOf(tenantId, runId)).toBe(0);
      expectNoValue(worker.output());

      const next = await startProcess();
      await succeeds(runId);
      const nodes = await world.db.nodesOf(runId);
      expect(nodes['hook']).toEqual(before['hook']);
      expect(nodes['write']).toMatchObject({ state: 'succeeded' });
      expect(receiver.requests).toHaveLength(1);
      expect(await changesOf(tenantId, runId)).toBe(1);
      expectNoValue(next.output());
    },
  );

  it.each([
    ['it checks its roles', /select current_user/],
    ['it starts to listen', LISTENS],
  ])('a signal during the start, while %s: it ends and takes nothing', async (_when, query) => {
    const { runId } = await waitingRun();
    const step = proxy.holdAt(query);
    cleanups.push(step.release);
    const worker = await startProcess();
    await Promise.race([step.reached, worker.exited]);

    worker.kill('SIGTERM');
    step.release();

    // Before there is anything to give back, the signal itself can end it.
    expect([
      { code: 0, signal: null },
      { code: null, signal: 'SIGTERM' },
    ]).toContainEqual(await endOf(worker));
    await expectInTheQueue(runId);
    expect(receiver.requests).toEqual([]);
  });

  it('exits with 1 when it cannot stop in time', async () => {
    await waitingRun();
    // A webhook that is under way is never cut, and nobody answers this one.
    const reached = gate();
    receiver.answers((response, received) => {
      void reached.pass();
      return neverAnswers(response, received);
    });
    const worker = await startProcess({}, { shortStop: true });
    await Promise.race([reached.reached, worker.exited]);

    worker.kill('SIGTERM');

    expect(await endOf(worker)).toEqual({ code: 1, signal: null });
    expect(worker.output()).toMatch(/workflows worker: it did not stop in time/);
    expectNoValue(worker.output());
  });

  it.each<[string, Env, RegExp]>([
    ['without a variable', { WORKFLOW_CALLBACK_KEY: undefined }, /WORKFLOW_CALLBACK_KEY/],
    [
      'with a secret of the GitHub App',
      { GITHUB_APP_PRIVATE_KEY: MARKER },
      /GITHUB_APP_PRIVATE_KEY/,
    ],
    ['without telemetry', { TAYZU_TELEMETRY_DISABLED: undefined }, /OTEL_EXPORTER_OTLP_ENDPOINT/],
  ])('exits with 1 %s, and says which one', async (_case, own, name) => {
    const worker = await startProcess(own);

    expect(await endOf(worker)).toEqual({ code: 1, signal: null });
    expect(worker.output()).toMatch(name);
    expect(worker.output()).toMatch(/^workflows worker: startup failed/m);
    expectNoValue(worker.output());
  });
});

describe('what the process exports (10.3)', () => {
  const SPAN_KIND_CLIENT = 3;

  interface ExportedSpan {
    readonly name: string;
    readonly kind: number;
    readonly traceId: string;
    readonly spanId: string;
  }
  interface Exported {
    readonly resourceSpans?: readonly {
      readonly scopeSpans?: readonly {
        readonly scope?: { readonly name?: string };
        readonly spans?: readonly ExportedSpan[];
      }[];
    }[];
  }

  /** It answers as a collector, and keeps what it gets. */
  async function openCollector() {
    const received: string[] = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => (body += chunk.toString()));
      request.on('end', () => {
        received.push(body);
        response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      });
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    cleanups.push(() => server.close());
    return { received, url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}` };
  }

  it('has what it measures and one trace, and never the address of a webhook or the secret in its path', async () => {
    // An instrument that is created before the SDK starts never exports anything. The age of the queue
    // is not here: it is only exported each minute, while the worker runs.
    const collector = await openCollector();
    const { tenantId, runId } = await waitingRun({
      url: `https://${HOST}/{{ .secrets.PATH_PART }}`,
    });
    const secrets = createWorkflowSecretService({
      pool: world.db.app,
      authz: world.authz,
      secretsKey: readPublicKey(PAIR.publicKey),
    });
    const pathPart = 'secret-in-the-path-51c8';
    await secrets.set(world.admin(tenantId), { name: 'PATH_PART', value: pathPart });
    const worker = await startProcess({
      TAYZU_TELEMETRY_DISABLED: undefined,
      OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
    });
    await succeeds(runId);

    worker.kill('SIGTERM');
    expect(await endOf(worker)).toEqual({ code: 0, signal: null });

    const text = collector.received.join('\n');
    const names = [
      'workflows.run.execute',
      'workflows.node',
      'tayzu.workflows.runs',
      'tayzu.workflows.run.duration',
      'tayzu.workflows.nodes',
      'tayzu.workflows.webhook.requests',
    ];
    expect(names.filter((name) => !text.includes(`"${name}"`))).toEqual([]);
    expectNoSecret(text);
    const [request] = receiver.requests;
    expect(request?.path).toBe(`/${pathPart}`);
    for (const value of [pathPart, 'PATH_PART', HOST]) expect(text).not.toContain(value);

    const scopes = collector.received
      .flatMap((body) => (JSON.parse(body) as Exported).resourceSpans ?? [])
      .flatMap(({ scopeSpans }) => scopeSpans ?? []);
    const outgoing = scopes
      .filter(({ scope }) => scope?.name?.includes('http') === true)
      .flatMap(({ spans }) => spans ?? [])
      .filter(({ kind }) => kind === SPAN_KIND_CLIENT);
    expect(outgoing).toEqual([]);
    // The receiver continues the trace from the node.
    const own = scopes
      .flatMap(({ spans }) => spans ?? [])
      .filter(({ name }) => name === 'workflows.node' || name === 'workflows.run.execute');
    const [, traceId, spanId] = String(request?.headers['traceparent']).split('-');
    expect(own).toHaveLength(3);
    expect(new Set(own.map((span) => span.traceId))).toEqual(new Set([traceId]));
    const nodes = own.filter(({ name }) => name === 'workflows.node');
    expect(nodes.map((span) => span.spanId)).toContain(spanId);
  });
});
