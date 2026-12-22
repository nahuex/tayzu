import { readFile } from 'node:fs/promises';

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Load-bearing import order: the telemetry harness registers before `@tayzu/auth` loads.
import { registration, type TelemetryTestHarness } from './__fixtures__/link-telemetry.js';
import { loadConfig } from './config.js';
// The module under test. Does not exist yet.
import { createEmailSender } from './email-sender.js';

/**
 * `043` task 6.5 (design D5, Q67, Q96): which `EmailSender` the configuration
 * wires. The test configuration selects the recording fake; the DAST
 * configuration (`EMAIL_PROVIDER=none`, no `NODE_ENV`) selects the non-sending
 * sender, which keeps nothing.
 *
 * Production symbol expected: `createEmailSender(config: Config): EmailSender`
 * in `apps/api/src/email-sender.ts`. With `config.emailProvider` undefined (test
 * only) it returns the recording fake of `@tayzu/auth` (it exposes `sent`); with
 * `'none'` it returns the non-sending sender (it exposes no `sent`). The `smtp`
 * branch is covered by 6.4 and 6.5b.
 */

// 050 task 3.3: the messages the SMTP adapter stub was asked to send.
const smtpCalls = vi.hoisted(() => [] as { readonly to: string }[]);
// 050 task 3.3: the options each SMTP adapter was built with, so a test sees every key passed.
const adapterOptions = vi.hoisted(() => [] as Record<string, unknown>[]);
// 050 task 3.3: what `parseSmtpEmailConfig` received and returned, in order.
const parsedConfigs = vi.hoisted(
  () => [] as { readonly input: Record<string, unknown>; readonly output: unknown }[],
);

// Only the provider's sender is replaced by a recording stub, so nothing leaves the process;
// `parseSmtpEmailConfig` is the real export (task 3.9), wrapped to record its input and output,
// and the allowlist wrapper and everything else stay the real `@tayzu/auth` exports.
vi.mock('@tayzu/auth', async (importOriginal) => {
  const original = await importOriginal<typeof import('@tayzu/auth')>();
  return {
    ...original,
    parseSmtpEmailConfig: (input: Readonly<Record<string, string | undefined>>) => {
      // Task 3.9 adds this export; until then the call fails, which is this suite's red reason.
      const output: unknown = original.parseSmtpEmailConfig(input);
      parsedConfigs.push({ input, output });
      return output;
    },
    createSmtpEmailSender: (options: Record<string, unknown>) => {
      adapterOptions.push(options);
      return {
        send: (to: string) => {
          smtpCalls.push({ to });
          return Promise.resolve();
        },
      };
    },
  };
});

const RECIPIENT = 'marker-recipient@example.com';
/** 050 D3: a valid relay configuration; no connection is ever opened (the adapter is stubbed). */
const SMTP_ENV = {
  SMTP_HOST: 'relay.mail-test.example',
  SMTP_PORT: '587',
  SMTP_USERNAME: 'relay-user-3c3',
  SMTP_PASSWORD: 'relay-password-3c3',
} as const;
const TEMPLATE = {
  kind: 'InvitationEmail',
  link: 'https://app.example.test/accept-invitation#invitation=abc&token=def',
  expiryText: '48 hours',
} as const;

function env(overrides: Record<string, string | undefined>): Record<string, string | undefined> {
  return {
    DATABASE_URL: 'postgres://tayzu_app:pw@db.invalid:5432/tayzu?sslmode=verify-full',
    AUTH_DATABASE_URL: 'postgres://tayzu_auth:pw@db.invalid:5432/tayzu?sslmode=verify-full',
    BETTER_AUTH_SECRETS: '1:email-sender-test-only-secret-0123456789-abcdef',
    CERBOS_ADDRESS: 'localhost:3593',
    ALLOWED_ORIGINS: 'https://app.tayzu.test',
    INVITATION_LINK_BASE_URL: 'https://app.tayzu.test',
    PASSWORD_RESET_LINK_BASE_URL: 'https://app.tayzu.test',
    // 048 D3: the origin of BETTER_AUTH_URL is one of ALLOWED_ORIGINS.
    BETTER_AUTH_URL: 'https://app.tayzu.test',
    IDENTITY_TOKEN_HMAC_SECRET: 'sender-hmac-test-only-secret-0123456789-abcdef',
    // 048 D2: required outside test.
    TRUST_PROXY_HOPS: '1',
    TRUST_PROXY_CIDRS: '10.0.0.0/16',
    ...overrides,
  };
}

describe('email sender selection (043 task 6.5)', () => {
  it('the test configuration selects the recording fake', async () => {
    const sender = createEmailSender(loadConfig(env({ NODE_ENV: 'test' })));

    await sender.send(RECIPIENT, TEMPLATE);

    const recorded = (sender as unknown as { sent?: readonly { to: string }[] }).sent;
    expect(recorded?.map((message) => message.to)).toEqual([RECIPIENT]);
  });

  it('the DAST configuration (EMAIL_PROVIDER=none, no NODE_ENV test) selects the non-sending sender', async () => {
    const sender = createEmailSender(
      loadConfig(env({ NODE_ENV: 'production', EMAIL_PROVIDER: 'none' })),
    );

    await expect(sender.send(RECIPIENT, TEMPLATE)).resolves.toBeUndefined();

    expect('sent' in sender, 'the non-sending sender records nothing').toBe(false);
  });

  it('EMAIL_PROVIDER=none under NODE_ENV=test also selects the non-sending sender', async () => {
    const sender = createEmailSender(loadConfig(env({ NODE_ENV: 'test', EMAIL_PROVIDER: 'none' })));

    await sender.send(RECIPIENT, TEMPLATE);

    expect('sent' in sender).toBe(false);
  });
});

describe('the recipient-domain allowlist wraps the real sender (043 task 14.14)', () => {
  const BLOCKED_EVENT = 'catalog.security.email_recipient_blocked';
  const ALLOWED_RECIPIENT = 'person@allowed.example';
  const BLOCKED_LOCAL = 'marker-recipient-14-14';
  const BLOCKED_DOMAIN = 'blocked-marker.example';
  let harness: TelemetryTestHarness;

  function smtpConfig() {
    return loadConfig(
      env({
        NODE_ENV: 'production',
        EMAIL_PROVIDER: 'smtp',
        // 050 D3: the relay configuration replaces the retired ACS endpoint.
        ...SMTP_ENV,
        EMAIL_SENDER_ADDRESS: 'donotreply@allowed.example',
        EMAIL_RECIPIENT_DOMAIN_ALLOWLIST: 'allowed.example',
      }),
    );
  }

  beforeAll(() => {
    if ('error' in registration) {
      throw new Error(`createTelemetryTestHarness() failed: ${String(registration.error)}`, {
        cause: registration.error,
      });
    }
    harness = registration.harness;
  });

  beforeEach(async () => {
    smtpCalls.length = 0;
    await harness.reset();
  });

  it('EMAIL_PROVIDER=smtp with the allowlist refuses a recipient of another domain without reaching the provider, and logs the block with no address', async () => {
    const sender = createEmailSender(smtpConfig());

    await expect(
      sender.send(`${BLOCKED_LOCAL}@${BLOCKED_DOMAIN}`, TEMPLATE),
    ).rejects.toBeInstanceOf(Error);

    expect(smtpCalls, 'the provider is never reached').toHaveLength(0);
    await harness.forceFlush();
    const records = [...harness.logExporter.getFinishedLogRecords()].filter(
      (record) => record.eventName === BLOCKED_EVENT,
    );
    expect(records).toHaveLength(1);
    const logged = JSON.stringify({
      body: records[0]?.body,
      attributes: records[0]?.attributes,
    });
    expect(logged).not.toContain(BLOCKED_LOCAL);
    expect(logged).not.toContain(BLOCKED_DOMAIN);
  });

  it('EMAIL_PROVIDER=smtp with the allowlist lets a recipient of an allowed domain reach the provider', async () => {
    const sender = createEmailSender(smtpConfig());

    await sender.send(ALLOWED_RECIPIENT, TEMPLATE);

    expect(smtpCalls.map((message) => message.to)).toEqual([ALLOWED_RECIPIENT]);
    await harness.forceFlush();
    const blocked = [...harness.logExporter.getFinishedLogRecords()].filter(
      (record) => record.eventName === BLOCKED_EVENT,
    );
    expect(blocked).toHaveLength(0);
  });
});

/**
 * `050` task 3.3 (design D3, D4): `email-sender.ts` maps the configuration through
 * `parseSmtpEmailConfig` (a second, independent check) into `createSmtpEmailSender`, passes no
 * trusted-certificate option (the trust store is Node's bundled roots; only tests of the adapter
 * pass `trustedCertificates`), keeps the recording fake, `none` and the allowlist wrapper, and
 * imports nothing from `@azure/identity`. This replaces the `048` task 11.3 suite (the
 * managed-identity credential), whose requirement `050` removes.
 *
 * Boundary: `createSmtpEmailSender` is a recording stub (no relay is reached);
 * `parseSmtpEmailConfig` is the real `@tayzu/auth` export, which task 3.9 adds.
 */
describe('smtp builds the SMTP sender with no CA option and wraps the allowlist when set', () => {
  const SENDER = 'donotreply@allowed.example';

  function smtpEnv(overrides: Record<string, string | undefined> = {}) {
    return env({
      NODE_ENV: 'production',
      EMAIL_PROVIDER: 'smtp',
      ...SMTP_ENV,
      EMAIL_SENDER_ADDRESS: SENDER,
      ...overrides,
    });
  }

  beforeEach(() => {
    adapterOptions.length = 0;
    parsedConfigs.length = 0;
    smtpCalls.length = 0;
  });

  it('builds one SMTP sender from the parsed relay configuration', async () => {
    const sender = createEmailSender(loadConfig(smtpEnv()));

    expect(parsedConfigs, 'the configuration goes through parseSmtpEmailConfig once').toHaveLength(
      1,
    );
    expect(parsedConfigs[0]?.input).toMatchObject({
      SMTP_HOST: SMTP_ENV.SMTP_HOST,
      SMTP_USERNAME: SMTP_ENV.SMTP_USERNAME,
      SMTP_PASSWORD: SMTP_ENV.SMTP_PASSWORD,
      EMAIL_SENDER_ADDRESS: SENDER,
    });
    expect(String(parsedConfigs[0]?.input['SMTP_PORT'])).toBe(SMTP_ENV.SMTP_PORT);
    expect(adapterOptions).toHaveLength(1);
    expect(adapterOptions[0]).toMatchObject({
      host: SMTP_ENV.SMTP_HOST,
      port: 587,
      username: SMTP_ENV.SMTP_USERNAME,
      password: SMTP_ENV.SMTP_PASSWORD,
      senderAddress: SENDER,
    });
    expect(adapterOptions[0]).toMatchObject(parsedConfigs[0]?.output as Record<string, unknown>);

    await sender.send(RECIPIENT, TEMPLATE);
    expect(smtpCalls.map((message) => message.to)).toEqual([RECIPIENT]);
  });

  it('passes no trusted-certificate option and no credential object', () => {
    createEmailSender(loadConfig(smtpEnv({ SMTP_PORT: '465' })));

    expect(adapterOptions).toHaveLength(1);
    const options = adapterOptions[0] ?? {};
    expect(options['port']).toBe(465);
    expect('trustedCertificates' in options, 'apps/api never passes a CA (D4)').toBe(false);
    expect('credential' in options, 'the options carry no credential object (D3)').toBe(false);
  });

  it('wraps the allowlist when it is set: another domain never reaches the SMTP sender', async () => {
    const sender = createEmailSender(
      loadConfig(smtpEnv({ EMAIL_RECIPIENT_DOMAIN_ALLOWLIST: 'allowed.example' })),
    );

    await expect(sender.send('person@blocked-3c3.example', TEMPLATE)).rejects.toBeInstanceOf(Error);
    await sender.send('person@allowed.example', TEMPLATE);

    expect(smtpCalls.map((message) => message.to)).toEqual(['person@allowed.example']);
  });

  it('without the allowlist the SMTP sender is used as it is', async () => {
    const sender = createEmailSender(loadConfig(smtpEnv()));

    await sender.send('person@any-domain-3c3.example', TEMPLATE);

    expect(smtpCalls.map((message) => message.to)).toEqual(['person@any-domain-3c3.example']);
  });

  it('EMAIL_PROVIDER=none and the test configuration build no SMTP sender', () => {
    createEmailSender(loadConfig(env({ NODE_ENV: 'production', EMAIL_PROVIDER: 'none' })));
    createEmailSender(loadConfig(env({ NODE_ENV: 'test' })));

    expect(adapterOptions).toHaveLength(0);
    expect(parsedConfigs).toHaveLength(0);
  });

  it('email-sender.ts imports nothing from @azure/identity', async () => {
    const source = await readFile(new URL('./email-sender.ts', import.meta.url), 'utf8');

    expect(source).not.toMatch(/@azure\/identity/);
    expect(source).toContain('parseSmtpEmailConfig');
    expect(source).toContain('createSmtpEmailSender');
  });
});
