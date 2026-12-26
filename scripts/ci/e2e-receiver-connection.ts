/**
 * The way of the workflows worker of the e2e stack to its receiver (006 task 12.1, design D9). No
 * setting of production lets a webhook go to an address that is not public, so `scripts/ci/e2e.sh up`
 * starts that process, and no other, with `--import` of this module. It gives the invented name
 * `receiver.example.com` a public address, which the worker checks as any other, and connects what
 * goes to that name to `scripts/ci/e2e-receiver.ts`. TLS is still verified, with the name of the
 * certificate of the run. Every other name and request passes through untouched.
 *
 * It refuses to load without the state file of a running e2e stack. Node loads it before tsx, with
 * its own type stripping: it can only import `node:` modules and types.
 */
import dns from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import https, { type RequestOptions } from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';

import type { ReceiverState } from '../../apps/web/e2e/fixtures/receiver-control.js';

const HOST = 'receiver.example.com';
/** Public, so the worker accepts it. Nothing connects to it. */
const PUBLIC_ADDRESS = { address: '93.184.215.14', family: 4 };

/** Fails closed: without the port of the receiver, the process does not start. */
function readPort(): number {
  const dir = process.env['E2E_STATE_DIR'];
  if (dir === undefined || dir === '') {
    throw new Error('e2e-receiver-connection: only e2e.sh loads this module.');
  }
  const { port } = JSON.parse(
    readFileSync(join(dir, 'receiver.json'), 'utf8'),
  ) as Partial<ReceiverState>;
  if (port === undefined || !Number.isInteger(port)) {
    throw new Error('e2e-receiver-connection: the receiver has no port.');
  }
  return port;
}

const port = readPort();
const realLookup = dns.lookup;
const realRequest = https.request;

dns.lookup = ((name: string, ...rest: []) =>
  name === HOST
    ? Promise.resolve([PUBLIC_ADDRESS])
    : realLookup(name, ...rest)) as typeof dns.lookup;

https.request = ((options: RequestOptions, ...rest: []) =>
  realRequest(
    options.servername === HOST
      ? { ...options, host: '127.0.0.1', port, servername: 'localhost' }
      : options,
    ...rest,
  )) as typeof https.request;

// The names that other modules import are these too.
syncBuiltinESMExports();
