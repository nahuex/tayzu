/**
 * Unit tests for tasks 5.2 and 5.3 of openspec/changes/archive/2026-12-26-004-integrations-sdk-core (design D2, D11):
 * the signature of the App, the token of an installation, the hosts, the limits of time and size, and
 * the retries. The rate limit is in `rate-limit.test.ts`.
 *
 * Assumed API of `./client.js`: `createGithubClient({ config, baseUrls?: { api, web }, limits?:
 * { timeoutMs, maxBytes }, now?, sleep?(ms, signal), fetch? })` with `get(installationId, path,
 * { signal }?): Promise<{ data, ... }>`, and `GITHUB_LIMITS` with the limits of the design.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startGithubStub, type GithubStub } from '../../__fixtures__/github-stub.js';
import {
  MARKER,
  advance,
  credentialsOf,
  expectSourceError,
  rejection,
  shown,
  useGithub,
} from './__fixtures__/harness.js';
import { GITHUB_LIMITS, createGithubClient } from './client.js';

const LIST = '/installation/repositories';
const MINUTE = 60_000;
/** The waits before the second and the third try of a `GET`. */
const RETRY_WAITS = [1000, 5000];

const github = useGithub();

/** Another host: nothing may ever arrive here. */
let other: GithubStub;
beforeAll(async () => {
  other = await startGithubStub();
});
afterAll(async () => {
  expect(other.requests).toEqual([]);
  await other.close();
});

const id = (): string => String(github.organization.id);

function names(data: unknown): string[] {
  return (data as { repositories: { name: string }[] }).repositories.map(({ name }) => name);
}

describe('the token of an installation (5.2)', () => {
  it('signs as the App, and reads as the installation', async () => {
    github.stub.addRepository(github.organization.account, { name: 'lighthouse' });
    const { data } = await github.client().get(id(), LIST);
    expect(names(data)).toEqual(['lighthouse']);
    expect(github.stub.requests.map(({ method, auth }) => [method, auth])).toEqual([
      ['POST', 'app'],
      ['GET', 'installation'],
    ]);
  });

  it('keeps the token until shortly before it expires', async () => {
    const client = github.client();
    await client.get(id(), LIST);
    advance(30 * MINUTE);
    await client.get(id(), LIST);
    expect(github.tokenRequests()).toBe(1);

    advance(30 * MINUTE - 10_000);
    await client.get(id(), LIST);
    expect(github.tokenRequests()).toBe(2);
  });

  it('never uses the token of another installation', async () => {
    const second = github.stub.addOrganization('second-example');
    github.stub.addRepository(github.organization.account, { name: 'mine' });
    github.stub.addRepository(second.account, { name: 'theirs' });
    const client = github.client();
    expect(names((await client.get(id(), LIST)).data)).toEqual(['mine']);
    expect(names((await client.get(String(second.id), LIST)).data)).toEqual(['theirs']);
    expect(names((await client.get(id(), LIST)).data)).toEqual(['mine']);
  });

  it('renews the token once when it is refused', async () => {
    const client = github.client();
    await client.get(id(), LIST);
    github.stub.revokeTokens();
    await expect(client.get(id(), LIST)).resolves.toBeDefined();
    expect(github.tokenRequests()).toBe(2);
  });

  it('gives up when the new token is refused too', async () => {
    github.fail({ path: LIST, failure: { kind: 'status', status: 401, message: MARKER } });
    expectSourceError(await rejection(github.client().get(id(), LIST)), 'source_unauthorized');
    expect(github.tokenRequests()).toBe(2);
    expect(github.stub.countRequests('GET', LIST)).toBe(2);
  });

  it.each(['removed', 'suspended'])(
    'is unauthorized, not gone, when the App is %s',
    async (how) => {
      if (how === 'removed') github.stub.removeInstallation(github.organization.id);
      else github.organization.suspended_at = '2026-01-01T00:00:00Z';
      // "Gone" would delete entities; the ones of a removed App stay.
      expectSourceError(await rejection(github.client().get(id(), LIST)), 'source_unauthorized');
    },
  );
});

describe('the errors (5.2)', () => {
  it.each([
    [403, 'source_unauthorized'],
    [404, 'source_gone'],
    [500, 'source_unavailable'],
    [503, 'source_unavailable'],
  ])('answers a %i with %s, and no text of GitHub', async (status, code) => {
    github.fail({ path: LIST, failure: { kind: 'status', status, message: MARKER } });
    expectSourceError(await rejection(github.client().get(id(), LIST)), code);
    expect(github.waits).toEqual(status >= 500 ? RETRY_WAITS : []);
    expect(github.stub.countRequests('GET', LIST)).toBe(status >= 500 ? 3 : 1);
  });

  it('says that the answer is not valid when it is not JSON', async () => {
    github.fail({ path: LIST, failure: { kind: 'broken-json' } });
    expectSourceError(await rejection(github.client().get(id(), LIST)), 'source_response_invalid');
    expect(github.stub.countRequests('GET', LIST)).toBe(1);
    expect(github.waits).toEqual([]);
  });

  it('hides the address when the connection fails', async () => {
    const refused = (): Promise<Response> =>
      Promise.reject(
        new TypeError('fetch failed', {
          cause: new Error(`connect ECONNREFUSED 127.0.0.1:443 ${MARKER}`),
        }),
      );
    const client = github.client({ fetch: refused });
    expectSourceError(await rejection(client.get(id(), LIST)), 'source_unavailable');
  });

  it('never shows a secret, in the client or in an error', async () => {
    const tokens: string[] = [];
    const client = github.client({
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (response.status === 201) {
          tokens.push(((await response.clone().json()) as { token: string }).token);
        }
        return response;
      },
    });
    await client.get(id(), LIST);
    github.fail({ path: LIST, failure: { kind: 'status', status: 500 } });
    const error = await rejection(client.get(id(), LIST));

    expect(tokens).toHaveLength(1);
    const { clientSecret, webhookSecret, privateKeyPem } = github.stub;
    const keyLine = privateKeyPem.split('\n')[2] ?? '';
    expect(keyLine.length).toBeGreaterThan(20);
    for (const secret of [...tokens, clientSecret, webhookSecret, keyLine]) {
      expect(shown(client)).not.toContain(secret);
      expect(shown(error)).not.toContain(secret);
    }
  });
});

describe('the hosts (5.2)', () => {
  /** Answers everything by itself, and keeps the addresses. */
  function recorder() {
    const urls: URL[] = [];
    const answer: typeof fetch = (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      urls.push(url);
      return Promise.resolve(
        url.pathname.endsWith('/access_tokens')
          ? Response.json(
              { token: 'invented', expires_at: new Date(Date.now() + 60 * MINUTE).toISOString() },
              { status: 201 },
            )
          : Response.json({ id: 1 }),
      );
    };
    return {
      urls,
      client: createGithubClient({ config: credentialsOf(github.stub), fetch: answer }),
    };
  }

  it('is https://api.github.com when nobody says another', async () => {
    const { urls, client } = recorder();
    await client.get('42', '/repositories/1');
    expect(urls.map((url) => url.href)).toEqual([
      'https://api.github.com/app/installations/42/access_tokens',
      'https://api.github.com/repositories/1',
    ]);
  });

  it.each([
    'https://evil.example/x',
    '//evil.example/x',
    '/\\evil.example/x',
    '@evil.example/x',
    '.evil.example/x',
  ])('never asks another host for the path %s', async (path) => {
    const { urls, client } = recorder();
    // A refusal, or the same text as a path of GitHub: both are safe.
    await client.get('42', path).catch(() => undefined);
    for (const url of urls) expect(url.origin).toBe('https://api.github.com');
  });

  it('follows the redirect of a renamed repository', async () => {
    const { stub, organization } = github;
    const repository = stub.addRepository(organization.account, { name: 'before' });
    stub.renameRepository(repository, 'after');
    const { data } = await github.client().get(id(), `/repos/${organization.account.login}/before`);
    expect(data).toMatchObject({ id: repository.id, name: 'after' });
  });

  it('refuses a second redirect', async () => {
    const { stub, organization } = github;
    const { id: last } = stub.addRepository(organization.account);
    const to = (path: string) => ({ kind: 'redirect', location: `${stub.url}${path}` }) as const;
    github.fail({ path: '/first', failure: to('/second') });
    github.fail({ path: '/second', failure: to(`/repositories/${String(last)}`) });
    expectSourceError(await rejection(github.client().get(id(), '/first')), [
      'source_response_invalid',
      'source_unavailable',
    ]);
    expect(stub.countRequests('GET', '/second')).toBe(1);
    expect(stub.countRequests('GET', `/repositories/${String(last)}`)).toBe(0);
  });

  it.each([301, 302, 307, 308])(
    'refuses a %i to another host, which gets nothing',
    async (status) => {
      const location = `${other.url}/repositories/1`;
      github.fail({ path: LIST, failure: { kind: 'redirect', location, status } });
      expectSourceError(await rejection(github.client().get(id(), LIST)), [
        'source_response_invalid',
        'source_unavailable',
      ]);
      expect(other.requests).toEqual([]);
    },
  );

  it.each(['the same host', 'another host'])(
    'refuses the redirect of a POST to %s',
    async (where) => {
      const base = where === 'another host' ? other.url : github.stub.url;
      github.fail({
        method: 'POST',
        path: /\/access_tokens$/,
        failure: { kind: 'redirect', location: `${base}/elsewhere`, status: 307 },
      });
      expectSourceError(await rejection(github.client().get(id(), LIST)), [
        'source_response_invalid',
        'source_unavailable',
      ]);
      expect(github.stub.requests.filter(({ path }) => path === '/elsewhere')).toEqual([]);
      expect(github.stub.countRequests('GET', LIST)).toBe(0);
      expect(other.requests).toEqual([]);
    },
  );
});

describe('the limits of time and size (5.2)', () => {
  it('has the limits of the design', () => {
    expect(GITHUB_LIMITS).toMatchObject({ timeoutMs: 15_000, maxBytes: 10 * 1024 * 1024 });
  });

  it.each(['slow', 'slow-body'] as const)('gives up on an answer that is %s', async (kind) => {
    const client = github.client({ limits: { ...GITHUB_LIMITS, timeoutMs: 250 } });
    await client.get(id(), LIST);
    github.stub.clearRequests();
    github.fail({ path: LIST, failure: { kind, delayMs: 600_000 } });
    expectSourceError(await rejection(client.get(id(), LIST)), 'source_unavailable');
    expect(github.stub.countRequests('GET', LIST)).toBe(3);
    expect(github.waits).toEqual(RETRY_WAITS);
  });

  it.each([true, false])('refuses one byte too many (size declared: %s)', async (declared) => {
    const maxBytes = 200_000;
    const client = github.client({ limits: { ...GITHUB_LIMITS, maxBytes } });
    const large = (bytes: number) => ({
      path: LIST,
      times: 1,
      failure: { kind: 'large', bytes, declared } as const,
    });
    github.fail(large(maxBytes));
    expect((await client.get(id(), LIST)).data).toHaveLength(maxBytes - 2);

    github.fail({ ...large(maxBytes + 1), times: 100 });
    expectSourceError(await rejection(client.get(id(), LIST)), 'source_response_invalid');
  });
});

describe('the retries (5.3)', () => {
  const BAD_GATEWAY = { kind: 'status', status: 502, message: MARKER } as const;
  const reads = (): number => github.stub.countRequests('GET', LIST);

  /** The real `fetch`, except that the first `times` requests of `method` lose the connection. */
  function losing(method: string, times: number) {
    const lost = { count: 0 };
    const request: typeof fetch = (input, init) => {
      if (init?.method !== method || lost.count === times) return fetch(input, init);
      lost.count += 1;
      return Promise.reject(new TypeError('fetch failed', { cause: new Error(MARKER) }));
    };
    return { lost, request };
  }

  it('reads again after a 502', async () => {
    github.stub.addRepository(github.organization.account, { name: 'lighthouse' });
    github.fail({ path: LIST, times: 1, failure: BAD_GATEWAY });
    expect(names((await github.client().get(id(), LIST)).data)).toEqual(['lighthouse']);
    expect(reads()).toBe(2);
    expect(github.waits).toEqual([1000]);
  });

  it('is unavailable after three requests when the 502 stays', async () => {
    github.fail({ path: LIST, failure: BAD_GATEWAY });
    expectSourceError(await rejection(github.client().get(id(), LIST)), 'source_unavailable');
    expect(reads()).toBe(3);
    expect(github.waits).toEqual(RETRY_WAITS);
  });

  it('reads the account of the installation again after a 502', async () => {
    const path = `/app/installations/${id()}`;
    github.fail({ method: 'GET', path, times: 1, failure: BAD_GATEWAY });
    const account = await github.client().account(id());
    expect(account.id).toBe(github.organization.account.id);
    expect(github.waits).toEqual([1000]);
  });

  it('reads again after an answer that is slow', async () => {
    const client = github.client({ limits: { ...GITHUB_LIMITS, timeoutMs: 250 } });
    await client.get(id(), LIST);
    github.stub.clearRequests();
    github.fail({ path: LIST, times: 1, failure: { kind: 'slow', delayMs: 600_000 } });
    await expect(client.get(id(), LIST)).resolves.toBeDefined();
    expect(reads()).toBe(2);
    expect(github.waits).toEqual([1000]);
  });

  it('reads again when the connection is lost, twice at most', async () => {
    const twice = losing('GET', 2);
    const client = github.client({ fetch: twice.request });
    await expect(client.get(id(), LIST)).resolves.toBeDefined();
    expect(github.waits).toEqual(RETRY_WAITS);

    github.waits.length = 0;
    const always = losing('GET', Infinity);
    const error = await rejection(github.client({ fetch: always.request }).get(id(), LIST));
    expectSourceError(error, 'source_unavailable');
    expect(always.lost.count).toBe(3);
    expect(github.waits).toEqual(RETRY_WAITS);
  });

  it('asks for a token only once when the answer is a 502', async () => {
    github.fail({ method: 'POST', path: /\/access_tokens$/, failure: BAD_GATEWAY });
    expectSourceError(await rejection(github.client().get(id(), LIST)), 'source_unavailable');
    expect(github.tokenRequests()).toBe(1);
    expect(reads()).toBe(0);
    expect(github.waits).toEqual([]);
  });

  it('asks for a token only once when the connection is lost', async () => {
    const { lost, request } = losing('POST', Infinity);
    const error = await rejection(github.client({ fetch: request }).get(id(), LIST));
    expectSourceError(error, 'source_unavailable');
    expect(lost.count).toBe(1);
    expect(github.waits).toEqual([]);
  });

  it('ends the wait when it is aborted', async () => {
    github.fail({ path: LIST, failure: BAD_GATEWAY });
    const controller = new AbortController();
    const waits: number[] = [];
    const client = github.client({
      sleep: (ms, signal) =>
        new Promise((_resolve, reject) => {
          waits.push(ms);
          signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
          setImmediate(() => {
            controller.abort();
          });
        }),
    });
    await rejection(client.get(id(), LIST, { signal: controller.signal }));
    expect(waits).toEqual([1000]);
    expect(reads()).toBe(1);
  });
});
