/**
 * Task 8.1 of 004-integrations-sdk-core: `POST /v1/integrations/github/webhook` (design D6), with the
 * signed events of the stub of GitHub. It covers "The webhook is public and signed" of
 * `specs/auth-and-rbac/spec.md` and what `specs/integrations/spec.md` says of its answers. What the
 * worker does with a stored event is tested in `packages/integrations/src/sync`.
 *
 * The rows are read as the owner of the database, because no role of the API can read them.
 */
import {
  answerOf,
  openIntegrationsApp,
  ORIGIN,
  randomIp,
  telemetry,
  telemetryText,
  WEBHOOK_PATH,
  type Answer,
  type IntegrationsApp,
} from './__fixtures__/integrations-app.js';
import { harnessPools } from './__fixtures__/pools.js';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  StubEvent,
  StubInstallation,
  StubPull,
  StubRepository,
} from '../../../packages/integrations/src/__fixtures__/github-stub.js';

const MIB = 1024 * 1024;
/** Text of the source that nothing may keep. */
const MARKER = 'source-marker-51c8';
const WARN = 13;

type Headers = Readonly<Record<string, string>>;
interface Source {
  readonly installation: StubInstallation;
  readonly repository: StubRepository;
  readonly pull: StubPull;
}

/** An organization of GitHub whose every text has the marker. */
function sourceIn(api: IntegrationsApp): Source {
  const installation = api.organization();
  const { account } = installation;
  account.login = `${MARKER}-${account.login}`;
  const repository = api.stub.addRepository(account, { name: MARKER, description: MARKER });
  const pull = api.stub.addPull(repository, { title: MARKER, author: MARKER, headRef: MARKER });
  return { installation, repository, pull };
}

const pullEvent = (api: IntegrationsApp, { repository, pull }: Source): StubEvent =>
  api.stub.pullRequestEvent('opened', repository, pull);

async function post(
  api: IntegrationsApp,
  headers: Headers,
  payload: string | Readable,
): Promise<Answer> {
  return answerOf(
    await api.app.app.inject({
      method: 'POST',
      url: WEBHOOK_PATH,
      headers: { 'x-forwarded-for': randomIp(), ...headers },
      payload,
    }),
  );
}

/** As GitHub sends it, with `headers` instead of or beside its own. */
const deliver = (api: IntegrationsApp, { event, body }: StubEvent, headers: Headers = {}) =>
  post(api, { ...api.stub.signWebhook(body, event), ...headers }, body);

const without = (headers: Headers, removed: string): Headers =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => name !== removed));

/** The same without a signature. */
function deliverUnsigned(api: IntegrationsApp, { event, body }: StubEvent, headers: Headers = {}) {
  const unsigned = without(api.stub.signWebhook(body, event), 'x-hub-signature-256');
  return post(api, { ...unsigned, ...headers }, body);
}

/** Every value inside `value` that is not an object or a list. */
function leaves(value: unknown): unknown[] {
  if (typeof value !== 'object' || value === null) return [value];
  return Object.values(value).flatMap(leaves);
}

/** What a caller can tell of an answer, without what changes in each one. */
function visible({ status, body, headers }: Answer) {
  const changing = new Set(['date', 'content-security-policy']);
  const rest = Object.entries(headers).filter(([name]) => !changing.has(name));
  return { status, body, headers: Object.fromEntries(rest) };
}

describe('POST /v1/integrations/github/webhook (task 8.1, design D6)', () => {
  let api: IntegrationsApp;
  let source: Source;
  const rotated = randomBytes(20).toString('hex');

  beforeAll(async () => {
    // The limit of the other routes is smaller: this one has its own.
    api = await openIntegrationsApp({ bodyLimit: 64 * 1024 });
  }, 120_000);
  afterAll(async () => {
    await api.close();
  }, 60_000);
  beforeEach(async () => {
    source = sourceIn(api);
    await telemetry().reset();
  });

  const stored = () => api.eventsOf(source.installation);

  it('What an event keeps: its ids, its type and its action', async () => {
    const event = pullEvent(api, source);
    const deliveryId = randomUUID();
    const answer = await deliver(api, event, { 'x-github-delivery': deliveryId });
    expect(answer.status).toBe(202);
    expect(answer.body).not.toContain(MARKER);

    const rows = await stored();
    expect(rows).toMatchObject([
      {
        delivery_id: deliveryId,
        kind: 'github',
        external_id: String(source.installation.id),
        type: 'pull_request',
        action: 'opened',
        attempts: 0,
        processed_at: null,
      },
    ]);
    const ids = leaves(rows[0]?.['object']);
    expect(ids).toEqual(expect.arrayContaining([source.repository.id, source.pull.number]));
    for (const id of ids) expect(id).toSatisfy(Number.isSafeInteger);
    expect(JSON.stringify(rows)).not.toContain(MARKER);
  });

  describe('A signature that is not valid', () => {
    const hmac = (algorithm: string, secret: string, text: string) =>
      createHmac(algorithm, secret).update(text).digest('hex');

    it.each<[string, (body: string) => Headers]>([
      ['none', () => ({})],
      ['empty', () => ({ 'x-hub-signature-256': '' })],
      [
        'of another secret',
        (body) => ({ 'x-hub-signature-256': `sha256=${hmac('sha256', 'another', body)}` }),
      ],
      [
        'of another body',
        (body) => ({
          'x-hub-signature-256': `sha256=${hmac('sha256', api.stub.webhookSecret, `${body} `)}`,
        }),
      ],
      [
        'without its prefix',
        (body) => ({ 'x-hub-signature-256': hmac('sha256', api.stub.webhookSecret, body) }),
      ],
      [
        'cut',
        (body) => ({
          'x-hub-signature-256': `sha256=${hmac('sha256', api.stub.webhookSecret, body).slice(0, 62)}`,
        }),
      ],
      [
        'of the old header, with SHA-1',
        (body) => ({ 'x-hub-signature': `sha1=${hmac('sha1', api.stub.webhookSecret, body)}` }),
      ],
      ['that is not hexadecimal', () => ({ 'x-hub-signature-256': `sha256=${'z'.repeat(64)}` })],
    ])('%s: 401, and nothing is stored', async (_name, signature) => {
      const event = pullEvent(api, source);
      const answer = await deliverUnsigned(api, event, signature(event.body));
      expect(answer.status).toBe(401);
      expect(answer.body).not.toContain(MARKER);
      expect(await stored()).toEqual([]);
    });

    it('its body is not parsed: the answer is the same for one that is not JSON', async () => {
      const good = await deliverUnsigned(api, pullEvent(api, source));
      const broken = await deliverUnsigned(api, { event: 'pull_request', body: '{"broken": ' });
      expect(good.status).toBe(401);
      expect(visible(broken)).toEqual({ ...visible(good) });
    });
  });

  it('A session on the webhook: the cookie of an administrator is not a signature', async () => {
    const { cookie } = await api.newAdmin();
    const event = pullEvent(api, source);
    const asAdmin = { cookie, origin: ORIGIN, 'x-csrf-token': 'orpc' };
    const answer = await deliverUnsigned(api, event, asAdmin);
    expect(answer.status).toBe(401);
    expect(await stored()).toEqual([]);
  }, 60_000);

  it('does not look at the origin, the CSRF header or a credential of Tayzu', async () => {
    const answer = await deliver(api, pullEvent(api, source), {
      origin: 'https://another.example',
      cookie: 'better-auth.session_token=not-a-session',
      authorization: 'Bearer not-a-token',
    });
    expect(answer.status).toBe(202);
    expect(await stored()).toHaveLength(1);
  });

  it('The same delivery twice: 202 again, and it is stored once', async () => {
    const event = pullEvent(api, source);
    const delivery = { 'x-github-delivery': randomUUID() };
    const first = await deliver(api, event, delivery);
    const later = await Promise.all([1, 2, 3].map(() => deliver(api, event, delivery)));
    expect(first.status).toBe(202);
    for (const again of later) expect(visible(again)).toEqual(visible(first));
    expect(await stored()).toHaveLength(1);
  });

  it('An installation that nobody connected: the same 202', async () => {
    const { tenantId } = await api.newAdmin();
    await api.seedIntegration(tenantId, String(source.installation.id));
    const known = await deliver(api, pullEvent(api, source));
    const unknown = await deliver(api, pullEvent(api, sourceIn(api)));
    expect(known.status).toBe(202);
    expect(visible(unknown)).toEqual(visible(known));
    expect(await stored()).toHaveLength(1);
  }, 60_000);

  describe('the size of a body', () => {
    function eventOf(bytes: number): StubEvent {
      const build = (padding: string) =>
        api.stub.repositoryEvent('edited', source.repository, { padding });
      const event = build('a'.repeat(bytes - build('').body.length));
      expect(Buffer.byteLength(event.body)).toBe(bytes);
      return event;
    }

    it('1 MiB is accepted', async () => {
      expect((await deliver(api, eventOf(MIB))).status).toBe(202);
      expect(await stored()).toHaveLength(1);
    });

    it('one byte more is refused with 413, also when it does not say its size', async () => {
      const { event, body } = eventOf(MIB + 1);
      const headers = api.stub.signWebhook(body, event);
      const chunked = { ...headers, 'transfer-encoding': 'chunked' };
      expect((await post(api, headers, body)).status).toBe(413);
      expect((await post(api, chunked, Readable.from([Buffer.from(body)]))).status).toBe(413);
      expect(await stored()).toEqual([]);
    });
  });

  it.each(['not json', '', '{"broken": ', `{"text": "${MARKER}"`])(
    'a signed body that is not JSON is refused with 400: %j',
    async (body) => {
      const deliveryId = randomUUID();
      const headers = api.stub.signWebhook(body, 'pull_request', { deliveryId });
      const answer = await post(api, headers, body);
      expect(answer.status).toBe(400);
      expect(answer.body).not.toContain(MARKER);
      expect(await api.eventsWithDelivery(deliveryId)).toEqual([]);
    },
  );

  it.each(['null', '7', '[]', '{}', '{"installation": {"id": "x"}}'])(
    'a signed body that is not an event is not stored: %s',
    async (body) => {
      const deliveryId = randomUUID();
      const headers = api.stub.signWebhook(body, 'pull_request', { deliveryId });
      expect([202, 400]).toContain((await post(api, headers, body)).status);
      expect(await api.eventsWithDelivery(deliveryId)).toEqual([]);
    },
  );

  it.each(['application/x-www-form-urlencoded', 'text/plain'])(
    'another content type is refused with 415: %s',
    async (type) => {
      const answer = await deliver(api, pullEvent(api, source), { 'content-type': type });
      expect(answer.status).toBe(415);
      expect(await stored()).toEqual([]);
    },
  );

  it('the content type can have its charset', async () => {
    const type = { 'content-type': 'application/json; charset=utf-8' };
    expect((await deliver(api, pullEvent(api, source), type)).status).toBe(202);
    expect(await stored()).toHaveLength(1);
  });

  it('without a delivery id: 400', async () => {
    const { event, body } = pullEvent(api, source);
    const headers = without(api.stub.signWebhook(body, event), 'x-github-delivery');
    expect((await post(api, headers, body)).status).toBe(400);
    expect(await stored()).toEqual([]);
  });

  it.each(['', 'not-an-id', `${randomUUID()}0`, 'a'.repeat(5000)])(
    'with a delivery id that is not one: 400 (%#)',
    async (deliveryId) => {
      const delivery = { 'x-github-delivery': deliveryId };
      expect((await deliver(api, pullEvent(api, source), delivery)).status).toBe(400);
      expect(await stored()).toEqual([]);
    },
  );

  it.each(['push', 'ping', 'issues', 'constructor'])(
    'an event of a type that nobody reads is accepted and not stored: %s',
    async (event) => {
      const { body } = pullEvent(api, source);
      expect((await deliver(api, { event, body })).status).toBe(202);
      expect(await stored()).toEqual([]);
    },
  );

  it('no span, metric or log has anything of the body, the installation or the signature', async () => {
    const { event, body } = pullEvent(api, source);
    const headers = api.stub.signWebhook(body, event);
    expect((await post(api, headers, body)).status).toBe(202);
    expect((await deliverUnsigned(api, { event, body })).status).toBe(401);
    expect((await deliver(api, { event, body: `{"text": "${MARKER}"` })).status).toBe(400);

    const text = await telemetryText();
    const { installation, repository } = source;
    const secrets = [api.stub.webhookSecret, headers['x-hub-signature-256']?.slice(7) ?? ''];
    for (const hidden of [
      MARKER,
      String(installation.id),
      installation.account.login,
      `"${String(repository.id)}"`,
      ...secrets,
    ]) {
      expect(text).not.toContain(hidden);
    }

    // What the contract of the design declares is there.
    const { spanExporter, logExporter } = telemetry();
    const spans = spanExporter
      .getFinishedSpans()
      .filter(({ name }) => name === 'integrations.webhook');
    expect(spans.length).toBeGreaterThan(0);
    for (const { attributes } of spans) {
      const names = Object.keys(attributes).sort();
      expect(names).toEqual(['tayzu.integration.kind', 'tayzu.integration.outcome']);
      expect(attributes['tayzu.integration.kind']).toBe('github');
    }
    const rejected = logExporter
      .getFinishedLogRecords()
      .filter(({ eventName }) => eventName === 'integrations.webhook_rejected');
    expect(rejected.length).toBeGreaterThan(0);
    for (const { severityNumber } of rejected) expect(severityNumber).toBe(WARN);
  });

  it('a failed store answers 5xx, its span says failed, and the error text is nowhere', async () => {
    // A pool whose every query rejects with an error that holds the marker.
    const { appPool } = await harnessPools();
    const failing = new Proxy(appPool, {
      get(target, property) {
        if (property === 'query') return () => Promise.reject(new Error(MARKER));
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== 'function') return value;
        const method = value as (...args: unknown[]) => unknown;
        return method.bind(target) as unknown;
      },
    });
    const broken = await openIntegrationsApp({ appPool: failing });
    try {
      const one = sourceIn(broken);
      const { event, body } = pullEvent(broken, one);
      await telemetry().reset();

      const answered = await deliver(broken, { event, body });
      expect(answered.status).toBeGreaterThanOrEqual(500);
      expect(answered.status).toBeLessThan(600);
      expect(answered.body).not.toContain(MARKER);

      await telemetry().forceFlush();
      const spans = telemetry()
        .spanExporter.getFinishedSpans()
        .filter(({ name }) => name === 'integrations.webhook');
      expect(spans).toHaveLength(1);
      const [span] = spans;
      expect(span?.attributes).toEqual({
        'tayzu.integration.kind': 'github',
        'tayzu.integration.outcome': 'failed',
        'error.type': 'internal',
      });
      expect(await telemetryText()).not.toContain(MARKER);
    } finally {
      await broken.close();
    }
  }, 60_000);

  it('accepts the two secrets while they rotate', async () => {
    const two = await openIntegrationsApp({
      webhookSecrets: [rotated, 'the-previous-one-0123456'],
    });
    try {
      const one = sourceIn(two);
      const { event, body } = pullEvent(two, one);
      for (const secret of [rotated, 'the-previous-one-0123456']) {
        const headers = two.stub.signWebhook(body, event, { secret });
        expect((await post(two, headers, body)).status).toBe(202);
      }
      // The secret of the stub is not one of them.
      expect((await deliver(two, { event, body })).status).toBe(401);
      expect(await two.eventsOf(one.installation)).toHaveLength(2);
    } finally {
      await two.close();
    }
  }, 60_000);

  it('by default an installation has 300 events a minute, and an address 3,000 requests', async () => {
    const event = pullEvent(api, source);
    for (let sent = 0; sent < 300; sent += 1) {
      expect((await deliver(api, event)).status).toBe(202);
    }
    expect((await deliver(api, event)).status).toBe(429);

    const address = { 'x-forwarded-for': randomIp() };
    const ping: StubEvent = { event: 'ping', body: '{}' };
    for (let sent = 0; sent < 3000; sent += 1) {
      expect((await deliverUnsigned(api, ping, address)).status).toBe(401);
    }
    expect((await deliver(api, ping, address)).status).toBe(429);
  }, 120_000);
});

describe('the limits of the webhook (task 8.1, design D6)', () => {
  const WINDOW_MS = 60_000;
  let api: IntegrationsApp;

  beforeAll(async () => {
    api = await openIntegrationsApp({
      webhookRateLimits: {
        address: { max: 4, timeWindowMs: WINDOW_MS },
        installation: { max: 2, timeWindowMs: WINDOW_MS },
      },
    });
  }, 120_000);
  afterEach(() => {
    vi.useRealTimers();
  });
  afterAll(async () => {
    await api.close();
  }, 60_000);

  const statusOf = async (answer: Promise<Answer>) => (await answer).status;

  it('Too many events of one installation: the rest is 429, and the others are accepted', async () => {
    const [busy, other] = [sourceIn(api), sourceIn(api)];
    const event = pullEvent(api, busy);
    expect(await statusOf(deliver(api, event))).toBe(202);
    expect(await statusOf(deliver(api, event))).toBe(202);

    const refused = await deliver(api, event);
    expect(refused.status).toBe(429);
    expect(refused.body).not.toContain(MARKER);
    expect(await statusOf(deliver(api, pullEvent(api, other)))).toBe(202);
    expect(await api.eventsOf(busy.installation)).toHaveLength(2);
    expect(await api.eventsOf(other.installation)).toHaveLength(1);
  });

  it('only a signed event counts for its installation', async () => {
    const victim = sourceIn(api);
    const event = pullEvent(api, victim);
    for (let sent = 0; sent < 5; sent += 1) {
      expect(await statusOf(deliverUnsigned(api, event))).toBe(401);
    }
    expect(await statusOf(deliver(api, event))).toBe(202);
  });

  it('an address has its own limit, which a bad signature also uses', async () => {
    const event = pullEvent(api, sourceIn(api));
    const address = { 'x-forwarded-for': randomIp() };
    for (let sent = 0; sent < 4; sent += 1) {
      expect(await statusOf(deliverUnsigned(api, event, address))).toBe(401);
    }
    expect(await statusOf(deliver(api, event, address))).toBe(429);
    expect(await statusOf(deliverUnsigned(api, event, address))).toBe(429);
    expect(await statusOf(deliver(api, event))).toBe(202);
  });

  it('each answer has its outcome in the span, and each refusal its log (9.2)', async () => {
    const source = sourceIn(api);
    const event = pullEvent(api, source);
    const address = { 'x-forwarded-for': randomIp() };
    const ping: StubEvent = { event: 'ping', body: '{}' };
    for (let sent = 0; sent < 4; sent += 1) await deliver(api, ping, address);
    await telemetry().reset();

    const statuses = [
      await statusOf(deliver(api, event)),
      await statusOf(deliver(api, ping)),
      await statusOf(deliver(api, { ...event, body: '{' })),
      await statusOf(deliverUnsigned(api, event)),
      await statusOf(deliver(api, event)),
      // The limit of the installation, and that of the address.
      await statusOf(deliver(api, event)),
      await statusOf(deliver(api, ping, address)),
    ];
    expect(statuses).toEqual([202, 202, 400, 401, 202, 429, 429]);

    const { spanExporter, logExporter } = telemetry();
    const outcomes = spanExporter
      .getFinishedSpans()
      .filter(({ name }) => name === 'integrations.webhook')
      .map(({ attributes }) => attributes['tayzu.integration.outcome']);
    expect(outcomes).toEqual([
      'accepted',
      'ignored',
      'invalid',
      'unauthorized',
      'accepted',
      'rate_limited',
      'rate_limited',
    ]);
    const rejected = logExporter
      .getFinishedLogRecords()
      .filter(({ eventName }) => eventName === 'integrations.webhook_rejected');
    expect(
      rejected.map(({ attributes, body, severityNumber }) => [attributes, body, severityNumber]),
    ).toEqual(
      Array.from({ length: 4 }, () => [{ 'tayzu.integration.kind': 'github' }, undefined, WARN]),
    );
  });

  it('both start again after their time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const event = pullEvent(api, sourceIn(api));
    const address = { 'x-forwarded-for': randomIp() };
    const statuses = [];
    for (let sent = 0; sent < 5; sent += 1) {
      statuses.push(await statusOf(deliver(api, event, address)));
    }
    expect(statuses).toEqual([202, 202, 429, 429, 429]);
    vi.setSystemTime(Date.now() + WINDOW_MS + 1000);
    expect(await statusOf(deliver(api, event, address))).toBe(202);
  });
});
