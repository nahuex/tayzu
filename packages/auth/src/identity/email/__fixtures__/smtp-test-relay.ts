import { readFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { SMTPServer, type SMTPServerOptions } from 'smtp-server';
import { inject } from 'vitest';
import type { SmtpTestCertPaths } from './smtp-test-certs.global-setup.js';

/**
 * A local SMTP relay for the `@tayzu/auth (unit)` tests (050 design D10). It
 * listens on `127.0.0.1` with an ephemeral port and records what it receives.
 *
 * - `starttls`: plain greeting, STARTTLS with the `localhost` leaf.
 * - `implicit-tls`: TLS from the first byte (465-style), `localhost` leaf.
 * - `no-starttls`: STARTTLS not offered; AUTH still advertised when configured.
 * - `silent`: accepts TCP connections and never greets.
 * - `tls11-only`: STARTTLS offering only TLS 1.1.
 * - `untrusted-issuer`: STARTTLS with a `localhost` leaf from the untrusted CA.
 * - `wrong-host`: STARTTLS with a leaf for another host name, from the test CA.
 */
export type SmtpTestRelayMode =
  | 'starttls'
  | 'implicit-tls'
  | 'no-starttls'
  | 'silent'
  | 'tls11-only'
  | 'untrusted-issuer'
  | 'wrong-host';

export interface SmtpTestRelayOptions {
  readonly mode: SmtpTestRelayMode;
  /** When set, AUTH (PLAIN, LOGIN) is required and only these credentials pass. */
  readonly auth?: { readonly username: string; readonly password: string };
}

export interface SmtpTestRelayMessage {
  readonly mailFrom: string | null;
  readonly rcptTo: readonly string[];
  readonly raw: string;
}

export interface SmtpTestRelayAuthAttempt {
  readonly username: string | null;
  readonly secure: boolean;
  readonly accepted: boolean;
}

export interface SmtpTestRelay {
  readonly host: '127.0.0.1';
  readonly port: number;
  /** Command lines as received (AUTH credentials redacted by smtp-server). */
  readonly commands: readonly string[];
  readonly authAttempts: readonly SmtpTestRelayAuthAttempt[];
  readonly messages: readonly SmtpTestRelayMessage[];
  /** TCP connections accepted (every mode). */
  readonly connections: number;
  close(): Promise<void>;
}

const HOST = '127.0.0.1';

/** The certificate paths from the global setup, or an explicit failure. */
export function smtpTestCerts(): SmtpTestCertPaths {
  const certs = inject('smtpTestCerts') as SmtpTestCertPaths | undefined;
  if (certs === undefined) {
    throw new Error(
      'smtpTestCerts is not provided: register ' +
        'src/identity/email/__fixtures__/smtp-test-certs.global-setup.ts as a globalSetup ' +
        'of the @tayzu/auth (unit) Vitest project.',
    );
  }
  return certs;
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, HOST, () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

async function startSilentRelay(): Promise<SmtpTestRelay> {
  const sockets = new Set<Socket>();
  let connections = 0;
  const server = createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
  });
  const port = await listen(server);
  return {
    host: HOST,
    port,
    commands: [],
    authAttempts: [],
    messages: [],
    get connections() {
      return connections;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => {
          resolve();
        });
      }),
  };
}

function tlsOptionsFor(mode: Exclude<SmtpTestRelayMode, 'silent'>): SMTPServerOptions {
  const certs = smtpTestCerts();
  const pair = (cert: string, key: string) => ({
    cert: readFileSync(cert),
    key: readFileSync(key),
  });
  switch (mode) {
    case 'starttls':
    case 'no-starttls':
      return pair(certs.localhostCert, certs.localhostKey);
    case 'implicit-tls':
      return { secure: true, ...pair(certs.localhostCert, certs.localhostKey) };
    case 'tls11-only':
      return {
        ...pair(certs.localhostCert, certs.localhostKey),
        minVersion: 'TLSv1.1',
        maxVersion: 'TLSv1.1',
        ciphers: 'DEFAULT@SECLEVEL=0',
      };
    case 'untrusted-issuer':
      return pair(certs.untrustedLocalhostCert, certs.untrustedLocalhostKey);
    case 'wrong-host':
      return pair(certs.otherHostCert, certs.otherHostKey);
  }
}

export async function startSmtpTestRelay(options: SmtpTestRelayOptions): Promise<SmtpTestRelay> {
  const { mode, auth } = options;
  if (mode === 'silent') return startSilentRelay();

  const commands: string[] = [];
  const authAttempts: SmtpTestRelayAuthAttempt[] = [];
  const messages: SmtpTestRelayMessage[] = [];
  let connections = 0;

  const disabledCommands: string[] = [];
  if (mode === 'no-starttls') disabledCommands.push('STARTTLS');
  if (auth === undefined) disabledCommands.push('AUTH');

  const server = new SMTPServer({
    ...tlsOptionsFor(mode),
    disabledCommands,
    authMethods: ['PLAIN', 'LOGIN'],
    authOptional: auth === undefined,
    // Lets the no-STARTTLS relay still advertise AUTH, so a test proves the
    // client refuses on its own.
    allowInsecureAuth: mode === 'no-starttls',
    banner: 'tayzu test relay',
    closeTimeout: 200,
    logger: {
      debug: (entry: unknown, ...args: unknown[]) => {
        if (
          typeof entry === 'object' &&
          entry !== null &&
          (entry as { tnx?: unknown }).tnx === 'command' &&
          typeof args[1] === 'string'
        ) {
          commands.push(args[1]);
        }
      },
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      trace: () => undefined,
      fatal: () => undefined,
    },
    onConnect(_session, callback) {
      connections += 1;
      callback();
    },
    onAuth(attempt, session, callback) {
      const accepted =
        auth !== undefined &&
        attempt.username === auth.username &&
        attempt.password === auth.password;
      authAttempts.push({
        username: attempt.username ?? null,
        secure: session.secure,
        accepted,
      });
      if (!accepted) {
        callback(Object.assign(new Error('Authentication failed'), { responseCode: 535 }));
        return;
      }
      callback(null, { user: attempt.username });
    },
    onData(stream, session, callback) {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => {
        const { mailFrom, rcptTo } = session.envelope;
        messages.push({
          mailFrom: mailFrom === false ? null : mailFrom.address,
          rcptTo: rcptTo.map((recipient) => recipient.address),
          raw: Buffer.concat(chunks).toString('utf8'),
        });
        callback();
      });
    },
  });
  server.on('error', () => undefined);

  const port = await new Promise<number>((resolve, reject) => {
    const netServer = server.listen(0, HOST, () => {
      netServer.off('error', reject);
      resolve((netServer.address() as AddressInfo).port);
    });
    netServer.once('error', reject);
  });

  return {
    host: HOST,
    port,
    commands,
    authAttempts,
    messages,
    get connections() {
      return connections;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}
