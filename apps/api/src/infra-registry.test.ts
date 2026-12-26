/**
 * `046` task 5.5 (design D2, D5; Resolved decisions Q39, Q46, Q75, Q76, Q77): the registry.
 * D5: "**Registry** (Q39): Azure Container Registry Standard with a public endpoint, because
 * GitHub-hosted runners push to it; admin user and anonymous pull off, so it accepts only
 * Entra tokens. Push only through the pipeline's federated release identity (`AcrPush`, its
 * one push assignment); pull only through the workloads' managed identities (`AcrPull`)." The
 * workloads are D5's nine, "`api`, `otel-collector`, `migrate`, `backfill`, `reconcile`,
 * `reversal`, `purge`, `purge-warning`, `rate-limit-prune`", each with "`AcrPull` on the
 * registry", and since task 10a.5 (design D19, Q101) the orphan-marker check's
 * `orphan-marker-check`, which holds `AcrPull` like every workload. The IaC declares "the release identity's `AcrPush` [...], whose principal ids it
 * reads from the required, uncommitted root variables `release_identity_principal_id` and
 * `maintenance_identity_principal_id`, set in `049` as `TF_VAR_*`" (Q76). Q77: the registry
 * "stays Standard and carries the seven inline skips, each with its reason".
 *
 * Task 5.5 Verify: policies `TAYZU_ACR_001` (admin user and anonymous pull off on a registry
 * with a public endpoint), `TAYZU_ACR_002` (exactly one `AcrPush` assignment, to the
 * pipeline's federated release identity) and `TAYZU_ACR_003` (`AcrPull` only to the
 * workloads' managed identities, and no other role on the registry).
 *
 * ## Contract (red phase: `infra/modules/identities` is a stub and the root declares no registry)
 *
 * - Policies, YAML under `infra/__fixtures__/checkov` (D2), each grading only its subject
 *   type (a `filter` condition):
 *   - `TAYZU_ACR_001`: every `azurerm_container_registry` declares `admin_enabled = false`
 *     and `anonymous_pull_enabled = false`, and has no `azurerm_container_registry_token`
 *     or `azurerm_container_registry_scope_map` connected (a token is a password
 *     credential, so with one the registry would not accept "only Entra tokens");
 *   - `TAYZU_ACR_002`: every `azurerm_role_assignment` with `role_definition_name =
 *     "AcrPush"` is scoped to a registry, is not to a workload identity and declares
 *     `principal_type = "ServicePrincipal"` (Q46);
 *   - `TAYZU_ACR_003`: every `AcrPull` assignment is scoped to a registry, to an
 *     `azurerm_user_assigned_identity`, with `principal_type = "ServicePrincipal"`; every
 *     assignment connected to a registry names `AcrPull` or `AcrPush` in
 *     `role_definition_name`.
 * - The layout (Checkov makes no connection across modules): the registry, the workload
 *   identities and every role assignment on the registry in the `identities` module,
 *   `module.identities` of the root:
 *   - `azurerm_container_registry.this`: `sku = "Standard"`, `admin_enabled = false`,
 *     `anonymous_pull_enabled = false`, `public_network_access_enabled = true` (Q39), its
 *     name `tayzu${var.environment}acr` passed from the root, its location the root region
 *     (`TAYZU_NET_006` of `infra-network.test.ts` covers the location of every resource);
 *   - `azurerm_user_assigned_identity.workload`, `for_each` over the twelve workload names, each
 *     named `tayzu-<name>-id`;
 *   - `azurerm_role_assignment.acr_pull`, `for_each` over the same names, `AcrPull`, scope
 *     `azurerm_container_registry.this.id`, principal
 *     `azurerm_user_assigned_identity.workload[each.key].principal_id`, `principal_type =
 *     "ServicePrincipal"`;
 *   - `azurerm_role_assignment.acr_push`, one (no `for_each` or `count`), `AcrPush`, scope
 *     the registry, `principal_id` from the root's `release_identity_principal_id`,
 *     `principal_type = "ServicePrincipal"`.
 * - Root variables `release_identity_principal_id` and `maintenance_identity_principal_id`
 *   (Q76), in `infra/*.tf`: `type = string`, no default, a `validation` whose condition is
 *   `length(var.<name>) > 0`, a description that says the value is never committed and is
 *   supplied in 049 as `TF_VAR_<name>`; absent from every environment file; both passed to
 *   `module "identities"` as `<name> = var.<name>`, which declares both as variables (the
 *   maintenance one is consumed by a later task).
 * - Zero failed checks for each policy with each environment's variables file.
 * - Not vacuous: `TAYZU_ACR_001` evaluates exactly the one registry; `TAYZU_ACR_002`
 *   evaluates exactly one `AcrPush` assignment, `acr_push` ("its one push assignment": YAML
 *   cannot count, so this file counts the `AcrPush` assignments the policy evaluates);
 *   `TAYZU_ACR_003` passes exactly the twelve `acr_pull` instances, each naming its identity's
 *   `principal_id`, and the assignments scoped to the registry are exactly those twelve and
 *   `acr_push`.
 * - "From a variable", which a value check cannot see (an unset variable renders as unknown,
 *   and Checkov reports nothing for a condition on it): each environment is scanned again
 *   with a copy of its variables file with sentinel principal ids, against the fixture policy
 *   `__fixtures__/checkov-acr-002/sentinel-checks/TAYZU_ACR_902.yaml` (every AcrPush to the
 *   release sentinel), and with a sentinel `environment`, against
 *   `__fixtures__/checkov-acr-001/sentinel-checks/TAYZU_ACR_901.yaml` (Standard, public
 *   endpoint, named `tayzusentinelacr`). The identities' names are the fixture probe
 *   `__fixtures__/checkov-acr-003/probe-checks/TAYZU_ACR_903.yaml`.
 * - Skips (Q77): the registry carries exactly the inline skips `CKV_AZURE_139` (its reason
 *   citing Q39) and `CKV_AZURE_233`, `CKV_AZURE_237`, `CKV_AZURE_167`, `CKV_AZURE_165`,
 *   `CKV_AZURE_164`, `CKV_AZURE_166` (each citing Q77); the only skips under `infra/` are
 *   those seven and the database server's `CKV_AZURE_136` and `CKV2_AZURE_57`; no Checkov
 *   configuration file or command-line skip; and with each environment's variables file
 *   none of the seven built-in checks fails or passes the registry (it is skipped).
 * - Self-tests over `__fixtures__/checkov-acr-00{1,2,3}/` (never part of `infra/`): each
 *   policy and fixture probe fails each bad resource and passes each good one; the seven
 *   built-in checks fail a Standard registry with a public endpoint and no skip; the count,
 *   the principal reading and the scope reading catch what the YAML cannot.
 * - The pinned Checkov cannot run: the test fails with the runner's message, never skips
 *   (D2; the runner's own failure tests are in `infra-network.test.ts`).
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isRecord, safeCopy } from '../../../scripts/ci/safe-json.js';
import {
  CHECKOV_EXTERNAL_CHECKS_DIR,
  describeResult,
  environmentVarFiles,
  INFRA_DIR,
  outcomeOf,
  registeredPolicyIds,
  REPO_ROOT,
  runCheckov,
  type CheckovPolicyOutcome,
  type CheckovReport,
  type CheckovResult,
} from './__fixtures__/checkov-runner.js';
import { codeLines, selectedIds, SWITCH_POLICY } from './__fixtures__/infra-check-selection.js';

const REGISTRY_TYPE = 'azurerm_container_registry';
const ROLE_ASSIGNMENT = 'azurerm_role_assignment';
const IDENTITY_TYPE = 'azurerm_user_assigned_identity';

const POLICIES = [
  {
    id: 'TAYZU_ACR_001',
    about: 'admin user and anonymous pull off, no token',
  },
  {
    id: 'TAYZU_ACR_002',
    about: 'AcrPush only on the registry, to a service principal that is not a workload',
  },
  {
    id: 'TAYZU_ACR_003',
    about: 'AcrPull only to workload identities, only AcrPull and AcrPush on the registry',
  },
] as const;

type RegistryPolicyId = (typeof POLICIES)[number]['id'];

const POLICY_IDS: readonly RegistryPolicyId[] = POLICIES.map(({ id }) => id);

/** Q77: the built-in checks a Standard registry with a public endpoint fails, and why. */
const REGISTRY_SKIPS: readonly { readonly id: string; readonly decision: string }[] = [
  { id: 'CKV_AZURE_139', decision: 'Q39' },
  { id: 'CKV_AZURE_233', decision: 'Q77' },
  { id: 'CKV_AZURE_237', decision: 'Q77' },
  { id: 'CKV_AZURE_167', decision: 'Q77' },
  { id: 'CKV_AZURE_165', decision: 'Q77' },
  { id: 'CKV_AZURE_164', decision: 'Q77' },
  { id: 'CKV_AZURE_166', decision: 'Q77' },
];

const BUILT_IN_IDS: readonly string[] = REGISTRY_SKIPS.map(({ id }) => id);

/** The skips of task 5.1 on the database server (D4, Q7, Q70). */
const DATABASE_SKIPS: readonly string[] = ['CKV_AZURE_136', 'CKV2_AZURE_57'];

/**
 * D5: "One user-assigned managed identity per workload", and D19's orphan-marker check, whose
 * identity holds `AcrPull` like every workload (task 10a.5, Q101).
 */
const WORKLOADS: readonly string[] = [
  'api',
  'otel-collector',
  'migrate',
  'backfill',
  'reconcile',
  'reversal',
  'purge',
  'purge-warning',
  'rate-limit-prune',
  'orphan-marker-check',
  // `004` task 9.3.
  'integrations-worker',
  // `006` task 10.4.
  'workflows-worker',
];

const REGISTRY = `module.identities.${REGISTRY_TYPE}.this`;
const ACR_PUSH = `module.identities.${ROLE_ASSIGNMENT}.acr_push`;

function acrPull(workload: string): string {
  return `module.identities.${ROLE_ASSIGNMENT}.acr_pull["${workload}"]`;
}

function workloadIdentity(workload: string): string {
  return `module.identities.${IDENTITY_TYPE}.workload["${workload}"]`;
}

/** Q76: the pipeline identities' principal ids, required and never committed. */
const RELEASE_VARIABLE = 'release_identity_principal_id';
const MAINTENANCE_VARIABLE = 'maintenance_identity_principal_id';
const PIPELINE_VARIABLES: readonly string[] = [RELEASE_VARIABLE, MAINTENANCE_VARIABLE];

/**
 * Principal ids no environment has. Not GUID-shaped on purpose: Checkov 3.4.6 evaluates a
 * GUID literal as an arithmetic expression.
 */
const SENTINEL_RELEASE = 'tayzu-sentinel-release-identity';
const SENTINEL_MAINTENANCE = 'tayzu-sentinel-maintenance-identity';

/** An environment name no environment has; the registry is then `tayzusentinelacr`. */
const SENTINEL_ENVIRONMENT = 'sentinel';
const SENTINEL_REGISTRY_NAME = `tayzu${SENTINEL_ENVIRONMENT}acr`;

const SHAPE_PROBE = 'TAYZU_ACR_901';
const PRINCIPAL_SENTINEL = 'TAYZU_ACR_902';
const NAME_PROBE = 'TAYZU_ACR_903';

const FIXTURES_ROOT = fileURLToPath(new URL('./__fixtures__/', import.meta.url));
const SHAPE_CHECKS_DIR = join(FIXTURES_ROOT, 'checkov-acr-001', 'sentinel-checks');
const PRINCIPAL_CHECKS_DIR = join(FIXTURES_ROOT, 'checkov-acr-002', 'sentinel-checks');
const NAME_CHECKS_DIR = join(FIXTURES_ROOT, 'checkov-acr-003', 'probe-checks');

const INFRA_CHECK_SCRIPT = join(REPO_ROOT, 'scripts', 'ci', 'infra-check.sh');

/** 049 Q21: the one policy left out of a scan is the one that has a scan of its own. */
const SKIP_SWITCH = '--skip-check "$SWITCH_POLICY"';
const SWITCH_SELECTION = { skipped: [SWITCH_POLICY], alone: [SWITCH_POLICY] };

function checkovSelection(script: string): { skipped: string[]; alone: string[] } {
  return { skipped: selectedIds(script, '--skip-check'), alone: selectedIds(script, '--check') };
}
const IDENTITIES_DIR = join(INFRA_DIR, 'modules', 'identities');

/** Each Checkov container takes about 10 s to start; the runs go in parallel. */
const CHECKOV_TIMEOUT_MS = 300_000;

const ENVIRONMENTS = environmentVarFiles();
const environmentNames = ENVIRONMENTS.map(({ environment }) => environment);

function fixtureDir(policy: RegistryPolicyId): string {
  return join(FIXTURES_ROOT, `checkov-acr-${policy.slice(-3)}`);
}

function fixtureVarFile(policy: RegistryPolicyId): string {
  return join(fixtureDir(policy), 'fixture.tfvars.json');
}

function unsafeKey(): never {
  throw new Error('a variables file holds an unsafe key (__proto__, constructor or prototype)');
}

function readJsonObject(path: string): Record<string, unknown> {
  const copy = safeCopy(JSON.parse(readFileSync(path, 'utf8')) as unknown, unsafeKey);
  if (!isRecord(copy)) throw new Error(`${path} is not a JSON object`);
  return copy;
}

/** A copy of a variables file with `overrides` set, written under `dir`. */
function writeVarFileCopy(
  source: string,
  dir: string,
  suffix: string,
  overrides: Readonly<Record<string, unknown>>,
): string {
  const target = join(dir, basename(source).replace(/\.tfvars\.json$/, `.${suffix}.tfvars.json`));
  writeFileSync(target, JSON.stringify({ ...readJsonObject(source), ...overrides }));
  return target;
}

const PRINCIPAL_SENTINELS = {
  [RELEASE_VARIABLE]: SENTINEL_RELEASE,
  [MAINTENANCE_VARIABLE]: SENTINEL_MAINTENANCE,
};

/**
 * The resource type of a Checkov address: the segment before the resource name, for
 * example `azurerm_role_assignment` in `module.identities.azurerm_role_assignment.acr_pull["api"]`.
 */
function resourceType(address: string): string {
  const match = /([a-z0-9_]+)\.[^.[]+(?:\[[^\]]*\])?$/.exec(address);
  return match?.[1] ?? '';
}

function ofType(results: readonly CheckovResult[], type: string): CheckovResult[] {
  return results.filter((result) => resourceType(result.resource) === type);
}

function resources(results: readonly CheckovResult[]): string[] {
  return [...new Set(results.map((result) => result.resource))].sort();
}

function evaluated(outcome: CheckovPolicyOutcome): CheckovResult[] {
  return [...outcome.passed, ...outcome.failed];
}

/** The resource's body, its header line excluded. */
function body(result: CheckovResult): string {
  return result.code.split('\n').slice(1).join('\n');
}

/** The literal `role_definition_name` of a role assignment, if any. */
function roleName(result: CheckovResult): string | undefined {
  return /^\s*role_definition_name\s*=\s*"([^"\n]*)"\s*$/m.exec(body(result))?.[1];
}

/** The role assignments among `results` that name `role`, by address. */
function assignmentsOf(results: readonly CheckovResult[], role: string): string[] {
  return resources(ofType(results, ROLE_ASSIGNMENT).filter((result) => roleName(result) === role));
}

/** The assignment's `scope` references a registry's id. */
function isRegistryScoped(result: CheckovResult): boolean {
  return /^\s*scope\s*=\s*azurerm_container_registry\.[A-Za-z0-9_-]+\.id\s*$/m.test(body(result));
}

/** The assignment's `principal_id` is a user-assigned identity's `principal_id`. */
function namesIdentityPrincipal(result: CheckovResult): boolean {
  return /^\s*principal_id\s*=\s*azurerm_user_assigned_identity\.[A-Za-z0-9_-]+(?:\[[^\]\n]*\])?\.principal_id\s*$/m.test(
    body(result),
  );
}

/** The `for_each` key of an address, for example `api` in `acr_pull["api"]`. */
function forEachKey(address: string): string | undefined {
  return /\["([^"]*)"\]$/.exec(address)?.[1];
}

// ---------------------------------------------------------------------------
// HCL text, for what Checkov's results do not carry (variables, module calls, skips).
// ---------------------------------------------------------------------------

/** Every `.tf` file under `dir` (recursive), skipping `.terraform` directories. */
function tfFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '.terraform' ? [] : tfFiles(full);
    return full.endsWith('.tf') ? [full] : [];
  });
}

/** The `.tf` files directly in `dir` (one module, not its children). */
function moduleFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith('.tf'))
    .map((file) => join(dir, file));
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
  readonly kind: string;
  readonly labels: readonly string[];
  /** The block's body, brace-matched. */
  readonly body: string;
}

/** The top-level blocks of an HCL text (comments kept), bodies brace-matched. */
function hclBlocks(text: string): HclBlock[] {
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
      else if (char === '#' || (char === '/' && text[i + 1] === '/')) {
        while (i < text.length && text[i] !== '\n') i += 1;
      } else if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
    }
    blocks.push({
      kind: match[1] ?? '',
      labels: [...(match[2] ?? '').matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? ''),
      body: text.slice(start, i - 1),
    });
  }
  return blocks;
}

function blocksOf(files: readonly string[]): HclBlock[] {
  return files.flatMap((file) => hclBlocks(readFileSync(file, 'utf8')));
}

function findBlock(
  blocks: readonly HclBlock[],
  kind: string,
  ...labels: string[]
): HclBlock | undefined {
  return blocks.find(
    (block) =>
      block.kind === kind &&
      block.labels.length === labels.length &&
      block.labels.every((label, i) => label === labels[i]),
  );
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The root module's blocks (`infra/*.tf`, not the modules). */
function rootBlocks(): HclBlock[] {
  return blocksOf(moduleFiles(INFRA_DIR));
}

/** One inline Checkov skip: where it is, which resource it is in, and its reason. */
interface InlineSkip {
  readonly file: string;
  /** `<type>.<name>` of the enclosing top-level block, or the block kind when not a resource. */
  readonly resource: string;
  readonly id: string;
  readonly reason: string;
}

/**
 * Checkov's skip comment, as its own `COMMENT_REGEX` reads it (`checkov:skip=` or
 * `bridgecrew:skip=`, an id, then an optional `:reason`).
 */
const SKIP_COMMENT = /(?:checkov|bridgecrew):skip=\s*([A-Za-z_\d]+)(?::([^\n]*))?/g;

/** Every inline skip of an HCL text, with the top-level block it sits in. */
function inlineSkips(file: string, text: string): InlineSkip[] {
  const skips: InlineSkip[] = [];
  let enclosing = '(top level)';
  for (const line of text.split('\n')) {
    const header = /^([a-z_]+)((?:[ \t]+"[^"]*")*)[ \t]*\{/.exec(line);
    if (header !== null) {
      const labels = [...(header[2] ?? '').matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? '');
      enclosing = header[1] === 'resource' ? labels.join('.') : (header[1] ?? '');
    }
    for (const match of line.matchAll(SKIP_COMMENT)) {
      skips.push({
        file,
        resource: enclosing,
        id: match[1] ?? '',
        reason: (match[2] ?? '').trim(),
      });
    }
  }
  return skips;
}

function realSkips(): InlineSkip[] {
  return tfFiles(INFRA_DIR).flatMap((path) =>
    inlineSkips(relativeToInfra(path), readFileSync(path, 'utf8')),
  );
}

function skipKey(skip: Pick<InlineSkip, 'file' | 'resource' | 'id'>): string {
  return `${skip.file} ${skip.resource} ${skip.id}`;
}

// ---------------------------------------------------------------------------
// The Checkov runs.
// ---------------------------------------------------------------------------

interface EnvironmentRuns {
  /** The three policies and the seven built-in checks with the environment's variables file. */
  readonly real: CheckovReport;
  /** `TAYZU_ACR_901` with the sentinel environment. */
  readonly shape: CheckovReport;
  /** `TAYZU_ACR_902` with the sentinel principal ids. */
  readonly principal: CheckovReport;
  /** `TAYZU_ACR_903` with the environment's variables file. */
  readonly names: CheckovReport;
}

interface FixtureRuns {
  readonly acr001: CheckovReport;
  readonly shape: CheckovReport;
  readonly acr002: CheckovReport;
  readonly principal: CheckovReport;
  readonly acr003: CheckovReport;
  readonly names: CheckovReport;
}

let scratch = '';
const runs = new Map<string, EnvironmentRuns>();
let fixtureRuns: FixtureRuns | undefined;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'tayzu-checkov-acr-'));
  const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
    const [real, shape, principal, names] = await Promise.all([
      runCheckov({ checks: [...POLICY_IDS, ...BUILT_IN_IDS], varFile: path }),
      runCheckov({
        checks: [SHAPE_PROBE],
        varFile: writeVarFileCopy(path, scratch, 'sentinel-environment', {
          environment: SENTINEL_ENVIRONMENT,
        }),
        externalChecksDir: SHAPE_CHECKS_DIR,
      }),
      runCheckov({
        checks: [PRINCIPAL_SENTINEL],
        varFile: writeVarFileCopy(path, scratch, 'sentinel-principals', PRINCIPAL_SENTINELS),
        externalChecksDir: PRINCIPAL_CHECKS_DIR,
      }),
      runCheckov({ checks: [NAME_PROBE], varFile: path, externalChecksDir: NAME_CHECKS_DIR }),
    ]);
    runs.set(environment, { real, shape, principal, names });
  });
  const fixtures = (async () => {
    const [acr001, shape, acr002, principal, acr003, names] = await Promise.all([
      runCheckov({
        checks: ['TAYZU_ACR_001', ...BUILT_IN_IDS],
        varFile: fixtureVarFile('TAYZU_ACR_001'),
        directory: fixtureDir('TAYZU_ACR_001'),
      }),
      runCheckov({
        checks: [SHAPE_PROBE],
        varFile: writeVarFileCopy(
          fixtureVarFile('TAYZU_ACR_001'),
          scratch,
          'fixture-sentinel-environment',
          { environment: SENTINEL_ENVIRONMENT },
        ),
        directory: fixtureDir('TAYZU_ACR_001'),
        externalChecksDir: SHAPE_CHECKS_DIR,
      }),
      runCheckov({
        checks: ['TAYZU_ACR_002'],
        varFile: fixtureVarFile('TAYZU_ACR_002'),
        directory: fixtureDir('TAYZU_ACR_002'),
      }),
      runCheckov({
        checks: [PRINCIPAL_SENTINEL],
        varFile: writeVarFileCopy(
          fixtureVarFile('TAYZU_ACR_002'),
          scratch,
          'fixture-sentinel-principals',
          PRINCIPAL_SENTINELS,
        ),
        directory: fixtureDir('TAYZU_ACR_002'),
        externalChecksDir: PRINCIPAL_CHECKS_DIR,
      }),
      runCheckov({
        checks: ['TAYZU_ACR_003'],
        varFile: fixtureVarFile('TAYZU_ACR_003'),
        directory: fixtureDir('TAYZU_ACR_003'),
      }),
      runCheckov({
        checks: [NAME_PROBE],
        varFile: fixtureVarFile('TAYZU_ACR_003'),
        directory: fixtureDir('TAYZU_ACR_003'),
        externalChecksDir: NAME_CHECKS_DIR,
      }),
    ]);
    fixtureRuns = { acr001, shape, acr002, principal, acr003, names };
  })();
  await Promise.all([...environmentRuns, fixtures]);
}, CHECKOV_TIMEOUT_MS);

afterAll(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
});

function envRuns(environment: string): EnvironmentRuns {
  const found = runs.get(environment);
  if (found === undefined) throw new Error(`no Checkov run of the registry for ${environment}`);
  return found;
}

function fixtures(): FixtureRuns {
  if (fixtureRuns === undefined) throw new Error('no Checkov run of the acr fixtures');
  return fixtureRuns;
}

const policyPairs = environmentNames.flatMap((environment) =>
  POLICIES.map((policy) => ({ environment, ...policy })),
);

const builtInPairs = environmentNames.flatMap((environment) =>
  REGISTRY_SKIPS.map((skip) => ({ environment, ...skip })),
);

const variablePairs = environmentNames.flatMap((environment) =>
  PIPELINE_VARIABLES.map((variable) => ({ environment, variable })),
);

describe('infra: the registry policies hold in both environments (046 D5, task 5.5)', () => {
  it.each(POLICY_IDS)('%s is a policy registered under infra/__fixtures__/checkov', (id) => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${id} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(id);
  });

  it.each(policyPairs)(
    '$environment: zero failed $id checks ($about) with the environment variables file',
    ({ environment, id }) => {
      const outcome = outcomeOf(envRuns(environment).real, id);
      expect(outcome.failed.map(describeResult), `resources failing ${id}`).toEqual([]);
    },
  );
});

describe('infra: the registry accepts only Entra tokens (046 D5, Q39, Q77, TAYZU_ACR_001)', () => {
  it.each(environmentNames)(
    `%s: TAYZU_ACR_001 evaluates exactly one registry, ${REGISTRY}, and passes it`,
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).real, 'TAYZU_ACR_001');
      expect(
        resources(ofType(evaluated(outcome), REGISTRY_TYPE)),
        `the registries TAYZU_ACR_001 evaluated (D5: one registry, in the identities module)`,
      ).toEqual([REGISTRY]);
      expect(resources(ofType(outcome.passed, REGISTRY_TYPE))).toEqual([REGISTRY]);
    },
  );

  it.each(environmentNames)(
    `%s: the registry is Standard with a public endpoint, named tayzu<environment>acr from the root (Q39; ${SHAPE_PROBE})`,
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).shape, SHAPE_PROBE);
      expect(
        outcome.failed.map(describeResult),
        `registries that are not Standard, have no public endpoint, or are not named ` +
          `${SENTINEL_REGISTRY_NAME} when environment is "${SENTINEL_ENVIRONMENT}"`,
      ).toEqual([]);
      expect(
        resources(ofType(outcome.passed, REGISTRY_TYPE)),
        `${SHAPE_PROBE} passed no registry: the root declares none, or does not name it from var.environment`,
      ).toEqual([REGISTRY]);
    },
  );

  it.each(builtInPairs)(
    '$environment: the built-in $id neither fails nor passes the registry: it is skipped inline ($decision)',
    ({ environment, id }) => {
      const report = envRuns(environment).real;
      expect(
        resources(ofType(evaluated(outcomeOf(report, 'TAYZU_ACR_001')), REGISTRY_TYPE)),
        'the registry exists',
      ).toEqual([REGISTRY]);
      const outcome = outcomeOf(report, id);
      expect(outcome.failed.map(describeResult), `resources failing ${id}`).toEqual([]);
      expect(
        resources(outcome.passed),
        `${id} evaluated the registry: it is not skipped`,
      ).not.toContain(REGISTRY);
    },
  );

  it('the registry carries exactly the seven inline skips of Q39 and Q77, each with its reason', () => {
    const skips = realSkips().filter(
      (skip) =>
        skip.file === 'modules/identities/main.tf' && skip.resource === `${REGISTRY_TYPE}.this`,
    );
    expect(
      skips.map(({ id }) => id).sort(),
      `the inline skips of ${REGISTRY_TYPE}.this in infra/modules/identities/main.tf`,
    ).toEqual([...BUILT_IN_IDS].sort());
    for (const { id, decision } of REGISTRY_SKIPS) {
      const skip = skips.find((found) => found.id === id);
      expect(skip?.reason ?? '', `the reason of the ${id} skip`).not.toEqual('');
      expect(skip?.reason ?? '', `the ${id} skip's reason cites ${decision}`).toMatch(
        new RegExp(`\\b${decision}\\b`),
      );
    }
  });

  it('the only Checkov skips under infra/ are the registry seven and the database server two', () => {
    const expected = [
      ...DATABASE_SKIPS.map((id) =>
        skipKey({
          file: 'modules/database/main.tf',
          resource: 'azurerm_postgresql_flexible_server.this',
          id,
        }),
      ),
      ...BUILT_IN_IDS.map((id) =>
        skipKey({ file: 'modules/identities/main.tf', resource: `${REGISTRY_TYPE}.this`, id }),
      ),
    ].sort();
    expect(realSkips().map(skipKey).sort()).toEqual(expected);
    for (const skip of realSkips()) {
      expect(skip.reason, `the reason of ${skipKey(skip)}`).not.toEqual('');
    }
  });

  it('no Checkov configuration file or command-line flag loses a check (049 Q21)', () => {
    for (const dir of [REPO_ROOT, INFRA_DIR]) {
      for (const name of ['.checkov.yaml', '.checkov.yml']) {
        expect(existsSync(join(dir, name)), `${join(dir, name)} exists`).toBe(false);
      }
    }
    const script = readFileSync(INFRA_CHECK_SCRIPT, 'utf8');
    // 049 Q21: the scan of the committed file leaves out TAYZU_APP_006 alone, and a second
    // scan, with workload_secrets_ready off, runs exactly that policy: no check is lost.
    expect(checkovSelection(script)).toEqual(SWITCH_SELECTION);
    expect(script).not.toMatch(/--soft-fail\b/);
  });

  it.each([
    [
      'a second policy in the same skip',
      SKIP_SWITCH,
      `--skip-check "${SWITCH_POLICY},CKV_AZURE_1"`,
    ],
    ['a second skip', SKIP_SWITCH, `${SKIP_SWITCH} --skip-check CKV_AZURE_1`],
    ['a skip without its matching --check', ' --check "$SWITCH_POLICY"', ''],
  ])('049 Q21: %s is refused', (_case, from, to) => {
    const script = readFileSync(INFRA_CHECK_SCRIPT, 'utf8');
    const mutated = codeLines(script)
      .join('\n')
      .replace(from, () => to);
    expect(mutated, 'the mutation changed the script').not.toEqual(codeLines(script).join('\n'));
    expect(checkovSelection(mutated)).not.toEqual(SWITCH_SELECTION);
  });
});

describe('infra: push only through the release identity (046 D5, Q46, Q75, Q76, TAYZU_ACR_002)', () => {
  it.each(environmentNames)(
    `%s: TAYZU_ACR_002 evaluates exactly one AcrPush assignment, ${ACR_PUSH}, and passes it`,
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).real, 'TAYZU_ACR_002');
      expect(
        assignmentsOf(evaluated(outcome), 'AcrPush'),
        'the AcrPush assignments of the root (D5: "its one push assignment")',
      ).toEqual([ACR_PUSH]);
      expect(assignmentsOf(outcome.passed, 'AcrPush')).toEqual([ACR_PUSH]);
    },
  );

  it.each(environmentNames)(
    `%s: the AcrPush principal is the root variable ${RELEASE_VARIABLE} (${PRINCIPAL_SENTINEL})`,
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).principal, PRINCIPAL_SENTINEL);
      expect(
        outcome.failed.map(describeResult),
        `AcrPush assignments whose principal does not follow ${RELEASE_VARIABLE} ` +
          '(a literal, or another variable)',
      ).toEqual([]);
      expect(
        assignmentsOf(outcome.passed, 'AcrPush'),
        `no AcrPush assignment took the sentinel value of ${RELEASE_VARIABLE}: the root does ` +
          'not pass it to the assignment',
      ).toEqual([ACR_PUSH]);
    },
  );

  it.each(PIPELINE_VARIABLES)(
    '%s is a required root variable with a non-empty validation, never committed (Q76)',
    (variable) => {
      const block = findBlock(rootBlocks(), 'variable', variable);
      expect(block, `no variable "${variable}" in infra/*.tf`).toBeDefined();
      const text = block?.body ?? '';
      const code = stripHclComments(text);
      expect(code, 'its type').toMatch(/^\s*type\s*=\s*string\s*$/m);
      expect(code, 'a default (Q76: required, no default)').not.toMatch(/^\s*default\s*=/m);
      expect(code, 'a validation that refuses an empty value').toMatch(
        new RegExp(
          `\\bvalidation\\s*\\{[^}]*\\bcondition\\s*=\\s*length\\(\\s*var\\.${escapeRegExp(variable)}\\s*\\)\\s*>\\s*0\\b`,
        ),
      );
      const description = /^\s*description\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/m.exec(code)?.[1] ?? '';
      expect(description, 'the description says it is never committed').toMatch(/never committed/i);
      expect(description, 'the description names its TF_VAR_ variable').toContain(
        `TF_VAR_${variable}`,
      );
      expect(description, 'the description says 049 supplies it').toMatch(/\b049\b/);
    },
  );

  it.each(variablePairs)(
    '$environment: the environment file does not commit $variable (Q76)',
    ({ environment, variable }) => {
      const path = ENVIRONMENTS.find((found) => found.environment === environment)?.path ?? '';
      expect(Object.keys(readJsonObject(path))).not.toContain(variable);
    },
  );

  it.each(PIPELINE_VARIABLES)(
    '%s is passed to the identities module, which declares it',
    (variable) => {
      const call = findBlock(rootBlocks(), 'module', 'identities');
      expect(call, 'no module "identities" in infra/*.tf').toBeDefined();
      const code = stripHclComments(call?.body ?? '');
      expect(code).toMatch(/^\s*source\s*=\s*"\.\/modules\/identities"\s*$/m);
      expect(code, `the module call passes ${variable}`).toMatch(
        new RegExp(
          `^\\s*${escapeRegExp(variable)}\\s*=\\s*var\\.${escapeRegExp(variable)}\\s*$`,
          'm',
        ),
      );
      expect(
        findBlock(blocksOf(moduleFiles(IDENTITIES_DIR)), 'variable', variable),
        `no variable "${variable}" in infra/modules/identities`,
      ).toBeDefined();
    },
  );

  it('the sentinel policy requires the sentinel value this test writes', () => {
    const text = readFileSync(join(PRINCIPAL_CHECKS_DIR, `${PRINCIPAL_SENTINEL}.yaml`), 'utf8');
    expect(text).toContain(`id: '${PRINCIPAL_SENTINEL}'`);
    expect(text).toContain(`value: '${SENTINEL_RELEASE}'`);
    expect(text).not.toContain(SENTINEL_MAINTENANCE);
  });
});

describe('infra: pull only by the workload identities, and no other role on the registry (046 D5, Q39, TAYZU_ACR_003)', () => {
  it.each(environmentNames)(
    '%s: TAYZU_ACR_003 passes exactly one AcrPull assignment per D5 workload',
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).real, 'TAYZU_ACR_003');
      expect(
        assignmentsOf(evaluated(outcome), 'AcrPull'),
        'the AcrPull assignments of the root',
      ).toEqual(WORKLOADS.map(acrPull).sort());
      expect(assignmentsOf(outcome.passed, 'AcrPull')).toEqual(WORKLOADS.map(acrPull).sort());
    },
  );

  it.each(environmentNames)(
    "%s: each AcrPull assignment names its workload identity's principal_id",
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).real, 'TAYZU_ACR_003');
      const pulls = ofType(evaluated(outcome), ROLE_ASSIGNMENT).filter(
        (result) => roleName(result) === 'AcrPull',
      );
      expect(pulls, 'no AcrPull assignment').not.toEqual([]);
      expect(
        pulls.filter((result) => !namesIdentityPrincipal(result)).map(describeResult),
        "AcrPull assignments whose principal_id is not a user-assigned identity's principal_id",
      ).toEqual([]);
    },
  );

  it.each(environmentNames)(
    '%s: the role assignments on the registry are exactly the twelve AcrPull and the one AcrPush',
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).real, 'TAYZU_ACR_003');
      expect(
        resources(ofType(evaluated(outcome), ROLE_ASSIGNMENT).filter(isRegistryScoped)),
        'the role assignments scoped to a registry',
      ).toEqual([...WORKLOADS.map(acrPull), ACR_PUSH].sort());
    },
  );

  it.each(environmentNames)(
    `%s: one user-assigned identity per D5 workload, named tayzu-<workload>-id (${NAME_PROBE})`,
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).names, NAME_PROBE);
      expect(
        outcome.failed.map(describeResult),
        'user-assigned identities not named for a D5 workload',
      ).toEqual([]);
      expect(resources(ofType(outcome.passed, IDENTITY_TYPE))).toEqual(
        WORKLOADS.map(workloadIdentity).sort(),
      );
    },
  );
});

interface SelfTestCase {
  readonly resource: string;
  readonly why: string;
}

type SelfTestId =
  RegistryPolicyId | typeof SHAPE_PROBE | typeof PRINCIPAL_SENTINEL | typeof NAME_PROBE;

const SELF_TESTS: Record<
  SelfTestId,
  {
    readonly report: () => CheckovReport;
    readonly passes: readonly SelfTestCase[];
    readonly fails: readonly SelfTestCase[];
  }
> = {
  TAYZU_ACR_001: {
    report: () => fixtures().acr001,
    passes: [
      {
        resource: `module.identities.${REGISTRY_TYPE}.this`,
        why: 'both off, declared, in a module',
      },
      { resource: `${REGISTRY_TYPE}.literal_name`, why: 'both off, declared' },
      { resource: `${REGISTRY_TYPE}.no_skips`, why: 'both off, with no skip' },
      { resource: `${REGISTRY_TYPE}.premium`, why: 'both off on Premium' },
      { resource: `${REGISTRY_TYPE}.private`, why: 'both off with no public endpoint' },
    ],
    fails: [
      { resource: `${REGISTRY_TYPE}.admin_on`, why: 'the admin user on' },
      { resource: `${REGISTRY_TYPE}.admin_unset`, why: 'the admin user left to the default' },
      { resource: `${REGISTRY_TYPE}.anonymous_pull_on`, why: 'anonymous pull on' },
      {
        resource: `${REGISTRY_TYPE}.anonymous_pull_unset`,
        why: 'anonymous pull left to the default',
      },
      { resource: `${REGISTRY_TYPE}.with_token`, why: 'a repository-scoped token' },
      { resource: `${REGISTRY_TYPE}.with_scope_map`, why: 'a scope map' },
    ],
  },
  TAYZU_ACR_901: {
    report: () => fixtures().shape,
    passes: [
      {
        resource: `module.identities.${REGISTRY_TYPE}.this`,
        why: 'Standard, public, named from the root environment',
      },
      {
        resource: `${REGISTRY_TYPE}.no_skips`,
        why: 'Standard, public, named from the environment',
      },
    ],
    fails: [
      { resource: `${REGISTRY_TYPE}.literal_name`, why: 'a literal name' },
      { resource: `${REGISTRY_TYPE}.premium`, why: 'Premium' },
      { resource: `${REGISTRY_TYPE}.private`, why: 'no public endpoint' },
      {
        resource: `${REGISTRY_TYPE}.public_access_unset`,
        why: 'the public endpoint left to the default',
      },
    ],
  },
  TAYZU_ACR_002: {
    report: () => fixtures().acr002,
    passes: [
      {
        resource: `module.identities.${ROLE_ASSIGNMENT}.acr_push`,
        why: 'the one push, in a module',
      },
      {
        resource: `module.identities.${ROLE_ASSIGNMENT}.acr_pull["api"]`,
        why: 'not an AcrPush assignment',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.second_push`,
        why: 'a second push (only the count fails it)',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.push_for_each["first"]`,
        why: 'a push through for_each (only the count fails it)',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.push_to_literal`,
        why: 'a literal principal (only the sentinel run fails it)',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.push_to_maintenance`,
        why: 'the maintenance identity (only the sentinel run fails it)',
      },
      { resource: `${ROLE_ASSIGNMENT}.pull`, why: 'not an AcrPush assignment' },
    ],
    fails: [
      { resource: `${ROLE_ASSIGNMENT}.push_to_workload_identity`, why: 'to a workload identity' },
      { resource: `${ROLE_ASSIGNMENT}.push_on_resource_group`, why: 'on the resource group' },
      { resource: `${ROLE_ASSIGNMENT}.push_to_user`, why: 'to a user' },
      {
        resource: `${ROLE_ASSIGNMENT}.push_principal_type_unset`,
        why: 'the principal type left out',
      },
    ],
  },
  TAYZU_ACR_902: {
    report: () => fixtures().principal,
    passes: [
      {
        resource: `module.identities.${ROLE_ASSIGNMENT}.acr_push`,
        why: 'the principal from the root variable through a module',
      },
      { resource: `${ROLE_ASSIGNMENT}.second_push`, why: 'the principal from the root variable' },
      { resource: `${ROLE_ASSIGNMENT}.pull`, why: 'not an AcrPush assignment' },
    ],
    fails: [
      { resource: `${ROLE_ASSIGNMENT}.push_to_literal`, why: 'a literal principal' },
      { resource: `${ROLE_ASSIGNMENT}.push_to_maintenance`, why: 'the maintenance identity' },
    ],
  },
  TAYZU_ACR_003: {
    report: () => fixtures().acr003,
    passes: [
      {
        resource: `module.identities.${ROLE_ASSIGNMENT}.acr_pull["api"]`,
        why: 'AcrPull to its workload identity, in a module',
      },
      {
        resource: `module.identities.${ROLE_ASSIGNMENT}.acr_pull["rate-limit-prune"]`,
        why: 'AcrPull to its workload identity, in a module',
      },
      { resource: `module.identities.${ROLE_ASSIGNMENT}.acr_push`, why: 'AcrPush on the registry' },
      { resource: `${ROLE_ASSIGNMENT}.pull_to_identity`, why: 'AcrPull to a workload identity' },
      {
        resource: `${ROLE_ASSIGNMENT}.pull_to_client_id`,
        why: "the identity's client id (only the principal reading fails it)",
      },
      { resource: `${ROLE_ASSIGNMENT}.push_on_registry`, why: 'AcrPush on the registry' },
      {
        resource: `${ROLE_ASSIGNMENT}.secrets_user_elsewhere`,
        why: 'a role elsewhere, to a workload identity',
      },
    ],
    fails: [
      { resource: `${ROLE_ASSIGNMENT}.pull_to_variable`, why: 'AcrPull to a variable principal' },
      { resource: `${ROLE_ASSIGNMENT}.pull_to_literal`, why: 'AcrPull to a literal principal' },
      {
        resource: `${ROLE_ASSIGNMENT}.pull_on_resource_group`,
        why: 'AcrPull on the resource group',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.pull_principal_type_unset`,
        why: 'AcrPull with the principal type left out',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.contributor_on_registry`,
        why: 'Contributor on the registry',
      },
      { resource: `${ROLE_ASSIGNMENT}.owner_on_registry`, why: 'Owner on the registry' },
      {
        resource: `${ROLE_ASSIGNMENT}.role_id_on_registry`,
        why: 'a role on the registry by its definition id only',
      },
    ],
  },
  TAYZU_ACR_903: {
    report: () => fixtures().names,
    passes: [
      { resource: workloadIdentity('api'), why: 'tayzu-api-id' },
      { resource: workloadIdentity('purge-warning'), why: 'tayzu-purge-warning-id' },
      { resource: `${IDENTITY_TYPE}.api`, why: 'tayzu-api-id' },
    ],
    fails: [{ resource: `${IDENTITY_TYPE}.misnamed`, why: 'tayzu-worker-id, no D5 workload' }],
  },
};

const SELF_TEST_IDS = Object.keys(SELF_TESTS) as SelfTestId[];

const selfTestPasses = SELF_TEST_IDS.flatMap((policy) =>
  SELF_TESTS[policy].passes.map((testCase) => ({ policy, ...testCase })),
);
const selfTestFails = SELF_TEST_IDS.flatMap((policy) =>
  SELF_TESTS[policy].fails.map((testCase) => ({ policy, ...testCase })),
);

function selfTestOutcome(policy: SelfTestId): CheckovPolicyOutcome {
  return outcomeOf(SELF_TESTS[policy].report(), policy);
}

describe('infra: the registry policies are not vacuous (self-tests over __fixtures__/checkov-acr-00*)', () => {
  it.each(selfTestPasses)('$policy passes $resource: $why', ({ policy, resource }) => {
    const outcome = selfTestOutcome(policy);
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(selfTestFails)('$policy fails $resource: $why', ({ policy, resource }) => {
    const outcome = selfTestOutcome(policy);
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });

  it.each(REGISTRY_SKIPS)(
    'the built-in $id fails a Standard registry with a public endpoint and no skip (Q77)',
    ({ id }) => {
      const outcome = outcomeOf(fixtures().acr001, id);
      expect(resources(outcome.failed)).toContain(`${REGISTRY_TYPE}.no_skips`);
    },
  );

  it.each(REGISTRY_SKIPS)(
    'the built-in $id neither fails nor passes a registry that skips it inline',
    ({ id }) => {
      const outcome = outcomeOf(fixtures().acr001, id);
      for (const resource of [
        `module.identities.${REGISTRY_TYPE}.this`,
        `${REGISTRY_TYPE}.literal_name`,
      ]) {
        expect(resources(evaluated(outcome))).not.toContain(resource);
      }
    },
  );

  it('the AcrPush count sees every push assignment, for_each instances included', () => {
    const outcome = outcomeOf(fixtures().acr002, 'TAYZU_ACR_002');
    expect(assignmentsOf(evaluated(outcome), 'AcrPush')).toEqual(
      [
        `module.identities.${ROLE_ASSIGNMENT}.acr_push`,
        `${ROLE_ASSIGNMENT}.push_for_each["first"]`,
        `${ROLE_ASSIGNMENT}.push_for_each["second"]`,
        `${ROLE_ASSIGNMENT}.push_on_resource_group`,
        `${ROLE_ASSIGNMENT}.push_principal_type_unset`,
        `${ROLE_ASSIGNMENT}.push_to_literal`,
        `${ROLE_ASSIGNMENT}.push_to_maintenance`,
        `${ROLE_ASSIGNMENT}.push_to_user`,
        `${ROLE_ASSIGNMENT}.push_to_workload_identity`,
        `${ROLE_ASSIGNMENT}.second_push`,
      ].sort(),
    );
    // The compliant module alone has the one push the real root must have.
    expect(
      assignmentsOf(evaluated(outcome), 'AcrPush').filter((address) =>
        address.startsWith('module.identities.'),
      ),
    ).toEqual([`module.identities.${ROLE_ASSIGNMENT}.acr_push`]);
  });

  it('TAYZU_ACR_002 alone passes a literal or the maintenance principal, which only the sentinel run fails', () => {
    // A value check cannot see "from a variable", which is why the sentinel run exists.
    const passed = resources(outcomeOf(fixtures().acr002, 'TAYZU_ACR_002').passed);
    expect(passed).toContain(`${ROLE_ASSIGNMENT}.push_to_literal`);
    expect(passed).toContain(`${ROLE_ASSIGNMENT}.push_to_maintenance`);
  });

  it('the AcrPull reading finds one assignment per D5 workload in the compliant module', () => {
    const outcome = outcomeOf(fixtures().acr003, 'TAYZU_ACR_003');
    const inModule = assignmentsOf(evaluated(outcome), 'AcrPull').filter((address) =>
      address.startsWith('module.identities.'),
    );
    expect(inModule).toEqual(WORKLOADS.map(acrPull).sort());
    expect(inModule.map(forEachKey).sort()).toEqual([...WORKLOADS].sort());
  });

  it("the principal reading accepts an identity's principal_id and refuses its client_id", () => {
    const all = evaluated(outcomeOf(fixtures().acr003, 'TAYZU_ACR_003'));
    const reading = (address: string): boolean | undefined => {
      const found = all.find((result) => result.resource === address);
      return found === undefined ? undefined : namesIdentityPrincipal(found);
    };
    expect(reading(acrPull('api'))).toBe(true);
    expect(reading(`${ROLE_ASSIGNMENT}.pull_to_identity`)).toBe(true);
    expect(reading(`${ROLE_ASSIGNMENT}.pull_to_client_id`)).toBe(false);
    expect(reading(`${ROLE_ASSIGNMENT}.pull_to_variable`)).toBe(false);
    expect(reading(`${ROLE_ASSIGNMENT}.pull_to_literal`)).toBe(false);
  });

  it('the scope reading finds the assignments on a registry and only those', () => {
    const registryScoped = resources(
      ofType(evaluated(outcomeOf(fixtures().acr003, 'TAYZU_ACR_003')), ROLE_ASSIGNMENT).filter(
        isRegistryScoped,
      ),
    );
    for (const address of [
      `${ROLE_ASSIGNMENT}.contributor_on_registry`,
      `${ROLE_ASSIGNMENT}.role_id_on_registry`,
      `${ROLE_ASSIGNMENT}.pull_to_identity`,
      acrPull('api'),
      `module.identities.${ROLE_ASSIGNMENT}.acr_push`,
    ]) {
      expect(registryScoped).toContain(address);
    }
    for (const address of [
      `${ROLE_ASSIGNMENT}.pull_on_resource_group`,
      `${ROLE_ASSIGNMENT}.secrets_user_elsewhere`,
    ]) {
      expect(registryScoped).not.toContain(address);
    }
  });

  it('the shape probe requires the sentinel registry name this test writes', () => {
    const text = readFileSync(join(SHAPE_CHECKS_DIR, `${SHAPE_PROBE}.yaml`), 'utf8');
    expect(text).toContain(`id: '${SHAPE_PROBE}'`);
    expect(text).toContain(`value: '${SENTINEL_REGISTRY_NAME}'`);
  });

  it('the name probe allows exactly the ten workloads of D5 and D19 and the two workers', () => {
    const text = readFileSync(join(NAME_CHECKS_DIR, `${NAME_PROBE}.yaml`), 'utf8');
    expect(text).toContain(`id: '${NAME_PROBE}'`);
    const alternation = /\^tayzu-\(([^)]*)\)-id\$/.exec(text)?.[1] ?? '';
    expect(alternation.split('|').sort()).toEqual([...WORKLOADS].sort());
  });

  it('the skip reading finds every form of Checkov skip comment, in its resource', () => {
    const text = [
      'resource "azurerm_container_registry" "this" {',
      '  #checkov:skip=CKV_AZURE_139:a reason (Q39)',
      '  # checkov:skip=CKV_AZURE_233: another reason',
      '  // checkov:skip=CKV_AZURE_237',
      '}',
      '',
      'module "x" {',
      '  #bridgecrew:skip=CKV_AZURE_1:legacy prefix',
      '}',
    ].join('\n');
    expect(inlineSkips('main.tf', text)).toEqual([
      {
        file: 'main.tf',
        resource: 'azurerm_container_registry.this',
        id: 'CKV_AZURE_139',
        reason: 'a reason (Q39)',
      },
      {
        file: 'main.tf',
        resource: 'azurerm_container_registry.this',
        id: 'CKV_AZURE_233',
        reason: 'another reason',
      },
      {
        file: 'main.tf',
        resource: 'azurerm_container_registry.this',
        id: 'CKV_AZURE_237',
        reason: '',
      },
      { file: 'main.tf', resource: 'module', id: 'CKV_AZURE_1', reason: 'legacy prefix' },
    ]);
  });
});
