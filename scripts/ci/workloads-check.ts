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
 * Each problem is one line naming the job and, where there is one, the
 * variable, never a value. A name that does not look like a job, script or
 * variable name is replaced by its position, so manifest text never reaches
 * a problem line unchecked.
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

function unsafeKey(): never {
  throw new Error('unsafe JSON key');
}

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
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
  let copy: unknown;
  try {
    copy = safeCopy(manifest, unsafeKey);
  } catch {
    return ['the manifest has an unsafe key (__proto__, constructor or prototype)'];
  }
  const jobs = isRecord(copy) ? copy['jobs'] : undefined;
  if (!isRecord(jobs)) return ['the manifest has no jobs object keyed by job name'];
  return Object.entries(jobs).flatMap(([name, definition], index) =>
    jobProblems(JOB_NAME.test(name) ? name : `job ${String(index)}`, definition, sources),
  );
}
