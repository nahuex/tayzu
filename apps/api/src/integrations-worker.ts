/**
 * Process entry point of the integrations worker (004 design D1), of the same image as the API. It
 * takes work as `tayzu_integrations`, writes as `tayzu_app`, and serves only its health.
 */
import { realpathSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import { createCerbosClient } from '@tayzu/authz';
import { createEntityService } from '@tayzu/catalog';
import { createPool } from '@tayzu/db';
import {
  createEvaluator,
  createGithubAdapter,
  createGithubClient,
  createQueue,
  createWorker,
  GITHUB_VARIABLES,
  type GithubConfig,
  parseGithubConfig,
} from '@tayzu/integrations';

import { parsePort } from './main.js';
import { startTelemetry } from './telemetry.js';

type Env = Readonly<Record<string, string | undefined>>;
type Pool = ReturnType<typeof createPool>;

/** Container Apps ends a container 30 seconds after `SIGTERM`. */
const STOP_MS = 25_000;
const DEFAULT_HOST = '0.0.0.0';
const CERBOS_TLS_LOOPBACK_ONLY = /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/;

interface WorkerConfig {
  readonly port: number;
  readonly host: string;
  readonly appUrl: string;
  readonly integrationsUrl: string;
  readonly cerbosAddress: string;
  readonly github: GithubConfig;
}

export interface RunningWorker {
  /** The port of `/healthz` (`PORT=0` asks the OS for one). */
  readonly port: number;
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
  const github = parseGithubConfig(env);
  if (github === null) {
    throw new Error(`The worker needs the GitHub App. Missing: ${GITHUB_VARIABLES.join(', ')}`);
  }
  return {
    port: parsePort(env['PORT']),
    host: env['HOST'] === undefined || env['HOST'] === '' ? DEFAULT_HOST : env['HOST'],
    appUrl: required('DATABASE_URL'),
    integrationsUrl: required('INTEGRATIONS_DATABASE_URL'),
    cerbosAddress: required('CERBOS_ADDRESS'),
    github,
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

export async function start(env: Env): Promise<RunningWorker> {
  const config = loadConfig(env);
  const appPool = openPool(config.appUrl, 'DATABASE_URL');
  const integrationsPool = openPool(config.integrationsUrl, 'INTEGRATIONS_DATABASE_URL');
  const telemetry = startTelemetry(env);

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
      await telemetry?.shutdown();
    })();
    return closing;
  };
  const onSignal = (): void => {
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
    // It does not keep the process alive, so it only runs when something else does.
    setTimeout(() => {
      process.stderr.write('integrations worker: it did not stop in time\n');
      process.exit(1);
    }, STOP_MS).unref();
    close().catch(() => {
      process.stderr.write('integrations worker: it did not stop well\n');
      process.exitCode = 1;
    });
  };

  try {
    await assertRole(appPool, 'tayzu_app');
    await assertRole(integrationsPool, 'tayzu_integrations');
    await listen(server, config.port, config.host);
    // Before it takes any work, so that a signal always gives it back.
    process.on('SIGTERM', onSignal);
    process.on('SIGINT', onSignal);
    await worker.start();
  } catch (error: unknown) {
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
    await close();
    throw startFailure(error);
  }
  return {
    port: (server.address() as AddressInfo).port,
    close: () => {
      process.off('SIGTERM', onSignal);
      process.off('SIGINT', onSignal);
      return close();
    },
  };
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  start(process.env).catch((error: unknown) => {
    // Only the message: never the stack or the environment.
    process.stderr.write(
      `integrations worker: startup failed: ${error instanceof Error ? error.message : 'unknown error'}\n`,
    );
    process.exitCode = 1;
  });
}
