/**
 * `046` group 6 (design D1, D4, D6): the workloads and their configuration, read from
 * `infra/workloads.json` (D1: "every app and job: command, plain variables, Key Vault secret
 * names, schedule, sidecar, replica bounds", and Q23: JSON "read by the HCL and tested by
 * Vitest"). Each task of the group adds its own `describe` blocks to this file: 6.1 (below),
 * 6.2 (Secret-class variables are references), 6.3 (the API's configuration), 6.5 (sidecars
 * and schedules) and 6.6 (the collector's configuration and every OTLP endpoint).
 *
 * ## Task 6.1: each job's variables match its script (design D6)
 *
 * Requirement "Workloads run with the configuration their code declares"
 * (`specs/platform-deployment/spec.md`): "Each job MUST receive exactly the variables its
 * script declares". Its scenario "A job's variables match its script's declaration":
 *
 * - **WHEN** the workload definitions are compared with the variables each script declares
 * - **THEN** every job receives exactly its declared variables, and a variable added to a
 *   script without its workload definition fails the check
 *
 * D6: "**Jobs**, from `workloads.json`, each with its identity and only its declared
 * variables", and "Runtime configuration": "`AZURE_CLIENT_ID` per workload (`048` D13);
 * [...] `OTEL_SERVICE_NAME` per workload and `OTEL_RESOURCE_ATTRIBUTES` with
 * `deployment.environment.name`"; "every app and job sets `OTEL_EXPORTER_OTLP_ENDPOINT`" to
 * the collector (Collector app). Task 6.1: every job "names a package script of `apps/api` or
 * `@tayzu/db`, mapped to its `SCRIPT_VARIABLES` key (the script file stem) through
 * `apps/api/package.json`, and receives exactly the variables declared for it plus the
 * telemetry and identity variables; the migration job, which has no entry, receives only
 * `MIGRATION_DATABASE_URL` (`run-migrations.ts:24`) plus those; and a scratch script with an
 * extra variable fails the check."
 *
 * ### Contract (red phase: the manifest declares no variables and the check does not exist)
 *
 * - **The manifest.** Each job of `infra/workloads.json` keeps `script` and `command` (task
 *   2.5) and gains the variables it receives, in three lists (a list form, so the literal rule
 *   of `infra-secrets-check.ts`, task 5.4, which flags an object key named like a Secret-class
 *   variable with a string value, never sees a secret name as a key):
 *   - `env`: an array of `{ "name": string, "value": string }`, the plain variables the job's
 *     definition sets;
 *   - `secrets`: an array of `{ "name": string, "keyVaultSecret": string }`, the variables the
 *     job's definition sets as Key Vault references (D4), with no `value` (task 6.2 decides
 *     which variables go here);
 *   - `startEnv` (optional, absent meaning none): an array of variable names the job does not
 *     receive from its definition but from whoever starts it, per execution (the maintenance
 *     workflow's `az containerapp job start --env-vars`, `identity-maintenance.yml`). Only the
 *     execution variables `TAYZU_OPERATOR_ID` (the operator is the person who starts the run,
 *     `gh:` plus the actor id, `045` Q41) and `TAYZU_TENANT_ID` (the reversal's input,
 *     `cancel-org-deletion.ts:37-43`: "the job receives the operator id and the tenant id as
 *     fixed variable names") may be there, and a job's `startEnv` is exactly the execution
 *     variables its script reads; neither is ever in `env` or `secrets`.
 *   A job receives the union of the three; a name in more than one of them is a problem.
 * - **The variables a script reads**: its `SCRIPT_VARIABLES` entry, keyed by the file stem
 *   of its package script `tsx <dir>/<stem>.ts`; `run-migrations` has no entry and reads only
 *   `MIGRATION_DATABASE_URL`; `cancel-org-deletion` also reads `TENANT_ID_VARIABLE`
 *   (`TAYZU_TENANT_ID`), its per-execution input, outside the loader.
 * - **The telemetry and identity variables** every job receives besides those, exactly:
 *   `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES` and
 *   `AZURE_CLIENT_ID` (D6 "Runtime configuration" and "Collector app"). Not the per-signal
 *   endpoints, not `OTEL_EXPORTER_OTLP_*HEADERS` (the collector is reached inside the VNET
 *   with no credential, Q67, and D6 names no header), not `TAYZU_TELEMETRY_DISABLED` (every
 *   job refuses it) and not `AZURE_LOG_LEVEL` ("never set").
 * - **The check**, a pure function in `scripts/ci/workloads-check.ts`:
 *
 *   ```ts
 *   // The telemetry and identity variables every job receives besides its declaration (D6).
 *   export const PLATFORM_JOB_VARIABLES: readonly string[];
 *   // The variables a job receives per execution from its starter, never from its definition.
 *   export const EXECUTION_VARIABLES: readonly string[];
 *   export interface JobVariableSources {
 *     // Each package's `scripts`, by package name (`@tayzu/api`, `@tayzu/db`).
 *     readonly packageScripts: Readonly<Record<string, Readonly<Record<string, string>>>>;
 *     // The variables each script reads, by the file stem of its `tsx <dir>/<stem>.ts`.
 *     readonly declarations: Readonly<Record<string, readonly string[]>>;
 *   }
 *   // One line per problem, each naming the job and, where there is one, the variable,
 *   // never a value; [] when every job of `manifest` (a parsed `workloads.json`) matches.
 *   export function checkJobVariables(manifest: unknown, sources: JobVariableSources): string[];
 *   ```
 *
 *   It reports: a manifest with no `jobs` object; a job whose `script` is not defined in
 *   exactly one package of `packageScripts`, or whose value is not exactly `tsx <file>.ts`, or
 *   whose stem has no declaration; a malformed `env`, `secrets` or `startEnv`; a name in more
 *   than one of them; a declared or platform variable the job does not receive (missing); a
 *   received variable that is neither (undeclared); an execution variable in `env` or
 *   `secrets`, a platform variable in `startEnv`, and a `startEnv` name that is not one of the
 *   script's execution variables. This file calls it on the real manifest and on scratch
 *   manifests and declarations.
 * - **The IaC iterates the manifest** (so the manifest is what a job receives): an `infra/`
 *   `.tf` file decodes `workloads.json` (`jsondecode(file(...workloads.json))`), and every
 *   `resource "azurerm_container_app_job"` (at least one) has a `for_each` and sets its
 *   variables only through `dynamic "env"` blocks, never a static `env {}` block.
 *
 * The cross-check of the maintenance workflow's job names (D6) is left to the tasks of its
 * triggers and of its start role (6.5 and 7.4), which read the workflow.
 *
 * ### Why this fails right now
 *
 * The jobs of `infra/workloads.json` have no `env`, `secrets` or `startEnv`, so the direct
 * assertions fail on the variables each job receives; `scripts/ci/workloads-check.ts` does not
 * exist, so the cases of the check fail on "Cannot find module" for that module only; and
 * `infra/` has no `azurerm_container_app_job` resource.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type * as WorkloadsCheck from '../../../scripts/ci/workloads-check.js';
import { readSecretNames } from '../../../scripts/ci/infra-secrets-check.js';
import { isRecord, safeCopy } from '../../../scripts/ci/safe-json.js';
import { TENANT_ID_VARIABLE } from '../scripts/cancel-org-deletion.js';
import { SCRIPT_VARIABLES } from '../scripts/script-config.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const INFRA_DIR = join(repoRoot, 'infra');
const WORKLOADS_PATH = join(INFRA_DIR, 'workloads.json');
const RUN_MIGRATIONS_PATH = join(repoRoot, 'packages', 'db', 'src', 'run-migrations.ts');

/** The check of this group; imported per case, so its absence fails only the cases that use it. */
async function loadCheck(): Promise<typeof WorkloadsCheck> {
  return import('../../../scripts/ci/workloads-check.js');
}

// ---------------------------------------------------------------------------
// The sources: the packages, the scripts' declarations and the manifest.
// ---------------------------------------------------------------------------

/** The packages whose scripts a job runs (task 2.5): the deployed `@tayzu/api` and `@tayzu/db`. */
const JOB_SCRIPT_PACKAGE_DIRS = ['apps/api', 'packages/db'] as const;

/** D6 "Runtime configuration" and "Collector app": what every job receives besides its own. */
const PLATFORM_VARIABLES: readonly string[] = [
  'OTEL_EXPORTER_OTLP_ENDPOINT',
  'OTEL_SERVICE_NAME',
  'OTEL_RESOURCE_ATTRIBUTES',
  'AZURE_CLIENT_ID',
];

/** The variables a job receives per execution from the maintenance workflow's job start. */
const EXECUTION_VARIABLES_EXPECTED: readonly string[] = ['TAYZU_OPERATOR_ID', 'TAYZU_TENANT_ID'];

/** The migration command's only variable (`run-migrations.ts:24`, `resolveMigrationUrl`). */
const MIGRATION_VARIABLE = 'MIGRATION_DATABASE_URL';
const MIGRATION_STEM = 'run-migrations';

/** The jobs of D6's table, each with the file stem its package script runs. */
const D6_JOB_STEMS: Readonly<Record<string, string>> = {
  'tayzu-migrate': MIGRATION_STEM,
  'tayzu-backfill-user-blueprint': 'backfill-user-blueprint',
  'tayzu-reconcile-users': 'reconcile-users',
  'tayzu-cancel-org-deletion': 'cancel-org-deletion',
  'tayzu-purge': 'purge-job',
  'tayzu-purge-warning': 'purge-warning-job',
  'tayzu-rate-limit-prune': 'prune-rate-limit-job',
};

interface PackageManifest {
  readonly name: string;
  readonly scripts: Readonly<Record<string, string>>;
}

function unsafeKey(): never {
  throw new Error('unsafe JSON key (__proto__, constructor or prototype)');
}

/** JSON parsed into null-prototype objects, unsafe keys rejected at every depth. */
function parseJson(text: string): unknown {
  return safeCopy(JSON.parse(text) as unknown, unsafeKey);
}

function stringRecord(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!isRecord(value)) return result;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') result[key] = entry;
  }
  return result;
}

function readPackage(dir: string): PackageManifest {
  const parsed = parseJson(readFileSync(join(repoRoot, dir, 'package.json'), 'utf8'));
  const record = isRecord(parsed) ? parsed : {};
  return {
    name: typeof record['name'] === 'string' ? record['name'] : '',
    scripts: stringRecord(record['scripts']),
  };
}

function jobPackages(): PackageManifest[] {
  return JOB_SCRIPT_PACKAGE_DIRS.map(readPackage);
}

/** The scripts of each job package, by package name: the check's `packageScripts`. */
function packageScripts(): Record<string, Readonly<Record<string, string>>> {
  return Object.fromEntries(jobPackages().map((pkg) => [pkg.name, pkg.scripts]));
}

/**
 * The variables each script reads, by file stem: `SCRIPT_VARIABLES`, the migration command's
 * one variable (it has no entry), and the reversal's per-execution tenant input, which
 * `loadScriptConfig` does not read (`cancel-org-deletion.ts:37-43`).
 */
function realDeclarations(): Record<string, readonly string[]> {
  return {
    ...SCRIPT_VARIABLES,
    [MIGRATION_STEM]: [MIGRATION_VARIABLE],
    'cancel-org-deletion': [...SCRIPT_VARIABLES['cancel-org-deletion'], TENANT_ID_VARIABLE],
  };
}

/** The file stem of a package script that is exactly `tsx <dir>/<stem>.ts`, or undefined. */
function stemOf(scriptValue: string): string | undefined {
  return /^tsx\s+(?:\.\/)?(?:[\w.-]+\/)*([\w-]+)\.ts$/.exec(scriptValue.trim())?.[1];
}

/** The owner package and stem of a package script defined in exactly one job package. */
function scriptStem(script: string): { owner: string; stem: string } | string {
  const owners = jobPackages().filter((pkg) => pkg.scripts[script] !== undefined);
  const owner = owners[0];
  const value = owner?.scripts[script];
  if (owners.length !== 1 || owner === undefined || value === undefined) {
    return `${script} is defined in ${String(owners.length)} of @tayzu/api and @tayzu/db, not exactly one`;
  }
  const stem = stemOf(value);
  if (stem === undefined) return `${script} of ${owner.name} is not exactly tsx <file>.ts`;
  return { owner: owner.name, stem };
}

function readManifest(): unknown {
  expect(existsSync(WORKLOADS_PATH), 'infra/workloads.json exists (046 task 2.5)').toBe(true);
  return parseJson(readFileSync(WORKLOADS_PATH, 'utf8'));
}

interface ReceivedVariables {
  readonly env: readonly string[];
  readonly secrets: readonly string[];
  readonly startEnv: readonly string[];
}

/** The names of a list of `{ name, ... }` entries; a malformed entry fails the case. */
function entryNames(job: string, field: string, value: unknown, valueKey: string): string[] {
  if (value === undefined) return [];
  expect(Array.isArray(value), `${job}: ${field} is an array`).toBe(true);
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).map((entry, index) => {
    const record = isRecord(entry) ? entry : {};
    expect(typeof record['name'], `${job}: ${field}[${String(index)}].name is a string`).toBe(
      'string',
    );
    expect(
      typeof record[valueKey],
      `${job}: ${field}[${String(index)}].${valueKey} is a string`,
    ).toBe('string');
    return typeof record['name'] === 'string' ? record['name'] : '';
  });
}

/** The jobs of the real manifest, each with the script it names and the variables it receives. */
function manifestJobs(): { name: string; script: string; received: ReceivedVariables }[] {
  const manifest = readManifest();
  const jobs = isRecord(manifest) ? manifest['jobs'] : undefined;
  expect(isRecord(jobs), 'infra/workloads.json has a jobs object keyed by job name').toBe(true);
  if (!isRecord(jobs)) return [];
  return Object.entries(jobs).map(([name, job]) => {
    const record = isRecord(job) ? job : {};
    const startEnv = record['startEnv'];
    if (startEnv !== undefined) {
      expect(
        Array.isArray(startEnv) && (startEnv as unknown[]).every((v) => typeof v === 'string'),
        `${name}: startEnv is an array of variable names`,
      ).toBe(true);
    }
    return {
      name,
      script: typeof record['script'] === 'string' ? record['script'] : '',
      received: {
        env: entryNames(name, 'env', record['env'], 'value'),
        secrets: entryNames(name, 'secrets', record['secrets'], 'keyVaultSecret'),
        startEnv: Array.isArray(startEnv) ? (startEnv as unknown[]).map(String) : [],
      },
    };
  });
}

function sorted(names: Iterable<string>): string[] {
  return [...new Set(names)].sort();
}

function allReceived(received: ReceivedVariables): string[] {
  return [...received.env, ...received.secrets, ...received.startEnv];
}

// ---------------------------------------------------------------------------
// The IaC: the `.tf` files of `infra/`, comments removed.
// ---------------------------------------------------------------------------

/** Every `.tf` file under `infra/`, skipping `.terraform` and the Checkov fixtures. */
function infraTfFiles(dir: string = INFRA_DIR): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '.terraform' || entry.name === '__fixtures__' ? [] : infraTfFiles(full);
    }
    return entry.name.endsWith('.tf') ? [full] : [];
  });
}

function relativeToInfra(path: string): string {
  return relative(INFRA_DIR, path).split(sep).join('/');
}

/** HCL with `#` and `//` comments removed outside strings. */
function stripHclComments(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] ?? '';
    if (inString) {
      out += char;
      if (char === '\\') {
        out += text[i + 1] ?? '';
        i += 1;
      } else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === '#' || (char === '/' && text[i + 1] === '/')) {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }
    out += char;
  }
  return out;
}

interface HclBlock {
  readonly file: string;
  readonly kind: string;
  readonly labels: readonly string[];
  /** The block's body, brace-matched. */
  readonly body: string;
}

/** The top-level blocks of an HCL text (comments already removed), bodies brace-matched. */
function hclBlocks(file: string, text: string): HclBlock[] {
  const blocks: HclBlock[] = [];
  const header = /^([a-z_]+)((?:[ \t]+"[^"]*")*)[ \t]*\{/gm;
  for (const match of text.matchAll(header)) {
    const start = match.index + match[0].length;
    let depth = 1;
    let inString = false;
    let i = start;
    for (; i < text.length && depth > 0; i += 1) {
      const char = text[i];
      if (inString) {
        if (char === '\\') i += 1;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
    }
    blocks.push({
      file,
      kind: match[1] ?? '',
      labels: [...(match[2] ?? '').matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? ''),
      body: text.slice(start, i - 1),
    });
  }
  return blocks;
}

function infraTexts(): { file: string; text: string }[] {
  return infraTfFiles().map((path) => ({
    file: relativeToInfra(path),
    text: stripHclComments(readFileSync(path, 'utf8')),
  }));
}

// ---------------------------------------------------------------------------
// Scratch inputs for the check.
// ---------------------------------------------------------------------------

/** A distinctive plain value: a problem line must never carry it. */
const SCRATCH_VALUE = 'scratch-value-7f3c9a';

const SCRATCH_EXTRA = 'SCRATCH_EXTRA_VARIABLE';

function env(...names: string[]): { name: string; value: string }[] {
  return names.map((name) => ({ name, value: SCRATCH_VALUE }));
}

function secrets(...names: string[]): { name: string; keyVaultSecret: string }[] {
  return names.map((name) => ({ name, keyVaultSecret: name.toLowerCase().replace(/_/g, '-') }));
}

/** A scratch package `@scratch/jobs` whose one script runs `scripts/scratch-job.ts`. */
const SCRATCH_PACKAGE = '@scratch/jobs';
const SCRATCH_SCRIPT = 'scratch:job';
const SCRATCH_STEM = 'scratch-job';
const SCRATCH_JOB = 'tayzu-scratch-job';

function scratchSources(declared: readonly string[]): WorkloadsCheck.JobVariableSources {
  return {
    packageScripts: { [SCRATCH_PACKAGE]: { [SCRATCH_SCRIPT]: `tsx scripts/${SCRATCH_STEM}.ts` } },
    declarations: { [SCRATCH_STEM]: declared },
  };
}

/** A scratch manifest with the one scratch job and the given variable lists. */
function scratchManifest(job: Record<string, unknown>): unknown {
  return {
    jobs: {
      [SCRATCH_JOB]: {
        script: SCRATCH_SCRIPT,
        command: ['--import', 'tsx', `scripts/${SCRATCH_STEM}.ts`],
        ...job,
      },
    },
  };
}

/** The scratch job's variables when it matches a declaration of `SCRATCH_DB_URL` only. */
function matchingScratchJob(): Record<string, unknown> {
  return {
    env: env(
      'OTEL_EXPORTER_OTLP_ENDPOINT',
      'OTEL_SERVICE_NAME',
      'OTEL_RESOURCE_ATTRIBUTES',
      'AZURE_CLIENT_ID',
    ),
    secrets: secrets('SCRATCH_DB_URL'),
  };
}

function expectProblem(problems: readonly string[], ...parts: string[]): void {
  expect(
    problems.some((problem) => parts.every((part) => problem.includes(part))),
    `a problem names ${parts.join(' and ')}; got ${JSON.stringify(problems)}`,
  ).toBe(true);
}

function expectNoValue(problems: readonly string[]): void {
  for (const problem of problems) expect(problem).not.toContain(SCRATCH_VALUE);
}

// ---------------------------------------------------------------------------
// Task 6.1
// ---------------------------------------------------------------------------

describe("infra/workloads.json: A job's variables match its script's declaration (046 task 6.1, design D6)", () => {
  it('every job names a package script of @tayzu/api or @tayzu/db, mapped to its SCRIPT_VARIABLES key, the file stem (the migration command has no entry)', () => {
    const jobs = manifestJobs();
    expect(sorted(jobs.map((job) => job.name))).toEqual(sorted(Object.keys(D6_JOB_STEMS)));
    for (const job of jobs) {
      const mapped = scriptStem(job.script);
      expect(typeof mapped === 'string' ? mapped : '', job.name).toBe('');
      if (typeof mapped === 'string') continue;
      expect(mapped.stem, `${job.name}: the stem of ${job.script}`).toBe(D6_JOB_STEMS[job.name]);
      if (mapped.stem === MIGRATION_STEM) {
        expect(mapped.owner, `${job.name}: db:migrate is @tayzu/db's`).toBe('@tayzu/db');
        expect(Object.keys(SCRIPT_VARIABLES)).not.toContain(MIGRATION_STEM);
      } else {
        expect(mapped.owner, `${job.name}: ${job.script} is @tayzu/api's`).toBe('@tayzu/api');
        expect(Object.keys(SCRIPT_VARIABLES), `${job.name}: ${mapped.stem}`).toContain(mapped.stem);
      }
    }
  });

  it('every job receives exactly the variables declared for it plus the telemetry and identity variables', () => {
    const jobs = manifestJobs();
    expect(jobs.length).toBe(Object.keys(D6_JOB_STEMS).length);
    const declarations = realDeclarations();
    for (const job of jobs) {
      const mapped = scriptStem(job.script);
      if (typeof mapped === 'string') {
        expect(mapped, job.name).toBe('');
        continue;
      }
      const received = allReceived(job.received);
      expect(
        received.length,
        `${job.name}: no variable is in more than one of env, secrets and startEnv`,
      ).toBe(new Set(received).size);
      expect(sorted(received), `${job.name}: the variables it receives`).toEqual(
        sorted([...(declarations[mapped.stem] ?? []), ...PLATFORM_VARIABLES]),
      );
    }
  });

  it('the migration job, which has no SCRIPT_VARIABLES entry, receives only MIGRATION_DATABASE_URL plus the telemetry and identity variables', () => {
    // run-migrations.ts reads MIGRATION_DATABASE_URL only, and never falls back to DATABASE_URL.
    const source = readFileSync(RUN_MIGRATIONS_PATH, 'utf8');
    const read = sorted(
      [...source.matchAll(/\benv(?:\.([A-Z][A-Z0-9_]*)|\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\])/g)].map(
        (match) => match[1] ?? match[2] ?? '',
      ),
    );
    expect(read).toEqual([MIGRATION_VARIABLE]);

    const migrate = manifestJobs().find((job) => job.name === 'tayzu-migrate');
    expect(migrate, 'infra/workloads.json holds tayzu-migrate').toBeDefined();
    const received = migrate === undefined ? [] : allReceived(migrate.received);
    expect(sorted(received)).toEqual(sorted([MIGRATION_VARIABLE, ...PLATFORM_VARIABLES]));
    expect(received).not.toContain('DATABASE_URL');
  });

  it('the per-execution variables reach a job only from its start, never from its definition: startEnv is exactly the execution variables its script reads', () => {
    const declarations = realDeclarations();
    for (const job of manifestJobs()) {
      for (const name of EXECUTION_VARIABLES_EXPECTED) {
        expect(job.received.env, `${job.name}: env`).not.toContain(name);
        expect(job.received.secrets, `${job.name}: secrets`).not.toContain(name);
      }
      const mapped = scriptStem(job.script);
      const declared = typeof mapped === 'string' ? [] : (declarations[mapped.stem] ?? []);
      expect(sorted(job.received.startEnv), `${job.name}: startEnv`).toEqual(
        sorted(declared.filter((name) => EXECUTION_VARIABLES_EXPECTED.includes(name))),
      );
    }
    // Not vacuous: the reversal and the reconcile take the operator id at their start.
    const startEnvOf = (name: string): string[] =>
      sorted(manifestJobs().find((job) => job.name === name)?.received.startEnv ?? []);
    expect(startEnvOf('tayzu-cancel-org-deletion')).toEqual([
      'TAYZU_OPERATOR_ID',
      'TAYZU_TENANT_ID',
    ]);
    expect(startEnvOf('tayzu-reconcile-users')).toEqual(['TAYZU_OPERATOR_ID']);
  });

  it('the check passes the real manifest, with exactly the telemetry and identity variables and the execution variables of D6', async () => {
    const check = await loadCheck();
    expect(sorted(check.PLATFORM_JOB_VARIABLES)).toEqual(sorted(PLATFORM_VARIABLES));
    expect(sorted(check.EXECUTION_VARIABLES)).toEqual(sorted(EXECUTION_VARIABLES_EXPECTED));
    expect(
      check.checkJobVariables(readManifest(), {
        packageScripts: packageScripts(),
        declarations: realDeclarations(),
      }),
    ).toEqual([]);
  });

  it('a scratch job that receives exactly its declaration plus the platform variables passes (the look-alike)', async () => {
    const { checkJobVariables } = await loadCheck();
    expect(
      checkJobVariables(scratchManifest(matchingScratchJob()), scratchSources(['SCRATCH_DB_URL'])),
    ).toEqual([]);
  });

  it('a scratch script with an extra variable fails the check, naming the job and the variable, not a value', async () => {
    const { checkJobVariables } = await loadCheck();
    const problems = checkJobVariables(
      scratchManifest(matchingScratchJob()),
      scratchSources(['SCRATCH_DB_URL', SCRATCH_EXTRA]),
    );
    expectProblem(problems, SCRATCH_JOB, SCRATCH_EXTRA);
    expectNoValue(problems);
  });

  it('a variable added to a real script without its workload definition fails the check on the real manifest', async () => {
    const { checkJobVariables } = await loadCheck();
    const declarations = realDeclarations();
    const problems = checkJobVariables(readManifest(), {
      packageScripts: packageScripts(),
      declarations: {
        ...declarations,
        'purge-job': [...(declarations['purge-job'] ?? []), SCRATCH_EXTRA],
      },
    });
    expectProblem(problems, 'tayzu-purge', SCRATCH_EXTRA);
    // The real manifest matches otherwise, so the extra variable is the only problem.
    expect(problems.every((problem) => problem.includes(SCRATCH_EXTRA))).toBe(true);
  });

  it('a variable the job receives but its script does not declare fails the check, in env, secrets or startEnv, naming the job and the variable, not a value', async () => {
    const { checkJobVariables } = await loadCheck();
    const base = matchingScratchJob();
    const sources = scratchSources(['SCRATCH_DB_URL']);
    const inEnv = checkJobVariables(
      scratchManifest({ ...base, env: [...env(SCRATCH_EXTRA), ...(base['env'] as unknown[])] }),
      sources,
    );
    expectProblem(inEnv, SCRATCH_JOB, SCRATCH_EXTRA);
    expectNoValue(inEnv);
    const inSecrets = checkJobVariables(
      scratchManifest({ ...base, secrets: secrets('SCRATCH_DB_URL', SCRATCH_EXTRA) }),
      sources,
    );
    expectProblem(inSecrets, SCRATCH_JOB, SCRATCH_EXTRA);
    const inStart = checkJobVariables(
      scratchManifest({ ...base, startEnv: ['TAYZU_OPERATOR_ID'] }),
      sources,
    );
    expectProblem(inStart, SCRATCH_JOB, 'TAYZU_OPERATOR_ID');
  });

  it('a declared or platform variable the job does not receive fails the check', async () => {
    const { checkJobVariables } = await loadCheck();
    const sources = scratchSources(['SCRATCH_DB_URL']);
    const noSecret = checkJobVariables(
      scratchManifest({ ...matchingScratchJob(), secrets: [] }),
      sources,
    );
    expectProblem(noSecret, SCRATCH_JOB, 'SCRATCH_DB_URL');
    for (const platform of PLATFORM_VARIABLES) {
      const problems = checkJobVariables(
        scratchManifest({
          ...matchingScratchJob(),
          env: env(...PLATFORM_VARIABLES.filter((name) => name !== platform)),
        }),
        sources,
      );
      expectProblem(problems, SCRATCH_JOB, platform);
    }
  });

  it('a telemetry variable D6 does not name fails the check (the OTLP headers, a per-signal endpoint, the telemetry switch, the Azure SDK log level)', async () => {
    const { checkJobVariables } = await loadCheck();
    for (const name of [
      'OTEL_EXPORTER_OTLP_HEADERS',
      'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT',
      'TAYZU_TELEMETRY_DISABLED',
      'AZURE_LOG_LEVEL',
    ]) {
      const base = matchingScratchJob();
      const problems = checkJobVariables(
        scratchManifest({ ...base, env: [...(base['env'] as unknown[]), ...env(name)] }),
        scratchSources(['SCRATCH_DB_URL']),
      );
      expectProblem(problems, SCRATCH_JOB, name);
    }
  });

  it('an execution variable set by the definition, or a platform variable left to the start, fails the check even when the script reads it', async () => {
    const { checkJobVariables } = await loadCheck();
    const sources = scratchSources(['SCRATCH_DB_URL', 'TAYZU_OPERATOR_ID']);
    const base = matchingScratchJob();
    expect(
      checkJobVariables(scratchManifest({ ...base, startEnv: ['TAYZU_OPERATOR_ID'] }), sources),
      'the look-alike: the operator id from the start passes',
    ).toEqual([]);
    const inEnv = checkJobVariables(
      scratchManifest({
        ...base,
        env: [...(base['env'] as unknown[]), ...env('TAYZU_OPERATOR_ID')],
      }),
      sources,
    );
    expectProblem(inEnv, SCRATCH_JOB, 'TAYZU_OPERATOR_ID');
    expectNoValue(inEnv);
    const platformAtStart = checkJobVariables(
      scratchManifest({
        ...base,
        env: env('OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_SERVICE_NAME', 'OTEL_RESOURCE_ATTRIBUTES'),
        startEnv: ['TAYZU_OPERATOR_ID', 'AZURE_CLIENT_ID'],
      }),
      sources,
    );
    expectProblem(platformAtStart, SCRATCH_JOB, 'AZURE_CLIENT_ID');
    const declaredAtStart = checkJobVariables(
      scratchManifest({
        ...base,
        secrets: [],
        startEnv: ['TAYZU_OPERATOR_ID', 'SCRATCH_DB_URL'],
      }),
      sources,
    );
    expectProblem(declaredAtStart, SCRATCH_JOB, 'SCRATCH_DB_URL');
  });

  it('a variable in more than one of env, secrets and startEnv fails the check', async () => {
    const { checkJobVariables } = await loadCheck();
    const base = matchingScratchJob();
    const problems = checkJobVariables(
      scratchManifest({ ...base, env: [...(base['env'] as unknown[]), ...env('SCRATCH_DB_URL')] }),
      scratchSources(['SCRATCH_DB_URL']),
    );
    expectProblem(problems, SCRATCH_JOB, 'SCRATCH_DB_URL');
    expectNoValue(problems);
  });

  it('a job whose script is in no package, in two, not exactly tsx <file>.ts, or without a declaration, fails the check', async () => {
    const { checkJobVariables } = await loadCheck();
    const job = matchingScratchJob();
    const declarations = { [SCRATCH_STEM]: ['SCRATCH_DB_URL'] };
    const cases: {
      label: string;
      packageScripts: Record<string, Record<string, string>>;
      declarations: Record<string, readonly string[]>;
    }[] = [
      { label: 'in no package', packageScripts: { [SCRATCH_PACKAGE]: {} }, declarations },
      {
        label: 'in two packages',
        packageScripts: {
          [SCRATCH_PACKAGE]: { [SCRATCH_SCRIPT]: `tsx scripts/${SCRATCH_STEM}.ts` },
          '@scratch/other': { [SCRATCH_SCRIPT]: `tsx scripts/${SCRATCH_STEM}.ts` },
        },
        declarations,
      },
      {
        label: 'not exactly tsx <file>.ts',
        packageScripts: {
          [SCRATCH_PACKAGE]: { [SCRATCH_SCRIPT]: `tsx scripts/${SCRATCH_STEM}.ts && echo done` },
        },
        declarations,
      },
      {
        label: 'without a declaration',
        packageScripts: scratchSources([]).packageScripts,
        declarations: {},
      },
    ];
    for (const entry of cases) {
      const problems = checkJobVariables(scratchManifest(job), {
        packageScripts: entry.packageScripts,
        declarations: entry.declarations,
      });
      expect(problems.length, entry.label).toBeGreaterThan(0);
      expectProblem(problems, SCRATCH_JOB);
    }
  });

  it('a malformed manifest fails the check: no jobs object, or a variable list that is not a list of named entries', async () => {
    const { checkJobVariables } = await loadCheck();
    const sources = scratchSources(['SCRATCH_DB_URL']);
    expect(checkJobVariables({}, sources).length).toBeGreaterThan(0);
    expect(checkJobVariables({ jobs: [] }, sources).length).toBeGreaterThan(0);
    const base = matchingScratchJob();
    for (const job of [
      { ...base, env: { OTEL_SERVICE_NAME: SCRATCH_VALUE } },
      { ...base, secrets: [{ name: 'SCRATCH_DB_URL' }] },
      { ...base, secrets: [{ name: 'SCRATCH_DB_URL', value: SCRATCH_VALUE }] },
      { ...base, startEnv: 'TAYZU_OPERATOR_ID' },
    ]) {
      const problems = checkJobVariables(scratchManifest(job), sources);
      expectProblem(problems, SCRATCH_JOB);
      expectNoValue(problems);
    }
  });

  it('the IaC builds each job from the manifest: it decodes workloads.json, and every Container Apps job iterates it and sets variables only through dynamic env blocks', () => {
    const texts = infraTexts();
    expect(
      texts.some(
        ({ text }) => /jsondecode\s*\(/.test(text) && /file\s*\([^)]*workloads\.json/.test(text),
      ),
      'an infra/ .tf file decodes workloads.json with jsondecode(file(...))',
    ).toBe(true);
    const jobs = texts.flatMap(({ file, text }) =>
      hclBlocks(file, text).filter(
        (block) => block.kind === 'resource' && block.labels[0] === 'azurerm_container_app_job',
      ),
    );
    expect(jobs.length, 'infra/ declares an azurerm_container_app_job resource').toBeGreaterThan(0);
    for (const job of jobs) {
      const where = `${job.file}: azurerm_container_app_job.${job.labels[1] ?? ''}`;
      expect(/^\s*for_each\s*=/m.test(job.body), `${where} has a for_each`).toBe(true);
      expect(/^\s*dynamic\s+"env"\s*\{/m.test(job.body), `${where} has a dynamic "env" block`).toBe(
        true,
      );
      expect(
        /^\s*env\s*\{/m.test(job.body),
        `${where} sets no variable through a static env block`,
      ).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Task 6.2
// ---------------------------------------------------------------------------

/*
 * ## Task 6.2: Secret-class variables are references (design D4, D6)
 *
 * Scenario "Secret-class variables reach workloads only as references"
 * (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** the workload definitions are compared with the secrets inventory
 * - **THEN** every secret-class variable of every workload is a Key Vault reference read by
 *   that workload's identity, and no Key Vault secret value is declared
 *
 * Task 6.2: "every variable that `docs/security/secrets.md` classifies as Secret is a Key Vault
 * secret name in the manifest, never a plain value, with no exception: the collector's ingestion
 * connection string is a Key Vault secret of the collector too." D4: "Secrets are named by the
 * IaC (in `workloads.json`) but their values are set out of band [...] Container apps use
 * versionless secret references". D8 and Q26: the collector's connection string "is a Key Vault
 * secret like every other [...] the collector app reads it as a Key Vault reference through its
 * own identity [...] There is no container-secret exception".
 *
 * ### Contract (red phase)
 *
 * - **The Secret-class names**: every name `docs/security/secrets.md` classifies as Secret,
 *   read through `readSecretNames` of `scripts/ci/infra-secrets-check.ts` (task 5.4, the one
 *   parser), plus two names the inventory's table does not list as Secret today (task 6.7 adds
 *   the collector's): `MIGRATION_DATABASE_URL` (`secrets.md` "Migrations": "a pipeline-only
 *   secret") and the collector's ingestion connection string, the variable that
 *   `config/otel-collector/config.yaml` reads as `connection_string: ${env:<NAME>}`
 *   (`APPLICATIONINSIGHTS_CONNECTION_STRING`).
 * - **The manifest describes the apps too** (D1: "every app and job", D6): `infra/workloads.json`
 *   gains, beside `jobs`, an `apps` object keyed by app name with exactly `tayzu-api` (identity
 *   `api`) and `tayzu-otel-collector` (identity `otel-collector`, D5), each with `identity`, `env`
 *   (`{ name, value }`) and `secrets` (`{ name, keyVaultSecret }`), the same list forms as a job.
 *   The API's `secrets` hold at least the Secret-class variables `loadConfig` requires outside
 *   test (`DATABASE_URL`, `AUTH_DATABASE_URL`, `BETTER_AUTH_SECRETS`,
 *   `VISMA_CONNECT_CLIENT_SECRET`, `IDENTITY_TOKEN_HMAC_SECRET`; the rest of its configuration is
 *   task 6.3's), and the collector's `secrets` hold the ingestion connection string, which no
 *   other workload receives.
 * - **Every workload** (each job and each app): a Secret-class name is never in `env` (whatever
 *   its value, empty included) nor in a job's `startEnv`; every `secrets` entry has exactly the
 *   keys `name` and `keyVaultSecret`, the latter a Key Vault secret name (`[0-9A-Za-z-]{1,127}`).
 * - **The check**, a pure function added to `scripts/ci/workloads-check.ts`:
 *
 *   ```ts
 *   // One line per problem, each naming the workload and, where there is one, the variable,
 *   // never a value; [] when every job and app of `manifest` (a parsed `workloads.json`) sets
 *   // every name of `secretNames` only as a Key Vault reference.
 *   export function checkSecretReferences(
 *     manifest: unknown,
 *     secretNames: ReadonlySet<string>,
 *   ): string[];
 *   ```
 *
 *   It reports: a manifest with no `jobs` object or no `apps` object; a workload that is not an
 *   object; a Secret-class name in a workload's `env` or a job's `startEnv`; a `secrets` entry
 *   that is not an object, has no string `keyVaultSecret`, a `keyVaultSecret` that is not a Key
 *   Vault secret name, or any key besides `name` and `keyVaultSecret` (a `value` above all).
 * - **The IaC**: every `azurerm_container_app` and `azurerm_container_app_job` resource of
 *   `infra/` (the API and collector apps among them) has an `identity` block with
 *   `identity_ids = [<expr>]`, at least one `dynamic "secret"` block iterating a manifest
 *   workload's `secrets` (`for_each = <...>.secrets`), and no static `secret {}` block; every
 *   secret block sets `key_vault_secret_id = "${var.vault_uri}secrets/${<...>.keyVaultSecret}"`
 *   (versionless) and `identity = <expr>`, the same expression as the resource's
 *   `identity_ids`, and never a `value`; each resource maps a manifest secret into the
 *   container's environment through an `env` block with `secret_name = <...>.keyVaultSecret`.
 *   No `.tf` file names a Secret-class variable in a string literal (its variables come from the
 *   manifest), and no `azurerm_key_vault_secret` resource exists.
 *
 * ### Why this fails right now
 *
 * The manifest has no `apps`; `checkSecretReferences` is not exported (the cases of the check
 * fail on that missing export only); and the API and collector resources have no identity and
 * no secret block.
 */

const COLLECTOR_CONFIG_PATH = join(repoRoot, 'config', 'otel-collector', 'config.yaml');

/** The apps of D6, with their D5 identities. */
const D6_APP_IDENTITIES: Readonly<Record<string, string>> = {
  'tayzu-api': 'api',
  'tayzu-otel-collector': 'otel-collector',
};

/** The Secret-class variables the API's `loadConfig` requires outside test. */
const API_REQUIRED_SECRETS: readonly string[] = [
  'DATABASE_URL',
  'AUTH_DATABASE_URL',
  'BETTER_AUTH_SECRETS',
  'VISMA_CONNECT_CLIENT_SECRET',
  'IDENTITY_TOKEN_HMAC_SECRET',
];

/** A Key Vault secret name: 1 to 127 letters, digits and dashes. */
const KEY_VAULT_SECRET_NAME = /^[0-9A-Za-z-]{1,127}$/;

/** The variable the collector's `azure_monitor` exporter reads its connection string from. */
function collectorConnectionVariable(): string {
  const config = readFileSync(COLLECTOR_CONFIG_PATH, 'utf8');
  const lines = [...config.matchAll(/^\s*connection_string:\s*(.*\S)\s*$/gm)];
  expect(lines.length, 'the collector configuration has one connection_string').toBe(1);
  const variable = /^\$\{env:([A-Z][A-Z0-9_]*)\}$/.exec(lines[0]?.[1] ?? '')?.[1];
  expect(variable, 'the connection string is read from the environment, never inline').toBe(
    'APPLICATIONINSIGHTS_CONNECTION_STRING',
  );
  return variable ?? '';
}

/** The Secret-class names: the inventory's (one parser), the migration role's, the collector's. */
function workloadSecretNames(): ReadonlySet<string> {
  const inventory = readSecretNames();
  // Not vacuous: the inventory's Secret rows are read.
  for (const name of [...API_REQUIRED_SECRETS, 'PURGE_DATABASE_URL', 'REVERSAL_DATABASE_URL']) {
    expect(inventory.has(name), `docs/security/secrets.md classifies ${name} as Secret`).toBe(true);
  }
  return new Set([...inventory, MIGRATION_VARIABLE, collectorConnectionVariable()]);
}

interface Workload {
  readonly kind: 'job' | 'app';
  readonly name: string;
  readonly identity: unknown;
  readonly env: readonly Record<string, unknown>[];
  readonly secrets: readonly Record<string, unknown>[];
  readonly startEnv: readonly string[];
}

function entries(where: string, field: string, value: unknown): Record<string, unknown>[] {
  if (value === undefined) return [];
  expect(Array.isArray(value), `${where}: ${field} is an array`).toBe(true);
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).map((entry, index) => {
    expect(isRecord(entry), `${where}: ${field}[${String(index)}] is an object`).toBe(true);
    return isRecord(entry) ? entry : {};
  });
}

/** Every job and app of the real manifest. */
function manifestWorkloads(): Workload[] {
  const manifest = readManifest();
  const record = isRecord(manifest) ? manifest : {};
  const jobs = record['jobs'];
  const apps = record['apps'];
  expect(isRecord(jobs), 'infra/workloads.json has a jobs object').toBe(true);
  expect(isRecord(apps), 'infra/workloads.json has an apps object keyed by app name').toBe(true);
  const read = (kind: 'job' | 'app', group: unknown): Workload[] =>
    Object.entries(isRecord(group) ? group : {}).map(([name, definition]) => {
      const def = isRecord(definition) ? definition : {};
      const startEnv = def['startEnv'];
      return {
        kind,
        name,
        identity: def['identity'],
        env: entries(name, 'env', def['env']),
        secrets: entries(name, 'secrets', def['secrets']),
        startEnv: Array.isArray(startEnv) ? (startEnv as unknown[]).map(String) : [],
      };
    });
  return [...read('job', jobs), ...read('app', apps)];
}

function names(list: readonly Record<string, unknown>[]): string[] {
  return list.map((entry) => (typeof entry['name'] === 'string' ? entry['name'] : ''));
}

function appOf(name: string): Workload | undefined {
  return manifestWorkloads().find((workload) => workload.kind === 'app' && workload.name === name);
}

/** The nested blocks of an HCL body named `name`, static (`name {`) or `dynamic "name" {`. */
function nestedBlocks(body: string, name: string): { dynamic: boolean; body: string }[] {
  const found: { dynamic: boolean; body: string }[] = [];
  const header = /^[ \t]*(?:dynamic[ \t]+"(\w+)"|(\w+))[ \t]*\{/gm;
  for (const match of body.matchAll(header)) {
    const blockName = match[1] ?? match[2] ?? '';
    if (blockName !== name) continue;
    const start = match.index + match[0].length;
    let depth = 1;
    let inString = false;
    let i = start;
    for (; i < body.length && depth > 0; i += 1) {
      const char = body[i];
      if (inString) {
        if (char === '\\') i += 1;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
    }
    found.push({ dynamic: match[1] !== undefined, body: body.slice(start, i - 1) });
  }
  return found;
}

function squash(expression: string): string {
  return expression.replace(/\s+/g, '');
}

/** The container apps and jobs of `infra/`. */
function workloadResources(): HclBlock[] {
  return infraTexts().flatMap(({ file, text }) =>
    hclBlocks(file, text).filter(
      (block) =>
        block.kind === 'resource' &&
        (block.labels[0] === 'azurerm_container_app' ||
          block.labels[0] === 'azurerm_container_app_job'),
    ),
  );
}

const SCRATCH_APP = 'tayzu-scratch-app';
const SCRATCH_SECRET = 'SCRATCH_SECRET_VARIABLE';
const SCRATCH_SECRET_NAMES: ReadonlySet<string> = new Set([
  'DATABASE_URL',
  'BETTER_AUTH_SECRETS',
  SCRATCH_SECRET,
]);

/** A scratch manifest with one job and one app, each overridable. */
function scratchWorkloads(
  job: Record<string, unknown> = {},
  app: Record<string, unknown> = {},
): unknown {
  return {
    jobs: {
      [SCRATCH_JOB]: {
        script: SCRATCH_SCRIPT,
        command: ['--import', 'tsx', `scripts/${SCRATCH_STEM}.ts`],
        identity: 'scratch-job',
        env: env('OTEL_SERVICE_NAME'),
        secrets: secrets('DATABASE_URL'),
        ...job,
      },
    },
    apps: {
      [SCRATCH_APP]: {
        identity: 'scratch-app',
        env: env('OTEL_SERVICE_NAME'),
        secrets: secrets('BETTER_AUTH_SECRETS'),
        ...app,
      },
    },
  };
}

describe('infra/workloads.json: Secret-class variables reach workloads only as references (046 task 6.2, design D4, D6)', () => {
  it('the manifest describes the API and the collector apps beside the jobs, each with its own identity', () => {
    const apps = manifestWorkloads().filter((workload) => workload.kind === 'app');
    expect(sorted(apps.map((app) => app.name))).toEqual(sorted(Object.keys(D6_APP_IDENTITIES)));
    for (const app of apps) {
      expect(app.identity, `${app.name}: identity`).toBe(D6_APP_IDENTITIES[app.name]);
    }
  });

  it('every Secret-class variable of every workload, jobs and apps, is a Key Vault secret name in secrets, never in env or startEnv', () => {
    const secretNames = workloadSecretNames();
    const workloads = manifestWorkloads();
    expect(workloads.filter((w) => w.kind === 'job').length).toBe(Object.keys(D6_JOB_STEMS).length);
    expect(workloads.filter((w) => w.kind === 'app').length).toBe(
      Object.keys(D6_APP_IDENTITIES).length,
    );
    for (const workload of workloads) {
      const inEnv = names(workload.env).filter((name) => secretNames.has(name));
      expect(inEnv, `${workload.name}: Secret-class variables in env`).toEqual([]);
      const atStart = workload.startEnv.filter((name) => secretNames.has(name));
      expect(atStart, `${workload.name}: Secret-class variables in startEnv`).toEqual([]);
    }
    // Not vacuous: the database URLs of the jobs are references.
    const migrate = workloads.find((w) => w.name === 'tayzu-migrate');
    expect(names(migrate?.secrets ?? [])).toContain(MIGRATION_VARIABLE);
  });

  it('every secrets entry is a Key Vault secret name, versionless, with no plain value', () => {
    for (const workload of manifestWorkloads()) {
      workload.secrets.forEach((entry, index) => {
        const at = `${workload.name}: secrets[${String(index)}]`;
        expect(sorted(Object.keys(entry)), `${at} has exactly name and keyVaultSecret`).toEqual([
          'keyVaultSecret',
          'name',
        ]);
        const secret = entry['keyVaultSecret'];
        expect(
          typeof secret === 'string' && KEY_VAULT_SECRET_NAME.test(secret),
          `${at}.keyVaultSecret is a Key Vault secret name`,
        ).toBe(true);
      });
    }
  });

  it('the API receives every Secret-class variable its configuration requires outside test as a Key Vault reference', () => {
    const api = appOf('tayzu-api');
    expect(api, 'infra/workloads.json holds the tayzu-api app').toBeDefined();
    const received = names(api?.secrets ?? []);
    for (const name of API_REQUIRED_SECRETS) {
      expect(received, `tayzu-api: secrets`).toContain(name);
    }
  });

  it("the collector's ingestion connection string is a Key Vault secret of the collector app, with no exception, and no other workload receives it", () => {
    const variable = collectorConnectionVariable();
    const collector = appOf('tayzu-otel-collector');
    expect(collector, 'infra/workloads.json holds the tayzu-otel-collector app').toBeDefined();
    const entry = collector?.secrets.find((secret) => secret['name'] === variable);
    expect(entry, `tayzu-otel-collector: ${variable} is in secrets`).toBeDefined();
    const vaultName = entry?.['keyVaultSecret'];
    expect(
      typeof vaultName === 'string' && KEY_VAULT_SECRET_NAME.test(vaultName),
      `tayzu-otel-collector: ${variable} names a Key Vault secret`,
    ).toBe(true);
    expect(names(collector?.env ?? [])).not.toContain(variable);
    for (const workload of manifestWorkloads()) {
      if (workload.name === 'tayzu-otel-collector') continue;
      expect(
        [...names(workload.env), ...names(workload.secrets), ...workload.startEnv],
        `${workload.name} does not receive ${variable}`,
      ).not.toContain(variable);
      expect(
        workload.secrets.map((secret) => secret['keyVaultSecret']),
        `${workload.name} does not read the collector's Key Vault secret`,
      ).not.toContain(vaultName);
    }
  });

  it('the check passes the real manifest', async () => {
    const { checkSecretReferences } = await loadCheck();
    expect(checkSecretReferences(readManifest(), workloadSecretNames())).toEqual([]);
  });

  it('a scratch manifest whose Secret-class variables are all references passes, and a plain variable in env passes too (the look-alike)', async () => {
    const { checkSecretReferences } = await loadCheck();
    expect(checkSecretReferences(scratchWorkloads(), SCRATCH_SECRET_NAMES)).toEqual([]);
    expect(
      checkSecretReferences(
        scratchWorkloads(
          { secrets: secrets('DATABASE_URL', SCRATCH_SECRET) },
          { env: env('OTEL_SERVICE_NAME', SCRATCH_EXTRA) },
        ),
        SCRATCH_SECRET_NAMES,
      ),
    ).toEqual([]);
  });

  it('a scratch manifest with a Secret-class variable in env fails the check, for a job and for an app, naming the workload and the variable, never the value', async () => {
    const { checkSecretReferences } = await loadCheck();
    const inJob = checkSecretReferences(
      scratchWorkloads({ env: env('OTEL_SERVICE_NAME', SCRATCH_SECRET) }),
      SCRATCH_SECRET_NAMES,
    );
    expectProblem(inJob, SCRATCH_JOB, SCRATCH_SECRET);
    expectNoValue(inJob);
    const inApp = checkSecretReferences(
      scratchWorkloads({}, { env: env('OTEL_SERVICE_NAME', SCRATCH_SECRET) }),
      SCRATCH_SECRET_NAMES,
    );
    expectProblem(inApp, SCRATCH_APP, SCRATCH_SECRET);
    expectNoValue(inApp);
    // Whatever its value: an empty plain value is still not a reference.
    const empty = checkSecretReferences(
      scratchWorkloads(
        {},
        { env: [...env('OTEL_SERVICE_NAME'), { name: SCRATCH_SECRET, value: '' }] },
      ),
      SCRATCH_SECRET_NAMES,
    );
    expectProblem(empty, SCRATCH_APP, SCRATCH_SECRET);
    // A Secret-class variable both in env and in secrets is still in env.
    const both = checkSecretReferences(
      scratchWorkloads({ env: env('OTEL_SERVICE_NAME', 'DATABASE_URL') }),
      SCRATCH_SECRET_NAMES,
    );
    expectProblem(both, SCRATCH_JOB, 'DATABASE_URL');
    expectNoValue(both);
  });

  it("a Secret-class variable left to a job's start fails the check (a start passes plain values)", async () => {
    const { checkSecretReferences } = await loadCheck();
    const problems = checkSecretReferences(
      scratchWorkloads({ startEnv: [SCRATCH_SECRET] }),
      SCRATCH_SECRET_NAMES,
    );
    expectProblem(problems, SCRATCH_JOB, SCRATCH_SECRET);
  });

  it('a secrets entry that carries a value, has no Key Vault secret name, a name Key Vault refuses, or another key fails the check, never quoting a value', async () => {
    const { checkSecretReferences } = await loadCheck();
    for (const entry of [
      { name: SCRATCH_SECRET, keyVaultSecret: 'scratch-secret', value: SCRATCH_VALUE },
      { name: SCRATCH_SECRET, value: SCRATCH_VALUE },
      { name: SCRATCH_SECRET },
      { name: SCRATCH_SECRET, keyVaultSecret: 'scratch_secret.v1' },
      { name: SCRATCH_SECRET, keyVaultSecret: '' },
      { name: SCRATCH_SECRET, keyVaultSecret: 'scratch-secret', version: SCRATCH_VALUE },
    ]) {
      for (const [where, problems] of [
        [
          SCRATCH_JOB,
          checkSecretReferences(
            scratchWorkloads({ secrets: [...secrets('DATABASE_URL'), entry] }),
            SCRATCH_SECRET_NAMES,
          ),
        ],
        [
          SCRATCH_APP,
          checkSecretReferences(
            scratchWorkloads({}, { secrets: [...secrets('BETTER_AUTH_SECRETS'), entry] }),
            SCRATCH_SECRET_NAMES,
          ),
        ],
      ] as const) {
        expectProblem(problems, where);
        expectNoValue(problems);
      }
    }
  });

  it('a manifest without an apps object or a jobs object, or with a workload that is not an object, fails the check', async () => {
    const { checkSecretReferences } = await loadCheck();
    const full = scratchWorkloads() as Record<string, unknown>;
    expect(
      checkSecretReferences({ jobs: full['jobs'] }, SCRATCH_SECRET_NAMES).length,
    ).toBeGreaterThan(0);
    expect(
      checkSecretReferences({ apps: full['apps'] }, SCRATCH_SECRET_NAMES).length,
    ).toBeGreaterThan(0);
    expect(
      checkSecretReferences({ jobs: full['jobs'], apps: [] }, SCRATCH_SECRET_NAMES).length,
    ).toBeGreaterThan(0);
    const notObject = checkSecretReferences(
      { jobs: full['jobs'], apps: { [SCRATCH_APP]: SCRATCH_VALUE } },
      SCRATCH_SECRET_NAMES,
    );
    expectProblem(notObject, SCRATCH_APP);
    expectNoValue(notObject);
  });

  it("the IaC turns every manifest secret into a versionless Key Vault reference read with the workload's own identity, never a value, the API and the collector included", () => {
    const resources = workloadResources();
    const labels = resources.map((block) => `${block.labels[0] ?? ''}.${block.labels[1] ?? ''}`);
    expect(labels).toContain('azurerm_container_app.api');
    expect(labels).toContain('azurerm_container_app.otel_collector');
    expect(labels).toContain('azurerm_container_app_job.this');
    for (const resource of resources) {
      const where = `${resource.file}: ${resource.labels[0] ?? ''}.${resource.labels[1] ?? ''}`;
      const identityBlocks = nestedBlocks(resource.body, 'identity');
      expect(identityBlocks.length, `${where} has one identity block`).toBe(1);
      const identityIds = /^\s*identity_ids\s*=\s*\[\s*(.*\S)\s*\]\s*$/m.exec(
        identityBlocks[0]?.body ?? '',
      )?.[1];
      expect(identityIds, `${where}: identity_ids names one identity`).toBeDefined();

      const secretBlocks = nestedBlocks(resource.body, 'secret');
      expect(
        secretBlocks.filter((block) => block.dynamic).length,
        `${where} has a dynamic "secret" block`,
      ).toBeGreaterThan(0);
      for (const block of secretBlocks) {
        expect(block.dynamic, `${where}: no static secret block`).toBe(true);
        expect(
          /^\s*for_each\s*=\s*[^\n]*\.secrets\s*$/m.test(block.body),
          `${where}: the secret block iterates a manifest workload's secrets`,
        ).toBe(true);
        expect(
          /^\s*key_vault_secret_id\s*=\s*"\$\{var\.vault_uri\}secrets\/\$\{[\w.[\]"-]+\.keyVaultSecret\}"\s*$/m.test(
            block.body,
          ),
          `${where}: key_vault_secret_id is the versionless reference of the manifest's keyVaultSecret`,
        ).toBe(true);
        const secretIdentity = /^\s*identity\s*=\s*(.*\S)\s*$/m.exec(block.body)?.[1];
        expect(
          squash(secretIdentity ?? ''),
          `${where}: the secret is read with the workload's own identity`,
        ).toBe(squash(identityIds ?? '<none>'));
        expect(/^\s*value\s*=/m.test(block.body), `${where}: a secret block sets no value`).toBe(
          false,
        );
      }
      expect(
        nestedBlocks(resource.body, 'env').some((block) =>
          /^\s*secret_name\s*=\s*[^\n]*\.keyVaultSecret\s*$/m.test(block.body),
        ),
        `${where} maps each manifest secret into the environment through secret_name`,
      ).toBe(true);
    }
  });

  it('no .tf file names a Secret-class variable in a string or declares a Key Vault secret value', () => {
    const secretNames = workloadSecretNames();
    for (const { file, text } of infraTexts()) {
      const quoted = [...text.matchAll(/"([A-Z][A-Z0-9_]*)"/g)]
        .map((match) => match[1] ?? '')
        .filter((name) => secretNames.has(name));
      expect(quoted, `${file}: Secret-class variables named in the IaC`).toEqual([]);
      expect(
        /^resource\s+"azurerm_key_vault_secret"/m.test(text),
        `${file} declares no azurerm_key_vault_secret`,
      ).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Task 6.3
// ---------------------------------------------------------------------------

/*
 * ## Task 6.3: the API's configuration (design D3, D6; Q18, Q25)
 *
 * Requirement "Workloads run with the configuration their code declares"
 * (`specs/platform-deployment/spec.md`): "the API MUST receive every variable its startup requires
 * outside the test environment. In every environment: `NODE_ENV` MUST be `production`; the
 * authentication base URL, the allowed origins and both link bases MUST name the one public
 * origin; the proxy trust MUST be two hops from the Container Apps environment's infrastructure
 * subnet; the email provider MUST be named explicitly; the identity routes' mount switch MUST
 * default to off; and the retired variables `BETTER_AUTH_SECRET` and `ACS_CONNECTION_STRING` MUST
 * never be set." Its scenarios:
 *
 * - "One public origin in every variable": **WHEN** an environment's API configuration is
 *   evaluated **THEN** the authentication base URL, the allowed origins and both link bases share
 *   one origin derived from the environment's public host name.
 * - "The proxy trust matches the ingress": **WHEN** an environment's API configuration is
 *   evaluated **THEN** the hop count is 2 and the trusted ranges are the Container Apps
 *   environment's infrastructure subnet.
 * - "Retired variables and the test environment are never configured": **WHEN** every workload's
 *   configuration is evaluated **THEN** none sets `BETTER_AUTH_SECRET`, `ACS_CONNECTION_STRING` or
 *   `NODE_ENV=test`, and the mount switch defaults to off.
 *
 * D6 "Runtime configuration": "`NODE_ENV=production`; `BETTER_AUTH_URL`, `ALLOWED_ORIGINS` and
 * both link bases derived from `var.public_host_name`; `EMAIL_PROVIDER=acs` and `ACS_ENDPOINT` from
 * the ACS resource; [...] `MOUNT_IDENTITY_ROUTES` from a per-environment variable defaulting to
 * `false` (Q18)". D3 (Q25): "`TRUST_PROXY_HOPS=2` (Front Door, then the environment's ingress) and
 * `TRUST_PROXY_CIDRS` = the environment's infrastructure subnet, derived in HCL from the subnet
 * resource."
 *
 * ### Contract (red phase)
 *
 * - **The API's `env`** in `infra/workloads.json` (`apps["tayzu-api"]`), beside what 6.1 and 6.2
 *   put there: `NODE_ENV` = `production`; `EMAIL_PROVIDER` = `acs`; `TRUST_PROXY_HOPS` = `2`;
 *   `TRUST_PROXY_CIDRS` = exactly one placeholder (`${infrastructure_subnet_cidr}` recommended),
 *   never a literal range; `MOUNT_IDENTITY_ROUTES` = exactly one placeholder
 *   (`${mount_identity_routes}` recommended), never a literal; and the four origin variables
 *   `BETTER_AUTH_URL`, `ALLOWED_ORIGINS`, `INVITATION_LINK_BASE_URL` and
 *   `PASSWORD_RESET_LINK_BASE_URL` (`config.ts`), each naming the same one host-name placeholder
 *   (`${public_host_name}` recommended) and no other: `ALLOWED_ORIGINS` exactly
 *   `https://${<host>}`, the other three `https://${<host>}` optionally followed by a path.
 *   Every variable `loadConfig` requires outside test is in the API's `env` or `secrets`; the
 *   list is derived by probing `loadConfig` under `NODE_ENV=production` (each refusal names the
 *   variable it demands), never hard-coded. With every placeholder resolved, the API's variables
 *   start `loadConfig` under `NODE_ENV=production` (so the variables a set variable makes
 *   required, such as the other two `VISMA_CONNECT_*` beside the client secret of 6.2, are there).
 * - **Every workload**: no `BETTER_AUTH_SECRET` or `ACS_CONNECTION_STRING` in `env`, `secrets` or
 *   `startEnv`; `NODE_ENV`, when set, only in `env` and only `production`. Neither retired name
 *   appears in `workloads.json`, any `.tf` file of `infra/` or the `Dockerfile`, which sets no
 *   `NODE_ENV` other than `production`.
 * - **The IaC** (`infra/modules/containers`, the root, `infra/modules/network`): the API app's
 *   `dynamic "env"` resolves values with `templatestring(env.value.value, local.<map>)`; that map,
 *   its `local.*` references expanded, maps each placeholder above exactly once, on one line,
 *   `<placeholder> = <expression>` with exactly one `var.<input>` of the containers module (a
 *   declared variable), and the root's `module "containers"` sets that input:
 *   - host name: `<input> = var.public_host_name`;
 *   - subnet range: `<input> = module.network.<output>`, an output of the network module whose
 *     value, its locals expanded, reads `address_prefix(es)` of the `"container-apps"` subnet (the
 *     subnet the environment's `infrastructure_subnet_id` comes from, and no other) from
 *     `azurerm_virtual_network.this` (or an `azurerm_subnet`), with no IPv4 literal there or in the
 *     containers mapping;
 *   - mount switch: `<input> = var.<root variable>`, a root variable with `type = bool` and
 *     `default = false` (the containers variable is `bool` with no default or `false`), which no
 *     `environments/*.tfvars.json` sets to `true`.
 * - **The checks**, pure functions added to `scripts/ci/workloads-check.ts`:
 *
 *   ```ts
 *   // The four variables that must name the one public origin (D6).
 *   export const API_ORIGIN_VARIABLES: readonly string[];
 *   // The retired variables no workload may set (048 D4, D13).
 *   export const RETIRED_VARIABLES: readonly string[];
 *   // One line per problem, naming tayzu-api and the variable, never a value; [] when the API
 *   // app of `manifest` has every name of `requiredVariables` in env or secrets, NODE_ENV
 *   // production, EMAIL_PROVIDER acs, TRUST_PROXY_HOPS 2, TRUST_PROXY_CIDRS and
 *   // MOUNT_IDENTITY_ROUTES each exactly one ${placeholder}, and the four origin variables in
 *   // env naming one same host placeholder as above.
 *   export function checkApiConfiguration(
 *     manifest: unknown,
 *     requiredVariables: readonly string[],
 *   ): string[];
 *   // One line per problem, naming the workload and the variable, never a value; [] when no job
 *   // or app sets a retired variable (env, secrets or startEnv) and NODE_ENV, where set, is
 *   // production in env. A manifest with no jobs or apps object is a problem.
 *   export function checkRetiredVariables(manifest: unknown): string[];
 *   ```
 *
 * ### Why this fails right now
 *
 * The API's `env` has only the telemetry and identity variables; the containers module maps no
 * host-name, subnet-range or mount placeholder, the root passes no such input and declares no
 * mount variable, and the network module has no subnet-range output; the two checks and their
 * constants are not exported (their cases fail on that missing export only). The retired-variable
 * assertions over the real files already hold.
 */

const API_APP = 'tayzu-api';
const DOCKERFILE_PATH = join(repoRoot, 'Dockerfile');
const ENVIRONMENTS_DIR = join(INFRA_DIR, 'environments');

/** The four variables that name the public origin (`config.ts`: `loadBetterAuthUrl`, `loadLinkBaseUrl`). */
const ORIGIN_VARIABLES: readonly string[] = [
  'BETTER_AUTH_URL',
  'ALLOWED_ORIGINS',
  'INVITATION_LINK_BASE_URL',
  'PASSWORD_RESET_LINK_BASE_URL',
];

/** The retired variables (`config.ts`: `RETIRED_BETTER_AUTH_SECRET`, `RETIRED_ACS_CONNECTION_STRING`). */
const RETIRED: readonly string[] = ['BETTER_AUTH_SECRET', 'ACS_CONNECTION_STRING'];

/** Two sample public host names: the origins must follow whichever the environment has. */
const SAMPLE_HOST = 'tayzu.example.test';
const OTHER_SAMPLE_HOST = 'other-tayzu.example.test';
/** A sample infrastructure-subnet range. */
const SAMPLE_CIDR = '10.20.0.0/23';
/** The sample of every other placeholder or variable: a valid absolute https URL. */
const GENERIC_SAMPLE = 'https://probe.example.test';

/** Valid probe values for the variables `loadConfig` validates; any other gets the generic sample. */
const PROBE_VALUES: Readonly<Record<string, string>> = {
  DATABASE_URL: 'postgres://probe@db.invalid:5432/tayzu?sslmode=verify-full',
  AUTH_DATABASE_URL: 'postgres://probe-auth@db.invalid:5432/tayzu?sslmode=verify-full',
  BETTER_AUTH_SECRETS: `1:${'probe-auth-secret-'.repeat(3)}`,
  IDENTITY_TOKEN_HMAC_SECRET: 'probe-hmac-secret-'.repeat(3),
  CERBOS_ADDRESS: '127.0.0.1:3593',
  ALLOWED_ORIGINS: `https://${SAMPLE_HOST}`,
  BETTER_AUTH_URL: `https://${SAMPLE_HOST}`,
  INVITATION_LINK_BASE_URL: `https://${SAMPLE_HOST}`,
  PASSWORD_RESET_LINK_BASE_URL: `https://${SAMPLE_HOST}`,
  // D6: the provider is acs, so the probe names it and loadConfig then demands its settings.
  EMAIL_PROVIDER: 'acs',
  EMAIL_SENDER_ADDRESS: 'probe@example.test',
  TRUST_PROXY_HOPS: '2',
  TRUST_PROXY_CIDRS: SAMPLE_CIDR,
  VISMA_CONNECT_CLIENT_ID: 'probe-client-id',
  VISMA_CONNECT_CLIENT_SECRET: 'probe-client-secret',
};

function probeValue(name: string): string {
  return PROBE_VALUES[name] ?? GENERIC_SAMPLE;
}

/** `${name}` as it appears in a manifest value. */
function placeholder(name: string): string {
  return `\${${name}}`;
}

const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

function placeholdersOf(value: string): string[] {
  return [...value.matchAll(PLACEHOLDER)].map((match) => match[1] ?? '');
}

/** The placeholder a value consists of, exactly and alone, or undefined. */
function solePlaceholder(value: string | undefined): string | undefined {
  return /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value ?? '')?.[1];
}

/**
 * The variables `loadConfig` requires outside test: starting from `NODE_ENV=production` alone,
 * each refusal names the variable it demands (`X is required` or `X is malformed`), which gets a
 * valid probe value, until `loadConfig` accepts the probe.
 */
async function requiredOutsideTest(): Promise<string[]> {
  const { loadConfig } = await import('./config.js');
  const probe: Record<string, string> = { NODE_ENV: 'production' };
  const demanded: string[] = [];
  for (let round = 0; round < 64; round += 1) {
    let message: string;
    try {
      loadConfig(probe);
      return demanded;
    } catch (caught) {
      message = caught instanceof Error ? caught.message : String(caught);
    }
    const name = /^([A-Z][A-Z0-9_]*) is (?:required|malformed)\b/.exec(message)?.[1];
    expect(name, `loadConfig's refusal names the variable it demands: ${message}`).toBeDefined();
    if (name === undefined) return demanded;
    expect(probe[name], `loadConfig accepts the probe value of ${name}`).toBeUndefined();
    if (probe[name] !== undefined) return demanded;
    probe[name] = probeValue(name);
    demanded.push(name);
  }
  throw new Error('loadConfig kept demanding variables');
}

function apiApp(): Workload | undefined {
  const api = appOf(API_APP);
  expect(api, 'infra/workloads.json holds the tayzu-api app').toBeDefined();
  return api;
}

/** A plain variable of a workload's env: its value, or undefined when it is not in env. */
function envValue(workload: Workload | undefined, name: string): string | undefined {
  const entry = workload?.env.find((candidate) => candidate['name'] === name);
  const value = entry?.['value'];
  return typeof value === 'string' ? value : undefined;
}

/** The host-name placeholder: the one placeholder of the API's ALLOWED_ORIGINS. */
function hostPlaceholder(api: Workload | undefined): string | undefined {
  const found = placeholdersOf(envValue(api, 'ALLOWED_ORIGINS') ?? '');
  return found.length === 1 ? found[0] : undefined;
}

/**
 * The API's variables as the container receives them: each plain value with its placeholders
 * resolved (the host name to `host`, the subnet range to the sample range, the mount switch to
 * `false`, any other to the generic sample) and each Key Vault reference given a probe value.
 * `WEB_DIST_DIR` is left out: the image sets it and `loadConfig` checks it on the image's disk.
 */
function resolvedApiEnvironment(host: string): Record<string, string> {
  const api = apiApp();
  const hostName = hostPlaceholder(api);
  const cidrName = solePlaceholder(envValue(api, 'TRUST_PROXY_CIDRS'));
  const mountName = solePlaceholder(envValue(api, 'MOUNT_IDENTITY_ROUTES'));
  const sample = (name: string): string => {
    if (name === hostName) return host;
    if (name === cidrName) return SAMPLE_CIDR;
    if (name === mountName) return 'false';
    return GENERIC_SAMPLE;
  };
  const resolved: Record<string, string> = {};
  for (const entry of api?.env ?? []) {
    const name = entry['name'];
    const value = entry['value'];
    if (typeof name !== 'string' || typeof value !== 'string' || name === 'WEB_DIST_DIR') continue;
    resolved[name] = value.replace(PLACEHOLDER, (_match, inner: string) => sample(inner));
  }
  for (const name of names(api?.secrets ?? [])) resolved[name] = probeValue(name);
  return resolved;
}

// ---------------------------------------------------------------------------
// The IaC side of the placeholders: module locals, inputs and outputs.
// ---------------------------------------------------------------------------

/** The net bracket depth of a line, outside strings. */
function depthChange(line: string): number {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (inString) {
      if (char === '\\') i += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === '{' || char === '[' || char === '(') depth += 1;
    else if (char === '}' || char === ']' || char === ')') depth -= 1;
  }
  return depth;
}

/** The top-level `name = expression` assignments of an HCL body, multi-line expressions joined. */
function assignments(body: string): Map<string, string> {
  const result = new Map<string, string>();
  let depth = 0;
  let current: { name: string; lines: string[] } | undefined;
  const close = (): void => {
    if (current !== undefined) result.set(current.name, current.lines.join('\n').trim());
    current = undefined;
  };
  for (const line of body.split('\n')) {
    if (depth === 0) {
      close();
      const match = /^\s*([A-Za-z_][\w-]*)\s*=(?![=>])\s*(.*)$/.exec(line);
      if (match !== null) current = { name: match[1] ?? '', lines: [match[2] ?? ''] };
    } else {
      current?.lines.push(line);
    }
    depth += depthChange(line);
  }
  close();
  return result;
}

/** The top-level blocks of one directory of `infra/` (`''` is the root), not its subdirectories. */
function moduleBlocks(dir: string): HclBlock[] {
  return infraTexts()
    .filter(({ file }) => {
      if (dir === '') return !file.includes('/');
      return file.startsWith(`${dir}/`) && !file.slice(dir.length + 1).includes('/');
    })
    .flatMap(({ file, text }) => hclBlocks(file, text));
}

function blockOf(
  blocks: readonly HclBlock[],
  kind: string,
  ...labels: string[]
): HclBlock | undefined {
  return blocks.find(
    (block) => block.kind === kind && labels.every((label, index) => block.labels[index] === label),
  );
}

function moduleLocals(blocks: readonly HclBlock[]): Map<string, string> {
  const locals = new Map<string, string>();
  for (const block of blocks.filter((candidate) => candidate.kind === 'locals')) {
    for (const [name, expression] of assignments(block.body)) locals.set(name, expression);
  }
  return locals;
}

/** An expression with the definitions of every `local.*` it reaches appended. */
function expandLocals(expression: string, locals: ReadonlyMap<string, string>): string {
  const seen = new Set<string>();
  const parts = [expression];
  const queue = [expression];
  for (let text = queue.pop(); text !== undefined; text = queue.pop()) {
    for (const match of text.matchAll(/\blocal\.([A-Za-z_][\w-]*)/g)) {
      const name = match[1] ?? '';
      if (seen.has(name)) continue;
      seen.add(name);
      const definition = locals.get(name);
      if (definition !== undefined) {
        parts.push(definition);
        queue.push(definition);
      }
    }
  }
  return parts.join('\n');
}

function distinctVars(expression: string): string[] {
  return sorted([...expression.matchAll(/\bvar\.([A-Za-z_][\w-]*)/g)].map((m) => m[1] ?? ''));
}

const IPV4_LITERAL = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;

const CONTAINERS_DIR = 'modules/containers';
const NETWORK_DIR = 'modules/network';

interface PlaceholderSource {
  /** The containers module's mapping expression of the placeholder. */
  readonly mapping: string;
  /** The containers module input it reads. */
  readonly input: string;
  /** What the root's module "containers" sets that input to. */
  readonly rootExpression: string;
}

/**
 * Where an API placeholder comes from: its one mapping in the values map the API's env is
 * resolved with, the one containers input that mapping reads, and the root's value of it.
 */
function apiPlaceholderSource(name: string): PlaceholderSource | undefined {
  const containers = moduleBlocks(CONTAINERS_DIR);
  const api = blockOf(containers, 'resource', 'azurerm_container_app', 'api');
  expect(api, 'infra/modules/containers declares azurerm_container_app.api').toBeDefined();
  const valuesMap = /templatestring\(\s*env\.value\.value\s*,\s*local\.(\w+)\s*\)/.exec(
    api?.body ?? '',
  )?.[1];
  expect(
    valuesMap,
    "the API's env values are resolved with templatestring(..., local.<map>)",
  ).toBeDefined();
  if (valuesMap === undefined) return undefined;
  const reachable = expandLocals(`local.${valuesMap}`, moduleLocals(containers));
  const mappings = [
    ...reachable.matchAll(new RegExp(`^\\s*${name}\\s*=(?![=>])\\s*(.*\\S)\\s*$`, 'gm')),
  ].map((match) => match[1] ?? '');
  expect(mappings.length, `local.${valuesMap} maps the placeholder ${name} exactly once`).toBe(1);
  const mapping = mappings[0];
  if (mapping === undefined) return undefined;
  const inputs = distinctVars(mapping);
  expect(inputs.length, `the mapping of ${name} reads exactly one containers input`).toBe(1);
  const input = inputs[0];
  if (input === undefined) return undefined;
  expect(
    blockOf(containers, 'variable', input),
    `infra/modules/containers declares variable "${input}"`,
  ).toBeDefined();
  const root = blockOf(moduleBlocks(''), 'module', 'containers');
  expect(root, 'the root declares module "containers"').toBeDefined();
  const rootExpression = assignments(root?.body ?? '').get(input);
  expect(rootExpression, `the root's module "containers" sets ${input}`).toBeDefined();
  if (rootExpression === undefined) return undefined;
  return { mapping, input, rootExpression };
}

/** The names of the VNET's inline subnets. */
function vnetSubnetNames(): string[] {
  const vnet = blockOf(moduleBlocks(NETWORK_DIR), 'resource', 'azurerm_virtual_network', 'this');
  expect(vnet, 'infra/modules/network declares azurerm_virtual_network.this').toBeDefined();
  return nestedBlocks(vnet?.body ?? '', 'subnet')
    .map((subnet) => /^\s*name\s*=\s*"([^"]+)"/m.exec(subnet.body)?.[1] ?? '')
    .filter((name) => name !== '');
}

/** A network output's value with its locals expanded. */
function networkOutput(name: string): string | undefined {
  const network = moduleBlocks(NETWORK_DIR);
  const output = blockOf(network, 'output', name);
  expect(output, `infra/modules/network declares output "${name}"`).toBeDefined();
  const value = assignments(output?.body ?? '').get('value');
  expect(value, `output "${name}" has a value`).toBeDefined();
  return value === undefined ? undefined : expandLocals(value, moduleLocals(network));
}

/** The subnets of the VNET a text names in a string. */
function subnetsNamedIn(text: string): string[] {
  const quoted = new Set([...text.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? ''));
  return vnetSubnetNames().filter((name) => quoted.has(name));
}

function tfvarsFiles(): { file: string; values: Record<string, unknown> }[] {
  return readdirSync(ENVIRONMENTS_DIR)
    .filter((file) => file.endsWith('.tfvars.json'))
    .map((file) => {
      const parsed = parseJson(readFileSync(join(ENVIRONMENTS_DIR, file), 'utf8'));
      return { file, values: isRecord(parsed) ? parsed : {} };
    });
}

// ---------------------------------------------------------------------------
// Scratch manifests for the checks of 6.3.
// ---------------------------------------------------------------------------

const SCRATCH_HOST_PLACEHOLDER = 'public_host_name';

/** The plain variables of a scratch API app that follows every rule, overridable (undefined removes). */
function scratchApiEnv(
  overrides: Record<string, string | undefined> = {},
): { name: string; value: string }[] {
  const host = placeholder(SCRATCH_HOST_PLACEHOLDER);
  const base: Record<string, string | undefined> = {
    OTEL_SERVICE_NAME: API_APP,
    NODE_ENV: 'production',
    EMAIL_PROVIDER: 'acs',
    TRUST_PROXY_HOPS: '2',
    TRUST_PROXY_CIDRS: placeholder('infrastructure_subnet_cidr'),
    MOUNT_IDENTITY_ROUTES: placeholder('mount_identity_routes'),
    BETTER_AUTH_URL: `https://${host}`,
    ALLOWED_ORIGINS: `https://${host}`,
    INVITATION_LINK_BASE_URL: `https://${host}`,
    PASSWORD_RESET_LINK_BASE_URL: `https://${host}`,
    CERBOS_ADDRESS: '127.0.0.1:3593',
    ...overrides,
  };
  return Object.entries(base).flatMap(([name, value]) =>
    value === undefined ? [] : [{ name, value }],
  );
}

/** The required list of the scratch: some plain, some secret. */
const SCRATCH_REQUIRED: readonly string[] = [
  'DATABASE_URL',
  'BETTER_AUTH_SECRETS',
  'CERBOS_ADDRESS',
  'ALLOWED_ORIGINS',
  'BETTER_AUTH_URL',
  'TRUST_PROXY_HOPS',
  'TRUST_PROXY_CIDRS',
  'EMAIL_PROVIDER',
];

function scratchApiManifest(
  envOverrides: Record<string, string | undefined> = {},
  apiSecrets: unknown = secrets('DATABASE_URL', 'BETTER_AUTH_SECRETS'),
): unknown {
  const base = scratchWorkloads() as Record<string, unknown>;
  return {
    jobs: base['jobs'],
    apps: {
      [API_APP]: { identity: 'api', env: scratchApiEnv(envOverrides), secrets: apiSecrets },
    },
  };
}

describe("infra/workloads.json: the API's configuration (046 task 6.3, design D3, D6; Q18, Q25)", () => {
  it('One public origin in every variable: BETTER_AUTH_URL, ALLOWED_ORIGINS and both link bases are plain variables of the API naming one same host-name placeholder and no other', () => {
    const api = apiApp();
    const host = hostPlaceholder(api);
    expect(host, 'ALLOWED_ORIGINS names exactly one placeholder, the host name').toBeDefined();
    for (const name of ORIGIN_VARIABLES) {
      const value = envValue(api, name);
      expect(value, `tayzu-api: ${name} is a plain variable in env`).toBeDefined();
      expect(placeholdersOf(value ?? ''), `tayzu-api: the placeholders of ${name}`).toEqual([
        host ?? '<the host-name placeholder>',
      ]);
      expect(
        names(api?.secrets ?? []),
        `tayzu-api: ${name} is not a Key Vault reference`,
      ).not.toContain(name);
    }
    expect(envValue(api, 'ALLOWED_ORIGINS'), 'ALLOWED_ORIGINS is exactly the one origin').toBe(
      `https://${placeholder(host ?? '<host>')}`,
    );
  });

  it('One public origin in every variable: with the host name resolved, the four variables share the https origin of that host name, whichever it is', () => {
    const api = apiApp();
    const host = hostPlaceholder(api);
    expect(host, 'ALLOWED_ORIGINS names exactly one placeholder, the host name').toBeDefined();
    for (const sample of [SAMPLE_HOST, OTHER_SAMPLE_HOST]) {
      for (const name of ORIGIN_VARIABLES) {
        const value = envValue(api, name) ?? '';
        const resolved = value.replace(PLACEHOLDER, (match, inner: string) =>
          inner === host ? sample : match,
        );
        let origin: string;
        try {
          origin = new URL(resolved.split(',')[0] ?? '').origin;
        } catch {
          origin = '';
        }
        expect(origin, `tayzu-api: the origin of ${name} for ${sample}`).toBe(`https://${sample}`);
        expect(
          /^https:\/\/\$\{[A-Za-z_]\w*\}(?:\/[^,\s]*)?$/.test(value),
          `tayzu-api: ${name} is https://<host name>, a path at most, and nothing else`,
        ).toBe(true);
      }
    }
  });

  it('One public origin in every variable: the host-name placeholder is resolved from the root variable public_host_name', () => {
    const host = hostPlaceholder(apiApp());
    expect(host, 'ALLOWED_ORIGINS names exactly one placeholder, the host name').toBeDefined();
    const source = apiPlaceholderSource(host ?? '<host>');
    expect(squash(source?.rootExpression ?? ''), `the root's value of the host-name input`).toBe(
      'var.public_host_name',
    );
    expect(IPV4_LITERAL.test(source?.mapping ?? ''), 'the mapping holds no literal address').toBe(
      false,
    );
    // The root variable is the one the edge's custom domain uses (design D3).
    expect(blockOf(moduleBlocks(''), 'variable', 'public_host_name')).toBeDefined();
  });

  it('The proxy trust matches the ingress: TRUST_PROXY_HOPS is 2 and TRUST_PROXY_CIDRS is exactly one placeholder, never a literal range', () => {
    const api = apiApp();
    expect(envValue(api, 'TRUST_PROXY_HOPS'), 'tayzu-api: TRUST_PROXY_HOPS').toBe('2');
    const cidrs = envValue(api, 'TRUST_PROXY_CIDRS');
    expect(cidrs, 'tayzu-api: TRUST_PROXY_CIDRS is a plain variable in env').toBeDefined();
    expect(
      solePlaceholder(cidrs),
      'tayzu-api: TRUST_PROXY_CIDRS is exactly one placeholder',
    ).toBeDefined();
    expect(IPV4_LITERAL.test(cidrs ?? ''), 'TRUST_PROXY_CIDRS holds no literal range').toBe(false);
  });

  it("The proxy trust matches the ingress: the range placeholder is resolved from the network module's output of the infrastructure subnet's range, read from the subnet resource, not a literal", () => {
    const cidrName = solePlaceholder(envValue(apiApp(), 'TRUST_PROXY_CIDRS'));
    expect(cidrName, 'tayzu-api: TRUST_PROXY_CIDRS is exactly one placeholder').toBeDefined();
    const source = apiPlaceholderSource(cidrName ?? '<cidr>');
    expect(
      IPV4_LITERAL.test(source?.mapping ?? ''),
      'the containers mapping holds no literal range',
    ).toBe(false);
    const output = /^module\.network\.([A-Za-z_][\w-]*)$/.exec(
      squash(source?.rootExpression ?? ''),
    )?.[1];
    expect(output, 'the root sets the range input from a network module output').toBeDefined();
    const value = networkOutput(output ?? '<output>') ?? '';
    expect(
      /address_prefix/.test(value),
      `output "${output ?? ''}" reads a subnet's address prefix`,
    ).toBe(true);
    expect(
      /\bazurerm_virtual_network\.this\b|\bazurerm_subnet\./.test(value),
      `output "${output ?? ''}" reads it from the network resource`,
    ).toBe(true);
    expect(IPV4_LITERAL.test(value), `output "${output ?? ''}" holds no literal range`).toBe(false);

    // The subnet is the one the environment runs in: the root's infrastructure_subnet_id.
    const root = blockOf(moduleBlocks(''), 'module', 'containers');
    const subnetIdOutput = /^module\.network\.([A-Za-z_][\w-]*)$/.exec(
      squash(assignments(root?.body ?? '').get('infrastructure_subnet_id') ?? ''),
    )?.[1];
    expect(subnetIdOutput, 'the environment takes its subnet from a network output').toBeDefined();
    const environmentSubnets = subnetsNamedIn(networkOutput(subnetIdOutput ?? '<output>') ?? '');
    expect(environmentSubnets, "the environment's infrastructure subnet").toEqual([
      'container-apps',
    ]);
    expect(subnetsNamedIn(value), `the subnets output "${output ?? ''}" reads`).toEqual(
      environmentSubnets,
    );
  });

  it('Retired variables and the test environment are never configured: no workload sets BETTER_AUTH_SECRET or ACS_CONNECTION_STRING, and neither the manifest, the IaC nor the Dockerfile names them', () => {
    for (const workload of manifestWorkloads()) {
      const received = [...names(workload.env), ...names(workload.secrets), ...workload.startEnv];
      for (const name of RETIRED) {
        expect(received, `${workload.name} does not receive ${name}`).not.toContain(name);
      }
      expect(
        workload.secrets.map((secret) => secret['keyVaultSecret']),
        `${workload.name} reads no Key Vault secret named after a retired variable`,
      ).not.toEqual(expect.arrayContaining(['better-auth-secret']));
      expect(
        workload.secrets.map((secret) => secret['keyVaultSecret']),
        `${workload.name} reads no Key Vault secret named after a retired variable`,
      ).not.toEqual(expect.arrayContaining(['acs-connection-string']));
    }
    const retiredPattern = /\b(?:BETTER_AUTH_SECRET|ACS_CONNECTION_STRING)\b/;
    expect(retiredPattern.test(readFileSync(WORKLOADS_PATH, 'utf8')), 'workloads.json').toBe(false);
    for (const { file, text } of infraTexts()) {
      expect(retiredPattern.test(text), `${file} names a retired variable`).toBe(false);
    }
    expect(retiredPattern.test(readFileSync(DOCKERFILE_PATH, 'utf8')), 'Dockerfile').toBe(false);
  });

  it('Retired variables and the test environment are never configured: NODE_ENV is production in the API, and no workload or the image sets it to anything else', () => {
    const api = apiApp();
    expect(envValue(api, 'NODE_ENV'), 'tayzu-api: NODE_ENV').toBe('production');
    for (const workload of manifestWorkloads()) {
      expect(names(workload.secrets), `${workload.name}: secrets`).not.toContain('NODE_ENV');
      expect(workload.startEnv, `${workload.name}: startEnv`).not.toContain('NODE_ENV');
      for (const entry of workload.env.filter((candidate) => candidate['name'] === 'NODE_ENV')) {
        expect(entry['value'], `${workload.name}: NODE_ENV`).toBe('production');
      }
    }
    const dockerfile = readFileSync(DOCKERFILE_PATH, 'utf8');
    for (const match of dockerfile.matchAll(/^\s*ENV\s+(.*)$/gim)) {
      const assignment = /\bNODE_ENV[= ]\s*"?([^"\s]*)/.exec(match[1] ?? '');
      if (assignment !== null) expect(assignment[1], 'Dockerfile: ENV NODE_ENV').toBe('production');
    }
  });

  it('Retired variables and the test environment are never configured: the email provider is named explicitly, EMAIL_PROVIDER=acs in the API and in every workload that sets it', () => {
    const api = apiApp();
    expect(envValue(api, 'EMAIL_PROVIDER'), 'tayzu-api: EMAIL_PROVIDER').toBe('acs');
    for (const workload of manifestWorkloads()) {
      for (const entry of workload.env.filter(
        (candidate) => candidate['name'] === 'EMAIL_PROVIDER',
      )) {
        expect(entry['value'], `${workload.name}: EMAIL_PROVIDER`).toBe('acs');
      }
    }
  });

  it('Retired variables and the test environment are never configured: the mount switch defaults to off, MOUNT_IDENTITY_ROUTES from a root bool variable defaulting to false that no environment file turns on', () => {
    const value = envValue(apiApp(), 'MOUNT_IDENTITY_ROUTES');
    expect(value, 'tayzu-api: MOUNT_IDENTITY_ROUTES is a plain variable in env').toBeDefined();
    const mountName = solePlaceholder(value);
    expect(
      mountName,
      'tayzu-api: MOUNT_IDENTITY_ROUTES is exactly one placeholder, never a literal',
    ).toBeDefined();
    const source = apiPlaceholderSource(mountName ?? '<mount>');
    const containersVariable = blockOf(
      moduleBlocks(CONTAINERS_DIR),
      'variable',
      source?.input ?? '<input>',
    );
    const containersAttributes = assignments(containersVariable?.body ?? '');
    expect(squash(containersAttributes.get('type') ?? ''), 'the containers input is a bool').toBe(
      'bool',
    );
    const containersDefault = containersAttributes.get('default');
    if (containersDefault !== undefined) {
      expect(squash(containersDefault), 'the containers input defaults to false').toBe('false');
    }
    const rootVariable = /^var\.([A-Za-z_][\w-]*)$/.exec(squash(source?.rootExpression ?? ''))?.[1];
    expect(rootVariable, 'the root sets the mount input from a root variable').toBeDefined();
    const declared = blockOf(moduleBlocks(''), 'variable', rootVariable ?? '<variable>');
    expect(declared, `the root declares variable "${rootVariable ?? ''}"`).toBeDefined();
    const attributes = assignments(declared?.body ?? '');
    expect(squash(attributes.get('type') ?? ''), `variable "${rootVariable ?? ''}" is a bool`).toBe(
      'bool',
    );
    expect(
      squash(attributes.get('default') ?? ''),
      `variable "${rootVariable ?? ''}" defaults to false`,
    ).toBe('false');
    const files = tfvarsFiles();
    expect(files.map((entry) => entry.file).sort()).toEqual([
      'production.tfvars.json',
      'sandbox.tfvars.json',
    ]);
    for (const { file, values } of files) {
      expect([undefined, false], `${file} leaves the mount switch off`).toContain(
        values[rootVariable ?? '<variable>'],
      );
    }
  });

  it('every variable loadConfig requires outside test, derived by probing loadConfig under NODE_ENV=production, is in the API env or secrets', async () => {
    const required = await requiredOutsideTest();
    // Not vacuous: the probe reaches the variables that only outside test are required.
    for (const name of [
      'DATABASE_URL',
      'BETTER_AUTH_URL',
      'INVITATION_LINK_BASE_URL',
      'PASSWORD_RESET_LINK_BASE_URL',
      'IDENTITY_TOKEN_HMAC_SECRET',
      'EMAIL_PROVIDER',
      'ACS_ENDPOINT',
      'EMAIL_SENDER_ADDRESS',
      'TRUST_PROXY_HOPS',
      'TRUST_PROXY_CIDRS',
    ]) {
      expect(required, 'the probe derives what loadConfig demands').toContain(name);
    }
    const api = apiApp();
    const received = new Set([...names(api?.env ?? []), ...names(api?.secrets ?? [])]);
    expect(
      required.filter((name) => !received.has(name)),
      'tayzu-api: required outside test but not received',
    ).toEqual([]);
  });

  it("the API's variables, their placeholders resolved, start loadConfig under NODE_ENV=production: one origin from the host name, two hops from the subnet range, acs and the mount switch off", async () => {
    const { loadConfig } = await import('./config.js');
    for (const sample of [SAMPLE_HOST, OTHER_SAMPLE_HOST]) {
      const environment = resolvedApiEnvironment(sample);
      expect(environment['NODE_ENV'], 'the API runs outside test').toBe('production');
      if (environment['NODE_ENV'] !== 'production') continue;
      let config: ReturnType<typeof loadConfig> | undefined;
      let refusal = '';
      try {
        config = loadConfig(environment);
      } catch (caught) {
        refusal = caught instanceof Error ? caught.message : String(caught);
      }
      expect(refusal, 'loadConfig accepts the resolved API configuration').toBe('');
      const origin = `https://${sample}`;
      expect(config?.allowedOrigins).toEqual([origin]);
      for (const url of [
        config?.betterAuthUrl,
        config?.invitationLinkBaseUrl,
        config?.passwordResetLinkBaseUrl,
      ]) {
        expect(url === undefined ? '' : new URL(url).origin).toBe(origin);
      }
      expect(config?.trustProxy).toEqual({ hops: 2, cidrs: [SAMPLE_CIDR] });
      expect(config?.emailProvider).toBe('acs');
      expect(config?.mountIdentityRoutes).toBe(false);
    }
  });

  it('the checks pass the real manifest, with the four origin variables and the two retired variables', async () => {
    const check = await loadCheck();
    expect(sorted(check.API_ORIGIN_VARIABLES)).toEqual(sorted(ORIGIN_VARIABLES));
    expect(sorted(check.RETIRED_VARIABLES)).toEqual(sorted(RETIRED));
    expect(check.checkApiConfiguration(readManifest(), await requiredOutsideTest())).toEqual([]);
    expect(check.checkRetiredVariables(readManifest())).toEqual([]);
  });

  it('a scratch API that follows every rule passes, whatever its host placeholder is called, with link bases that carry a path and required variables as references (the look-alikes)', async () => {
    const { checkApiConfiguration } = await loadCheck();
    expect(checkApiConfiguration(scratchApiManifest(), SCRATCH_REQUIRED)).toEqual([]);
    const edge = placeholder('edge_host_name');
    expect(
      checkApiConfiguration(
        scratchApiManifest({
          BETTER_AUTH_URL: `https://${edge}`,
          ALLOWED_ORIGINS: `https://${edge}`,
          INVITATION_LINK_BASE_URL: `https://${edge}/invitations`,
          PASSWORD_RESET_LINK_BASE_URL: `https://${edge}/reset`,
          TRUST_PROXY_CIDRS: placeholder('subnet_range'),
          MOUNT_IDENTITY_ROUTES: placeholder('identity_routes_mounted'),
        }),
        SCRATCH_REQUIRED,
      ),
    ).toEqual([]);
  });

  it('One public origin in every variable: a scratch API whose origin variable is a literal, another placeholder, http, a longer host, two origins, missing or a reference fails the check, naming the variable, never a value', async () => {
    const { checkApiConfiguration } = await loadCheck();
    const host = placeholder(SCRATCH_HOST_PLACEHOLDER);
    const cases: {
      variable: string;
      env?: Record<string, string | undefined>;
      secrets?: unknown;
    }[] = [
      {
        variable: 'BETTER_AUTH_URL',
        env: { BETTER_AUTH_URL: `https://${SCRATCH_VALUE}.example.test` },
      },
      {
        variable: 'INVITATION_LINK_BASE_URL',
        env: { INVITATION_LINK_BASE_URL: `https://${placeholder('other_host')}` },
      },
      {
        variable: 'PASSWORD_RESET_LINK_BASE_URL',
        env: { PASSWORD_RESET_LINK_BASE_URL: `http://${host}` },
      },
      {
        variable: 'BETTER_AUTH_URL',
        env: { BETTER_AUTH_URL: `https://${host}.${SCRATCH_VALUE}.test` },
      },
      {
        variable: 'BETTER_AUTH_URL',
        env: { BETTER_AUTH_URL: `https://${host}${placeholder('suffix')}` },
      },
      {
        variable: 'ALLOWED_ORIGINS',
        env: { ALLOWED_ORIGINS: `https://${host},https://${placeholder('other_host')}` },
      },
      { variable: 'ALLOWED_ORIGINS', env: { ALLOWED_ORIGINS: `https://${host}/v1` } },
      {
        variable: 'PASSWORD_RESET_LINK_BASE_URL',
        env: { PASSWORD_RESET_LINK_BASE_URL: undefined },
      },
      {
        variable: 'INVITATION_LINK_BASE_URL',
        env: { INVITATION_LINK_BASE_URL: undefined },
        secrets: secrets('DATABASE_URL', 'BETTER_AUTH_SECRETS', 'INVITATION_LINK_BASE_URL'),
      },
    ];
    for (const entry of cases) {
      const problems = checkApiConfiguration(
        scratchApiManifest(entry.env, entry.secrets),
        SCRATCH_REQUIRED.filter((name) => !ORIGIN_VARIABLES.includes(name)),
      );
      expectProblem(problems, API_APP, entry.variable);
      expectNoValue(problems);
    }
  });

  it('The proxy trust matches the ingress: a scratch API with another hop count, a literal or extra range, or none fails the check, naming the variable, never a value', async () => {
    const { checkApiConfiguration } = await loadCheck();
    const cidr = placeholder('infrastructure_subnet_cidr');
    const cases: { variable: string; env: Record<string, string | undefined> }[] = [
      { variable: 'TRUST_PROXY_HOPS', env: { TRUST_PROXY_HOPS: '1' } },
      { variable: 'TRUST_PROXY_HOPS', env: { TRUST_PROXY_HOPS: SCRATCH_VALUE } },
      { variable: 'TRUST_PROXY_HOPS', env: { TRUST_PROXY_HOPS: undefined } },
      { variable: 'TRUST_PROXY_CIDRS', env: { TRUST_PROXY_CIDRS: '10.20.0.0/23' } },
      { variable: 'TRUST_PROXY_CIDRS', env: { TRUST_PROXY_CIDRS: `10.0.0.0/8,${cidr}` } },
      {
        variable: 'TRUST_PROXY_CIDRS',
        env: { TRUST_PROXY_CIDRS: `${cidr},${placeholder('other_range')}` },
      },
      { variable: 'TRUST_PROXY_CIDRS', env: { TRUST_PROXY_CIDRS: undefined } },
    ];
    for (const entry of cases) {
      const problems = checkApiConfiguration(
        scratchApiManifest(entry.env),
        SCRATCH_REQUIRED.filter((name) => !name.startsWith('TRUST_PROXY_')),
      );
      expectProblem(problems, API_APP, entry.variable);
      expectNoValue(problems);
    }
  });

  it('a scratch API without NODE_ENV=production, EMAIL_PROVIDER=acs or the mount switch from a placeholder fails the check, naming the variable, never a value', async () => {
    const { checkApiConfiguration } = await loadCheck();
    const cases: { variable: string; env: Record<string, string | undefined> }[] = [
      { variable: 'NODE_ENV', env: { NODE_ENV: 'test' } },
      { variable: 'NODE_ENV', env: { NODE_ENV: SCRATCH_VALUE } },
      { variable: 'NODE_ENV', env: { NODE_ENV: '' } },
      { variable: 'NODE_ENV', env: { NODE_ENV: undefined } },
      { variable: 'EMAIL_PROVIDER', env: { EMAIL_PROVIDER: 'none' } },
      { variable: 'EMAIL_PROVIDER', env: { EMAIL_PROVIDER: undefined } },
      { variable: 'MOUNT_IDENTITY_ROUTES', env: { MOUNT_IDENTITY_ROUTES: 'false' } },
      { variable: 'MOUNT_IDENTITY_ROUTES', env: { MOUNT_IDENTITY_ROUTES: 'true' } },
      { variable: 'MOUNT_IDENTITY_ROUTES', env: { MOUNT_IDENTITY_ROUTES: undefined } },
      {
        variable: 'MOUNT_IDENTITY_ROUTES',
        env: { MOUNT_IDENTITY_ROUTES: `${placeholder('a')}${placeholder('b')}` },
      },
    ];
    for (const entry of cases) {
      const problems = checkApiConfiguration(
        scratchApiManifest(entry.env),
        SCRATCH_REQUIRED.filter((name) => name !== 'EMAIL_PROVIDER'),
      );
      expectProblem(problems, API_APP, entry.variable);
      expectNoValue(problems);
    }
    // In secrets instead of env, a fixed setting is still missing from env.
    const asReference = checkApiConfiguration(
      scratchApiManifest(
        { NODE_ENV: undefined },
        secrets('DATABASE_URL', 'BETTER_AUTH_SECRETS', 'NODE_ENV'),
      ),
      SCRATCH_REQUIRED,
    );
    expectProblem(asReference, API_APP, 'NODE_ENV');
  });

  it('a scratch API missing a variable loadConfig requires outside test fails the check, naming it; a manifest without the API app fails too', async () => {
    const { checkApiConfiguration } = await loadCheck();
    const missing = checkApiConfiguration(scratchApiManifest(), [
      ...SCRATCH_REQUIRED,
      SCRATCH_EXTRA,
    ]);
    expectProblem(missing, API_APP, SCRATCH_EXTRA);
    expect(missing.every((problem) => problem.includes(SCRATCH_EXTRA))).toBe(true);
    const noSecret = checkApiConfiguration(
      scratchApiManifest({}, secrets('BETTER_AUTH_SECRETS')),
      SCRATCH_REQUIRED,
    );
    expectProblem(noSecret, API_APP, 'DATABASE_URL');
    const full = scratchApiManifest() as Record<string, unknown>;
    expectProblem(checkApiConfiguration({ jobs: full['jobs'] }, SCRATCH_REQUIRED), API_APP);
    expectProblem(
      checkApiConfiguration({ jobs: full['jobs'], apps: {} }, SCRATCH_REQUIRED),
      API_APP,
    );
    expectProblem(
      checkApiConfiguration(
        { jobs: full['jobs'], apps: { [API_APP]: SCRATCH_VALUE } },
        SCRATCH_REQUIRED,
      ),
      API_APP,
    );
  });

  it('Retired variables and the test environment are never configured: a scratch job or app that sets a retired variable, in env, secrets or startEnv, or NODE_ENV other than production, fails the check, naming the workload and the variable, never a value', async () => {
    const { checkRetiredVariables } = await loadCheck();
    expect(
      checkRetiredVariables(scratchWorkloads()),
      'the look-alike: BETTER_AUTH_SECRETS passes',
    ).toEqual([]);
    expect(
      checkRetiredVariables(
        scratchWorkloads(
          {},
          { env: env('OTEL_SERVICE_NAME').concat({ name: 'NODE_ENV', value: 'production' }) },
        ),
      ),
      'the look-alike: NODE_ENV=production passes',
    ).toEqual([]);
    const cases: { where: string; variable: string; manifest: unknown }[] = [
      {
        where: SCRATCH_JOB,
        variable: 'BETTER_AUTH_SECRET',
        manifest: scratchWorkloads({ env: env('OTEL_SERVICE_NAME', 'BETTER_AUTH_SECRET') }),
      },
      {
        where: SCRATCH_APP,
        variable: 'ACS_CONNECTION_STRING',
        manifest: scratchWorkloads(
          {},
          { secrets: secrets('BETTER_AUTH_SECRETS', 'ACS_CONNECTION_STRING') },
        ),
      },
      {
        where: SCRATCH_JOB,
        variable: 'BETTER_AUTH_SECRET',
        manifest: scratchWorkloads({ startEnv: ['BETTER_AUTH_SECRET'] }),
      },
      {
        where: SCRATCH_APP,
        variable: 'ACS_CONNECTION_STRING',
        manifest: scratchWorkloads(
          {},
          { env: [...env('OTEL_SERVICE_NAME'), { name: 'ACS_CONNECTION_STRING', value: '' }] },
        ),
      },
      {
        where: SCRATCH_JOB,
        variable: 'NODE_ENV',
        manifest: scratchWorkloads({
          env: [...env('OTEL_SERVICE_NAME'), { name: 'NODE_ENV', value: 'test' }],
        }),
      },
      {
        where: SCRATCH_APP,
        variable: 'NODE_ENV',
        manifest: scratchWorkloads({}, { env: env('OTEL_SERVICE_NAME', 'NODE_ENV') }),
      },
      {
        where: SCRATCH_APP,
        variable: 'NODE_ENV',
        manifest: scratchWorkloads({}, { secrets: secrets('BETTER_AUTH_SECRETS', 'NODE_ENV') }),
      },
    ];
    for (const entry of cases) {
      const problems = checkRetiredVariables(entry.manifest);
      expectProblem(problems, entry.where, entry.variable);
      expectNoValue(problems);
    }
    const full = scratchWorkloads() as Record<string, unknown>;
    expect(checkRetiredVariables({ jobs: full['jobs'] }).length).toBeGreaterThan(0);
    expect(checkRetiredVariables({ apps: full['apps'] }).length).toBeGreaterThan(0);
  });
});
