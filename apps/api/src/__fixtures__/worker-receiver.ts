/**
 * Loaded before the worker of the workflows in a process of its own (006 task 10.1). A webhook only
 * goes to a public address on port 443, so here every name resolves to one, and a connection to it
 * goes to the receiver of the test. Any other address is refused.
 */
import dns from 'node:dns/promises';
import https, { type RequestOptions } from 'node:https';
import { syncBuiltinESMExports } from 'node:module';

const PUBLIC_ADDRESS = '93.184.215.14';
/** `connection` of the receiver, as JSON. */
const connection = JSON.parse(process.env['TEST_RECEIVER'] ?? '{}') as RequestOptions;
const realRequest = https.request;

Object.assign(dns, {
  lookup: () => Promise.resolve([{ address: PUBLIC_ADDRESS, family: 4 }]),
});
Object.assign(https, {
  request: (options: RequestOptions, ...others: []) => {
    if (options.host !== PUBLIC_ADDRESS || options.port !== 443) {
      throw new Error('The worker may only send a webhook');
    }
    return realRequest({ ...options, ...connection }, ...others);
  },
});
// Also for who imports them by name.
syncBuiltinESMExports();
