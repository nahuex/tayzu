/**
 * Integration tests for tasks 6.3 and 6.4 of 006-workflow-engine-core (design D9): where a request
 * goes and its limits, against a real https server. The scenarios are of `specs/workflows/spec.md`.
 * Each range of addresses is in `address.test.ts`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  answer,
  answersSlowly,
  cutsInTheMiddle,
  HOST,
  neverAnswers,
  PUBLIC_ADDRESS,
  type Receiver,
  startReceiver,
} from './__fixtures__/receiver.js';
import { createSendRequest, RequestError, type SendRequest } from './send-request.js';

type Request = Parameters<SendRequest>[0];

const KIB = 1024;
const MIB = 1024 * KIB;
const PRIVATE_ADDRESS = '10.0.0.7';
const OTHER_HOST = 'other.example.com';

let receiver: Receiver;

beforeAll(async () => {
  receiver = await startReceiver();
});

afterAll(async () => {
  await receiver.close();
});

beforeEach(() => {
  receiver.reset();
});

const found = (...addresses: readonly string[]) =>
  addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));

/** The address alone, or with its family. */
const addressOf = (given: unknown) =>
  typeof given === 'string' ? given : (given as { readonly address: string }).address;

/** Sends to the receiver. `lookups` has what the name resolves to each time; the last one repeats. */
function sender(...lookups: readonly (readonly string[])[]) {
  const asked: string[] = [];
  const connectedTo: string[] = [];
  const send = createSendRequest({
    lookup: (host: string) => {
      const addresses = lookups[Math.min(asked.length, lookups.length - 1)] ?? [PUBLIC_ADDRESS];
      asked.push(host);
      return Promise.resolve(found(...addresses));
    },
    connection: (address: unknown) => {
      connectedTo.push(addressOf(address));
      return receiver.connection;
    },
  });
  return { send, asked, connectedTo };
}

const request = (changes: Partial<Request> = {}): Request => ({
  url: `https://${HOST}/`,
  host: HOST,
  method: 'POST',
  headers: {},
  body: '',
  timeoutMs: 10_000,
  signal: new AbortController().signal,
  ...changes,
});

async function refusalOf(sending: Promise<unknown>): Promise<RequestError> {
  const error: unknown = await sending.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(RequestError);
  return error as RequestError;
}

describe('what is sent', () => {
  it('has the method, the path, the headers and the body, and returns the answer', async () => {
    const { send, asked, connectedTo } = sender();
    receiver.answers((response) => {
      response.writeHead(201, { 'content-type': 'text/plain; charset=utf-8' });
      const bytes = Buffer.from('señal');
      // In the middle of a character.
      response.write(bytes.subarray(0, 3), () => {
        response.end(bytes.subarray(3));
      });
    });

    const result = await send(
      request({
        url: `https://${HOST}/deploy/api?dry=1`,
        method: 'PUT',
        headers: { 'x-team': 'platform' },
        body: '{"name":"señal"}',
      }),
    );

    expect(result).toEqual({
      status: 201,
      contentType: 'text/plain; charset=utf-8',
      text: 'señal',
    });
    expect(receiver.requests).toHaveLength(1);
    expect(receiver.requests[0]).toMatchObject({
      method: 'PUT',
      path: '/deploy/api?dry=1',
      headers: { host: HOST, 'x-team': 'platform' },
      body: '{"name":"señal"}',
      servername: HOST,
    });
    expect(asked).toEqual([HOST]);
    expect(connectedTo).toEqual([PUBLIC_ADDRESS]);
  });

  it.each([
    ['capital letters', 'Hooks.Example.com', 'https://Hooks.Example.com/'],
    ['the port 443', HOST, `https://${HOST}:443/`],
  ])('accepts a host that was written with %s', async (_name, host, url) => {
    expect(await sender().send(request({ host, url }))).toMatchObject({ status: 200 });
  });

  it('checks the certificate against the written host', async () => {
    const { send } = sender();

    const { reason } = await refusalOf(
      send(request({ host: OTHER_HOST, url: `https://${OTHER_HOST}/` })),
    );

    expect(reason).toBe('request_failed');
    expect(receiver.requests).toEqual([]);
  });

  it('refuses a certificate of an authority that is not known', async () => {
    const { host, port } = receiver.connection;
    const send = createSendRequest({
      lookup: () => Promise.resolve(found(PUBLIC_ADDRESS)),
      connection: () => ({ host, port }),
    });

    expect((await refusalOf(send(request()))).reason).toBe('request_failed');
    expect(receiver.requests).toEqual([]);
  });

  it('refuses a header that http does not accept', async () => {
    const headers = { 'x-team': 'platform\r\nx-other: 1' };

    expect((await refusalOf(sender().send(request({ headers })))).reason).toBe('request_invalid');
    expect(receiver.requests).toEqual([]);
  });
});

describe('A private address', () => {
  it.each([
    ['private', [PRIVATE_ADDRESS]],
    ['inside IPv6', [`::ffff:${PRIVATE_ADDRESS}`]],
    ['of the platform of Azure', ['168.63.129.16']],
    ['private beside a public one', [PUBLIC_ADDRESS, PRIVATE_ADDRESS]],
  ])('one that is %s: no connection opens', async (_name, addresses) => {
    const { send, connectedTo } = sender(addresses);

    expect((await refusalOf(send(request()))).reason).toBe('address_refused');

    expect(connectedTo).toEqual([]);
    expect(receiver.connections()).toBe(0);
  });

  it.each([PRIVATE_ADDRESS, `[::ffff:${PRIVATE_ADDRESS}]`, '168.63.129.16'])(
    'written as the host: %s',
    async (host) => {
      const { send, connectedTo } = sender();

      const { reason } = await refusalOf(send(request({ host, url: `https://${host}/` })));

      expect(reason).toBe('address_refused');
      expect(connectedTo).toEqual([]);
      expect(receiver.connections()).toBe(0);
    },
  );
});

describe('the address after the templates', () => {
  it.each([
    ['another host', `https://${OTHER_HOST}/`],
    ['a longer host', `https://${HOST}.example.org/`],
    ['http', `http://${HOST}/`],
    ['another port', `https://${HOST}:8443/`],
    ['a user', `https://someone@${HOST}/`],
    ['the host as a user', `https://${HOST}@${OTHER_HOST}/`],
    ['no address', 'not an address'],
  ])('is refused with %s', async (_name, url) => {
    const { send, asked, connectedTo } = sender();

    expect((await refusalOf(send(request({ url })))).reason).toBe('address_refused');

    expect(asked.filter((host) => host !== HOST)).toEqual([]);
    expect(connectedTo).toEqual([]);
    expect(receiver.connections()).toBe(0);
  });
});

it('A name that changes its address: the connection goes to the public one', async () => {
  const { send, asked, connectedTo } = sender([PUBLIC_ADDRESS], [PRIVATE_ADDRESS]);

  expect(await send(request())).toMatchObject({ status: 200 });

  expect(asked).toEqual([HOST]);
  expect(connectedTo).toEqual([PUBLIC_ADDRESS]);
  expect(receiver.requests).toHaveLength(1);
});

it('A redirect: it is an answer, and nothing is sent to the other address', async () => {
  const { send, asked } = sender();
  receiver.answers(answer(302, 'moved', { location: `https://${HOST}/other` }));

  expect(await send(request())).toMatchObject({ status: 302, text: 'moved' });

  expect(receiver.requests.map(({ path }) => path)).toEqual(['/']);
  expect(asked).toEqual([HOST]);
});

describe('Too slow or too large', () => {
  it.each([
    ['does not answer', neverAnswers],
    ['answers a byte at a time', answersSlowly],
  ])('a receiver that %s', async (_name, reply) => {
    receiver.answers(reply);

    const { reason } = await refusalOf(sender().send(request({ timeoutMs: 300 })));

    expect(reason).toBe('request_timeout');
    expect(receiver.requests).toHaveLength(1);
  });

  it('an answer of 256 KiB is read, and one of a byte more is not', async () => {
    const { send } = sender();
    const largest = 'a'.repeat(256 * KIB);
    receiver.answers(answer(200, largest));
    expect((await send(request())).text === largest).toBe(true);

    receiver.answers(answer(200, `${largest}a`));
    const refusal = await refusalOf(send(request()));
    expect(refusal).toMatchObject({ reason: 'response_too_large', status: 200 });
  });

  it('a large answer is not read to its end', async () => {
    const closed = new Promise<void>((resolve) => {
      receiver.answers((response) => {
        response.on('close', resolve);
        response.writeHead(200, { 'content-type': 'text/plain' });
        // It has no end: only the client can close.
        response.write('a'.repeat(257 * KIB));
      });
    });

    expect((await refusalOf(sender().send(request()))).reason).toBe('response_too_large');
    await closed;
  });

  it('a request over 1 MiB, in bytes, is not sent', async () => {
    const { send } = sender();
    const almost = 'a'.repeat(MIB - 64 * KIB);
    await send(request({ body: almost }));
    expect(receiver.requests[0]?.body.length).toBe(almost.length);

    for (const body of ['a'.repeat(MIB + 1), 'ñ'.repeat(MIB / 2 + 1)]) {
      expect((await refusalOf(send(request({ body })))).reason).toBe('request_too_large');
    }
    expect(receiver.requests).toHaveLength(1);
  });
});

describe('a request that does not end well', () => {
  it('an answer that is cut in the middle', async () => {
    receiver.answers(cutsInTheMiddle);

    expect((await refusalOf(sender().send(request()))).reason).toBe('request_failed');
  });

  it('a name that does not resolve', async () => {
    const send = createSendRequest({
      lookup: () => Promise.reject(new Error('getaddrinfo ENOTFOUND')),
      connection: () => receiver.connection,
    });

    expect((await refusalOf(send(request()))).reason).toBe('request_failed');
    expect(receiver.connections()).toBe(0);
  });

  it('one whose run was lost closes its connection', async () => {
    const lost = new AbortController();
    const closed = new Promise<void>((resolve) => {
      receiver.answers((response) => {
        response.on('close', resolve);
        lost.abort();
      });
    });

    await expect(sender().send(request({ signal: lost.signal }))).rejects.toBeInstanceOf(Error);
    await closed;
  });
});
