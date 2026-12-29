/**
 * Production bootstrap (task 11.1 fix-up; root CLAUDE.md TLS invariant, design
 * D5, D6). Reads the process environment once and builds both pools through
 * `@tayzu/db`'s `createPool`, which enforces `sslmode=verify-full`. The app
 * pool connects as `tayzu_app` (`DATABASE_URL`), Better Auth's as `tayzu_auth`
 * (`AUTH_DATABASE_URL`, never a fallback to the runtime URL).
 */
import { createPool } from '@tayzu/db';

import { loadConfig } from './config.js';
import { createEmailSender } from './email-sender.js';
import { createApp, type App } from './server.js';
import { createTrustProxy } from './trust-proxy.js';

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Startup assertion on a runtime database role (design Q62, D6): the role in
 * effect must not be a superuser, must not have BYPASSRLS and must own no
 * catalog table nor `machine_credential_revocation` (Q109) nor `tenant_deletion_marker`
 * (045 task 2.4), which the `catalog\_%` pattern does not match, so both are named. Judges
 * `current_user`, and throws a fixed message so nothing from the connection (host, password,
 * role name) reaches the error. Exported so the integration suite can call it, because the
 * startup call is skipped under `NODE_ENV=test`.
 */
export async function assertRuntimeRole(pool: ReturnType<typeof createPool>): Promise<void> {
  const result = await pool.query<{ privileged: boolean }>(
    `select (r.rolsuper or r.rolbypassrls or exists (
       select 1 from pg_class c
       where c.relowner = r.oid and c.relkind in ('r', 'p')
         and (c.relname like 'catalog\\_%'
              or c.relname in ('machine_credential_revocation', 'tenant_deletion_marker'))
     )) as privileged
     from pg_roles r where r.rolname = current_user`,
  );
  if (result.rows[0]?.privileged !== false) {
    throw new Error('A runtime database role is privileged: startup aborted');
  }
}

const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Fails closed: an unparsable URL counts as non-local. Never reads the credentials. */
function isLocalHost(url: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

export async function createAppFromEnv(env: Env): Promise<App> {
  const config = loadConfig(env);
  const isTestEnv = (env['NODE_ENV'] ?? process.env['NODE_ENV']) === 'test';
  // NODE_ENV=test relaxes the https checks, the role assertion and the OTLP requirement
  // (002 VCDM M12, Q98), so it is never allowed against a remote database.
  if (isTestEnv && !(isLocalHost(config.appDatabaseUrl) && isLocalHost(config.authDatabaseUrl))) {
    throw new Error('NODE_ENV=test requires a local database host: startup aborted');
  }
  const appUrl = config.appDatabaseUrl;
  const authUrl = config.authDatabaseUrl;
  const authSecrets = config.betterAuthSecrets;
  const { cerbosAddress, allowedOrigins } = config;

  const emailSender = createEmailSender(config);
  const appPool = createPool(appUrl);
  let authPool: ReturnType<typeof createPool> | undefined;
  try {
    authPool = createPool(authUrl);
    if (!isTestEnv) {
      await assertRuntimeRole(appPool);
      await assertRuntimeRole(authPool);
    }
    const built = await createApp({
      appPool,
      authPool,
      authSecrets,
      cerbosAddress,
      allowedOrigins,
      ...(config.betterAuthUrl === undefined ? {} : { baseUrl: config.betterAuthUrl }),
      backchannelLogoutRateLimitPerMinute: config.backchannelLogoutRateLimitPerMinute,
      trustProxy:
        'hops' in config.trustProxy ? createTrustProxy(config.trustProxy) : config.trustProxy,
      ...(config.sso === undefined ? {} : { sso: config.sso }),
      ...(config.github === undefined ? {} : { github: { config: config.github } }),
      ...(config.workflowKeys === undefined ? {} : { workflows: { keys: config.workflowKeys } }),
      // One configured pre-auth budget covers sign-in and two-factor verification (D20);
      // password checks have their own budget (Q52).
      preAuthRateLimit: {
        signIn: config.preAuthSignInRateLimit,
        twoFactorVerify: config.preAuthSignInRateLimit,
        passwordCheck: config.preAuthPasswordCheckRateLimit,
        // Step-up TOTP brute force on an existing session: 5 failures in 5 minutes per user (Q80).
        twoFactorVerifyUser: { max: 5, window: 300 },
      },
      rateLimit: config.rateLimit,
      tokenExchangeRateLimit: config.tokenExchangeRateLimit,
      tokenExchangeClientRateLimit: config.tokenExchangeClientRateLimit,
      machineCredentialRateLimit: {
        max: config.machineCredentialRateLimit.max,
        timeWindowMs: config.machineCredentialRateLimit.windowSeconds * 1000,
      },
      invitationAcceptRateLimit: {
        max: config.invitationAcceptRateLimit.max,
        window: config.invitationAcceptRateLimit.windowSeconds,
      },
      reauthorizationCallbackRateLimit: {
        max: config.reauthorizationCallbackRateLimit.max,
        window: config.reauthorizationCallbackRateLimit.windowSeconds,
      },
      bodyLimit: config.bodyLimit,
      mountIdentityRoutes: config.mountIdentityRoutes,
      credentialCap: config.credentialCap,
      serviceAccountCap: config.serviceAccountCap,
      orgDeletionWindowDays: config.orgDeletionWindowDays,
      embedHosts: config.embedHosts,
      ...(config.webDistDir === undefined ? {} : { webDistDir: config.webDistDir }),
      email: {
        sender: emailSender,
        ...(config.invitationLinkBaseUrl === undefined
          ? {}
          : { invitationLinkBaseUrl: config.invitationLinkBaseUrl }),
        ...(config.passwordResetLinkBaseUrl === undefined
          ? {}
          : { passwordResetLinkBaseUrl: config.passwordResetLinkBaseUrl }),
        disabledTenantIds: config.emailDisabledTenantIds,
        killSwitch: config.invitationEmailKillSwitch,
        // An empty list means no restriction, as for the sender's own allowlist.
        ...(config.emailRecipientDomainAllowlist.length === 0
          ? {}
          : { recipientDomainAllowlist: config.emailRecipientDomainAllowlist }),
        ...(config.identityTokenHmacSecret === undefined
          ? {}
          : { recipientKeySecret: config.identityTokenHmacSecret }),
        tenantCap: config.invitationTenantCap,
        recipientCap: config.invitationRecipientCap,
        noticeTenantCap: config.noticeTenantCap,
        passwordResetRequestRateLimit: config.passwordResetRequestRateLimit,
        passwordResetConfirmRateLimit: config.passwordResetConfirmRateLimit,
        passwordResetRecipientCap: config.passwordResetRecipientCap,
        passwordResetIpCap: config.passwordResetIpCap,
        passwordResetGlobalCap: config.passwordResetGlobalCap,
        passwordResetMinResponseMs: config.passwordResetMinResponseMs,
        recoveryNoticeRecipientCap: config.recoveryNoticeRecipientCap,
        accountCreatedNoticeTenantCap: config.accountCreatedNoticeTenantCap,
        accountCreatedNoticeGlobalCap: config.accountCreatedNoticeGlobalCap,
      },
    });
    const ownedAuthPool = authPool;
    return {
      ...built,
      async close(): Promise<void> {
        await built.close();
        await appPool.end();
        await ownedAuthPool.end();
      },
    };
  } catch (error) {
    await appPool.end();
    await authPool?.end();
    throw error;
  }
}
