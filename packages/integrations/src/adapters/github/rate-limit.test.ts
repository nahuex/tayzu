/**
 * Unit tests for task 5.3 of openspec/changes/004-integrations-sdk-core (design D11), scenario
 * "The limits of GitHub". `sleep(ms, signal)` is injected: it moves the clock and never waits.
 */
import { describe, expect, it } from 'vitest';

import { MARKER, expectSourceError, rejection, useGithub } from './__fixtures__/harness.js';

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

describe('The limits of GitHub (5.3)', () => {
  it('waits for the reset below 10% of the limit, and continues', async () => {
    github.stub.setRateLimit(github.organization.id, {
      limit: 1000,
      remaining: 100,
      reset: inSeconds(600),
    });
    const reset = Date.now() + 600 * SECOND;
    const { waits } = github;
    const client = github.client();
    await client.get(id(), LIST); // 99 remain
    await expect(client.get(id(), LIST)).resolves.toBeDefined();

    expect(waits).toHaveLength(1);
    expectWait(waits[0], 600 * SECOND);
    expect(Date.now()).toBeGreaterThanOrEqual(reset - SECOND);
    expect(reads()).toBe(2);

    await client.get(id(), LIST); // the limit is whole again
    expect(waits).toHaveLength(1);
  });

  it('does not spend the reserve while it waits', async () => {
    github.stub.setRateLimit(github.organization.id, {
      limit: 1000,
      remaining: 100,
      reset: inSeconds(600),
    });
    const readsAtWait: number[] = [];
    const client = github.client({
      sleep: () => {
        readsAtWait.push(reads());
        return Promise.reject(new Error('stop here'));
      },
    });
    await client.get(id(), LIST).catch(() => undefined);
    await client.get(id(), LIST).catch(() => undefined);
    expect(readsAtWait.length).toBeGreaterThan(0);
    expect(new Set(readsAtWait)).toEqual(new Set([1]));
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

  it.each([403, 429] as const)(
    'waits for the reset when nothing remains and a %i has no retry-after',
    async (exhaustedStatus) => {
      github.stub.setRateLimit(github.organization.id, {
        limit: 1000,
        remaining: 0,
        reset: inSeconds(300),
        exhaustedStatus,
        retryAfter: null,
      });
      await expect(github.client().get(id(), LIST)).resolves.toBeDefined();
      expect(github.waits).toHaveLength(1);
      expectWait(github.waits[0], 300 * SECOND);
    },
  );

  it('waits a minute without both, longer each time, and gives up', async () => {
    github.fail({ path: LIST, failure: { kind: 'status', status: 429, message: MARKER } });
    expectSourceError(await rejection(github.client().get(id(), LIST)), 'source_rate_limited');
    const { waits } = github;
    expect(waits.length).toBeGreaterThan(1);
    expectWait(waits[0], MINUTE);
    for (const [index, ms] of waits.slice(1).entries()) {
      expect(ms).toBeGreaterThan(waits[index] ?? Infinity);
    }
  });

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
