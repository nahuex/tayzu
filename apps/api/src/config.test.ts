/**
 * Task 14.1 (design D15): secrets come only from the environment (Key Vault
 * references resolved by Azure Container Apps into env vars; `.env` locally),
 * and the app refuses to start when a required secret is missing or malformed.
 * There is no spec scenario for this task; the Verify clause is the contract.
 *
 * ## Production symbols expected
 *
 * ```ts
 * // apps/api/src/config.ts (does not exist yet)
 * export function loadConfig(env: Readonly<Record<string, string | undefined>>): {
 *   readonly appDatabaseUrl: string; // DATABASE_URL (tayzu_app password inside)
 *   readonly authDatabaseUrl: string; // AUTH_DATABASE_URL (tayzu_auth)
 *   readonly betterAuthSecret: string; // BETTER_AUTH_SECRET, >= 32 chars
 *   readonly cerbosAddress: string;
 *   readonly allowedOrigins: readonly string[];
 * };
 * ```
 *
 * It throws an `Error` that names the offending variable and never contains
 * the value of any secret. `createAppFromEnv` (bootstrap.ts) calls it before
 * building any pool, and reads `BETTER_AUTH_SECRET` (today it reads the
 * legacy name `AUTH_SECRET`; bootstrap.test.ts's fixture must be updated by
 * the orchestrator when the implementer renames it).
 *
 * `docs/security/secrets.md` (new) documents the change procedure for every
 * secret, naming each variable.
 *
 * ## Why this fails right now
 *
 * `./config.js` and `docs/security/secrets.md` do not exist.
 */
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isIPv6 } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest';

vi.mock('@tayzu/db', async (importActual) => {
  const actual = await importActual<typeof import('@tayzu/db')>();
  return { ...actual, createPool: vi.fn(actual.createPool) };
});

import { RATE_LIMIT_PRUNE_AGE_SECONDS } from '@tayzu/auth';
import { createPool } from '@tayzu/db';

import { createAppFromEnv } from './bootstrap.js';
// The module under test. Does not exist yet.
import { loadConfig, type Config } from './config.js';

const APP_URL = 'postgres://tayzu_app:app-pw-s3cret@db.invalid:5432/tayzu?sslmode=verify-full';
const AUTH_URL = 'postgres://tayzu_auth:auth-pw-s3cret@db.invalid:5432/tayzu?sslmode=verify-full';
const SECRET = 'config-unit-test-only-secret-0123456789-abcdefghij';
const HMAC_SECRET = 'config-hmac-test-only-secret-0123456789-abcdefgh';

function env(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    DATABASE_URL: APP_URL,
    AUTH_DATABASE_URL: AUTH_URL,
    // 048 D4: the versioned list replaces the retired single secret.
    BETTER_AUTH_SECRETS: `1:${SECRET}`,
    // Legacy name kept so this fixture also works while bootstrap.ts still reads it.
    AUTH_SECRET: SECRET,
    CERBOS_ADDRESS: 'localhost:3593',
    ALLOWED_ORIGINS: 'https://app.tayzu.test',
    INVITATION_LINK_BASE_URL: 'https://app.tayzu.test',
    PASSWORD_RESET_LINK_BASE_URL: 'https://app.tayzu.test',
    IDENTITY_TOKEN_HMAC_SECRET: HMAC_SECRET,
    // 048 D2: the proxy trust is required outside test, so a valid production fixture sets it.
    TRUST_PROXY_HOPS: '1',
    TRUST_PROXY_CIDRS: '10.0.0.0/16',
    ...overrides,
  };
}

const REQUIRED_SECRETS = ['DATABASE_URL', 'AUTH_DATABASE_URL', 'BETTER_AUTH_SECRETS'] as const;
const SECRET_VALUES = ['app-pw-s3cret', 'auth-pw-s3cret', SECRET];

function thrown(fn: () => unknown): Error {
  try {
    fn();
  } catch (caught) {
    expect(caught).toBeInstanceOf(Error);
    return caught as Error;
  }
  throw new Error('expected the call to throw');
}

describe('secrets come only from the environment and fail fast (task 14.1, D15)', () => {
  afterEach(() => {
    vi.mocked(createPool).mockClear();
  });

  it('accepts a complete environment', () => {
    const config = loadConfig(env());
    expect(config.appDatabaseUrl).toBe(APP_URL);
    expect(config.authDatabaseUrl).toBe(AUTH_URL);
    expect(config.betterAuthSecrets).toEqual([{ version: 1, value: SECRET }]);
  });

  it.each(REQUIRED_SECRETS)('refuses to start with %s missing, naming it', (name) => {
    const error = thrown(() => loadConfig(env({ [name]: undefined })));
    expect(error.message).toContain(name);
  });

  it.each(REQUIRED_SECRETS)('refuses to start with %s empty or blank, naming it', (name) => {
    for (const blank of ['', '   ']) {
      const error = thrown(() => loadConfig(env({ [name]: blank })));
      expect(error.message).toContain(name);
    }
  });

  it('refuses a malformed BETTER_AUTH_SECRETS (too short) without echoing it', () => {
    const short = 'too-short-s3cret';
    const error = thrown(() => loadConfig(env({ BETTER_AUTH_SECRETS: `1:${short}` })));
    expect(error.message).toContain('BETTER_AUTH_SECRETS');
    expect(error.message).not.toContain(short);
  });

  it('never puts a secret value in any error message', () => {
    for (const name of REQUIRED_SECRETS) {
      const error = thrown(() => loadConfig(env({ CERBOS_ADDRESS: undefined, [name]: undefined })));
      for (const value of SECRET_VALUES) {
        expect(error.message).not.toContain(value);
      }
    }
  });

  it('createAppFromEnv refuses a missing BETTER_AUTH_SECRETS before building any pool', async () => {
    const error: unknown = await createAppFromEnv(
      env({ BETTER_AUTH_SECRETS: undefined, AUTH_SECRET: undefined }),
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('BETTER_AUTH_SECRETS');
    expect(vi.mocked(createPool)).not.toHaveBeenCalled();
  });

  /**
   * Task 22.4 fix-up (design Q32): the back-channel logout budget per source IP
   * per minute. Production symbol: `Config.backchannelLogoutRateLimitPerMinute`.
   */
  it('BACKCHANNEL_LOGOUT_RATE_LIMIT_PER_MINUTE defaults to 600 when unset (Q32)', () => {
    expect(loadConfig(env()).backchannelLogoutRateLimitPerMinute).toBe(600);
  });

  it('BACKCHANNEL_LOGOUT_RATE_LIMIT_PER_MINUTE is read as a positive integer (Q32)', () => {
    expect(
      loadConfig(env({ BACKCHANNEL_LOGOUT_RATE_LIMIT_PER_MINUTE: '42' }))
        .backchannelLogoutRateLimitPerMinute,
    ).toBe(42);
  });

  it.each(['0', '-1', 'abc', '1.5', '', '   ', '1e3'])(
    'BACKCHANNEL_LOGOUT_RATE_LIMIT_PER_MINUTE=%j fails fast naming the variable (Q32)',
    (value) => {
      const error = thrown(() =>
        loadConfig(env({ BACKCHANNEL_LOGOUT_RATE_LIMIT_PER_MINUTE: value })),
      );
      expect(error.message).toContain('BACKCHANNEL_LOGOUT_RATE_LIMIT_PER_MINUTE');
    },
  );

  /**
   * Task 23.11 (design Q39, D20, D13): limiters and body limit are on by default.
   * Production symbols: `Config.preAuthSignInRateLimit`, `Config.rateLimit`,
   * `Config.tokenExchangeRateLimit`, `Config.bodyLimit` become always defined
   * (enabled defaults in `loadConfig`). The design gives no numeric values, so
   * the tests assert only "defined and a positive integer".
   */
  it('a minimal production environment still has every limiter and the body limit active (Q39)', () => {
    const config: Partial<Config> = loadConfig(env());
    const numbers = [
      config.preAuthSignInRateLimit?.max,
      config.preAuthSignInRateLimit?.window,
      config.rateLimit?.max,
      config.rateLimit?.timeWindowMs,
      config.tokenExchangeRateLimit?.max,
      config.tokenExchangeRateLimit?.timeWindowMs,
      config.bodyLimit,
    ];
    for (const value of numbers) {
      expect(Number.isSafeInteger(value) && (value ?? 0) > 0, `value ${String(value)}`).toBe(true);
    }
  });

  it('the environment only tunes the limits (Q39)', () => {
    const config = loadConfig(
      env({
        PRE_AUTH_SIGN_IN_RATE_LIMIT_MAX: '7',
        PRE_AUTH_SIGN_IN_RATE_LIMIT_WINDOW_SECONDS: '30',
        RATE_LIMIT_MAX: '8',
        RATE_LIMIT_WINDOW_SECONDS: '20',
        TOKEN_EXCHANGE_RATE_LIMIT_MAX: '9',
        TOKEN_EXCHANGE_RATE_LIMIT_WINDOW_SECONDS: '10',
        BODY_LIMIT_BYTES: '2048',
      }),
    );
    expect(config.preAuthSignInRateLimit).toEqual({ max: 7, window: 30 });
    expect(config.rateLimit).toEqual({ max: 8, timeWindowMs: 20_000 });
    expect(config.tokenExchangeRateLimit).toEqual({ max: 9, timeWindowMs: 10_000 });
    expect(config.bodyLimit).toBe(2048);
  });

  const LIMIT_VARIABLES = [
    'PRE_AUTH_SIGN_IN_RATE_LIMIT_MAX',
    'PRE_AUTH_SIGN_IN_RATE_LIMIT_WINDOW_SECONDS',
    'RATE_LIMIT_MAX',
    'RATE_LIMIT_WINDOW_SECONDS',
    'TOKEN_EXCHANGE_RATE_LIMIT_MAX',
    'TOKEN_EXCHANGE_RATE_LIMIT_WINDOW_SECONDS',
    'BODY_LIMIT_BYTES',
  ] as const;

  it.each(
    LIMIT_VARIABLES.flatMap((name) =>
      ['0', '-1', 'false', 'off', 'disabled', 'abc', ''].map((value) => [name, value] as const),
    ),
  )('%s=%j (disabled or non-positive) fails startup naming the variable (Q39)', (name, value) => {
    const error = thrown(() => loadConfig(env({ [name]: value })));
    expect(error.message).toContain(name);
  });

  it('documents the change procedure for every secret in docs/security/secrets.md', async () => {
    const path = fileURLToPath(new URL('../../../docs/security/secrets.md', import.meta.url));
    const doc = await readFile(path, 'utf8');
    for (const name of [...REQUIRED_SECRETS, 'Key Vault']) {
      expect(doc).toContain(name);
    }
    expect(doc.toLowerCase()).toMatch(/procedure|rotat/);
  });
});

describe('TAYZU_TELEMETRY_DISABLED parsing (task 23.13, Q41)', () => {
  it('is false when unset', () => {
    expect(loadConfig(env()).telemetryDisabled).toBe(false);
  });

  it('is true only for the exact value true', () => {
    expect(loadConfig(env({ TAYZU_TELEMETRY_DISABLED: 'true' })).telemetryDisabled).toBe(true);
  });

  it('is false for the exact value false', () => {
    expect(loadConfig(env({ TAYZU_TELEMETRY_DISABLED: 'false' })).telemetryDisabled).toBe(false);
  });

  it.each(['1', 'yes', 'TRUE', 'True', 'on', '', '  '])(
    'TAYZU_TELEMETRY_DISABLED=%j is malformed and fails startup naming the variable',
    (value) => {
      const error = thrown(() => loadConfig(env({ TAYZU_TELEMETRY_DISABLED: value })));
      expect(error.message).toContain('TAYZU_TELEMETRY_DISABLED');
    },
  );
});

describe('VISMA_CONNECT_DISCOVERY_URL must be https outside test (task 23.18, Q48, D23)', () => {
  const sso = (url: string, nodeEnv: string): Record<string, string | undefined> =>
    env({
      NODE_ENV: nodeEnv,
      EMAIL_PROVIDER: 'none',
      // 048 D3: the origin of BETTER_AUTH_URL is one of ALLOWED_ORIGINS.
      BETTER_AUTH_URL: 'https://app.tayzu.test',
      VISMA_CONNECT_DISCOVERY_URL: url,
      VISMA_CONNECT_CLIENT_ID: 'client-id',
      VISMA_CONNECT_CLIENT_SECRET: 'client-secret-value',
    });

  it('rejects an http discovery URL outside test, naming the variable and not echoing the URL', () => {
    const url = 'http://connect.example.invalid/.well-known/openid-configuration';
    const error = thrown(() => loadConfig(sso(url, 'production')));
    expect(error.message).toContain('VISMA_CONNECT_DISCOVERY_URL');
    expect(error.message).not.toContain(url);
  });

  it('rejects an http loopback discovery URL outside test', () => {
    const error = thrown(() =>
      loadConfig(sso('http://127.0.0.1:4010/.well-known/openid-configuration', 'production')),
    );
    expect(error.message).toContain('VISMA_CONNECT_DISCOVERY_URL');
  });

  it('accepts an https discovery URL outside test', () => {
    const url = 'https://connect.example.invalid/.well-known/openid-configuration';
    expect(loadConfig(sso(url, 'production')).sso?.discoveryUrl).toBe(url);
  });

  it("accepts the test stub's http loopback discovery URL in test", () => {
    const url = 'http://127.0.0.1:4010/.well-known/openid-configuration';
    expect(loadConfig(sso(url, 'test')).sso?.discoveryUrl).toBe(url);
  });
});

/**
 * Task 24.6 (design Q56, Q40): `ALLOWED_ORIGINS` lists only `https` origins
 * with no wildcard outside test. Production symbol: `loadConfig` in
 * `config.ts` throws an `Error` naming `ALLOWED_ORIGINS` and never echoing the
 * offending origin; in test, `http://localhost` stays accepted.
 */
describe('ALLOWED_ORIGINS must be https and wildcard-free outside test (task 24.6, Q56, Q40)', () => {
  const origins = (value: string, nodeEnv: string): Record<string, string | undefined> =>
    env({
      NODE_ENV: nodeEnv,
      EMAIL_PROVIDER: 'none',
      // 048 D3: BETTER_AUTH_URL's origin is one of the accepted ALLOWED_ORIGINS values below.
      BETTER_AUTH_URL: nodeEnv === 'test' ? 'http://localhost' : 'https://app.tayzu.test',
      ALLOWED_ORIGINS: value,
    });

  it('rejects an http origin outside test, naming the variable and not echoing the origin', () => {
    const origin = 'http://app.tayzu.invalid';
    const error = thrown(() => loadConfig(origins(origin, 'production')));
    expect(error.message).toContain('ALLOWED_ORIGINS');
    expect(error.message).not.toContain(origin);
  });

  it('rejects an http origin among valid https origins outside test', () => {
    const error = thrown(() =>
      loadConfig(origins('https://app.tayzu.test, http://other.tayzu.invalid', 'production')),
    );
    expect(error.message).toContain('ALLOWED_ORIGINS');
  });

  it('rejects a * wildcard outside test, naming the variable', () => {
    const error = thrown(() => loadConfig(origins('*', 'production')));
    expect(error.message).toContain('ALLOWED_ORIGINS');
  });

  it('rejects a * wildcard listed next to an https origin outside test', () => {
    const error = thrown(() => loadConfig(origins('https://app.tayzu.test,*', 'production')));
    expect(error.message).toContain('ALLOWED_ORIGINS');
  });

  it('accepts https origins outside test', () => {
    expect(
      loadConfig(origins('https://app.tayzu.test,https://admin.tayzu.test', 'production'))
        .allowedOrigins,
    ).toEqual(['https://app.tayzu.test', 'https://admin.tayzu.test']);
  });

  it('accepts http://localhost in test', () => {
    expect(loadConfig(origins('http://localhost', 'test')).allowedOrigins).toEqual([
      'http://localhost',
    ]);
  });
});

/**
 * `043` task 6.3 (design D5, Resolved decision Q32): `INVITATION_LINK_BASE_URL`
 * is `https` outside test and one of `ALLOWED_ORIGINS`. Production symbol:
 * `Config.invitationLinkBaseUrl?: string` (undefined only in test when unset);
 * `loadConfig` throws an `Error` naming the variable and never echoing the value.
 */
describe('INVITATION_LINK_BASE_URL (043 task 6.3, Q32)', () => {
  const NAME = 'INVITATION_LINK_BASE_URL';
  const link = (value: string | undefined, nodeEnv: string): Record<string, string | undefined> =>
    env({
      NODE_ENV: nodeEnv,
      EMAIL_PROVIDER: 'none',
      // 048 D3: the origin of BETTER_AUTH_URL is one of ALLOWED_ORIGINS.
      BETTER_AUTH_URL: 'https://app.tayzu.test',
      ALLOWED_ORIGINS: 'https://app.tayzu.test',
      [NAME]: value,
    });

  it('rejects an http value outside test, naming the variable and not echoing it', () => {
    const value = 'http://app.tayzu.test';
    const error = thrown(() => loadConfig(link(value, 'production')));
    expect(error.message).toContain(NAME);
    expect(error.message).not.toContain(value);
  });

  it('rejects a value outside ALLOWED_ORIGINS, naming the variable and not echoing it', () => {
    const value = 'https://elsewhere.tayzu.invalid';
    const error = thrown(() => loadConfig(link(value, 'production')));
    expect(error.message).toContain(NAME);
    expect(error.message).not.toContain(value);
  });

  it('rejects a missing value outside test', () => {
    const error = thrown(() => loadConfig(link(undefined, 'production')));
    expect(error.message).toContain(NAME);
  });

  it('rejects a malformed value outside test', () => {
    const error = thrown(() => loadConfig(link('not a url', 'production')));
    expect(error.message).toContain(NAME);
  });

  it('accepts an https value on ALLOWED_ORIGINS outside test', () => {
    const config = loadConfig(link('https://app.tayzu.test', 'production'));
    expect(config.invitationLinkBaseUrl).toBe('https://app.tayzu.test');
  });

  it('accepts an http value in test', () => {
    const config = loadConfig(link('http://localhost:3000', 'test'));
    expect(config.invitationLinkBaseUrl).toBe('http://localhost:3000');
  });

  it('is undefined in test when unset', () => {
    expect(loadConfig(link(undefined, 'test')).invitationLinkBaseUrl).toBeUndefined();
  });
});

/**
 * `044` task 4.1 (design D9 configuration table): `PASSWORD_RESET_LINK_BASE_URL`
 * is parsed like `INVITATION_LINK_BASE_URL`. Production symbol:
 * `Config.passwordResetLinkBaseUrl?: string` (`apps/api/src/config.ts`),
 * undefined only in test when unset; `loadConfig` throws an `Error` naming the
 * variable and never echoing the value.
 */
describe('PASSWORD_RESET_LINK_BASE_URL (044 task 4.1, D9)', () => {
  const NAME = 'PASSWORD_RESET_LINK_BASE_URL';
  const link = (value: string | undefined, nodeEnv: string): Record<string, string | undefined> =>
    env({
      NODE_ENV: nodeEnv,
      EMAIL_PROVIDER: 'none',
      // 048 D3: the origin of BETTER_AUTH_URL is one of ALLOWED_ORIGINS.
      BETTER_AUTH_URL: 'https://app.tayzu.test',
      ALLOWED_ORIGINS: 'https://app.tayzu.test',
      [NAME]: value,
    });

  describe('outside test it is required, https and one of ALLOWED_ORIGINS', () => {
    it('accepts an https value on ALLOWED_ORIGINS', () => {
      const config = loadConfig(link('https://app.tayzu.test', 'production'));
      expect(config.passwordResetLinkBaseUrl).toBe('https://app.tayzu.test');
    });

    it('rejects a missing value', () => {
      const error = thrown(() => loadConfig(link(undefined, 'production')));
      expect(error.message).toContain(NAME);
    });

    it('rejects an empty value', () => {
      const error = thrown(() => loadConfig(link('', 'production')));
      expect(error.message).toContain(NAME);
    });

    it('rejects a malformed value', () => {
      const error = thrown(() => loadConfig(link('not a url', 'production')));
      expect(error.message).toContain(NAME);
    });

    it('rejects an http value', () => {
      const error = thrown(() => loadConfig(link('http://app.tayzu.test', 'production')));
      expect(error.message).toContain(NAME);
    });

    it('rejects an https value outside ALLOWED_ORIGINS', () => {
      const error = thrown(() => loadConfig(link('https://elsewhere.tayzu.invalid', 'production')));
      expect(error.message).toContain(NAME);
    });
  });

  describe('under test it is optional and http or https', () => {
    it('is undefined when unset', () => {
      expect(loadConfig(link(undefined, 'test')).passwordResetLinkBaseUrl).toBeUndefined();
    });

    it('accepts an http value', () => {
      const config = loadConfig(link('http://localhost:3000', 'test'));
      expect(config.passwordResetLinkBaseUrl).toBe('http://localhost:3000');
    });

    it('accepts an https value', () => {
      const config = loadConfig(link('https://reset.tayzu.test', 'test'));
      expect(config.passwordResetLinkBaseUrl).toBe('https://reset.tayzu.test');
    });

    it('rejects a value that is neither http nor https', () => {
      const error = thrown(() => loadConfig(link('ftp://app.tayzu.test', 'test')));
      expect(error.message).toContain(NAME);
    });

    it('rejects a malformed value', () => {
      const error = thrown(() => loadConfig(link('not a url', 'test')));
      expect(error.message).toContain(NAME);
    });
  });

  describe('an error names the variable and never its value', () => {
    const rejected: readonly (readonly [string, string, string])[] = [
      ['an http value', 'http://secret-host.tayzu.test', 'production'],
      ['a value outside ALLOWED_ORIGINS', 'https://secret-host.tayzu.invalid', 'production'],
      ['a non-http scheme under test', 'ftp://secret-host.tayzu.test', 'test'],
    ];

    it.each(rejected)('%s', (_label, value, nodeEnv) => {
      const error = thrown(() => loadConfig(link(value, nodeEnv)));
      expect(error.message).toContain(NAME);
      expect(error.message).not.toContain(value);
      expect(error.message).not.toContain('secret-host');
    });
  });
});

/**
 * Task 24.12 (design Q39, Q52, D20): the password-check limiter of 24.2 is
 * enabled by default like the sign-in limiter, and its two variables only
 * tune it.
 *
 * Production symbol expected: `Config.preAuthPasswordCheckRateLimit:
 * { max: number; window: number }` (window in seconds, like
 * `preAuthSignInRateLimit`), built with `limitWithDefaults` from
 * `PRE_AUTH_PASSWORD_CHECK_RATE_LIMIT_MAX` and
 * `PRE_AUTH_PASSWORD_CHECK_RATE_LIMIT_WINDOW_SECONDS`. The design states no
 * numeric defaults, so only "a positive integer" is asserted.
 */
describe('pre-auth password-check limit from the environment (task 24.12, Q39, Q52)', () => {
  const MAX = 'PRE_AUTH_PASSWORD_CHECK_RATE_LIMIT_MAX';
  const WINDOW = 'PRE_AUTH_PASSWORD_CHECK_RATE_LIMIT_WINDOW_SECONDS';

  it('defaults to an enabled limit when neither variable is set', () => {
    const limit = (
      loadConfig(env()) as unknown as Partial<Record<string, { max?: unknown; window?: unknown }>>
    )['preAuthPasswordCheckRateLimit'];
    for (const value of [limit?.max, limit?.window]) {
      expect(Number.isSafeInteger(value) && (value as number) > 0, `value ${String(value)}`).toBe(
        true,
      );
    }
  });

  it('the environment only tunes the limit', () => {
    const config = loadConfig(env({ [MAX]: '4', [WINDOW]: '45' })) as unknown as Record<
      string,
      unknown
    >;
    expect(config['preAuthPasswordCheckRateLimit']).toEqual({ max: 4, window: 45 });
  });

  it.each(
    [MAX, WINDOW].flatMap((name) =>
      ['0', '-1', 'false', 'off', 'disabled', 'abc', '', '1.5'].map(
        (value) => [name, value] as const,
      ),
    ),
  )('%s=%j (disabled or malformed) fails startup naming the variable', (name, value) => {
    const error = thrown(() => loadConfig(env({ [name]: value })));
    expect(error.message).toContain(name);
  });
});

/**
 * `043` task 6.5 (design D5, Resolved decisions Q28, Q67, Q96, Q99): the email
 * provider is chosen by `EMAIL_PROVIDER` (`smtp` or `none` since `050` D3, which retires `acs`).
 * "Production" is `NODE_ENV !== 'test'`.
 *
 * Production symbols expected on `Config` (`apps/api/src/config.ts`):
 * - `emailProvider?: 'smtp' | 'none'` (undefined only under test when unset);
 * - `smtpHost`, `smtpPort`, `smtpUsername`, `smtpPassword` (`050` D3; set only for `smtp`);
 * - `emailRecipientDomainAllowlist: readonly string[]` (from
 *   `EMAIL_RECIPIENT_DOMAIN_ALLOWLIST`, a comma-separated list; `[]` when unset).
 * `smtp` also reads `EMAIL_SENDER_ADDRESS`.
 * Errors name the variable and never echo its value.
 */
describe('email provider selection (043 task 6.5, Q28, Q67, Q96, Q99)', () => {
  // 050 D3: the relay configuration replaces the retired ACS endpoint.
  const RELAY_HOST = 'relay-marker-6c1f.mail.example';
  const SMTP = {
    SMTP_HOST: RELAY_HOST,
    SMTP_PORT: '587',
    SMTP_USERNAME: 'relay-user-marker-6c1f',
    SMTP_PASSWORD: 'relay-password-marker-6c1f',
  } as const;
  const mail = (
    nodeEnv: string,
    overrides: Record<string, string | undefined> = {},
  ): Record<string, string | undefined> =>
    env({
      NODE_ENV: nodeEnv,
      // 048 D3: the origin of BETTER_AUTH_URL is one of ALLOWED_ORIGINS.
      BETTER_AUTH_URL: 'https://app.tayzu.test',
      EMAIL_SENDER_ADDRESS: 'DoNotReply@mail.tayzu.example',
      ...overrides,
    });
  const field = (config: Config, name: string): unknown =>
    (config as unknown as Record<string, unknown>)[name];

  it.each(['production', 'staging', 'development'])(
    'a deployed environment (NODE_ENV=%s) with no EMAIL_PROVIDER fails startup naming the variable',
    (nodeEnv) => {
      const error = thrown(() => loadConfig(mail(nodeEnv)));
      expect(error.message).toContain('EMAIL_PROVIDER');
    },
  );

  it.each(['', '   ', 'SMTP', 'ACS', 'resend', 'true'])(
    'a deployed environment with EMAIL_PROVIDER=%j fails startup naming the variable',
    (value) => {
      const error = thrown(() => loadConfig(mail('production', { EMAIL_PROVIDER: value })));
      expect(error.message).toContain('EMAIL_PROVIDER');
    },
  );

  it('EMAIL_PROVIDER=none starts in a deployed environment', () => {
    const config = loadConfig(mail('production', { EMAIL_PROVIDER: 'none' }));
    expect(field(config, 'emailProvider')).toBe('none');
  });

  it('EMAIL_PROVIDER=smtp starts in a deployed environment and reads the relay host (050 D3)', () => {
    const config = loadConfig(mail('production', { EMAIL_PROVIDER: 'smtp', ...SMTP }));
    expect(field(config, 'emailProvider')).toBe('smtp');
    expect(field(config, 'smtpHost')).toBe(RELAY_HOST);
  });

  it('EMAIL_PROVIDER=smtp without SMTP_HOST fails startup naming the variable (050 D3)', () => {
    const error = thrown(() =>
      loadConfig(mail('production', { EMAIL_PROVIDER: 'smtp', ...SMTP, SMTP_HOST: undefined })),
    );
    expect(error.message).toContain('SMTP_HOST');
  });

  it('EMAIL_PROVIDER=smtp with a blank SMTP_HOST fails startup naming the variable (050 D3)', () => {
    const error = thrown(() =>
      loadConfig(mail('production', { EMAIL_PROVIDER: 'smtp', ...SMTP, SMTP_HOST: '  ' })),
    );
    expect(error.message).toContain('SMTP_HOST');
  });

  it('no error message echoes the relay host', () => {
    const failing = [
      mail('test', { EMAIL_PROVIDER: 'smtp', ...SMTP }),
      mail('production', { EMAIL_PROVIDER: 'SMTP', ...SMTP }),
    ];
    for (const attempt of failing) {
      const error = thrown(() => loadConfig(attempt));
      expect(error.message).toMatch(/EMAIL_/);
      expect(error.message).not.toContain(RELAY_HOST);
      expect(error.message).not.toContain('relay-marker-6c1f');
    }
  });

  it('a real provider under NODE_ENV=test without the allowlist fails startup naming it', () => {
    const error = thrown(() => loadConfig(mail('test', { EMAIL_PROVIDER: 'smtp', ...SMTP })));
    expect(error.message).toContain('EMAIL_RECIPIENT_DOMAIN_ALLOWLIST');
  });

  it('a real provider under NODE_ENV=test with an empty allowlist fails startup naming it', () => {
    const error = thrown(() =>
      loadConfig(
        mail('test', {
          EMAIL_PROVIDER: 'smtp',
          ...SMTP,
          EMAIL_RECIPIENT_DOMAIN_ALLOWLIST: ' , ',
        }),
      ),
    );
    expect(error.message).toContain('EMAIL_RECIPIENT_DOMAIN_ALLOWLIST');
  });

  it('a real provider under NODE_ENV=test with the allowlist starts and exposes the domains', () => {
    const config = loadConfig(
      mail('test', {
        EMAIL_PROVIDER: 'smtp',
        ...SMTP,
        EMAIL_RECIPIENT_DOMAIN_ALLOWLIST: 'example.com, tayzu.test',
      }),
    );
    expect(field(config, 'emailProvider')).toBe('smtp');
    expect(field(config, 'emailRecipientDomainAllowlist')).toEqual(['example.com', 'tayzu.test']);
  });

  it('the allowlist is read in a deployed environment too (Q99), and is not mandatory there', () => {
    const withList = loadConfig(
      mail('production', {
        EMAIL_PROVIDER: 'smtp',
        ...SMTP,
        EMAIL_RECIPIENT_DOMAIN_ALLOWLIST: 'example.com',
      }),
    );
    const without = loadConfig(mail('production', { EMAIL_PROVIDER: 'smtp', ...SMTP }));
    expect(field(withList, 'emailRecipientDomainAllowlist')).toEqual(['example.com']);
    expect(field(without, 'emailRecipientDomainAllowlist')).toEqual([]);
  });

  it('under NODE_ENV=test no EMAIL_PROVIDER is needed and none starts without an allowlist', () => {
    expect(field(loadConfig(mail('test')), 'emailProvider')).toBeUndefined();
    expect(field(loadConfig(mail('test', { EMAIL_PROVIDER: 'none' })), 'emailProvider')).toBe(
      'none',
    );
  });
});

/**
 * `043` task 6.5c (design D5, Resolved decision Q80): `EMAIL_DISABLED_TENANT_IDS` is
 * a comma-separated list of tenant ids, each checked against the catalog's tenant-id
 * pattern (`^[A-Za-z0-9_-]{1,64}$`) at startup.
 *
 * Production symbol expected on `Config` (`apps/api/src/config.ts`):
 * - `emailDisabledTenantIds: readonly string[]` (entries trimmed; `[]` when unset),
 *   read in every environment. A malformed entry throws an `Error` naming
 *   `EMAIL_DISABLED_TENANT_IDS` and never echoing the value.
 */
describe('EMAIL_DISABLED_TENANT_IDS (043 task 6.5c, Q80)', () => {
  const base = (
    nodeEnv: string,
    overrides: Record<string, string | undefined> = {},
  ): Record<string, string | undefined> =>
    env({
      NODE_ENV: nodeEnv,
      // 048 D3: the origin of BETTER_AUTH_URL is one of ALLOWED_ORIGINS.
      BETTER_AUTH_URL: 'https://app.tayzu.test',
      EMAIL_SENDER_ADDRESS: 'DoNotReply@mail.tayzu.example',
      EMAIL_PROVIDER: 'none',
      ...overrides,
    });
  const field = (config: Config, name: string): unknown =>
    (config as unknown as Record<string, unknown>)[name];

  it.each(['test', 'production'])('is empty when unset (NODE_ENV=%s)', (nodeEnv) => {
    expect(field(loadConfig(base(nodeEnv)), 'emailDisabledTenantIds')).toEqual([]);
  });

  it.each(['test', 'production'])(
    'a well-formed list starts and exposes the ids (NODE_ENV=%s)',
    (nodeEnv) => {
      const config = loadConfig(
        base(nodeEnv, { EMAIL_DISABLED_TENANT_IDS: 'demo-tenant, Demo_2 ,a' }),
      );
      expect(field(config, 'emailDisabledTenantIds')).toEqual(['demo-tenant', 'Demo_2', 'a']);
    },
  );

  it.each([
    ['a space inside an id', 'demo-tenant,bad tenant'],
    ['a slash', 'demo/tenant'],
    ['a dot', 'demo.tenant'],
    ['a 65-character id', 'a'.repeat(65)],
    ['a quote', "demo'tenant"],
    ['a non-ASCII letter', 'démo'],
  ])('a malformed tenant id (%s) fails startup naming the variable', (_label, value) => {
    for (const nodeEnv of ['test', 'production']) {
      const error = thrown(() => loadConfig(base(nodeEnv, { EMAIL_DISABLED_TENANT_IDS: value })));
      expect(error.message).toContain('EMAIL_DISABLED_TENANT_IDS');
      expect(error.message).not.toContain(value);
    }
  });

  it('a 64-character id is accepted', () => {
    const id = 'a'.repeat(64);
    const config = loadConfig(base('production', { EMAIL_DISABLED_TENANT_IDS: id }));
    expect(field(config, 'emailDisabledTenantIds')).toEqual([id]);
  });
});

/**
 * `043` task 6.7b (Resolved decision Q93): `IDENTITY_TOKEN_HMAC_SECRET` keys the
 * per-recipient caps. Required outside `NODE_ENV=test`, at least 32 bytes, never
 * echoed. Production symbol expected on `Config`: `identityTokenHmacSecret?: string`
 * (undefined only under test when unset).
 */
describe('IDENTITY_TOKEN_HMAC_SECRET (043 task 6.7b, Q93)', () => {
  const deployed = (
    overrides: Record<string, string | undefined> = {},
  ): Record<string, string | undefined> =>
    env({
      NODE_ENV: 'production',
      EMAIL_PROVIDER: 'none',
      // 048 D3: the origin of BETTER_AUTH_URL is one of ALLOWED_ORIGINS.
      BETTER_AUTH_URL: 'https://app.tayzu.test',
      ...overrides,
    });
  const field = (config: Config, name: string): unknown =>
    (config as unknown as Record<string, unknown>)[name];

  it('a deployed environment starts with a 32-byte secret and exposes it', () => {
    const exactly32 = 'k'.repeat(32);
    const config = loadConfig(deployed({ IDENTITY_TOKEN_HMAC_SECRET: exactly32 }));
    expect(field(config, 'identityTokenHmacSecret')).toBe(exactly32);
  });

  it.each([undefined, '', '   '])(
    'a deployed environment with the secret %j fails startup naming the variable',
    (value) => {
      const error = thrown(() => loadConfig(deployed({ IDENTITY_TOKEN_HMAC_SECRET: value })));
      expect(error.message).toContain('IDENTITY_TOKEN_HMAC_SECRET');
    },
  );

  it('a deployed environment with a secret under 32 bytes fails without echoing it', () => {
    const short = 'k'.repeat(31);
    const error = thrown(() => loadConfig(deployed({ IDENTITY_TOKEN_HMAC_SECRET: short })));
    expect(error.message).toContain('IDENTITY_TOKEN_HMAC_SECRET');
    expect(error.message).not.toContain(short);
  });

  it('the test configuration needs no secret', () => {
    const config = loadConfig(env({ NODE_ENV: 'test', IDENTITY_TOKEN_HMAC_SECRET: undefined }));
    expect(field(config, 'identityTokenHmacSecret')).toBeUndefined();
  });
});

/**
 * `043` task 6.9 (design D5, Resolved decisions Q15 and `002` Q39): a disabled or zero
 * invitation cap fails startup. Each cap is a max/window pair that follows the
 * `limitWithDefaults` positive-integer pattern: the defaults are enabled in code and the
 * environment only tunes them.
 *
 * Production symbols expected on `Config` (`apps/api/src/config.ts`):
 * - `invitationTenantCap: { max: number; windowSeconds: number }` (exists; 30 per hour),
 *   from `INVITATION_TENANT_RATE_LIMIT_MAX` and `INVITATION_TENANT_RATE_LIMIT_WINDOW_SECONDS`;
 * - `invitationRecipientCap: { max: number; windowSeconds: number }` (new; 3 per 24 hours),
 *   from `INVITATION_RECIPIENT_RATE_LIMIT_MAX` and
 *   `INVITATION_RECIPIENT_RATE_LIMIT_WINDOW_SECONDS`.
 * The global kill switch is a boolean, not a cap (6.8), and the notice cap is 6.12's case.
 */
describe('a disabled or zero invitation cap fails startup (043 task 6.9, Q15, 002 Q39)', () => {
  const CAPS = [
    {
      key: 'invitationTenantCap',
      max: 'INVITATION_TENANT_RATE_LIMIT_MAX',
      window: 'INVITATION_TENANT_RATE_LIMIT_WINDOW_SECONDS',
      defaults: { max: 30, windowSeconds: 3600 },
    },
    {
      key: 'invitationRecipientCap',
      max: 'INVITATION_RECIPIENT_RATE_LIMIT_MAX',
      window: 'INVITATION_RECIPIENT_RATE_LIMIT_WINDOW_SECONDS',
      defaults: { max: 3, windowSeconds: 86_400 },
    },
  ] as const;

  const read = (config: Config, key: string): unknown =>
    (config as unknown as Record<string, unknown>)[key];

  it.each(CAPS)('$key is enabled by default in code', ({ key, defaults }) => {
    expect(read(loadConfig(env()), key)).toEqual(defaults);
  });

  it.each(CAPS)('$key is only tuned by the environment', ({ key, max, window }) => {
    expect(read(loadConfig(env({ [max]: '7', [window]: '120' })), key)).toEqual({
      max: 7,
      windowSeconds: 120,
    });
  });

  it.each(
    CAPS.flatMap(({ max, window }) =>
      [max, window].flatMap((name) =>
        ['0', '-1', 'false', 'off', 'disabled', 'abc', '', '1.5'].map(
          (value) => [name, value] as const,
        ),
      ),
    ),
  )('%s=%j (disabled or zero) fails startup naming the variable', (name, value) => {
    const error = thrown(() => loadConfig(env({ [name]: value })));
    expect(error.message).toContain(name);
  });
});

/**
 * `043` task 6.12 (Resolved decision Q58): the per-tenant notice cap is a max/window pair
 * with its enabled default (60 per hour) in code; a zero or disabled value fails startup.
 *
 * Production symbols expected on `Config` (`apps/api/src/config.ts`):
 * - `noticeTenantCap: { max: number; windowSeconds: number }` (60 per hour), from
 *   `NOTICE_TENANT_RATE_LIMIT_MAX` and `NOTICE_TENANT_RATE_LIMIT_WINDOW_SECONDS`.
 */
describe('a zero notice cap fails startup (043 task 6.12, Q58, 002 Q39)', () => {
  const read = (config: Config): unknown =>
    (config as unknown as Record<string, unknown>)['noticeTenantCap'];

  it('noticeTenantCap is enabled by default in code', () => {
    expect(read(loadConfig(env()))).toEqual({ max: 60, windowSeconds: 3600 });
  });

  it('noticeTenantCap is only tuned by the environment', () => {
    expect(
      read(
        loadConfig(
          env({
            NOTICE_TENANT_RATE_LIMIT_MAX: '7',
            NOTICE_TENANT_RATE_LIMIT_WINDOW_SECONDS: '120',
          }),
        ),
      ),
    ).toEqual({ max: 7, windowSeconds: 120 });
  });

  it.each(
    ['NOTICE_TENANT_RATE_LIMIT_MAX', 'NOTICE_TENANT_RATE_LIMIT_WINDOW_SECONDS'].flatMap((name) =>
      ['0', '-1', 'false', 'off', 'disabled', 'abc', '', '1.5'].map(
        (value) => [name, value] as const,
      ),
    ),
  )('%s=%j (disabled or zero) fails startup naming the variable', (name, value) => {
    const error = thrown(() => loadConfig(env({ [name]: value })));
    expect(error.message).toContain(name);
  });
});

/**
 * `043` task 9.5 (Resolved decision Q44): the per-key rate limit of a machine credential is a
 * max/window pair with its enabled default (60 verifications per hour) in code; a zero or
 * disabled value fails startup.
 *
 * Production symbols expected on `Config` (`apps/api/src/config.ts`):
 * - `machineCredentialRateLimit: { max: number; windowSeconds: number }` (60 per 3600 s), from
 *   `MACHINE_CREDENTIAL_RATE_LIMIT_MAX` and `MACHINE_CREDENTIAL_RATE_LIMIT_WINDOW_SECONDS`,
 *   through `limitWithDefaults`.
 */
describe('a zero machine-credential rate limit fails startup (043 task 9.5, Q44, 002 Q39)', () => {
  const read = (config: Config): unknown =>
    (config as unknown as Record<string, unknown>)['machineCredentialRateLimit'];

  it('machineCredentialRateLimit is enabled by default in code: 60 per hour', () => {
    expect(read(loadConfig(env()))).toEqual({ max: 60, windowSeconds: 3600 });
  });

  it('machineCredentialRateLimit is only tuned by the environment', () => {
    expect(
      read(
        loadConfig(
          env({
            MACHINE_CREDENTIAL_RATE_LIMIT_MAX: '7',
            MACHINE_CREDENTIAL_RATE_LIMIT_WINDOW_SECONDS: '120',
          }),
        ),
      ),
    ).toEqual({ max: 7, windowSeconds: 120 });
  });

  it.each(
    ['MACHINE_CREDENTIAL_RATE_LIMIT_MAX', 'MACHINE_CREDENTIAL_RATE_LIMIT_WINDOW_SECONDS'].flatMap(
      (name) =>
        ['0', '-1', 'false', 'off', 'disabled', 'abc', '', '1.5'].map(
          (value) => [name, value] as const,
        ),
    ),
  )('%s=%j (disabled or zero) fails startup naming the variable', (name, value) => {
    const error = thrown(() => loadConfig(env({ [name]: value })));
    expect(error.message).toContain(name);
  });
});

/**
 * `043` task 9.5d (Resolved decision Q56): a tenant holds at most 200 non-revoked credentials,
 * a single cap parsed with `optionalPositiveInt`, its default in code; a zero or disabled value
 * fails startup.
 *
 * Production symbols expected on `Config` (`apps/api/src/config.ts`):
 * - `credentialCap: number` (200 by default), from `CREDENTIAL_CAP`.
 */
describe('a zero or disabled credential cap fails startup (043 task 9.5d, Q56, 002 Q39)', () => {
  const read = (config: Config): unknown =>
    (config as unknown as Record<string, unknown>)['credentialCap'];

  it('credentialCap is 200 by default in code', () => {
    expect(read(loadConfig(env()))).toBe(200);
  });

  it('credentialCap is only tuned by the environment', () => {
    expect(read(loadConfig(env({ CREDENTIAL_CAP: '25' })))).toBe(25);
  });

  it.each(['0', '-1', 'false', 'off', 'disabled', 'abc', '', '1.5'])(
    'CREDENTIAL_CAP=%j (disabled or zero) fails startup naming the variable',
    (value) => {
      const error = thrown(() => loadConfig(env({ CREDENTIAL_CAP: value })));
      expect(error.message).toContain('CREDENTIAL_CAP');
    },
  );
});

/**
 * `043` task 10.8 (Resolved decision Q56): a tenant holds at most 50 service accounts, a single
 * cap parsed with `optionalPositiveInt`, its default in code; a zero or disabled value fails
 * startup.
 *
 * Production symbols expected on `Config` (`apps/api/src/config.ts`):
 * - `serviceAccountCap: number` (50 by default), from `SERVICE_ACCOUNT_CAP`.
 */
describe('a zero or disabled service-account cap fails startup (043 task 10.8, Q56, 002 Q39)', () => {
  const read = (config: Config): unknown =>
    (config as unknown as Record<string, unknown>)['serviceAccountCap'];

  it('serviceAccountCap is 50 by default in code', () => {
    expect(read(loadConfig(env()))).toBe(50);
  });

  it('serviceAccountCap is only tuned by the environment', () => {
    expect(read(loadConfig(env({ SERVICE_ACCOUNT_CAP: '7' })))).toBe(7);
  });

  it.each(['0', '-1', 'false', 'off', 'disabled', 'abc', '', '1.5'])(
    'SERVICE_ACCOUNT_CAP=%j (disabled or zero) fails startup naming the variable',
    (value) => {
      const error = thrown(() => loadConfig(env({ SERVICE_ACCOUNT_CAP: value })));
      expect(error.message).toContain('SERVICE_ACCOUNT_CAP');
    },
  );
});

describe('MOUNT_IDENTITY_ROUTES parsing (task 14.3, design D15)', () => {
  it('is off when unset', () => {
    expect(loadConfig(env()).mountIdentityRoutes).toBe(false);
  });

  it('is on for the exact value true', () => {
    expect(loadConfig(env({ MOUNT_IDENTITY_ROUTES: 'true' })).mountIdentityRoutes).toBe(true);
  });

  it('is off for the exact value false', () => {
    expect(loadConfig(env({ MOUNT_IDENTITY_ROUTES: 'false' })).mountIdentityRoutes).toBe(false);
  });

  it.each(['1', 'yes', 'TRUE', 'True', 'on', '', '  '])(
    'MOUNT_IDENTITY_ROUTES=%j is malformed and fails startup naming the variable',
    (value) => {
      const error = thrown(() => loadConfig(env({ MOUNT_IDENTITY_ROUTES: value })));
      expect(error.message).toContain('MOUNT_IDENTITY_ROUTES');
    },
  );

  it('is wired through createAppFromEnv to the accept route: absent by default, registered when true', async () => {
    const local = {
      DATABASE_URL: 'postgres://tayzu_app:app-pw-s3cret@127.0.0.1:1/tayzu?sslmode=verify-full',
      AUTH_DATABASE_URL:
        'postgres://tayzu_auth:auth-pw-s3cret@127.0.0.1:1/tayzu?sslmode=verify-full',
      NODE_ENV: 'test',
    };
    const closed = await createAppFromEnv(env(local));
    const open = await createAppFromEnv(env({ ...local, MOUNT_IDENTITY_ROUTES: 'true' }));
    try {
      const accept = { method: 'POST', url: '/v1/auth/invitations/accept' } as const;
      expect(closed.app.hasRoute(accept)).toBe(false);
      expect(open.app.hasRoute(accept)).toBe(true);
    } finally {
      await closed.close();
      await open.close();
    }
  });
});

/**
 * `043` task 14.20 (Resolved decisions Q138 and Q140; `002` VCDM M13): the limiters of the
 * accept route and of the re-authorization callback take their defaults from `config.ts`,
 * each 10 per 60 seconds through `limitWithDefaults`.
 *
 * Production symbols expected on `Config` (`apps/api/src/config.ts`):
 * - `invitationAcceptRateLimit: { max: number; windowSeconds: number }`, from
 *   `INVITATION_ACCEPT_RATE_LIMIT_MAX` and `INVITATION_ACCEPT_RATE_LIMIT_WINDOW_SECONDS`;
 * - `reauthorizationCallbackRateLimit: { max: number; windowSeconds: number }`, from
 *   `REAUTHORIZATION_CALLBACK_RATE_LIMIT_MAX` and
 *   `REAUTHORIZATION_CALLBACK_RATE_LIMIT_WINDOW_SECONDS`.
 */
describe('accept and re-authorization callback limits (043 task 14.20, Q138, Q140)', () => {
  const LIMITS = [
    {
      key: 'invitationAcceptRateLimit',
      max: 'INVITATION_ACCEPT_RATE_LIMIT_MAX',
      window: 'INVITATION_ACCEPT_RATE_LIMIT_WINDOW_SECONDS',
    },
    {
      key: 'reauthorizationCallbackRateLimit',
      max: 'REAUTHORIZATION_CALLBACK_RATE_LIMIT_MAX',
      window: 'REAUTHORIZATION_CALLBACK_RATE_LIMIT_WINDOW_SECONDS',
    },
  ] as const;

  const read = (config: Config, key: string): unknown =>
    (config as unknown as Record<string, unknown>)[key];

  it.each(LIMITS)('$key defaults to 10 per 60 seconds', ({ key }) => {
    expect(read(loadConfig(env()), key)).toEqual({ max: 10, windowSeconds: 60 });
  });

  it.each(LIMITS)('$key is tuned by its two variables', ({ key, max, window }) => {
    expect(read(loadConfig(env({ [max]: '7', [window]: '120' })), key)).toEqual({
      max: 7,
      windowSeconds: 120,
    });
  });

  it.each(LIMITS)('$key tunes the maximum alone', ({ key, max }) => {
    expect(read(loadConfig(env({ [max]: '4' })), key)).toEqual({ max: 4, windowSeconds: 60 });
  });

  it.each(
    LIMITS.flatMap(({ max, window }) =>
      [max, window].flatMap((name) =>
        ['0', '-1', 'abc', '', '1.5', 'off'].map((value) => [name, value] as const),
      ),
    ),
  )('%s=%j (malformed) fails startup naming the variable', (name, value) => {
    const error = thrown(() => loadConfig(env({ [name]: value })));
    expect(error.message).toContain(name);
  });
});

/**
 * `044` task 4.2 (design D9, Q20, Q23, Q28): the reset limits, the recovery caps and the
 * minimum response time.
 *
 * Production symbols expected on `Config` (`apps/api/src/config.ts`), every limit shaped
 * `{ max: number; windowSeconds: number }`:
 * - `passwordResetRequestRateLimit` (`PASSWORD_RESET_REQUEST_RATE_LIMIT_MAX` / `_WINDOW_SECONDS`)
 * - `passwordResetConfirmRateLimit` (`PASSWORD_RESET_CONFIRM_RATE_LIMIT_*`)
 * - `passwordResetRecipientCap` (`PASSWORD_RESET_RECIPIENT_RATE_LIMIT_*`)
 * - `passwordResetIpCap` (`PASSWORD_RESET_IP_RATE_LIMIT_*`)
 * - `passwordResetGlobalCap` (`PASSWORD_RESET_GLOBAL_RATE_LIMIT_*`)
 * - `recoveryNoticeRecipientCap` (`RECOVERY_NOTICE_RECIPIENT_RATE_LIMIT_*`)
 * - `accountCreatedNoticeTenantCap` (`ACCOUNT_CREATED_NOTICE_TENANT_RATE_LIMIT_*`)
 * - `accountCreatedNoticeGlobalCap` (`ACCOUNT_CREATED_NOTICE_GLOBAL_RATE_LIMIT_*`)
 * - `passwordResetMinResponseMs: number` (`PASSWORD_RESET_MIN_RESPONSE_MS`)
 */
describe('reset limits, recovery caps and minimum response (044 task 4.2, D9)', () => {
  const LIMITS = [
    {
      key: 'passwordResetRequestRateLimit',
      prefix: 'PASSWORD_RESET_REQUEST',
      defaults: { max: 10, windowSeconds: 60 },
    },
    {
      key: 'passwordResetConfirmRateLimit',
      prefix: 'PASSWORD_RESET_CONFIRM',
      defaults: { max: 10, windowSeconds: 60 },
    },
    {
      key: 'passwordResetRecipientCap',
      prefix: 'PASSWORD_RESET_RECIPIENT',
      defaults: { max: 5, windowSeconds: 3600 },
    },
    {
      key: 'passwordResetIpCap',
      prefix: 'PASSWORD_RESET_IP',
      defaults: { max: 10, windowSeconds: 3600 },
    },
    {
      key: 'passwordResetGlobalCap',
      prefix: 'PASSWORD_RESET_GLOBAL',
      defaults: { max: 600, windowSeconds: 3600 },
    },
    {
      key: 'recoveryNoticeRecipientCap',
      prefix: 'RECOVERY_NOTICE_RECIPIENT',
      defaults: { max: 10, windowSeconds: 86_400 },
    },
    {
      key: 'accountCreatedNoticeTenantCap',
      prefix: 'ACCOUNT_CREATED_NOTICE_TENANT',
      defaults: { max: 20, windowSeconds: 86_400 },
    },
    {
      key: 'accountCreatedNoticeGlobalCap',
      prefix: 'ACCOUNT_CREATED_NOTICE_GLOBAL',
      defaults: { max: 1000, windowSeconds: 86_400 },
    },
  ] as const;

  const read = (config: Config, key: string): unknown =>
    (config as unknown as Record<string, unknown>)[key];

  describe('every default equals design D9', () => {
    it.each(LIMITS)('$key defaults to its D9 value', ({ key, defaults }) => {
      expect(read(loadConfig(env()), key)).toEqual(defaults);
    });

    it('PASSWORD_RESET_MIN_RESPONSE_MS defaults to 400', () => {
      expect(read(loadConfig(env()), 'passwordResetMinResponseMs')).toBe(400);
    });

    it.each(LIMITS)('$key is tuned by its two variables', ({ key, prefix }) => {
      const config = loadConfig(
        env({ [`${prefix}_RATE_LIMIT_MAX`]: '7', [`${prefix}_RATE_LIMIT_WINDOW_SECONDS`]: '120' }),
      );
      expect(read(config, key)).toEqual({ max: 7, windowSeconds: 120 });
    });
  });

  describe('a zero, negative or non-integer value fails startup', () => {
    it.each(
      LIMITS.flatMap(({ prefix }) =>
        ['MAX', 'WINDOW_SECONDS'].flatMap((suffix) =>
          ['0', '-1', 'abc', '', '1.5', 'off'].map(
            (value) => [`${prefix}_RATE_LIMIT_${suffix}`, value] as const,
          ),
        ),
      ),
    )('%s=%j fails startup naming the variable and not the value', (name, value) => {
      const error = thrown(() => loadConfig(env({ [name]: value })));
      expect(error.message).toContain(name);
      if (value !== '') {
        expect(error.message).not.toContain(value);
      }
    });
  });

  describe('PASSWORD_RESET_MIN_RESPONSE_MS outside 1..5000 fails startup', () => {
    it.each(['1', '400', '5000'])('%s is accepted', (value) => {
      const config = loadConfig(env({ PASSWORD_RESET_MIN_RESPONSE_MS: value }));
      expect(read(config, 'passwordResetMinResponseMs')).toBe(Number(value));
    });

    it.each(['0', '5001', '-1', '100000', 'abc', '', '1.5'])(
      '%j fails startup naming the variable',
      (value) => {
        const error = thrown(() => loadConfig(env({ PASSWORD_RESET_MIN_RESPONSE_MS: value })));
        expect(error.message).toContain('PASSWORD_RESET_MIN_RESPONSE_MS');
      },
    );
  });

  describe('scenario: A zero limit fails startup', () => {
    it('PASSWORD_RESET_REQUEST_RATE_LIMIT_MAX=0 fails startup', () => {
      const error = thrown(() => loadConfig(env({ PASSWORD_RESET_REQUEST_RATE_LIMIT_MAX: '0' })));
      expect(error.message).toContain('PASSWORD_RESET_REQUEST_RATE_LIMIT_MAX');
    });
  });
});

/**
 * Task 5.2 of `045-org-deletion-and-data-retention` (design D1 "Phase 1, request", Resolved
 * decision Q21): the deletion window is between 7 and 14 days, configurable, validated at
 * startup, 14 by default. The design names no variable; this test expects
 * `ORG_DELETION_WINDOW_DAYS` read into `orgDeletionWindowDays: number`.
 */
describe('the org-deletion window (045 task 5.2, D1, Q21)', () => {
  const read = (config: Config): unknown =>
    (config as unknown as Record<string, unknown>)['orgDeletionWindowDays'];

  it('defaults to 14 days', () => {
    expect(read(loadConfig(env()))).toBe(14);
  });

  it.each(['7', '10', '14'])('%s days is accepted', (value) => {
    expect(read(loadConfig(env({ ORG_DELETION_WINDOW_DAYS: value })))).toBe(Number(value));
  });

  it.each(['6', '15', '0', '-7', '1.5', 'abc', ''])(
    'ORG_DELETION_WINDOW_DAYS=%j fails startup naming the variable',
    (value) => {
      const error = thrown(() => loadConfig(env({ ORG_DELETION_WINDOW_DAYS: value })));
      expect(error.message).toContain('ORG_DELETION_WINDOW_DAYS');
    },
  );
});

/**
 * Task 4.1 of `003-catalog-ui-core` (design D9 "Setting", Resolved decision Q21): the
 * optional `WEB_DIST_DIR` is the absolute path of the Vite build. Unset, the API runs
 * alone. Set, startup fails unless it is an absolute path to a readable directory
 * containing `index.html`, and the error names the variable, never its value.
 *
 * Production symbol expected on `Config` (`apps/api/src/config.ts`), following the
 * optional-field convention of `betterAuthUrl` and `sso` (absent, not `undefined`, when
 * unset): `readonly webDistDir?: string`, read synchronously by `loadConfig`.
 *
 * Every rejected path carries the marker `web-dist-marker-q21`, so a message that echoes
 * the value, or any part of it, is caught.
 */
describe('WEB_DIST_DIR (003 task 4.1, D9, Q21)', () => {
  const MARKER = 'web-dist-marker-q21';
  const read = (config: Config): unknown =>
    (config as unknown as Record<string, unknown>)['webDistDir'];

  let scratch: string;
  let validBuild: string;
  let buildWithoutIndex: string;
  let buildWithIndexDirectory: string;
  let plainFile: string;

  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), `${MARKER}-`));
    validBuild = join(scratch, `${MARKER}-valid`);
    mkdirSync(validBuild);
    writeFileSync(join(validBuild, 'index.html'), '<!doctype html><title>t</title>');
    buildWithoutIndex = join(scratch, `${MARKER}-no-index`);
    mkdirSync(buildWithoutIndex);
    writeFileSync(join(buildWithoutIndex, 'theme-init.js'), '');
    buildWithIndexDirectory = join(scratch, `${MARKER}-index-is-a-directory`);
    mkdirSync(join(buildWithIndexDirectory, 'index.html'), { recursive: true });
    plainFile = join(scratch, `${MARKER}-a-file`);
    writeFileSync(plainFile, '<!doctype html>');
  });

  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  /** The startup error names `WEB_DIST_DIR` and holds neither the value nor its marker. */
  function expectRejected(value: string): void {
    const error = thrown(() => loadConfig(env({ WEB_DIST_DIR: value })));
    expect(error.message).toContain('WEB_DIST_DIR');
    expect(error.message).not.toContain(value);
    expect(error.message).not.toContain(MARKER);
  }

  it('unset: the config has no webDistDir', () => {
    const config = loadConfig(env());
    expect(Object.hasOwn(config, 'webDistDir')).toBe(false);
    expect(read(config)).toBeUndefined();
  });

  it('an absolute path to a readable directory containing index.html is accepted as is', () => {
    expect(read(loadConfig(env({ WEB_DIST_DIR: validBuild })))).toBe(validBuild);
  });

  it.each([`${MARKER}/dist`, `./${MARKER}/dist`, `../${MARKER}`])(
    'a relative path (%j) fails startup naming the variable, not the value',
    (value) => {
      expectRejected(value);
    },
  );

  it('an empty value is set and not absolute, so it fails startup naming the variable', () => {
    const error = thrown(() => loadConfig(env({ WEB_DIST_DIR: '' })));
    expect(error.message).toContain('WEB_DIST_DIR');
  });

  it('a directory that does not exist fails startup naming the variable, not the value', () => {
    expectRejected(join(scratch, `${MARKER}-missing`, 'dist'));
  });

  it('a directory without index.html fails startup naming the variable, not the value', () => {
    expectRejected(buildWithoutIndex);
  });

  it('a directory whose index.html is not a file fails startup naming the variable, not the value', () => {
    expectRejected(buildWithIndexDirectory);
  });

  it('a path to a file instead of a directory fails startup naming the variable, not the value', () => {
    expectRejected(plainFile);
  });
});

/**
 * `048` task 3.1 (design D2, Resolved decision Q6), scenario "Startup fails without the
 * proxy trust outside the test environment":
 *
 * - **WHEN** the platform starts with `NODE_ENV` other than `test` and without the hop
 *   count or the ranges, or with a malformed range
 * - **THEN** startup fails with a message that names only the variable
 *
 * Design D2: `TRUST_PROXY_HOPS` is an integer from 1 to 5; `TRUST_PROXY_CIDRS` is a
 * comma-separated list of IPv4 or IPv6 CIDR blocks, a bare address accepted as a `/32` or
 * `/128`. Outside `NODE_ENV=test` both are required; under test, both unset keeps the list
 * `['loopback', 'linklocal', 'uniquelocal']`, both set is honoured, and one set without the
 * other fails in every environment.
 *
 * ## Production symbol expected
 *
 * ```ts
 * // apps/api/src/config.ts
 * interface Config {
 *   // `{ hops, cidrs }` when both variables are set (the input of `createTrustProxy`,
 *   // design D2); the default list only under test when both are unset.
 *   readonly trustProxy:
 *     | { readonly hops: number; readonly cidrs: readonly string[] }
 *     | readonly ['loopback', 'linklocal', 'uniquelocal'];
 * }
 * ```
 *
 * A bare address may be kept as written or completed with `/32` or `/128`: the tests
 * compare the blocks after completing a bare address the same way.
 */
describe('TRUST_PROXY_HOPS and TRUST_PROXY_CIDRS (048 task 3.1, design D2, Q6)', () => {
  const HOPS = 'TRUST_PROXY_HOPS';
  const CIDRS = 'TRUST_PROXY_CIDRS';
  const EVERY_ENVIRONMENT = ['test', 'production'] as const;
  const OUTSIDE_TEST = ['production', 'staging', 'development'] as const;

  const proxy = (
    nodeEnv: string,
    overrides: Record<string, string | undefined> = {},
  ): Record<string, string | undefined> =>
    env({
      NODE_ENV: nodeEnv,
      EMAIL_PROVIDER: 'none',
      BETTER_AUTH_URL: 'https://app.tayzu.test',
      ALLOWED_ORIGINS: 'https://app.tayzu.test',
      ...overrides,
    });
  const trustOf = (config: Config): unknown =>
    (config as unknown as Record<string, unknown>)['trustProxy'];
  /** A block as `address/prefix`: a bare address completed as a `/32` or `/128`. */
  const block = (entry: string): string =>
    entry.includes('/') ? entry : `${entry}/${isIPv6(entry) ? '128' : '32'}`;
  function expectTrust(config: Config, hops: number, cidrs: readonly string[]): void {
    const trust = trustOf(config) as { hops?: unknown; cidrs?: unknown } | undefined;
    expect(trust, 'config.trustProxy is { hops, cidrs }').toBeTypeOf('object');
    expect(Object.keys(trust ?? {}).sort()).toEqual(['cidrs', 'hops']);
    expect(trust?.hops).toBe(hops);
    expect(Array.isArray(trust?.cidrs)).toBe(true);
    expect((trust?.cidrs as string[]).map(block)).toEqual(cidrs.map(block));
  }

  describe('hops from 1 to 5 are accepted in every environment', () => {
    it.each(
      EVERY_ENVIRONMENT.flatMap((nodeEnv) =>
        ['1', '2', '3', '4', '5'].map((hops) => [hops, nodeEnv] as const),
      ),
    )('TRUST_PROXY_HOPS=%s (NODE_ENV=%s)', (hops, nodeEnv) => {
      const config = loadConfig(proxy(nodeEnv, { [HOPS]: hops, [CIDRS]: '10.0.0.0/16' }));
      expectTrust(config, Number(hops), ['10.0.0.0/16']);
    });
  });

  describe('IPv4 and IPv6 blocks and bare addresses are accepted in every environment', () => {
    const accepted: readonly (readonly [string, string, readonly string[]])[] = [
      ['one IPv4 block', '10.0.0.0/16', ['10.0.0.0/16']],
      [
        'several IPv4 blocks',
        '10.0.0.0/8,172.16.0.0/12,192.168.0.0/16',
        ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'],
      ],
      ['one IPv6 block', 'fd00::/8', ['fd00::/8']],
      [
        'IPv6 and IPv4 blocks together',
        '2001:db8::/32,10.0.0.0/16',
        ['2001:db8::/32', '10.0.0.0/16'],
      ],
      ['a bare IPv4 address', '10.0.4.2', ['10.0.4.2']],
      ['a bare IPv6 address', '::1', ['::1']],
      ['a bare address next to a block', '10.0.4.2,fd00::/8', ['10.0.4.2', 'fd00::/8']],
      ['the CI loopback list', '127.0.0.1/32,::1/128', ['127.0.0.1/32', '::1/128']],
    ];

    it.each(
      EVERY_ENVIRONMENT.flatMap((nodeEnv) =>
        accepted.map(([label, value, cidrs]) => [label, nodeEnv, value, cidrs] as const),
      ),
    )('%s (NODE_ENV=%s)', (_label, nodeEnv, value, cidrs) => {
      const config = loadConfig(proxy(nodeEnv, { [HOPS]: '1', [CIDRS]: value }));
      expectTrust(config, 1, cidrs);
    });
  });

  describe('zero, six, fractional and other malformed hops are refused in every environment', () => {
    it.each(
      EVERY_ENVIRONMENT.flatMap((nodeEnv) =>
        ['0', '6', '1.5', '2.5', '-1', '10', 'abc', 'one', '', '   '].map(
          (hops) => [hops, nodeEnv] as const,
        ),
      ),
    )('TRUST_PROXY_HOPS=%j fails startup naming the variable (NODE_ENV=%s)', (hops, nodeEnv) => {
      const error = thrown(() =>
        loadConfig(proxy(nodeEnv, { [HOPS]: hops, [CIDRS]: '10.0.0.0/16' })),
      );
      expect(error.message).toContain(HOPS);
      expect(error.message).not.toContain(CIDRS);
    });
  });

  describe('a malformed block is refused in every environment', () => {
    const malformed: readonly (readonly [string, string])[] = [
      ['an IPv4 prefix over 32', '10.0.0.0/33'],
      ['an IPv6 prefix over 128', '::1/129'],
      ['a negative prefix', '10.0.0.0/-1'],
      ['a non-numeric prefix', 'fe80::/abc'],
      ['an empty prefix', '10.0.0.0/'],
      ['two prefixes', '10.0.0.0/8/8'],
      ['an octet over 255', '10.0.0.256/8'],
      ['a three-octet address', '10.0.0/8'],
      ['a word', 'not-a-cidr'],
      ['a host name', 'localhost'],
      ['a malformed block after a valid one', '10.0.0.0/16,bogus'],
      ['an empty value', ''],
      ['a blank value', '   '],
      ['only separators', ' , '],
    ];

    it.each(
      EVERY_ENVIRONMENT.flatMap((nodeEnv) =>
        malformed.map(([label, value]) => [label, nodeEnv, value] as const),
      ),
    )('%s fails startup naming the variable (NODE_ENV=%s)', (_label, nodeEnv, value) => {
      const error = thrown(() => loadConfig(proxy(nodeEnv, { [HOPS]: '1', [CIDRS]: value })));
      expect(error.message).toContain(CIDRS);
      expect(error.message).not.toContain(HOPS);
    });
  });

  describe('one variable without the other is refused in every environment', () => {
    it.each(EVERY_ENVIRONMENT)(
      'TRUST_PROXY_HOPS without TRUST_PROXY_CIDRS fails naming TRUST_PROXY_CIDRS (NODE_ENV=%s)',
      (nodeEnv) => {
        const error = thrown(() => loadConfig(proxy(nodeEnv, { [HOPS]: '1', [CIDRS]: undefined })));
        expect(error.message).toContain(CIDRS);
      },
    );

    it.each(EVERY_ENVIRONMENT)(
      'TRUST_PROXY_CIDRS without TRUST_PROXY_HOPS fails naming TRUST_PROXY_HOPS (NODE_ENV=%s)',
      (nodeEnv) => {
        const error = thrown(() =>
          loadConfig(proxy(nodeEnv, { [HOPS]: undefined, [CIDRS]: '10.0.0.0/16' })),
        );
        expect(error.message).toContain(HOPS);
      },
    );
  });

  describe('scenario: Startup fails without the proxy trust outside the test environment', () => {
    it.each(OUTSIDE_TEST)(
      'both variables unset fail startup naming the variable (NODE_ENV=%s)',
      (nodeEnv) => {
        const error = thrown(() =>
          loadConfig(proxy(nodeEnv, { [HOPS]: undefined, [CIDRS]: undefined })),
        );
        expect(error.message).toMatch(/TRUST_PROXY_(HOPS|CIDRS)/);
      },
    );

    it.each(OUTSIDE_TEST)(
      'the hop count missing fails startup naming the variable (NODE_ENV=%s)',
      (nodeEnv) => {
        const error = thrown(() =>
          loadConfig(proxy(nodeEnv, { [HOPS]: undefined, [CIDRS]: '10.0.0.0/16' })),
        );
        expect(error.message).toContain(HOPS);
      },
    );

    it.each(OUTSIDE_TEST)(
      'the ranges missing fail startup naming the variable (NODE_ENV=%s)',
      (nodeEnv) => {
        const error = thrown(() => loadConfig(proxy(nodeEnv, { [HOPS]: '1', [CIDRS]: undefined })));
        expect(error.message).toContain(CIDRS);
      },
    );

    it.each(OUTSIDE_TEST)(
      'a malformed range fails startup naming the variable (NODE_ENV=%s)',
      (nodeEnv) => {
        const error = thrown(() =>
          loadConfig(proxy(nodeEnv, { [HOPS]: '1', [CIDRS]: '10.0.0.0/33' })),
        );
        expect(error.message).toContain(CIDRS);
      },
    );

    it('a valid production configuration starts with the configured trust', () => {
      const config = loadConfig(
        proxy('production', { [HOPS]: '2', [CIDRS]: '10.0.0.0/16,fd00::/8' }),
      );
      expectTrust(config, 2, ['10.0.0.0/16', 'fd00::/8']);
    });
  });

  describe('under NODE_ENV=test', () => {
    it('both unset default to the loopback, link-local and unique-local list', () => {
      const config = loadConfig(proxy('test', { [HOPS]: undefined, [CIDRS]: undefined }));
      expect(trustOf(config)).toEqual(['loopback', 'linklocal', 'uniquelocal']);
    });

    it('both set are honoured', () => {
      const config = loadConfig(
        proxy('test', { [HOPS]: '3', [CIDRS]: '10.0.0.0/16,2001:db8::/32' }),
      );
      expectTrust(config, 3, ['10.0.0.0/16', '2001:db8::/32']);
    });
  });

  describe('an error names only the variable, never a value', () => {
    const MARKER_RANGE = '198.51.100.77';
    const rejected: readonly (readonly [
      string,
      string,
      Record<string, string | undefined>,
      string,
    ])[] = [
      ['a fractional hop count', 'production', { [HOPS]: '4.75', [CIDRS]: '10.0.0.0/16' }, '4.75'],
      ['a large hop count', 'production', { [HOPS]: '777', [CIDRS]: '10.0.0.0/16' }, '777'],
      [
        'a word as hop count',
        'test',
        { [HOPS]: 'markerhops', [CIDRS]: '10.0.0.0/16' },
        'markerhops',
      ],
      [
        'an out-of-range prefix',
        'production',
        { [HOPS]: '1', [CIDRS]: `${MARKER_RANGE}/33` },
        MARKER_RANGE,
      ],
      ['a host name', 'test', { [HOPS]: '1', [CIDRS]: 'marker-host.invalid' }, 'marker-host'],
      [
        'a malformed block after a valid one',
        'production',
        { [HOPS]: '1', [CIDRS]: `${MARKER_RANGE}/24,marker-block` },
        'marker-block',
      ],
      [
        'the ranges alone',
        'test',
        { [HOPS]: undefined, [CIDRS]: `${MARKER_RANGE}/24` },
        MARKER_RANGE,
      ],
    ];

    it.each(rejected)('%s (NODE_ENV=%s)', (_label, nodeEnv, overrides, value) => {
      const error = thrown(() => loadConfig(proxy(nodeEnv, overrides)));
      expect(error.message).toMatch(/TRUST_PROXY_(HOPS|CIDRS)/);
      expect(error.message).not.toContain(value);
      expect(error.message).not.toContain(MARKER_RANGE);
      expect(error.message).not.toContain('10.0.0.0');
    });
  });
});

/**
 * `048` task 3.4 (design D3, Q18; auth-and-rbac scenario "An authentication base URL
 * outside the allowed origins is refused"): `loadConfig` compares
 * `new URL(BETTER_AUTH_URL).origin` with the parsed `ALLOWED_ORIGINS` whenever
 * `BETTER_AUTH_URL` is set, in every environment, test included, and throws an `Error`
 * naming both variables and no value (D3:
 * `'BETTER_AUTH_URL is malformed (its origin must be one of ALLOWED_ORIGINS).'`).
 *
 * ## Production symbols expected
 *
 * No new export: the check lives in `loadConfig` (`apps/api/src/config.ts`), and
 * `Config.betterAuthUrl` keeps the configured value.
 *
 * ## Why this fails right now
 *
 * `loadConfig` checks only the scheme of `BETTER_AUTH_URL`, so an unlisted origin starts
 * (assertion failure: "expected the call to throw").
 */
describe('BETTER_AUTH_URL origin is one of ALLOWED_ORIGINS (048 task 3.4, design D3, Q18)', () => {
  const NAME = 'BETTER_AUTH_URL';
  const ORIGINS = 'ALLOWED_ORIGINS';
  const LISTED = 'https://app.tayzu.test';
  const EVERY_ENVIRONMENT = ['test', 'production'] as const;
  const OUTSIDE_TEST = ['production', 'staging', 'development'] as const;

  const publicOrigin = (
    nodeEnv: string,
    betterAuthUrl: string | undefined,
    allowedOrigins: string = LISTED,
  ): Record<string, string | undefined> => {
    // The link base URLs stay on the first listed origin, so only BETTER_AUTH_URL is at fault.
    const linkBase = allowedOrigins.split(',')[0]?.trim() ?? LISTED;
    return env({
      NODE_ENV: nodeEnv,
      EMAIL_PROVIDER: 'none',
      BETTER_AUTH_URL: betterAuthUrl,
      ALLOWED_ORIGINS: allowedOrigins,
      INVITATION_LINK_BASE_URL: linkBase,
      PASSWORD_RESET_LINK_BASE_URL: linkBase,
    });
  };

  function expectRefused(env: Record<string, string | undefined>): Error {
    const error = thrown(() => loadConfig(env));
    expect(error.message).toContain(NAME);
    expect(error.message).toContain(ORIGINS);
    return error;
  }

  describe('scenario: An authentication base URL outside the allowed origins is refused', () => {
    const otherHost: readonly (readonly [string, string, string])[] = [
      ['another host', 'https://api.tayzu.test', LISTED],
      ['a subdomain of a listed host', 'https://auth.app.tayzu.test', LISTED],
      ['a listed host as a prefix of another host', 'https://app.tayzu.test.evil.invalid', LISTED],
      [
        'a host absent from a list of several',
        'https://api.tayzu.test',
        `${LISTED},https://admin.tayzu.test`,
      ],
    ];

    describe('a different host is refused in every environment', () => {
      it.each(
        EVERY_ENVIRONMENT.flatMap((nodeEnv) =>
          otherHost.map(([label, url, origins]) => [label, nodeEnv, url, origins] as const),
        ),
      )('%s (NODE_ENV=%s)', (_label, nodeEnv, url, origins) => {
        expectRefused(publicOrigin(nodeEnv, url, origins));
      });
    });

    const otherPort: readonly (readonly [string, string, string])[] = [
      ['a port on a listed origin without one', 'https://app.tayzu.test:8443', LISTED],
      ['no port on a listed origin with one', LISTED, `${LISTED}:8443,https://other.tayzu.test`],
      [
        'another port than the listed one',
        'https://app.tayzu.test:9443',
        `${LISTED}:8443,${LISTED}`,
      ],
    ];

    describe('a different port is refused in every environment', () => {
      it.each(
        EVERY_ENVIRONMENT.flatMap((nodeEnv) =>
          otherPort.map(([label, url, origins]) => [label, nodeEnv, url, origins] as const),
        ),
      )('%s (NODE_ENV=%s)', (_label, nodeEnv, url, origins) => {
        expectRefused(publicOrigin(nodeEnv, url, origins));
      });
    });

    describe('a different scheme is refused in every environment', () => {
      // Under test both schemes are accepted on their own, so only the origin check refuses.
      it('http BETTER_AUTH_URL with only the https origin listed (NODE_ENV=test)', () => {
        expectRefused(publicOrigin('test', 'http://app.tayzu.test', LISTED));
      });

      it('https BETTER_AUTH_URL with only the http origin listed (NODE_ENV=test)', () => {
        expectRefused(publicOrigin('test', LISTED, 'http://app.tayzu.test'));
      });

      // Outside test an http BETTER_AUTH_URL is already refused by the https rule (Q40).
      it.each(OUTSIDE_TEST)(
        'http BETTER_AUTH_URL with the https origin listed fails startup naming the variable (NODE_ENV=%s)',
        (nodeEnv) => {
          const error = thrown(() =>
            loadConfig(publicOrigin(nodeEnv, 'http://app.tayzu.test', LISTED)),
          );
          expect(error.message).toContain(NAME);
          expect(error.message).not.toContain('app.tayzu.test');
        },
      );
    });

    it.each(OUTSIDE_TEST)(
      'an unlisted origin fails startup in every deployed environment (NODE_ENV=%s)',
      (nodeEnv) => {
        expectRefused(publicOrigin(nodeEnv, 'https://api.tayzu.test', LISTED));
      },
    );
  });

  describe('a URL on an allowed origin is accepted', () => {
    const accepted: readonly (readonly [string, string, string])[] = [
      ['the bare origin', LISTED, LISTED],
      ['the origin with a trailing slash', `${LISTED}/`, LISTED],
      ['a path on the origin', `${LISTED}/api/auth`, LISTED],
      ['a nested path with a trailing slash', `${LISTED}/tayzu/api/`, LISTED],
      ['the explicit default port', 'https://app.tayzu.test:443/api', LISTED],
      ['a listed port', `${LISTED}:8443/api/auth`, `${LISTED}:8443`],
      [
        'the second listed origin',
        'https://api.tayzu.test/api/auth',
        `${LISTED}, https://api.tayzu.test`,
      ],
    ];

    it.each(
      EVERY_ENVIRONMENT.flatMap((nodeEnv) =>
        accepted.map(([label, url, origins]) => [label, nodeEnv, url, origins] as const),
      ),
    )('%s (NODE_ENV=%s)', (_label, nodeEnv, url, origins) => {
      const config = loadConfig(publicOrigin(nodeEnv, url, origins));
      expect(config.betterAuthUrl).toBe(url);
    });

    it('an http URL on an http origin is accepted under test', () => {
      const url = 'http://localhost:3000/api/auth';
      const config = loadConfig(publicOrigin('test', url, 'http://localhost:3000'));
      expect(config.betterAuthUrl).toBe(url);
    });

    it('an unset BETTER_AUTH_URL under test is not checked', () => {
      const config = loadConfig(publicOrigin('test', undefined, LISTED));
      expect(config.betterAuthUrl).toBeUndefined();
    });
  });

  describe('the error names both variables and no value', () => {
    const MARKER_URL = 'https://marker-auth.tayzu.invalid:8443/marker-path';
    const MARKER_ORIGIN = 'https://marker-allowed.tayzu.test';

    it.each(EVERY_ENVIRONMENT)('NODE_ENV=%s', (nodeEnv) => {
      const error = expectRefused(publicOrigin(nodeEnv, MARKER_URL, `${LISTED},${MARKER_ORIGIN}`));
      expect(error.message).not.toContain(MARKER_URL);
      expect(error.message).not.toContain('marker-auth');
      expect(error.message).not.toContain('8443');
      expect(error.message).not.toContain('marker-path');
      expect(error.message).not.toContain(MARKER_ORIGIN);
      expect(error.message).not.toContain('marker-allowed');
      expect(error.message).not.toContain('app.tayzu.test');
    });
  });
});

/**
 * `048` task 4.1 (design D4, Resolved decision Q9): `BETTER_AUTH_SECRETS` is the versioned
 * list `<version>:<value>[,<version>:<value>...]`, parsed by `parseAuthSecrets` of
 * `./auth-secrets.ts` (its own unit test covers the parser in depth), and the retired
 * `BETTER_AUTH_SECRET` is refused when set.
 *
 * ## Production symbols expected
 *
 * ```ts
 * // apps/api/src/config.ts
 * export interface Config {
 *   // replaces `betterAuthSecret: string`
 *   readonly betterAuthSecrets: readonly { version: number; value: string }[];
 * }
 * ```
 *
 * Spec (auth-and-rbac, "Authentication secrets are versioned and come only from the
 * host"):
 *
 * - "The retired variable is refused": WHEN the platform starts with the retired
 *   single-secret variable set, THEN startup fails, naming only that variable. D4 gives
 *   the message: `'BETTER_AUTH_SECRET is retired: set BETTER_AUTH_SECRETS instead.'`, in
 *   every environment, for a non-blank value.
 * - "A malformed list is refused": WHEN the list has a duplicated version, a negative or
 *   non-numeric version, an entry without a value, or a value under 32 characters, THEN
 *   startup fails with a message that names only the variable and no value.
 */
describe('BETTER_AUTH_SECRETS is parsed and BETTER_AUTH_SECRET is refused (048 task 4.1, design D4, Q9)', () => {
  const VARIABLE = 'BETTER_AUTH_SECRETS';
  const RETIRED = 'BETTER_AUTH_SECRET';
  const RETIRED_MESSAGE = 'BETTER_AUTH_SECRET is retired: set BETTER_AUTH_SECRETS instead.';
  const EVERY_ENVIRONMENT = ['test', 'production', 'staging', 'development'] as const;
  /** Value markers: at least 32 characters each, unique, with no English word inside. */
  const VALUE_A = 'Rq5Vx8Kz2Lm9Wt4Np7Yb1Hc6Gf3Jd0SuE';
  const VALUE_B = 'Tz6Mq1Xk8Pw3Lr5Vn9Hj2Bc7Fy4Dg0SaW';
  const VALUE_C = 'Zm2Kx7Qv4Lt9Wp1Rn6Yb3Hj8Gc5Fd0SsK';
  const RETIRED_VALUE = 'Yk4Rz9Mq2Wx7Lp5Tv1Nb8Hj3Gc6Fd0SeQ';

  const production = (
    nodeEnv: string,
    overrides: Record<string, string | undefined> = {},
  ): Record<string, string | undefined> =>
    env({
      NODE_ENV: nodeEnv,
      EMAIL_PROVIDER: 'none',
      BETTER_AUTH_URL: 'https://app.tayzu.test',
      ALLOWED_ORIGINS: 'https://app.tayzu.test',
      ...overrides,
    });
  const secretsOf = (config: Config): unknown =>
    (config as unknown as Record<string, unknown>)['betterAuthSecrets'];

  /**
   * The message names only `variable` (no other variable-like token) and no 6-character
   * fragment of any value in `raw`.
   */
  function expectNamesOnly(message: string, variable: string, raw: string): void {
    expect(message).toContain(variable);
    const tokens = message.match(/\b[A-Z][A-Z0-9_]{2,}\b/g) ?? [];
    for (const token of tokens) expect(token, `token ${token} in the message`).toBe(variable);
    for (const entry of raw.split(',')) {
      const colon = entry.indexOf(':');
      const value = (colon === -1 ? entry : entry.slice(colon + 1)).trim();
      for (let start = 0; start + 6 <= value.length; start += 1) {
        const fragment = value.slice(start, start + 6);
        expect(message, `fragment ${fragment} of a value`).not.toContain(fragment);
      }
    }
  }

  describe('the list is parsed into Config.betterAuthSecrets', () => {
    it.each(EVERY_ENVIRONMENT)('one entry is the current one (NODE_ENV=%s)', (nodeEnv) => {
      const config = loadConfig(production(nodeEnv, { [VARIABLE]: `1:${VALUE_A}` }));
      expect(secretsOf(config)).toEqual([{ version: 1, value: VALUE_A }]);
    });

    it('the first entry is current: the order is kept, not sorted by version', () => {
      expect(secretsOf(loadConfig(env({ [VARIABLE]: `2:${VALUE_A},1:${VALUE_B}` })))).toEqual([
        { version: 2, value: VALUE_A },
        { version: 1, value: VALUE_B },
      ]);
      expect(
        secretsOf(loadConfig(env({ [VARIABLE]: `1:${VALUE_A},3:${VALUE_B},2:${VALUE_C}` }))),
      ).toEqual([
        { version: 1, value: VALUE_A },
        { version: 3, value: VALUE_B },
        { version: 2, value: VALUE_C },
      ]);
    });

    it('version 0 is accepted', () => {
      expect(secretsOf(loadConfig(env({ [VARIABLE]: `0:${VALUE_A}` })))).toEqual([
        { version: 0, value: VALUE_A },
      ]);
    });

    it('a value containing a colon is kept whole', () => {
      const withColons = `${VALUE_A}:${VALUE_B}:tail`;
      expect(secretsOf(loadConfig(env({ [VARIABLE]: `5:${withColons}` })))).toEqual([
        { version: 5, value: withColons },
      ]);
    });

    it('the config has no betterAuthSecret field any more', () => {
      const config = loadConfig(env({ [VARIABLE]: `1:${VALUE_A}` }));
      expect(Object.keys(config)).not.toContain('betterAuthSecret');
    });
  });

  describe('scenario: A malformed list is refused', () => {
    const MALFORMED: readonly (readonly [string, string])[] = [
      ['a duplicated version', `1:${VALUE_A},1:${VALUE_B}`],
      ['a negative version', `-1:${VALUE_A}`],
      ['a signed version (+1)', `+1:${VALUE_A}`],
      ['a leading-zero version (01)', `01:${VALUE_A}`],
      ['a non-numeric version (abc)', `abc:${VALUE_A}`],
      ['a non-numeric version (1a)', `1a:${VALUE_A}`],
      ['a version above 2^31-1', `2147483648:${VALUE_A}`],
      ['an entry without a value', '1:'],
      ['an empty value', `1:${VALUE_A},2:   `],
      ['an entry without a colon', VALUE_A],
      ['a value under 32 characters', `1:${'k'.repeat(31)}`],
      ['a later value under 32 characters', `1:${VALUE_A},2:Wq7Xz3Kp9Lm`],
      ['an empty list', ''],
      ['a blank list', '   '],
      ['a list of commas only', ' , '],
    ];

    it.each(
      EVERY_ENVIRONMENT.flatMap((nodeEnv) =>
        MALFORMED.map(([label, raw]) => [label, nodeEnv, raw] as const),
      ),
    )(
      'refuses %s (NODE_ENV=%s), naming only BETTER_AUTH_SECRETS and no value',
      (_label, nodeEnv, raw) => {
        const error = thrown(() => loadConfig(production(nodeEnv, { [VARIABLE]: raw })));
        expectNamesOnly(error.message, VARIABLE, raw);
        for (const value of SECRET_VALUES) expect(error.message).not.toContain(value);
      },
    );

    it('createAppFromEnv refuses a malformed list before building any pool', async () => {
      vi.mocked(createPool).mockClear();
      const raw = `1:${VALUE_A},1:${VALUE_B}`;
      const error: unknown = await createAppFromEnv(env({ [VARIABLE]: raw })).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(Error);
      expectNamesOnly((error as Error).message, VARIABLE, raw);
      expect(vi.mocked(createPool)).not.toHaveBeenCalled();
    });
  });

  describe('scenario: The retired variable is refused', () => {
    it.each(EVERY_ENVIRONMENT)(
      'a set BETTER_AUTH_SECRET fails startup with the retirement message (NODE_ENV=%s)',
      (nodeEnv) => {
        const error = thrown(() =>
          loadConfig(production(nodeEnv, { [VARIABLE]: `1:${VALUE_A}`, [RETIRED]: RETIRED_VALUE })),
        );
        expect(error.message).toBe(RETIRED_MESSAGE);
      },
    );

    it.each(EVERY_ENVIRONMENT)(
      'a set BETTER_AUTH_SECRET equal to the current value is still refused (NODE_ENV=%s)',
      (nodeEnv) => {
        const error = thrown(() =>
          loadConfig(production(nodeEnv, { [VARIABLE]: `1:${VALUE_A}`, [RETIRED]: VALUE_A })),
        );
        expect(error.message).toBe(RETIRED_MESSAGE);
      },
    );

    it('the retirement message carries no value', () => {
      const error = thrown(() =>
        loadConfig(env({ [VARIABLE]: `1:${VALUE_A}`, [RETIRED]: RETIRED_VALUE })),
      );
      for (const value of [RETIRED_VALUE, VALUE_A, ...SECRET_VALUES]) {
        expect(error.message).not.toContain(value);
      }
    });

    it.each(['', '   '])('a blank BETTER_AUTH_SECRET (%j) is not set and is accepted', (blank) => {
      const config = loadConfig(env({ [VARIABLE]: `1:${VALUE_A}`, [RETIRED]: blank }));
      expect(secretsOf(config)).toEqual([{ version: 1, value: VALUE_A }]);
    });

    it('createAppFromEnv refuses a set BETTER_AUTH_SECRET before building any pool', async () => {
      vi.mocked(createPool).mockClear();
      const error: unknown = await createAppFromEnv(
        env({ [VARIABLE]: `1:${VALUE_A}`, [RETIRED]: RETIRED_VALUE }),
      ).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(RETIRED_MESSAGE);
      expect(vi.mocked(createPool)).not.toHaveBeenCalled();
    });
  });
});

/**
 * `048` task 7.2 (design D7, Resolved decision Q21): the token-exchange client-id bucket is read
 * "like every other limit": `TOKEN_EXCHANGE_CLIENT_RATE_LIMIT_MAX` and
 * `TOKEN_EXCHANGE_CLIENT_RATE_LIMIT_WINDOW_SECONDS`, 60 per 60 seconds by default, positive
 * integers only (002 Q39: a limit cannot be disabled), and an error names the variable, never
 * the value.
 *
 * Production symbol expected (ASSUMED name, mirroring `Config.tokenExchangeRateLimit`):
 * `Config.tokenExchangeClientRateLimit: { max: number; timeWindowMs: number }`, which
 * `createAppFromEnv` forwards to `createApp`'s `tokenExchangeClientRateLimit` option.
 */
describe('TOKEN_EXCHANGE_CLIENT_RATE_LIMIT_* (048 task 7.2, design D7, Q21)', () => {
  const MAX = 'TOKEN_EXCHANGE_CLIENT_RATE_LIMIT_MAX';
  const WINDOW = 'TOKEN_EXCHANGE_CLIENT_RATE_LIMIT_WINDOW_SECONDS';
  const clientLimitOf = (config: Config): unknown =>
    (config as unknown as Record<string, unknown>)['tokenExchangeClientRateLimit'];

  it('defaults to 60 per 60 seconds (design D7)', () => {
    expect(clientLimitOf(loadConfig(env()))).toEqual({ max: 60, timeWindowMs: 60_000 });
  });

  it('is tuned by its two variables', () => {
    expect(clientLimitOf(loadConfig(env({ [MAX]: '7', [WINDOW]: '120' })))).toEqual({
      max: 7,
      timeWindowMs: 120_000,
    });
  });

  it('tunes the maximum alone', () => {
    expect(clientLimitOf(loadConfig(env({ [MAX]: '4' })))).toEqual({
      max: 4,
      timeWindowMs: 60_000,
    });
  });

  it('tunes the window alone', () => {
    expect(clientLimitOf(loadConfig(env({ [WINDOW]: '30' })))).toEqual({
      max: 60,
      timeWindowMs: 30_000,
    });
  });

  it('is independent of the address bucket (TOKEN_EXCHANGE_RATE_LIMIT_*)', () => {
    const config = loadConfig(
      env({
        TOKEN_EXCHANGE_RATE_LIMIT_MAX: '9',
        TOKEN_EXCHANGE_RATE_LIMIT_WINDOW_SECONDS: '10',
        [MAX]: '11',
        [WINDOW]: '12',
      }),
    );
    expect(config.tokenExchangeRateLimit).toEqual({ max: 9, timeWindowMs: 10_000 });
    expect(clientLimitOf(config)).toEqual({ max: 11, timeWindowMs: 12_000 });
    // The address bucket keeps its own defaults when only the client bucket is tuned.
    expect(loadConfig(env({ [MAX]: '11' })).tokenExchangeRateLimit).toEqual({
      max: 30,
      timeWindowMs: 60_000,
    });
  });

  it.each(
    [MAX, WINDOW].flatMap((name) =>
      ['0', '-1', '1.5', '1e3', 'abc', 'false', 'off', 'disabled', '', '   '].map(
        (value) => [name, value] as const,
      ),
    ),
  )(
    '%s=%j (disabled, non-positive or non-integer) fails startup naming the variable',
    (name, value) => {
      const error = thrown(() => loadConfig(env({ [name]: value })));
      expect(error.message).toContain(name);
    },
  );

  it.each([MAX, WINDOW])('an error for %s names only that variable, never the value', (name) => {
    const value = 'client-limit-value-marker-4e91';
    const error = thrown(() => loadConfig(env({ [name]: value })));
    expect(error.message).toContain(name);
    expect(error.message).not.toContain(value);
    const other = name === MAX ? WINDOW : MAX;
    expect(error.message).not.toContain(other);
  });
});

/**
 * `050` tasks 3.1 and 3.2 (design D3, Resolved decisions Q5, Q10, Q11): `EMAIL_PROVIDER=smtp`
 * reads `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD` and `EMAIL_SENDER_ADDRESS`;
 * `acsEndpoint` and `azureClientId` leave `Config` (the API no longer reads `AZURE_CLIENT_ID`).
 * `ACS_CONNECTION_STRING` and `ACS_ENDPOINT` are retired: set and non-blank, either fails startup
 * whatever the provider and the environment; `EMAIL_PROVIDER=acs` fails with a fixed message.
 * This replaces the `048` task 11.1 suite (the endpoint and the managed identity), whose
 * requirement `050` removes.
 *
 * ## Production symbols expected (design D3)
 *
 * ```ts
 * // apps/api/src/config.ts
 * export interface Config {
 *   readonly emailProvider?: 'smtp' | 'none';
 *   readonly smtpHost?: string;
 *   readonly smtpPort?: 587 | 465; // only its string form is asserted here
 *   readonly smtpUsername?: string;
 *   readonly smtpPassword?: string;
 *   readonly emailSenderAddress?: string;
 *   // no acsEndpoint, no azureClientId
 * }
 * ```
 *
 * Spec (identity-lifecycle-and-org-admin, "The email provider is reached through authenticated TLS
 * submission"):
 *
 * - "Startup validates the relay configuration": WHEN the platform starts with the real provider
 *   and a missing host, a host with a scheme or an IP literal, a port other than 587 or 465, a
 *   username or password with a line break, or a sender address that is not a single plain
 *   address, THEN startup fails, naming only the offending variable and never its value.
 * - "The retired provider is refused": WHEN the platform or a job starts with
 *   `EMAIL_PROVIDER=acs`, or with `ACS_CONNECTION_STRING` or `ACS_ENDPOINT` set, whatever the
 *   provider and the environment, THEN startup fails, naming only the variable.
 *
 * "Set" follows the precedent of the retired `BETTER_AUTH_SECRET` (`048` D4): a non-blank value
 * is set, and a blank one carries nothing and is not set.
 */
describe('the smtp provider and the retired ACS configuration (050 tasks 3.1, 3.2, design D3)', () => {
  const EVERY_ENVIRONMENT = ['test', 'production', 'staging', 'development'] as const;
  const SMTP_VARIABLES = [
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_USERNAME',
    'SMTP_PASSWORD',
    'EMAIL_SENDER_ADDRESS',
  ] as const;
  const RETIRED_VARIABLES = ['ACS_CONNECTION_STRING', 'ACS_ENDPOINT'] as const;
  /** Value markers with no English word inside, so a message cannot contain them by chance. */
  const HOST = 'relay-q7zk.mail-w3vx.example';
  const USERNAME = 'user-k9qz-2wv7';
  const PASSWORD = 'temp-pw-marker-marker-marker';
  const SENDER = 'DoNotReply@mail-j4pd.example';
  const CLIENT_ID = '3f9c2a71-5d4e-4b8a-9e61-0c7d2b4f8a13';
  const ACCESS_KEY = Buffer.from('Kq7Zx2Wm9Rt4Lp1V').toString('base64');
  const RETIRED_VALUES = {
    ACS_CONNECTION_STRING: `endpoint=https://acs-retired-marker-5b2d.communication.azure.com/;accesskey=${ACCESS_KEY}`,
    ACS_ENDPOINT: 'https://acs-endpoint-marker-7c3e.communication.azure.com/',
  } as const;
  const VALUE_MARKERS = [HOST, USERNAME, PASSWORD, SENDER, 'q7zk', 'k9qz', 'pw-marker', 'j4pd'];
  const field = (config: Config, name: string): unknown =>
    (config as unknown as Record<string, unknown>)[name];

  /** A complete environment; `smtp` also carries its allowlist, so it starts under test too. */
  const base = (
    nodeEnv: string,
    provider: 'smtp' | 'none' | 'acs' | undefined,
    overrides: Record<string, string | undefined> = {},
  ): Record<string, string | undefined> =>
    env({
      NODE_ENV: nodeEnv,
      // 048 D3: the origin of BETTER_AUTH_URL is one of ALLOWED_ORIGINS.
      BETTER_AUTH_URL: 'https://app.tayzu.test',
      EMAIL_PROVIDER: provider,
      ...(provider === 'smtp' || provider === 'acs'
        ? {
            SMTP_HOST: HOST,
            SMTP_PORT: '587',
            SMTP_USERNAME: USERNAME,
            SMTP_PASSWORD: PASSWORD,
            EMAIL_SENDER_ADDRESS: SENDER,
            EMAIL_RECIPIENT_DOMAIN_ALLOWLIST: 'example.com',
          }
        : {}),
      ...overrides,
    });

  async function rejectionOf(run: () => Promise<unknown>): Promise<Error> {
    const error: unknown = await run().then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    return error as Error;
  }

  describe('the smtp provider requires and validates its five variables, naming only the variable', () => {
    it.each(EVERY_ENVIRONMENT)(
      'EMAIL_PROVIDER=smtp with all five variables starts and carries them (NODE_ENV=%s)',
      (nodeEnv) => {
        const config = loadConfig(base(nodeEnv, 'smtp'));
        expect(field(config, 'emailProvider')).toBe('smtp');
        expect(field(config, 'smtpHost')).toBe(HOST);
        expect(String(field(config, 'smtpPort'))).toBe('587');
        expect(field(config, 'smtpUsername')).toBe(USERNAME);
        expect(field(config, 'smtpPassword')).toBe(PASSWORD);
        expect(field(config, 'emailSenderAddress')).toBe(SENDER);
      },
    );

    it('port 465 (implicit TLS) is accepted', () => {
      const config = loadConfig(base('production', 'smtp', { SMTP_PORT: '465' }));
      expect(String(field(config, 'smtpPort'))).toBe('465');
    });

    it('a username and a password of exactly 512 bytes are accepted', () => {
      const config = loadConfig(
        base('production', 'smtp', {
          SMTP_USERNAME: 'u'.repeat(512),
          SMTP_PASSWORD: 'p'.repeat(512),
        }),
      );
      expect(field(config, 'smtpUsername')).toBe('u'.repeat(512));
      expect(field(config, 'smtpPassword')).toBe('p'.repeat(512));
    });

    it.each(EVERY_ENVIRONMENT)(
      'Config no longer carries acsEndpoint or azureClientId, even with AZURE_CLIENT_ID set (NODE_ENV=%s)',
      (nodeEnv) => {
        const config = loadConfig(base(nodeEnv, 'smtp', { AZURE_CLIENT_ID: CLIENT_ID }));
        expect(Object.keys(config)).not.toContain('acsEndpoint');
        expect(Object.keys(config)).not.toContain('azureClientId');
        expect(JSON.stringify(config)).not.toContain(CLIENT_ID);
      },
    );

    it('the Config type has no acsEndpoint and no azureClientId', () => {
      expectTypeOf<Config>().not.toHaveProperty('acsEndpoint');
      expectTypeOf<Config>().not.toHaveProperty('azureClientId');
    });

    it.each(
      EVERY_ENVIRONMENT.flatMap((nodeEnv) =>
        SMTP_VARIABLES.flatMap((name) =>
          [undefined, '', '   '].map(
            (value) => [nodeEnv, name, JSON.stringify(value), value] as const,
          ),
        ),
      ),
    )(
      'NODE_ENV=%s: EMAIL_PROVIDER=smtp with %s missing (%s) fails startup naming only that variable',
      (nodeEnv, name, _label, value) => {
        const error = thrown(() => loadConfig(base(nodeEnv, 'smtp', { [name]: value })));
        expect(error.message).toContain(name);
        for (const other of SMTP_VARIABLES.filter((candidate) => candidate !== name)) {
          expect(error.message).not.toContain(other);
        }
        for (const marker of VALUE_MARKERS) expect(error.message).not.toContain(marker);
      },
    );

    /** Malformed values (design D3); each carries the marker `z8qv` so no echo can hide. */
    const MALFORMED: readonly (readonly [(typeof SMTP_VARIABLES)[number], string, string])[] = [
      ['SMTP_HOST', 'a scheme', 'smtps://relay-z8qv.mail.example'],
      ['SMTP_HOST', 'a port', 'relay-z8qv.mail.example:587'],
      ['SMTP_HOST', 'a path', 'relay-z8qv.mail.example/submit'],
      ['SMTP_HOST', 'user info', 'user@relay-z8qv.mail.example'],
      ['SMTP_HOST', 'an IPv4 literal', '192.0.2.10'],
      ['SMTP_HOST', 'an IPv6 literal', '[2001:db8::10]'],
      ['SMTP_HOST', 'a bare IPv6 literal', '2001:db8::10'],
      ['SMTP_HOST', 'no dot', 'relay-z8qv'],
      ['SMTP_HOST', 'an underscore', 'relay_z8qv.mail.example'],
      ['SMTP_HOST', 'more than 253 characters', `${'z8qv.'.repeat(51)}example`],
      ['SMTP_PORT', 'port 25', '25'],
      ['SMTP_PORT', 'port 2525', '2525'],
      ['SMTP_PORT', 'port 0', '0'],
      ['SMTP_PORT', 'a leading zero', '0587'],
      ['SMTP_PORT', 'a fraction', '587.0'],
      ['SMTP_PORT', 'a negative port', '-465'],
      ['SMTP_PORT', 'not a number', 'z8qv'],
      ['SMTP_USERNAME', 'a carriage return', 'user\rz8qv'],
      ['SMTP_USERNAME', 'a line feed', 'user\nz8qv'],
      ['SMTP_USERNAME', 'a NUL', 'user\0z8qv'],
      ['SMTP_USERNAME', 'more than 512 bytes', `z8qv${'u'.repeat(509)}`],
      ['SMTP_USERNAME', 'more than 512 bytes once encoded', `z8qv${'é'.repeat(255)}`],
      ['SMTP_PASSWORD', 'a carriage return', 'pw\rz8qv'],
      ['SMTP_PASSWORD', 'a line feed', 'pw\nz8qv'],
      ['SMTP_PASSWORD', 'a NUL', 'pw\0z8qv'],
      ['SMTP_PASSWORD', 'more than 512 bytes', `z8qv${'p'.repeat(509)}`],
      ['EMAIL_SENDER_ADDRESS', 'a display name', 'Sender <sender@z8qv.example>'],
      ['EMAIL_SENDER_ADDRESS', 'two addresses', 'a@z8qv.example, b@z8qv.example'],
      ['EMAIL_SENDER_ADDRESS', 'no domain', 'sender-z8qv'],
      ['EMAIL_SENDER_ADDRESS', 'an injected header', 'a@z8qv.example\r\nBcc: b@z8qv.example'],
      // 049 task 5.2 (D9), "The sender address yields a valid host name".
      ['EMAIL_SENDER_ADDRESS', 'a domain with an underscore', 'sender@mail_z8qv.example'],
      ['EMAIL_SENDER_ADDRESS', 'a domain with an empty label', 'sender@z8qv..example'],
      ['EMAIL_SENDER_ADDRESS', 'a non-ASCII domain', 'sender@z8qv-b\u00fccher.example'],
      ['EMAIL_SENDER_ADDRESS', 'DEL', 'sender\u007f@z8qv.example'],
    ];

    it.each(
      EVERY_ENVIRONMENT.flatMap((nodeEnv) =>
        MALFORMED.map(([name, label, value]) => [nodeEnv, name, label, value] as const),
      ),
    )(
      'NODE_ENV=%s: EMAIL_PROVIDER=smtp with %s holding %s fails startup naming only that variable and never the value',
      (nodeEnv, name, _label, value) => {
        const error = thrown(() => loadConfig(base(nodeEnv, 'smtp', { [name]: value })));
        expect(error.message).toContain(name);
        for (const other of SMTP_VARIABLES.filter((candidate) => candidate !== name)) {
          expect(error.message).not.toContain(other);
        }
        expect(error.message).not.toContain(value);
        expect(error.message).not.toContain('z8qv');
        for (const marker of VALUE_MARKERS) expect(error.message).not.toContain(marker);
      },
    );

    it('EMAIL_PROVIDER=none needs none of the five variables', () => {
      for (const nodeEnv of EVERY_ENVIRONMENT) {
        expect(field(loadConfig(base(nodeEnv, 'none')), 'emailProvider')).toBe('none');
      }
    });

    it('createAppFromEnv refuses a malformed relay configuration before building any pool', async () => {
      vi.mocked(createPool).mockClear();
      const error = await rejectionOf(() =>
        createAppFromEnv(base('production', 'smtp', { SMTP_PORT: '25' })),
      );
      expect(error.message).toContain('SMTP_PORT');
      expect(vi.mocked(createPool)).not.toHaveBeenCalled();
    });
  });

  describe('the retired provider is refused', () => {
    const PROVIDERS = ['smtp', 'none', undefined] as const;
    const cases = RETIRED_VARIABLES.flatMap((name) =>
      EVERY_ENVIRONMENT.flatMap((nodeEnv) =>
        PROVIDERS.flatMap((provider) =>
          [RETIRED_VALUES[name], 'x'].map(
            (value) => [name, nodeEnv, String(provider), provider, value] as const,
          ),
        ),
      ),
    );

    it.each(cases)(
      'a set %s fails startup naming only that variable (NODE_ENV=%s, EMAIL_PROVIDER=%s)',
      (name, nodeEnv, _label, provider, value) => {
        const error = thrown(() => loadConfig(base(nodeEnv, provider, { [name]: value })));
        expect(error.message).toContain(name);
        for (const other of RETIRED_VARIABLES.filter((candidate) => candidate !== name)) {
          expect(error.message).not.toContain(other);
        }
        expect(error.message).not.toContain('EMAIL_PROVIDER');
        expect(error.message).not.toContain('AZURE_CLIENT_ID');
        expect(error.message).not.toContain('SMTP_');
      },
    );

    it.each(RETIRED_VARIABLES)(
      'the refusal of %s is one fixed message that never echoes the value',
      (name) => {
        const messages = cases
          .filter(([candidate]) => candidate === name)
          .map(
            ([, nodeEnv, , provider, value]) =>
              thrown(() => loadConfig(base(nodeEnv, provider, { [name]: value }))).message,
          );
        for (const message of messages) {
          expect(message).not.toContain(RETIRED_VALUES[name]);
          expect(message).not.toContain(ACCESS_KEY);
          expect(message).not.toMatch(/acs-retired-marker|acs-endpoint-marker/);
          for (const value of [...SECRET_VALUES, ...VALUE_MARKERS]) {
            expect(message).not.toContain(value);
          }
        }
        expect(new Set(messages).size).toBe(1);
      },
    );

    it.each(
      RETIRED_VARIABLES.flatMap((name) => ['', '   '].map((blank) => [name, blank] as const)),
    )('a blank %s (%j) is not set and is accepted', (name, blank) => {
      const config = loadConfig(base('production', 'smtp', { [name]: blank }));
      expect(field(config, 'smtpHost')).toBe(HOST);
      expect(field(config, 'acsEndpoint')).toBeUndefined();
      expect(field(config, 'acsConnectionString')).toBeUndefined();
    });

    it.each(EVERY_ENVIRONMENT)(
      'EMAIL_PROVIDER=acs fails startup with the fixed message naming the variable (NODE_ENV=%s)',
      (nodeEnv) => {
        const error = thrown(() => loadConfig(base(nodeEnv, 'acs')));
        expect(error.message).toContain('EMAIL_PROVIDER');
        for (const name of [...RETIRED_VARIABLES, ...SMTP_VARIABLES]) {
          expect(error.message).not.toContain(name);
        }
        for (const marker of VALUE_MARKERS) expect(error.message).not.toContain(marker);
      },
    );

    it('EMAIL_PROVIDER=acs fails with the same message in every environment, with or without the relay variables', () => {
      const messages = EVERY_ENVIRONMENT.flatMap((nodeEnv) => [
        thrown(() => loadConfig(base(nodeEnv, 'acs'))).message,
        thrown(() => loadConfig(base(nodeEnv, 'none', { EMAIL_PROVIDER: 'acs' }))).message,
      ]);
      expect(new Set(messages).size).toBe(1);
    });

    it.each([...RETIRED_VARIABLES, 'EMAIL_PROVIDER'] as const)(
      'createAppFromEnv refuses the retired %s before building any pool',
      async (name) => {
        vi.mocked(createPool).mockClear();
        const environment =
          name === 'EMAIL_PROVIDER'
            ? base('production', 'acs')
            : base('production', 'smtp', { [name]: RETIRED_VALUES[name] });
        const error = await rejectionOf(() => createAppFromEnv(environment));
        expect(error.message).toContain(name);
        if (name !== 'EMAIL_PROVIDER') {
          expect(error.message).not.toContain(RETIRED_VALUES[name]);
        }
        expect(vi.mocked(createPool)).not.toHaveBeenCalled();
      },
    );
  });
});

/**
 * Task 10.8 of `046-azure-deployment-and-first-release` (design D12 "Prune age and the window
 * bound", Resolved decision b4): no rate-limit or cap window outlives the prune age, so no record
 * of an open window can be pruned. `RATE_LIMIT_PRUNE_AGE_SECONDS` (seven days) is exported by
 * `@tayzu/auth`; `loadConfig` refuses any window above it, naming only the variable.
 *
 * Spec (auth-and-rbac, "Expired rate-limit records are pruned"), scenario "A window longer than
 * the prune age is refused at startup":
 *
 * - WHEN the platform starts with a rate-limit or cap window longer than seven days
 * - THEN startup fails with a message that names only that window's variable
 *
 * Every window variable that `loadConfig` reads is in seconds, so the boundary is
 * `RATE_LIMIT_PRUNE_AGE_SECONDS` (accepted) and `RATE_LIMIT_PRUNE_AGE_SECONDS + 1` (refused).
 * The drift checks below fail when `loadConfig` starts reading a window variable missing from
 * `WINDOWS`, so a new window cannot escape the bound.
 *
 * ## Why this fails right now
 *
 * `loadConfig` accepts any positive integer as a window, so seven days plus one second starts.
 */
describe('no window outlives the prune age (046 task 10.8, design D12, b4)', () => {
  const EVERY_ENVIRONMENT = ['test', 'production'] as const;
  const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60;

  /** Every rate-limit and cap window variable `loadConfig` reads, with its value in seconds. */
  const WINDOWS = [
    {
      variable: 'PRE_AUTH_SIGN_IN_RATE_LIMIT_WINDOW_SECONDS',
      key: 'preAuthSignInRateLimit',
      field: 'window',
      unit: 's',
    },
    {
      variable: 'PRE_AUTH_PASSWORD_CHECK_RATE_LIMIT_WINDOW_SECONDS',
      key: 'preAuthPasswordCheckRateLimit',
      field: 'window',
      unit: 's',
    },
    { variable: 'RATE_LIMIT_WINDOW_SECONDS', key: 'rateLimit', field: 'timeWindowMs', unit: 'ms' },
    {
      variable: 'TOKEN_EXCHANGE_RATE_LIMIT_WINDOW_SECONDS',
      key: 'tokenExchangeRateLimit',
      field: 'timeWindowMs',
      unit: 'ms',
    },
    {
      variable: 'TOKEN_EXCHANGE_CLIENT_RATE_LIMIT_WINDOW_SECONDS',
      key: 'tokenExchangeClientRateLimit',
      field: 'timeWindowMs',
      unit: 'ms',
    },
    {
      variable: 'INVITATION_TENANT_RATE_LIMIT_WINDOW_SECONDS',
      key: 'invitationTenantCap',
      field: 'windowSeconds',
      unit: 's',
    },
    {
      variable: 'INVITATION_RECIPIENT_RATE_LIMIT_WINDOW_SECONDS',
      key: 'invitationRecipientCap',
      field: 'windowSeconds',
      unit: 's',
    },
    {
      variable: 'NOTICE_TENANT_RATE_LIMIT_WINDOW_SECONDS',
      key: 'noticeTenantCap',
      field: 'windowSeconds',
      unit: 's',
    },
    {
      variable: 'MACHINE_CREDENTIAL_RATE_LIMIT_WINDOW_SECONDS',
      key: 'machineCredentialRateLimit',
      field: 'windowSeconds',
      unit: 's',
    },
    {
      variable: 'INVITATION_ACCEPT_RATE_LIMIT_WINDOW_SECONDS',
      key: 'invitationAcceptRateLimit',
      field: 'windowSeconds',
      unit: 's',
    },
    {
      variable: 'REAUTHORIZATION_CALLBACK_RATE_LIMIT_WINDOW_SECONDS',
      key: 'reauthorizationCallbackRateLimit',
      field: 'windowSeconds',
      unit: 's',
    },
    {
      variable: 'PASSWORD_RESET_REQUEST_RATE_LIMIT_WINDOW_SECONDS',
      key: 'passwordResetRequestRateLimit',
      field: 'windowSeconds',
      unit: 's',
    },
    {
      variable: 'PASSWORD_RESET_CONFIRM_RATE_LIMIT_WINDOW_SECONDS',
      key: 'passwordResetConfirmRateLimit',
      field: 'windowSeconds',
      unit: 's',
    },
    {
      variable: 'PASSWORD_RESET_RECIPIENT_RATE_LIMIT_WINDOW_SECONDS',
      key: 'passwordResetRecipientCap',
      field: 'windowSeconds',
      unit: 's',
    },
    {
      variable: 'PASSWORD_RESET_IP_RATE_LIMIT_WINDOW_SECONDS',
      key: 'passwordResetIpCap',
      field: 'windowSeconds',
      unit: 's',
    },
    {
      variable: 'PASSWORD_RESET_GLOBAL_RATE_LIMIT_WINDOW_SECONDS',
      key: 'passwordResetGlobalCap',
      field: 'windowSeconds',
      unit: 's',
    },
    {
      variable: 'RECOVERY_NOTICE_RECIPIENT_RATE_LIMIT_WINDOW_SECONDS',
      key: 'recoveryNoticeRecipientCap',
      field: 'windowSeconds',
      unit: 's',
    },
    {
      variable: 'ACCOUNT_CREATED_NOTICE_TENANT_RATE_LIMIT_WINDOW_SECONDS',
      key: 'accountCreatedNoticeTenantCap',
      field: 'windowSeconds',
      unit: 's',
    },
    {
      variable: 'ACCOUNT_CREATED_NOTICE_GLOBAL_RATE_LIMIT_WINDOW_SECONDS',
      key: 'accountCreatedNoticeGlobalCap',
      field: 'windowSeconds',
      unit: 's',
    },
  ] as const;
  const WINDOW_VARIABLES: readonly string[] = WINDOWS.map(({ variable }) => variable);

  /**
   * Variables `loadConfig` reads that look like a window, a rate limit or a cap but are not a
   * rate-limit or cap window, each with its reason. Anything else that matches must be in
   * `WINDOWS` or be a `_MAX`.
   */
  const NOT_A_WINDOW: Readonly<Record<string, string>> = {
    // The org-deletion grace period (045 D1, Q21), 7..14 days; not a rate-limit record.
    ORG_DELETION_WINDOW_DAYS: 'org-deletion grace period, not a rate-limit window',
    // A per-minute budget: the window is fixed at one minute in code.
    BACKCHANNEL_LOGOUT_RATE_LIMIT_PER_MINUTE: 'budget over a fixed one-minute window',
    // Count caps with no window (043 Q56).
    CREDENTIAL_CAP: 'count cap, no window',
    SERVICE_ACCOUNT_CAP: 'count cap, no window',
  };

  const start = (
    nodeEnv: string,
    overrides: Record<string, string | undefined> = {},
  ): Record<string, string | undefined> =>
    env({
      NODE_ENV: nodeEnv,
      EMAIL_PROVIDER: 'none',
      BETTER_AUTH_URL: 'https://app.tayzu.test',
      ALLOWED_ORIGINS: 'https://app.tayzu.test',
      ...overrides,
    });

  /** The configured window of `entry`, in seconds, whatever unit its `Config` field uses. */
  function windowSecondsOf(config: Config, entry: (typeof WINDOWS)[number]): unknown {
    const limit = (config as unknown as Record<string, unknown>)[entry.key] as
      Record<string, unknown> | undefined;
    const value = limit?.[entry.field];
    if (typeof value !== 'number') {
      return value;
    }
    return entry.unit === 'ms' ? value / 1000 : value;
  }

  /** Every variable name `loadConfig` reads from its environment argument. */
  function variablesRead(nodeEnv: string): Set<string> {
    const read = new Set<string>();
    const target = start(nodeEnv);
    const probe = new Proxy(target, {
      get(object, property, receiver) {
        if (typeof property === 'string') {
          read.add(property);
        }
        return Reflect.get(object, property, receiver) as unknown;
      },
      has(object, property) {
        if (typeof property === 'string') {
          read.add(property);
        }
        return Reflect.has(object, property);
      },
    });
    loadConfig(probe);
    return read;
  }

  /** True when `message` mentions `name` as a whole variable name, not as part of a longer one. */
  const mentions = (message: string, name: string): boolean =>
    new RegExp(`(?<![A-Z0-9_])${name}(?![A-Z0-9_])`).test(message);

  it('the prune age is seven days, in seconds', () => {
    expect(RATE_LIMIT_PRUNE_AGE_SECONDS).toBe(SEVEN_DAYS_SECONDS);
  });

  describe('the window table is complete', () => {
    it.each(EVERY_ENVIRONMENT)(
      'every window variable loadConfig reads is in the table (NODE_ENV=%s)',
      (nodeEnv) => {
        const read = [...variablesRead(nodeEnv)];
        const windowLike = read.filter((name) => /WINDOW/.test(name));
        const unlisted = windowLike.filter(
          (name) => !WINDOW_VARIABLES.includes(name) && !(name in NOT_A_WINDOW),
        );
        expect(unlisted, 'window variables missing from WINDOWS').toEqual([]);
        const limitLike = read.filter((name) => /RATE_LIMIT|_CAP(?![A-Z0-9])/.test(name));
        const unclassified = limitLike.filter(
          (name) =>
            !name.endsWith('_MAX') && !WINDOW_VARIABLES.includes(name) && !(name in NOT_A_WINDOW),
        );
        expect(unclassified, 'rate-limit or cap variables neither a max nor a window').toEqual([]);
      },
    );

    it.each(EVERY_ENVIRONMENT)(
      'every variable in the table is read by loadConfig (NODE_ENV=%s)',
      (nodeEnv) => {
        const read = variablesRead(nodeEnv);
        expect(WINDOW_VARIABLES.filter((name) => !read.has(name))).toEqual([]);
      },
    );

    it('every quoted window variable name in config.ts is in the table', async () => {
      const source = await readFile(fileURLToPath(new URL('./config.ts', import.meta.url)), 'utf8');
      const quoted = [...source.matchAll(/['"`]([A-Z][A-Z0-9_]*WINDOW[A-Z0-9_]*)['"`]/g)].map(
        (match) => match[1] ?? '',
      );
      expect(quoted.length).toBeGreaterThan(0);
      expect(
        quoted.filter((name) => !WINDOW_VARIABLES.includes(name) && !(name in NOT_A_WINDOW)),
      ).toEqual([]);
    });
  });

  describe('every default is accepted', () => {
    it.each(EVERY_ENVIRONMENT)(
      'loadConfig starts with every default window (NODE_ENV=%s)',
      (nodeEnv) => {
        expect(() => loadConfig(start(nodeEnv))).not.toThrow();
      },
    );

    it.each(WINDOWS.map((entry) => [entry.variable, entry] as const))(
      'the default %s is at most the prune age',
      (_variable, entry) => {
        const seconds = windowSecondsOf(loadConfig(start('production')), entry);
        expect(typeof seconds).toBe('number');
        expect(Number.isSafeInteger(seconds)).toBe(true);
        expect(seconds as number).toBeGreaterThan(0);
        expect(seconds as number).toBeLessThanOrEqual(RATE_LIMIT_PRUNE_AGE_SECONDS);
      },
    );
  });

  describe('scenario: A window longer than the prune age is refused at startup', () => {
    const cases = EVERY_ENVIRONMENT.flatMap((nodeEnv) =>
      WINDOWS.map((entry) => [entry.variable, nodeEnv, { nodeEnv, ...entry }] as const),
    );

    it.each(cases)('%s at seven days starts (NODE_ENV=%s)', (_variable, _nodeEnv, entry) => {
      const config = loadConfig(
        start(entry.nodeEnv, { [entry.variable]: String(RATE_LIMIT_PRUNE_AGE_SECONDS) }),
      );
      expect(windowSecondsOf(config, entry)).toBe(RATE_LIMIT_PRUNE_AGE_SECONDS);
    });

    it.each(cases)(
      '%s at seven days plus one second fails startup naming only that variable (NODE_ENV=%s)',
      (_variable, _nodeEnv, entry) => {
        const value = String(RATE_LIMIT_PRUNE_AGE_SECONDS + 1);
        const error = thrown(() => loadConfig(start(entry.nodeEnv, { [entry.variable]: value })));
        expect(mentions(error.message, entry.variable)).toBe(true);
        expect(error.message).not.toContain(value);
        for (const other of WINDOW_VARIABLES.filter((name) => name !== entry.variable)) {
          expect(mentions(error.message, other), `message names ${other}`).toBe(false);
        }
        const max = entry.variable.replace(/_WINDOW_SECONDS$/, '_MAX');
        expect(mentions(error.message, max), `message names ${max}`).toBe(false);
        for (const secret of SECRET_VALUES) {
          expect(error.message).not.toContain(secret);
        }
      },
    );

    it('a far longer window (thirty days) is refused too', () => {
      for (const { variable } of WINDOWS) {
        const value = String(30 * 24 * 60 * 60);
        const error = thrown(() => loadConfig(start('production', { [variable]: value })));
        expect(mentions(error.message, variable)).toBe(true);
        expect(error.message).not.toContain(value);
      }
    });

    it('createAppFromEnv refuses an over-long window before building any pool', async () => {
      vi.mocked(createPool).mockClear();
      const variable = 'INVITATION_RECIPIENT_RATE_LIMIT_WINDOW_SECONDS';
      const error: unknown = await createAppFromEnv(
        start('production', { [variable]: String(RATE_LIMIT_PRUNE_AGE_SECONDS + 1) }),
      ).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(Error);
      expect(mentions((error as Error).message, variable)).toBe(true);
      expect(vi.mocked(createPool)).not.toHaveBeenCalled();
    });
  });
});

describe('What each process receives (006 task 10.1)', () => {
  it.each(['WORKFLOW_SECRETS_PRIVATE_KEY', 'WORKFLOW_SECRETS_PRIVATE_KEY_PREVIOUS'])(
    'the API does not start with %s, which is only of the worker of workflows',
    (name) => {
      const { privateKey } = generateKeyPairSync('rsa', {
        modulusLength: 3072,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
      const { message } = thrown(() => loadConfig(env({ [name]: privateKey })));

      expect(message.match(/WORKFLOW_\w+/g)).toEqual([name]);
      expect(message).not.toContain('PRIVATE KEY-----');
    },
  );
});

/** Task 4.3 of `060` (design D5): the sites whose pages can be shown inside of an entity. */
describe('EMBED_HOSTS (060 task 4.3, D5)', () => {
  const MARKER = 'embed-marker-q7zk';
  const GOOD = `${MARKER}.example.com`;
  const names = (count: number): string[] =>
    Array.from({ length: count }, (_, index) => `site-${String(index)}.example.com`);

  function expectRefused(overrides: Record<string, string | undefined>): void {
    const { message } = thrown(() => loadConfig(env(overrides)));
    expect(message).toMatch(/^EMBED_HOSTS is malformed \(.+\)\.?$/);
    expect(message).not.toContain(MARKER);
  }

  it.each([undefined, ''])('is an empty list for %j', (value) => {
    expect(loadConfig(env({ EMBED_HOSTS: value })).embedHosts).toEqual([]);
  });

  it.each([
    ['one name', 'grafana.example.com', ['grafana.example.com']],
    [
      'several names, trimmed and in their order',
      ' wiki.example.com , grafana.example.com ',
      ['wiki.example.com', 'grafana.example.com'],
    ],
    ['an upper-case name, lower-cased', 'Grafana.EXAMPLE.com', ['grafana.example.com']],
    [
      'a repeated name, once',
      'grafana.example.com,wiki.example.com,GRAFANA.example.com',
      ['grafana.example.com', 'wiki.example.com'],
    ],
    ['digits and hyphens', 'g-1.2nd.example.com', ['g-1.2nd.example.com']],
    ['a punycode name', 'xn--grfana-ota.example.com', ['xn--grfana-ota.example.com']],
  ])('accepts %s', (_label, value, expected) => {
    expect(loadConfig(env({ EMBED_HOSTS: value })).embedHosts).toEqual(expected);
  });

  it('accepts 20 names and refuses 21', () => {
    expect(loadConfig(env({ EMBED_HOSTS: names(20).join(',') })).embedHosts).toEqual(names(20));
    expectRefused({ EMBED_HOSTS: names(21).join(',') });
  });

  describe.each([
    ['https', `https://${GOOD}`],
    ['http', `http://${GOOD}`],
    ['no scheme but slashes', `//${GOOD}`],
    ['a port', `${GOOD}:8443`],
    ['the default port', `${GOOD}:443`],
    ['a path', `${GOOD}/d/1`],
    ['only a slash', `${GOOD}/`],
    ['a query', `${GOOD}?a=1`],
    ['a fragment', `${GOOD}#a`],
    ['a user', `good@${GOOD}`],
    ['a wildcard label', `*.${GOOD}`],
    ['only a wildcard', '*'],
    ['a trailing dot', `${GOOD}.`],
    ['a leading dot', `.${GOOD}`],
    ['an empty label', `${MARKER}..example.com`],
    ['localhost', 'localhost'],
    ['a name with no dot', MARKER],
    ['an IPv4 address', '10.1.2.3'],
    ['a short IPv4 address', '127.1'],
    ['an IPv4 address in hexadecimal', '0x7f.0.0.1'],
    ['an IPv6 address', '2001:db8::1'],
    ['an IPv6 address in brackets', '[2001:db8::1]'],
    ['a space inside', `${GOOD} other.example.com`],
    ['a line break inside', `${GOOD}\nother.example.com`],
    ['another directive', `${GOOD}; script-src *`],
    ['a keyword of the policy', "'self'"],
    ['an underscore', `a_b.${GOOD}`],
    ['a letter that is not ASCII', `gráfana.${GOOD}`],
    ['a label that starts with a hyphen', `-a.${GOOD}`],
    ['a label that ends with a hyphen', `a-.${GOOD}`],
    ['a label of 64 characters', `${'a'.repeat(64)}.${GOOD}`],
    ['a name of more than 253 characters', `${'a.'.repeat(120)}${GOOD}`],
  ])('with %s', (_label, value) => {
    it.each(['test', 'production'])('stops the start (NODE_ENV=%s)', (nodeEnv) => {
      const base = {
        NODE_ENV: nodeEnv,
        EMAIL_PROVIDER: 'none',
        BETTER_AUTH_URL: 'https://app.tayzu.test',
      };
      // The rest of the configuration is valid, so only this value is at fault.
      expect(() => loadConfig(env(base))).not.toThrow();
      expectRefused({ ...base, EMBED_HOSTS: value });
      // A good name before it does not save it.
      expectRefused({ ...base, EMBED_HOSTS: `${GOOD},${value}` });
    });
  });

  it.each([
    ['the host of an allowed origin', `${MARKER}-app.example.com`],
    ['the host of another allowed origin', `${MARKER}-second.example.com`],
    ['the host of an allowed origin with a port', `${MARKER}-port.example.com`],
    ['the host of Tayzu in upper case', `${MARKER}-app.example.com`.toUpperCase()],
  ])('refuses %s', (_label, value) => {
    const own = `https://${MARKER}-app.example.com`;
    const overrides = {
      ALLOWED_ORIGINS: `${own},https://${MARKER}-second.example.com,https://${MARKER}-port.example.com:8443`,
      BETTER_AUTH_URL: own,
      INVITATION_LINK_BASE_URL: own,
      PASSWORD_RESET_LINK_BASE_URL: own,
    };
    expect(() => loadConfig(env(overrides))).not.toThrow();
    expectRefused({ ...overrides, EMBED_HOSTS: value });
    expectRefused({ ...overrides, EMBED_HOSTS: `grafana.example.com,${value}` });
  });
});
