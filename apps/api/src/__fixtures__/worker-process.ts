/**
 * A worker as it runs in production, for the tests of 004 task 9.1 (integrations) and 006 task 10.1
 * (workflows): verified TLS, two roles of the database, and a process of its own.
 *
 * The database of the tests has no TLS, and the worker does not start without it. So a small proxy
 * gives it, with a certificate that only the address of the tests trusts. It can also hold the
 * worker at one of its queries, so a test acts exactly there.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TLSSocket } from 'node:tls';
import { fileURLToPath } from 'node:url';

export type Env = Record<string, string | undefined>;

export const APP_ROLE = 'tayzu_app';
export const WORKER_ROLE = 'tayzu_integrations';
export const WORKFLOWS_ROLE = 'tayzu_workflows';

/** A query that waits until the test lets it go. */
export interface Held {
  /** Resolves when the worker sent it. */
  readonly reached: Promise<void>;
  readonly release: () => void;
}

export interface DatabaseProxy {
  /** The address of the database as `role`, or as the administrator of the tests. */
  readonly urlAs: (role?: string) => string;
  /** The next query with this text does not reach the database until it is released. */
  readonly holdAt: (query: RegExp) => Held;
  /** The connections that are open. */
  readonly connections: () => number;
  readonly close: () => Promise<void>;
}

const nothing = (): void => {
  // An error of a connection also closes it.
};

/** `database` is in the server of `DATABASE_URL`. */
export async function openDatabaseProxy(database: string): Promise<DatabaseProxy> {
  const direct = new URL(process.env['DATABASE_URL'] ?? '');
  const directory = mkdtempSync(join(tmpdir(), 'tayzu-worker-tls-'));
  const [key, certificate] = [join(directory, 'tls.key'), join(directory, 'tls.crt')];
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
      ...['-keyout', key, '-out', certificate, '-days', '2', '-subj', '/CN=localhost'],
      ...['-addext', 'subjectAltName=DNS:localhost'],
    ],
    { stdio: 'ignore' },
  );
  const credentials = { key: readFileSync(key), cert: readFileSync(certificate) };

  const open = new Set<Socket>();
  let hold: { query: RegExp; reach: () => void; released: Promise<void> } | undefined;

  async function forward(chunk: Buffer, upstream: Socket): Promise<void> {
    if (hold?.query.test(chunk.toString('latin1')) === true) {
      const { reach, released } = hold;
      hold = undefined;
      reach();
      await released;
    }
    if (upstream.writable) upstream.write(chunk);
  }

  const server = createServer((socket) => {
    open.add(socket);
    socket.on('error', nothing);
    // The first message only asks for TLS, and the client waits for this letter.
    socket.once('data', () => {
      const secure = new TLSSocket(socket, { isServer: true, ...credentials });
      const upstream = connect(Number(direct.port || '5432'), direct.hostname);
      secure.on('error', nothing);
      upstream.on('error', nothing);
      let sent = Promise.resolve();
      secure.on('data', (chunk: Buffer) => {
        sent = sent.then(() => forward(chunk, upstream));
      });
      upstream.pipe(secure);
      upstream.on('close', () => socket.destroy());
      socket.on('close', () => {
        open.delete(socket);
        upstream.destroy();
      });
      socket.write('S');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  return {
    urlAs(role) {
      const url = new URL(direct);
      url.hostname = 'localhost';
      url.port = String((server.address() as AddressInfo).port);
      url.pathname = `/${database}`;
      url.search = '';
      url.searchParams.set('sslmode', 'verify-full');
      url.searchParams.set('sslrootcert', certificate);
      // The roles of the tests have no password: the administrator connects as one of them.
      if (role !== undefined) url.searchParams.set('options', `-c role=${role}`);
      return url.href.replaceAll('+', '%20');
    },
    holdAt(query) {
      let reach = nothing;
      let release = nothing;
      const reached = new Promise<void>((resolve) => (reach = resolve));
      const released = new Promise<void>((resolve) => (release = resolve));
      hold = { query, reach, released };
      return {
        reached,
        release: () => {
          release();
        },
      };
    },
    connections: () => open.size,
    async close() {
      for (const socket of open) socket.destroy();
      server.close();
      await once(server, 'close');
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

/** A port that nobody uses, for a process that does not say which one it got. */
export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

/** The status of `/healthz`, or undefined when nobody listens. */
export async function healthOf(port: number): Promise<number | undefined> {
  try {
    const response = await fetch(`http://127.0.0.1:${String(port)}/healthz`);
    await response.arrayBuffer();
    return response.status;
  } catch {
    return undefined;
  }
}

export interface Exit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

export interface WorkerProcess {
  readonly kill: (signal: NodeJS.Signals) => void;
  readonly exited: Promise<Exit>;
  /** Everything that it wrote. */
  readonly output: () => string;
}

const pathOf = (file: string): string => fileURLToPath(new URL(file, import.meta.url));

/** The entry point of each worker, the one that has less time to stop, and what is loaded before. */
const WORKERS = {
  integrations: {
    entry: pathOf('../integrations-worker.ts'),
    shortStop: pathOf('./worker-entry.ts'),
    outside: new URL('./worker-github.ts', import.meta.url).href,
  },
  workflows: {
    entry: pathOf('../workflows-worker.ts'),
    shortStop: pathOf('./workflows-worker-entry.ts'),
    outside: new URL('./worker-receiver.ts', import.meta.url).href,
  },
} as const;

export interface SpawnOptions {
  /** The only difference with the process of the image: it has less time to stop. */
  readonly shortStop?: boolean;
  readonly worker?: keyof typeof WORKERS;
}

export function spawnWorker(
  env: Env,
  { shortStop = false, worker = 'integrations' }: SpawnOptions = {},
): WorkerProcess {
  const files = WORKERS[worker];
  const child: ChildProcess = spawn(
    process.execPath,
    ['--import', 'tsx', '--import', files.outside, shortStop ? files.shortStop : files.entry],
    // Only what it needs: nothing of the environment of the tests.
    { env: { PATH: process.env['PATH'], ...env }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  const collect = (chunk: Buffer): void => {
    output += chunk.toString();
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);
  const exited = new Promise<Exit>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => {
      resolve({ code, signal });
    });
  });
  return { kill: (signal) => child.kill(signal), exited, output: () => output };
}
