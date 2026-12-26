/**
 * The receiver of a webhook (006 tasks 6.3, 6.4, 7.3, 8.3): an https server on 127.0.0.1 that records
 * what it gets and answers what the test says. Its certificate is of `HOST`, and it is made for each
 * test file in a temporary directory.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import type { TLSSocket } from 'node:tls';

export const HOST = 'hooks.example.com';
/** What the name of the receiver resolves to. The connection of the tests goes to 127.0.0.1. */
export const PUBLIC_ADDRESS = '93.184.215.14';

export interface Received {
  readonly method: string;
  /** With its query. */
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
  /** The name that the client asked a certificate for. */
  readonly servername: TLSSocket['servername'];
}

export type Reply = (response: ServerResponse, received: Received) => void | Promise<void>;

export interface Receiver {
  /** Since the last `reset`, in order. */
  readonly requests: readonly Received[];
  /** How many connections were opened since then, also those with no request. */
  readonly connections: () => number;
  /** For every request from now on. */
  readonly answers: (reply: Reply) => void;
  /** Forgets what it got, and answers `200` with `{}`. */
  readonly reset: () => void;
  /** The options of `https.request` that reach it. */
  readonly connection: { readonly host: string; readonly port: number; readonly ca: string };
  readonly close: () => Promise<void>;
}

/** A whole answer. A `body` that is not a text goes as JSON. */
export function answer(
  status: number,
  body: unknown = '',
  headers: Readonly<Record<string, string>> = {},
): Reply {
  const isText = typeof body === 'string';
  const type = isText ? 'text/plain; charset=utf-8' : 'application/json';
  return (response) => {
    response.writeHead(status, { 'content-type': type, ...headers });
    response.end(isText ? body : JSON.stringify(body));
  };
}

/** Reads the request and never answers. */
export const neverAnswers: Reply = () => undefined;

/** Answers its headers at once and then one byte at a time, without an end. */
export const answersSlowly: Reply = (response) => {
  response.writeHead(200, { 'content-type': 'text/plain' });
  const timer = setInterval(() => response.write('.'), 20);
  response.on('close', () => {
    clearInterval(timer);
  });
};

/** Says that more is coming, and closes the connection. */
export const cutsInTheMiddle: Reply = (response) => {
  response.writeHead(200, { 'content-type': 'text/plain', 'content-length': '100' });
  response.write('only this', () => {
    response.destroy();
  });
};

function createCertificate(): { readonly key: string; readonly cert: string } {
  const directory = mkdtempSync(join(tmpdir(), 'tayzu-receiver-'));
  const [key, cert] = [join(directory, 'tls.key'), join(directory, 'tls.crt')];
  try {
    execFileSync(
      'openssl',
      [
        ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
        ...['-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=receiver'],
        ...['-addext', `subjectAltName=DNS:${HOST}`],
      ],
      { stdio: 'ignore' },
    );
    return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export async function startReceiver(): Promise<Receiver> {
  const { key, cert } = createCertificate();
  const requests: Received[] = [];
  let connections = 0;
  let reply = answer(200, {});

  const server = createServer({ key, cert }, (request, response) => {
    void (async () => {
      const received: Received = {
        method: request.method ?? '',
        path: request.url ?? '',
        headers: request.headers,
        body: await text(request),
        servername: (request.socket as TLSSocket).servername,
      };
      requests.push(received);
      await reply(response, received);
    })().catch(() => {
      // The client sees a connection that was cut.
      response.destroy();
    });
  });
  server.on('connection', () => {
    connections += 1;
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  return {
    requests,
    connections: () => connections,
    answers: (next) => {
      reply = next;
    },
    reset: () => {
      // The next test opens its own connection.
      server.closeAllConnections();
      requests.length = 0;
      connections = 0;
      reply = answer(200, {});
    },
    connection: { host: '127.0.0.1', port: (server.address() as AddressInfo).port, ca: cert },
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}
