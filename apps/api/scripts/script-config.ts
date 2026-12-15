/**
 * Configuration loader of the maintenance scripts (`043` task 2.0b, design D9,
 * Resolved decisions Q114 and Q116). `loadConfig` (`../src/config.ts`) is the
 * app's loader and requires every variable of the running API; a script holds
 * one role, or no `BETTER_AUTH_SECRETS`, so it reads only the variables it
 * declares here. A missing or malformed variable throws an error that names
 * the variable and never contains a value.
 */
import { parseAuthSecrets } from '../src/auth-secrets.js';

type Env = Readonly<Record<string, string | undefined>>;

export type ScriptVariable =
  | 'DATABASE_URL'
  | 'AUTH_DATABASE_URL'
  | 'PURGE_DATABASE_URL'
  | 'REVERSAL_DATABASE_URL'
  | 'PURGE_WARNING_DATABASE_URL'
  | 'RATE_LIMIT_PRUNE_DATABASE_URL'
  | 'BETTER_AUTH_SECRETS'
  | 'IDENTITY_TOKEN_HMAC_SECRET'
  | 'CERBOS_ADDRESS'
  | 'TAYZU_OPERATOR_ID'
  | 'EMAIL_PROVIDER'
  | 'EMAIL_SENDER_ADDRESS'
  | 'EMAIL_RECIPIENT_DOMAIN_ALLOWLIST'
  | 'ACS_ENDPOINT'
  | 'AZURE_CLIENT_ID'
  | 'EMAIL_DISABLED_TENANT_IDS'
  | 'INVITATION_EMAIL_KILL_SWITCH'
  | 'ORPHAN_CHECK_WORKSPACE_ID';

/**
 * The variables each script declares. The backfill and the reconcile hold
 * `tayzu_app` and `tayzu_auth` and neither holds `BETTER_AUTH_SECRETS` (Q114);
 * both reach their own Cerbos sidecar. The reconcile and the bootstrap CLI
 * also take the operator's opaque id (Q116). The bootstrap CLI builds Better
 * Auth, so it alone declares the secret. The break-glass `recover-admin-mfa`
 * CLI (`044` task 11.1) holds `tayzu_auth` only and no signing key; it
 * declares the email variables of its notice (see `OPTIONAL_VARIABLES`).
 * `045` task 1.3 (design D2 and D3): the purge job holds one database secret,
 * `tayzu_purge` (`PURGE_DATABASE_URL`), and the reversal holds
 * `tayzu_deletion_admin` (`REVERSAL_DATABASE_URL`) and the operator's opaque
 * id; no other script reads either URL. Like every database URL here, neither
 * is ever printed, and `createPool` (`@tayzu/db`) refuses one without
 * `sslmode=verify-full` before connecting. `048` D13: the email-sending CLI
 * declares the non-secret `ACS_ENDPOINT`; no script declares the retired
 * `ACS_CONNECTION_STRING`, which `loadScriptConfig` reads only to refuse it.
 * `048` D14 (task 12.2): the pre-purge warning job holds `tayzu_purge_warning`
 * (`PURGE_WARNING_DATABASE_URL`, read by no other script) and `tayzu_auth`,
 * the notice key `IDENTITY_TOKEN_HMAC_SECRET`, the email variables of D13
 * (with the optional `AZURE_CLIENT_ID` of its managed identity) and the two
 * controls. Its telemetry refusal lives in its entry point, not here.
 * `046` D12 (task 10.4, Q31, b5): the rate-limit prune job holds
 * `tayzu_rate_limit_prune` (`RATE_LIMIT_PRUNE_DATABASE_URL`, read by no other
 * script) and nothing else: not `tayzu_auth`, and no rate-limit window
 * variable (b4). Its telemetry refusal also lives in its entry point.
 * `046` D19 (task 10a.4, Q96): the orphan-marker check has no database access
 * and declares only `ORPHAN_CHECK_WORKSPACE_ID`, the Log Analytics workspace's
 * customer id (configuration, not a secret), read by no other script and
 * checked as a GUID because it is placed in the query URL's path. Its managed
 * identity's `AZURE_CLIENT_ID` and its telemetry refusal live in its entry
 * point.
 */
export const SCRIPT_VARIABLES = {
  'backfill-user-blueprint': ['DATABASE_URL', 'AUTH_DATABASE_URL', 'CERBOS_ADDRESS'],
  'reconcile-users': ['DATABASE_URL', 'AUTH_DATABASE_URL', 'CERBOS_ADDRESS', 'TAYZU_OPERATOR_ID'],
  'bootstrap-admin': [
    'DATABASE_URL',
    'AUTH_DATABASE_URL',
    'BETTER_AUTH_SECRETS',
    'CERBOS_ADDRESS',
    'TAYZU_OPERATOR_ID',
  ],
  'recover-admin-mfa': [
    'AUTH_DATABASE_URL',
    'TAYZU_OPERATOR_ID',
    'EMAIL_PROVIDER',
    'EMAIL_SENDER_ADDRESS',
    'EMAIL_RECIPIENT_DOMAIN_ALLOWLIST',
    'ACS_ENDPOINT',
    'EMAIL_DISABLED_TENANT_IDS',
    'INVITATION_EMAIL_KILL_SWITCH',
  ],
  'purge-job': ['PURGE_DATABASE_URL'],
  'cancel-org-deletion': ['REVERSAL_DATABASE_URL', 'TAYZU_OPERATOR_ID'],
  'purge-warning-job': [
    'PURGE_WARNING_DATABASE_URL',
    'AUTH_DATABASE_URL',
    'IDENTITY_TOKEN_HMAC_SECRET',
    'EMAIL_PROVIDER',
    'EMAIL_SENDER_ADDRESS',
    'EMAIL_RECIPIENT_DOMAIN_ALLOWLIST',
    'ACS_ENDPOINT',
    'AZURE_CLIENT_ID',
    'EMAIL_DISABLED_TENANT_IDS',
    'INVITATION_EMAIL_KILL_SWITCH',
  ],
  'prune-rate-limit-job': ['RATE_LIMIT_PRUNE_DATABASE_URL'],
  'orphan-marker-check-job': ['ORPHAN_CHECK_WORKSPACE_ID'],
} as const satisfies Record<string, readonly ScriptVariable[]>;

export type ScriptName = keyof typeof SCRIPT_VARIABLES;

/**
 * Variables a script may leave unset (a blank value counts as unset). The two
 * kill switches and the managed identity's client id are always optional; the
 * ACS pair is required only for `EMAIL_PROVIDER=acs` (see
 * `ACS_PROVIDER_REQUIRED`).
 */
const OPTIONAL_VARIABLES = {
  'recover-admin-mfa': [
    'EMAIL_SENDER_ADDRESS',
    'EMAIL_RECIPIENT_DOMAIN_ALLOWLIST',
    'ACS_ENDPOINT',
    'EMAIL_DISABLED_TENANT_IDS',
    'INVITATION_EMAIL_KILL_SWITCH',
  ],
  'purge-warning-job': [
    'EMAIL_SENDER_ADDRESS',
    'EMAIL_RECIPIENT_DOMAIN_ALLOWLIST',
    'ACS_ENDPOINT',
    'AZURE_CLIENT_ID',
    'EMAIL_DISABLED_TENANT_IDS',
    'INVITATION_EMAIL_KILL_SWITCH',
  ],
} as const satisfies Partial<Record<ScriptName, readonly ScriptVariable[]>>;

const OPTIONAL_LISTS: Partial<Record<ScriptName, readonly ScriptVariable[]>> = OPTIONAL_VARIABLES;

const REAL_PROVIDER_REQUIRED: readonly ScriptVariable[] = ['EMAIL_RECIPIENT_DOMAIN_ALLOWLIST'];
const ACS_REQUIRED: readonly ScriptVariable[] = ['ACS_ENDPOINT', 'EMAIL_SENDER_ADDRESS'];

/**
 * The email-sending scripts, each with the optional variables it requires
 * for `EMAIL_PROVIDER=acs`. Such a script requires `EMAIL_PROVIDER` itself to
 * be `acs` or `none`. The break-glass CLI also requires the recipient
 * allowlist for the real provider (design D12, Q14); the warning job does not.
 */
const ACS_PROVIDER_REQUIRED: Partial<Record<ScriptName, readonly ScriptVariable[]>> = {
  'recover-admin-mfa': [...ACS_REQUIRED, ...REAL_PROVIDER_REQUIRED],
  'purge-warning-job': ACS_REQUIRED,
};

type OptionalOf<S extends ScriptName> = S extends keyof typeof OPTIONAL_VARIABLES
  ? (typeof OPTIONAL_VARIABLES)[S][number]
  : never;

type ScriptConfig<S extends ScriptName> = Readonly<
  Record<Exclude<(typeof SCRIPT_VARIABLES)[S][number], OptionalOf<S>>, string> &
    Partial<Record<OptionalOf<S>, string>>
>;

/** The catalog's id pattern (design D9): never an email. */
export const OPERATOR_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

/** A Log Analytics workspace's customer id (`046` D19): a dashed GUID, nothing around it. */
const WORKSPACE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An error whose message is a fixed text: a CLI entry point may print it as it is. */
export class FixedMessageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FixedMessageError';
  }
}

function required(env: Env, name: ScriptVariable): string {
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    throw new FixedMessageError(`${name} is required.`);
  }
  return value;
}

const RETIRED_BETTER_AUTH_SECRET = 'BETTER_AUTH_SECRET';
const RETIRED_ACS_CONNECTION_STRING = 'ACS_CONNECTION_STRING';

/**
 * Refuses the retired ACS connection string (048 D13) for every script, before
 * any other variable is read: when set (non-blank), no script starts, and the
 * fixed message names only the variable.
 */
function refuseAcsConnectionString(env: Env): void {
  const retired = env[RETIRED_ACS_CONNECTION_STRING];
  if (retired !== undefined && retired.trim() !== '') {
    throw new FixedMessageError('ACS_CONNECTION_STRING is retired and must not be set.');
  }
}

/**
 * Reads the versioned list (048 D4). The retired single-secret variable, when
 * set (non-blank), is refused first, so no key can come from it; only a script
 * that declares `BETTER_AUTH_SECRETS` ever reads it.
 */
function readAuthSecrets(env: Env, name: 'BETTER_AUTH_SECRETS'): string {
  const retired = env[RETIRED_BETTER_AUTH_SECRET];
  if (retired !== undefined && retired.trim() !== '') {
    throw new FixedMessageError('BETTER_AUTH_SECRET is retired: set BETTER_AUTH_SECRETS instead.');
  }
  const value = required(env, name);
  // The shared parser of 048 D4; its message names only the variable.
  try {
    parseAuthSecrets(value, name);
  } catch (error) {
    throw new FixedMessageError(error instanceof Error ? error.message : `${name} is malformed.`);
  }
  return value;
}

function read(env: Env, name: ScriptVariable): string {
  if (name === 'BETTER_AUTH_SECRETS') {
    return readAuthSecrets(env, name);
  }
  const value = required(env, name);
  if (name === 'TAYZU_OPERATOR_ID' && !OPERATOR_ID_PATTERN.test(value)) {
    throw new FixedMessageError(
      'TAYZU_OPERATOR_ID is malformed (1 to 128 of A-Z a-z 0-9 _ . : -).',
    );
  }
  if (name === 'ORPHAN_CHECK_WORKSPACE_ID' && !WORKSPACE_ID_PATTERN.test(value)) {
    throw new FixedMessageError('ORPHAN_CHECK_WORKSPACE_ID is malformed (a GUID).');
  }
  return value;
}

/** Reads a variable that may be unset; a blank value counts as unset. */
function optional(env: Env, name: ScriptVariable): string | undefined {
  const value = env[name];
  return value === undefined || value.trim() === '' ? undefined : value;
}

/** Reads exactly the variables `script` declares and no other. */
export function loadScriptConfig<S extends ScriptName>(script: S, env: Env): ScriptConfig<S> {
  refuseAcsConnectionString(env);
  const optionals = new Set<ScriptVariable>(OPTIONAL_LISTS[script] ?? []);
  const config: Partial<Record<ScriptVariable, string>> = {};
  for (const name of SCRIPT_VARIABLES[script]) {
    if (!optionals.has(name)) {
      config[name] = read(env, name);
    }
  }
  const acsRequired = ACS_PROVIDER_REQUIRED[script];
  if (acsRequired !== undefined) {
    const provider = config.EMAIL_PROVIDER;
    if (provider !== 'acs' && provider !== 'none') {
      throw new FixedMessageError('EMAIL_PROVIDER is malformed (acs or none).');
    }
    if (provider === 'acs') {
      for (const name of acsRequired) {
        required(env, name);
      }
    }
  }
  for (const name of optionals) {
    const value = optional(env, name);
    if (value !== undefined) {
      config[name] = value;
    }
  }
  return config as ScriptConfig<S>;
}
