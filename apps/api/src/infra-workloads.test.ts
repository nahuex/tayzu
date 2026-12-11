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
