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
 * `'none'` it returns the non-sending sender (it exposes no `sent`). The `acs`
 * branch is covered by 6.4 and 6.5b.
 */

const acsCalls = vi.hoisted(() => [] as { recipients: { to: { address: string }[] } }[]);
// 048 task 11.3: the configuration each adapter was built with, so a test sees its credential.
const adapterConfigs = vi.hoisted(() => [] as { readonly credential?: unknown }[]);
// 048 task 11.3: every `@azure/identity` credential constructed, in order, with its arguments.
const credentialsBuilt = vi.hoisted(
  () => [] as { readonly name: string; readonly args: unknown[]; readonly instance: object }[],
);

// Only the provider's sender is replaced by a recording stub, so nothing leaves the process;
// the allowlist wrapper and everything else stay the real `@tayzu/auth` exports.
vi.mock('@tayzu/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tayzu/auth')>()),
  createAzureCommunicationEmailSender: (config: { readonly credential?: unknown }) => {
    adapterConfigs.push(config);
    return {
      send: (to: string) => {
        acsCalls.push({ recipients: { to: [{ address: to }] } });
        return Promise.resolve();
      },
    };
  },
}));

// 048 design D13: no real identity endpoint is ever reached. Every credential class the API could
// build records its construction; a class missing here fails the import of the mocked module.
vi.mock('@azure/identity', () => {
  function recordingCredential(name: string) {
    return class {
      constructor(...args: unknown[]) {
        credentialsBuilt.push({ name, args, instance: this });
      }

      getToken() {
        return Promise.resolve({ token: 'stub-token', expiresOnTimestamp: 0 });
      }
    };
  }
  return {
    ManagedIdentityCredential: recordingCredential('ManagedIdentityCredential'),
    AzureCliCredential: recordingCredential('AzureCliCredential'),
    AzureDeveloperCliCredential: recordingCredential('AzureDeveloperCliCredential'),
    AzurePowerShellCredential: recordingCredential('AzurePowerShellCredential'),
    ChainedTokenCredential: recordingCredential('ChainedTokenCredential'),
    ClientSecretCredential: recordingCredential('ClientSecretCredential'),
    DefaultAzureCredential: recordingCredential('DefaultAzureCredential'),
    EnvironmentCredential: recordingCredential('EnvironmentCredential'),
    WorkloadIdentityCredential: recordingCredential('WorkloadIdentityCredential'),
  };
});

const RECIPIENT = 'marker-recipient@example.com';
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

  function acsConfig() {
    return loadConfig(
      env({
        NODE_ENV: 'production',
        EMAIL_PROVIDER: 'acs',
        // 048 D13: the non-secret endpoint replaces the retired connection string.
        ACS_ENDPOINT: 'https://acs.invalid/',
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
    acsCalls.length = 0;
    await harness.reset();
  });

  it('EMAIL_PROVIDER=acs with the allowlist refuses a recipient of another domain without reaching the provider, and logs the block with no address', async () => {
    const sender = createEmailSender(acsConfig());

    await expect(
      sender.send(`${BLOCKED_LOCAL}@${BLOCKED_DOMAIN}`, TEMPLATE),
    ).rejects.toBeInstanceOf(Error);

    expect(acsCalls, 'the provider is never reached').toHaveLength(0);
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

  it('EMAIL_PROVIDER=acs with the allowlist lets a recipient of an allowed domain reach the provider', async () => {
    const sender = createEmailSender(acsConfig());

    await sender.send(ALLOWED_RECIPIENT, TEMPLATE);

    expect(acsCalls.map((message) => message.recipients.to.map((to) => to.address))).toEqual([
      [ALLOWED_RECIPIENT],
    ]);
    await harness.forceFlush();
    const blocked = [...harness.logExporter.getFinishedLogRecords()].filter(
      (record) => record.eventName === BLOCKED_EVENT,
    );
    expect(blocked).toHaveLength(0);
  });
});

describe('the API builds a managed-identity credential (048 task 11.3, design D13)', () => {
  const CLIENT_ID = '00000000-0000-4000-8000-0000000011a3';

  function acsEnv(overrides: Record<string, string | undefined> = {}) {
    return env({
      NODE_ENV: 'production',
      EMAIL_PROVIDER: 'acs',
      ACS_ENDPOINT: 'https://acs.invalid/',
      EMAIL_SENDER_ADDRESS: 'donotreply@allowed.example',
      ...overrides,
    });
  }

  beforeEach(() => {
    credentialsBuilt.length = 0;
    adapterConfigs.length = 0;
    acsCalls.length = 0;
  });

  it('A user-assigned identity is selected by its client id', async () => {
    const sender = createEmailSender(loadConfig(acsEnv({ AZURE_CLIENT_ID: CLIENT_ID })));

    expect(
      credentialsBuilt.map(({ name, args }) => ({ name, args })),
      'exactly one ManagedIdentityCredential, for the configured client id, and no other credential',
    ).toEqual([{ name: 'ManagedIdentityCredential', args: [{ clientId: CLIENT_ID }] }]);
    expect(adapterConfigs).toHaveLength(1);
    expect(
      adapterConfigs[0]?.credential,
      'the credential handed to the adapter is the one built',
    ).toBe(credentialsBuilt[0]?.instance);

    await sender.send(RECIPIENT, TEMPLATE);
    expect(acsCalls.map((message) => message.recipients.to.map((to) => to.address))).toEqual([
      [RECIPIENT],
    ]);
  });

  it('A user-assigned identity is selected by its client id: without one the system-assigned identity is used', () => {
    createEmailSender(loadConfig(acsEnv()));

    expect(
      credentialsBuilt.map(({ name, args }) => ({ name, args })),
      'exactly one ManagedIdentityCredential, built with no argument, and no other credential',
    ).toEqual([{ name: 'ManagedIdentityCredential', args: [] }]);
    expect(adapterConfigs).toHaveLength(1);
    expect(adapterConfigs[0]?.credential).toBe(credentialsBuilt[0]?.instance);
  });

  it('A user-assigned identity is selected by its client id: a blank AZURE_CLIENT_ID is the system-assigned identity', () => {
    createEmailSender(loadConfig(acsEnv({ AZURE_CLIENT_ID: '   ' })));

    expect(credentialsBuilt.map(({ name, args }) => ({ name, args }))).toEqual([
      { name: 'ManagedIdentityCredential', args: [] },
    ]);
  });

  it('an injected credential (the operator CLI seam) wins: no managed-identity credential is built', () => {
    const injected = {
      getToken: () => Promise.resolve({ token: 'injected', expiresOnTimestamp: 0 }),
    };

    createEmailSender(loadConfig(acsEnv({ AZURE_CLIENT_ID: CLIENT_ID })), {
      credential: injected,
    });

    expect(credentialsBuilt, 'no @azure/identity credential is built').toHaveLength(0);
    expect(adapterConfigs).toHaveLength(1);
    expect(adapterConfigs[0]?.credential).toBe(injected);
  });

  it('EMAIL_PROVIDER=none builds no credential', () => {
    createEmailSender(
      loadConfig(
        env({ NODE_ENV: 'production', EMAIL_PROVIDER: 'none', AZURE_CLIENT_ID: CLIENT_ID }),
      ),
    );

    expect(credentialsBuilt).toHaveLength(0);
    expect(adapterConfigs).toHaveLength(0);
  });

  it('the test configuration (no EMAIL_PROVIDER) builds no credential', () => {
    createEmailSender(loadConfig(env({ NODE_ENV: 'test', AZURE_CLIENT_ID: CLIENT_ID })));

    expect(credentialsBuilt).toHaveLength(0);
    expect(adapterConfigs).toHaveLength(0);
  });
});
