/**
 * Unit tests for task 5.3 of openspec/changes/archive/2026-12-26-004-integrations-sdk-core (design D11), scenario
 * "The limits of GitHub". `sleep(ms, signal)` is injected: it moves the clock and never waits.
 *
 * A request waits in place up to 65 seconds in all. Past that it rejects with a `SourceError` whose
 * `retryAt` (epoch milliseconds) says when to come back (Q15).
 */
import { describe, expect, it } from 'vitest';

import {
  MARKER,
  advance,
  expectSourceError,
  rejection,
  useGithub,
} from './__fixtures__/harness.js';

const LIST = '/installation/repositories';
const SECOND = 1000;
const MINUTE = 60 * SECOND;

const github = useGithub();
const id = (): string => String(github.organization.id);
const inSeconds = (seconds: number): number => Math.floor(Date.now() / 1000) + seconds;
const reads = (): number => github.stub.countRequests('GET', LIST);

/** Not before the time that GitHub gives, and not long after it. */
function expectWait(ms: number | undefined, expected: number): void {
  expect(ms).toBeGreaterThanOrEqual(expected - SECOND);
  expect(ms).toBeLessThanOrEqual(expected + 10 * SECOND);
}

/** A refusal that says when to come back. `ms` is from now, the time of the test. */
function expectRetryIn(error: unknown, ms: number): number {
  expectSourceError(error, 'source_rate_limited');
  const { retryAt } = error as { retryAt?: number };
  expect(retryAt).toBeTypeOf('number');
  expectWait((retryAt ?? NaN) - Date.now(), ms);
  return retryAt ?? NaN;
}

/** The reserve is reached after one request. */
const nearlyExhausted = (seconds: number): void => {
  github.stub.setRateLimit(github.organization.id, {
    limit: 1000,
    remaining: 100,
    reset: inSeconds(seconds),
  });
};

const refuse = (headers: Record<string, string>, { status = 429, times = 100 } = {}): void => {
  github.fail({ path: LIST, times, failure: { kind: 'status', status, headers } });
};

describe('The limits of GitHub (5.3)', () => {
  it('stops at 10% of the limit without waiting, and continues after the reset', async () => {
    nearlyExhausted(600);
    const client = github.client();
    await client.get(id(), LIST); // 99 remain

    const retryAt = expectRetryIn(await rejection(client.get(id(), LIST)), 600 * SECOND);

    expect(github.waits).toEqual([]);
    expect(reads()).toBe(1);

    advance(retryAt - Date.now() + 1);
    await expect(client.get(id(), LIST)).resolves.toBeDefined();
    expect(reads()).toBe(2);
    expect(github.waits).toEqual([]);
  });

  it('waits in place for a reset that is near', async () => {
    nearlyExhausted(30);
    const client = github.client();
    await client.get(id(), LIST);

    await expect(client.get(id(), LIST)).resolves.toBeDefined();

    expect(github.waits).toHaveLength(1);
    expectWait(github.waits[0], 30 * SECOND);
    expect(reads()).toBe(2);
  });

  it('does not wait above the reserve, or for the limit of another installation', async () => {
    const second = github.stub.addOrganization('calm-example');
    const reset = inSeconds(600);
    github.stub.setRateLimit(github.organization.id, { limit: 1000, remaining: 100, reset });
    github.stub.setRateLimit(second.id, { limit: 1000, remaining: 500, reset });
    const client = github.client();
    await client.get(String(second.id), LIST);
    await client.get(id(), LIST);
    const before = github.waits.length;
    await client.get(String(second.id), LIST);
    expect(github.waits).toHaveLength(before);
  });

  it.each([403, 429])(
    'waits for retry-after when a %i has it, before the reset',
    async (status) => {
      github.fail({
        path: LIST,
        times: 1,
        failure: {
          kind: 'status',
          status,
          headers: {
            'retry-after': '7',
            'x-ratelimit-limit': '1000',
            'x-ratelimit-remaining': '500',
            'x-ratelimit-reset': String(inSeconds(3000)),
          },
        },
      });
      await expect(github.client().get(id(), LIST)).resolves.toBeDefined();
      expect(github.waits).toHaveLength(1);
      expectWait(github.waits[0], 7 * SECOND);
    },
  );

  it('waits once for a retry-after of a minute', async () => {
    refuse({ 'retry-after': '60' }, { times: 1 });

    await expect(github.client().get(id(), LIST)).resolves.toBeDefined();

    expect(github.waits).toHaveLength(1);
    expectWait(github.waits[0], MINUTE);
  });

  it('does not wait for a second minute', async () => {
    refuse({ 'retry-after': '60' });

    expectRetryIn(await rejection(github.client().get(id(), LIST)), MINUTE);

    expect(github.waits).toHaveLength(1);
    expect(reads()).toBe(2);
  });

  it('counts all the waits of a request together', async () => {
    refuse({ 'retry-after': '40' });

    expectRetryIn(await rejection(github.client().get(id(), LIST)), 40 * SECOND);

    expect(github.waits).toHaveLength(1);
  });

  it('waits a minute when a refusal says no time, and only once', async () => {
    github.fail({ path: LIST, failure: { kind: 'status', status: 429, message: MARKER } });

    const error = await rejection(github.client().get(id(), LIST));

    expectSourceError(error, 'source_rate_limited');
    const { retryAt } = error as { retryAt?: number };
    expect(retryAt).toBeGreaterThanOrEqual(Date.now() + MINUTE);
    expect(retryAt).toBeLessThanOrEqual(Date.now() + 65 * MINUTE);
    expect(github.waits).toHaveLength(1);
    expectWait(github.waits[0], MINUTE);
  });

  it.each([403, 429])('does not wait for a long retry-after of a %i', async (status) => {
    refuse({ 'retry-after': '600' }, { status });

    expectRetryIn(await rejection(github.client().get(id(), LIST)), 600 * SECOND);

    expect(github.waits).toEqual([]);
    expect(reads()).toBe(1);
  });

  it.each([403, 429] as const)(
    'does not wait for a reset that is far, when nothing remains and a %i has no retry-after',
    async (exhaustedStatus) => {
      github.stub.setRateLimit(github.organization.id, {
        limit: 1000,
        remaining: 0,
        reset: inSeconds(300),
        exhaustedStatus,
        retryAfter: null,
      });

      expectRetryIn(await rejection(github.client().get(id(), LIST)), 300 * SECOND);

      expect(github.waits).toEqual([]);
      expect(reads()).toBe(1);
    },
  );

  it('never says a time after 65 minutes', async () => {
    refuse({ 'retry-after': '99999999' });

    const error = await rejection(github.client().get(id(), LIST));

    expectSourceError(error, 'source_rate_limited');
    expect((error as { retryAt?: number }).retryAt).toBe(Date.now() + 65 * MINUTE);
    expect(github.waits).toEqual([]);
  });

  it('does not wait when it is the token that is refused', async () => {
    const path = `/app/installations/${id()}/access_tokens`;
    const failure = { kind: 'status', status: 429, headers: { 'retry-after': '600' } } as const;
    github.fail({ method: 'POST', path, failure });
    const client = github.client();

    const retryAt = expectRetryIn(await rejection(client.get(id(), LIST)), 600 * SECOND);
    expect(await rejection(client.get(id(), LIST))).toMatchObject({ retryAt });

    expect(github.waits).toEqual([]);
    expect(github.tokenRequests()).toBe(1);
    expect(reads()).toBe(0);
  });

  it('does not wait when it is the account that is refused', async () => {
    const path = `/app/installations/${id()}`;
    const failure = { kind: 'status', status: 429, headers: { 'retry-after': '600' } } as const;
    github.fail({ method: 'GET', path, failure });

    expectRetryIn(await rejection(github.client().account(id())), 600 * SECOND);

    expect(github.waits).toEqual([]);
  });

  it.each(['the reserve', 'a refusal'])(
    'asks nothing more for that installation until its time, after %s',
    async (why) => {
      const second = String(github.stub.addOrganization(`calm-${id()}-example`).id);
      const client = github.client();
      if (why === 'the reserve') {
        nearlyExhausted(600);
        await client.get(id(), LIST);
      } else {
        refuse({ 'retry-after': '600' }, { times: 1 });
      }
      const retryAt = expectRetryIn(await rejection(client.get(id(), LIST)), 600 * SECOND);
      github.stub.clearRequests();

      for (const path of [LIST, '/repositories/1']) {
        const error = await rejection(client.get(id(), path));
        expectSourceError(error, 'source_rate_limited');
        expect(error).toMatchObject({ retryAt });
        advance(4 * MINUTE);
      }
      expect(github.stub.requests).toEqual([]);

      await expect(client.get(second, LIST)).resolves.toBeDefined();
      expect(reads()).toBe(1);

      advance(retryAt - Date.now() + 1);
      await expect(client.get(id(), LIST)).resolves.toBeDefined();
      expect(reads()).toBe(2);
      expect(github.waits).toEqual([]);
    },
  );

  it('does not wait for a 403 that is not about the limit', async () => {
    delete github.organization.permissions['metadata'];
    expectSourceError(await rejection(github.client().get(id(), LIST)), 'source_unauthorized');
    expect(github.waits).toEqual([]);
    expect(reads()).toBe(1);
  });

  it('ends the wait when it is aborted', async () => {
    github.fail({ path: LIST, failure: { kind: 'status', status: 429 } });
    const controller = new AbortController();
    const client = github.client({
      sleep: (_ms, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
          setImmediate(() => {
            controller.abort();
          });
        }),
    });
    await rejection(client.get(id(), LIST, { signal: controller.signal }));
    expect(controller.signal.aborted).toBe(true);
    expect(reads()).toBe(1);
  });
});
