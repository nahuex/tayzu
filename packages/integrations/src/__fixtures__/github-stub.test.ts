/** The stub of GitHub (004 task 5.1): what the later tasks lean on. */
import { createHmac, createSign, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startGithubStub, type GithubStub, type StubPersonaName } from './github-stub.js';

type Json = Record<string, unknown>;

let stub: GithubStub;
beforeEach(async () => {
  stub = await startGithubStub({ callbackUrl: 'https://tayzu.example/callback' });
});
afterEach(async () => {
  await stub.close();
});

const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

function appJwt(claims: Json = {}, key: string = stub.privateKeyPem): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: stub.appId, iat: now - 60, exp: now + 540, ...claims };
  const text = `${part({ alg: 'RS256', typ: 'JWT' })}.${part(payload)}`;
  return `${text}.${createSign('RSA-SHA256').update(text).sign(key).toString('base64url')}`;
}

const get = (path: string, token: string): Promise<Response> =>
  fetch(path.startsWith('http') ? path : `${stub.url}${path}`, {
    headers: { authorization: `Bearer ${token}` },
    redirect: 'manual',
  });
const json = async <T = Json>(response: Response): Promise<T> => (await response.json()) as T;

const askToken = (id: number, jwt = appJwt()): Promise<Response> =>
  fetch(`${stub.url}/app/installations/${String(id)}/access_tokens`, {
    method: 'POST',
    headers: { authorization: `Bearer ${jwt}` },
  });
const installationToken = async (id = stub.organization.id): Promise<string> =>
  (await json<{ token: string }>(await askToken(id))).token;

const install = async (state = 'a-state'): Promise<URLSearchParams> => {
  const response = await fetch(
    `${stub.url}/apps/${stub.appSlug}/installations/new?state=${state}`,
    { redirect: 'manual' },
  );
  expect(response.status).toBe(302);
  const target = new URL(response.headers.get('location') ?? '');
  expect(target.origin + target.pathname).toBe('https://tayzu.example/callback');
  return target.searchParams;
};
const exchange = async (code: string | null): Promise<Record<string, string>> =>
  json(
    await fetch(`${stub.url}/login/oauth/access_token`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        client_id: stub.clientId,
        client_secret: stub.clientSecret,
        code,
      }),
    }),
  );
const signIn = async (persona: StubPersonaName): Promise<string> => {
  stub.setBrowser({ persona });
  return (await exchange((await install()).get('code')))['access_token'] ?? '';
};

const nextLink = (response: Response): string | undefined =>
  /<([^>]+)>; rel="next"/.exec(response.headers.get('link') ?? '')?.[1];

describe('GitHub stub: the App', () => {
  it('gives a token of an hour for a good signature', async () => {
    const response = await askToken(stub.organization.id);
    expect(response.status).toBe(201);
    const { expires_at } = await json<{ expires_at: string }>(response);
    const minutes = (Date.parse(expires_at) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(58);
    expect(minutes).toBeLessThanOrEqual(60);
  });

  it('refuses another key, another issuer, and an expiry that is past or over 10 minutes', async () => {
    const now = Math.floor(Date.now() / 1000);
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const pem = other.export({ type: 'pkcs1', format: 'pem' }).toString();
    const refused = [
      appJwt({}, pem),
      appJwt({ iss: '1' }),
      appJwt({ iat: now + 120 }),
      appJwt({ exp: now - 1 }),
      appJwt({ exp: now + 700 }),
      'not-a-jwt',
    ];
    for (const jwt of refused) {
      expect((await askToken(stub.organization.id, jwt)).status).toBe(401);
    }
  });

  it('answers a removed, a suspended and a less allowed installation as GitHub does', async () => {
    const { organization } = stub;
    const token = await installationToken();
    delete organization.permissions['members'];
    expect((await get(`/orgs/${organization.account.login}/teams`, token)).status).toBe(403);
    expect((await get('/installation/repositories', token)).status).toBe(200);

    organization.suspended_at = '2026-01-02T00:00:00Z';
    expect((await askToken(organization.id)).status).toBe(403);
    expect((await get('/installation/repositories', token)).status).toBe(403);

    stub.removeInstallation(organization.id);
    expect((await get('/installation/repositories', token)).status).toBe(401);
    expect((await get(`/app/installations/${String(organization.id)}`, appJwt())).status).toBe(404);
  });
});

describe('GitHub stub: reading', () => {
  it('pages 250 repositories with the next link, and never those of another account', async () => {
    const { account } = stub.organization;
    for (let i = 0; i < 250; i += 1) stub.addRepository(account);
    const foreign = stub.addRepository(stub.addOrganization('borealis-example').account);
    const token = await installationToken();

    const sizes: number[] = [];
    const names = new Set<unknown>();
    let next: string | undefined = '/installation/repositories?per_page=500';
    while (next !== undefined) {
      const response = await get(next, token);
      const body = await json<{ total_count: number; repositories: Json[] }>(response);
      expect(body.total_count).toBe(250);
      sizes.push(body.repositories.length);
      for (const repository of body.repositories) names.add(repository['full_name']);
      next = nextLink(response);
    }
    expect(sizes).toEqual([100, 100, 50]);
    expect(names.size).toBe(250);
    expect(stub.countRequests('GET', '/installation/repositories')).toBe(3);
    expect(stub.countRequests('GET', /repositories\?.*page=3/)).toBe(1);

    const path = `/repos/${foreign.owner.login}/${foreign.name}`;
    expect((await get(path, token)).status).toBe(404);
  });

  it('filters pull requests by state and gives the last updated first', async () => {
    const repository = stub.addRepository(stub.organization.account, { name: 'lighthouse' });
    stub.addPull(repository, { updated_at: '2026-01-01T00:00:00Z' });
    stub.addPull(repository, { updated_at: '2026-01-03T00:00:00Z', draft: true });
    stub.addPull(repository, {
      state: 'closed',
      updated_at: '2026-01-02T00:00:00Z',
      merged_at: '2026-01-02T00:00:00Z',
    });
    const token = await installationToken();
    const base = '/repos/aurora-example/lighthouse/pulls';
    const list = async (state: string): Promise<Json[]> =>
      json(await get(`${base}?state=${state}&sort=updated&direction=desc`, token));

    expect((await list('all')).map((pull) => pull['number'])).toEqual([2, 3, 1]);
    expect((await list('open')).map((pull) => pull['number'])).toEqual([2, 1]);
    expect(await json(await get(`${base}/3`, token))).toMatchObject({
      number: 3,
      state: 'closed',
      merged: true,
      closed_at: '2026-01-02T00:00:00Z',
      merged_at: '2026-01-02T00:00:00Z',
      user: { login: 'marco-example' },
      head: { ref: 'change-3' },
      base: { ref: 'main', repo: { full_name: 'aurora-example/lighthouse' } },
    });
    expect((await get(`${base}/4`, token)).status).toBe(404);

    const paged = await get(`${base}?state=all&per_page=2`, token);
    const second = await get(nextLink(paged) ?? '', token);
    expect(await json<Json[]>(second)).toHaveLength(1);
    expect(nextLink(second)).toBeUndefined();
  });

  it('redirects the old name of a repository to its id', async () => {
    const repository = stub.addRepository(stub.organization.account, { name: 'before' });
    stub.renameRepository(repository, 'after');
    const token = await installationToken();
    const response = await get('/repos/aurora-example/before', token);
    expect(response.status).toBe(301);
    const location = response.headers.get('location') ?? '';
    expect(location).toBe(`${stub.url}/repositories/${String(repository.id)}`);
    expect(await json(await get(location, token))).toMatchObject({ name: 'after' });
  });

  it('tells an organization from a personal account, which has no teams', async () => {
    const token = await installationToken(stub.personal.id);
    const { login } = stub.personal.account;
    expect(await json(await get(`/users/${login}`, token))).toMatchObject({ login, type: 'User' });
    const organization = await get(`/users/${stub.organization.account.login}`, token);
    expect(await json(organization)).toMatchObject({ type: 'Organization' });
    expect((await get('/users/nobody-example', token)).status).toBe(404);
    expect((await get(`/orgs/${login}/teams`, token)).status).toBe(404);
  });

  it('counts the members of a team only in the single team', async () => {
    const { account } = stub.organization;
    const team = stub.addTeam(account, { name: 'Night Watch', members_count: 7 });
    const token = await installationToken();
    const [listed] = await json<Json[]>(await get(`/orgs/${account.login}/teams`, token));
    expect(listed).toMatchObject({ id: team.id, name: 'Night Watch', slug: 'night-watch' });
    expect(listed).not.toHaveProperty('members_count');
    const path = `/organizations/${String(account.id)}/team/${String(team.id)}`;
    expect(await json(await get(path, token))).toMatchObject({
      slug: 'night-watch',
      members_count: 7,
    });
  });
});

describe('GitHub stub: the person who connects', () => {
  it('comes back with a code that works once, and records no secret', async () => {
    const back = await install('a-signed-state');
    expect(Object.fromEntries(back)).toMatchObject({
      installation_id: String(stub.organization.id),
      setup_action: 'install',
      state: 'a-signed-state',
    });
    const code = back.get('code') ?? '';
    const token = (await exchange(code))['access_token'] ?? '';
    expect(await json(await get('/user', token))).toMatchObject({ login: 'olivia-example' });
    expect((await exchange(code))['error']).toBe('bad_verification_code');

    const record = JSON.stringify(stub.requests);
    for (const secret of [code, token, 'a-signed-state', stub.clientSecret]) {
      expect(record).not.toContain(secret);
    }
    expect(stub.countRequests('POST', '/login/oauth/access_token')).toBe(2);
  });

  it.each([
    ['owner', 'organization', { state: 'active', role: 'admin' }],
    ['member', 'organization', { state: 'active', role: 'member' }],
    ['outsider', null, null],
    ['personalOwner', 'personal', null],
  ] as const)('knows what the %s reaches', async (persona, reached, membership) => {
    const token = await signIn(persona);
    const { installations } = await json<{ installations: Json[] }>(
      await get('/user/installations', token),
    );
    expect(installations.map((one) => one['id'])).toEqual(
      reached === null ? [] : [stub[reached].id],
    );
    const response = await get('/user/memberships/orgs/aurora-example', token);
    expect(response.status).toBe(membership === null ? 404 : 200);
    if (membership !== null) expect(await json(response)).toMatchObject(membership);
    if (persona === 'personalOwner') {
      const user = await json(await get('/user', token));
      expect(installations[0]).toMatchObject({ account: { id: user['id'], type: 'User' } });
    }
  });

  it('gives no installation to a person who may only request the App', async () => {
    stub.setBrowser({ persona: 'member', setupAction: 'request' });
    const back = await install();
    expect(back.get('setup_action')).toBe('request');
    expect(back.has('installation_id')).toBe(false);
  });
});

describe('GitHub stub: limits and failures', () => {
  it('counts down the limit of one installation, refuses, and starts again at the reset', async () => {
    const { id } = stub.organization;
    const token = await installationToken();
    stub.setRateLimit(id, { limit: 10, remaining: 1, exhaustedStatus: 429, retryAfter: 7 });
    const last = await get('/installation/repositories', token);
    expect(last.status).toBe(200);
    expect(last.headers.get('x-ratelimit-limit')).toBe('10');
    expect(last.headers.get('x-ratelimit-remaining')).toBe('0');
    expect(last.headers.get('x-ratelimit-used')).toBe('10');

    const refused = await get('/installation/repositories', token);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('7');
    expect(Number(refused.headers.get('x-ratelimit-reset'))).toBeGreaterThan(Date.now() / 1000);

    const other = await installationToken(stub.personal.id);
    expect((await get('/installation/repositories', other)).status).toBe(200);

    stub.setRateLimit(id, { reset: Math.floor(Date.now() / 1000) - 1 });
    expect((await get('/installation/repositories', token)).status).toBe(200);
  });

  it('fails on demand, for the route and the times that a test asks', async () => {
    const token = await installationToken();
    const path = '/installation/repositories';
    const ask = (): Promise<Response> => get(path, token);

    stub.fail({ path, times: 1, failure: { kind: 'status', status: 502 } });
    expect((await ask()).status).toBe(502);
    expect((await ask()).status).toBe(200);

    stub.fail({
      path,
      times: 1,
      failure: { kind: 'redirect', location: 'https://elsewhere.example/' },
    });
    const redirected = await ask();
    expect(redirected.status).toBe(302);
    expect(redirected.headers.get('location')).toBe('https://elsewhere.example/');

    stub.fail({ path, times: 1, failure: { kind: 'broken-json' } });
    await expect((await ask()).json()).rejects.toThrow(SyntaxError);

    for (const declared of [true, false]) {
      stub.fail({ path, times: 1, failure: { kind: 'large', bytes: 300_000, declared } });
      const large = await ask();
      expect(large.headers.get('content-length')).toBe(declared ? '300000' : null);
      expect(await json<string>(large)).toHaveLength(299_998);
    }

    const remove = stub.fail({ path: /page=2/, failure: { kind: 'status', status: 500 } });
    expect((await ask()).status).toBe(200);
    expect((await get(`${path}?page=2`, token)).status).toBe(500);
    remove();
    expect((await get(`${path}?page=2`, token)).status).toBe(200);
  });

  it('is slow before the headers or in the middle of the body, and still closes', async () => {
    const path = '/user';
    const ask = (): Promise<Response> =>
      fetch(`${stub.url}${path}`, { signal: AbortSignal.timeout(100) });
    stub.fail({ path, times: 1, failure: { kind: 'slow', delayMs: 60_000 } });
    await expect(ask()).rejects.toThrow(/timeout/i);
    stub.fail({ path, times: 1, failure: { kind: 'slow-body', delayMs: 60_000 } });
    const started = await ask();
    expect(started.status).toBe(200);
    await expect(started.text()).rejects.toThrow(/timeout/i);
  });

  it('holds a request until the rule is removed', async () => {
    const path = '/user';
    const release = stub.fail({ path, failure: { kind: 'held' } });
    await expect(fetch(`${stub.url}${path}`, { signal: AbortSignal.timeout(100) })).rejects.toThrow(
      /timeout/i,
    );
    const held = fetch(`${stub.url}${path}`);
    release();
    expect((await held).status).toBe(401);
  });
});

describe('GitHub stub: webhooks', () => {
  it('signs the exact body and points at the object of each event', () => {
    const { organization } = stub;
    const repository = stub.addRepository(organization.account, { name: 'lighthouse' });
    const pull = stub.addPull(repository);
    const team = stub.addTeam(organization.account);
    const cases = [
      [
        stub.pullRequestEvent('opened', repository, pull),
        { action: 'opened', number: pull.number, repository: { id: repository.id } },
      ],
      [
        stub.repositoryEvent('deleted', repository),
        { action: 'deleted', repository: { full_name: 'aurora-example/lighthouse' } },
      ],
      [
        stub.teamEvent('edited', team),
        { action: 'edited', team: { id: team.id }, organization: { id: organization.account.id } },
      ],
      [
        stub.installationEvent('suspend', organization),
        { action: 'suspend', installation: { account: { login: 'aurora-example' } } },
      ],
    ] as const;
    expect(cases.map(([event]) => event.event)).toEqual([
      'pull_request',
      'repository',
      'team',
      'installation',
    ]);
    for (const [event, shape] of cases) {
      const body = JSON.parse(event.body) as Json;
      expect(body).toMatchObject(shape);
      expect(body).toMatchObject({ installation: { id: organization.id } });
      const headers = stub.signWebhook(event.body, event.event, { deliveryId: 'delivery-1' });
      const digest = createHmac('sha256', stub.webhookSecret).update(event.body).digest('hex');
      expect(headers).toMatchObject({
        'x-github-event': event.event,
        'x-github-delivery': 'delivery-1',
        'x-hub-signature-256': `sha256=${digest}`,
      });
    }
  });
});

describe('GitHub stub: standalone', () => {
  it('runs on a given port behind a TLS proxy, with or without its path', async () => {
    const port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const address = probe.address();
        probe.close(() => {
          resolve(typeof address === 'object' && address !== null ? address.port : 0);
        });
      });
    });
    const proxied = await startGithubStub({ port, publicUrl: 'https://localhost:8444/github/' });
    try {
      expect(proxied.url).toBe('https://localhost:8444/github');
      expect(proxied.localUrl).toBe(`http://127.0.0.1:${String(port)}`);
      for (const prefix of ['', '/github']) {
        expect((await fetch(`${proxied.localUrl}${prefix}/user`)).status).toBe(401);
      }
      expect(proxied.countRequests('GET', '/user')).toBe(2);
    } finally {
      await proxied.close();
    }
    await expect(startGithubStub({ publicUrl: 'http://localhost' })).rejects.toThrow(/https/);
  });

  it('plays an App whose key and client somebody else made', async () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const given = await startGithubStub({ privateKeyPem: privateKey, clientId: 'given-client' });
    try {
      expect(given).toMatchObject({ privateKeyPem: privateKey, clientId: 'given-client' });
      const address = `${given.url}/app/installations/${String(given.organization.id)}`;
      expect((await get(address, appJwt({}, privateKey))).status).toBe(200);
      expect((await get(address, appJwt())).status).toBe(401);
    } finally {
      await given.close();
    }
  });
});
