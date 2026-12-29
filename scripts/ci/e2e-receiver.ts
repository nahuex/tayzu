/**
 * A system of a customer that receives the webhooks of a workflow, for the e2e stack (006 task 12.1,
 * design D9, D10). `scripts/ci/e2e.sh up` starts it before the workflows worker, which reaches it
 * through `scripts/ci/e2e-receiver-connection.ts`. It has the certificate of the proxy, and answers
 * `202` to every request.
 *
 * A second server is how a spec sees what arrived and sends a report: the operations of
 * `apps/web/e2e/fixtures/receiver-control.ts`. Both listen on a free port of 127.0.0.1, and their
 * addresses go to `$E2E_STATE_DIR/receiver.json`. What arrives has secrets of the run, so nothing
 * here prints it.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import { createPool, withTenantTransaction } from '../../packages/db/src/index.js';
import {
  type JobReport,
  type PastDays,
  type ReceivedRequest,
  RECEIVER_STATE_FILE,
  type ReceiverState,
} from '../../apps/web/e2e/fixtures/receiver-control.js';

const LISTEN_HOST = '127.0.0.1';

const received: ReceivedRequest[] = [];

function readStateDir(): string {
  const dir = process.env['E2E_STATE_DIR'];
  if (dir === undefined || dir === '') throw new Error('E2E_STATE_DIR is not set.');
  return dir;
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function textHeaders(request: IncomingMessage): Record<string, string> {
  return Object.fromEntries(
    Object.entries(request.headers).map(([name, value]) => [name, String(value)]),
  );
}

async function report({ url, token, report: content }: JobReport): Promise<object> {
  const { status } = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(content),
  });
  return { status };
}

/** The dates of the rules of an entity go back, and the worker finds them as if the time had passed. */
async function letDaysPass({ tenantId, entity, days }: PastDays): Promise<object> {
  // Of the API: `tayzu_app`, which sees one organization.
  const pool = createPool(process.env['DATABASE_URL'] ?? '');
  try {
    const { rowCount } = await withTenantTransaction(pool, { tenantId }, (client) =>
      client.query(
        `update catalog_rule_deadline d
         set since = d.since - $3 * interval '1 day', due_at = d.due_at - $3 * interval '1 day',
           notice_at = d.notice_at - $3 * interval '1 day'
         from catalog_entity e
         where e.tenant_id = $1 and e.identifier = $2 and d.tenant_id = $1 and d.entity_id = e.id`,
        [tenantId, entity, days],
      ),
    );
    return { moved: rowCount };
  } finally {
    await pool.end();
  }
}

/** The answer to an operation, or `undefined` when there is none at that path. */
async function operate(path: string, body: unknown): Promise<object | undefined> {
  if (path === '/received') {
    const { path: wanted } = body as { readonly path: string };
    return received.filter((request) => request.path === wanted);
  }
  if (path === '/past-days') return letDaysPass(body as PastDays);
  return path === '/report' ? report(body as JobReport) : undefined;
}

const receiver = (tlsDir: string): Server =>
  createTlsServer(
    {
      key: readFileSync(join(tlsDir, 'proxy.key')),
      cert: readFileSync(join(tlsDir, 'proxy-chain.crt')),
    },
    (request, response) => {
      void readBody(request).then((body) => {
        const { method = '', url: path = '' } = request;
        received.push({ method, path, headers: textHeaders(request), body });
        response.writeHead(202).end();
      });
    },
  );

const control = (): Server =>
  createServer((request, response) => {
    void readBody(request)
      .then((body) => operate(request.url ?? '', JSON.parse(body)))
      .then(
        (answer) => {
          response.writeHead(answer === undefined ? 404 : 200, {
            'content-type': 'application/json',
          });
          response.end(JSON.stringify(answer ?? {}));
        },
        () => {
          console.error('e2e-receiver: an operation failed');
          response.writeHead(500).end();
        },
      );
  });

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, LISTEN_HOST, resolve);
  });
  return (server.address() as AddressInfo).port;
}

const stateDir = readStateDir();
const state: ReceiverState = {
  port: await listen(receiver(join(stateDir, 'tls'))),
  controlUrl: `http://${LISTEN_HOST}:${String(await listen(control()))}`,
};
const file = join(stateDir, RECEIVER_STATE_FILE);
// Whoever waits for the file never reads half of it.
writeFileSync(`${file}.tmp`, JSON.stringify(state), { mode: 0o600 });
renameSync(`${file}.tmp`, file);
console.log('e2e-receiver: ready');
