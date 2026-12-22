/**
 * The variables check of the jobs of `infra/workloads.json` (046 design D6,
 * Resolved decision Q86; requirement "Workloads run with the configuration
 * their code declares": "Each job MUST receive exactly the variables its
 * script declares"). It is pure: the caller reads the manifest, the packages'
 * `scripts` and each script's declaration, and this module compares them.
 *
 * A job of the manifest names its package `script` and receives the union of
 * three lists: `env` (`{ name, value }`, plain values), `secrets`
 * (`{ name, keyVaultSecret }`, Key Vault references, D4) and the optional
 * `startEnv` (variable names supplied per execution by whoever starts the
 * job, never by its definition). That union must be exactly the variables its
 * script declares plus `PLATFORM_JOB_VARIABLES`.
 *
 * `checkSecretReferences` covers every workload, the jobs and the `apps`
 * (task 6.2, design D4, D6; Q26): a Secret-class variable reaches a workload
 * only as a versionless Key Vault reference, `{ name, keyVaultSecret }` in
 * `secrets`, never as a plain value in `env` or from a job's start.
 *
 * `checkApiConfiguration` and `checkRetiredVariables` cover the API's
 * configuration (task 6.3, design D3, D6; Q18, Q25): every variable
 * `loadConfig` requires outside test, the fixed settings, the one public
 * origin, the proxy trust and the mount switch from placeholders, and no
 * retired variable or `NODE_ENV` other than `production` in any workload.
 *
 * `checkJobSchedules` covers the jobs' shape (task 6.5, design D5, D6; Q87):
 * exactly the jobs of D6's table, each with its `sidecar` and `schedule`, the
 * purge job's schedule switched by one placeholder, and the migration role's
 * connection string referenced by the migration job only.
 *
 * Each problem is one line naming the workload and, where there is one, the
 * variable, never a value. A name that does not look like a workload, script
 * or variable name is replaced by its position, so manifest text never
 * reaches a problem line unchecked.
 */
import { isRecord, safeCopy } from './safe-json.js';

/** The telemetry and identity variables every job receives besides its declaration (D6). */
export const PLATFORM_JOB_VARIABLES: readonly string[] = [
  'OTEL_EXPORTER_OTLP_ENDPOINT',
  'OTEL_SERVICE_NAME',
  'OTEL_RESOURCE_ATTRIBUTES',
  'AZURE_CLIENT_ID',
];

/**
 * The variables a job receives per execution from its starter, never from its
 * definition: the operator (`045` Q41) and the reversal's tenant (Q86).
 */
export const EXECUTION_VARIABLES: readonly string[] = ['TAYZU_OPERATOR_ID', 'TAYZU_TENANT_ID'];

export interface JobVariableSources {
  /** Each package's `scripts`, by package name (`@tayzu/api`, `@tayzu/db`). */
  readonly packageScripts: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** The variables each script reads, by the file stem of its `tsx <dir>/<stem>.ts`. */
  readonly declarations: Readonly<Record<string, readonly string[]>>;
}

/** A package script that runs one TypeScript file: `tsx <dir>/<stem>.ts`. */
const TSX_SCRIPT = /^tsx\s+(?:\.\/)?(?:[\w.-]+\/)*([\w-]+)\.ts$/;

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const JOB_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const SCRIPT_NAME = /^[\w:.-]{1,128}$/;
/** A Key Vault secret name: 1 to 127 letters, digits and dashes. */
const KEY_VAULT_SECRET_NAME = /^[0-9A-Za-z-]{1,127}$/;
/** The only keys of a `secrets` entry: a reference carries no value (D4). */
const SECRET_ENTRY_KEYS: ReadonlySet<string> = new Set(['name', 'keyVaultSecret']);

function unsafeKey(): never {
  throw new Error('unsafe JSON key');
}

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** The manifest rebuilt with null prototypes, or undefined when it has an unsafe key. */
function safeManifest(manifest: unknown): Record<string, unknown> | undefined {
  let copy: unknown;
  try {
    copy = safeCopy(manifest, unsafeKey);
  } catch {
    return undefined;
  }
  return isRecord(copy) ? copy : (Object.create(null) as Record<string, unknown>);
}

const UNSAFE_MANIFEST = 'the manifest has an unsafe key (__proto__, constructor or prototype)';

/** A workload's name for a problem line: itself when it looks like one, else its position. */
function workloadLabel(kind: 'job' | 'app', name: string, index: number): string {
  return JOB_NAME.test(name) ? name : `${kind} ${String(index)}`;
}

/** The variable lists of one job, with the problems found while reading them. */
interface ReadLists {
  readonly env: string[];
  readonly secrets: string[];
  readonly startEnv: string[];
}

/** Reads `env` or `secrets`: an array of `{ name, <valueKey> }` entries. */
function namedEntries(
  job: string,
  field: 'env' | 'secrets',
  value: unknown,
  valueKey: 'value' | 'keyVaultSecret',
  problems: string[],
): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    problems.push(`${job}: ${field} is not a list of named entries`);
    return [];
  }
  const names: string[] = [];
  (value as unknown[]).forEach((entry, index) => {
    const at = `${job}: ${field}[${String(index)}]`;
    if (!isRecord(entry)) {
      problems.push(`${at} is not an object`);
      return;
    }
    const name = entry['name'];
    if (typeof name !== 'string' || !VARIABLE_NAME.test(name)) {
      problems.push(`${at} has no variable name`);
      return;
    }
    if (typeof entry[valueKey] !== 'string') {
      problems.push(`${job}: ${field} entry ${name} has no string ${valueKey}`);
    }
    // A Key Vault reference never carries a plain value (D4).
    if (field === 'secrets' && entry['value'] !== undefined) {
      problems.push(`${job}: secrets entry ${name} carries a value; use a Key Vault secret name`);
    }
    names.push(name);
  });
  return names;
}

/** Reads `startEnv`: an array of variable names. */
function startEnvNames(job: string, value: unknown, problems: string[]): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    problems.push(`${job}: startEnv is not a list of variable names`);
    return [];
  }
  const names: string[] = [];
  (value as unknown[]).forEach((entry, index) => {
    if (typeof entry === 'string' && VARIABLE_NAME.test(entry)) names.push(entry);
    else problems.push(`${job}: startEnv[${String(index)}] is not a variable name`);
  });
  return names;
}

/** The declaration of the script a job names, or undefined after reporting why there is none. */
function declarationOf(
  job: string,
  script: unknown,
  sources: JobVariableSources,
  problems: string[],
): readonly string[] | undefined {
  if (typeof script !== 'string' || !SCRIPT_NAME.test(script)) {
    problems.push(`${job}: script is not a package script name`);
    return undefined;
  }
  const owners = Object.keys(sources.packageScripts).filter((pkg) => {
    const scripts = own(sources.packageScripts, pkg);
    return scripts !== undefined && typeof own(scripts, script) === 'string';
  });
  const owner = owners[0];
  if (owners.length !== 1 || owner === undefined) {
    problems.push(
      `${job}: script ${script} is defined in ${String(owners.length)} packages, not exactly one`,
    );
    return undefined;
  }
  const value = own(own(sources.packageScripts, owner) ?? {}, script) ?? '';
  const stem = TSX_SCRIPT.exec(value.trim())?.[1];
  if (stem === undefined) {
    problems.push(`${job}: script ${script} is not exactly tsx <file>.ts`);
    return undefined;
  }
  const declared = own(sources.declarations, stem);
  if (declared === undefined) {
    problems.push(`${job}: script ${script} runs ${stem}, which has no declaration`);
  }
  return declared;
}

/** The problems of one job of the manifest. */
function jobProblems(job: string, definition: unknown, sources: JobVariableSources): string[] {
  const problems: string[] = [];
  if (!isRecord(definition)) return [`${job}: the job is not an object`];
  const declared = declarationOf(job, definition['script'], sources, problems);
  const lists: ReadLists = {
    env: namedEntries(job, 'env', definition['env'], 'value', problems),
    secrets: namedEntries(job, 'secrets', definition['secrets'], 'keyVaultSecret', problems),
    startEnv: startEnvNames(job, definition['startEnv'], problems),
  };
  const received = [...lists.env, ...lists.secrets, ...lists.startEnv];
  const seen = new Set<string>();
  for (const name of received) {
    if (seen.has(name)) problems.push(`${job}: ${name} is set more than once`);
    seen.add(name);
  }
  for (const name of [...lists.env, ...lists.secrets]) {
    if (EXECUTION_VARIABLES.includes(name)) {
      problems.push(`${job}: ${name} is set by the definition; it belongs in startEnv`);
    }
  }
  if (declared === undefined) return problems;

  const expected = new Set([...declared, ...PLATFORM_JOB_VARIABLES]);
  for (const name of expected) {
    if (!seen.has(name)) problems.push(`${job}: ${name} is declared but not received`);
  }
  for (const name of seen) {
    if (!expected.has(name)) problems.push(`${job}: ${name} is received but not declared`);
  }
  for (const name of lists.startEnv) {
    if (PLATFORM_JOB_VARIABLES.includes(name)) {
      problems.push(`${job}: ${name} is a platform variable; the definition sets it`);
    } else if (!EXECUTION_VARIABLES.includes(name) || !declared.includes(name)) {
      problems.push(`${job}: ${name} in startEnv is not an execution variable its script reads`);
    }
  }
  return problems;
}

/**
 * One line per problem, each naming the job and, where there is one, the
 * variable, never a value; `[]` when every job of `manifest` (a parsed
 * `workloads.json`) receives exactly its declaration plus the platform
 * variables.
 */
export function checkJobVariables(manifest: unknown, sources: JobVariableSources): string[] {
  const copy = safeManifest(manifest);
  if (copy === undefined) return [UNSAFE_MANIFEST];
  const jobs = copy['jobs'];
  if (!isRecord(jobs)) return ['the manifest has no jobs object keyed by job name'];
  return Object.entries(jobs).flatMap(([name, definition], index) =>
    jobProblems(workloadLabel('job', name, index), definition, sources),
  );
}

/** The variable name of an entry for a problem line, or its position. */
function entryLabel(field: string, name: unknown, index: number): string {
  return typeof name === 'string' && VARIABLE_NAME.test(name) ? name : `${field}[${String(index)}]`;
}

/** The array a variable list field holds; anything else but absence is a problem. */
function listOf(workload: string, field: string, value: unknown, problems: string[]): unknown[] {
  if (value === undefined) return [];
  if (Array.isArray(value)) return value as unknown[];
  problems.push(`${workload}: ${field} is not a list`);
  return [];
}

/** A Secret-class name in `env` or `startEnv`: a plain value, whatever it is, is not a reference. */
function plainSecretProblems(
  workload: string,
  definition: Record<string, unknown>,
  secretNames: ReadonlySet<string>,
  problems: string[],
): void {
  listOf(workload, 'env', definition['env'], problems).forEach((entry, index) => {
    if (!isRecord(entry)) {
      problems.push(`${workload}: env[${String(index)}] is not an object`);
      return;
    }
    const name = entry['name'];
    if (typeof name === 'string' && secretNames.has(name)) {
      problems.push(
        `${workload}: ${entryLabel('env', name, index)} is Secret-class and set as a plain value in env; use a Key Vault reference in secrets`,
      );
    }
  });
  listOf(workload, 'startEnv', definition['startEnv'], problems).forEach((name, index) => {
    if (typeof name === 'string' && secretNames.has(name)) {
      problems.push(
        `${workload}: ${entryLabel('startEnv', name, index)} is Secret-class and left to the start, which passes plain values; use a Key Vault reference in secrets`,
      );
    }
  });
}

/** Every `secrets` entry is exactly `{ name, keyVaultSecret }`, a Key Vault secret name. */
function referenceProblems(
  workload: string,
  definition: Record<string, unknown>,
  problems: string[],
): void {
  listOf(workload, 'secrets', definition['secrets'], problems).forEach((entry, index) => {
    if (!isRecord(entry)) {
      problems.push(`${workload}: secrets[${String(index)}] is not an object`);
      return;
    }
    const at = `${workload}: secrets entry ${entryLabel('secrets', entry['name'], index)}`;
    const vaultName = entry['keyVaultSecret'];
    if (typeof vaultName !== 'string') {
      problems.push(`${at} has no string keyVaultSecret`);
    } else if (!KEY_VAULT_SECRET_NAME.test(vaultName)) {
      problems.push(`${at} has a keyVaultSecret that is not a Key Vault secret name`);
    }
    for (const key of Object.keys(entry)) {
      if (SECRET_ENTRY_KEYS.has(key)) continue;
      const shown = VARIABLE_NAME.test(key) && key.length <= 64 ? key : 'an unexpected key';
      problems.push(
        `${at} has ${shown} besides name and keyVaultSecret; a reference carries no value`,
      );
    }
  });
}

/**
 * One line per problem, each naming the workload and, where there is one, the
 * variable, never a value; `[]` when every job and app of `manifest` (a
 * parsed `workloads.json`) sets every name of `secretNames` only as a Key
 * Vault reference (task 6.2, design D4, D6).
 */
export function checkSecretReferences(
  manifest: unknown,
  secretNames: ReadonlySet<string>,
): string[] {
  const copy = safeManifest(manifest);
  if (copy === undefined) return [UNSAFE_MANIFEST];
  const problems: string[] = [];
  for (const [kind, field] of [
    ['job', 'jobs'],
    ['app', 'apps'],
  ] as const) {
    const group = copy[field];
    if (!isRecord(group)) {
      problems.push(`the manifest has no ${field} object keyed by ${kind} name`);
      continue;
    }
    Object.entries(group).forEach(([name, definition], index) => {
      const workload = workloadLabel(kind, name, index);
      if (!isRecord(definition)) {
        problems.push(`${workload}: the ${kind} is not an object`);
        return;
      }
      plainSecretProblems(workload, definition, secretNames, problems);
      referenceProblems(workload, definition, problems);
    });
  }
  return problems;
}

/** The API app of the manifest (design D6). */
const API_APP = 'tayzu-api';

/** The four variables that must name the one public origin (D6). */
export const API_ORIGIN_VARIABLES: readonly string[] = [
  'BETTER_AUTH_URL',
  'ALLOWED_ORIGINS',
  'INVITATION_LINK_BASE_URL',
  'PASSWORD_RESET_LINK_BASE_URL',
];

/**
 * The retired variables no workload may set (048 D4, D13; 050 D9): `config.ts`
 * refuses the first two, and `ACS_ENDPOINT` left with the ACS provider.
 */
export const RETIRED_VARIABLES: readonly string[] = [
  'BETTER_AUTH_SECRET',
  'ACS_CONNECTION_STRING',
  'ACS_ENDPOINT',
];

/** The API's fixed plain settings (D3, D6; 050 D9): outside test, smtp, two hops. */
const API_FIXED_VALUES: Readonly<Record<string, string>> = {
  NODE_ENV: 'production',
  EMAIL_PROVIDER: 'smtp',
  TRUST_PROXY_HOPS: '2',
};

/**
 * The API variables that are exactly one `${placeholder}`, resolved by the IaC
 * (D3, Q18, Q25; 050 D9 adds the relay host and port).
 */
const API_PLACEHOLDER_VARIABLES: readonly string[] = [
  'TRUST_PROXY_CIDRS',
  'MOUNT_IDENTITY_ROUTES',
  'SMTP_HOST',
  'SMTP_PORT',
];

const SOLE_PLACEHOLDER = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;

/**
 * An origin variable's value: `https://${<host>}`, then, except for
 * `ALLOWED_ORIGINS`, an optional path of plain URL characters (no other
 * placeholder, no template directive).
 */
const ORIGIN_VALUE = /^https:\/\/\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;
const ORIGIN_WITH_PATH_VALUE = /^https:\/\/\$\{([A-Za-z_][A-Za-z0-9_]*)\}(?:\/[A-Za-z0-9._~/-]*)?$/;

/** A workload's plain values by name and its reference names, with the problems of reading them. */
interface ReadVariables {
  readonly env: Map<string, string>;
  readonly secrets: Set<string>;
}

function readVariables(
  workload: string,
  definition: Record<string, unknown>,
  problems: string[],
): ReadVariables {
  const read: ReadVariables = { env: new Map(), secrets: new Set() };
  listOf(workload, 'env', definition['env'], problems).forEach((entry, index) => {
    const name = isRecord(entry) ? entry['name'] : undefined;
    const value = isRecord(entry) ? entry['value'] : undefined;
    if (typeof name !== 'string' || !VARIABLE_NAME.test(name) || typeof value !== 'string') {
      problems.push(`${workload}: env[${String(index)}] is not a named plain value`);
    } else if (read.env.has(name)) {
      problems.push(`${workload}: ${name} is set more than once in env`);
    } else {
      read.env.set(name, value);
    }
  });
  listOf(workload, 'secrets', definition['secrets'], problems).forEach((entry, index) => {
    const name = isRecord(entry) ? entry['name'] : undefined;
    if (typeof name === 'string' && VARIABLE_NAME.test(name)) read.secrets.add(name);
    else problems.push(`${workload}: secrets[${String(index)}] has no variable name`);
  });
  return read;
}

/** The four origin variables: plain, one same host placeholder, `https`, a path at most. */
function originProblems(env: ReadonlyMap<string, string>, problems: string[]): void {
  const hosts = new Map<string, string>();
  for (const name of API_ORIGIN_VARIABLES) {
    const value = env.get(name);
    if (value === undefined) {
      problems.push(`${API_APP}: ${name} is not a plain value in env`);
      continue;
    }
    const pattern = name === 'ALLOWED_ORIGINS' ? ORIGIN_VALUE : ORIGIN_WITH_PATH_VALUE;
    const host = pattern.exec(value)?.[1];
    if (host === undefined) {
      problems.push(
        name === 'ALLOWED_ORIGINS'
          ? `${API_APP}: ${name} is not exactly https://\${<host name>}, the one public origin`
          : `${API_APP}: ${name} is not https://\${<host name>} with a path at most`,
      );
    } else {
      hosts.set(name, host);
    }
  }
  // The reference host is ALLOWED_ORIGINS' when it is well formed, else the first well-formed one.
  const reference = hosts.get('ALLOWED_ORIGINS') ?? [...hosts.values()][0];
  for (const [name, host] of hosts) {
    if (host !== reference) {
      problems.push(`${API_APP}: ${name} names another host placeholder than ALLOWED_ORIGINS`);
    }
  }
}

/**
 * One line per problem, naming tayzu-api and the variable, never a value;
 * `[]` when the API app of `manifest` receives every name of
 * `requiredVariables` (what `loadConfig` requires outside test) in env or
 * secrets, has `NODE_ENV=production`, `EMAIL_PROVIDER=smtp` and
 * `TRUST_PROXY_HOPS=2`, `TRUST_PROXY_CIDRS`, `MOUNT_IDENTITY_ROUTES`,
 * `SMTP_HOST` and `SMTP_PORT` each exactly one `${placeholder}`, and the four
 * origin variables in env naming one same host placeholder (task 6.3, design
 * D3, D6; Q18, Q25; 050 D9).
 */
export function checkApiConfiguration(
  manifest: unknown,
  requiredVariables: readonly string[],
): string[] {
  const copy = safeManifest(manifest);
  if (copy === undefined) return [`${API_APP}: ${UNSAFE_MANIFEST}`];
  const apps = copy['apps'];
  if (!isRecord(apps)) return [`${API_APP}: the manifest has no apps object keyed by app name`];
  const api = own(apps, API_APP);
  if (api === undefined) return [`${API_APP}: the manifest has no ${API_APP} app`];
  if (!isRecord(api)) return [`${API_APP}: the app is not an object`];

  const problems: string[] = [];
  const { env, secrets } = readVariables(API_APP, api, problems);
  requiredVariables.forEach((name, index) => {
    if (env.has(name) || secrets.has(name)) return;
    const shown = VARIABLE_NAME.test(name) ? name : `required variable ${String(index)}`;
    problems.push(`${API_APP}: ${shown} is required by loadConfig outside test but not received`);
  });
  for (const [name, expected] of Object.entries(API_FIXED_VALUES)) {
    if (env.get(name) !== expected) {
      problems.push(`${API_APP}: ${name} is not ${expected} as a plain value in env`);
    }
  }
  for (const name of API_PLACEHOLDER_VARIABLES) {
    if (!SOLE_PLACEHOLDER.test(env.get(name) ?? '')) {
      problems.push(`${API_APP}: ${name} is not exactly one \${placeholder} in env`);
    }
  }
  originProblems(env, problems);
  return problems;
}

/** The retired names and a `NODE_ENV` other than plain `production` in one workload. */
function retiredProblems(
  workload: string,
  definition: Record<string, unknown>,
  problems: string[],
): void {
  const { env, secrets } = readVariables(workload, definition, problems);
  const startEnv = new Set(
    listOf(workload, 'startEnv', definition['startEnv'], problems).filter(
      (name): name is string => typeof name === 'string',
    ),
  );
  for (const [field, set] of [
    ['env', new Set(env.keys())],
    ['secrets', secrets],
    ['startEnv', startEnv],
  ] as const) {
    for (const name of RETIRED_VARIABLES) {
      if (set.has(name)) problems.push(`${workload}: ${name} is retired and set in ${field}`);
    }
  }
  if (secrets.has('NODE_ENV') || startEnv.has('NODE_ENV')) {
    problems.push(`${workload}: NODE_ENV is set outside env; it is only ever plain production`);
  }
  const nodeEnv = env.get('NODE_ENV');
  if (nodeEnv !== undefined && nodeEnv !== 'production') {
    problems.push(`${workload}: NODE_ENV is set in env to another value than production`);
  }
}

/**
 * One line per problem, naming the workload and the variable, never a value;
 * `[]` when no job or app of `manifest` sets a retired variable (env, secrets
 * or startEnv) and `NODE_ENV`, where set, is `production` in env (task 6.3,
 * 048 D4, D13). A manifest with no jobs or apps object is a problem.
 */
export function checkRetiredVariables(manifest: unknown): string[] {
  const copy = safeManifest(manifest);
  if (copy === undefined) return [UNSAFE_MANIFEST];
  const problems: string[] = [];
  for (const [kind, field] of [
    ['job', 'jobs'],
    ['app', 'apps'],
  ] as const) {
    const group = copy[field];
    if (!isRecord(group)) {
      problems.push(`the manifest has no ${field} object keyed by ${kind} name`);
      continue;
    }
    Object.entries(group).forEach(([name, definition], index) => {
      const workload = workloadLabel(kind, name, index);
      if (isRecord(definition)) retiredProblems(workload, definition, problems);
      else problems.push(`${workload}: the ${kind} is not an object`);
    });
  }
  return problems;
}

/** D6's table: each job's trigger and whether it runs with the Cerbos sidecar. */
export interface JobDesign {
  readonly trigger: 'manual' | 'daily' | 'disabled';
  readonly sidecar: boolean;
}

/**
 * The jobs of design D6's table. A `manual` job has no `schedule`; a `daily`
 * job has a daily `cron` and no switch; the `disabled` job (the purge job,
 * H2, Q87) has its `cron` and an `enabled` switch that is one placeholder,
 * resolved by the IaC from a per-environment variable that defaults to false.
 * The daily orphan-marker check of D19 (Q96) joins them, with no sidecar.
 */
export const JOB_DESIGN: Readonly<Record<string, JobDesign>> = Object.freeze({
  'tayzu-migrate': { trigger: 'manual', sidecar: false },
  'tayzu-backfill-user-blueprint': { trigger: 'manual', sidecar: true },
  'tayzu-reconcile-users': { trigger: 'manual', sidecar: true },
  'tayzu-cancel-org-deletion': { trigger: 'manual', sidecar: false },
  'tayzu-purge': { trigger: 'disabled', sidecar: false },
  'tayzu-purge-warning': { trigger: 'daily', sidecar: false },
  'tayzu-rate-limit-prune': { trigger: 'daily', sidecar: false },
  'tayzu-orphan-marker-check': { trigger: 'daily', sidecar: false },
});

/** The sidecar's loopback gRPC listener (`config/cerbos.production.yaml`; D7, Q50). */
const CERBOS_LOOPBACK_ADDRESS = '127.0.0.1:3593';
const CERBOS_ADDRESS = 'CERBOS_ADDRESS';

/** The migration job and the migration role's connection string, its alone (D5, D6). */
const MIGRATION_JOB = 'tayzu-migrate';
const MIGRATION_VARIABLE = 'MIGRATION_DATABASE_URL';

/** A five-field cron expression, and a daily one: one minute, one hour, every day. */
const FIVE_FIELD_CRON = /^[0-9*,/-]+( [0-9*,/-]+){4}$/;
const DAILY_CRON = /^([0-5]?\d) ([01]?\d|2[0-3]) \* \* \*$/;

/** The variables one workload receives, by where, with each reference's Key Vault secret. */
interface Received {
  readonly env: Map<string, unknown[]>;
  readonly secrets: { readonly name: unknown; readonly keyVaultSecret: unknown }[];
  readonly startEnv: unknown[];
}

function receivedBy(definition: Record<string, unknown>): Received {
  const lists = (field: string): unknown[] => {
    const value = definition[field];
    return Array.isArray(value) ? (value as unknown[]) : [];
  };
  const env = new Map<string, unknown[]>();
  for (const entry of lists('env')) {
    if (!isRecord(entry) || typeof entry['name'] !== 'string') continue;
    env.set(entry['name'], [...(env.get(entry['name']) ?? []), entry['value']]);
  }
  return {
    env,
    secrets: lists('secrets')
      .filter(isRecord)
      .map((entry) => ({ name: entry['name'], keyVaultSecret: entry['keyVaultSecret'] })),
    startEnv: lists('startEnv'),
  };
}

/** The sidecar flag and the loopback `CERBOS_ADDRESS` that goes with it. */
function sidecarProblems(
  job: string,
  definition: Record<string, unknown>,
  design: JobDesign,
  problems: string[],
): void {
  const sidecar = definition['sidecar'];
  if (typeof sidecar !== 'boolean') {
    problems.push(`${job}: sidecar is missing or not a boolean`);
  } else if (sidecar !== design.sidecar) {
    problems.push(
      `${job}: sidecar is ${design.sidecar ? 'off' : 'on'}, but design D6 gives it ${design.sidecar ? 'the' : 'no'} Cerbos sidecar`,
    );
  }
  const received = receivedBy(definition);
  const values = received.env.get(CERBOS_ADDRESS) ?? [];
  if (design.sidecar) {
    if (values.length !== 1 || values[0] !== CERBOS_LOOPBACK_ADDRESS) {
      problems.push(
        `${job}: ${CERBOS_ADDRESS} is not set once in env to the sidecar's loopback gRPC listener`,
      );
    }
    return;
  }
  const elsewhere =
    received.secrets.some((entry) => entry.name === CERBOS_ADDRESS) ||
    received.startEnv.includes(CERBOS_ADDRESS);
  if (values.length > 0 || elsewhere) {
    problems.push(`${job}: ${CERBOS_ADDRESS} is received by a job that runs without the sidecar`);
  }
}

/** The `schedule` of one job, against its trigger in D6's table (Q87). */
function scheduleProblems(
  job: string,
  definition: Record<string, unknown>,
  design: JobDesign,
  problems: string[],
): void {
  const schedule = definition['schedule'];
  if (design.trigger === 'manual') {
    if (schedule !== undefined) problems.push(`${job}: schedule is set on a job started on demand`);
    return;
  }
  if (!isRecord(schedule)) {
    problems.push(`${job}: schedule is missing or not an object with a cron`);
    return;
  }
  for (const key of Object.keys(schedule)) {
    if (key === 'cron' || (key === 'enabled' && design.trigger === 'disabled')) continue;
    if (key === 'enabled') {
      problems.push(`${job}: schedule has enabled, but a daily job always runs (no switch)`);
      continue;
    }
    const shown = VARIABLE_NAME.test(key) && key.length <= 64 ? key : 'an unexpected key';
    problems.push(`${job}: schedule has ${shown} besides cron and enabled`);
  }
  const cron = schedule['cron'];
  if (typeof cron !== 'string' || !FIVE_FIELD_CRON.test(cron)) {
    problems.push(`${job}: schedule cron is not a five-field cron expression`);
  } else if (design.trigger === 'daily' && !DAILY_CRON.test(cron)) {
    problems.push(`${job}: schedule cron is not daily (<minute> <hour> * * *)`);
  }
  if (design.trigger === 'disabled') {
    const enabled = schedule['enabled'];
    if (typeof enabled !== 'string' || !SOLE_PLACEHOLDER.test(enabled)) {
      problems.push(
        `${job}: schedule enabled is not exactly one \${placeholder}; the job is disabled through a per-environment variable`,
      );
    }
  }
}

/**
 * `MIGRATION_DATABASE_URL` is a Key Vault reference of the migration job, and
 * neither that variable nor the Key Vault secret it reads reaches any other
 * workload (requirement "Workloads run with the configuration their code
 * declares").
 */
function migrationProblems(
  workloads: readonly { readonly label: string; readonly definition: Record<string, unknown> }[],
  migrate: Record<string, unknown> | undefined,
  problems: string[],
): void {
  const references =
    migrate === undefined
      ? []
      : receivedBy(migrate).secrets.filter((entry) => entry.name === MIGRATION_VARIABLE);
  const vaultSecret = references[0]?.keyVaultSecret;
  if (migrate !== undefined && (references.length !== 1 || typeof vaultSecret !== 'string')) {
    problems.push(
      `${MIGRATION_JOB}: ${MIGRATION_VARIABLE}, the migration role's connection string, is not one Key Vault reference in secrets`,
    );
  }
  for (const { label, definition } of workloads) {
    const received = receivedBy(definition);
    const isMigrate = definition === migrate;
    if (
      received.env.has(MIGRATION_VARIABLE) ||
      received.startEnv.includes(MIGRATION_VARIABLE) ||
      (!isMigrate && received.secrets.some((entry) => entry.name === MIGRATION_VARIABLE))
    ) {
      problems.push(
        isMigrate
          ? `${label}: ${MIGRATION_VARIABLE}, the migration role's connection string, is received outside secrets`
          : `${label}: ${MIGRATION_VARIABLE}, the migration role's connection string, is received; only ${MIGRATION_JOB} may`,
      );
    }
    if (isMigrate || typeof vaultSecret !== 'string') continue;
    received.secrets.forEach((entry, index) => {
      if (entry.keyVaultSecret !== vaultSecret || entry.name === MIGRATION_VARIABLE) return;
      problems.push(
        `${label}: ${entryLabel('secrets', entry.name, index)} reads the migration role's Key Vault secret; only ${MIGRATION_JOB} may`,
      );
    });
  }
}

/**
 * One line per problem, naming the job (or app) and the field or variable,
 * never a value; `[]` when the jobs of `manifest` (a parsed `workloads.json`)
 * are exactly `JOB_DESIGN`'s, each with its `sidecar` and the loopback
 * `CERBOS_ADDRESS` that goes with it, its `schedule` and, for the disabled
 * job, its `enabled` switch, and only the migration job references the
 * migration role's secret (task 6.5, design D5, D6; Q87).
 */
export function checkJobSchedules(manifest: unknown): string[] {
  const copy = safeManifest(manifest);
  if (copy === undefined) return [UNSAFE_MANIFEST];
  const jobs = copy['jobs'];
  if (!isRecord(jobs)) return ['the manifest has no jobs object keyed by job name'];

  const problems: string[] = [];
  for (const name of Object.keys(JOB_DESIGN)) {
    if (!Object.hasOwn(jobs, name)) problems.push(`${name}: the job of design D6 is missing`);
  }
  const workloads: { label: string; definition: Record<string, unknown> }[] = [];
  Object.entries(jobs).forEach(([name, definition], index) => {
    const label = workloadLabel('job', name, index);
    if (!isRecord(definition)) {
      problems.push(`${label}: the job is not an object`);
      return;
    }
    workloads.push({ label, definition });
    const design = own(JOB_DESIGN, name);
    if (design === undefined) {
      problems.push(`${label}: the job is not in design D6's table`);
      return;
    }
    sidecarProblems(label, definition, design, problems);
    scheduleProblems(label, definition, design, problems);
  });
  const apps = copy['apps'];
  Object.entries(isRecord(apps) ? apps : {}).forEach(([name, definition], index) => {
    if (isRecord(definition))
      workloads.push({ label: workloadLabel('app', name, index), definition });
  });
  const migrate = own(jobs, MIGRATION_JOB);
  migrationProblems(workloads, isRecord(migrate) ? migrate : undefined, problems);
  return problems;
}
