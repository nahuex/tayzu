/**
 * Unit test for task 15.1 (design D16, resolved decision Q30): the CI seed
 * script `scripts/ci/zap-seed.ts` that prepares the OWASP ZAP baseline job.
 * Its argument and environment handling only; no network, no database.
 *
 * Q30: the script reuses `packages/auth/scripts/bootstrap-admin.ts` to create
 * one organization and its first admin, starts nothing itself (the workflow
 * starts `apps/api` with `main.ts`), signs in over HTTP and hands the session
 * cookie to ZAP through `ZAP_AUTH_HEADER`. `BETTER_AUTH_SECRETS` (048 D4) is random per
 * run and zaproxy/action-baseline is pinned by commit SHA.
 *
 * This file lives in `apps/api/src` only because the Vitest projects glob
 * `src/**`; `scripts/ci` is outside every package.
 *
 * ## Production symbols expected
 *
 * ```ts
 * // scripts/ci/zap-seed.ts (does not exist yet)
 * export interface ZapSeedConfig {
 *   databaseUrl: string;        // DATABASE_URL (required)
 *   betterAuthSecrets: string;  // BETTER_AUTH_SECRETS (required; 048 D4 renamed it)
 *   baseUrl: string;            // ZAP_TARGET_URL (required), http(s), no trailing slash
 *   organizationName: string;   // ZAP_SEED_ORGANIZATION_NAME, defaulted
 *   organizationSlug: string;   // ZAP_SEED_ORGANIZATION_SLUG, defaulted
 *   adminName: string;          // ZAP_SEED_ADMIN_NAME, defaulted
 *   adminEmail: string;         // ZAP_SEED_ADMIN_EMAIL, defaulted
 * }
 * export function parseZapSeedConfig(env: Readonly<Record<string, string | undefined>>): ZapSeedConfig;
 * // Turns Set-Cookie header values into the request header ZAP replays.
 * export function buildZapAuthHeader(setCookie: readonly string[]): { name: 'Cookie'; value: string };
 * // POST `${baseUrl}/api/auth/sign-in/email` with JSON { email, password };
 * // resolves to the Cookie header value. `fetch` is injected.
 * export function signInForSessionCookie(params: {
 *   baseUrl: string; email: string; password: string; fetch: typeof fetch;
 * }): Promise<string>;
 * ```
 *
 * The script's `main` (guarded like bootstrap-admin.ts) calls
 * `bootstrapAdmin` from `packages/auth/scripts/bootstrap-admin.ts`, signs in
 * with the returned one-time password and writes the header where the
 * workflow reads it. It never prints the password, the secret or the cookie.
 *
 * ## Why this fails right now
 *
 * `../../../scripts/ci/zap-seed.js` does not exist ("Cannot find module" is
 * the only cause).
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import { validatePassword } from '../../../packages/auth/src/identity/password-policy.js';
import { parseAppearance } from '../../../packages/catalog/src/domain/appearance.js';
import { parseLayout } from '../../../packages/catalog/src/domain/layout.js';
import {
  parseSavedViewConfig,
  parseSavedViewName,
} from '../../../packages/catalog/src/domain/saved-view.js';

// The module under test. Does not exist yet.
import {
  buildZapAuthHeader,
  mfaSessionCookie,
  parseZapSeedConfig,
  signInForSessionCookie,
} from '../../../scripts/ci/zap-seed.js';

const SECRET_MARKER = 'seed-secret-MARKER-9f3a1c7e5b2d4f60a8c1e3d5b7f90a2c';
const DB_MARKER = 'seed-db-pw-MARKER-77';

const completeEnv = {
  DATABASE_URL: `postgres://tayzu_auth:${DB_MARKER}@localhost:5432/tayzu_ci`,
  BETTER_AUTH_SECRETS: `1:${SECRET_MARKER}`,
  ZAP_TARGET_URL: 'http://127.0.0.1:3000',
} as const;

describe('ZAP seed script: environment handling', () => {
  it('reads the required variables and defaults the organization and admin', () => {
    const config = parseZapSeedConfig(completeEnv);
    expect(config.databaseUrl).toBe(completeEnv.DATABASE_URL);
    expect(config.betterAuthSecrets).toBe(completeEnv.BETTER_AUTH_SECRETS);
    expect(config.baseUrl).toBe('http://127.0.0.1:3000');
    for (const value of [
      config.organizationName,
      config.organizationSlug,
      config.adminName,
      config.adminEmail,
    ]) {
      expect(value.trim()).not.toBe('');
    }
    expect(config.adminEmail).toContain('@');
  });

  it('honors explicit organization and admin overrides', () => {
    const config = parseZapSeedConfig({
      ...completeEnv,
      ZAP_SEED_ORGANIZATION_NAME: 'Scan Org',
      ZAP_SEED_ORGANIZATION_SLUG: 'scan-org',
      ZAP_SEED_ADMIN_NAME: 'Scan Admin',
      ZAP_SEED_ADMIN_EMAIL: 'scan-admin@example.test',
    });
    expect(config.organizationName).toBe('Scan Org');
    expect(config.organizationSlug).toBe('scan-org');
    expect(config.adminName).toBe('Scan Admin');
    expect(config.adminEmail).toBe('scan-admin@example.test');
  });

  it('strips a trailing slash from the target URL', () => {
    expect(
      parseZapSeedConfig({ ...completeEnv, ZAP_TARGET_URL: 'http://127.0.0.1:3000/' }).baseUrl,
    ).toBe('http://127.0.0.1:3000');
  });

  it.each(['DATABASE_URL', 'BETTER_AUTH_SECRETS', 'ZAP_TARGET_URL'] as const)(
    'fails fast naming %s when it is missing or blank, without echoing any value',
    (name) => {
      for (const bad of [undefined, '', '   ']) {
        const env = { ...completeEnv, [name]: bad };
        let message = '';
        try {
          parseZapSeedConfig(env);
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        }
        expect(message).toContain(name);
        expect(message).not.toContain(SECRET_MARKER);
        expect(message).not.toContain(DB_MARKER);
      }
    },
  );

  it.each(['not a url', 'ftp://127.0.0.1:3000', 'javascript:alert(1)'])(
    'rejects a ZAP_TARGET_URL that is not an http(s) URL: %s',
    (url) => {
      expect(() => parseZapSeedConfig({ ...completeEnv, ZAP_TARGET_URL: url })).toThrow(
        /ZAP_TARGET_URL/,
      );
    },
  );
});

describe('ZAP seed script: session cookie handed to ZAP_AUTH_HEADER', () => {
  it('builds a Cookie header from Set-Cookie values, dropping attributes', () => {
    const header = buildZapAuthHeader([
      'better-auth.session_token=abc.def; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax',
      'better-auth.session_data=xyz; Path=/; HttpOnly',
    ]);
    expect(header.name).toBe('Cookie');
    expect(header.value).toBe('better-auth.session_token=abc.def; better-auth.session_data=xyz');
    expect(header.value).not.toMatch(/HttpOnly|Path=|Max-Age|SameSite/i);
  });

  it('fails closed when sign-in produced no cookie', () => {
    expect(() => buildZapAuthHeader([])).toThrow();
  });

  it('signs in over HTTP with the one-time password and returns the cookie', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'set-cookie': 'better-auth.session_token=tok.sig; Path=/; HttpOnly' },
        }),
      ),
    );
    const cookie = await signInForSessionCookie({
      baseUrl: 'http://127.0.0.1:3000',
      email: 'zap-admin@example.test',
      password: 'one-time-pw',
      fetch: fetchMock,
    });
    expect(cookie).toBe('better-auth.session_token=tok.sig');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    const requestUrl =
      typeof url === 'string' ? url : url instanceof URL ? url.href : (url?.url ?? '');
    const body = typeof init?.body === 'string' ? init.body : '';
    expect(requestUrl).toBe('http://127.0.0.1:3000/api/auth/sign-in/email');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(body)).toMatchObject({
      email: 'zap-admin@example.test',
      password: 'one-time-pw',
    });
  });

  it('fails when sign-in is refused, without leaking the password', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ code: 'INVALID' }), { status: 401 })),
    );
    let message = '';
    try {
      await signInForSessionCookie({
        baseUrl: 'http://127.0.0.1:3000',
        email: 'zap-admin@example.test',
        password: 'one-time-pw-MARKER',
        fetch: fetchMock,
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toBe('');
    expect(message).not.toContain('one-time-pw-MARKER');
  });

  it('sends an Origin header equal to the origin of baseUrl (Better Auth form CSRF check)', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response('{}', {
          status: 200,
          headers: { 'set-cookie': 'better-auth.session_token=tok.sig; Path=/; HttpOnly' },
        }),
      ),
    );
    await signInForSessionCookie({
      baseUrl: 'http://127.0.0.1:3000',
      email: 'zap-admin@example.test',
      password: 'one-time-pw',
      fetch: fetchMock,
    });
    const [, init] = fetchMock.mock.calls[0] ?? [];
    const headers = new Headers(init?.headers);
    expect(headers.get('origin')).toBe('http://127.0.0.1:3000');
  });

  async function refusalMessage(body: string, password: string): Promise<string> {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(body, { status: 403 })));
    try {
      await signInForSessionCookie({
        baseUrl: 'http://127.0.0.1:3000',
        email: 'zap-admin@example.test',
        password,
        fetch: fetchMock,
      });
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return '';
  }

  it("names Better Auth's stable error code from the JSON body when sign-in is refused", async () => {
    const message = await refusalMessage(
      JSON.stringify({ code: 'MISSING_OR_NULL_ORIGIN', message: 'Missing or null Origin' }),
      'one-time-pw-MARKER',
    );
    expect(message).toContain('403');
    expect(message).toContain('MISSING_OR_NULL_ORIGIN');
    expect(message).not.toContain('one-time-pw-MARKER');
  });

  it.each([
    'Invalid origin with spaces',
    'lower_case_code',
    'one-time-pw-MARKER',
    'CODE WITH SPACES',
    'MIXED_case',
  ])('never echoes a body code that is not an upper-case identifier: %s', async (code) => {
    const message = await refusalMessage(JSON.stringify({ code }), 'one-time-pw-MARKER');
    expect(message).not.toBe('');
    expect(message).not.toContain(code);
    expect(message).not.toContain('one-time-pw-MARKER');
  });
});

describe('ZAP baseline workflow pin (Q30)', () => {
  it('pins zaproxy/action-baseline by the v0.15.0 commit SHA and the ZAP image by digest', () => {
    const workflow = readFileSync(
      fileURLToPath(new URL('../../../.github/workflows/ci.yml', import.meta.url)),
      'utf8',
    );
    expect(workflow).toContain('zaproxy/action-baseline@de8ad967d3548d44ef623df22cf95c3b0baf8b25');
    expect(workflow).not.toContain('41aee98ebc7cf2802c3beae4e7d4336413a21e43');
    expect(workflow).not.toMatch(/zaproxy\/action-baseline@(?![0-9a-f]{40}\b)/);
    expect(workflow).toContain(
      'ghcr.io/zaproxy/zaproxy@sha256:781a2bdaea47324e7bab583e2263f21d257b0aee61ed51521a5be45f5f5081ef',
    );
    expect(workflow).toMatch(
      /docker_name:\s*['"]?ghcr\.io\/zaproxy\/zaproxy@sha256:781a2bdaea47324e7bab583e2263f21d257b0aee61ed51521a5be45f5f5081ef['"]?/,
    );
    expect(workflow).toContain('ZAP_AUTH_HEADER');
  });
});

/**
 * `043` task 4.6b: the bootstrap CLI moved to `apps/api/scripts/bootstrap-admin.ts`
 * and needs the `tayzu_app` `DATABASE_URL`, `AUTH_DATABASE_URL`, `CERBOS_ADDRESS`
 * and the allowed origins, plus the operator's opaque id (`TAYZU_OPERATOR_ID`,
 * Resolved decision Q116). The new variables are required for the seed run only.
 *
 * ## Production symbols expected (scripts/ci/zap-seed.ts)
 *
 * ```ts
 * export interface ZapSeedConfig {
 *   // ...the existing fields, plus:
 *   authDatabaseUrl: string;  // AUTH_DATABASE_URL (seed mode)
 *   cerbosAddress: string;    // CERBOS_ADDRESS (seed mode)
 *   allowedOrigins: string;   // ALLOWED_ORIGINS (seed mode)
 *   operatorId: string;       // TAYZU_OPERATOR_ID (seed mode), the catalog id pattern
 * }
 * // The existing one-argument call keeps its behavior (it is what `--refresh`
 * // uses). The seed run passes `{ mode: 'seed' }`, which requires the new variables.
 * export function parseZapSeedConfig(
 *   env: Readonly<Record<string, string | undefined>>,
 *   options?: { readonly mode?: 'seed' | 'refresh' },
 * ): ZapSeedConfig;
 * ```
 */
describe('ZAP seed script: the moved bootstrap CLI (task 4.6b)', () => {
  const seedEnv = {
    ...completeEnv,
    AUTH_DATABASE_URL: `postgres://tayzu_auth:${DB_MARKER}@localhost:5432/tayzu_ci`,
    CERBOS_ADDRESS: 'localhost:3593',
    ALLOWED_ORIGINS: 'https://localhost:3000',
    TAYZU_OPERATOR_ID: 'ci:zap-seed',
  } as const;

  it('reads the four variables of the CLI and the operator id in seed mode', () => {
    const config = parseZapSeedConfig(seedEnv, { mode: 'seed' });

    expect(config.databaseUrl).toBe(seedEnv.DATABASE_URL);
    expect(config.authDatabaseUrl).toBe(seedEnv.AUTH_DATABASE_URL);
    expect(config.cerbosAddress).toBe('localhost:3593');
    expect(config.allowedOrigins).toBe('https://localhost:3000');
    expect(config.operatorId).toBe('ci:zap-seed');
  });

  it.each(['AUTH_DATABASE_URL', 'CERBOS_ADDRESS', 'ALLOWED_ORIGINS', 'TAYZU_OPERATOR_ID'] as const)(
    'seed mode fails fast naming %s when it is missing or blank, without echoing any value',
    (name) => {
      for (const bad of [undefined, '', '   ']) {
        let message = '';
        try {
          parseZapSeedConfig({ ...seedEnv, [name]: bad }, { mode: 'seed' });
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        }
        expect(message).toContain(name);
        expect(message).not.toContain(SECRET_MARKER);
        expect(message).not.toContain(DB_MARKER);
      }
    },
  );

  it.each(['operator@example.test', 'has space', '', 'a'.repeat(129)])(
    'seed mode rejects the operator id %j, which is not of the catalog id pattern',
    (operatorId) => {
      expect(() =>
        parseZapSeedConfig({ ...seedEnv, TAYZU_OPERATOR_ID: operatorId }, { mode: 'seed' }),
      ).toThrow(/TAYZU_OPERATOR_ID/);
    },
  );

  it('--refresh still parses with DATABASE_URL=unused and none of the new variables', () => {
    const refreshEnv = {
      DATABASE_URL: 'unused',
      // 048 D4: a well-formed unused list replaces `BETTER_AUTH_SECRET=unused`.
      BETTER_AUTH_SECRETS: `1:${'unused'.repeat(6)}`,
      ZAP_TARGET_URL: 'http://localhost:3000',
      ZAP_SEED_ORIGIN: 'https://localhost:3000',
    };

    expect(() => parseZapSeedConfig(refreshEnv)).not.toThrow();
    expect(() => parseZapSeedConfig(refreshEnv, { mode: 'refresh' })).not.toThrow();
    expect(() => parseZapSeedConfig(refreshEnv, { mode: 'seed' })).toThrow();
  });

  it('the seed runs the moved CLI through @tayzu/api and no longer touches packages/auth', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../../scripts/ci/zap-seed.ts', import.meta.url)),
      'utf8',
    );

    expect(source).toContain('apps/api/scripts/bootstrap-admin');
    expect(source).toContain('@tayzu/api');
    expect(source).not.toContain('packages/auth/scripts/bootstrap-admin');
    expect(source).not.toContain('@tayzu/auth');
    for (const name of [
      'AUTH_DATABASE_URL',
      'CERBOS_ADDRESS',
      'ALLOWED_ORIGINS',
      'TAYZU_OPERATOR_ID',
    ]) {
      expect(source, name).toContain(name);
    }
  });
});

/**
 * `043` task 13.5b: the bootstrap password is temporary, so the first sign-in only
 * reaches `/change-password` (13.5). The seed changes it to a policy-compliant
 * password (8.1) before enrolling MFA, and uses the new one afterwards.
 */
describe('ZAP seed script: honors the forced password change (task 13.5b)', () => {
  const TEMPORARY = 'Temp0rary!Bootstrap-Pw#2468';
  const BASE32_SECRET = 'JBSWY3DPEHPK3PXP';

  it('changes the temporary password to a policy-compliant one before MFA enrollment and uses it afterwards', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    try {
      const calls: { path: string; body: Record<string, unknown>; cookie: string | null }[] = [];
      const fakeFetch = vi.fn<typeof fetch>((input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        );
        const headers = new Headers(init?.headers);
        const body =
          typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        calls.push({
          path: url.pathname.replace('/api/auth', ''),
          body,
          cookie: headers.get('cookie'),
        });
        const path = url.pathname.replace('/api/auth', '');
        const respond = (json: unknown, cookie: string): Response =>
          new Response(JSON.stringify(json), {
            status: 200,
            headers: { 'set-cookie': `better-auth.session_token=${cookie}; Path=/; HttpOnly` },
          });
        if (path === '/two-factor/enable') {
          return Promise.resolve(
            respond({ totpURI: `otpauth://totp/Tayzu?secret=${BASE32_SECRET}` }, 'enabled.sig'),
          );
        }
        return Promise.resolve(respond({ ok: true }, `${path.replace(/\W/g, '')}.sig`));
      });

      const pending = mfaSessionCookie(
        { baseUrl: 'http://127.0.0.1:3000', origin: 'http://127.0.0.1:3000', fetch: fakeFetch },
        { email: 'zap-admin@example.test', password: TEMPORARY },
      );
      await vi.advanceTimersByTimeAsync(31_000);
      await pending;

      const paths = calls.map((call) => call.path);
      const change = paths.indexOf('/change-password');
      const enable = paths.indexOf('/two-factor/enable');
      expect(change).toBeGreaterThan(-1);
      expect(enable).toBeGreaterThan(change);
      // Only the sign-in precedes the change.
      expect(paths.slice(0, change)).toEqual(['/sign-in/email']);

      const changeCall = calls[change];
      expect(changeCall?.cookie).toContain('better-auth.session_token=');
      expect(changeCall?.body['currentPassword']).toBe(TEMPORARY);
      const newPassword = changeCall?.body['newPassword'];
      expect(typeof newPassword).toBe('string');
      expect(newPassword).not.toBe(TEMPORARY);
      expect(validatePassword(String(newPassword)).ok).toBe(true);

      // Afterwards the new password is the credential, never the temporary one.
      expect(calls[enable]?.body['password']).toBe(newPassword);
      const laterSignIns = calls.slice(change + 1).filter((c) => c.path === '/sign-in/email');
      expect(laterSignIns.length).toBeGreaterThan(0);
      for (const signIn of laterSignIns) expect(signIn.body['password']).toBe(newPassword);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * `048` task 4.1 (design D4, Resolved decision Q9): `BETTER_AUTH_SECRET` is retired and
 * `bootstrap-admin` refuses it, so `scripts/ci/zap-seed.ts:85,183` reads
 * `BETTER_AUTH_SECRETS` into `ZapSeedConfig.betterAuthSecrets` and forwards it to
 * `bootstrap-admin` under that name.
 */
describe('ZAP seed script: the versioned secrets (048 task 4.1, design D4)', () => {
  const source = (): string =>
    readFileSync(
      fileURLToPath(new URL('../../../scripts/ci/zap-seed.ts', import.meta.url)),
      'utf8',
    );

  it('reads BETTER_AUTH_SECRETS, and the retired BETTER_AUTH_SECRET alone does not satisfy it', () => {
    expect(parseZapSeedConfig(completeEnv).betterAuthSecrets).toBe(completeEnv.BETTER_AUTH_SECRETS);

    let message = '';
    try {
      parseZapSeedConfig({
        DATABASE_URL: completeEnv.DATABASE_URL,
        ZAP_TARGET_URL: completeEnv.ZAP_TARGET_URL,
        BETTER_AUTH_SECRET: SECRET_MARKER,
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('BETTER_AUTH_SECRETS');
    expect(message).not.toContain(SECRET_MARKER);
  });

  it('forwards BETTER_AUTH_SECRETS to bootstrap-admin and never names BETTER_AUTH_SECRET', () => {
    const text = source();

    expect(text).toMatch(/\bBETTER_AUTH_SECRETS:\s*config\.betterAuthSecrets\b/);
    expect(text).not.toMatch(/['"]BETTER_AUTH_SECRET['"]/);
    expect(text).not.toMatch(/\bBETTER_AUTH_SECRET\s*:/);
    expect(text).not.toMatch(/\bbetterAuthSecret\b/);
  });
});

/**
 * `046` task 11.3 (design D13, N17; Resolved decision Q110, open to Checkpoint 2):
 * the seed creates the DAST target user, a second, non-admin human user of the
 * seeded organization, so the identity scan never targets the scanning admin
 * (scenario "Targeted operations hit the seeded user"), and hands its id to
 * `dast.sh` through the seed's env file.
 *
 * ## Production symbols expected
 *
 * ```ts
 * // scripts/ci/zap-seed.ts
 * // POST `${baseUrl}/v1/users` as the seeded admin (its cookie, `x-csrf-token: orpc`,
 * // JSON `{ email, name, role: 'member' }` with an email other than the admin's);
 * // resolves to the created user's `userId`, the email it sent and, since Q112, the
 * // answer's `temporaryPassword` (the seed signs the target in with it, then drops it).
 * // Fails closed, never quoting the temporary password, on a non-2xx answer or a body
 * // without a non-blank string `userId` or a non-blank string `temporaryPassword`.
 * export function seedTargetUser(
 *   client: { baseUrl: string; origin: string; fetch: typeof fetch },
 *   cookie: string,
 *   adminEmail: string,
 * ): Promise<{ readonly userId: string; readonly email: string; readonly temporaryPassword: string }>;
 * // Appends `ZAP_TARGET_USER_ID=<id>` to `ZAP_ENV_FILE` (else `GITHUB_ENV`); throws
 * // without either, or on a blank id or one with a line break.
 * export function publishTargetUser(env: Readonly<Record<string, string | undefined>>, userId: string): void;
 * ```
 *
 * `main` calls both after the admin is enrolled; `--refresh` calls neither.
 */
describe('ZAP seed script: the DAST target user (046 task 11.3, design D13)', () => {
  interface TargetUserModule {
    readonly seedTargetUser: (
      client: { baseUrl: string; origin: string; fetch: typeof fetch },
      cookie: string,
      adminEmail: string,
    ) => Promise<{
      readonly userId: string;
      readonly email: string;
      readonly temporaryPassword: string;
    }>;
    readonly publishTargetUser: (
      env: Readonly<Record<string, string | undefined>>,
      userId: string,
    ) => void;
  }
  const load = async (): Promise<TargetUserModule> =>
    (await import('../../../scripts/ci/zap-seed.js')) satisfies TargetUserModule;

  const ADMIN_EMAIL = 'zap-admin@example.test';
  const ADMIN_COOKIE = 'better-auth.session_token=admin.sig';
  const TEMP_PASSWORD_MARKER = 'temp-pw-marker-marker-marker';
  const client = (fetchMock: typeof fetch) => ({
    baseUrl: 'http://127.0.0.1:3000',
    origin: 'https://localhost:3000',
    fetch: fetchMock,
  });

  function requestOf(fetchMock: ReturnType<typeof vi.fn<typeof fetch>>): {
    url: string;
    init: RequestInit | undefined;
  } {
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    const requestUrl =
      typeof url === 'string' ? url : url instanceof URL ? url.href : (url?.url ?? '');
    return { url: requestUrl, init };
  }

  it('creates a second, non-admin user of the organization as the seeded admin and returns its id', async () => {
    const { seedTargetUser } = await load();
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            userId: 'target-user-id',
            email: 'zap-target@example.test',
            temporaryPassword: TEMP_PASSWORD_MARKER,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );

    const target = await seedTargetUser(client(fetchMock), ADMIN_COOKIE, ADMIN_EMAIL);

    expect(target.userId).toBe('target-user-id');
    // Q112: the seed signs the target in with the answer's temporary password.
    expect(target.temporaryPassword).toBe(TEMP_PASSWORD_MARKER);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { url, init } = requestOf(fetchMock);
    expect(url).toBe('http://127.0.0.1:3000/v1/users');
    expect(init?.method).toBe('POST');
    const headers = new Headers(init?.headers);
    expect(headers.get('cookie')).toBe(ADMIN_COOKIE);
    expect(headers.get('x-csrf-token')).toBe('orpc');
    expect(headers.get('content-type')).toMatch(/^application\/json/);
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
      string,
      unknown
    >;
    expect(body['role']).toBe('member');
    expect(typeof body['email']).toBe('string');
    expect(String(body['email']).toLowerCase()).not.toBe(ADMIN_EMAIL.toLowerCase());
    expect(target.email).toBe(body['email']);
    expect(typeof body['name']).toBe('string');
    expect(String(body['name']).trim()).not.toBe('');
  });

  it('fails closed on a refused creation or an answer without a user id, never quoting the temporary password', async () => {
    const { seedTargetUser } = await load();
    expect(typeof seedTargetUser).toBe('function');
    const answers = [
      new Response(JSON.stringify({ code: 'FORBIDDEN' }), { status: 403 }),
      new Response(JSON.stringify({ temporaryPassword: TEMP_PASSWORD_MARKER }), { status: 200 }),
      new Response(JSON.stringify({ userId: '  ', temporaryPassword: TEMP_PASSWORD_MARKER }), {
        status: 200,
      }),
      // Q112: without a temporary password the target cannot be enrolled.
      new Response(JSON.stringify({ userId: 'target-user-id' }), { status: 200 }),
      new Response(JSON.stringify({ userId: 'target-user-id', temporaryPassword: '  ' }), {
        status: 200,
      }),
    ];
    for (const answer of answers) {
      const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(answer));
      let message: string | undefined;
      try {
        await seedTargetUser(client(fetchMock), ADMIN_COOKIE, ADMIN_EMAIL);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message, String(answer.status)).toBeDefined();
      expect(message).not.toContain(TEMP_PASSWORD_MARKER);
    }
  });

  it('publishes ZAP_TARGET_USER_ID into the seed env file, keeping what is there', async () => {
    const { publishTargetUser } = await load();
    const file = join(mkdtempSync(join(tmpdir(), 'zap-seed-')), 'zap.env');
    writeFileSync(file, 'ZAP_AUTH_HEADER=Cookie\n');

    publishTargetUser({ ZAP_ENV_FILE: file }, 'target-user-id');

    const lines = readFileSync(file, 'utf8').split('\n');
    expect(lines).toContain('ZAP_AUTH_HEADER=Cookie');
    expect(lines).toContain('ZAP_TARGET_USER_ID=target-user-id');
  });

  it('refuses to publish without an env file, or a blank or multi-line id', async () => {
    const { publishTargetUser } = await load();
    expect(typeof publishTargetUser).toBe('function');
    expect(() => {
      publishTargetUser({}, 'target-user-id');
    }).toThrow();
    const file = join(mkdtempSync(join(tmpdir(), 'zap-seed-')), 'zap.env');
    for (const id of ['', '  ', 'target\nZAP_AUTH_HEADER=evil']) {
      expect(() => {
        publishTargetUser({ ZAP_ENV_FILE: file }, id);
      }, JSON.stringify(id)).toThrow();
    }
  });

  it('main seeds and publishes the target user; --refresh does neither', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../../scripts/ci/zap-seed.ts', import.meta.url)),
      'utf8',
    );
    const mainStart = source.indexOf('async function main(');
    const refreshStart = source.indexOf('async function refresh(');
    expect(mainStart).toBeGreaterThan(-1);
    expect(refreshStart).toBeGreaterThan(mainStart);
    const main = source.slice(mainStart, refreshStart);
    const refresh = source.slice(refreshStart, source.indexOf('\n}\n', refreshStart));

    const enrolledAt = main.indexOf('mfaSessionCookie(');
    const seedAt = main.indexOf('seedTargetUser(');
    const publishAt = main.indexOf('publishTargetUser(');
    expect(enrolledAt).toBeGreaterThan(-1);
    expect(seedAt).toBeGreaterThan(enrolledAt);
    expect(publishAt).toBeGreaterThan(seedAt);
    expect(refresh).not.toContain('seedTargetUser(');
    expect(refresh).not.toContain('publishTargetUser(');
  });
});

/**
 * `046` Resolved decision Q112 (amends Q111): a target user every identity operation
 * can act on. After `seedTargetUser`, the seed signs the target in with the temporary
 * password the creation answered, sets a new password and enrolls TOTP (the admin's
 * path, `mfaSessionCookie`), so `POST /v1/users/{user}/mfa/reset` has a factor to
 * reset; then, as the admin, it disables the target, so the scan's
 * `PUT /v1/users/{user}/status` `{"status":"Active"}` is an `admin_enable` from
 * `Disabled` (spec `043`) and answers 2xx in any scan order.
 *
 * ## Production symbols expected
 *
 * ```ts
 * // scripts/ci/zap-seed.ts
 * // 1. Enrolls the target exactly as `mfaSessionCookie` enrolls the admin
 * //    (`/api/auth/sign-in/email` with `target.email` and `target.temporaryPassword`,
 * //    `/change-password`, `/two-factor/enable`, `/two-factor/verify-totp`), never
 * //    with the admin cookie.
 * // 2. Then `PUT ${baseUrl}/v1/users/${userId}/status` with JSON `{"status":"Disabled"}`,
 * //    the admin cookie and `x-csrf-token: orpc`.
 * // Resolves to nothing (the target's passwords and TOTP secret never leave it);
 * // fails closed on any non-2xx, never disabling a target it could not enroll, and
 * // never printing or quoting the temporary password, the new password or the secret.
 * export function enrollAndDisableTargetUser(
 *   client: { baseUrl: string; origin: string; fetch: typeof fetch },
 *   adminCookie: string,
 *   target: { readonly userId: string; readonly email: string; readonly temporaryPassword: string },
 * ): Promise<void>;
 * ```
 *
 * `main` calls it after `seedTargetUser` and before `publishTargetUser`; `--refresh`
 * does not.
 */
describe('ZAP seed script: the target user is enrolled, then disabled (046 Q112)', () => {
  interface TargetEnrollmentModule {
    readonly enrollAndDisableTargetUser: (
      client: { baseUrl: string; origin: string; fetch: typeof fetch },
      adminCookie: string,
      target: {
        readonly userId: string;
        readonly email: string;
        readonly temporaryPassword: string;
      },
    ) => Promise<void>;
  }
  const load = async (): Promise<TargetEnrollmentModule> =>
    (await import('../../../scripts/ci/zap-seed.js')) satisfies TargetEnrollmentModule;

  const BASE_URL = 'http://127.0.0.1:3000';
  const ADMIN_COOKIE = 'better-auth.session_token=admin.sig';
  const TARGET = {
    userId: 'target-user-id',
    email: 'zap-target@example.test',
    temporaryPassword: 'Temp0rary!Target-Pw#MARKER-1357',
  } as const;
  const TARGET_SECRET = 'TESTTESTTESTTESTTESTTESTTESTTEST';

  interface Call {
    readonly method: string;
    readonly path: string;
    readonly body: Record<string, unknown>;
    readonly headers: Headers;
  }

  function stubFetch(failOn?: { method: string; path: string }): {
    calls: Call[];
    fetch: ReturnType<typeof vi.fn<typeof fetch>>;
  } {
    const calls: Call[] = [];
    const fakeFetch = vi.fn<typeof fetch>((input, init) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      );
      const method = (init?.method ?? 'GET').toUpperCase();
      const body =
        typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      calls.push({ method, path: url.pathname, body, headers: new Headers(init?.headers) });
      if (failOn !== undefined && failOn.method === method && failOn.path === url.pathname) {
        return Promise.resolve(
          new Response(JSON.stringify({ code: 'FORBIDDEN' }), { status: 403 }),
        );
      }
      const respond = (json: unknown, cookie: string): Response =>
        new Response(JSON.stringify(json), {
          status: 200,
          headers: { 'set-cookie': `better-auth.session_token=${cookie}; Path=/; HttpOnly` },
        });
      if (url.pathname === '/api/auth/two-factor/enable') {
        return Promise.resolve(
          respond({ totpURI: `otpauth://totp/Tayzu?secret=${TARGET_SECRET}` }, 'target.enabled'),
        );
      }
      if (url.pathname.startsWith('/api/auth/')) {
        return Promise.resolve(respond({ ok: true }, `target.${url.pathname.replace(/\W/g, '')}`));
      }
      return Promise.resolve(new Response(null, { status: 200 }));
    });
    return { calls, fetch: fakeFetch };
  }

  async function run(
    fakeFetch: typeof fetch,
  ): Promise<{ result: unknown; error: unknown; printed: string }> {
    const { enrollAndDisableTargetUser } = await load();
    expect(typeof enrollAndDisableTargetUser).toBe('function');
    const printed: string[] = [];
    const capture = (...args: unknown[]): void => {
      printed.push(args.map(String).join(' '));
    };
    const spies = [
      vi.spyOn(console, 'log').mockImplementation(capture),
      vi.spyOn(console, 'info').mockImplementation(capture),
      vi.spyOn(console, 'warn').mockImplementation(capture),
      vi.spyOn(console, 'error').mockImplementation(capture),
      vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
        capture(chunk);
        return true;
      }),
      vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
        capture(chunk);
        return true;
      }),
    ];
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    try {
      let result: unknown;
      let error: unknown;
      const pending = enrollAndDisableTargetUser(
        { baseUrl: BASE_URL, origin: 'https://localhost:3000', fetch: fakeFetch },
        ADMIN_COOKIE,
        TARGET,
      ).then(
        (value) => {
          result = value;
        },
        (caught: unknown) => {
          error = caught;
        },
      );
      await vi.advanceTimersByTimeAsync(31_000);
      await pending;
      return { result, error, printed: printed.join('\n') };
    } finally {
      vi.useRealTimers();
      for (const spy of spies) spy.mockRestore();
    }
  }

  const isStatusCall = (call: Call): boolean =>
    call.method === 'PUT' && call.path === `/v1/users/${TARGET.userId}/status`;

  it('signs the target in with its temporary password, sets a new one and enrolls TOTP, never as the admin', async () => {
    const { calls, fetch: fakeFetch } = stubFetch();
    const { error } = await run(fakeFetch);
    expect(error).toBeUndefined();

    const auth = calls.filter((call) => call.path.startsWith('/api/auth/'));
    const paths = auth.map((call) => call.path);
    expect(paths[0]).toBe('/api/auth/sign-in/email');
    expect(auth[0]?.body).toMatchObject({
      email: TARGET.email,
      password: TARGET.temporaryPassword,
    });

    const change = paths.indexOf('/api/auth/change-password');
    const enable = paths.indexOf('/api/auth/two-factor/enable');
    const verify = paths.indexOf('/api/auth/two-factor/verify-totp');
    expect(change).toBeGreaterThan(0);
    expect(enable).toBeGreaterThan(change);
    expect(verify).toBeGreaterThan(enable);

    const changeCall = auth[change];
    expect(changeCall?.body['currentPassword']).toBe(TARGET.temporaryPassword);
    const newPassword = changeCall?.body['newPassword'];
    expect(typeof newPassword).toBe('string');
    expect(newPassword).not.toBe(TARGET.temporaryPassword);
    expect(validatePassword(String(newPassword)).ok).toBe(true);
    expect(auth[enable]?.body['password']).toBe(newPassword);
    expect(String(auth[verify]?.body['code'])).toMatch(/^\d{6}$/);

    for (const call of auth) {
      expect(call.headers.get('cookie') ?? '', call.path).not.toContain('admin.sig');
    }
  });

  it('then disables the target as the admin: PUT /v1/users/{id}/status {"status":"Disabled"} with the admin cookie and x-csrf-token orpc', async () => {
    const { calls, fetch: fakeFetch } = stubFetch();
    const { error } = await run(fakeFetch);
    expect(error).toBeUndefined();

    const statusCalls = calls.filter(isStatusCall);
    expect(statusCalls).toHaveLength(1);
    const status = statusCalls[0];
    expect(status?.body).toEqual({ status: 'Disabled' });
    expect(status?.headers.get('cookie')).toBe(ADMIN_COOKIE);
    expect(status?.headers.get('x-csrf-token')).toBe('orpc');
    expect(status?.headers.get('content-type')).toMatch(/^application\/json/);

    // Enrollment before the disable: every auth call precedes the status change.
    const statusAt = calls.findIndex(isStatusCall);
    const lastAuthAt = calls.map((call) => call.path.startsWith('/api/auth/')).lastIndexOf(true);
    expect(lastAuthAt).toBeGreaterThan(-1);
    expect(statusAt).toBeGreaterThan(lastAuthAt);
    // Nothing else is touched.
    expect(calls.filter((call) => !call.path.startsWith('/api/auth/'))).toHaveLength(1);
  });

  it('resolves to nothing and never prints the temporary password, the new password or the TOTP secret', async () => {
    const { calls, fetch: fakeFetch } = stubFetch();
    const { result, error, printed } = await run(fakeFetch);
    expect(error).toBeUndefined();
    expect(result).toBeUndefined();

    const newPassword = String(
      calls.find((call) => call.path === '/api/auth/change-password')?.body['newPassword'],
    );
    expect(newPassword).not.toBe('undefined');
    for (const secret of [TARGET.temporaryPassword, newPassword, TARGET_SECRET]) {
      expect(printed).not.toContain(secret);
    }
  });

  it('never disables a target it could not enroll, and fails without quoting a secret', async () => {
    const { calls, fetch: fakeFetch } = stubFetch({
      method: 'POST',
      path: '/api/auth/two-factor/verify-totp',
    });
    const { error, printed } = await run(fakeFetch);

    expect(error).toBeInstanceOf(Error);
    expect(calls.some(isStatusCall)).toBe(false);
    const message = (error as Error).message;
    for (const secret of [TARGET.temporaryPassword, TARGET_SECRET]) {
      expect(message).not.toContain(secret);
      expect(printed).not.toContain(secret);
    }
  });

  it('fails closed when the admin cannot disable the target, without quoting a secret', async () => {
    const { calls, fetch: fakeFetch } = stubFetch({
      method: 'PUT',
      path: `/v1/users/${TARGET.userId}/status`,
    });
    const { error, printed } = await run(fakeFetch);

    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    const newPassword = String(
      calls.find((call) => call.path === '/api/auth/change-password')?.body['newPassword'],
    );
    for (const secret of [TARGET.temporaryPassword, newPassword, TARGET_SECRET]) {
      expect(message).not.toContain(secret);
      expect(printed).not.toContain(secret);
    }
  });

  it('main enrolls and disables the target after seeding it and before publishing it; --refresh does none of this', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../../scripts/ci/zap-seed.ts', import.meta.url)),
      'utf8',
    );
    const mainStart = source.indexOf('async function main(');
    const refreshStart = source.indexOf('async function refresh(');
    expect(mainStart).toBeGreaterThan(-1);
    expect(refreshStart).toBeGreaterThan(mainStart);
    const main = source.slice(mainStart, refreshStart);
    const refresh = source.slice(refreshStart, source.indexOf('\n}\n', refreshStart));

    const seedAt = main.indexOf('seedTargetUser(');
    const enrollAt = main.indexOf('enrollAndDisableTargetUser(');
    const publishAt = main.indexOf('publishTargetUser(');
    expect(seedAt).toBeGreaterThan(-1);
    expect(enrollAt).toBeGreaterThan(seedAt);
    expect(publishAt).toBeGreaterThan(enrollAt);

    expect(refresh).not.toContain('enrollAndDisableTargetUser(');
    expect(refresh).not.toContain('/status');
    expect(refresh).not.toContain('temporaryPassword');
  });

  it('the script never prints or writes the target temporary password', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../../scripts/ci/zap-seed.ts', import.meta.url)),
      'utf8',
    );
    const sinks =
      /\b(?:console\.\w+|process\.std(?:out|err)\.write|writeFileSync|appendFileSync)\s*\(/;
    const statements = source.split(/;\s*\n/);
    for (const statement of statements.filter((s) => sinks.test(s))) {
      expect(statement).not.toMatch(/temporaryPassword/);
    }
  });
});

/**
 * `047` task 14.3 (design SEC12): the DAST scan reaches the customization routes with a
 * seeded layout, shared view and appearance. A view is addressed by a UUID the server
 * chooses, so its id goes to `dast.sh` through the seed's env file, as the target user's.
 *
 * ## Production symbols expected
 *
 * ```ts
 * // scripts/ci/zap-seed.ts
 * // As the seeded admin (its cookie, `x-csrf-token: orpc`): sets the layout of the
 * // placeholder blueprint, creates a shared view of it and sets the appearance. Resolves
 * // to the id of the view. Idempotent: a 409 means the resource exists, and the id is
 * // then the one of the shared view in the list of the blueprint. Fails closed on any
 * // other refusal and on an id that is not a UUID.
 * export function seedCustomization(
 *   client: { baseUrl: string; origin: string; fetch: typeof fetch },
 *   cookie: string,
 * ): Promise<string>;
 * // Appends `ZAP_TARGET_VIEW_ID=<id>`, like `publishTargetUser`.
 * export function publishTargetView(env: Readonly<Record<string, string | undefined>>, viewId: string): void;
 * ```
 *
 * `main` calls the first after `seedPlaceholderResources`; `--refresh` calls neither.
 */
describe('ZAP seed script: the customization of the placeholder blueprint (047 task 14.3)', () => {
  interface CustomizationModule {
    readonly seedCustomization: (
      client: { baseUrl: string; origin: string; fetch: typeof fetch },
      cookie: string,
    ) => Promise<string>;
    readonly publishTargetView: (
      env: Readonly<Record<string, string | undefined>>,
      viewId: string,
    ) => void;
  }
  const load = async (): Promise<CustomizationModule> =>
    (await import('../../../scripts/ci/zap-seed.js')) satisfies CustomizationModule;

  const ADMIN_COOKIE = 'better-auth.session_token=admin.sig';
  const VIEW_ID = '0198c5a2-6f1e-7c3b-9d4a-2b7e5f8a1c60';
  const OTHER_ID = '0198c5a2-6f1e-7c3b-9d4a-2b7e5f8a1c61';
  const LAYOUT = '/v1/blueprints/blueprint/layout';
  const VIEWS = '/v1/blueprints/blueprint/views';
  const APPEARANCE = '/v1/appearance';

  interface Call {
    readonly operation: string;
    readonly body: Record<string, unknown>;
    readonly headers: Headers;
  }

  /** The three resources of the API, with its conflicts. `answers` replaces an operation. */
  function fakeApi(answers: Readonly<Record<string, () => Response>> = {}) {
    const calls: Call[] = [];
    const versions = new Map<string, number>();
    let view: Record<string, unknown> | undefined;
    const json = (body: unknown, status = 200): Response =>
      new Response(JSON.stringify(body), { status });
    const conflict = (code: string): Response => json({ code }, 409);

    const respond = (operation: string, body: Record<string, unknown>): Response => {
      const [method, path = ''] = operation.split(' ');
      if (operation === `POST ${VIEWS}`) {
        if (view !== undefined) return conflict('CATALOG_ALREADY_EXISTS');
        view = { ...body, id: VIEW_ID, version: 1 };
        return json(view);
      }
      if (operation === `GET ${VIEWS}`) {
        const decoys = [
          { ...view, id: OTHER_ID, visibility: 'personal' },
          { ...view, id: OTHER_ID, name: 'Another view' },
        ];
        return json({ items: view === undefined ? [] : [...decoys, view] });
      }
      if (path !== LAYOUT && path !== APPEARANCE) return json({ code: 'NOT_FOUND' }, 404);
      const version = versions.get(path);
      if (method === 'PUT') {
        if (body['expectedVersion'] !== version) return conflict('CATALOG_VERSION_CONFLICT');
        versions.set(path, (version ?? 0) + 1);
      }
      return json({ version: versions.get(path) ?? null, canUpdate: true });
    };

    const fakeFetch = vi.fn<typeof fetch>((input, init) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      );
      const operation = `${init?.method ?? 'GET'} ${url.pathname}`;
      const body =
        typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      calls.push({ operation, body, headers: new Headers(init?.headers) });
      return Promise.resolve(answers[operation]?.() ?? respond(operation, body));
    });
    const client = {
      baseUrl: 'http://127.0.0.1:3000',
      origin: 'https://localhost:3000',
      fetch: fakeFetch,
    };
    return { calls, client, versions };
  }

  it('creates a layout, a shared view and an appearance as the seeded admin, and returns the id of the view', async () => {
    const { seedCustomization } = await load();
    expect(typeof seedCustomization).toBe('function');
    const { calls, client } = fakeApi();

    expect(await seedCustomization(client, ADMIN_COOKIE)).toBe(VIEW_ID);

    const writes = calls.filter(({ operation }) => !operation.startsWith('GET '));
    expect(writes.map(({ operation }) => operation).sort()).toEqual([
      `POST ${VIEWS}`,
      `PUT ${APPEARANCE}`,
      `PUT ${LAYOUT}`,
    ]);
    for (const { operation, headers } of calls) {
      expect(headers.get('cookie'), operation).toBe(ADMIN_COOKIE);
    }
    for (const { operation, headers } of writes) {
      expect(headers.get('x-csrf-token'), operation).toBe('orpc');
      expect(headers.get('content-type'), operation).toMatch(/^application\/json/);
    }

    // What the API accepts.
    const bodyOf = (operation: string) => writes.find((call) => call.operation === operation)?.body;
    expect(() => parseLayout(bodyOf(`PUT ${LAYOUT}`)?.['layout'])).not.toThrow();
    const view = bodyOf(`POST ${VIEWS}`);
    expect(view?.['visibility']).toBe('shared');
    expect(() => parseSavedViewName(view?.['name'])).not.toThrow();
    expect(() => parseSavedViewConfig(view?.['config'])).not.toThrow();
    const appearance = parseAppearance(bodyOf(`PUT ${APPEARANCE}`));
    expect(Object.keys(appearance)).not.toEqual([]);
  });

  it('is idempotent: a second run succeeds and returns the id of the same shared view', async () => {
    const { seedCustomization } = await load();
    expect(typeof seedCustomization).toBe('function');
    const { client, versions } = fakeApi();
    await seedCustomization(client, ADMIN_COOKIE);

    expect(await seedCustomization(client, ADMIN_COOKIE)).toBe(VIEW_ID);
    expect([...versions.keys()].sort()).toEqual([APPEARANCE, LAYOUT]);
  });

  const refused = () => new Response(JSON.stringify({ code: 'AUTH_FORBIDDEN' }), { status: 403 });
  const answer =
    (body: unknown, status = 200) =>
    () =>
      new Response(JSON.stringify(body), { status });

  it.each<[string, Readonly<Record<string, () => Response>>]>([
    ['a refused layout', { [`PUT ${LAYOUT}`]: refused }],
    ['a refused view', { [`POST ${VIEWS}`]: refused }],
    ['a refused appearance', { [`PUT ${APPEARANCE}`]: refused }],
    ['a view with no id', { [`POST ${VIEWS}`]: answer({ name: 'x' }) }],
    ['a view whose id is not a UUID', { [`POST ${VIEWS}`]: answer({ id: 'view\nX=1' }) }],
    [
      'a view that exists and is not in the list',
      {
        [`POST ${VIEWS}`]: answer({ code: 'CATALOG_ALREADY_EXISTS' }, 409),
        [`GET ${VIEWS}`]: answer({ items: [] }),
      },
    ],
  ])('fails closed on %s, without quoting the cookie', async (_label, answers) => {
    const { seedCustomization } = await load();
    expect(typeof seedCustomization).toBe('function');

    const error: unknown = await seedCustomization(fakeApi(answers).client, ADMIN_COOKIE).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain('admin.sig');
  });

  it('publishes ZAP_TARGET_VIEW_ID into the seed env file, keeping what is there', async () => {
    const { publishTargetView } = await load();
    expect(typeof publishTargetView).toBe('function');
    const file = join(mkdtempSync(join(tmpdir(), 'zap-seed-')), 'zap.env');
    writeFileSync(file, 'ZAP_AUTH_HEADER=Cookie\n');

    publishTargetView({ ZAP_ENV_FILE: file }, VIEW_ID);

    const lines = readFileSync(file, 'utf8').split('\n');
    expect(lines).toContain('ZAP_AUTH_HEADER=Cookie');
    expect(lines).toContain(`ZAP_TARGET_VIEW_ID=${VIEW_ID}`);
  });

  it('refuses to publish without an env file, or an id that is not a UUID', async () => {
    const { publishTargetView } = await load();
    expect(typeof publishTargetView).toBe('function');
    expect(() => {
      publishTargetView({}, VIEW_ID);
    }).toThrow();
    const file = join(mkdtempSync(join(tmpdir(), 'zap-seed-')), 'zap.env');
    for (const id of ['', '  ', 'view', `${VIEW_ID}\nZAP_AUTH_HEADER=evil`]) {
      expect(() => {
        publishTargetView({ ZAP_ENV_FILE: file }, id);
      }, JSON.stringify(id)).toThrow();
    }
  });

  it('main seeds the customization after the placeholder blueprint and publishes the view; --refresh does neither', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../../scripts/ci/zap-seed.ts', import.meta.url)),
      'utf8',
    );
    const mainStart = source.indexOf('async function main(');
    const refreshStart = source.indexOf('async function refresh(');
    expect(mainStart).toBeGreaterThan(-1);
    expect(refreshStart).toBeGreaterThan(mainStart);
    const main = source.slice(mainStart, refreshStart);
    const refresh = source.slice(refreshStart, source.indexOf('\n}\n', refreshStart));

    const placeholderAt = main.indexOf('seedPlaceholderResources(');
    const seedAt = main.indexOf('seedCustomization(');
    expect(placeholderAt).toBeGreaterThan(-1);
    expect(seedAt).toBeGreaterThan(placeholderAt);
    expect(main.indexOf('publishTargetView(')).toBeGreaterThan(seedAt);
    expect(refresh).not.toContain('seedCustomization(');
    expect(refresh).not.toContain('publishTargetView(');
  });
});
