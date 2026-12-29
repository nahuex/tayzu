/**
 * Startup configuration (task 14.1, design D15). Everything comes from the
 * environment (Key Vault references resolved by Azure Container Apps into env
 * vars; `.env` locally). A missing or malformed value throws an error that
 * names the variable and never contains a value.
 */
import { accessSync, constants, statSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';
import { isAbsolute, join } from 'node:path';

import { RATE_LIMIT_PRUNE_AGE_SECONDS, validateRecipient } from '@tayzu/auth';
import { parseGithubConfig, type GithubConfig } from '@tayzu/integrations';
import { parseWorkflowApiKeys, type WorkflowApiKeys } from '@tayzu/workflows';

import { parseAuthSecrets, type AuthSecret } from './auth-secrets.js';
import { parseEmbedHosts } from './embed-hosts.js';
import { TEST_TRUST_PROXY } from './trust-proxy.js';

type Env = Readonly<Record<string, string | undefined>>;

export interface Config {
  readonly appDatabaseUrl: string;
  readonly authDatabaseUrl: string;
  /** `BETTER_AUTH_SECRETS` (048 D4): every key version, the current one first. */
  readonly betterAuthSecrets: readonly AuthSecret[];
  readonly cerbosAddress: string;
  readonly allowedOrigins: readonly string[];
  /** Public base URL of the API (Q40): `https` outside test; undefined only in test. */
  readonly betterAuthUrl?: string;
  /** Origin of invitation links (Q32): `https` and in `allowedOrigins` outside test; undefined only in test. */
  readonly invitationLinkBaseUrl?: string;
  readonly passwordResetLinkBaseUrl?: string;
  /** Key of the per-recipient caps (Q93): at least 32 bytes outside test; undefined only in test when unset. */
  readonly identityTokenHmacSecret?: string;
  /** Email provider (Q96): required outside test; undefined only under test when unset. */
  readonly emailProvider?: 'smtp' | 'none';
  /** `SMTP_HOST` (050 D3): the relay's DNS host name; set only for `smtp`. */
  readonly smtpHost?: string;
  /** `SMTP_PORT` (050 D3, Q5): 587 (STARTTLS required) or 465 (implicit TLS); set only for `smtp`. */
  readonly smtpPort?: 587 | 465;
  /** `SMTP_USERNAME` (050 D3): a secret; set only for `smtp`. */
  readonly smtpUsername?: string;
  /** `SMTP_PASSWORD` (050 D3): a secret; set only for `smtp`. */
  readonly smtpPassword?: string;
  /** Sender address of the `smtp` provider; set only for `smtp`. */
  readonly emailSenderAddress?: string;
  /** Recipient domains a real sender may reach (Q67, Q99); empty when unset. */
  readonly emailRecipientDomainAllowlist: readonly string[];
  /** Tenants whose emails are suppressed (Q80); empty when unset. */
  readonly emailDisabledTenantIds: readonly string[];
  /** Visma Connect SSO (D23); undefined when none of its variables is set. */
  readonly sso?: {
    readonly discoveryUrl: string;
    readonly clientId: string;
    readonly clientSecret: string;
  };
  /** The GitHub App (004 D2): all of its variables, or undefined when none is set. */
  readonly github?: GithubConfig;
  /** The keys of the workflows (006 D10, D11): all of them, or undefined when none is set. */
  readonly workflowKeys?: WorkflowApiKeys;
  /** Pre-auth sign-in limit (D20); window in seconds. Enabled by default (Q39). */
  readonly preAuthSignInRateLimit: { readonly max: number; readonly window: number };
  /** Pre-auth password-check limit (Q52); window in seconds. Enabled by default (Q39). */
  readonly preAuthPasswordCheckRateLimit: { readonly max: number; readonly window: number };
  /** Per-principal `/v1/*` limit (D13). */
  readonly rateLimit: RateLimit;
  /** `POST /v1/auth/token` limit (D20). */
  readonly tokenExchangeRateLimit: RateLimit;
  /** `POST /v1/auth/token` limit per submitted client id (048 D7, Q21), apart from the per-IP one. */
  readonly tokenExchangeClientRateLimit: RateLimit;
  /** Invitation emails per tenant, shared by invite and resend (Q15); window in seconds. */
  readonly invitationTenantCap: { readonly max: number; readonly windowSeconds: number };
  /** Invitation emails per recipient (Q15); window in seconds. */
  readonly invitationRecipientCap: { readonly max: number; readonly windowSeconds: number };
  /** Notice emails per tenant (Q58); window in seconds. */
  readonly noticeTenantCap: { readonly max: number; readonly windowSeconds: number };
  /** Per-key verification limit of a machine credential (043 Q44); copied into each key at creation. */
  readonly machineCredentialRateLimit: { readonly max: number; readonly windowSeconds: number };
  /** Public invitation-accept route, per caller IP (Q138); window in seconds. */
  readonly invitationAcceptRateLimit: { readonly max: number; readonly windowSeconds: number };
  /** Re-authorization callback, per caller IP (Q140); window in seconds. */
  readonly reauthorizationCallbackRateLimit: {
    readonly max: number;
    readonly windowSeconds: number;
  };
  /** Reset request route, per caller IP (044 D9); window in seconds. */
  readonly passwordResetRequestRateLimit: { readonly max: number; readonly windowSeconds: number };
  /** Reset confirm route, per caller IP (044 D9); window in seconds. */
  readonly passwordResetConfirmRateLimit: { readonly max: number; readonly windowSeconds: number };
  /** Reset emails per recipient (044 D9, Q23); window in seconds. */
  readonly passwordResetRecipientCap: { readonly max: number; readonly windowSeconds: number };
  /** Reset emails per caller IP key (044 D9, Q28); window in seconds. */
  readonly passwordResetIpCap: { readonly max: number; readonly windowSeconds: number };
  /** Reset emails across the platform (044 D9); window in seconds. */
  readonly passwordResetGlobalCap: { readonly max: number; readonly windowSeconds: number };
  /** Recovery notice emails per recipient (044 D9); window in seconds. */
  readonly recoveryNoticeRecipientCap: { readonly max: number; readonly windowSeconds: number };
  /** Account-created notice emails per tenant (044 Q20); window in seconds. */
  readonly accountCreatedNoticeTenantCap: {
    readonly max: number;
    readonly windowSeconds: number;
  };
  /** Account-created notice emails across the platform (044 Q20); window in seconds. */
  readonly accountCreatedNoticeGlobalCap: {
    readonly max: number;
    readonly windowSeconds: number;
  };
  /** Minimum response time of the reset request route in milliseconds, 1..5000 (044 D9). */
  readonly passwordResetMinResponseMs: number;
  /** `INVITATION_EMAIL_KILL_SWITCH` (Q15): stops every invitation email when on. */
  readonly invitationEmailKillSwitch: boolean;
  /** Maximum request body in bytes (D13). */
  readonly bodyLimit: number;
  /** The most non-revoked credentials a tenant holds (043 Q56). */
  readonly credentialCap: number;
  /** The most service accounts a tenant holds (043 Q56). */
  readonly serviceAccountCap: number;
  /** `ORG_DELETION_WINDOW_DAYS` (045 D1, Q21): days from the deletion request to the purge. */
  readonly orgDeletionWindowDays: number;
  /** Back-channel logout budget per source IP per minute (D26, Q32). */
  readonly backchannelLogoutRateLimitPerMinute: number;
  /** Explicit opt-out of telemetry (Q41); only the exact `true` enables it. */
  readonly telemetryDisabled: boolean;
  /** `MOUNT_IDENTITY_ROUTES` (043 task 14.3, D15); off by default. */
  readonly mountIdentityRoutes: boolean;
  /** `WEB_DIST_DIR` (003 D9, Q21): absolute path of the web build; undefined when unset. */
  readonly webDistDir?: string;
  /** `EMBED_HOSTS` (060 D5): the sites whose pages an entity can show; empty when unset. */
  readonly embedHosts: readonly string[];
  /**
   * Proxy trust (048 D2, Q6): `TRUST_PROXY_HOPS` and `TRUST_PROXY_CIDRS` when both are set;
   * the loopback, link-local and unique-local list only under test when both are unset.
   */
  readonly trustProxy: TrustProxySetting;
}

/** The input of `createTrustProxy` (048 D2), or the default list kept under test. */
type TrustProxySetting =
  { readonly hops: number; readonly cidrs: readonly string[] } | typeof TEST_TRUST_PROXY;

interface RateLimit {
  readonly max: number;
  readonly timeWindowMs: number;
}

/** The accept route and the re-authorization callback: 10 per 60 seconds per IP (Q138, Q140). */
const DEFAULT_PUBLIC_ROUTE_LIMIT = { max: 10, windowSeconds: 60 } as const;
const DEFAULT_BACKCHANNEL_LOGOUT_RATE_LIMIT_PER_MINUTE = 600;

// Enabled defaults (Q39); the environment only tunes them.
const DEFAULT_SIGN_IN_LIMIT = { max: 10, windowSeconds: 60 };
const DEFAULT_PASSWORD_CHECK_LIMIT = { max: 10, windowSeconds: 60 };
const DEFAULT_PER_PRINCIPAL_LIMIT = { max: 600, windowSeconds: 60 };
const DEFAULT_TOKEN_EXCHANGE_LIMIT = { max: 30, windowSeconds: 60 };
const DEFAULT_TOKEN_EXCHANGE_CLIENT_LIMIT = { max: 60, windowSeconds: 60 };
const DEFAULT_INVITATION_TENANT_LIMIT = { max: 30, windowSeconds: 3600 };
const DEFAULT_INVITATION_RECIPIENT_LIMIT = { max: 3, windowSeconds: 86_400 };
const DEFAULT_NOTICE_TENANT_LIMIT = { max: 60, windowSeconds: 3600 };
const DEFAULT_MACHINE_CREDENTIAL_LIMIT = { max: 60, windowSeconds: 3600 };
const DEFAULT_PASSWORD_RESET_REQUEST_LIMIT = { max: 10, windowSeconds: 60 };
const DEFAULT_PASSWORD_RESET_CONFIRM_LIMIT = { max: 10, windowSeconds: 60 };
const DEFAULT_PASSWORD_RESET_RECIPIENT_CAP = { max: 5, windowSeconds: 3600 };
const DEFAULT_PASSWORD_RESET_IP_CAP = { max: 10, windowSeconds: 3600 };
const DEFAULT_PASSWORD_RESET_GLOBAL_CAP = { max: 600, windowSeconds: 3600 };
const DEFAULT_RECOVERY_NOTICE_RECIPIENT_CAP = { max: 10, windowSeconds: 86_400 };
const DEFAULT_ACCOUNT_CREATED_NOTICE_TENANT_CAP = { max: 20, windowSeconds: 86_400 };
const DEFAULT_ACCOUNT_CREATED_NOTICE_GLOBAL_CAP = { max: 1000, windowSeconds: 86_400 };
const DEFAULT_PASSWORD_RESET_MIN_RESPONSE_MS = 400;
const MAX_PASSWORD_RESET_MIN_RESPONSE_MS = 5000;
const DEFAULT_BODY_LIMIT_BYTES = 1_048_576;
const DEFAULT_CREDENTIAL_CAP = 200;
const DEFAULT_SERVICE_ACCOUNT_CAP = 50;
/** The org-deletion window bounds (045 D1, Q21); the marker's CHECK enforces the same range. */
const MIN_ORG_DELETION_WINDOW_DAYS = 7;
const MAX_ORG_DELETION_WINDOW_DAYS = 14;

function required(env: Env, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`${name} is required.`);
  }
  return value;
}

/** A variable that, when set (even empty), must be a positive integer. */
function optionalPositiveInt(env: Env, name: string): number | undefined {
  const value = env[name];
  if (value === undefined) {
    return undefined;
  }
  if (!/^[1-9]\d*$/.test(value.trim())) {
    throw new Error(`${name} is malformed (a positive integer is required).`);
  }
  const parsed = Number(value.trim());
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${name} is malformed (a positive integer is required).`);
  }
  return parsed;
}

/**
 * A rate-limit or cap window in seconds, at most the prune age of `auth.rate_limit` (046 D12):
 * a longer window would outlive the records it counts.
 */
function optionalWindowSeconds(env: Env, name: string): number | undefined {
  const value = optionalPositiveInt(env, name);
  if (value !== undefined && value > RATE_LIMIT_PRUNE_AGE_SECONDS) {
    throw new Error(`${name} is malformed (at most the seven-day prune age is allowed).`);
  }
  return value;
}

/** A max/window pair; each variable only tunes its enabled default (Q39). */
function limitWithDefaults(
  env: Env,
  maxName: string,
  windowName: string,
  defaults: { max: number; windowSeconds: number },
): { max: number; windowSeconds: number } {
  return {
    max: optionalPositiveInt(env, maxName) ?? defaults.max,
    windowSeconds: optionalWindowSeconds(env, windowName) ?? defaults.windowSeconds,
  };
}

/** `PASSWORD_RESET_MIN_RESPONSE_MS` (044 D9): an integer in 1..5000. */
function loadPasswordResetMinResponseMs(env: Env): number {
  const value = optionalPositiveInt(env, 'PASSWORD_RESET_MIN_RESPONSE_MS');
  if (value !== undefined && value > MAX_PASSWORD_RESET_MIN_RESPONSE_MS) {
    throw new Error(
      `PASSWORD_RESET_MIN_RESPONSE_MS is malformed (1 to ${String(MAX_PASSWORD_RESET_MIN_RESPONSE_MS)}).`,
    );
  }
  return value ?? DEFAULT_PASSWORD_RESET_MIN_RESPONSE_MS;
}

/** `ORG_DELETION_WINDOW_DAYS` (045 D1, Q21): an integer in 7..14, 14 by default. */
function loadOrgDeletionWindowDays(env: Env): number {
  const value = optionalPositiveInt(env, 'ORG_DELETION_WINDOW_DAYS');
  if (
    value !== undefined &&
    (value < MIN_ORG_DELETION_WINDOW_DAYS || value > MAX_ORG_DELETION_WINDOW_DAYS)
  ) {
    throw new Error(
      `ORG_DELETION_WINDOW_DAYS is malformed (${String(MIN_ORG_DELETION_WINDOW_DAYS)} to ${String(MAX_ORG_DELETION_WINDOW_DAYS)}).`,
    );
  }
  return value ?? MAX_ORG_DELETION_WINDOW_DAYS;
}

const SSO_VARIABLES = [
  'VISMA_CONNECT_DISCOVERY_URL',
  'VISMA_CONNECT_CLIENT_ID',
  'VISMA_CONNECT_CLIENT_SECRET',
] as const;

/** `VISMA_CONNECT_DISCOVERY_URL` (Q48, D23): `https` outside test; the value is never echoed. */
function loadDiscoveryUrl(env: Env): string {
  const isTest = (env['NODE_ENV'] ?? process.env['NODE_ENV']) === 'test';
  const value = required(env, 'VISMA_CONNECT_DISCOVERY_URL');
  let protocol: string;
  try {
    protocol = new URL(value.trim()).protocol;
  } catch {
    throw new Error('VISMA_CONNECT_DISCOVERY_URL is malformed (an absolute URL is required).');
  }
  if (protocol !== 'https:' && !(isTest && protocol === 'http:')) {
    throw new Error('VISMA_CONNECT_DISCOVERY_URL is malformed (https is required).');
  }
  return value;
}

function loadSso(env: Env): Config['sso'] {
  const present = SSO_VARIABLES.filter((name) => env[name] !== undefined);
  if (present.length === 0) {
    return undefined;
  }
  return {
    discoveryUrl: loadDiscoveryUrl(env),
    clientId: required(env, SSO_VARIABLES[1]),
    clientSecret: required(env, SSO_VARIABLES[2]),
  };
}

/**
 * `BETTER_AUTH_URL` (Q40): required outside test, and then it must be `https`.
 * Whenever it is set, in every environment, its origin must be one of
 * `ALLOWED_ORIGINS` (048 D3, Q18). An error never echoes either value.
 */
function loadBetterAuthUrl(env: Env, allowedOrigins: readonly string[]): string | undefined {
  const isTest = (env['NODE_ENV'] ?? process.env['NODE_ENV']) === 'test';
  if (isTest && env['BETTER_AUTH_URL'] === undefined) {
    return undefined;
  }
  const value = required(env, 'BETTER_AUTH_URL').trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('BETTER_AUTH_URL is malformed (an absolute URL is required).');
  }
  if (url.protocol !== 'https:' && !(isTest && url.protocol === 'http:')) {
    throw new Error('BETTER_AUTH_URL is malformed (https is required).');
  }
  if (!allowedOrigins.includes(url.origin)) {
    throw new Error('BETTER_AUTH_URL is malformed (its origin must be one of ALLOWED_ORIGINS).');
  }
  return value;
}

/**
 * A link base URL variable (`INVITATION_LINK_BASE_URL`, Q32, and
 * `PASSWORD_RESET_LINK_BASE_URL`, 044 D9): outside test it is required, `https`
 * and one of `ALLOWED_ORIGINS`; under test it is optional, `http` or `https`.
 * An error names the variable and never its value.
 */
function loadLinkBaseUrl(
  env: Env,
  name: string,
  allowedOrigins: readonly string[],
): string | undefined {
  const isTest = (env['NODE_ENV'] ?? process.env['NODE_ENV']) === 'test';
  if (isTest && env[name] === undefined) {
    return undefined;
  }
  const value = required(env, name).trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is malformed (an absolute URL is required).`);
  }
  if (isTest) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new Error(`${name} is malformed (https is required).`);
    }
    return value;
  }
  if (url.protocol !== 'https:') {
    throw new Error(`${name} is malformed (https is required).`);
  }
  if (!allowedOrigins.includes(url.origin)) {
    throw new Error(`${name} is malformed (it must be one of ALLOWED_ORIGINS).`);
  }
  return value;
}

const MIN_HMAC_SECRET_BYTES = 32;

/** `IDENTITY_TOKEN_HMAC_SECRET` (Q93): required outside test, 32 bytes minimum, never echoed. */
function loadIdentityTokenHmacSecret(env: Env): string | undefined {
  const isTest = (env['NODE_ENV'] ?? process.env['NODE_ENV']) === 'test';
  if (isTest && env['IDENTITY_TOKEN_HMAC_SECRET'] === undefined) {
    return undefined;
  }
  const value = required(env, 'IDENTITY_TOKEN_HMAC_SECRET');
  if (Buffer.byteLength(value, 'utf8') < MIN_HMAC_SECRET_BYTES) {
    throw new Error(
      `IDENTITY_TOKEN_HMAC_SECRET is malformed (at least ${String(MIN_HMAC_SECRET_BYTES)} bytes).`,
    );
  }
  return value;
}

/** `ALLOWED_ORIGINS` (Q56, Q40): `https` and wildcard-free outside test; origins are never echoed. */
function validateAllowedOrigins(env: Env, origins: readonly string[]): void {
  const isTest = (env['NODE_ENV'] ?? process.env['NODE_ENV']) === 'test';
  if (isTest) {
    return;
  }
  for (const origin of origins) {
    let protocol: string | undefined;
    try {
      protocol = origin.includes('*') ? undefined : new URL(origin).protocol;
    } catch {
      protocol = undefined;
    }
    if (protocol !== 'https:') {
      throw new Error('ALLOWED_ORIGINS is malformed (https origins without wildcards only).');
    }
  }
}

type EmailSettings = Pick<
  Config,
  | 'emailProvider'
  | 'smtpHost'
  | 'smtpPort'
  | 'smtpUsername'
  | 'smtpPassword'
  | 'emailSenderAddress'
  | 'emailRecipientDomainAllowlist'
>;

const RETIRED_ACS_VARIABLES = ['ACS_CONNECTION_STRING', 'ACS_ENDPOINT'] as const;

/**
 * The retired ACS variables (050 D3, Q11): either one set (non-blank) fails startup in every
 * environment, whatever the provider; the message names only that variable.
 */
function refuseRetiredAcsVariables(env: Env): void {
  for (const name of RETIRED_ACS_VARIABLES) {
    const retired = env[name];
    if (retired !== undefined && retired.trim() !== '') {
      throw new Error(`${name} is retired and must not be set.`);
    }
  }
}

const MAX_SMTP_HOST_LENGTH = 253;
const MAX_SMTP_SECRET_BYTES = 512;
/** Dot-separated DNS labels of letters, digits and inner hyphens, at least two labels (050 D3). */
const SMTP_HOST_NAME =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/** `SMTP_HOST` (050 D3): a DNS host name, never a scheme, port, path, user info or IP literal. */
function loadSmtpHost(env: Env): string {
  const value = required(env, 'SMTP_HOST');
  if (value.length > MAX_SMTP_HOST_LENGTH || !SMTP_HOST_NAME.test(value) || isIP(value) !== 0) {
    throw new Error('SMTP_HOST is malformed (a DNS host name is required).');
  }
  return value;
}

/** `SMTP_PORT` (050 D3, Q5): exactly 587 (STARTTLS required) or 465 (implicit TLS). */
function loadSmtpPort(env: Env): 587 | 465 {
  const value = required(env, 'SMTP_PORT');
  if (value === '587') return 587;
  if (value === '465') return 465;
  throw new Error('SMTP_PORT is malformed (587 or 465 is required).');
}

/** `SMTP_USERNAME`, `SMTP_PASSWORD` (050 D3): at most 512 bytes, no CR, LF or NUL. */
function loadSmtpSecret(env: Env, name: 'SMTP_USERNAME' | 'SMTP_PASSWORD'): string {
  const value = required(env, name);
  if (Buffer.byteLength(value, 'utf8') > MAX_SMTP_SECRET_BYTES || /[\r\n\0]/.test(value)) {
    throw new Error(`${name} is malformed (at most 512 bytes without line breaks or NUL).`);
  }
  return value;
}

/** `EMAIL_SENDER_ADDRESS` (050 D3): a single plain address, `validateRecipient`'s rule. */
function loadSenderAddress(env: Env): string {
  const value = required(env, 'EMAIL_SENDER_ADDRESS');
  try {
    return validateRecipient(value);
  } catch {
    // No cause: the error names only the variable.
    throw new Error('EMAIL_SENDER_ADDRESS is malformed (a single plain address is required).');
  }
}

/**
 * `EMAIL_PROVIDER` (Q96, Q67, Q99, 050 D3): `smtp` or `none`; unset fails closed outside test,
 * the retired `acs` fails with a fixed message, and values are never echoed. The retired ACS
 * variables are refused before the provider is read (Q11).
 */
function loadEmail(env: Env): EmailSettings {
  refuseRetiredAcsVariables(env);
  const isTest = (env['NODE_ENV'] ?? process.env['NODE_ENV']) === 'test';
  const allowlist = (env['EMAIL_RECIPIENT_DOMAIN_ALLOWLIST'] ?? '')
    .split(',')
    .map((domain) => domain.trim())
    .filter((domain) => domain !== '');
  const provider = env['EMAIL_PROVIDER'];
  if (provider === undefined && isTest) {
    return { emailRecipientDomainAllowlist: allowlist };
  }
  if (provider === 'none') {
    return { emailProvider: 'none', emailRecipientDomainAllowlist: allowlist };
  }
  if (provider === 'acs') {
    throw new Error('EMAIL_PROVIDER=acs is retired: the email provider is smtp or none.');
  }
  if (provider !== 'smtp') {
    throw new Error('EMAIL_PROVIDER is required and must be smtp or none.');
  }
  // Each check names only its variable; `email-sender.ts` checks again independently (050 D3).
  const relay = {
    smtpHost: loadSmtpHost(env),
    smtpPort: loadSmtpPort(env),
    smtpUsername: loadSmtpSecret(env, 'SMTP_USERNAME'),
    smtpPassword: loadSmtpSecret(env, 'SMTP_PASSWORD'),
    emailSenderAddress: loadSenderAddress(env),
  };
  if (isTest && allowlist.length === 0) {
    throw new Error('EMAIL_RECIPIENT_DOMAIN_ALLOWLIST is required for a real email provider.');
  }
  return { emailProvider: 'smtp', ...relay, emailRecipientDomainAllowlist: allowlist };
}

const TENANT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** `EMAIL_DISABLED_TENANT_IDS` (Q80): each entry matches the catalog's tenant-id pattern; values are never echoed. */
function loadEmailDisabledTenantIds(env: Env): readonly string[] {
  const ids = (env['EMAIL_DISABLED_TENANT_IDS'] ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '');
  if (!ids.every((id) => TENANT_ID_PATTERN.test(id))) {
    throw new Error('EMAIL_DISABLED_TENANT_IDS is malformed (tenant ids are required).');
  }
  return ids;
}

/** `TAYZU_TELEMETRY_DISABLED`: unset or `false` is off, `true` is on, anything else fails. */
function loadTelemetryDisabled(env: Env): boolean {
  const value = env['TAYZU_TELEMETRY_DISABLED'];
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error('TAYZU_TELEMETRY_DISABLED is malformed (true or false is required).');
}

/** `INVITATION_EMAIL_KILL_SWITCH`: unset or `false` is off, `true` is on, anything else fails. */
function loadInvitationEmailKillSwitch(env: Env): boolean {
  const value = env['INVITATION_EMAIL_KILL_SWITCH'];
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error('INVITATION_EMAIL_KILL_SWITCH is malformed (true or false is required).');
}

/** `MOUNT_IDENTITY_ROUTES`: unset or `false` is off, `true` is on, anything else fails. */
function loadMountIdentityRoutes(env: Env): boolean {
  const value = env['MOUNT_IDENTITY_ROUTES'];
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error('MOUNT_IDENTITY_ROUTES is malformed (true or false is required).');
}

const WEB_DIST_DIR_MALFORMED =
  'WEB_DIST_DIR is malformed (an absolute path to a readable directory containing index.html is required).';

/**
 * `WEB_DIST_DIR` (003 D9, Q21): optional; when set (even empty) it must be an absolute
 * path to a readable directory containing an `index.html` file. Synchronous, since
 * `loadConfig` is. The error is fixed text: an fs error is never rethrown, because its
 * message carries the path.
 */
function loadWebDistDir(env: Env): string | undefined {
  const value = env['WEB_DIST_DIR'];
  if (value === undefined) {
    return undefined;
  }
  let valid: boolean;
  try {
    valid =
      isAbsolute(value) &&
      statSync(value).isDirectory() &&
      statSync(join(value, 'index.html')).isFile();
    if (valid) {
      accessSync(value, constants.R_OK);
    }
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new Error(WEB_DIST_DIR_MALFORMED);
  }
  return value;
}

const TRUST_PROXY_HOPS = 'TRUST_PROXY_HOPS';
const TRUST_PROXY_CIDRS = 'TRUST_PROXY_CIDRS';
const MAX_TRUST_PROXY_HOPS = 5;

/** `TRUST_PROXY_HOPS` (048 D2): an integer from 1 to 5; the value is never echoed. */
function parseTrustProxyHops(env: Env): number {
  const value = required(env, TRUST_PROXY_HOPS).trim();
  if (!/^[1-9]$/.test(value) || Number(value) > MAX_TRUST_PROXY_HOPS) {
    throw new Error(
      `${TRUST_PROXY_HOPS} is malformed (an integer from 1 to ${String(MAX_TRUST_PROXY_HOPS)} is required).`,
    );
  }
  return Number(value);
}

/**
 * `TRUST_PROXY_CIDRS` (048 D2): comma-separated IPv4 or IPv6 blocks, each checked by
 * `BlockList.addSubnet`; a bare address is stored as a `/32` or `/128`. The value is never
 * echoed.
 */
function parseTrustProxyCidrs(env: Env): readonly string[] {
  const malformed = new Error(
    `${TRUST_PROXY_CIDRS} is malformed (comma-separated IPv4 or IPv6 CIDR blocks are required).`,
  );
  const entries = required(env, TRUST_PROXY_CIDRS)
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  if (entries.length === 0) {
    throw malformed;
  }
  const blocks = new BlockList();
  return entries.map((entry) => {
    const [address = '', prefix, ...rest] = entry.split('/');
    const version = isIP(address);
    if (version === 0 || rest.length > 0 || (prefix !== undefined && !/^\d{1,3}$/.test(prefix))) {
      throw malformed;
    }
    const bits = prefix === undefined ? (version === 4 ? 32 : 128) : Number(prefix);
    try {
      blocks.addSubnet(address, bits, version === 4 ? 'ipv4' : 'ipv6');
    } catch {
      throw malformed;
    }
    return `${address}/${String(bits)}`;
  });
}

/**
 * The proxy trust (048 D2, Q6). Both variables are required outside test; under test both
 * unset keep the default list. One without the other fails in every environment.
 */
function loadTrustProxy(env: Env): TrustProxySetting {
  const isTest = (env['NODE_ENV'] ?? process.env['NODE_ENV']) === 'test';
  if (isTest && env[TRUST_PROXY_HOPS] === undefined && env[TRUST_PROXY_CIDRS] === undefined) {
    return TEST_TRUST_PROXY;
  }
  return { hops: parseTrustProxyHops(env), cidrs: parseTrustProxyCidrs(env) };
}

const BETTER_AUTH_SECRETS = 'BETTER_AUTH_SECRETS';
const RETIRED_BETTER_AUTH_SECRET = 'BETTER_AUTH_SECRET';

/**
 * The versioned secrets (048 D4, Q9). The retired single-secret variable, when set
 * (non-blank), fails startup in every environment, so no key can come from it.
 */
function loadBetterAuthSecrets(env: Env): readonly AuthSecret[] {
  const retired = env[RETIRED_BETTER_AUTH_SECRET];
  if (retired !== undefined && retired.trim() !== '') {
    throw new Error('BETTER_AUTH_SECRET is retired: set BETTER_AUTH_SECRETS instead.');
  }
  return parseAuthSecrets(required(env, BETTER_AUTH_SECRETS), BETTER_AUTH_SECRETS);
}

export function loadConfig(env: Env): Config {
  const appDatabaseUrl = required(env, 'DATABASE_URL');
  const authDatabaseUrl = required(env, 'AUTH_DATABASE_URL');
  const betterAuthSecrets = loadBetterAuthSecrets(env);
  const cerbosAddress = required(env, 'CERBOS_ADDRESS');
  const allowedOrigins = required(env, 'ALLOWED_ORIGINS')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin !== '');
  validateAllowedOrigins(env, allowedOrigins);
  const betterAuthUrl = loadBetterAuthUrl(env, allowedOrigins);
  const invitationLinkBaseUrl = loadLinkBaseUrl(env, 'INVITATION_LINK_BASE_URL', allowedOrigins);
  const passwordResetLinkBaseUrl = loadLinkBaseUrl(
    env,
    'PASSWORD_RESET_LINK_BASE_URL',
    allowedOrigins,
  );
  const identityTokenHmacSecret = loadIdentityTokenHmacSecret(env);
  const email = loadEmail(env);
  const sso = loadSso(env);
  const webDistDir = loadWebDistDir(env);
  const trustProxy = loadTrustProxy(env);
  const signIn = limitWithDefaults(
    env,
    'PRE_AUTH_SIGN_IN_RATE_LIMIT_MAX',
    'PRE_AUTH_SIGN_IN_RATE_LIMIT_WINDOW_SECONDS',
    DEFAULT_SIGN_IN_LIMIT,
  );
  const passwordCheck = limitWithDefaults(
    env,
    'PRE_AUTH_PASSWORD_CHECK_RATE_LIMIT_MAX',
    'PRE_AUTH_PASSWORD_CHECK_RATE_LIMIT_WINDOW_SECONDS',
    DEFAULT_PASSWORD_CHECK_LIMIT,
  );
  const perPrincipal = limitWithDefaults(
    env,
    'RATE_LIMIT_MAX',
    'RATE_LIMIT_WINDOW_SECONDS',
    DEFAULT_PER_PRINCIPAL_LIMIT,
  );
  const exchange = limitWithDefaults(
    env,
    'TOKEN_EXCHANGE_RATE_LIMIT_MAX',
    'TOKEN_EXCHANGE_RATE_LIMIT_WINDOW_SECONDS',
    DEFAULT_TOKEN_EXCHANGE_LIMIT,
  );
  const exchangeClient = limitWithDefaults(
    env,
    'TOKEN_EXCHANGE_CLIENT_RATE_LIMIT_MAX',
    'TOKEN_EXCHANGE_CLIENT_RATE_LIMIT_WINDOW_SECONDS',
    DEFAULT_TOKEN_EXCHANGE_CLIENT_LIMIT,
  );
  const invitationTenantCap = limitWithDefaults(
    env,
    'INVITATION_TENANT_RATE_LIMIT_MAX',
    'INVITATION_TENANT_RATE_LIMIT_WINDOW_SECONDS',
    DEFAULT_INVITATION_TENANT_LIMIT,
  );
  const invitationRecipientCap = limitWithDefaults(
    env,
    'INVITATION_RECIPIENT_RATE_LIMIT_MAX',
    'INVITATION_RECIPIENT_RATE_LIMIT_WINDOW_SECONDS',
    DEFAULT_INVITATION_RECIPIENT_LIMIT,
  );
  const noticeTenantCap = limitWithDefaults(
    env,
    'NOTICE_TENANT_RATE_LIMIT_MAX',
    'NOTICE_TENANT_RATE_LIMIT_WINDOW_SECONDS',
    DEFAULT_NOTICE_TENANT_LIMIT,
  );
  const machineCredentialRateLimit = limitWithDefaults(
    env,
    'MACHINE_CREDENTIAL_RATE_LIMIT_MAX',
    'MACHINE_CREDENTIAL_RATE_LIMIT_WINDOW_SECONDS',
    DEFAULT_MACHINE_CREDENTIAL_LIMIT,
  );
  const invitationAcceptRateLimit = limitWithDefaults(
    env,
    'INVITATION_ACCEPT_RATE_LIMIT_MAX',
    'INVITATION_ACCEPT_RATE_LIMIT_WINDOW_SECONDS',
    DEFAULT_PUBLIC_ROUTE_LIMIT,
  );
  const reauthorizationCallbackRateLimit = limitWithDefaults(
    env,
    'REAUTHORIZATION_CALLBACK_RATE_LIMIT_MAX',
    'REAUTHORIZATION_CALLBACK_RATE_LIMIT_WINDOW_SECONDS',
    DEFAULT_PUBLIC_ROUTE_LIMIT,
  );
  const resetLimit = (
    prefix: string,
    defaults: { max: number; windowSeconds: number },
  ): { max: number; windowSeconds: number } =>
    limitWithDefaults(
      env,
      `${prefix}_RATE_LIMIT_MAX`,
      `${prefix}_RATE_LIMIT_WINDOW_SECONDS`,
      defaults,
    );
  const github = parseGithubConfig(env);
  const workflowKeys = parseWorkflowApiKeys(env);
  const bodyLimit = optionalPositiveInt(env, 'BODY_LIMIT_BYTES') ?? DEFAULT_BODY_LIMIT_BYTES;
  const credentialCap = optionalPositiveInt(env, 'CREDENTIAL_CAP') ?? DEFAULT_CREDENTIAL_CAP;
  const serviceAccountCap =
    optionalPositiveInt(env, 'SERVICE_ACCOUNT_CAP') ?? DEFAULT_SERVICE_ACCOUNT_CAP;
  const backchannelLogoutRateLimitPerMinute =
    optionalPositiveInt(env, 'BACKCHANNEL_LOGOUT_RATE_LIMIT_PER_MINUTE') ??
    DEFAULT_BACKCHANNEL_LOGOUT_RATE_LIMIT_PER_MINUTE;
  return {
    appDatabaseUrl,
    authDatabaseUrl,
    betterAuthSecrets,
    cerbosAddress,
    allowedOrigins,
    ...(betterAuthUrl === undefined ? {} : { betterAuthUrl }),
    ...(invitationLinkBaseUrl === undefined ? {} : { invitationLinkBaseUrl }),
    ...(passwordResetLinkBaseUrl === undefined ? {} : { passwordResetLinkBaseUrl }),
    ...(identityTokenHmacSecret === undefined ? {} : { identityTokenHmacSecret }),
    backchannelLogoutRateLimitPerMinute,
    ...email,
    emailDisabledTenantIds: loadEmailDisabledTenantIds(env),
    ...(sso === undefined ? {} : { sso }),
    ...(github === null ? {} : { github }),
    ...(workflowKeys === null ? {} : { workflowKeys }),
    preAuthSignInRateLimit: { max: signIn.max, window: signIn.windowSeconds },
    preAuthPasswordCheckRateLimit: { max: passwordCheck.max, window: passwordCheck.windowSeconds },
    rateLimit: { max: perPrincipal.max, timeWindowMs: perPrincipal.windowSeconds * 1000 },
    tokenExchangeRateLimit: { max: exchange.max, timeWindowMs: exchange.windowSeconds * 1000 },
    tokenExchangeClientRateLimit: {
      max: exchangeClient.max,
      timeWindowMs: exchangeClient.windowSeconds * 1000,
    },
    invitationTenantCap,
    invitationRecipientCap,
    noticeTenantCap,
    machineCredentialRateLimit,
    invitationAcceptRateLimit,
    reauthorizationCallbackRateLimit,
    passwordResetRequestRateLimit: resetLimit(
      'PASSWORD_RESET_REQUEST',
      DEFAULT_PASSWORD_RESET_REQUEST_LIMIT,
    ),
    passwordResetConfirmRateLimit: resetLimit(
      'PASSWORD_RESET_CONFIRM',
      DEFAULT_PASSWORD_RESET_CONFIRM_LIMIT,
    ),
    passwordResetRecipientCap: resetLimit(
      'PASSWORD_RESET_RECIPIENT',
      DEFAULT_PASSWORD_RESET_RECIPIENT_CAP,
    ),
    passwordResetIpCap: resetLimit('PASSWORD_RESET_IP', DEFAULT_PASSWORD_RESET_IP_CAP),
    passwordResetGlobalCap: resetLimit('PASSWORD_RESET_GLOBAL', DEFAULT_PASSWORD_RESET_GLOBAL_CAP),
    recoveryNoticeRecipientCap: resetLimit(
      'RECOVERY_NOTICE_RECIPIENT',
      DEFAULT_RECOVERY_NOTICE_RECIPIENT_CAP,
    ),
    accountCreatedNoticeTenantCap: resetLimit(
      'ACCOUNT_CREATED_NOTICE_TENANT',
      DEFAULT_ACCOUNT_CREATED_NOTICE_TENANT_CAP,
    ),
    accountCreatedNoticeGlobalCap: resetLimit(
      'ACCOUNT_CREATED_NOTICE_GLOBAL',
      DEFAULT_ACCOUNT_CREATED_NOTICE_GLOBAL_CAP,
    ),
    passwordResetMinResponseMs: loadPasswordResetMinResponseMs(env),
    invitationEmailKillSwitch: loadInvitationEmailKillSwitch(env),
    bodyLimit,
    credentialCap,
    serviceAccountCap,
    orgDeletionWindowDays: loadOrgDeletionWindowDays(env),
    telemetryDisabled: loadTelemetryDisabled(env),
    embedHosts: parseEmbedHosts(env['EMBED_HOSTS'], allowedOrigins),
    mountIdentityRoutes: loadMountIdentityRoutes(env),
    ...(webDistDir === undefined ? {} : { webDistDir }),
    trustProxy,
  };
}
