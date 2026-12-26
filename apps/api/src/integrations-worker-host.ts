/**
 * What the integrations worker is made of (004 design D1, D11). `./integrations-worker.js` loads it
 * once the telemetry has started, because the packages create their instruments when they load.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createCerbosClient } from '@tayzu/authz';
import { createEntityService } from '@tayzu/catalog';
import { createPool } from '@tayzu/db';
import {
  createEvaluator,
  createGithubAdapter,
  createGithubClient,
  createQueue,
  createWorker,
  type GithubAppCredentials,
  parseGithubAppCredentials,
} from '@tayzu/integrations';

import { parsePort } from './main.js';

type Env = Readonly<Record<string, string | undefined>>;
type Pool = ReturnType<typeof createPool>;

const DEFAULT_HOST = '0.0.0.0';
const CERBOS_TLS_LOOPBACK_ONLY = /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/;

interface WorkerConfig {
  readonly port: number;
  readonly host: string;
  readonly appUrl: string;
  readonly integrationsUrl: string;
  readonly cerbosAddress: string;
  readonly github: GithubAppCredentials;
}

export interface WorkerHost {
  /** The port of `/healthz` (`PORT=0` asks the OS for one). */
  readonly port: number;
  /** Starts to take work. */
  start(): Promise<void>;
  /** Gives the work back and closes everything. Idempotent. */
  close(): Promise<void>;
}

/** An error names a variable and never has its value. */
function loadConfig(env: Env): WorkerConfig {
  const required = (name: string): string => {
    const value = env[name];
    if (value === undefined || value.trim() === '') throw new Error(`${name} is required.`);
    return value;
  };
  return {
    port: parsePort(env['PORT']),
    host: env['HOST'] === undefined || env['HOST'] === '' ? DEFAULT_HOST : env['HOST'],
    appUrl: required('DATABASE_URL'),
    integrationsUrl: required('INTEGRATIONS_DATABASE_URL'),
    cerbosAddress: required('CERBOS_ADDRESS'),
    github: parseGithubAppCredentials(env),
  };
}

function openPool(url: string, variable: string): Pool {
  const pool = createPool(url, { variable });
  const ignore = (): void => {
    // Without a listener, a connection that is lost ends the process. Its query rejects anyway.
  };
  pool.on('error', ignore);
  pool.on('connect', (client) => client.on('error', ignore));
  return pool;
}

/** Two addresses in the wrong order, or an administrator's, must not start. */
async function assertRole(pool: Pool, role: string): Promise<void> {
  const { rows } = await pool.query<{ current_user: string }>('select current_user');
  if (rows[0]?.current_user !== role) throw new Error('unexpected role');
}

/** The message of a driver can have a host or a role, so only its code is kept. */
function startFailure(error: unknown): Error {
  const code: unknown = error instanceof Error && 'code' in error ? error.code : undefined;
  const known = typeof code === 'string' && /^[A-Z0-9_]{2,40}$/.test(code) ? ` (${code})` : '';
  return new Error(
    `check the database roles, the network and the port of the integrations worker${known}`,
  );
}

function createHealthServer(isHealthy: () => boolean): Server {
  return createServer((request, response) => {
    const isKnown = request.method === 'GET' && request.url === '/healthz';
    const healthy = isHealthy() ? 200 : 503;
    response.writeHead(isKnown ? healthy : 404, { 'cache-control': 'no-store' }).end();
  });
}

const listen = (server: Server, port: number, host: string): Promise<void> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

const closeServer = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    // Its error only says that it was not open.
    server.close(() => {
      resolve();
    });
    server.closeAllConnections();
  });

/** Checks everything that the worker needs and serves its health. It takes no work yet. */
export async function openWorker(env: Env): Promise<WorkerHost> {
  const config = loadConfig(env);
  const appPool = openPool(config.appUrl, 'DATABASE_URL');
  const integrationsPool = openPool(config.integrationsUrl, 'INTEGRATIONS_DATABASE_URL');

  const authz = createCerbosClient({
    address: config.cerbosAddress,
    tls: !CERBOS_TLS_LOOPBACK_ONLY.test(config.cerbosAddress),
  });
  const worker = createWorker({
    queue: createQueue({ pool: integrationsPool }),
    appPool,
    sources: [createGithubAdapter({ client: createGithubClient({ config: config.github }) })],
    entities: createEntityService({ pool: appPool, authz }),
    evaluatorFactory: () => createEvaluator(),
  });
  const server = createHealthServer(() => worker.health());

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      await worker.stop();
      await closeServer(server);
      await Promise.all([appPool.end(), integrationsPool.end()]);
    })();
    return closing;
  };
  /** One that fails leaves nothing open. */
  const step = async (work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (error: unknown) {
      await close();
      throw startFailure(error);
    }
  };

  await step(async () => {
    await assertRole(appPool, 'tayzu_app');
    await assertRole(integrationsPool, 'tayzu_integrations');
    await listen(server, config.port, config.host);
  });
  return {
    port: (server.address() as AddressInfo).port,
    start: () => step(() => worker.start()),
    close,
  };
}
