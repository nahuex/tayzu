/**
 * Integration tests for tasks 7.1 and 7.2 of 004-integrations-sdk-core (design D2, D9): an
 * administrator connects an organization of GitHub. They cover the scenarios of "An administrator
 * connects a GitHub organization" in `specs/integrations/spec.md`, against the stub of GitHub.
 *
 * A refusal is `INTEGRATION_CONNECTION_REFUSED` with nothing else, whatever its reason, and a
 * security event. The two codes of the integrations are in the table of `CatalogError`, because the
 * shared pipeline takes any other error for an internal one.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  answer,
  codeOf,
  expectOneEvent,
  openIntegrationWorld,
  person,
  withBlueprintCreation,
  type Back,
  type Caller,
  type IntegrationWorld,
} from './__fixtures__/integration-world.js';
import { CATALOG_ERROR_HTTP_STATUS, CatalogError, createBlueprintService } from '@tayzu/catalog';

import { authz } from '../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import {
  connect as connectPool,
  databaseUrl,
  endQuietly,
} from '../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import { GITHUB_DEFAULTS } from '../adapters/github/defaults.js';

const REFUSED = 'INTEGRATION_CONNECTION_REFUSED';
const DEFAULT_BLUEPRINTS = ['githubPullRequest', 'githubRepository', 'githubTeam'];

let world: IntegrationWorld;

beforeAll(async () => {
  world = await openIntegrationWorld();
  await world.prepare();
});
afterEach(async () => {
  await world.reset();
});
afterAll(async () => {
  await world.close();
});

const newAdmin = (): Caller => person(world.newTenant());

async function blueprintsOf(caller: Caller): Promise<string[]> {
  const { items } = await world.blueprints.list(caller, {});
  return items.map(({ identifier }) => identifier).sort();
}

/** Nothing was connected in the organization of `caller`. */
async function expectNothing({ tenantId }: Caller): Promise<void> {
  expect(await world.storedIntegrations(tenantId)).toEqual([]);
  expect(await world.storedRuns(tenantId)).toEqual([]);
}

describe('starting a connection (task 7.1)', () => {
  it('gives the address of GitHub with a new state, and calls nobody', async () => {
    const admin = newAdmin();
    const urls = [
      new URL((await world.integrations.startConnection(admin, {})).url),
      new URL((await world.integrations.startConnection(admin, {})).url),
    ];
    for (const { pathname } of urls) {
      expect(pathname).toBe(`/apps/${world.stub.appSlug}/installations/new`);
    }
    const [first, second] = urls.map(({ searchParams }) => searchParams.get('state'));
    expect(first).toBeTruthy();
    expect(second).not.toBe(first);
    expect(world.stub.requests).toEqual([]);
    await expectNothing(admin);
  });

  it('needs the session of the host', async () => {
    const { sessionId, ...withoutSession } = newAdmin();
    for (const context of [withoutSession, { ...withoutSession, sessionId: 7 }]) {
      expect(await codeOf(world.integrations.startConnection(context, {}))).toBe(REFUSED);
    }
    // One in the input is refused or ignored, and is never the session.
    expect(
      await codeOf(world.integrations.startConnection(withoutSession, { sessionId })),
    ).not.toBe('ok');
  });
});

describe('A state that is not theirs (task 7.1)', () => {
  /** Finishes with `change` applied, and checks the refusal, the event and that GitHub is not called. */
  async function expectRefusedState(change: {
    readonly caller?: (admin: Caller) => Caller;
    readonly back?: Partial<Back>;
    readonly now?: () => Date;
  }): Promise<void> {
    const admin = newAdmin();
    const installation = world.organization();
    const back = { ...(await world.authorize(admin, installation)), ...change.back };
    const caller = change.caller?.(admin) ?? admin;
    const service = change.now ? world.service({ now: change.now }) : world.integrations;
    world.stub.clearRequests();

    expect(await codeOf(service.finishConnection(caller, back))).toBe(REFUSED);
    expect(world.stub.requests).toEqual([]);
    expectOneEvent(await world.events('connection_refused'), caller, 'WARN');
    await expectNothing(admin);
    await expectNothing(caller);
  }

  const inSeconds = (seconds: number) => () => new Date(Date.now() + seconds * 1000);

  it.each(['', 'not-a-state', 'e30.e30'])('refuses %j', async (state) => {
    await expectRefusedState({ back: { state } });
  });

  it('refuses one that was altered', async () => {
    const { state } = await world.authorize(newAdmin(), world.organization());
    const first = state.startsWith('A') ? 'B' : 'A';
    await expectRefusedState({ back: { state: `${first}${state.slice(1)}` } });
  });

  it('refuses one that is older than 10 minutes, and accepts it before', async () => {
    await expectRefusedState({ now: inSeconds(601) });

    const admin = newAdmin();
    const back = await world.authorize(admin, world.organization());
    const service = world.service({ now: inSeconds(590) });
    expect(await codeOf(service.finishConnection(admin, back))).toBe('ok');
  });

  it.each([
    ['another session of the same person', (admin: Caller) => ({ ...admin, sessionId: 's-other' })],
    ['no session', (admin: Caller) => ({ ...admin, sessionId: undefined })],
    [
      'another person',
      (admin: Caller) => ({ ...admin, actor: { type: 'user' as const, id: 'u-other' } }),
    ],
    ['another organization', (admin: Caller) => ({ ...admin, tenantId: world.newTenant() })],
  ])('refuses one of %s', async (_name, caller) => {
    await expectRefusedState({ caller });
  });

  it('never takes the session from the input', async () => {
    const admin = newAdmin();
    const { sessionId } = admin;
    const back = await world.authorize(admin, world.organization());
    const other = { ...admin, sessionId: 's-other' };
    const input = { ...back, sessionId, session: sessionId };
    expect(await codeOf(world.integrations.finishConnection(other, input))).not.toBe('ok');
    await expectNothing(admin);
  });

  it('refuses one that a service with another key signed', async () => {
    const admin = newAdmin();
    const back = await world.authorize(admin, world.organization());
    const { deriveStateKey } = await import('./state.js');
    const service = world.service({ stateKey: deriveStateKey('another-invented-text') });
    expect(await codeOf(service.finishConnection(admin, back))).toBe(REFUSED);
  });
});

describe('finishing a connection (task 7.2)', () => {
  it('A first connection', async () => {
    const admin = newAdmin();
    const installation = world.organization();
    const connected = await world.connect(admin, installation);

    const { login } = installation.account;
    expect(connected).toMatchObject({
      kind: 'github',
      accountName: login,
      state: 'active',
      version: 1,
      mapping: GITHUB_DEFAULTS.mapping,
      lastRun: { state: 'queued', type: 'full', acceptDeletions: false },
    });
    expect(connected.title.length).toBeGreaterThanOrEqual(1);
    expect(connected.title.length).toBeLessThanOrEqual(80);
    expect(await world.integrations.get(admin, { integration: connected.id })).toEqual(connected);

    const by = { created_by_type: 'user', created_by_id: admin.actor.id };
    expect(await world.storedIntegrations(admin.tenantId)).toMatchObject([
      { id: connected.id, external_id: String(installation.id), account_name: login, ...by },
    ]);
    expect(await world.storedRuns(admin.tenantId)).toMatchObject([
      { state: 'queued', requested_by_type: 'user', requested_by_id: admin.actor.id },
    ]);

    // Created by the administrator who connects, as any other blueprint.
    expect(await blueprintsOf(admin)).toEqual(DEFAULT_BLUEPRINTS);
    for (const identifier of DEFAULT_BLUEPRINTS) {
      const { createdBy } = await world.blueprints.get(admin, { identifier });
      expect(createdBy).toEqual(admin.actor);
    }
    expectOneEvent(await world.events('connected'), admin, 'INFO');
    expect(await world.events('connection_refused')).toEqual([]);
  });

  it('calls GitHub with no connection of the database held', async () => {
    await world.connect(newAdmin(), world.organization());
    const { heldInGithub } = world.seen;
    expect(heldInGithub.length).toBeGreaterThanOrEqual(3);
    expect(new Set(heldInGithub)).toEqual(new Set([0]));
  });

  it('needs no second connection of the database at once', async () => {
    const pool = connectPool(databaseUrl()).$client;
    pool.options.max = 1;
    const service = world.service({ pool, blueprints: createBlueprintService({ pool, authz }) });
    const admin = newAdmin();
    const back = await world.authorize(admin, world.organization());
    expect(await codeOf(service.finishConnection(admin, back))).toBe('ok');
    await endQuietly(pool);
  });

  it('stores, shows and records no token, code, state or account', async () => {
    const admin = newAdmin();
    const installation = world.organization();
    const back = await world.authorize(admin, installation);
    const connected = await world.integrations.finishConnection(admin, back);
    // And one that is refused after the token was given.
    await world.connect(newAdmin(), world.organization(), 'member').catch(() => undefined);

    const { userTokens } = world.seen;
    expect(userTokens).toHaveLength(2);
    const secrets = [...userTokens, back.code, back.state, world.stub.clientSecret];
    const stored = JSON.stringify([
      connected,
      await world.storedIntegrations(admin.tenantId),
      await world.storedRuns(admin.tenantId),
    ]);
    const telemetry = await world.telemetry();
    for (const secret of secrets) {
      expect(stored).not.toContain(secret);
      expect(telemetry).not.toContain(secret);
    }
    for (const name of [installation.account.login, back.installationId, admin.sessionId ?? '']) {
      expect(telemetry).not.toContain(name);
    }
  });

  it('Blueprints that exist', async () => {
    const admin = newAdmin();
    const colleague = person(admin.tenantId);
    const changed = await world.blueprints.create(colleague, {
      identifier: 'githubRepository',
      title: { en: 'Our repositories' },
      schema: { properties: { tier: { type: 'string', title: { en: 'Tier' } } } },
    });
    await world.connect(admin, world.organization());

    expect(await world.blueprints.get(admin, { identifier: 'githubRepository' })).toEqual(changed);
    expect(await blueprintsOf(admin)).toEqual(DEFAULT_BLUEPRINTS);
  });

  it('leaves a blueprint that somebody creates at the same time', async () => {
    const admin = newAdmin();
    const colleague = person(admin.tenantId);
    const blueprints = withBlueprintCreation(world.blueprints, async (identifier) => {
      if (identifier !== 'githubTeam') return;
      const title = { en: 'Our teams' };
      await world.blueprints.create(colleague, { identifier, title, schema: { properties: {} } });
    });
    const back = await world.authorize(admin, world.organization());
    await world.service({ blueprints }).finishConnection(admin, back);

    const { title, createdBy } = await world.blueprints.get(admin, { identifier: 'githubTeam' });
    expect({ title, createdBy }).toEqual({
      title: { en: 'Our teams' },
      createdBy: colleague.actor,
    });
    expect(await world.storedIntegrations(admin.tenantId)).toHaveLength(1);
  });

  it('connects nothing when a blueprint fails, and a new try finishes it', async () => {
    const admin = newAdmin();
    const installation = world.organization();
    const blueprints = withBlueprintCreation(world.blueprints, (identifier) =>
      identifier === 'githubPullRequest'
        ? Promise.reject(new CatalogError('CATALOG_LIMIT_EXCEEDED', 'Too many blueprints'))
        : Promise.resolve(),
    );
    const back = await world.authorize(admin, installation);
    expect(await codeOf(world.service({ blueprints }).finishConnection(admin, back))).not.toBe(
      'ok',
    );
    await expectNothing(admin);
    expect(await world.events('connected')).toEqual([]);

    await world.connect(admin, installation);
    expect(await blueprintsOf(admin)).toEqual(DEFAULT_BLUEPRINTS);
    expect(await world.storedRuns(admin.tenantId)).toHaveLength(1);
  });

  it('An installation of somebody else', async () => {
    const admin = newAdmin();
    const theirs = world.organization();
    const back = await world.authorize(admin, world.organization());
    const edited = { ...back, installationId: String(theirs.id) };

    expect(await codeOf(world.integrations.finishConnection(admin, edited))).toBe(REFUSED);
    expectOneEvent(await world.events('connection_refused'), admin, 'WARN');
    await expectNothing(admin);
  });

  it('A member who is not an owner', async () => {
    const contractor = newAdmin();
    const installation = world.organization();
    expect(await codeOf(world.connect(contractor, installation, 'member'))).toBe(REFUSED);
    expectOneEvent(await world.events('connection_refused'), contractor, 'WARN');
    await expectNothing(contractor);

    expect(await codeOf(world.connect(newAdmin(), installation))).toBe('ok');
  });

  it('An installation already connected', async () => {
    const installation = world.organization();
    const first = newAdmin();
    await world.connect(first, installation);
    const before = await world.storedIntegrations(first.tenantId);
    await world.reset();

    const second = newAdmin();
    expect(await codeOf(world.connect(second, installation))).toBe(REFUSED);
    await expectNothing(second);
    expectOneEvent(await world.events('connection_refused'), second, 'WARN');

    // Nor again in its own organization.
    expect(await codeOf(world.connect(first, installation))).toBe(REFUSED);
    expect(await world.storedIntegrations(first.tenantId)).toEqual(before);
  });

  it('gives one installation to only one of two organizations at once', async () => {
    const installation = world.organization();
    const callers = [newAdmin(), newAdmin()] as const;
    const backs: Back[] = [];
    for (const caller of callers) backs.push(await world.authorize(caller, installation));
    const codes = await Promise.all(
      callers.map((caller, index) =>
        codeOf(world.integrations.finishConnection(caller, backs[index])),
      ),
    );
    expect(codes.sort()).toEqual([REFUSED, 'ok']);
  });

  it('gives the same answer for every reason to refuse, and none of them', async () => {
    const taken = world.organization();
    const holder = newAdmin();
    await world.connect(holder, taken);

    const refusals: Record<string, () => Promise<unknown>> = {
      'not an owner': () => world.connect(newAdmin(), world.organization(), 'member'),
      'not theirs': () => world.connect(newAdmin(), world.organization(), 'outsider'),
      'of another organization of Tayzu': async () => {
        world.stub.world.personas.owner.installationIds.push(taken.id);
        return world.connect(newAdmin(), taken);
      },
      'already here': () => world.connect(holder, taken),
      'a wrong state': async () => {
        const admin = newAdmin();
        const back = await world.authorize(admin, world.organization());
        return world.integrations.finishConnection(admin, { ...back, state: 'wrong' });
      },
      'a code that was used': async () => {
        const admin = newAdmin();
        const back = await world.authorize(admin, world.organization());
        await world.integrations.finishConnection(admin, back);
        return world.integrations.finishConnection(admin, back);
      },
      'GitHub that fails': async () => {
        const admin = newAdmin();
        const back = await world.authorize(admin, world.organization());
        const failure = { kind: 'status', status: 500 } as const;
        const path = '/login/oauth/access_token';
        const remove = world.stub.fail({ path, failure });
        try {
          return await world.integrations.finishConnection(admin, back);
        } finally {
          remove();
        }
      },
    };
    const answers: Record<string, unknown> = {};
    for (const [reason, refuse] of Object.entries(refusals)) {
      answers[reason] = await answer(refuse());
    }
    const one = answers['a wrong state'];
    expect(one).toMatchObject({ code: REFUSED });
    for (const [reason, given] of Object.entries(answers)) expect(given, reason).toEqual(one);
    expect(await world.events('connection_refused')).toHaveLength(Object.keys(refusals).length);
    // A refusal is not a failure of Tayzu.
    expect(await world.telemetry()).not.toContain('internal_error');
  });

  it.each([
    ['no installation, as when the person may only request the App', { installationId: undefined }],
    ['an installation that is not text', { installationId: { id: 7 } }],
    ['a code that is not text', { code: 7 }],
    ['a state that is not text', { state: ['a'] }],
  ])('refuses %s, and does not call GitHub', async (_name, wrong) => {
    const admin = newAdmin();
    const back = await world.authorize(admin, world.organization());
    world.stub.clearRequests();
    const code = await codeOf(world.integrations.finishConnection(admin, { ...back, ...wrong }));
    expect([REFUSED, 'CATALOG_VALIDATION_FAILED']).toContain(code);
    expect(world.stub.requests).toEqual([]);
    await expectNothing(admin);
  });
});

describe('the limit of integrations of a tenant (design D9)', () => {
  it('is 10, also for two connections at once', async () => {
    const admin = newAdmin();
    for (let count = 0; count < 9; count += 1) await world.seedIntegration(admin.tenantId);
    // Each one with its organization: the browser of the stub has one person at a time.
    const backs = [
      await world.authorize(admin, world.organization()),
      await world.authorize(admin, world.organization()),
    ];
    // The owner reaches both.
    const ids = backs.map(({ installationId }) => Number(installationId));
    world.stub.world.personas.owner.installationIds = ids;

    const codes = await Promise.all(
      backs.map((back) => codeOf(world.integrations.finishConnection(admin, back))),
    );
    expect(codes.sort()).toEqual(['CATALOG_LIMIT_EXCEEDED', 'ok']);
    expect(await world.storedIntegrations(admin.tenantId)).toHaveLength(10);

    expect(await codeOf(world.connect(admin, world.organization()))).toBe('CATALOG_LIMIT_EXCEEDED');
    expect(await world.storedIntegrations(admin.tenantId)).toHaveLength(10);
    expect(await codeOf(world.connect(newAdmin(), world.organization()))).toBe('ok');
  });
});

describe('Without the App', () => {
  it('GitHub is not available, and everything else works', async () => {
    const admin = newAdmin();
    const { withoutGithub } = world;
    const integration = await world.seedIntegration(admin.tenantId);

    const { sources, items } = await withoutGithub.list(admin, {});
    expect(sources).toEqual([{ kind: 'github', available: false }]);
    expect(items.map(({ id }) => id)).toEqual([integration]);
    expect((await world.integrations.list(admin, {})).sources).toEqual([
      { kind: 'github', available: true },
    ]);

    const back = await world.authorize(admin, world.organization());
    const unavailable = 'INTEGRATION_NOT_AVAILABLE';
    expect(await codeOf(withoutGithub.startConnection(admin, {}))).toBe(unavailable);
    expect(await codeOf(withoutGithub.finishConnection(admin, back))).toBe(unavailable);
    const { mapping } = GITHUB_DEFAULTS;
    const change = { integration, mapping, expectedVersion: 1 };
    expect(await codeOf(withoutGithub.updateMapping(admin, change))).toBe('ok');
    expect(await codeOf(withoutGithub.disconnect(admin, { integration }))).toBe('ok');
  });

  it('both codes have their HTTP status in the table of the API', () => {
    expect(CATALOG_ERROR_HTTP_STATUS).toMatchObject({
      INTEGRATION_CONNECTION_REFUSED: 403,
      INTEGRATION_NOT_AVAILABLE: 409,
    });
  });
});
