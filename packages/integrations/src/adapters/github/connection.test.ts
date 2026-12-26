/**
 * Unit tests for tasks 7.1 and 7.2 of 004-integrations-sdk-core (design D2, D11): who may connect an
 * installation of GitHub, against the stub.
 *
 * `prove` answers what the integration stores, or `null` when GitHub does not confirm that the
 * person is an owner. When GitHub gives no usable answer it rejects with a `SourceError`, as the
 * client does. The service turns both into the same refusal.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { beforeEach, describe, expect, it } from 'vitest';

import type { StubInstallation, StubPersonaName } from '../../__fixtures__/github-stub.js';
import {
  configOf,
  expectSourceError,
  MARKER,
  rejection,
  shown,
  useGithub,
} from './__fixtures__/harness.js';
import { createGithubConnection } from './connection.js';

const EXCHANGE = '/login/oauth/access_token';
const STATE = 'a.signed+state/with=signs&more';
const USER_TOKEN = 'stub-user-';

type Options = Partial<Parameters<typeof createGithubConnection>[0]>;

const github = useGithub();

function connection(options: Options = {}) {
  const { stub } = github;
  return createGithubConnection({
    config: configOf(stub),
    baseUrls: { api: stub.url, web: stub.url },
    ...options,
  });
}

/** What the browser brings back after the person installs the App. */
async function comeBack(persona: StubPersonaName, installation = github.organization) {
  github.stub.setCallbackUrl('https://tayzu.example/callback');
  github.stub.setBrowser({ persona, installationId: installation.id });
  const response = await fetch(connection().installUrl(STATE), { redirect: 'manual' });
  return new URL(response.headers.get('location') ?? '').searchParams;
}

async function prove(
  persona: StubPersonaName,
  installation: StubInstallation = github.organization,
  options: Options = {},
) {
  const back = await comeBack(persona, installation);
  return connection(options).prove({
    code: back.get('code') ?? '',
    installationId: back.get('installation_id') ?? '',
    signal: new AbortController().signal,
  });
}

/** Lets `persona` see the organization of the test, with a membership when there is one. */
function reach(
  persona: StubPersonaName,
  membership?: { state: 'active' | 'pending'; role: 'admin' | 'member' },
): void {
  const one = github.stub.world.personas[persona];
  one.installationIds.push(github.organization.id);
  if (membership) one.memberships[github.organization.account.login] = membership;
}

const OWNER = { state: 'active', role: 'admin' } as const;

describe('the address where the App is installed', () => {
  it('is the App of the environment on github.com, and carries the state as it is', async () => {
    const url = new URL(
      createGithubConnection({ config: configOf(github.stub) }).installUrl(STATE),
    );
    expect(url.origin).toBe('https://github.com');
    expect(url.pathname).toBe(`/apps/${github.stub.appSlug}/installations/new`);
    expect([...url.searchParams]).toEqual([['state', STATE]]);

    expect((await comeBack('owner')).get('state')).toBe(STATE);
  });
});

describe('the proof of who connects (tasks 7.1 and 7.2)', () => {
  it('accepts an active owner of the organization', async () => {
    reach('owner', OWNER);
    const { id, account } = github.organization;
    expect(await prove('owner')).toEqual({ externalId: String(id), accountName: account.login });
  });

  it('accepts the person whose own account has the installation', async () => {
    const { personal } = github.stub;
    expect(await prove('personalOwner', personal)).toEqual({
      externalId: String(personal.id),
      accountName: personal.account.login,
    });
  });

  it('finds the installation on the last page of a long list', async () => {
    const { stub } = github;
    const { installationIds } = stub.world.personas.outsider;
    // Two whole pages of the largest size, and the one of the test after them.
    for (let count = 0; count < 200; count += 1) {
      installationIds.push(stub.addOrganization(`many-${String(count)}-example`).id);
    }
    const last = stub.addOrganization('last-example');
    installationIds.push(last.id);
    stub.world.personas.outsider.memberships['last-example'] = OWNER;

    expect(await prove('outsider', last)).toMatchObject({ externalId: String(last.id) });
    installationIds.length = 0;
  });

  it('refuses an installation that the person cannot reach, also for an owner by membership', async () => {
    github.stub.world.personas.outsider.memberships[github.organization.account.login] = OWNER;
    expect(await prove('outsider')).toBeNull();
  });

  it.each([
    ['an active member who is not an owner', { state: 'active', role: 'member' }],
    ['an owner who has not accepted', { state: 'pending', role: 'admin' }],
    ['a person who is not in the organization', undefined],
  ] as const)('refuses %s', async (_name, membership) => {
    reach('member', membership);
    expect(await prove('member')).toBeNull();
  });

  it('refuses an installation of the account of another person', async () => {
    const { personal, world } = github.stub;
    world.personas.member.installationIds.push(personal.id);
    // A membership with the name of that account proves nothing.
    world.personas.member.memberships[personal.account.login] = OWNER;
    expect(await prove('member', personal)).toBeNull();
  });

  it('refuses a code that was used, and one that never existed', async () => {
    reach('owner', OWNER);
    const input = {
      code: (await comeBack('owner')).get('code') ?? '',
      installationId: String(github.organization.id),
      signal: new AbortController().signal,
    };
    expect(await connection().prove(input)).not.toBeNull();
    expect(await connection().prove(input)).toBeNull();
    expect(await connection().prove({ ...input, code: 'never-existed' })).toBeNull();
  });

  it.each(['', '0', '../../orgs/other', '7001 or more'])(
    'refuses the installation id %j',
    async (installationId) => {
      reach('owner', OWNER);
      const code = (await comeBack('owner')).get('code') ?? '';
      const { signal } = new AbortController();
      expect(await connection().prove({ code, installationId, signal })).toBeNull();
    },
  );
});

describe('the requests of the proof (design D11)', () => {
  beforeEach(() => {
    reach('owner', OWNER);
  });

  it('go to GitHub only, with no secret in an address and no redirect followed', async () => {
    const requests: { url: URL; init: RequestInit | undefined }[] = [];
    const code = 'an-invented-code';
    const proof = createGithubConnection({
      config: configOf(github.stub),
      fetch: (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        requests.push({ url, init });
        // What the stub says, at the address of the real one.
        const answers: Record<string, unknown> = {
          [EXCHANGE]: { access_token: `${USER_TOKEN}invented`, token_type: 'bearer' },
          '/user': { id: 5, login: 'olivia-example', type: 'User' },
          '/user/installations': {
            total_count: 1,
            installations: [
              { id: 77, account: { id: 9, login: 'harbor-example', type: 'Organization' } },
            ],
          },
          '/user/memberships/orgs/harbor-example': OWNER,
        };
        return Promise.resolve(Response.json(answers[url.pathname]));
      },
    });
    const { signal } = new AbortController();

    expect(await proof.prove({ code, installationId: '77', signal })).toEqual({
      externalId: '77',
      accountName: 'harbor-example',
    });
    for (const { url, init } of requests) {
      expect(url.origin).toBe(
        url.pathname === EXCHANGE ? 'https://github.com' : 'https://api.github.com',
      );
      expect(init?.redirect).toBe('manual');
      for (const secret of [code, github.stub.clientSecret, USER_TOKEN]) {
        expect(url.href).not.toContain(secret);
      }
    }
    expect(requests.map(({ url }) => url.pathname)).toContain(EXCHANGE);
  });

  it('do not take the client secret to another address', async () => {
    let received = 0;
    const other = createServer((_request, response) => {
      received += 1;
      response.end('{}');
    });
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const location = `http://127.0.0.1:${String((other.address() as AddressInfo).port)}/`;
    github.fail({ path: EXCHANGE, failure: { kind: 'redirect', location, status: 307 } });

    expectSourceError(await rejection(prove('owner')), 'source_response_invalid', [location]);
    expect(received).toBe(0);
    await new Promise((resolve) => other.close(resolve));
  });

  it.each([
    ['the exchange', EXCHANGE],
    ['the list', '/user/installations'],
  ])('read no more than the limit of bytes in %s', async (_name, path) => {
    const limits = { timeoutMs: 5000, maxBytes: 50_000 };
    // Valid answers of the stub, and one of them with spaces up to `bytes`.
    const padTo = (bytes: number): typeof fetch => {
      return async (input, init) => {
        const response = await fetch(input, init);
        const { pathname } = new URL(input instanceof Request ? input.url : input);
        if (pathname !== path) return response;
        return new Response((await response.text()).padEnd(bytes), { status: response.status });
      };
    };
    const within = { limits, fetch: padTo(50_000) };
    expect(await prove('owner', github.organization, within)).not.toBeNull();
    const over = { limits, fetch: padTo(50_001) };
    const error = await rejection(prove('owner', github.organization, over));
    expectSourceError(error, 'source_response_invalid');
  });

  it.each(['slow', 'slow-body'] as const)('end at their limit of time (%s)', async (kind) => {
    github.fail({ path: EXCHANGE, failure: { kind, delayMs: 5000 } });
    const limits = { timeoutMs: 100, maxBytes: 50_000 };
    const started = performance.now();
    const error = await rejection(prove('owner', github.organization, { limits }));
    expectSourceError(error, 'source_unavailable');
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it('end with the signal of the caller, before the first one', async () => {
    const back = await comeBack('owner');
    github.stub.clearRequests();
    await rejection(
      connection().prove({
        code: back.get('code') ?? '',
        installationId: String(github.organization.id),
        signal: AbortSignal.abort(),
      }),
    );
    expect(github.stub.requests).toEqual([]);
  });
});

describe('what the proof shows', () => {
  it.each([
    ['a failure', { kind: 'status', status: 500, message: MARKER }, 'source_unavailable'],
    ['an answer that is not JSON', { kind: 'broken-json' }, 'source_response_invalid'],
  ] as const)('is only a code for %s of the exchange', async (_name, failure, code) => {
    reach('owner', OWNER);
    github.fail({ method: 'POST', path: EXCHANGE, failure });
    const { clientSecret } = github.stub;
    expectSourceError(await rejection(prove('owner')), code, [clientSecret, USER_TOKEN]);
  });

  it('is never the token, the code or a secret, in the connection, its answer or an error', async () => {
    reach('owner', OWNER);
    const one = connection();
    const { signal } = new AbortController();
    const installationId = String(github.organization.id);
    const code = (await comeBack('owner')).get('code') ?? '';
    const answer = await one.prove({ code, installationId, signal });

    const second = (await comeBack('owner')).get('code') ?? '';
    github.fail({ path: '/user/installations', failure: { kind: 'broken-json' } });
    const error = await rejection(one.prove({ code: second, installationId, signal }));

    const text = [one, answer, error].map(shown).join('\n');
    const { clientSecret, privateKeyPem } = github.stub;
    for (const secret of [USER_TOKEN, code, second, clientSecret, privateKeyPem]) {
      expect(text).not.toContain(secret);
    }
  });
});
