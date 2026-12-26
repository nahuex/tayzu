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
import {
  SAMPLE_EMAIL,
  sampleTree,
  SAMPLE_ENVIRONMENTS,
} from './__fixtures__/email-infra-sample.js';
import {
  loadInfraTree,
  OPERATOR_GROUP,
  readCommunicationGrants,
  readEmailWiring,
  scenarios,
} from './__fixtures__/email-infra.js';
import { attribute, childBlocks, evaluate, loadModule } from './__fixtures__/hcl-eval.js';
import {
  API_GITHUB_PLAIN_VARIABLES,
  API_GITHUB_SECRETS,
  API_WORKFLOW_SECRETS,
  INTEGRATIONS_WORKER,
  type WorkerInfra,
  WORKERS,
  WORKFLOWS_WORKER,
} from './__fixtures__/workers-infra.js';
import { stageOf } from './__fixtures__/rollout-stages.js';
import {
  callbackKeyText,
  vaultPair,
} from '../../../packages/workflows/src/secrets/__fixtures__/keys.js';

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

/**
 * The jobs of D6's table, each with the file stem its package script runs, and the daily
 * orphan-marker check of D19 (task 10a.4, Q96).
 */
const D6_JOB_STEMS: Readonly<Record<string, string>> = {
  'tayzu-migrate': MIGRATION_STEM,
  'tayzu-backfill-user-blueprint': 'backfill-user-blueprint',
  'tayzu-reconcile-users': 'reconcile-users',
  'tayzu-cancel-org-deletion': 'cancel-org-deletion',
  'tayzu-purge': 'purge-job',
  'tayzu-purge-warning': 'purge-warning-job',
  'tayzu-rate-limit-prune': 'prune-rate-limit-job',
  'tayzu-orphan-marker-check': 'orphan-marker-check-job',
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

/** The apps of D6, with their D5 identities, and the two workers (`004` task 9.3, `006` task 10.4). */
const D6_APP_IDENTITIES: Readonly<Record<string, string>> = {
  'tayzu-api': 'api',
  'tayzu-otel-collector': 'otel-collector',
  ...Object.fromEntries(WORKERS.map(({ app, identity }) => [app, identity])),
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
  it('the manifest describes the API, the collector and the two worker apps beside the jobs, each with its own identity', () => {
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
 *     `default = false` (the containers variable is `bool` with no default or `false`), which each
 *     `environments/*.tfvars.json` sets to its declared stage (`049` D4, `rollout-stages.ts`).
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

/**
 * The retired variables (`config.ts`: `RETIRED_BETTER_AUTH_SECRET`, `RETIRED_ACS_VARIABLES`);
 * `050` D9 adds `ACS_ENDPOINT` to the check's retired list.
 */
const RETIRED: readonly string[] = ['BETTER_AUTH_SECRET', 'ACS_CONNECTION_STRING', 'ACS_ENDPOINT'];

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
  // 050 D3, D9: the provider is smtp, so the probe names it and loadConfig then demands the relay.
  EMAIL_PROVIDER: 'smtp',
  EMAIL_SENDER_ADDRESS: 'probe@example.test',
  EMAIL_RECIPIENT_DOMAIN_ALLOWLIST: 'example.test',
  SMTP_HOST: 'smtp.probe.example.test',
  SMTP_PORT: '587',
  SMTP_USERNAME: 'probe-smtp-username',
  SMTP_PASSWORD: 'probe-smtp-password',
  TRUST_PROXY_HOPS: '2',
  TRUST_PROXY_CIDRS: SAMPLE_CIDR,
  VISMA_CONNECT_CLIENT_ID: 'probe-client-id',
  VISMA_CONNECT_CLIENT_SECRET: 'probe-client-secret',
  // 006 D10, D11: made for this run.
  WORKFLOW_SECRETS_PUBLIC_KEY: vaultPair().publicKey,
  WORKFLOW_CALLBACK_KEY: callbackKeyText(),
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
 * The variables of GitHub are too, unless given: the IaC leaves them out while its switch is off.
 */
/** The email variables whose placeholder resolves to their probe value (050 D3). */
const RELAY_SAMPLE_VARIABLES: readonly string[] = [
  'SMTP_HOST',
  'SMTP_PORT',
  'EMAIL_SENDER_ADDRESS',
  'EMAIL_RECIPIENT_DOMAIN_ALLOWLIST',
];

function resolvedApiEnvironment(
  host: string,
  github: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const api = apiApp();
  const hostName = hostPlaceholder(api);
  const cidrName = solePlaceholder(envValue(api, 'TRUST_PROXY_CIDRS'));
  const mountName = solePlaceholder(envValue(api, 'MOUNT_IDENTITY_ROUTES'));
  const resetName = solePlaceholder(envValue(api, 'PASSWORD_RESET_MIN_RESPONSE_MS'));
  // 050 D3: the relay and sender placeholders resolve to values of their variable's shape.
  const shaped = new Map<string, string>();
  for (const variable of RELAY_SAMPLE_VARIABLES) {
    const found = solePlaceholder(envValue(api, variable));
    if (found !== undefined) shaped.set(found, probeValue(variable));
  }
  const sample = (name: string): string => {
    if (name === hostName) return host;
    if (name === cidrName) return SAMPLE_CIDR;
    if (name === mountName) return 'false';
    if (name === resetName) return '400';
    return shaped.get(name) ?? GENERIC_SAMPLE;
  };
  const resolved: Record<string, string> = {};
  for (const entry of api?.env ?? []) {
    const name = entry['name'];
    const value = entry['value'];
    if (typeof name !== 'string' || typeof value !== 'string' || name === 'WEB_DIST_DIR') continue;
    resolved[name] = value.replace(PLACEHOLDER, (_match, inner: string) => sample(inner));
  }
  for (const name of names(api?.secrets ?? [])) resolved[name] = probeValue(name);
  return {
    ...Object.fromEntries(Object.entries(resolved).filter(([name]) => !name.startsWith('GITHUB_'))),
    ...github,
  };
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
    EMAIL_PROVIDER: 'smtp',
    SMTP_HOST: placeholder('smtp_host'),
    SMTP_PORT: placeholder('smtp_port'),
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

  it('Retired variables and the test environment are never configured: no workload sets BETTER_AUTH_SECRET, ACS_CONNECTION_STRING or ACS_ENDPOINT, and neither the manifest, the IaC nor the Dockerfile names them', () => {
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
    // 050 D9: ACS_ENDPOINT leaves the manifest now; the IaC drops it with the ACS module (task 4.3).
    expect(/\bACS_ENDPOINT\b/.test(readFileSync(WORKLOADS_PATH, 'utf8')), 'workloads.json').toBe(
      false,
    );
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

  it('Retired variables and the test environment are never configured: the email provider is named explicitly, EMAIL_PROVIDER=smtp in the API and in every workload that sets it', () => {
    const api = apiApp();
    expect(envValue(api, 'EMAIL_PROVIDER'), 'tayzu-api: EMAIL_PROVIDER').toBe('smtp');
    for (const workload of manifestWorkloads()) {
      for (const entry of workload.env.filter(
        (candidate) => candidate['name'] === 'EMAIL_PROVIDER',
      )) {
        expect(entry['value'], `${workload.name}: EMAIL_PROVIDER`).toBe('smtp');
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
      expect(
        values[rootVariable ?? '<variable>'],
        `${file} sets the mount switch to its declared stage`,
      ).toBe(stageOf(file).mount_identity_routes);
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
      'SMTP_HOST',
      'SMTP_PORT',
      'SMTP_USERNAME',
      'SMTP_PASSWORD',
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

  it("the API's variables, their placeholders resolved, start loadConfig under NODE_ENV=production: one origin from the host name, two hops from the subnet range, smtp and the mount switch off", async () => {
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
      expect(config?.emailProvider).toBe('smtp');
      expect(config?.smtpHost).toBe(PROBE_VALUES['SMTP_HOST']);
      expect(config?.smtpPort).toBe(587);
      expect(config?.mountIdentityRoutes).toBe(false);
    }
  });

  it('the checks pass the real manifest, with the four origin variables and the three retired variables', async () => {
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

  it('a scratch API without NODE_ENV=production, EMAIL_PROVIDER=smtp, the relay host and port or the mount switch from a placeholder fails the check, naming the variable, never a value', async () => {
    const { checkApiConfiguration } = await loadCheck();
    const cases: { variable: string; env: Record<string, string | undefined> }[] = [
      { variable: 'NODE_ENV', env: { NODE_ENV: 'test' } },
      { variable: 'NODE_ENV', env: { NODE_ENV: SCRATCH_VALUE } },
      { variable: 'NODE_ENV', env: { NODE_ENV: '' } },
      { variable: 'NODE_ENV', env: { NODE_ENV: undefined } },
      { variable: 'EMAIL_PROVIDER', env: { EMAIL_PROVIDER: 'none' } },
      { variable: 'EMAIL_PROVIDER', env: { EMAIL_PROVIDER: 'acs' } },
      { variable: 'EMAIL_PROVIDER', env: { EMAIL_PROVIDER: undefined } },
      { variable: 'SMTP_HOST', env: { SMTP_HOST: 'smtp.example.test' } },
      { variable: 'SMTP_HOST', env: { SMTP_HOST: undefined } },
      { variable: 'SMTP_HOST', env: { SMTP_HOST: `${placeholder('a')}${placeholder('b')}` } },
      { variable: 'SMTP_PORT', env: { SMTP_PORT: '587' } },
      { variable: 'SMTP_PORT', env: { SMTP_PORT: undefined } },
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

// ---------------------------------------------------------------------------
// Task 6.5
// ---------------------------------------------------------------------------

/*
 * ## Task 6.5: the jobs' sidecars, triggers and schedules (design D1, D5, D6; N10)
 *
 * Requirement "Workloads run with the configuration their code declares"
 * (`specs/platform-deployment/spec.md`): "Only the backfill and reconcile jobs, and the API,
 * MUST run with an authorization-engine sidecar; the purge, reversal, warning, prune and
 * migration jobs MUST have none. The purge job MUST be provisioned disabled, the warning and
 * prune jobs MUST run daily, and the reversal, backfill, reconcile and migration jobs MUST start
 * only on demand. Only the migration job MUST receive the migration role's connection string."
 * Its scenario "Sidecars and schedules follow each job's design":
 *
 * - **WHEN** the job definitions of an environment are checked
 * - **THEN** only the backfill and reconcile jobs carry the authorization-engine sidecar, the
 *   purge job is disabled, the warning and prune jobs are scheduled daily, and the migration
 *   role's connection string is referenced by the migration job only
 *
 * D6's table: `tayzu-migrate` manual (pipeline), no sidecar; `tayzu-backfill-user-blueprint` and
 * `tayzu-reconcile-users` manual (maintenance), Cerbos sidecar; `tayzu-cancel-org-deletion`
 * manual (maintenance), no sidecar; `tayzu-purge` "schedule, **disabled** (H2)", no sidecar;
 * `tayzu-purge-warning` and `tayzu-rate-limit-prune` "daily schedule", no sidecar. "The job
 * names of the maintenance workflow (`identity-maintenance.yml:83-108`) are kept, and a test
 * cross-checks them. The purge job is provisioned with its schedule present but the job
 * disabled through a per-environment variable that `049` flips only after C5 and the first
 * warning run (`045` Q68, `048:848-853`)." D1: `infra/workloads.json` holds "every app and job:
 * command, plain variables, Key Vault secret names, schedule, sidecar, replica bounds", and D2:
 * "values the HCL derives from the JSON manifests (job containers, schedules, sidecars) are
 * asserted by the manifest tests instead" (Checkov expands neither a for_each over a decoded
 * file nor a dynamic block; `infra-containers.test.ts` holds the policies `TAYZU_APP_004` and
 * `TAYZU_APP_006` of this task).
 *
 * ### Contract (red phase)
 *
 * - **The manifest fields the design names** (D1: `schedule`, `sidecar`), on every job of
 *   `infra/workloads.json`:
 *   - `sidecar`: a JSON boolean on every job, `true` exactly for
 *     `tayzu-backfill-user-blueprint` and `tayzu-reconcile-users`. A job with the sidecar sets
 *     `CERBOS_ADDRESS` in `env` to the loopback gRPC listener of
 *     `config/cerbos.production.yaml` (`127.0.0.1:3593`, as the API, D7, Q50); a job without it
 *     receives no `CERBOS_ADDRESS`.
 *   - `schedule`: absent on the four jobs started on demand (`tayzu-migrate`,
 *     `tayzu-backfill-user-blueprint`, `tayzu-reconcile-users`, `tayzu-cancel-org-deletion`).
 *     On the three scheduled jobs it is an object with `cron` (a five-field cron expression)
 *     and, only on `tayzu-purge`, `enabled`, and no other key:
 *     - `tayzu-purge-warning` and `tayzu-rate-limit-prune`: `cron` is daily (`<minute> <hour> *
 *       * *`, one minute 0-59 and one hour 0-23) and there is no `enabled`: they always run
 *       (G10: the warning job is enabled before the purge job);
 *     - `tayzu-purge`: a five-field `cron` (the schedule is present, D6) and `enabled` exactly
 *       one `${placeholder}`, `${purge_job_enabled}` recommended, never a literal.
 *   A job runs on its schedule when it has one and its `enabled`, where present, resolves to
 *   `true`; otherwise it is started manually. Azure Container Apps jobs have no "disabled"
 *   switch, so a disabled schedule is a manual trigger that nobody starts: the purge job is not
 *   among the maintenance role's three jobs (D5) nor the workflow's.
 * - **The per-environment variable** (D6, N10 pattern of `workload_secrets_ready`): the purge
 *   job's `enabled` placeholder is resolved through the jobs' values map (the `local.<map>` the
 *   job resource resolves its `env` with, `local.job_values` today), which maps it exactly once
 *   from exactly one `containers` input; that input is a `bool` (default `false` if it has one),
 *   set by the root's `module "containers"` from a root variable that is a `bool` with
 *   `default = false`, and each environment file sets that variable, explicitly, to its declared
 *   stage (`049` D4, `rollout-stages.ts`).
 * - **The migration role's connection string**: `MIGRATION_DATABASE_URL` is in the `secrets` of
 *   `tayzu-migrate` and of no other job or app (in no `env`, `secrets` or `startEnv`), and the
 *   Key Vault secret that `tayzu-migrate` reads it from is referenced by no other workload.
 * - **The check**, a pure function added to `scripts/ci/workloads-check.ts`:
 *
 *   ```ts
 *   // D6's table: each job's trigger and whether it runs with the Cerbos sidecar.
 *   export interface JobDesign {
 *     readonly trigger: 'manual' | 'daily' | 'disabled';
 *     readonly sidecar: boolean;
 *   }
 *   export const JOB_DESIGN: Readonly<Record<string, JobDesign>>;
 *   // One line per problem, naming the job (or app) and the field or variable, never a value;
 *   // [] when the jobs of `manifest` (a parsed workloads.json) are exactly JOB_DESIGN's, with
 *   // their sidecar, schedule and switch as above, and only the migration job references the
 *   // migration role's secret.
 *   export function checkJobSchedules(manifest: unknown): string[];
 *   ```
 *
 *   A problem about the sidecar names `sidecar` (or `CERBOS_ADDRESS`); about the trigger names
 *   `schedule`, and about the switch also `enabled`; about the migration role's secret names the
 *   workload, the variable and the word `migration`. It reports: an unsafe manifest or one
 *   without a `jobs` object; a job of `JOB_DESIGN` missing or a job it does not name; a
 *   `sidecar` that is missing, not a boolean or not the design's; a sidecar job without the
 *   loopback `CERBOS_ADDRESS`, or `CERBOS_ADDRESS` on a job without the sidecar; a `schedule` on
 *   a manual job, a missing or malformed `schedule` (not an object, no five-field `cron`, an
 *   unknown key) on a scheduled one, a daily job whose `cron` is not daily or that has
 *   `enabled`, and a disabled job whose `enabled` is missing or not exactly one placeholder;
 *   `MIGRATION_DATABASE_URL` missing from `tayzu-migrate`'s `secrets` or received by another
 *   workload, and the migration Key Vault secret read by another workload under any variable.
 * - **The IaC** (`infra/`, every `azurerm_container_app_job`):
 *   - the trigger comes from the manifest: exactly one `dynamic "manual_trigger_config"` and
 *     one `dynamic "schedule_trigger_config"`, no static trigger block and no
 *     `event_trigger_config`; the `for_each` of each, with the module's locals expanded, reads
 *     the manifest's `schedule` and its `enabled` through `templatestring` and the jobs' values
 *     map; the schedule's `cron_expression` reads the entry's `cron` (policy `TAYZU_APP_004`
 *     checks the block shape in Checkov too);
 *   - the sidecar comes from the manifest: the template has one static `container` (the job)
 *     and one `dynamic "container"` whose `for_each`, locals expanded, reads `sidecar`, and
 *     whose content is named `cerbos`, has the same `image` expression as the API app's
 *     `cerbos` container and no `command` or `args` (so it binds loopback, Q50); the
 *     `ignore_changes` text rule of `infra-containers.test.ts` then requires its image path.
 * - **The maintenance workflow's job names are kept** (D6): the jobs that
 *   `.github/workflows/identity-maintenance.yml` starts (`az containerapp job start --name`)
 *   are exactly the three "manual (maintenance)" jobs of D6's table, each a manual job of the
 *   manifest.
 *
 * ### Why this fails right now
 *
 * No job of `infra/workloads.json` has `sidecar` or `schedule`; the root declares no purge
 * switch; `checkJobSchedules` and `JOB_DESIGN` are not exported (the cases of the check fail on
 * that missing export only); and the job resource has a static manual trigger and one container.
 */

/**
 * D6's table: the trigger of each job, who starts a manual one, and its Cerbos sidecar; and the
 * orphan-marker check of D19 (task 10a.4, Q96), a "daily ACA job" with "no database access" and
 * no sidecar.
 */
const D6_JOB_DESIGN: Readonly<
  Record<
    string,
    {
      readonly trigger: 'manual' | 'daily' | 'disabled';
      readonly startedBy?: 'pipeline' | 'maintenance';
      readonly sidecar: boolean;
    }
  >
> = {
  'tayzu-migrate': { trigger: 'manual', startedBy: 'pipeline', sidecar: false },
  'tayzu-backfill-user-blueprint': { trigger: 'manual', startedBy: 'maintenance', sidecar: true },
  'tayzu-reconcile-users': { trigger: 'manual', startedBy: 'maintenance', sidecar: true },
  'tayzu-cancel-org-deletion': { trigger: 'manual', startedBy: 'maintenance', sidecar: false },
  'tayzu-purge': { trigger: 'disabled', sidecar: false },
  'tayzu-purge-warning': { trigger: 'daily', sidecar: false },
  'tayzu-rate-limit-prune': { trigger: 'daily', sidecar: false },
  'tayzu-orphan-marker-check': { trigger: 'daily', sidecar: false },
};

const MIGRATION_JOB = 'tayzu-migrate';
const PURGE_JOB = 'tayzu-purge';
const WARNING_JOB = 'tayzu-purge-warning';
const PRUNE_JOB = 'tayzu-rate-limit-prune';
const ORPHAN_CHECK_JOB = 'tayzu-orphan-marker-check';
const BACKFILL_JOB = 'tayzu-backfill-user-blueprint';
const REVERSAL_JOB = 'tayzu-cancel-org-deletion';

const CERBOS_PRODUCTION_CONFIG_PATH = join(repoRoot, 'config', 'cerbos.production.yaml');
const MAINTENANCE_WORKFLOW_PATH = join(
  repoRoot,
  '.github',
  'workflows',
  'identity-maintenance.yml',
);

/** A daily cron: one minute and one hour, every day of every month. */
const DAILY_CRON = /^([0-5]?\d) ([01]?\d|2[0-3]) \* \* \*$/;
/** A five-field cron expression. */
const FIVE_FIELD_CRON = /^[0-9*,/-]+( [0-9*,/-]+){4}$/;

function jobNamesWith(predicate: (design: (typeof D6_JOB_DESIGN)[string]) => boolean): string[] {
  return sorted(
    Object.entries(D6_JOB_DESIGN)
      .filter(([, design]) => predicate(design))
      .map(([name]) => name),
  );
}

/** The jobs of the real manifest, as records keyed by job name. */
function manifestJobRecords(): Record<string, Record<string, unknown>> {
  const manifest = readManifest();
  const jobs = isRecord(manifest) ? manifest['jobs'] : undefined;
  expect(isRecord(jobs), 'infra/workloads.json has a jobs object keyed by job name').toBe(true);
  const result: Record<string, Record<string, unknown>> = {};
  for (const [name, job] of Object.entries(isRecord(jobs) ? jobs : {})) {
    result[name] = isRecord(job) ? job : {};
  }
  return result;
}

function scheduleOf(job: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const schedule = job?.['schedule'];
  return isRecord(schedule) ? schedule : undefined;
}

/** The plain `env` values of a job, by name. */
function jobEnvValues(job: Record<string, unknown> | undefined): Map<string, unknown[]> {
  const values = new Map<string, unknown[]>();
  const list = job?.['env'];
  for (const entry of Array.isArray(list) ? (list as unknown[]) : []) {
    if (!isRecord(entry) || typeof entry['name'] !== 'string') continue;
    values.set(entry['name'], [...(values.get(entry['name']) ?? []), entry['value']]);
  }
  return values;
}

/** The sidecar's loopback gRPC address, from `config/cerbos.production.yaml` (D7, Q50). */
function cerbosLoopbackAddress(): string {
  const config = readFileSync(CERBOS_PRODUCTION_CONFIG_PATH, 'utf8');
  const listen = /^\s*grpcListenAddr:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(config)?.[1];
  expect(listen, 'config/cerbos.production.yaml has a grpcListenAddr').toBeDefined();
  expect(listen ?? '', 'the sidecar binds its gRPC listener on loopback only (Q50)').toMatch(
    /^127\.0\.0\.1:\d+$/,
  );
  return listen ?? '';
}

/** The job names `identity-maintenance.yml` starts, one per `az containerapp job start`. */
function maintenanceStartedJobs(): string[] {
  const text = readFileSync(MAINTENANCE_WORKFLOW_PATH, 'utf8');
  const starts = [...text.matchAll(/\baz\s+containerapp\s+job\s+start\b/g)];
  expect(starts.length, 'the maintenance workflow starts Container Apps jobs').toBeGreaterThan(0);
  return starts.map((start) => {
    const rest = text.slice(start.index + start[0].length, start.index + start[0].length + 400);
    const name = /--name\s+["']?([A-Za-z0-9-]+)["']?/.exec(rest)?.[1];
    expect(name, 'every job start names its job with --name').toBeDefined();
    return name ?? '';
  });
}

/** A deep copy of the real manifest, as plain objects a case may change. */
function manifestCopy(): Record<string, Record<string, Record<string, unknown>>> {
  return JSON.parse(JSON.stringify(readManifest())) as Record<
    string,
    Record<string, Record<string, unknown>>
  >;
}

/** The real manifest with one job changed by `change`. */
function withJob(name: string, change: (job: Record<string, unknown>) => void): unknown {
  const copy = manifestCopy();
  const job = copy['jobs']?.[name];
  if (job === undefined) throw new Error(`the real manifest has no job ${name}`);
  change(job);
  return copy;
}

/** The real manifest with one field of one job set to `value`. */
function withJobField(name: string, field: string, value: unknown): unknown {
  return withJob(name, (job) => {
    job[field] = value;
  });
}

/** The directory of a `.tf` file under `infra/` (`''` for the root). */
function moduleDirOf(file: string): string {
  const slash = file.lastIndexOf('/');
  return slash === -1 ? '' : file.slice(0, slash);
}

/** The jobs' values map: `templatestring(env.value.value, local.<map>[each.key])` of a job. */
function jobValuesMap(job: HclBlock): string | undefined {
  return /templatestring\(\s*env\.value\.value\s*,\s*local\.(\w+)\[\s*each\.key\s*\]\s*\)/.exec(
    job.body,
  )?.[1];
}

function containerJobs(): HclBlock[] {
  return workloadResources().filter((block) => block.labels[0] === 'azurerm_container_app_job');
}

describe("infra/workloads.json: Sidecars and schedules follow each job's design (046 task 6.5, design D1, D5, D6; N10)", () => {
  it('the manifest holds exactly the seven jobs of D6 and the orphan-marker check of D19, each with a boolean sidecar', () => {
    const jobs = manifestJobRecords();
    expect(sorted(Object.keys(jobs))).toEqual(sorted(Object.keys(D6_JOB_DESIGN)));
    for (const [name, job] of Object.entries(jobs)) {
      expect(typeof job['sidecar'], `${name}: sidecar is a JSON boolean`).toBe('boolean');
    }
  });

  it('only the backfill and reconcile jobs carry the authorization-engine sidecar', () => {
    const jobs = manifestJobRecords();
    const withSidecar = sorted(
      Object.entries(jobs)
        .filter(([, job]) => job['sidecar'] === true)
        .map(([name]) => name),
    );
    expect(withSidecar).toEqual(jobNamesWith((design) => design.sidecar));
    expect(withSidecar).toEqual(sorted(['tayzu-backfill-user-blueprint', 'tayzu-reconcile-users']));
  });

  it("a job with the sidecar reaches it on loopback (CERBOS_ADDRESS is the sidecar's gRPC listener), and a job without it receives no CERBOS_ADDRESS", () => {
    const address = cerbosLoopbackAddress();
    const workloads = manifestWorkloads();
    for (const [name, design] of Object.entries(D6_JOB_DESIGN)) {
      const job = manifestJobRecords()[name];
      const values = jobEnvValues(job).get('CERBOS_ADDRESS');
      if (design.sidecar) {
        expect(
          values,
          `${name}: CERBOS_ADDRESS is set once, in env, to the loopback listener`,
        ).toEqual([address]);
      } else {
        const workload = workloads.find((entry) => entry.kind === 'job' && entry.name === name);
        const received = [
          ...names(workload?.env ?? []),
          ...names(workload?.secrets ?? []),
          ...(workload?.startEnv ?? []),
        ];
        expect(
          received,
          `${name} runs without the sidecar and receives no CERBOS_ADDRESS`,
        ).not.toContain('CERBOS_ADDRESS');
      }
    }
  });

  it('the four jobs started on demand (migration, backfill, reconcile, reversal) have no schedule', () => {
    const jobs = manifestJobRecords();
    const manual = jobNamesWith((design) => design.trigger === 'manual');
    expect(manual).toEqual(
      sorted([MIGRATION_JOB, BACKFILL_JOB, 'tayzu-reconcile-users', REVERSAL_JOB]),
    );
    for (const name of manual) {
      expect(
        jobs[name]?.['schedule'],
        `${name} starts only on demand: no schedule`,
      ).toBeUndefined();
    }
  });

  it('the warning and prune jobs and the orphan-marker check are scheduled daily, always on (no switch)', () => {
    const jobs = manifestJobRecords();
    const daily = jobNamesWith((design) => design.trigger === 'daily');
    expect(daily).toEqual(sorted([WARNING_JOB, PRUNE_JOB, ORPHAN_CHECK_JOB]));
    for (const name of daily) {
      const schedule = scheduleOf(jobs[name]);
      expect(schedule, `${name}: schedule is an object`).toBeDefined();
      expect(Object.keys(schedule ?? {}), `${name}: schedule has only cron`).toEqual(['cron']);
      expect(schedule?.['cron'], `${name}: the cron is daily, <minute> <hour> * * *`).toMatch(
        DAILY_CRON,
      );
    }
  });

  it('the purge job is disabled: its schedule is present, switched by exactly one placeholder, never a literal', () => {
    const schedule = scheduleOf(manifestJobRecords()[PURGE_JOB]);
    expect(schedule, `${PURGE_JOB}: schedule is present (D6)`).toBeDefined();
    expect(
      sorted(Object.keys(schedule ?? {})),
      `${PURGE_JOB}: schedule has cron and enabled`,
    ).toEqual(['cron', 'enabled']);
    expect(schedule?.['cron'], `${PURGE_JOB}: the cron is a five-field cron expression`).toMatch(
      FIVE_FIELD_CRON,
    );
    const enabled = schedule?.['enabled'];
    expect(typeof enabled, `${PURGE_JOB}: enabled is a string`).toBe('string');
    expect(
      solePlaceholder(typeof enabled === 'string' ? enabled : undefined),
      `${PURGE_JOB}: enabled is exactly one placeholder, never a literal`,
    ).toBeDefined();
  });

  it('the purge job is disabled: its switch is a root bool variable defaulting to false that every environment file sets to its declared stage, through the jobs values map and one containers input', () => {
    const enabled = scheduleOf(manifestJobRecords()[PURGE_JOB])?.['enabled'];
    const switchName = solePlaceholder(typeof enabled === 'string' ? enabled : undefined);
    expect(switchName, `${PURGE_JOB}: enabled is exactly one placeholder`).toBeDefined();

    const jobs = containerJobs();
    expect(jobs, 'infra/ declares one azurerm_container_app_job resource').toHaveLength(1);
    const job = jobs[0];
    const map = job === undefined ? undefined : jobValuesMap(job);
    expect(
      map,
      "the jobs' env values are resolved with templatestring(..., local.<map>[each.key])",
    ).toBeDefined();
    const containers = moduleBlocks(CONTAINERS_DIR);
    const reachable = expandLocals(`local.${map ?? '<map>'}`, moduleLocals(containers));
    const mappings = [
      ...reachable.matchAll(
        new RegExp(`^\\s*${switchName ?? '<switch>'}\\s*=(?![=>])\\s*(.*\\S)\\s*$`, 'gm'),
      ),
    ].map((match) => match[1] ?? '');
    expect(mappings.length, `local.${map ?? ''} maps the placeholder exactly once`).toBe(1);
    const inputs = distinctVars(mappings[0] ?? '');
    expect(inputs.length, 'the mapping reads exactly one containers input').toBe(1);
    const input = inputs[0] ?? '<input>';
    const containersVariable = blockOf(containers, 'variable', input);
    expect(
      containersVariable,
      `infra/modules/containers declares variable "${input}"`,
    ).toBeDefined();
    const containersAttributes = assignments(containersVariable?.body ?? '');
    expect(squash(containersAttributes.get('type') ?? ''), 'the containers input is a bool').toBe(
      'bool',
    );
    const containersDefault = containersAttributes.get('default');
    if (containersDefault !== undefined) {
      expect(squash(containersDefault), 'the containers input defaults to false').toBe('false');
    }

    const root = blockOf(moduleBlocks(''), 'module', 'containers');
    expect(root, 'the root declares module "containers"').toBeDefined();
    const rootExpression = assignments(root?.body ?? '').get(input);
    expect(rootExpression, `the root's module "containers" sets ${input}`).toBeDefined();
    const rootVariable = /^var\.([A-Za-z_][\w-]*)$/.exec(squash(rootExpression ?? ''))?.[1];
    expect(rootVariable, 'the root sets the switch from a root variable').toBeDefined();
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
      expect(
        values[rootVariable ?? '<variable>'],
        `${file} sets the purge switch, a per-environment variable, to its declared stage`,
      ).toBe(stageOf(file).purge_job_enabled);
    }
  });

  it("the migration role's connection string is referenced by the migration job only", () => {
    const workloads = manifestWorkloads();
    const migrate = workloads.find((entry) => entry.kind === 'job' && entry.name === MIGRATION_JOB);
    const references = (migrate?.secrets ?? []).filter(
      (entry) => entry['name'] === MIGRATION_VARIABLE,
    );
    expect(
      references,
      `${MIGRATION_JOB} reads ${MIGRATION_VARIABLE} as one Key Vault reference`,
    ).toHaveLength(1);
    const vaultSecret = references[0]?.['keyVaultSecret'];
    expect(
      typeof vaultSecret,
      `${MIGRATION_JOB}: ${MIGRATION_VARIABLE} names its Key Vault secret`,
    ).toBe('string');
    for (const workload of workloads) {
      if (workload.kind === 'job' && workload.name === MIGRATION_JOB) continue;
      const received = [...names(workload.env), ...names(workload.secrets), ...workload.startEnv];
      expect(received, `${workload.name} does not receive ${MIGRATION_VARIABLE}`).not.toContain(
        MIGRATION_VARIABLE,
      );
      expect(
        workload.secrets.map((entry) => entry['keyVaultSecret']),
        `${workload.name} reads the migration role's Key Vault secret under no variable`,
      ).not.toContain(vaultSecret);
    }
  });

  it("the maintenance workflow's job names are kept: it starts exactly the three manual (maintenance) jobs of D6, each a manual job of the manifest", () => {
    const started = sorted(maintenanceStartedJobs());
    expect(started).toEqual(jobNamesWith((design) => design.startedBy === 'maintenance'));
    const jobs = manifestJobRecords();
    for (const name of started) {
      expect(Object.keys(jobs), `the workflow starts ${name}, a job of the manifest`).toContain(
        name,
      );
      expect(jobs[name]?.['schedule'], `${name} is started on demand: no schedule`).toBeUndefined();
    }
  });

  it("the IaC takes each job's trigger from the manifest: a dynamic manual and a dynamic schedule trigger reading schedule and its switch, the cron from the entry, no static or event trigger", () => {
    const jobs = containerJobs();
    expect(jobs.length, 'infra/ declares an azurerm_container_app_job resource').toBeGreaterThan(0);
    for (const job of jobs) {
      const where = `${job.file}: azurerm_container_app_job.${job.labels[1] ?? ''}`;
      const locals = moduleLocals(moduleBlocks(moduleDirOf(job.file)));
      const map = jobValuesMap(job);
      expect(
        map,
        `${where} resolves its env with templatestring(..., local.<map>[each.key])`,
      ).toBeDefined();
      expect(
        nestedBlocks(job.body, 'event_trigger_config'),
        `${where} has no event trigger`,
      ).toEqual([]);
      for (const trigger of ['manual_trigger_config', 'schedule_trigger_config']) {
        const blocks = nestedBlocks(job.body, trigger);
        expect(
          blocks.map((block) => block.dynamic),
          `${where} has exactly one ${trigger}, a dynamic block`,
        ).toEqual([true]);
        const forEach = assignments(blocks[0]?.body ?? '').get('for_each') ?? '';
        const expanded = expandLocals(forEach, locals);
        expect(expanded, `${where}: the ${trigger} for_each reads the manifest's schedule`).toMatch(
          /\bschedule\b/,
        );
        expect(expanded, `${where}: the ${trigger} for_each reads the schedule's switch`).toMatch(
          /\benabled\b/,
        );
        expect(
          expanded,
          `${where}: the switch is resolved with templatestring and local.${map ?? '<map>'}`,
        ).toMatch(new RegExp(`templatestring\\([\\s\\S]*local\\.${map ?? '<map>'}\\b`));
      }
      const schedule = nestedBlocks(job.body, 'schedule_trigger_config')[0];
      const content = nestedBlocks(schedule?.body ?? '', 'content');
      expect(content, `${where}: the schedule trigger has one content block`).toHaveLength(1);
      const cron = assignments(content[0]?.body ?? '').get('cron_expression') ?? '';
      expect(cron, `${where}: the cron_expression reads the entry's cron, never a literal`).toMatch(
        /\bcron\b/,
      );
      expect(
        cron.trim().startsWith('"'),
        `${where}: the cron_expression is not a string literal`,
      ).toBe(false);
    }
  });

  it("the IaC adds the Cerbos sidecar to a job only from the manifest's sidecar: one static job container and one dynamic cerbos container, the API's sidecar image, no command or args", () => {
    const api = blockOf(moduleBlocks(CONTAINERS_DIR), 'resource', 'azurerm_container_app', 'api');
    expect(api, 'infra/modules/containers declares azurerm_container_app.api').toBeDefined();
    const apiSidecar = nestedBlocks(api?.body ?? '', 'container').find(
      (block) => !block.dynamic && assignments(block.body).get('name') === '"cerbos"',
    );
    const sidecarImage = squash(assignments(apiSidecar?.body ?? '').get('image') ?? '');
    expect(sidecarImage, "the API app's cerbos container has an image").not.toBe('');

    const jobs = containerJobs();
    expect(jobs.length, 'infra/ declares an azurerm_container_app_job resource').toBeGreaterThan(0);
    for (const job of jobs) {
      const where = `${job.file}: azurerm_container_app_job.${job.labels[1] ?? ''}`;
      const templates = nestedBlocks(job.body, 'template');
      expect(templates, `${where} has one template`).toHaveLength(1);
      const containers = nestedBlocks(templates[0]?.body ?? '', 'container');
      expect(
        containers.map((block) => block.dynamic),
        `${where}: one static container (the job), then one dynamic container (the sidecar)`,
      ).toEqual([false, true]);
      const sidecar = containers[1];
      const forEach = assignments(sidecar?.body ?? '').get('for_each') ?? '';
      expect(
        expandLocals(forEach, moduleLocals(moduleBlocks(moduleDirOf(job.file)))),
        `${where}: the sidecar's for_each reads the manifest's sidecar`,
      ).toMatch(/\bsidecar\b/);
      const content = nestedBlocks(sidecar?.body ?? '', 'content');
      expect(content, `${where}: the sidecar has one content block`).toHaveLength(1);
      const attributes = assignments(content[0]?.body ?? '');
      expect(attributes.get('name'), `${where}: the sidecar container is named cerbos`).toBe(
        '"cerbos"',
      );
      expect(
        squash(attributes.get('image') ?? ''),
        `${where}: the sidecar runs the API's sidecar image`,
      ).toBe(sidecarImage);
      expect(attributes.has('command'), `${where}: the sidecar keeps the image's command`).toBe(
        false,
      );
      expect(
        attributes.has('args'),
        `${where}: the sidecar keeps the image's arguments (loopback, Q50)`,
      ).toBe(false);
    }
  });

  it('the check exports the design table of D6 and passes the real manifest', async () => {
    const check = await loadCheck();
    const expected = Object.fromEntries(
      Object.entries(D6_JOB_DESIGN).map(([name, design]) => [
        name,
        { trigger: design.trigger, sidecar: design.sidecar },
      ]),
    );
    const design: unknown = check.JOB_DESIGN;
    expect(design, 'workloads-check exports JOB_DESIGN').toBeDefined();
    expect(JSON.parse(JSON.stringify(design ?? {})) as unknown).toEqual(expected);
    expect(check.checkJobSchedules(readManifest())).toEqual([]);
  });

  it('a manifest that breaks the sidecar rule fails the check, naming the job and sidecar or CERBOS_ADDRESS, never a value', async () => {
    const { checkJobSchedules } = await loadCheck();
    const cases: { job: string; part: string; manifest: unknown }[] = [
      { job: PURGE_JOB, part: 'sidecar', manifest: withJobField(PURGE_JOB, 'sidecar', true) },
      {
        job: BACKFILL_JOB,
        part: 'sidecar',
        manifest: withJobField(BACKFILL_JOB, 'sidecar', false),
      },
      {
        job: MIGRATION_JOB,
        part: 'sidecar',
        manifest: withJob(MIGRATION_JOB, (j) => {
          delete j['sidecar'];
        }),
      },
      {
        job: 'tayzu-reconcile-users',
        part: 'sidecar',
        manifest: withJobField('tayzu-reconcile-users', 'sidecar', SCRATCH_VALUE),
      },
      {
        job: BACKFILL_JOB,
        part: 'CERBOS_ADDRESS',
        manifest: withJob(BACKFILL_JOB, (j) => {
          j['env'] = (j['env'] as Record<string, unknown>[]).map((entry) =>
            entry['name'] === 'CERBOS_ADDRESS'
              ? { name: 'CERBOS_ADDRESS', value: `${SCRATCH_VALUE}:3593` }
              : entry,
          );
        }),
      },
      {
        job: BACKFILL_JOB,
        part: 'CERBOS_ADDRESS',
        manifest: withJob(BACKFILL_JOB, (j) => {
          j['env'] = (j['env'] as Record<string, unknown>[]).filter(
            (entry) => entry['name'] !== 'CERBOS_ADDRESS',
          );
        }),
      },
      {
        job: REVERSAL_JOB,
        part: 'CERBOS_ADDRESS',
        manifest: withJob(REVERSAL_JOB, (j) => {
          j['env'] = [
            ...(j['env'] as Record<string, unknown>[]),
            { name: 'CERBOS_ADDRESS', value: '127.0.0.1:3593' },
          ];
        }),
      },
    ];
    for (const entry of cases) {
      const problems = checkJobSchedules(entry.manifest);
      expectProblem(problems, entry.job, entry.part);
      expectNoValue(problems);
    }
  });

  it('a manifest that breaks a trigger rule fails the check, naming the job and schedule (and enabled for the switch), never a value', async () => {
    const { checkJobSchedules } = await loadCheck();
    const daily = { cron: '0 3 * * *' };
    const cases: { job: string; parts: string[]; manifest: unknown }[] = [
      // A manual job with a schedule.
      {
        job: REVERSAL_JOB,
        parts: ['schedule'],
        manifest: withJobField(REVERSAL_JOB, 'schedule', daily),
      },
      {
        job: MIGRATION_JOB,
        parts: ['schedule'],
        manifest: withJobField(MIGRATION_JOB, 'schedule', daily),
      },
      // A daily job without its schedule, or not daily.
      {
        job: WARNING_JOB,
        parts: ['schedule'],
        manifest: withJob(WARNING_JOB, (j) => {
          delete j['schedule'];
        }),
      },
      {
        job: PRUNE_JOB,
        parts: ['schedule'],
        manifest: withJobField(PRUNE_JOB, 'schedule', { cron: '0 * * * *' }),
      },
      {
        job: PRUNE_JOB,
        parts: ['schedule'],
        manifest: withJobField(PRUNE_JOB, 'schedule', { cron: '0 3 * * 1' }),
      },
      {
        job: WARNING_JOB,
        parts: ['schedule'],
        manifest: withJobField(WARNING_JOB, 'schedule', { cron: '0 0 3 * * *' }),
      },
      {
        job: WARNING_JOB,
        parts: ['schedule'],
        manifest: withJobField(WARNING_JOB, 'schedule', { cron: SCRATCH_VALUE }),
      },
      {
        job: WARNING_JOB,
        parts: ['schedule'],
        manifest: withJobField(WARNING_JOB, 'schedule', '0 3 * * *'),
      },
      {
        job: PRUNE_JOB,
        parts: ['schedule'],
        manifest: withJobField(PRUNE_JOB, 'schedule', { ...daily, timeZone: 'UTC' }),
      },
      // A daily job with a switch.
      {
        job: PRUNE_JOB,
        parts: ['schedule', 'enabled'],
        manifest: withJobField(PRUNE_JOB, 'schedule', {
          ...daily,
          enabled: placeholder('prune_on'),
        }),
      },
      // The purge job without its schedule, without its switch, or with a literal switch.
      {
        job: PURGE_JOB,
        parts: ['schedule'],
        manifest: withJob(PURGE_JOB, (j) => {
          delete j['schedule'];
        }),
      },
      {
        job: PURGE_JOB,
        parts: ['schedule', 'enabled'],
        manifest: withJobField(PURGE_JOB, 'schedule', daily),
      },
      {
        job: PURGE_JOB,
        parts: ['schedule', 'enabled'],
        manifest: withJobField(PURGE_JOB, 'schedule', { ...daily, enabled: 'false' }),
      },
      {
        job: PURGE_JOB,
        parts: ['schedule', 'enabled'],
        manifest: withJobField(PURGE_JOB, 'schedule', { ...daily, enabled: SCRATCH_VALUE }),
      },
      {
        job: PURGE_JOB,
        parts: ['schedule', 'enabled'],
        manifest: withJobField(PURGE_JOB, 'schedule', {
          ...daily,
          enabled: `${placeholder('purge_job_enabled')}${placeholder('other_switch')}`,
        }),
      },
      {
        job: PURGE_JOB,
        parts: ['schedule', 'enabled'],
        manifest: withJobField(PURGE_JOB, 'schedule', { ...daily, enabled: false }),
      },
      {
        job: PURGE_JOB,
        parts: ['schedule'],
        manifest: withJobField(PURGE_JOB, 'schedule', {
          cron: SCRATCH_VALUE,
          enabled: placeholder('purge_job_enabled'),
        }),
      },
    ];
    for (const entry of cases) {
      const problems = checkJobSchedules(entry.manifest);
      expectProblem(problems, entry.job, ...entry.parts);
      expectNoValue(problems);
    }
    // The look-alike: the purge job's switch may have any placeholder name, and the daily jobs
    // any minute and hour.
    expect(
      checkJobSchedules(
        withJobField(PURGE_JOB, 'schedule', {
          cron: '30 2 * * *',
          enabled: placeholder('purge_on'),
        }),
      ),
    ).toEqual([]);
    expect(checkJobSchedules(withJobField(PRUNE_JOB, 'schedule', { cron: '59 23 * * *' }))).toEqual(
      [],
    );
  });

  it("a manifest where another workload references the migration role's secret, or the migration job lacks it, fails the check, naming the workload, the variable and migration", async () => {
    const { checkJobSchedules } = await loadCheck();
    const migrationSecret = (): string => {
      const secrets = manifestCopy()['jobs']?.[MIGRATION_JOB]?.['secrets'];
      const entry = (Array.isArray(secrets) ? (secrets as Record<string, unknown>[]) : []).find(
        (candidate) => candidate['name'] === MIGRATION_VARIABLE,
      );
      return typeof entry?.['keyVaultSecret'] === 'string' ? entry['keyVaultSecret'] : '';
    };
    const cases: { where: string; variable: string; manifest: unknown }[] = [
      {
        where: BACKFILL_JOB,
        variable: MIGRATION_VARIABLE,
        manifest: withJob(BACKFILL_JOB, (j) => {
          j['secrets'] = [
            ...(j['secrets'] as Record<string, unknown>[]),
            { name: MIGRATION_VARIABLE, keyVaultSecret: migrationSecret() },
          ];
        }),
      },
      {
        where: BACKFILL_JOB,
        variable: 'DATABASE_URL',
        manifest: withJob(BACKFILL_JOB, (j) => {
          j['secrets'] = (j['secrets'] as Record<string, unknown>[]).map((entry) =>
            entry['name'] === 'DATABASE_URL'
              ? { name: 'DATABASE_URL', keyVaultSecret: migrationSecret() }
              : entry,
          );
        }),
      },
      {
        where: PURGE_JOB,
        variable: MIGRATION_VARIABLE,
        manifest: withJob(PURGE_JOB, (j) => {
          j['startEnv'] = [MIGRATION_VARIABLE];
        }),
      },
      {
        where: MIGRATION_JOB,
        variable: MIGRATION_VARIABLE,
        manifest: withJob(MIGRATION_JOB, (j) => {
          j['secrets'] = [];
        }),
      },
    ];
    const toApi = manifestCopy();
    const api = toApi['apps']?.[API_APP];
    if (api === undefined) throw new Error(`the real manifest has no app ${API_APP}`);
    api['secrets'] = [
      ...(api['secrets'] as Record<string, unknown>[]),
      { name: MIGRATION_VARIABLE, keyVaultSecret: migrationSecret() },
    ];
    cases.push({ where: API_APP, variable: MIGRATION_VARIABLE, manifest: toApi });
    for (const entry of cases) {
      const problems = checkJobSchedules(entry.manifest);
      expectProblem(problems, entry.where, entry.variable, 'migration');
      expectNoValue(problems);
    }
  });

  it('a manifest without a job of D6, with a job D6 does not name, without jobs, or with an unsafe key fails the check', async () => {
    const { checkJobSchedules } = await loadCheck();
    const missing = manifestCopy();
    delete missing['jobs']?.[PURGE_JOB];
    expectProblem(checkJobSchedules(missing), PURGE_JOB);

    const extra = manifestCopy();
    const jobs = extra['jobs'];
    if (jobs === undefined) throw new Error('the real manifest has no jobs');
    jobs[SCRATCH_JOB] = { ...(jobs[REVERSAL_JOB] ?? {}) };
    expectProblem(checkJobSchedules(extra), SCRATCH_JOB);

    expect(checkJobSchedules({ apps: manifestCopy()['apps'] }).length).toBeGreaterThan(0);
    const unsafe = JSON.parse(
      `{"jobs":{"${MIGRATION_JOB}":{"sidecar":false,"__proto__":{"sidecar":true}}}}`,
    ) as unknown;
    expect(checkJobSchedules(unsafe).length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Task 6.6
// ---------------------------------------------------------------------------

/*
 * ## Task 6.6: the collector app (design D6, D8; Q26, Q44, Q65, Q67, Q68)
 *
 * Task 6.6 Verify: "`infra-workloads.test.ts` covers the configuration of group 3 carried in the
 * image, the ingestion connection string as a Key Vault reference read by the collector's
 * identity, and every other workload's OTLP endpoint pointing at the collector" (the app's shape,
 * policy `TAYZU_APP_005`, is `infra-containers.test.ts`).
 *
 * Requirement "Telemetry is shaped before it leaves the platform"
 * (`specs/platform-deployment/spec.md`): "All telemetry MUST pass through the platform's collector
 * before it reaches Azure Monitor. [...] Its configuration MUST be versioned, MUST queue exports
 * explicitly in persistent storage, and MUST run from a collector image pinned by digest."
 * Requirement "No secret value is part of the IaC": every Secret-class variable "MUST reach a
 * workload only as a reference to a Key Vault secret, read through the workload's own identity,
 * with no exception, including [...] the telemetry ingestion connection string". D6: "every app
 * and job sets `OTEL_EXPORTER_OTLP_ENDPOINT` to it". D8: "`config/otel-collector/config.yaml` for
 * the contrib collector pinned by digest", "the `file_storage` extension on a volume of the
 * collector app (Q44 as amended by Q56)", and "the collector app reads it as a Key Vault reference
 * through its own identity". The group 3 tests (`otel-collector.int.test.ts`,
 * `otel-collector-config.test.ts`) run `config/otel-collector/config.yaml` on the image of the
 * `otel-collector` stage of `scripts/ci/Dockerfile.images`.
 *
 * ### Contract (red phase)
 *
 * - **The configuration of group 3 carried in the image.** The stock contrib image runs its own
 *   default configuration (`/etc/otelcol-contrib/config.yaml`, none of D8's rules), so the
 *   collector app runs an image built from `config/otel-collector/Dockerfile`, as the Cerbos
 *   sidecar's is from `config/cerbos/Dockerfile` (D7):
 *   - exactly one `FROM`, the image the group 3 tests run: the `otel-collector` stage of
 *     `scripts/ci/Dockerfile.images`, by tag and digest;
 *   - a `COPY` of the production file (`config/otel-collector/config.yaml`, or `config.yaml`
 *     with that directory as the build context) to the one file the image's command loads with
 *     `--config`: with no `CMD` and no `ENTRYPOINT`, the base image's own
 *     `--config /etc/otelcol-contrib/config.yaml` (its `Config.Cmd`, read from the pinned
 *     image); otherwise a JSON-form `CMD` with exactly one `--config=<path>` (or `--config
 *     <path>`), a file path, never `env:`, `yaml:` or a URL; an `ENTRYPOINT`, when set, is
 *     exactly `["/otelcol-contrib"]`;
 *   - no test overlay or fixture copied in.
 *   (`.github/dependabot.yml` then covers `/config/otel-collector`: `dependabot-config.test.ts`
 *   requires it for every pinned `FROM`; task 3.1 and ADR-0030 name this move.)
 * - **The app runs the image's configuration.** `azurerm_container_app` named
 *   `tayzu-otel-collector`: one static `container` and no init container; its `image` is a
 *   containers-module variable (`var.<name>`, declared, pipeline-owned like `var.api_image`),
 *   never a literal image; no `command` and no `args` (so nothing replaces or adds a `--config`);
 *   no `volume_mounts` over the configuration file or a directory holding it.
 * - **The queue's storage is a volume of the app** (D8, Q44, Q56): the container has a
 *   `volume_mounts` whose `path` is the configuration's `extensions.file_storage.directory` (or
 *   a parent of it), naming a `volume` block of the app's template. The storage type is left
 *   open (D8 says "a volume").
 * - **The app receives every variable the configuration reads**: each `${env:NAME}` of the
 *   production file is in the `tayzu-otel-collector` entry's `env` or `secrets` of
 *   `infra/workloads.json`; and the ingress's `target_port` is the port of the configuration's
 *   OTLP/HTTP receiver (`receivers.otlp.protocols.http.endpoint`).
 * - **The ingestion connection string is a Key Vault reference read by the collector's
 *   identity**: the manifest entry holds it in `secrets` (6.2) under an identity no other workload
 *   has; in `infra/modules/containers`, one local is the manifest's `apps["tayzu-otel-collector"]`
 *   entry, and the collector app's `identity_ids` reads that local's `identity`, its
 *   `dynamic "secret"` and its `secret_name` env iterate that local's `secrets`, and the secret
 *   block's `identity` is the `identity_ids` entry.
 * - **Every other workload's OTLP endpoint is the collector**: every job and every app but the
 *   collector sets `OTEL_EXPORTER_OTLP_ENDPOINT` once, in `env`, as one same sole placeholder;
 *   no workload sets a per-signal `OTEL_EXPORTER_OTLP_{TRACES,METRICS,LOGS}_ENDPOINT`; and the
 *   values maps the API app and the jobs resolve with map that placeholder exactly once to
 *   `https://` and the collector app's ingress FQDN
 *   (`azurerm_container_app.otel_collector[0].ingress[0].fqdn`), with no literal address.
 *
 * ### Why this fails right now
 *
 * `config/otel-collector/Dockerfile` does not exist; the collector app runs the stock contrib
 * image as a literal (`image = "otel/opentelemetry-collector-contrib:...@sha256:..."`), so it runs
 * the image's default configuration; and it has no volume for `file_storage`. The variable,
 * port, Key Vault reference and OTLP endpoint cases already hold (they cover 6.2 and 6.3's work
 * for the collector).
 */

const COLLECTOR_APP = 'tayzu-otel-collector';
const COLLECTOR_DOCKERFILE_PATH = join(repoRoot, 'config', 'otel-collector', 'Dockerfile');
const COLLECTOR_DOCKERFILE = 'config/otel-collector/Dockerfile';
const CI_IMAGES_PATH = join(repoRoot, 'scripts', 'ci', 'Dockerfile.images');
/** The pinned contrib image's `Config.Entrypoint` (`docker image inspect`, 0.165.0). */
const CONTRIB_ENTRYPOINT = '/otelcol-contrib';
/** The pinned contrib image's `Config.Cmd`: `["--config", "/etc/otelcol-contrib/config.yaml"]`. */
const CONTRIB_DEFAULT_ARGS: readonly string[] = ['--config', '/etc/otelcol-contrib/config.yaml'];
/** The production file as a build source: from the repository root or from its own directory. */
const CONFIG_SOURCES: ReadonlySet<string> = new Set([
  'config/otel-collector/config.yaml',
  './config/otel-collector/config.yaml',
  'config.yaml',
  './config.yaml',
]);
const OTLP_ENDPOINT_VARIABLE = 'OTEL_EXPORTER_OTLP_ENDPOINT';
const PER_SIGNAL_ENDPOINTS: readonly string[] = [
  'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT',
  'OTEL_EXPORTER_OTLP_METRICS_ENDPOINT',
  'OTEL_EXPORTER_OTLP_LOGS_ENDPOINT',
];
/** `https://` and the collector app's ingress FQDN, as an HCL template. */
const COLLECTOR_ENDPOINT_TEMPLATE =
  /"https:\/\/\$\{azurerm_container_app\.otel_collector(?:\[0\])?\.ingress\[0\]\.fqdn\}"/;

/** The image of the `otel-collector` stage of `scripts/ci/Dockerfile.images`, the group 3 image. */
function groupThreeCollectorImage(): string {
  const stages = readFileSync(CI_IMAGES_PATH, 'utf8')
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((words) => words[0] === 'FROM' && words[2] === 'AS' && words[3] === 'otel-collector');
  expect(stages, 'scripts/ci/Dockerfile.images has one otel-collector stage').toHaveLength(1);
  const image = stages[0]?.[1] ?? '';
  expect(image, 'the otel-collector stage is pinned by tag and digest').toMatch(
    /^[^\s@]+:[^\s@]+@sha256:[0-9a-f]{64}$/,
  );
  return image;
}

interface DockerInstruction {
  readonly keyword: string;
  readonly args: string;
}

/** A Dockerfile's instructions: comments dropped, continuation lines joined. */
function dockerInstructions(text: string): DockerInstruction[] {
  const logical: string[] = [];
  let current = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (current === '' && (line === '' || line.startsWith('#'))) continue;
    if (line.endsWith('\\')) {
      current += `${line.slice(0, -1)} `;
      continue;
    }
    logical.push(current + line);
    current = '';
  }
  if (current !== '') logical.push(current);
  return logical.map((line) => {
    const match = /^(\S+)\s*(.*)$/.exec(line);
    return { keyword: (match?.[1] ?? '').toUpperCase(), args: (match?.[2] ?? '').trim() };
  });
}

/** The words of an exec-form (`["a", "b"]`) instruction, or undefined for the shell form. */
function execForm(args: string): string[] | undefined {
  if (!args.startsWith('[')) return undefined;
  try {
    const parsed = JSON.parse(args) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const words: string[] = [];
    for (const word of parsed as unknown[]) {
      if (typeof word !== 'string') return undefined;
      words.push(word);
    }
    return words;
  } catch {
    return undefined;
  }
}

/** The sources and destination of a `COPY`, its `--flag` options dropped. */
function copyOperands(args: string): { sources: string[]; destination: string } | undefined {
  const words = execForm(args) ?? args.split(/\s+/).filter((word) => !word.startsWith('--'));
  const operands = words.filter((word) => !word.startsWith('--'));
  const destination = operands.at(-1);
  if (operands.length < 2 || destination === undefined) return undefined;
  return { sources: operands.slice(0, -1), destination };
}

/** The values of every `--config=<v>` and `--config <v>` in a command line. */
function configFlags(words: readonly string[]): string[] {
  const values: string[] = [];
  words.forEach((word, index) => {
    if (word.startsWith('--config=')) values.push(word.slice('--config='.length));
    else if (word === '--config') values.push(words[index + 1] ?? '');
  });
  return values;
}

/** The file the image's command loads with `--config`, per the contract above. */
function imageConfigPaths(instructions: readonly DockerInstruction[]): string[] {
  const entrypoints = instructions.filter((instruction) => instruction.keyword === 'ENTRYPOINT');
  const commands = instructions.filter((instruction) => instruction.keyword === 'CMD');
  const entrypoint = entrypoints.at(-1);
  const command = commands.at(-1);
  if (entrypoint !== undefined) {
    expect(
      execForm(entrypoint.args),
      `${COLLECTOR_DOCKERFILE}: an ENTRYPOINT is exactly ["${CONTRIB_ENTRYPOINT}"]`,
    ).toEqual([CONTRIB_ENTRYPOINT]);
  }
  if (command === undefined) {
    // A Dockerfile ENTRYPOINT clears the base image's CMD; with neither, the base's applies.
    return entrypoint === undefined ? configFlags(CONTRIB_DEFAULT_ARGS) : [];
  }
  const words = execForm(command.args);
  expect(words, `${COLLECTOR_DOCKERFILE}: CMD is in exec (JSON) form`).toBeDefined();
  return configFlags(words ?? []);
}

/** The production file, read with the YAML subset reader (its header requires block style). */
async function productionCollectorConfig(): Promise<{
  readonly fileStorageDirectory: string;
  readonly otlpHttpEndpoint: string;
  readonly envReferences: string[];
}> {
  const { child, parseYaml, textOf } = await import('./__fixtures__/workflow-yaml.js');
  const text = readFileSync(COLLECTOR_CONFIG_PATH, 'utf8');
  const root = parseYaml(text);
  const envReferences = sorted(
    [...text.matchAll(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}/g)].map((m) => m[1] ?? ''),
  );
  return {
    fileStorageDirectory: textOf(
      child(child(child(root, 'extensions'), 'file_storage'), 'directory'),
    ),
    otlpHttpEndpoint: textOf(
      child(child(child(child(child(root, 'receivers'), 'otlp'), 'protocols'), 'http'), 'endpoint'),
    ),
    envReferences,
  };
}

/** The collector app's resource block in the containers module, found by its name. */
function collectorResource(): HclBlock | undefined {
  const found = moduleBlocks(CONTAINERS_DIR).filter(
    (block) =>
      block.kind === 'resource' &&
      block.labels[0] === 'azurerm_container_app' &&
      assignments(block.body).get('name') === `"${COLLECTOR_APP}"`,
  );
  expect(
    found.map((block) => block.labels[1]),
    `infra/modules/containers declares one azurerm_container_app named "${COLLECTOR_APP}"`,
  ).toHaveLength(1);
  return found[0];
}

/** The collector app's containers (static and dynamic) and its template body. */
function collectorTemplate(): {
  template: string;
  containers: { dynamic: boolean; body: string }[];
} {
  const collector = collectorResource();
  const templates = nestedBlocks(collector?.body ?? '', 'template');
  expect(templates, `${COLLECTOR_APP} has one template`).toHaveLength(1);
  const template = templates[0]?.body ?? '';
  return { template, containers: nestedBlocks(template, 'container') };
}

/** Whether `path` is `mount` or lies under it. */
function isUnder(path: string, mount: string): boolean {
  const base = mount.replace(/\/+$/, '');
  return path === base || path.startsWith(`${base}/`);
}

/** The local of the containers module bound to the manifest's collector entry. */
function collectorManifestLocal(): string | undefined {
  const bound = [...moduleLocals(moduleBlocks(CONTAINERS_DIR))]
    .filter(([, expression]) =>
      new RegExp(`\\.apps\\s*\\[\\s*"${COLLECTOR_APP}"\\s*\\]\\s*$`).test(expression.trim()),
    )
    .map(([name]) => name);
  expect(
    bound,
    `one local of infra/modules/containers is the manifest's apps["${COLLECTOR_APP}"] entry`,
  ).toHaveLength(1);
  return bound[0];
}

/** The resolution map `templatestring(env.value.value, local.<map>...)` of a workload resource. */
function valuesMapOf(resource: HclBlock): string | undefined {
  return /templatestring\(\s*env\.value\.value\s*,\s*local\.(\w+)/.exec(resource.body)?.[1];
}

describe('infra/workloads.json: the collector app runs the configuration of group 3, reads its ingestion string as a Key Vault reference and receives every OTLP endpoint (046 task 6.6, design D6, D8; Q26, Q44, Q67)', () => {
  it(`the configuration of group 3 is carried in the image: ${COLLECTOR_DOCKERFILE} is FROM the image the group 3 tests run, pinned by tag and digest`, () => {
    expect(
      existsSync(COLLECTOR_DOCKERFILE_PATH),
      `${COLLECTOR_DOCKERFILE} builds the collector image with the production configuration`,
    ).toBe(true);
    const instructions = existsSync(COLLECTOR_DOCKERFILE_PATH)
      ? dockerInstructions(readFileSync(COLLECTOR_DOCKERFILE_PATH, 'utf8'))
      : [];
    const froms = instructions.filter((instruction) => instruction.keyword === 'FROM');
    expect(
      froms.map((instruction) => instruction.args),
      `${COLLECTOR_DOCKERFILE} has exactly one FROM, the otel-collector stage of scripts/ci/Dockerfile.images`,
    ).toEqual([groupThreeCollectorImage()]);
  });

  it(`the configuration of group 3 is carried in the image: ${COLLECTOR_DOCKERFILE} copies config/otel-collector/config.yaml to the one file the image's command loads, and no test overlay`, () => {
    expect(existsSync(COLLECTOR_DOCKERFILE_PATH), `${COLLECTOR_DOCKERFILE} exists`).toBe(true);
    const instructions = existsSync(COLLECTOR_DOCKERFILE_PATH)
      ? dockerInstructions(readFileSync(COLLECTOR_DOCKERFILE_PATH, 'utf8'))
      : [];
    const copies = instructions
      .filter((instruction) => instruction.keyword === 'COPY' || instruction.keyword === 'ADD')
      .map((instruction) => ({
        keyword: instruction.keyword,
        operands: copyOperands(instruction.args),
      }));
    for (const copy of copies) {
      expect(
        copy.operands,
        `${COLLECTOR_DOCKERFILE}: a ${copy.keyword} has a source and a destination`,
      ).toBeDefined();
      for (const source of copy.operands?.sources ?? []) {
        expect(
          /overlay|__fixtures__|\.test\./.test(source),
          `${COLLECTOR_DOCKERFILE} copies no test overlay or fixture (${source})`,
        ).toBe(false);
      }
    }
    const configCopies = copies.filter(
      (copy) =>
        copy.keyword === 'COPY' &&
        copy.operands?.sources.length === 1 &&
        CONFIG_SOURCES.has(copy.operands.sources[0] ?? ''),
    );
    expect(configCopies, `${COLLECTOR_DOCKERFILE} copies the production file once`).toHaveLength(1);
    const destination = configCopies[0]?.operands?.destination ?? '';
    const copiedTo = destination.endsWith('/') ? `${destination}config.yaml` : destination;

    const loaded = imageConfigPaths(instructions);
    expect(loaded, "the image's command loads exactly one --config").toHaveLength(1);
    expect(loaded[0] ?? '', 'the --config is a file path, not env:, yaml: or a URL').toMatch(/^\//);
    expect(loaded[0], "the image's command loads the copied production file").toBe(copiedTo);
  });

  it(`the collector app runs the image's configuration: one container whose image is a pipeline-owned variable, never the stock image, with no command, no args and no volume over the configuration`, () => {
    const { template, containers } = collectorTemplate();
    expect(
      containers.map((block) => block.dynamic),
      `${COLLECTOR_APP}: exactly one static container`,
    ).toEqual([false]);
    expect(nestedBlocks(template, 'init_container'), `${COLLECTOR_APP}: no init container`).toEqual(
      [],
    );
    const container = assignments(containers[0]?.body ?? '');
    const image = squash(container.get('image') ?? '');
    const variable = /^var\.([A-Za-z_][\w-]*)$/.exec(image)?.[1];
    expect(
      variable,
      `${COLLECTOR_APP}: the image is a containers-module variable the release sets by digest, ` +
        'not a literal (the stock contrib image runs its own default configuration)',
    ).toBeDefined();
    expect(
      blockOf(moduleBlocks(CONTAINERS_DIR), 'variable', variable ?? '<none>'),
      `infra/modules/containers declares variable "${variable ?? ''}"`,
    ).toBeDefined();
    expect(container.has('command'), `${COLLECTOR_APP}: the image's command is kept`).toBe(false);
    expect(container.has('args'), `${COLLECTOR_APP}: no args replace or add a --config`).toBe(
      false,
    );

    const instructions = existsSync(COLLECTOR_DOCKERFILE_PATH)
      ? dockerInstructions(readFileSync(COLLECTOR_DOCKERFILE_PATH, 'utf8'))
      : [];
    const loaded = [
      ...configFlags(CONTRIB_DEFAULT_ARGS),
      ...(instructions.length > 0 ? imageConfigPaths(instructions) : []),
    ];
    for (const mount of nestedBlocks(containers[0]?.body ?? '', 'volume_mounts')) {
      const path = /^"([^"]*)"$/.exec(assignments(mount.body).get('path') ?? '')?.[1] ?? '';
      for (const file of loaded) {
        expect(
          isUnder(file, path),
          `${COLLECTOR_APP}: no volume is mounted over the configuration file ${file} (${path})`,
        ).toBe(false);
      }
    }
  });

  it("the queue's persistent storage is a volume of the collector app: the configuration's file_storage directory is a volume mount of the container, naming a volume of the template (D8, Q44, Q56)", async () => {
    const { fileStorageDirectory } = await productionCollectorConfig();
    expect(fileStorageDirectory, 'extensions.file_storage.directory').toMatch(/^\//);
    const { template, containers } = collectorTemplate();
    const volumes = nestedBlocks(template, 'volume')
      .filter((block) => !block.dynamic)
      .map((block) => /^"([^"]*)"$/.exec(assignments(block.body).get('name') ?? '')?.[1] ?? '');
    const mounts = nestedBlocks(containers[0]?.body ?? '', 'volume_mounts').map((block) => {
      const attributes = assignments(block.body);
      return {
        name: /^"([^"]*)"$/.exec(attributes.get('name') ?? '')?.[1] ?? '',
        path: /^"([^"]*)"$/.exec(attributes.get('path') ?? '')?.[1] ?? '',
      };
    });
    const storage = mounts.filter(
      (mount) => mount.path !== '' && isUnder(fileStorageDirectory, mount.path),
    );
    expect(
      storage.map((mount) => mount.path),
      `${COLLECTOR_APP}: a volume_mounts holds ${fileStorageDirectory}`,
    ).toHaveLength(1);
    expect(
      volumes,
      `${COLLECTOR_APP}: the template declares the volume that mount names`,
    ).toContain(storage[0]?.name ?? '<none>');
  });

  it('the collector app receives every variable its configuration reads, and its ingress targets the OTLP/HTTP receiver of the configuration', async () => {
    const { envReferences, otlpHttpEndpoint } = await productionCollectorConfig();
    expect(
      envReferences,
      'the configuration reads its connection string and identity from the environment',
    ).toEqual(expect.arrayContaining(['APPLICATIONINSIGHTS_CONNECTION_STRING', 'AZURE_CLIENT_ID']));
    const collector = appOf(COLLECTOR_APP);
    expect(collector, `infra/workloads.json holds the ${COLLECTOR_APP} app`).toBeDefined();
    const received = [...names(collector?.env ?? []), ...names(collector?.secrets ?? [])];
    for (const name of envReferences) {
      expect(
        received,
        `${COLLECTOR_APP} receives ${name}, which the configuration reads`,
      ).toContain(name);
    }

    const port = /:(\d+)$/.exec(otlpHttpEndpoint)?.[1];
    expect(port, 'receivers.otlp.protocols.http.endpoint has a port').toBeDefined();
    const ingress = nestedBlocks(collectorResource()?.body ?? '', 'ingress');
    expect(ingress, `${COLLECTOR_APP} has one ingress`).toHaveLength(1);
    expect(
      assignments(ingress[0]?.body ?? '').get('target_port'),
      `${COLLECTOR_APP}: the ingress targets the OTLP/HTTP receiver`,
    ).toBe(port);
  });

  it("the ingestion connection string is a Key Vault reference read by the collector's identity: its own manifest identity, and the app's identity, Key Vault secrets and secret env all from the collector's manifest entry", () => {
    const variable = collectorConnectionVariable();
    const collector = appOf(COLLECTOR_APP);
    expect(
      collector?.secrets.find((secret) => secret['name'] === variable),
      `${COLLECTOR_APP}: ${variable} is a Key Vault secret of the collector`,
    ).toBeDefined();
    expect(collector?.identity, `${COLLECTOR_APP}: identity`).toBe(
      D6_APP_IDENTITIES[COLLECTOR_APP],
    );
    for (const workload of manifestWorkloads()) {
      if (workload.name === COLLECTOR_APP) continue;
      expect(
        workload.identity,
        `${workload.name} does not share the collector's identity`,
      ).not.toBe(collector?.identity);
    }

    const local = collectorManifestLocal() ?? '<none>';
    const resource = collectorResource();
    const body = resource?.body ?? '';
    const identityBlocks = nestedBlocks(body, 'identity');
    expect(identityBlocks, `${COLLECTOR_APP} has one identity block`).toHaveLength(1);
    const identityIds = /^\s*identity_ids\s*=\s*\[\s*(.*\S)\s*\]\s*$/m.exec(
      identityBlocks[0]?.body ?? '',
    )?.[1];
    expect(identityIds, `${COLLECTOR_APP}: identity_ids names one identity`).toBeDefined();
    expect(
      squash(identityIds ?? ''),
      `${COLLECTOR_APP}: the identity is the collector entry's (local.${local}.identity)`,
    ).toContain(`local.${local}.identity`);

    const secretBlocks = nestedBlocks(body, 'secret');
    expect(secretBlocks.length, `${COLLECTOR_APP} has a secret block`).toBeGreaterThan(0);
    for (const block of secretBlocks) {
      expect(
        squash(assignments(block.body).get('for_each') ?? ''),
        `${COLLECTOR_APP}: the secret block iterates the collector entry's secrets`,
      ).toBe(`local.${local}.secrets`);
      const content = nestedBlocks(block.body, 'content');
      expect(
        squash(assignments(content[0]?.body ?? '').get('identity') ?? ''),
        `${COLLECTOR_APP}: the Key Vault reference is read with the collector's identity`,
      ).toBe(squash(identityIds ?? '<none>'));
    }
    const secretEnv = nestedBlocks(body, 'env').filter((block) =>
      /^\s*secret_name\s*=/m.test(block.body),
    );
    expect(secretEnv.length, `${COLLECTOR_APP} maps a secret into its environment`).toBeGreaterThan(
      0,
    );
    for (const block of secretEnv) {
      expect(
        squash(assignments(block.body).get('for_each') ?? ''),
        `${COLLECTOR_APP}: the secret env iterates the collector entry's secrets`,
      ).toBe(`local.${local}.secrets`);
    }
  });

  it(`every other workload's OTLP endpoint points at the collector: each job and app but the collector sets ${OTLP_ENDPOINT_VARIABLE} once, as one same placeholder, and no per-signal endpoint`, () => {
    const placeholders = new Set<string>();
    for (const workload of manifestWorkloads()) {
      const all = [...names(workload.env), ...names(workload.secrets), ...workload.startEnv];
      for (const name of PER_SIGNAL_ENDPOINTS) {
        expect(all, `${workload.name} sets no per-signal endpoint`).not.toContain(name);
      }
      if (workload.name === COLLECTOR_APP) continue;
      expect(
        all.filter((name) => name === OTLP_ENDPOINT_VARIABLE),
        `${workload.name} sets ${OTLP_ENDPOINT_VARIABLE} once`,
      ).toHaveLength(1);
      const value = envValue(workload, OTLP_ENDPOINT_VARIABLE);
      const sole = solePlaceholder(value);
      expect(
        sole,
        `${workload.name}: ${OTLP_ENDPOINT_VARIABLE} is exactly one placeholder in env`,
      ).toBeDefined();
      if (sole !== undefined) placeholders.add(sole);
    }
    expect(
      [...placeholders],
      `every workload's ${OTLP_ENDPOINT_VARIABLE} names one same placeholder`,
    ).toHaveLength(1);
  });

  it(`every other workload's OTLP endpoint points at the collector: the API's and the jobs' values maps resolve that placeholder to https:// and the collector app's ingress FQDN, never a literal address`, () => {
    const placeholderName = solePlaceholder(envValue(apiApp(), OTLP_ENDPOINT_VARIABLE));
    expect(
      placeholderName,
      `${API_APP}: ${OTLP_ENDPOINT_VARIABLE} is one placeholder`,
    ).toBeDefined();
    const containers = moduleBlocks(CONTAINERS_DIR);
    const locals = moduleLocals(containers);
    const api = blockOf(containers, 'resource', 'azurerm_container_app', 'api');
    const resolvers = [api, ...containerJobs()].filter(
      (resource): resource is HclBlock => resource !== undefined,
    );
    expect(resolvers.length, 'the API app and the jobs are declared').toBeGreaterThan(1);
    for (const resource of resolvers) {
      const where = `${resource.file}: ${resource.labels[0] ?? ''}.${resource.labels[1] ?? ''}`;
      const map = valuesMapOf(resource);
      expect(map, `${where} resolves its env with templatestring(..., local.<map>)`).toBeDefined();
      const reachable = expandLocals(`local.${map ?? '<none>'}`, locals);
      const mappings = [
        ...reachable.matchAll(
          new RegExp(`^\\s*${placeholderName ?? '<none>'}\\s*=(?![=>])\\s*(.*\\S)\\s*$`, 'gm'),
        ),
      ].map((match) => match[1] ?? '');
      expect(
        mappings,
        `${where}: local.${map ?? ''} maps ${placeholderName ?? ''} exactly once`,
      ).toHaveLength(1);
      const mapping = mappings[0] ?? '';
      expect(
        COLLECTOR_ENDPOINT_TEMPLATE.test(mapping),
        `${where}: ${placeholderName ?? ''} is https:// and the collector app's ingress FQDN`,
      ).toBe(true);
      expect(IPV4_LITERAL.test(mapping), `${where}: the endpoint holds no literal address`).toBe(
        false,
      );
      expect(
        [...mapping.matchAll(/"https?:\/\/([^"$]*)/g)]
          .map((m) => m[1] ?? '')
          .filter((host) => host !== ''),
        `${where}: the endpoint names no literal host`,
      ).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// The email workloads and their grants (046 task 7.3, rewritten by 050 task 4.2).
// ---------------------------------------------------------------------------

/*
 * `050` task 4.2 (design D6, D9; Resolved decision Q28), rewriting `046` task 7.3's block. D6:
 * "the identities module already derives one secret-scoped `Key Vault Secrets User` assignment
 * per declared pair [...], so no IaC role code changes"; D9: the ACS role and `acs_endpoint`
 * leave. Spec scenario "The email role is narrow" (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** the workload definitions, role definitions and role assignments that serve email
 *   in an environment's IaC are evaluated
 * - **THEN** the only access is the secret-reader role on the relay username and password
 *   secrets, declared and read only by the API and the pre-purge warning job, and no role
 *   definition or assignment targets an email-sending Azure resource
 *
 * The relay secrets' reads are asserted by `infra-identities.test.ts`; this block keeps the
 * email-sending workloads and their sender address, and checks their grants.
 *
 * ## Contract (red phase: the email module still assigns the ACS role, and the containers
 * module still takes `acs_endpoint`)
 *
 * - The email-sending workloads are the manifest's workloads that receive `EMAIL_SENDER_ADDRESS`:
 *   exactly `tayzu-api` and `tayzu-purge-warning`, with the identities `api` and
 *   `purge-warning`, each as one placeholder, the same in both, resolved through the same
 *   containers input.
 * - The root sets that input to `no-reply@mail.<public host name>`, from root locals, never a
 *   `module.email` output or a credential (`readEmailWiring`).
 * - `readCommunicationGrants` (`__fixtures__/email-infra.ts`), per environment, host and gate:
 *   no role definition under `infra/` names Microsoft.Communication, and no role assignment
 *   gives a workload identity or the operator group a role or scope that names it; the reading
 *   sees the email workloads' identities and the operator group as principals, so it is not
 *   vacuous on the real tree. The containers module declares no `acs_endpoint` input and the
 *   root's `module "containers"` sets none.
 * - Not vacuous: the compliant sample reads clean, and the sample with an ACS-style role and
 *   its assignments to the API, the warning job and the operator group is found.
 */

const EMAIL_VARIABLES: readonly string[] = ['EMAIL_SENDER_ADDRESS'];
const EMAIL_SENDING_WORKLOADS: readonly string[] = [API_APP, WARNING_JOB];
/** The retired containers input of `046` D6 (`050` D9). */
const RETIRED_EMAIL_INPUT = 'acs_endpoint';

/** Every name a workload receives, from env, secrets or startEnv. */
function receivedNames(workload: Workload): string[] {
  return [...names(workload.env), ...names(workload.secrets), ...workload.startEnv];
}

/** The manifest's workloads that receive an email variable. */
function emailSendingWorkloads(): Workload[] {
  return manifestWorkloads().filter((workload) =>
    receivedNames(workload).some((name) => EMAIL_VARIABLES.includes(name)),
  );
}

/** An ACS-style role and its assignments, added to the sample's email module. */
const SAMPLE_COMMUNICATION_GRANTS = `
variable "sender_principal_ids" {
  type = map(string)
}

variable "operator_group_object_id" {
  type = string
}

resource "azurerm_role_definition" "sender" {
  name              = "Sample Sender"
  scope             = "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Communication/communicationServices/x"
  assignable_scopes = ["/subscriptions/s/resourceGroups/rg/providers/Microsoft.Communication/communicationServices/x"]

  permissions {
    actions = ["Microsoft.Communication/CommunicationServices/Read"]
  }
}

resource "azurerm_role_assignment" "sender" {
  for_each = var.sender_principal_ids

  scope              = "/subscriptions/s/resourceGroups/rg"
  role_definition_id = azurerm_role_definition.sender.role_definition_resource_id
  principal_id       = each.value
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "operator" {
  scope                = "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Communication/communicationServices/x"
  role_definition_name = "Reader"
  principal_id         = var.operator_group_object_id
  principal_type       = "Group"
}
`;

const SAMPLE_EMAIL_CALL = '  workload_secrets_ready     = var.workload_secrets_ready\n}';
const SAMPLE_GRANT_ARGUMENTS = `  workload_secrets_ready     = var.workload_secrets_ready
  operator_group_object_id   = var.operator_group_object_id
  sender_principal_ids = {
    api             = module.identities.workload_identities["api"].principal_id
    "purge-warning" = module.identities.workload_identities["purge-warning"].principal_id
  }
}`;

describe('infra/workloads.json: The email role is narrow: the email workloads hold no Communication role (spec scenario; 050 task 4.2, design D6, D9; 046 task 7.3)', () => {
  it('the email-sending workloads are exactly the API and the warning job, with the identities api and purge-warning, each receiving the email variables', () => {
    const sending = emailSendingWorkloads();
    expect(sorted(sending.map(({ name }) => name))).toEqual(sorted(EMAIL_SENDING_WORKLOADS));
    expect(sorted(sending.map(({ identity }) => String(identity)))).toEqual([
      'api',
      'purge-warning',
    ]);
    for (const workload of sending) {
      for (const name of EMAIL_VARIABLES) {
        expect(
          names(workload.env),
          `${workload.name} receives ${name} as a plain variable`,
        ).toContain(name);
      }
    }
  });

  it('each email variable is one placeholder, the same in the API and the warning job', () => {
    for (const name of EMAIL_VARIABLES) {
      const placeholders = emailSendingWorkloads().map((workload) =>
        solePlaceholder(envValue(workload, name)),
      );
      expect(
        placeholders.every((found) => found !== undefined),
        `${name} is one placeholder`,
      ).toBe(true);
      expect(new Set(placeholders).size, `${name} is the same placeholder in both`).toBe(1);
    }
  });

  it("the warning job's values map resolves the email placeholders through the same containers inputs as the API's", () => {
    const containers = moduleBlocks(CONTAINERS_DIR);
    const locals = moduleLocals(containers);
    const job = containerJobs()[0];
    expect(job, 'infra declares the Container Apps jobs').toBeDefined();
    const map = job === undefined ? undefined : jobValuesMap(job);
    expect(
      map,
      "the jobs' env is resolved with templatestring(..., local.<map>[each.key])",
    ).toBeDefined();
    const reachable = expandLocals(`local.${map ?? '<none>'}`, locals);
    for (const name of EMAIL_VARIABLES) {
      const placeholderName = solePlaceholder(envValue(apiApp(), name)) ?? '<none>';
      const source = apiPlaceholderSource(placeholderName);
      const mappings = [
        ...reachable.matchAll(
          new RegExp(`^\\s*${placeholderName}\\s*=(?![=>])\\s*(.*\\S)\\s*$`, 'gm'),
        ),
      ].map((match) => match[1] ?? '');
      expect(mappings, `local.${map ?? ''} maps ${placeholderName} exactly once`).toHaveLength(1);
      expect(
        distinctVars(mappings[0] ?? ''),
        `the jobs' ${placeholderName} reads the API's input`,
      ).toEqual([source?.input ?? '<the API input>']);
    }
  });

  it('the root sets the sender address the workloads receive to no-reply@mail.<public host name>, from root locals, never a module.email output or a credential', () => {
    const input = apiPlaceholderSource(
      solePlaceholder(envValue(apiApp(), 'EMAIL_SENDER_ADDRESS')) ?? '<none>',
    )?.input;
    expect(input, 'the containers input of EMAIL_SENDER_ADDRESS').toBeDefined();
    const tree = loadInfraTree();
    expect(
      readEmailWiring(tree, input ?? 'email_sender_address', scenarios(tree)).findings,
    ).toEqual([]);
  });

  it('no workload and no operator assignment depends on a Communication role or on acs_endpoint', () => {
    const tree = loadInfraTree();
    const reading = readCommunicationGrants(tree, scenarios(tree));
    expect(reading.findings, 'Communication roles and grants under infra/').toEqual([]);
    expect(reading.principals, 'the principals the reading sees').toEqual(
      expect.arrayContaining(['api', OPERATOR_GROUP, 'purge-warning']),
    );
    const containers = tree.children.get('./modules/containers');
    expect(
      containers?.blocks
        .filter((block) => block.type === 'variable')
        .map((block) => block.labels[0]),
      'the containers module inputs',
    ).not.toContain(RETIRED_EMAIL_INPUT);
    expect(
      tree.root.blocks
        .filter((block) => block.type === 'module')
        .flatMap((block) => block.body.attributes.map(({ name }) => name)),
      'the root module arguments',
    ).not.toContain(RETIRED_EMAIL_INPUT);
    expect(
      [...tree.root.locals.keys()].filter((name) => /acs|communication/i.test(name)),
      'the root locals that name ACS',
    ).toEqual([]);
  });

  it('the grant reading is not vacuous: the sample reads clean, and an ACS-style role given to the email workloads and the operator group is found', () => {
    const clean = readCommunicationGrants(
      sampleTree(),
      scenarios(sampleTree(), SAMPLE_ENVIRONMENTS),
    );
    expect(clean.findings).toEqual([]);
    expect(SAMPLE_EMAIL).not.toMatch(/Communication/);
    const tree = sampleTree([
      {
        file: 'email',
        from: 'resource "terraform_data" "vendor_values" {',
        to: `${SAMPLE_COMMUNICATION_GRANTS}\nresource "terraform_data" "vendor_values" {`,
      },
      { file: 'root', from: SAMPLE_EMAIL_CALL, to: SAMPLE_GRANT_ARGUMENTS },
    ]);
    const found = readCommunicationGrants(tree, scenarios(tree, SAMPLE_ENVIRONMENTS)).findings.join(
      '\n',
    );
    expect(found).toMatch(
      /azurerm_role_definition\.sender: a role definition names Microsoft\.Communication/,
    );
    expect(found).toMatch(
      /azurerm_role_assignment\.sender gives api a Microsoft\.Communication role/,
    );
    expect(found).toMatch(
      /azurerm_role_assignment\.sender gives purge-warning a Microsoft\.Communication role/,
    );
    expect(found).toMatch(
      new RegExp(
        `azurerm_role_assignment\\.operator gives ${OPERATOR_GROUP} a Microsoft\\.Communication role or scope`,
      ),
    );
  });
});

// ---------------------------------------------------------------------------
// Task 10a.4: the orphan-marker check joins the manifest.
// ---------------------------------------------------------------------------

/*
 * ## Task 10a.4: the orphan-marker check's job (design D19, Resolved decision Q96)
 *
 * D19: "**Job**: `apps/api/scripts/orphan-marker-check-job.ts`, package script
 * `identity:orphan-marker-check`, daily ACA job `tayzu-orphan-marker-check` in
 * `infra/workloads.json`. It has no database access. [...] In `script-config.ts` it declares only
 * `ORPHAN_CHECK_WORKSPACE_ID`, the workspace's customer id, which is configuration, not a
 * secret", and "**Identity and role**: a user-assigned identity for the job". D6 "Runtime
 * configuration" and D1 (the manifest holds every job's command, plain variables, Key Vault secret
 * names, schedule and sidecar) apply to it as to every job.
 *
 * What the blocks above already pin once the job is in `D6_JOB_STEMS` and `D6_JOB_DESIGN`: the
 * package script mapped to the `orphan-marker-check-job` stem of `@tayzu/api` (6.1), exactly its
 * declaration plus the telemetry and identity variables (6.1), no Secret-class variable outside
 * `secrets` (6.2), every OTLP endpoint the collector's (6.6), no sidecar and no `CERBOS_ADDRESS`
 * (6.5), a daily `cron` with no switch (6.5) and `JOB_DESIGN` of `workloads-check.ts` (6.5);
 * `image-smoke-script.test.ts` pins its command and its fixed configuration error in the image.
 *
 * ### Contract (red phase)
 *
 * - **The entry**: `jobs["tayzu-orphan-marker-check"]` with `script`
 *   `identity:orphan-marker-check` and `command` `["--import", "tsx",
 *   "scripts/orphan-marker-check-job.ts"]`; `sidecar` `false`; no `secrets` (absent or empty: no
 *   database secret, no secret at all) and no `startEnv`; `env` exactly
 *   `ORPHAN_CHECK_WORKSPACE_ID` and the four platform variables.
 * - **Its own identity**: `identity` names one workload identity (lower-case words joined by
 *   `-`) that no other app or job of the manifest uses. The name (`orphan-marker-check`
 *   recommended) and its declaration in `infra/modules/identities` are task 10a.5's.
 * - **The schedule**: daily, later in the UTC day than `tayzu-purge-warning`'s, whose markers it
 *   reads (D19: the warning job emits `catalog.audit.org_deletion_marker_seen`). How much later
 *   is left open.
 * - **The workspace id**: `ORPHAN_CHECK_WORKSPACE_ID` is one sole placeholder, never a literal
 *   GUID. The jobs' values map (`templatestring(env.value.value, local.<map>[each.key])`) maps it
 *   exactly once, from exactly one `infra/modules/containers` input, declared `type = string`;
 *   the root's `module "containers"` sets that input to the environment workspace's customer id,
 *   its `workspace_id` attribute (azurerm's name for the customer id; `id` is the resource id,
 *   which the query API does not take), read either
 *   - from a root `data "azurerm_log_analytics_workspace"` whose `name` is
 *     `local.workspace_name` and whose `resource_group_name` is
 *     `data.azurerm_resource_group.environment.name` (recommended: the root's comments record
 *     that no module reads a `module.monitoring` output, for Checkov's rendering), or
 *   - from a `module.monitoring` output whose value is the monitoring module's
 *     `azurerm_log_analytics_workspace` resource's `workspace_id`.
 *   Never a literal, a root variable set by an environment file, or the resource id. Checkov
 *   renders neither a data source nor a decoded manifest, so this manifest test is the guard
 *   (D2: "values the HCL derives from the JSON manifests [...] are asserted by the manifest
 *   tests instead").
 *
 * ### Why this fails right now
 *
 * `infra/workloads.json` has no `tayzu-orphan-marker-check` job and `@tayzu/api` no
 * `identity:orphan-marker-check` script, so every case fails on the missing entry; no values map
 * resolves a workspace id.
 */

const ORPHAN_CHECK_SCRIPT = 'identity:orphan-marker-check';
const ORPHAN_CHECK_COMMAND = ['--import', 'tsx', 'scripts/orphan-marker-check-job.ts'];
const ORPHAN_CHECK_VARIABLE = 'ORPHAN_CHECK_WORKSPACE_ID';
const MONITORING_DIR = 'modules/monitoring';
const WORKSPACE_DATA_SOURCE = 'azurerm_log_analytics_workspace';

/** The orphan-marker check's manifest entry; fails the case when it is missing. */
function orphanCheckEntry(): Record<string, unknown> {
  const entry = manifestJobRecords()[ORPHAN_CHECK_JOB];
  expect(entry, `infra/workloads.json holds the job ${ORPHAN_CHECK_JOB} (D19)`).toBeDefined();
  return entry ?? {};
}

function orphanCheckWorkload(): Workload | undefined {
  const workload = manifestWorkloads().find(
    (candidate) => candidate.kind === 'job' && candidate.name === ORPHAN_CHECK_JOB,
  );
  expect(workload, `infra/workloads.json holds the job ${ORPHAN_CHECK_JOB} (D19)`).toBeDefined();
  return workload;
}

/** A daily cron's time of day in minutes, or undefined when it is not `<minute> <hour> * * *`. */
function dailyMinuteOfDay(cron: unknown): number | undefined {
  const match = typeof cron === 'string' ? DAILY_CRON.exec(cron) : null;
  if (match === null) return undefined;
  return Number(match[2]) * 60 + Number(match[1]);
}

/** A GUID written out anywhere in a text. */
const GUID_LITERAL =
  /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/;

describe('infra/workloads.json: the orphan-marker check joins the manifest (046 task 10a.4, design D19; Q96)', () => {
  it('the job runs its D19 package script from the image: identity:orphan-marker-check, scripts/orphan-marker-check-job.ts', () => {
    const entry = orphanCheckEntry();
    expect(entry['script'], `${ORPHAN_CHECK_JOB}: script`).toBe(ORPHAN_CHECK_SCRIPT);
    expect(entry['command'], `${ORPHAN_CHECK_JOB}: command`).toEqual(ORPHAN_CHECK_COMMAND);
  });

  it('it has no database access: no sidecar, no Key Vault secret, no start variable, and exactly ORPHAN_CHECK_WORKSPACE_ID beside the telemetry and identity variables', () => {
    const entry = orphanCheckEntry();
    expect(entry['sidecar'], `${ORPHAN_CHECK_JOB}: no sidecar`).toBe(false);
    const workload = orphanCheckWorkload();
    expect(names(workload?.secrets ?? []), `${ORPHAN_CHECK_JOB}: no secret at all`).toEqual([]);
    expect(workload?.startEnv ?? [], `${ORPHAN_CHECK_JOB}: no start variable`).toEqual([]);
    const received = names(workload?.env ?? []);
    expect(sorted(received), `${ORPHAN_CHECK_JOB}: its plain variables`).toEqual(
      sorted([ORPHAN_CHECK_VARIABLE, ...PLATFORM_VARIABLES]),
    );
    expect(received.length, `${ORPHAN_CHECK_JOB}: each variable once`).toBe(new Set(received).size);
    expect(
      received.filter((name) => /DATABASE_URL$/.test(name)),
      `${ORPHAN_CHECK_JOB}: no database URL`,
    ).toEqual([]);
  });

  it('it runs under its own identity: a workload identity no other app or job of the manifest uses', () => {
    const workloads = manifestWorkloads();
    const identity = orphanCheckWorkload()?.identity;
    expect(typeof identity, `${ORPHAN_CHECK_JOB}: identity is a string`).toBe('string');
    expect(identity, `${ORPHAN_CHECK_JOB}: identity names a workload identity`).toMatch(
      /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/,
    );
    const sharing = workloads
      .filter((workload) => workload.name !== ORPHAN_CHECK_JOB && workload.identity === identity)
      .map((workload) => workload.name);
    expect(sharing, `${ORPHAN_CHECK_JOB}: no other workload runs under its identity`).toEqual([]);
  });

  it('it is scheduled daily, always on, later in the UTC day than the warning job whose markers it reads', () => {
    const jobs = manifestJobRecords();
    const schedule = scheduleOf(orphanCheckEntry());
    expect(schedule, `${ORPHAN_CHECK_JOB}: schedule is an object`).toBeDefined();
    expect(Object.keys(schedule ?? {}), `${ORPHAN_CHECK_JOB}: schedule has only cron`).toEqual([
      'cron',
    ]);
    const check = dailyMinuteOfDay(schedule?.['cron']);
    const warning = dailyMinuteOfDay(scheduleOf(jobs[WARNING_JOB])?.['cron']);
    expect(check, `${ORPHAN_CHECK_JOB}: the cron is daily, <minute> <hour> * * *`).toBeDefined();
    expect(warning, `${WARNING_JOB}: the cron is daily`).toBeDefined();
    expect(
      (check ?? -1) > (warning ?? Number.MAX_SAFE_INTEGER),
      `${ORPHAN_CHECK_JOB} runs after ${WARNING_JOB} in the UTC day`,
    ).toBe(true);
  });

  it('ORPHAN_CHECK_WORKSPACE_ID is one placeholder, never a literal workspace id', () => {
    const value = jobEnvValues(orphanCheckEntry()).get(ORPHAN_CHECK_VARIABLE);
    expect(value, `${ORPHAN_CHECK_JOB}: ${ORPHAN_CHECK_VARIABLE} is set once, in env`).toHaveLength(
      1,
    );
    const text = typeof value?.[0] === 'string' ? value[0] : undefined;
    expect(
      solePlaceholder(text),
      `${ORPHAN_CHECK_JOB}: ${ORPHAN_CHECK_VARIABLE} is exactly one placeholder`,
    ).toBeDefined();
    expect(
      GUID_LITERAL.test(JSON.stringify(orphanCheckEntry())),
      `${ORPHAN_CHECK_JOB}: no GUID is written in its entry`,
    ).toBe(false);
  });

  it("the jobs' values map resolves that placeholder to the environment workspace's customer id: one containers input, which the root sets from the workspace's workspace_id, never a literal, a variable or the resource id", () => {
    const value = jobEnvValues(orphanCheckEntry()).get(ORPHAN_CHECK_VARIABLE)?.[0];
    const placeholderName = solePlaceholder(typeof value === 'string' ? value : undefined);
    expect(placeholderName, `${ORPHAN_CHECK_VARIABLE} is one placeholder`).toBeDefined();
    const name = placeholderName ?? '<none>';

    // The jobs' values map maps it exactly once, from one containers input of type string.
    const containers = moduleBlocks(CONTAINERS_DIR);
    const job = containerJobs()[0];
    expect(job, 'infra declares the Container Apps jobs').toBeDefined();
    const map = job === undefined ? undefined : jobValuesMap(job);
    expect(
      map,
      "the jobs' env is resolved with templatestring(..., local.<map>[each.key])",
    ).toBeDefined();
    const reachable = expandLocals(`local.${map ?? '<none>'}`, moduleLocals(containers));
    const mappings = [
      ...reachable.matchAll(new RegExp(`^\\s*${name}\\s*=(?![=>])\\s*(.*\\S)\\s*$`, 'gm')),
    ].map((match) => match[1] ?? '');
    expect(mappings, `local.${map ?? ''} maps ${name} exactly once`).toHaveLength(1);
    const mapping = mappings[0] ?? '';
    const inputs = distinctVars(mapping);
    expect(inputs, `the mapping of ${name} reads exactly one containers input`).toHaveLength(1);
    const input = inputs[0] ?? '<none>';
    const variable = blockOf(containers, 'variable', input);
    expect(variable, `infra/modules/containers declares variable "${input}"`).toBeDefined();
    expect(assignments(variable?.body ?? '').get('type'), `variable "${input}" is a string`).toBe(
      'string',
    );
    expect(GUID_LITERAL.test(mapping), `the mapping of ${name} holds no literal GUID`).toBe(false);

    // The root sets that input from the workspace's customer id.
    const root = moduleBlocks('');
    const containersCall = blockOf(root, 'module', 'containers');
    expect(containersCall, 'the root declares module "containers"').toBeDefined();
    const rootExpression = assignments(containersCall?.body ?? '')
      .get(input)
      ?.replace(/\s+/g, '');
    expect(rootExpression, `the root's module "containers" sets ${input}`).toBeDefined();
    const expression = rootExpression ?? '';

    const fromData = /^data\.azurerm_log_analytics_workspace\.([\w-]+)\.workspace_id$/.exec(
      expression,
    );
    const fromMonitoring = /^module\.monitoring\.([\w-]+)$/.exec(expression);
    expect(
      fromData !== null || fromMonitoring !== null,
      `${input} is the workspace_id of a root data "${WORKSPACE_DATA_SOURCE}" or a module.monitoring output, not ${expression}`,
    ).toBe(true);

    if (fromData !== null) {
      const data = blockOf(root, 'data', WORKSPACE_DATA_SOURCE, fromData[1] ?? '');
      expect(
        data,
        `the root declares data "${WORKSPACE_DATA_SOURCE}" "${fromData[1] ?? ''}"`,
      ).toBeDefined();
      const values = assignments(data?.body ?? '');
      expect(values.get('name'), 'the data source reads the workspace by its name').toBe(
        'local.workspace_name',
      );
      expect(
        values.get('resource_group_name')?.replace(/\s+/g, ''),
        "the data source reads it in the environment's resource group",
      ).toBe('data.azurerm_resource_group.environment.name');
    }

    if (fromMonitoring !== null) {
      const monitoring = moduleBlocks(MONITORING_DIR);
      const output = blockOf(monitoring, 'output', fromMonitoring[1] ?? '');
      expect(
        output,
        `infra/modules/monitoring declares output "${fromMonitoring[1] ?? ''}"`,
      ).toBeDefined();
      const outputValue = assignments(output?.body ?? '')
        .get('value')
        ?.replace(/\s+/g, '');
      const resource = /^azurerm_log_analytics_workspace\.([\w-]+)\.workspace_id$/.exec(
        outputValue ?? '',
      );
      expect(
        resource,
        "the output is the monitoring workspace's workspace_id (its customer id)",
      ).not.toBeNull();
      expect(
        blockOf(monitoring, 'resource', WORKSPACE_DATA_SOURCE, resource?.[1] ?? ''),
        'the output reads the workspace resource of the monitoring module',
      ).toBeDefined();
    }
  });
});

// ---------------------------------------------------------------------------
// 050 task 4.1: the email workloads use the SMTP relay; ACS_ENDPOINT is retired.
// ---------------------------------------------------------------------------

/*
 * `050` task 4.1 (design D6, D9; Q27). Spec scenarios (`specs/platform-deployment/spec.md`):
 *
 * "The email workloads name the SMTP relay"
 * - **WHEN** the configuration of the API and of the pre-purge warning job is evaluated
 * - **THEN** each sets the SMTP provider with the environment's relay host and port as plain
 *   values and the relay username and password as Key Vault references
 *
 * "Retired variables and the test environment are never configured"
 * - **WHEN** every workload's configuration is evaluated
 * - **THEN** none sets `BETTER_AUTH_SECRET`, `ACS_CONNECTION_STRING`, `ACS_ENDPOINT` or
 *   `NODE_ENV=test`, and the mount switch defaults to off
 *
 * D9: the API and the warning job set `EMAIL_PROVIDER=smtp`, `SMTP_HOST`, `SMTP_PORT`, the
 * allowlist placeholder and the two Key Vault references; `ACS_ENDPOINT` leaves; the check
 * expects `smtp` and lists `ACS_ENDPOINT` as retired. D6: no other workload declares an `SMTP_*`
 * variable, and only these two declare the `smtp-username` and `smtp-password` secrets.
 */

const SMTP_WORKLOADS: readonly string[] = [API_APP, 'tayzu-purge-warning'];
const SMTP_PLAIN_VALUES: Readonly<Record<string, string>> = {
  EMAIL_PROVIDER: 'smtp',
  SMTP_HOST: '${smtp_host}',
  SMTP_PORT: '${smtp_port}',
  EMAIL_RECIPIENT_DOMAIN_ALLOWLIST: '${email_recipient_domain_allowlist}',
};
const SMTP_REFERENCES: Readonly<Record<string, string>> = {
  SMTP_USERNAME: 'smtp-username',
  SMTP_PASSWORD: 'smtp-password',
};

describe('infra/workloads.json: the email workloads use the SMTP relay (050 task 4.1, design D6, D9)', () => {
  it('the email workloads name the SMTP relay: the API and the warning job set EMAIL_PROVIDER=smtp, the relay host and port and the allowlist as placeholders, and the relay username and password as Key Vault references', () => {
    const workloads = manifestWorkloads();
    for (const name of SMTP_WORKLOADS) {
      const workload = workloads.find((candidate) => candidate.name === name);
      expect(workload, `infra/workloads.json holds ${name}`).toBeDefined();
      for (const [variable, value] of Object.entries(SMTP_PLAIN_VALUES)) {
        expect(envValue(workload, variable), `${name}: ${variable} is a plain value`).toBe(value);
      }
      for (const [variable, secret] of Object.entries(SMTP_REFERENCES)) {
        const references = (workload?.secrets ?? []).filter((entry) => entry['name'] === variable);
        expect(
          references.map((entry) => entry['keyVaultSecret']),
          `${name}: ${variable} is the Key Vault reference ${secret}`,
        ).toEqual([secret]);
        expect(names(workload?.env ?? []), `${name}: ${variable} is never plain`).not.toContain(
          variable,
        );
        expect(
          workload?.startEnv ?? [],
          `${name}: ${variable} is never a start value`,
        ).not.toContain(variable);
      }
      expect(
        [...names(workload?.env ?? []), ...names(workload?.secrets ?? [])],
        `${name} receives no ACS_ENDPOINT`,
      ).not.toContain('ACS_ENDPOINT');
    }
  });

  it('the email workloads name the SMTP relay: no other workload declares an SMTP variable or reads the relay secrets (D6)', () => {
    for (const workload of manifestWorkloads().filter(
      ({ name }) => !SMTP_WORKLOADS.includes(name),
    )) {
      const received = [...names(workload.env), ...names(workload.secrets), ...workload.startEnv];
      expect(
        received.filter((name) => name.startsWith('SMTP_')),
        `${workload.name} declares no SMTP variable`,
      ).toEqual([]);
      expect(
        workload.secrets
          .map((entry) => entry['keyVaultSecret'])
          .filter((secret) => Object.values(SMTP_REFERENCES).includes(String(secret))),
        `${workload.name} reads no relay secret`,
      ).toEqual([]);
    }
  });

  it('the email workloads name the SMTP relay: the check expects smtp and the relay host and port as placeholders, and passes the real manifest', async () => {
    const { checkApiConfiguration } = await loadCheck();
    expect(checkApiConfiguration(readManifest(), await requiredOutsideTest())).toEqual([]);
    const required = SCRATCH_REQUIRED.filter((name) => name !== 'EMAIL_PROVIDER');
    expect(checkApiConfiguration(scratchApiManifest(), required), 'the look-alike').toEqual([]);
    for (const [variable, value] of [
      ['EMAIL_PROVIDER', 'acs'],
      ['SMTP_HOST', SCRATCH_VALUE],
      ['SMTP_PORT', SCRATCH_VALUE],
    ] as const) {
      const problems = checkApiConfiguration(scratchApiManifest({ [variable]: value }), required);
      expectProblem(problems, API_APP, variable);
      expectNoValue(problems);
    }
  });

  it('retired variables and the test environment are never configured: no workload sets BETTER_AUTH_SECRET, ACS_CONNECTION_STRING, ACS_ENDPOINT or NODE_ENV=test, and the check retires ACS_ENDPOINT', async () => {
    for (const workload of manifestWorkloads()) {
      const received = [...names(workload.env), ...names(workload.secrets), ...workload.startEnv];
      for (const name of ['BETTER_AUTH_SECRET', 'ACS_CONNECTION_STRING', 'ACS_ENDPOINT']) {
        expect(received, `${workload.name} does not receive ${name}`).not.toContain(name);
      }
      for (const entry of workload.env.filter((candidate) => candidate['name'] === 'NODE_ENV')) {
        expect(entry['value'], `${workload.name}: NODE_ENV`).not.toBe('test');
      }
    }
    const check = await loadCheck();
    expect(check.RETIRED_VARIABLES).toContain('ACS_ENDPOINT');
    expect(check.checkRetiredVariables(readManifest())).toEqual([]);
    const cases: { where: string; field: string; manifest: unknown }[] = [
      {
        where: SCRATCH_JOB,
        field: 'env',
        manifest: scratchWorkloads({ env: env('OTEL_SERVICE_NAME', 'ACS_ENDPOINT') }),
      },
      {
        where: SCRATCH_APP,
        field: 'secrets',
        manifest: scratchWorkloads({}, { secrets: secrets('BETTER_AUTH_SECRETS', 'ACS_ENDPOINT') }),
      },
      {
        where: SCRATCH_JOB,
        field: 'startEnv',
        manifest: scratchWorkloads({ startEnv: ['ACS_ENDPOINT'] }),
      },
    ];
    for (const { where, field, manifest } of cases) {
      const problems = check.checkRetiredVariables(manifest);
      expectProblem(problems, where, 'ACS_ENDPOINT', field);
      expectNoValue(problems);
    }
  });

  it('retired variables and the test environment are never configured: the mount switch defaults to off, one placeholder from a root variable that each environment file sets to its declared stage', () => {
    const mountName = solePlaceholder(envValue(apiApp(), 'MOUNT_IDENTITY_ROUTES'));
    expect(mountName, 'tayzu-api: MOUNT_IDENTITY_ROUTES is one placeholder').toBeDefined();
    const source = apiPlaceholderSource(mountName ?? '<mount>');
    const rootVariable = /^var\.([A-Za-z_][\w-]*)$/.exec(squash(source?.rootExpression ?? ''))?.[1];
    expect(rootVariable, 'the root sets the mount input from a root variable').toBeDefined();
    const declared = blockOf(moduleBlocks(''), 'variable', rootVariable ?? '<variable>');
    expect(squash(assignments(declared?.body ?? '').get('default') ?? '')).toBe('false');
    for (const { file, values } of tfvarsFiles()) {
      expect(
        values[rootVariable ?? '<variable>'],
        `${file} sets the mount switch to its declared stage`,
      ).toBe(stageOf(file).mount_identity_routes);
    }
  });
});

/**
 * `049` task 2.5 (design D3), scenario "The API receives the reset response time": **WHEN** an
 * environment's API configuration is evaluated **THEN** it receives that environment's
 * password-reset minimum response time. The bounds are `loadConfig`'s, an integer in 1..5000.
 */
const RESET_RESPONSE = 'PASSWORD_RESET_MIN_RESPONSE_MS';
const RESET_RESPONSE_ROOT_VARIABLE = 'password_reset_min_response_ms';

describe("infra/workloads.json: the reset route's minimum response time (049 task 2.5, D3)", () => {
  it('The API receives the reset response time', async () => {
    const template = envValue(apiApp(), RESET_RESPONSE);
    const name = solePlaceholder(template);
    expect(name, `${API_APP}: ${RESET_RESPONSE} is exactly one placeholder`).toBeDefined();
    const source = apiPlaceholderSource(name ?? '<placeholder>');
    expect(source?.mapping, 'mapped unchanged').toBe(`var.${source?.input ?? '<input>'}`);
    expect(source?.rootExpression).toBe(`var.${RESET_RESPONSE_ROOT_VARIABLE}`);
    const input = blockOf(moduleBlocks(CONTAINERS_DIR), 'variable', source?.input ?? '<input>');
    expect(assignments(input?.body ?? '').get('type'), 'the containers input').toBe('number');

    const { loadConfig } = await import('./config.js');
    for (const { file, values } of tfvarsFiles()) {
      const expected = values[RESET_RESPONSE_ROOT_VARIABLE];
      expect(typeof expected, `${file} sets ${RESET_RESPONSE_ROOT_VARIABLE}`).toBe('number');
      const config = loadConfig({
        ...resolvedApiEnvironment(SAMPLE_HOST),
        [RESET_RESPONSE]: String(expected),
      });
      expect(config.passwordResetMinResponseMs, file).toBe(expected);
    }
  });

  it('the root variable refuses what loadConfig refuses: anything but an integer in 1..5000', async () => {
    const { loadConfig } = await import('./config.js');
    const root = loadModule(INFRA_DIR);
    const body = root.blocks.find(
      ({ type, labels }) => type === 'variable' && labels[0] === RESET_RESPONSE_ROOT_VARIABLE,
    )?.body;
    if (body === undefined) throw new Error(`no root variable ${RESET_RESPONSE_ROOT_VARIABLE}`);
    expect(attribute(body, 'type')?.source).toBe('number');
    const conditions = childBlocks(body, 'validation').flatMap(
      (validation) => attribute(validation.body, 'condition') ?? [],
    );
    for (const value of [-1, 0, 1, 1.5, 400, 5000, 5001]) {
      const accepted = conditions.every(
        ({ expression }) =>
          evaluate(expression, {
            module: root,
            variables: { [RESET_RESPONSE_ROOT_VARIABLE]: value },
          }) === true,
      );
      expect(accepted, String(value)).toBe([1, 400, 5000].includes(value));
      const load = (): unknown =>
        loadConfig({ ...resolvedApiEnvironment(SAMPLE_HOST), [RESET_RESPONSE]: String(value) });
      if (accepted) expect(load, String(value)).not.toThrow();
      else expect(load, String(value)).toThrow(RESET_RESPONSE);
    }
  });
});

// ---------------------------------------------------------------------------
// The two workers (004 task 9.3, design D1, D2, D11; 006 task 10.4, design D1, D10, D11).
// ---------------------------------------------------------------------------

/*
 * Scenario "What the worker can reach" (004 `specs/platform-deployment/spec.md`): "WHEN the
 * infrastructure is planned THEN the worker has no ingress and no secret of sessions, email or
 * migrations". The ingress is in `infra-containers.test.ts`.
 *
 * D11: "Each process gets only what it uses, and does not start if it receives a secret of the
 * other. The worker has the id of the App and its private key [...]. The API [...] has the slug, the
 * client id, the client secret and the secret of the webhook, and never the private key" (Q13).
 *
 * Requirement "The worker of workflows" (006): "Only it MUST have the private key of the secrets of the
 * organizations. The key that signs the tokens of the reports MUST be used for nothing else." Scenario
 * "What each process receives": "WHEN the API receives the private key of the secrets, or the worker of
 * workflows receives a secret of the GitHub App THEN that process does not start", so the manifest
 * gives neither to them.
 */
function workerApp({ app }: WorkerInfra): Workload {
  const worker = appOf(app);
  if (worker === undefined) throw new Error(`infra/workloads.json has no app ${app}`);
  return worker;
}

function vaultSecretsOf(workload: Workload | undefined): Record<string, unknown> {
  return Object.fromEntries(
    (workload?.secrets ?? []).map((entry) => [String(entry['name']), entry['keyVaultSecret']]),
  );
}

/** The values map of a worker: what it has, with its locals expanded. */
function workerValues({ label }: WorkerInfra): string {
  const containers = moduleBlocks(CONTAINERS_DIR);
  const resource = blockOf(containers, 'resource', 'azurerm_container_app', label);
  if (resource === undefined) throw new Error(`no azurerm_container_app.${label}`);
  return expandLocals(`local.${valuesMapOf(resource) ?? '<none>'}`, moduleLocals(containers));
}

/** The root expression of a placeholder of a worker. */
function workerPlaceholderRoot(spec: WorkerInfra, name: string | undefined): string {
  const input = new RegExp(`^\\s*${name ?? '<none>'}\\s*=\\s*var\\.(\\w+)\\s*$`, 'm').exec(
    workerValues(spec),
  )?.[1];
  const root = blockOf(moduleBlocks(''), 'module', 'containers');
  return squash(assignments(root?.body ?? '').get(input ?? '<none>') ?? '');
}

/** The variables that each workload receives and `wanted` accepts; without those with none. */
function receivedWhere(wanted: (name: string) => boolean): Record<string, string[]> {
  return Object.fromEntries(
    manifestWorkloads()
      .map((workload) => [workload.name, sorted(receivedNames(workload).filter(wanted))] as const)
      .filter(([, variables]) => variables.length > 0),
  );
}

describe.each(WORKERS)(
  'infra/workloads.json: the worker $app (004 task 9.3, 006 task 10.4)',
  (spec) => {
    it('What the worker can reach: its secrets are its two database addresses and its own keys', () => {
      expect(vaultSecretsOf(workerApp(spec))).toEqual(spec.secrets);
    });

    it('What the worker can reach: it receives no other variable of sessions, email, migrations, the purge, GitHub or the workflows', () => {
      const worker = workerApp(spec);
      // NODE_ENV is free here: another test of this file refuses any value but production.
      expect(sorted(names(worker.env).filter((name) => name !== 'NODE_ENV'))).toEqual(
        sorted([...PLATFORM_VARIABLES, ...spec.plainVariables]),
      );
      expect(worker.startEnv).toEqual([]);
      expect(envValue(worker, 'OTEL_SERVICE_NAME')).toBe(spec.app);
    });

    it('its command is the one of its package script', () => {
      expect(readPackage('apps/api').scripts[spec.script]).toBe(`tsx ${spec.file}`);
      const manifest = readManifest();
      const apps = isRecord(manifest) ? manifest['apps'] : undefined;
      const entry = isRecord(apps) ? apps[spec.app] : undefined;
      expect(isRecord(entry) ? [entry['script'], entry['command']] : undefined).toEqual([
        spec.script,
        ['--import', 'tsx', spec.file],
      ]);
    });

    it('its placeholders are resolved', () => {
      const reachable = workerValues(spec);
      const placeholders = workerApp(spec).env.flatMap((entry) =>
        typeof entry['value'] === 'string' ? placeholdersOf(entry['value']) : [],
      );
      expect(placeholders).not.toEqual([]);
      for (const name of new Set(placeholders)) {
        // `environment` and the like are keys of a `for` over `{ name = value }`.
        expect(reachable, `the worker's values map has ${name}`).toMatch(
          new RegExp(`^\\s*${name}\\s*=(?![=>])`, 'm'),
        );
      }
    });
  },
);

describe('infra/workloads.json: what the API and each worker receive (004 D2, D11; 006 D10, D11)', () => {
  it('only the API and the integrations worker receive a variable of GitHub, and only the worker the address of its role', () => {
    const found = receivedWhere(
      (name) => name.startsWith('GITHUB_') || name === 'INTEGRATIONS_DATABASE_URL',
    );
    expect(found).toEqual({
      [API_APP]: sorted([
        ...Object.keys(API_GITHUB_PLAIN_VARIABLES),
        ...Object.keys(API_GITHUB_SECRETS),
      ]),
      [INTEGRATIONS_WORKER.app]: [
        'GITHUB_APP_ID',
        'GITHUB_APP_PRIVATE_KEY',
        'INTEGRATIONS_DATABASE_URL',
      ],
    });
    expect(vaultSecretsOf(apiApp())).toMatchObject(API_GITHUB_SECRETS);
  });

  it.each(Object.entries(API_GITHUB_PLAIN_VARIABLES))(
    '%s is one placeholder, from the root variable %s',
    (variable, input) => {
      const name = solePlaceholder(envValue(apiApp(), variable));
      expect(name, `${API_APP}: ${variable} is one placeholder`).toBeDefined();
      expect(squash(apiPlaceholderSource(name ?? '<none>')?.rootExpression ?? '')).toBe(
        `var.${input}`,
      );
      expect(blockOf(moduleBlocks(''), 'variable', input), `variable "${input}"`).toBeDefined();
    },
  );

  it('the id of the App is the root variable github_app_id', () => {
    const id = solePlaceholder(envValue(workerApp(INTEGRATIONS_WORKER), 'GITHUB_APP_ID'));
    expect(workerPlaceholderRoot(INTEGRATIONS_WORKER, id)).toBe('var.github_app_id');
    expect(blockOf(moduleBlocks(''), 'variable', 'github_app_id')).toBeDefined();
  });

  it('What each process receives: only the workflows worker has the private key of the secrets and the address of its role, and no other workload has a key of the workflows but the API', () => {
    const found = receivedWhere((name) => name.startsWith('WORKFLOW'));
    expect(found).toEqual({
      [API_APP]: sorted(Object.keys(API_WORKFLOW_SECRETS)),
      [WORKFLOWS_WORKER.app]: sorted([
        ...Object.keys(WORKFLOWS_WORKER.secrets).filter((name) => name !== 'DATABASE_URL'),
        'WORKFLOW_CALLBACK_BASE_URL',
      ]),
    });
    expect(vaultSecretsOf(apiApp())).toMatchObject(API_WORKFLOW_SECRETS);
  });

  it('the workflows worker sends its reports to the public origin of the API', () => {
    const origin = envValue(workerApp(WORKFLOWS_WORKER), 'WORKFLOW_CALLBACK_BASE_URL');
    expect(origin).toBeDefined();
    expect(origin).toBe(envValue(apiApp(), 'BETTER_AUTH_URL'));
    const [host] = placeholdersOf(origin ?? '');
    expect(workerPlaceholderRoot(WORKFLOWS_WORKER, host)).toBe(
      squash(apiPlaceholderSource(host ?? '<none>')?.rootExpression ?? '<none>'),
    );
  });

  it('What each process receives: the API starts with the keys of its manifest entry, and not with the private key', async () => {
    const { loadConfig } = await import('./config.js');
    const environment = resolvedApiEnvironment(SAMPLE_HOST);
    expect(loadConfig(environment).workflowKeys).toBeDefined();
    expect(() =>
      loadConfig({ ...environment, WORKFLOW_SECRETS_PRIVATE_KEY: GENERIC_SAMPLE }),
    ).toThrow('WORKFLOW_SECRETS_PRIVATE_KEY');
  });

  it('the API starts with the App of GitHub and without it, and then GitHub is not available (D2)', async () => {
    const { loadConfig } = await import('./config.js');
    expect(loadConfig(resolvedApiEnvironment(SAMPLE_HOST)).github).toBeUndefined();

    const received = [...names(apiApp()?.env ?? []), ...names(apiApp()?.secrets ?? [])];
    const github = Object.fromEntries(
      received.filter((name) => name.startsWith('GITHUB_')).map((name) => [name, GENERIC_SAMPLE]),
    );
    const config = loadConfig(resolvedApiEnvironment(SAMPLE_HOST, github)).github;
    expect(config?.appSlug).toBe(GENERIC_SAMPLE);
  });
});
