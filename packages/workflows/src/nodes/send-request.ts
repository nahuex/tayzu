/**
 * One request to an address that a tenant wrote (006 design D9): by https and port 443, to an address
 * that was checked, with limits of time and size, and without following a redirect.
 */
import { lookup as lookupName } from 'node:dns/promises';
import { Agent, request as openRequest, type RequestOptions } from 'node:https';

import { AddressRefusedError, type Lookup, type PublicAddress, resolvePublic } from './address.js';

const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_ANSWER_BYTES = 256 * 1024;

export type RequestFailure =
  | 'address_refused'
  | 'request_invalid'
  | 'request_too_large'
  | 'request_timeout'
  /** No name, no connection, a bad certificate, or an answer that was cut. */
  | 'request_failed'
  | 'response_too_large';

/** It has no text of the network: that can have the address. */
export class RequestError extends Error {
  readonly reason: RequestFailure;
  /** When the receiver answered. */
  readonly status?: number;

  constructor(reason: RequestFailure, status?: number) {
    super('The request of a webhook failed');
    this.name = 'RequestError';
    this.reason = reason;
    if (status !== undefined) this.status = status;
  }
}

export interface OutgoingRequest {
  /** After its templates. */
  readonly url: string;
  /** As it was written in the definition, before any template. */
  readonly host: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly timeoutMs: number;
  /** Ends it before its time. */
  readonly signal: AbortSignal;
}

export interface ReceivedAnswer {
  readonly status: number;
  readonly contentType: string;
  readonly text: string;
}

export type SendRequest = (request: OutgoingRequest) => Promise<ReceivedAnswer>;

export interface SendRequestOptions {
  readonly lookup?: Lookup;
  /** Only for a receiver of the tests: what changes in the connection to an address that passed. */
  readonly connection?: (address: PublicAddress) => RequestOptions;
}

/** Undefined when it is not the address that was written, whatever the data of the run says. */
function readAddress({ url, host }: OutgoingRequest): URL | undefined {
  if (!URL.canParse(url)) return undefined;
  const address = new URL(url);
  const written = new URL(`https://${host}`);
  const isSame =
    address.protocol === 'https:' &&
    address.host === written.host &&
    address.username === '' &&
    address.password === '';
  return isSame ? address : undefined;
}

export function createSendRequest({
  lookup = (host) => lookupName(host, { all: true }),
  connection = () => ({}),
}: SendRequestOptions = {}): SendRequest {
  return async (request) => {
    const { method, headers, body, timeoutMs, signal } = request;
    const url = readAddress(request);
    if (url === undefined) throw new RequestError('address_refused');
    const bytes = Buffer.from(body);
    if (bytes.length > MAX_REQUEST_BYTES) throw new RequestError('request_too_large');

    const time = AbortSignal.timeout(timeoutMs);
    const stop = AbortSignal.any([time, signal]);
    try {
      const address = await untilStopped(resolvePublic(url.hostname, lookup), stop);
      return await exchange(
        {
          host: address.address,
          family: address.family,
          port: 443,
          path: `${url.pathname}${url.search}`,
          method,
          headers: { ...headers, host: url.host, 'content-length': String(bytes.length) },
          // Never one of another request, nor the proxy of the process.
          agent: new Agent({ keepAlive: false }),
          signal: stop,
          ...(!url.hostname.startsWith('[') &&
            address.address !== url.hostname && { servername: url.hostname }),
          ...connection(address),
        },
        bytes,
      );
    } catch (error: unknown) {
      if (error instanceof RequestError) throw error;
      if (error instanceof AddressRefusedError) throw new RequestError('address_refused');
      if (time.aborted) throw new RequestError('request_timeout');
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      // Before anything goes out: a header with a new line, for example.
      const isInvalid = code === 'ERR_INVALID_CHAR' || code === 'ERR_HTTP_INVALID_HEADER_VALUE';
      throw new RequestError(isInvalid ? 'request_invalid' : 'request_failed');
    }
  };
}

/** A name that takes too long keeps being asked, but nobody waits for it. */
async function untilStopped<Value>(promise: Promise<Value>, signal: AbortSignal): Promise<Value> {
  let onAbort: (() => void) | undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(new Error('Stopped'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try {
    return await Promise.race([promise, stopped]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

function exchange(options: RequestOptions, body: Buffer): Promise<ReceivedAnswer> {
  return new Promise((resolve, reject) => {
    const outgoing = openRequest(options, (answer) => {
      const status = answer.statusCode ?? 0;
      const chunks: Buffer[] = [];
      let size = 0;
      answer.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size <= MAX_ANSWER_BYTES) {
          chunks.push(chunk);
          return;
        }
        reject(new RequestError('response_too_large', status));
        outgoing.destroy();
      });
      answer.on('error', reject);
      answer.on('end', () => {
        const contentType = answer.headers['content-type'] ?? '';
        resolve({ status, contentType, text: Buffer.concat(chunks).toString('utf8') });
      });
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}
