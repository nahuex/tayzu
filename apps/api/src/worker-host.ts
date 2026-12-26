/**
 * What the processes that only take work have in common (004 design D1, 006 design D1): their pools,
 * their health, and an end that leaves nothing open.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createPool } from '@tayzu/db';

import { parsePort } from './main.js';

export type Env = Readonly<Record<string, string | undefined>>;
export type Pool = ReturnType<typeof createPool>;

const DEFAULT_HOST = '0.0.0.0';
const CERBOS_TLS_LOOPBACK_ONLY = /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/;

export interface WorkerHost {
  /** The port of `/healthz` (`PORT=0` asks the OS for one). */
  readonly port: number;
  /** Starts to take work. */
  start(): Promise<void>;
  /** Gives the work back and closes everything. Idempotent. */
  close(): Promise<void>;
}

/** An error names a variable and never has its value. */
export function requiredVariable(env: Env, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === '') throw new Error(`${name} is required.`);
  return value;
}

export interface WorkerAddress {
  readonly port: number;
  readonly host: string;
}

export function parseWorkerAddress(env: Env): WorkerAddress {
  const { HOST: host } = env;
  return {
    port: parsePort(env['PORT']),
    host: host === undefined || host === '' ? DEFAULT_HOST : host,
  };
}

/** For `createCerbosClient`. */
export function cerbosConnection(address: string): {
  readonly address: string;
  readonly tls: boolean;
} {
  return { address, tls: !CERBOS_TLS_LOOPBACK_ONLY.test(address) };
}

export interface WorkerPool {
  readonly pool: Pool;
  /** Two addresses in the wrong order, or an administrator's, must not start. */
  readonly role: string;
}

export function openWorkerPool(env: Env, variable: string, role: string): WorkerPool {
  const pool = createPool(requiredVariable(env, variable), { variable });
  const ignore = (): void => {
    // Without a listener, a connection that is lost ends the process. Its query rejects anyway.
  };
  pool.on('error', ignore);
  pool.on('connect', (client) => client.on('error', ignore));
  return { pool, role };
}

async function assertRole({ pool, role }: WorkerPool): Promise<void> {
  const { rows } = await pool.query<{ current_user: string }>('select current_user');
  if (rows[0]?.current_user !== role) throw new Error('unexpected role');
}

/** The message of a driver can have a host or a role, so only its code is kept. */
function startFailure(name: string, error: unknown): Error {
  const code: unknown = error instanceof Error && 'code' in error ? error.code : undefined;
  const known = typeof code === 'string' && /^[A-Z0-9_]{2,40}$/.test(code) ? ` (${code})` : '';
  return new Error(`check the database roles, the network and the port of the ${name}${known}`);
}

function createHealthServer(isHealthy: () => boolean): Server {
  return createServer((request, response) => {
    const isKnown = request.method === 'GET' && request.url === '/healthz';
    const healthy = isHealthy() ? 200 : 503;
    response.writeHead(isKnown ? healthy : 404, { 'cache-control': 'no-store' }).end();
  });
}

const listen = (server: Server, { port, host }: WorkerAddress): Promise<void> =>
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

export interface HostedWorker {
  start(): Promise<void>;
  stop(): Promise<void>;
  health(): boolean;
}

export interface WorkerHostOptions {
  /** As the errors call it. */
  readonly name: string;
  readonly address: WorkerAddress;
  readonly pools: readonly WorkerPool[];
  readonly worker: HostedWorker;
}

/** Checks the database and serves the health. The worker takes nothing yet. */
export async function openWorkerHost({
  name,
  address,
  pools,
  worker,
}: WorkerHostOptions): Promise<WorkerHost> {
  const server = createHealthServer(() => worker.health());

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      await worker.stop();
      await closeServer(server);
      await Promise.all(pools.map(({ pool }) => pool.end()));
    })();
    return closing;
  };
  /** One that fails leaves nothing open. */
  const step = async (work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (error: unknown) {
      await close();
      throw startFailure(name, error);
    }
  };

  await step(async () => {
    for (const pool of pools) await assertRole(pool);
    await listen(server, address);
  });
  return {
    port: (server.address() as AddressInfo).port,
    start: () => step(() => worker.start()),
    close,
  };
}
