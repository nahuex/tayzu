/**
 * A process that starts its telemetry and then sends a request by http and another one by https, to a
 * port where nobody listens (006 task 10.3). A second start in one process would not patch them again.
 * Its first argument has the options of `startTelemetry`, as JSON, or is not there.
 */
import http from 'node:http';
import https from 'node:https';

import { api } from '@opentelemetry/sdk-node';

import { startTelemetry } from '../telemetry.js';

const [, , options] = process.argv;
const telemetry =
  options === undefined
    ? startTelemetry(process.env)
    : startTelemetry(process.env, JSON.parse(options) as { readonly outgoingRequests: boolean });

for (const { request } of [http, https]) {
  await new Promise<void>((resolve) => {
    const outgoing = request({ host: '127.0.0.1', port: 1, path: process.env['TEST_PATH'] });
    outgoing.on('error', () => {
      resolve();
    });
    outgoing.end();
  });
}
api.trace.getTracer('telemetry-test').startSpan('of-the-test').end();
await telemetry?.shutdown();
