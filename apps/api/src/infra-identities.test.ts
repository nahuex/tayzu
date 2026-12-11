/**
 * `046` task 7.1 (design D2, D4, D5, D6, D8; N10): one identity per workload and
 * secret-scoped reads. D5: "One user-assigned managed identity per workload: `api`,
 * `otel-collector`, `migrate`, `backfill`, `reconcile`, `reversal`, `purge`, `purge-warning`,
 * `rate-limit-prune`. Each gets `AcrPull` on the registry and `Key Vault Secrets User`
 * **scoped to each secret it declares**, never to the vault. The secret-scoped assignments
 * and the apps and jobs that need them are created only when the per-environment variable
 * `workload_secrets_ready` is true (default `false`, N10)". D8: the collector "reads it as a
 * Key Vault reference through its own identity, whose `Key Vault Secrets User` assignment is
 * scoped to that one secret".
 *
 * Spec scenario "A workload cannot read another workload's secret"
 * (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** the role assignments of an environment's IaC are statically checked
 * - **THEN** each secret-reader assignment is scoped to one secret declared by the assigned
 *   workload, and no assignment grants a vault-wide secret role to a workload
 *
 * Task 7.1 Verify: policies `TAYZU_ID_001` (every container app and job has a user-assigned
 * identity) and `TAYZU_ID_002` (every `Key Vault Secrets User` assignment is scoped to a
 * secret, never to the vault); one user-assigned identity per workload, each `Key Vault
 * Secrets User` assignment scoped to one secret declared by its workload in the manifest.
 *
 * ## Contract (red phase: the root declares no Key Vault Secrets User assignment)
 *
 * - Policies, YAML under `infra/__fixtures__/checkov` (D2):
 *   - `TAYZU_ID_001`: every `azurerm_container_app` and `azurerm_container_app_job` has
 *     `identity.type = "UserAssigned"` (no system-assigned identity, alone or beside) and
 *     exactly one `identity.identity_ids`;
 *   - `TAYZU_ID_002`: every `azurerm_role_assignment` of Key Vault Secrets User (by name, or
 *     by the built-in id `4633458b-...` in `role_definition_id`) has a `scope` ending in
 *     `/secrets/<one segment>` (so not the vault, the resource group, the secrets collection
 *     or one version), is connected to an `azurerm_user_assigned_identity` and declares
 *     `principal_type = "ServicePrincipal"`; and no assignment connected to a user-assigned
 *     identity names Key Vault Secrets Officer or Key Vault Administrator (by name or id).
 * - Zero failed checks for each policy with each environment's variables file, and again
 *   with a copy that turns `workload_secrets_ready` on (the gated apps, jobs and reads exist
 *   only then); `TAYZU_ID_001` evaluates and passes every app and job the root declares.
 * - What Checkov 3.4.6 cannot see, read from the HCL with `__fixtures__/hcl-eval.ts`:
 *   - a `scope` with an unrendered reference (a vault id from another module, `each.value`)
 *     is reported under neither result, so every Key Vault Secrets User assignment under
 *     `infra/` must also pass the scope reading: its `scope` is a string template whose text
 *     ends in `/secrets/` and one interpolation or literal segment, with no earlier
 *     `/secrets/`;
 *   - a `for_each` derived from `jsondecode(file(...))` is not rendered, so the pairs are
 *     evaluated here: with the gate on, the (workload, secret) pairs the assignments make
 *     are exactly the manifest's (each app's and job's `identity` with each `keyVaultSecret`
 *     it declares), no more, no fewer, none twice; with the gate off, none.
 * - One identity per workload: the identities module's `azurerm_user_assigned_identity`
 *   instances are D5's nine, named `tayzu-<workload>-id`; the manifest's apps and jobs name
 *   exactly those nine, one each; each app and job of the containers module runs under the
 *   identity its manifest entry names, pulls with it, and reads through it exactly the Key
 *   Vault secrets that entry declares.
 * - Self-tests over `__fixtures__/checkov-id-00{1,2}/` and `__fixtures__/identities-pairs/`
 *   (never part of `infra/`): each policy fails each bad resource and passes each good one;
 *   the scope reading refuses the vault-wide scopes; the pair reading finds the extra pairs
 *   of a cross product, the missing ones of a module that forgets the apps, the wrong ones
 *   of a module that gives every read to one identity, and reads created with the gate off.
 * - The pinned Checkov cannot run: the test fails with the runner's message, never skips
 *   (D2; the runner's own failure tests are in `infra-network.test.ts`).
 *
 * ## The shape the implementation needs (for the implementer)
 *
 * - In `infra/modules/identities` (the identities' module, because Checkov makes no
 *   connection across modules): `azurerm_role_assignment` resources of
 *   `role_definition_name = "Key Vault Secrets User"`, one instance per (workload, secret)
 *   pair of `infra/workloads.json` (`jobs` and `apps`, each entry's `identity` and each
 *   `secrets[].keyVaultSecret`), with:
 *   - `for_each = var.workload_secrets_ready ? <collection> : {}` (or `count` likewise), the
 *     collection derived from the manifest with the functions `hcl-eval.ts` evaluates
 *     (`jsondecode`, `file`, `merge`, `flatten`, `concat`, `toset`, `keys`, `values`, for
 *     expressions, ...);
 *   - `principal_id = azurerm_user_assigned_identity.workload[<workload>].principal_id`,
 *     `<workload>` an expression of `each`;
 *   - `scope = "${<the environment vault's id>}/secrets/${<secret name>}"`, the versionless
 *     id of the secret;
 *   - `principal_type = "ServicePrincipal"`.
 * - The vault's id reaches the identities module from the root: the `module "identities"`
 *   call in `infra/*.tf` passes an argument built from `local.vault_name` or an output of
 *   `module.vault`.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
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
import {
  attribute,
  childBlocks,
  eachBinding,
  evaluate,
  forEachInstances,
  loadModule,
  parseExpression,
  resourcesOf,
  toPlain,
  type Expr,
  type HclAttribute,
  type HclBlock,
  type HclBody,
  type HclModule,
  type HclValue,
} from './__fixtures__/hcl-eval.js';

const POLICIES = [
  { id: 'TAYZU_ID_001', about: 'every container app and job has one user-assigned identity' },
  {
    id: 'TAYZU_ID_002',
    about: 'every Key Vault Secrets User assignment is scoped to one secret, never the vault',
  },
] as const;

type IdentityPolicyId = (typeof POLICIES)[number]['id'];

const POLICY_IDS: readonly IdentityPolicyId[] = POLICIES.map(({ id }) => id);

const CONTAINER_APP = 'azurerm_container_app';
const CONTAINER_APP_JOB = 'azurerm_container_app_job';
const ROLE_ASSIGNMENT = 'azurerm_role_assignment';
const IDENTITY_TYPE = 'azurerm_user_assigned_identity';
const WORKLOAD_TYPES: ReadonlySet<string> = new Set([CONTAINER_APP, CONTAINER_APP_JOB]);

const SECRETS_USER_ROLE = 'Key Vault Secrets User';
/** The built-in Key Vault Secrets User role's id. */
const SECRETS_USER_ROLE_ID = '4633458b-17de-408a-b874-0445c86b69e6';

/** D5: "One user-assigned managed identity per workload". */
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
];

/** D5, N10: the per-environment gate of the apps, the jobs and the secret-scoped reads. */
const GATE_VARIABLE = 'workload_secrets_ready';

const FIXTURES_ROOT = fileURLToPath(new URL('./__fixtures__/', import.meta.url));
const ID_001_FIXTURE = join(FIXTURES_ROOT, 'checkov-id-001');
const ID_002_FIXTURE = join(FIXTURES_ROOT, 'checkov-id-002');
const ID_002_FIXTURE_MODULE = join(ID_002_FIXTURE, 'modules', 'identities');
const ID_002_FIXTURE_MANIFEST = join(ID_002_FIXTURE, 'workloads.json');
const PAIRS_FIXTURES = join(FIXTURES_ROOT, 'identities-pairs');

const WORKLOADS_PATH = join(INFRA_DIR, 'workloads.json');
const IDENTITIES_DIR = join(INFRA_DIR, 'modules', 'identities');
const CONTAINERS_DIR = join(INFRA_DIR, 'modules', 'containers');

/** Each Checkov container takes about 10 s to start; the runs go in parallel. */
const CHECKOV_TIMEOUT_MS = 300_000;

const ENVIRONMENTS = environmentVarFiles();
const environmentNames = ENVIRONMENTS.map(({ environment }) => environment);

const GATES = ['off', 'on'] as const;
type Gate = (typeof GATES)[number];

function unsafeKey(): never {
  throw new Error('a JSON file holds an unsafe key (__proto__, constructor or prototype)');
}

function readJsonObject(path: string): Record<string, unknown> {
  const copy = safeCopy(JSON.parse(readFileSync(path, 'utf8')) as unknown, unsafeKey);
  if (!isRecord(copy)) throw new Error(`${path} is not a JSON object`);
  return copy;
}

/** A copy of a variables file with the gate set, written under `dir`. */
function writeGateVarFile(source: string, dir: string, tag: string, gate: Gate): string {
  const target = join(dir, `${tag}.gate-${gate}.tfvars.json`);
  writeFileSync(
    target,
    JSON.stringify({ ...readJsonObject(source), [GATE_VARIABLE]: gate === 'on' }),
  );
  return target;
}

// ---------------------------------------------------------------------------------------
// The manifest.
// ---------------------------------------------------------------------------------------

interface ManifestEntry {
  readonly kind: 'app' | 'job';
  readonly name: string;
  readonly identity: string;
  readonly secrets: readonly string[];
}

function readManifest(path: string): ManifestEntry[] {
  const manifest = readJsonObject(path);
  const entries: ManifestEntry[] = [];
  for (const [section, kind] of [
    ['apps', 'app'],
    ['jobs', 'job'],
  ] as const) {
    const group = manifest[section];
    if (!isRecord(group)) throw new Error(`${path}: ${section} is not an object`);
    for (const [name, entry] of Object.entries(group)) {
      if (!isRecord(entry)) throw new Error(`${path}: ${section}.${name} is not an object`);
      const identity = entry.identity;
      if (typeof identity !== 'string') throw new Error(`${path}: ${name} has no identity`);
      const secrets = Array.isArray(entry.secrets) ? (entry.secrets as unknown[]) : [];
      entries.push({
        kind,
        name,
        identity,
        secrets: secrets.map((secret) => {
          if (!isRecord(secret) || typeof secret.keyVaultSecret !== 'string') {
            throw new Error(`${path}: a secret of ${name} has no keyVaultSecret`);
          }
          return secret.keyVaultSecret;
        }),
      });
    }
  }
  return entries;
}

function pairKey(workload: string, secret: string): string {
  return `${workload} reads ${secret}`;
}

/** The (workload, secret) pairs a manifest declares, each once, sorted. */
function manifestPairs(entries: readonly ManifestEntry[]): string[] {
  return [
    ...new Set(
      entries.flatMap((entry) => entry.secrets.map((secret) => pairKey(entry.identity, secret))),
    ),
  ].sort();
}

// ---------------------------------------------------------------------------------------
// Readings of the HCL.
// ---------------------------------------------------------------------------------------

/** The module directories of `infra/`: the root and each `modules/<name>`. */
function infraModuleDirs(): string[] {
  const modules = join(INFRA_DIR, 'modules');
  return [
    INFRA_DIR,
    ...readdirSync(modules)
      .map((name) => join(modules, name))
      .filter((path) => statSync(path).isDirectory())
      .sort(),
  ];
}

function address(block: HclBlock): string {
  return block.labels.join('.');
}

/** A role assignment of the Key Vault Secrets User role, by name or by the built-in id. */
function isSecretsUserAssignment(block: HclBlock): boolean {
  if (block.labels[0] !== ROLE_ASSIGNMENT) return false;
  const name = attribute(block.body, 'role_definition_name')?.source;
  const id = attribute(block.body, 'role_definition_id')?.source ?? '';
  return name === `"${SECRETS_USER_ROLE}"` || id.includes(SECRETS_USER_ROLE_ID);
}

/** The text of a template with each interpolation as U+E000, or undefined if not a template. */
function templateShape(expr: Expr): string | undefined {
  if (expr.kind !== 'template') return undefined;
  return expr.parts.map((part) => (part.kind === 'literal' ? part.text : '\uE000')).join('');
}

const ONE_SECRET_SCOPE = /^(?:(?!\/secrets\/)[\s\S])+\/secrets\/(?:\uE000|[^/\uE000]+)$/;

/**
 * Why a scope is not one secret's versionless id (`<vault id>/secrets/<name>`), or undefined
 * when it is.
 */
function scopeFinding(scope: HclAttribute | undefined): string | undefined {
  if (scope === undefined) return 'no scope';
  const shape = templateShape(scope.expression);
  if (shape === undefined || !ONE_SECRET_SCOPE.test(shape)) {
    return `scope = ${scope.source} is not one secret's id (<vault id>/secrets/<name>)`;
  }
  return undefined;
}

/** The expression naming the secret: the scope's last interpolation, or its last segment. */
function secretExpression(scope: HclAttribute): Expr {
  const expr = scope.expression;
  if (expr.kind !== 'template') throw new Error('the scope is not a template');
  const last = expr.parts[expr.parts.length - 1];
  if (last?.kind === 'interpolation') return last.expression;
  const text = last?.text ?? '';
  return { kind: 'literal', value: text.slice(text.lastIndexOf('/') + 1) };
}

/**
 * `<key>` of `azurerm_user_assigned_identity.workload[<key>].principal_id`, or undefined when
 * the principal is anything else.
 */
function workloadPrincipalKey(principal: HclAttribute | undefined): Expr | undefined {
  const expr = principal?.expression;
  if (expr?.kind !== 'attr' || expr.name !== 'principal_id') return undefined;
  const indexed = expr.target;
  if (indexed.kind !== 'index') return undefined;
  const resource = indexed.target;
  if (resource.kind !== 'attr' || resource.name !== 'workload') return undefined;
  if (resource.target.kind !== 'ref' || resource.target.name !== IDENTITY_TYPE) return undefined;
  return indexed.key;
}

/** The instances of a resource block with the gate set: their `each`/`count` bindings. */
function instancesOf(
  block: HclBlock,
  module: HclModule,
  gate: boolean,
): ReadonlyMap<string, HclValue>[] {
  const variables = { [GATE_VARIABLE]: gate };
  const forEach = attribute(block.body, 'for_each');
  const count = attribute(block.body, 'count');
  if (forEach !== undefined) {
    return forEachInstances(evaluate(forEach.expression, { module, variables })).map(
      ([key, value]) => eachBinding(key, value),
    );
  }
  if (count !== undefined) {
    const n = evaluate(count.expression, { module, variables });
    if (typeof n !== 'number') throw new Error(`count of ${address(block)} is not a number`);
    return Array.from(
      { length: n },
      (_, index) => new Map<string, HclValue>([['count', new Map([['index', index]])]]),
    );
  }
  return [new Map()];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface SecretReadReading {
  /** The Key Vault Secrets User assignments of the module, `<type>.<name>`. */
  readonly assignments: readonly string[];
  /** The (workload, secret) pairs the assignments make with the gate on, sorted. */
  readonly pairs: readonly string[];
  /** The pairs made with the gate off, sorted. */
  readonly pairsWithGateOff: readonly string[];
  /** What is wrong with a scope, a principal or a principal type. */
  readonly findings: readonly string[];
}

/** The Key Vault Secrets User assignments of `module` and the pairs they make. */
function readSecretReads(module: HclModule): SecretReadReading {
  const blocks = resourcesOf(module, ROLE_ASSIGNMENT).filter(isSecretsUserAssignment);
  const findings: string[] = [];
  const pairs: string[] = [];
  const pairsWithGateOff: string[] = [];
  for (const block of blocks) {
    const name = address(block);
    const scope = attribute(block.body, 'scope');
    const scopeProblem = scopeFinding(scope);
    if (scopeProblem !== undefined) findings.push(`${name}: ${scopeProblem}`);
    const principal = attribute(block.body, 'principal_id');
    const key = workloadPrincipalKey(principal);
    if (key === undefined) {
      findings.push(
        `${name}: principal_id = ${principal?.source ?? '(none)'} is not ` +
          `${IDENTITY_TYPE}.workload[<workload>].principal_id`,
      );
    }
    const principalType = attribute(block.body, 'principal_type')?.source;
    if (principalType !== '"ServicePrincipal"') {
      findings.push(
        `${name}: principal_type = ${principalType ?? '(none)'}, not "ServicePrincipal"`,
      );
    }
    if (scope === undefined || scopeProblem !== undefined || key === undefined) continue;
    const secret = secretExpression(scope);
    for (const [gate, target] of [
      [true, pairs],
      [false, pairsWithGateOff],
    ] as const) {
      try {
        for (const bindings of instancesOf(block, module, gate)) {
          const workload = evaluate(key, { module, bindings });
          const secretName = evaluate(secret, { module, bindings });
          if (typeof workload !== 'string' || typeof secretName !== 'string') {
            findings.push(`${name}: an instance's workload or secret is not a string`);
            continue;
          }
          target.push(pairKey(workload, secretName));
        }
      } catch (error) {
        findings.push(`${name}: cannot evaluate its instances: ${messageOf(error)}`);
      }
    }
  }
  return {
    assignments: blocks.map(address),
    pairs: pairs.sort(),
    pairsWithGateOff: pairsWithGateOff.sort(),
    findings,
  };
}

/** `<key>` of `var.workload_identities[<key>].id`, or undefined. */
function workloadIdentityKey(expr: Expr | undefined): Expr | undefined {
  if (expr?.kind !== 'attr' || expr.name !== 'id') return undefined;
  const indexed = expr.target;
  if (indexed.kind !== 'index') return undefined;
  const variable = indexed.target;
  if (variable.kind !== 'attr' || variable.name !== 'workload_identities') return undefined;
  if (variable.target.kind !== 'ref' || variable.target.name !== 'var') return undefined;
  return indexed.key;
}

interface WorkloadReading {
  /** `<type>.<name>` of the declaring resource. */
  readonly resource: string;
  /** The app's or job's name, evaluated per instance. */
  readonly name: string;
  /** The identity of `identity.identity_ids`, of `registry.identity` and of each secret. */
  readonly identities: {
    readonly identityIds: readonly string[];
    readonly registry: readonly string[];
    readonly secretReferences: readonly string[];
  };
  /** The Key Vault secrets its secret references read (`key_vault_secret_id`). */
  readonly secrets: readonly string[];
}

function evaluateKey(
  key: Expr,
  module: HclModule,
  bindings: ReadonlyMap<string, HclValue>,
): string {
  const value = evaluate(key, { module, bindings });
  if (typeof value !== 'string') throw new Error('an identity key is not a string');
  return value;
}

/**
 * Each app and job instance of the containers module with the gate on: its name and the
 * identities it runs, pulls and reads secrets with.
 */
function readWorkloads(module: HclModule): { readings: WorkloadReading[]; findings: string[] } {
  const readings: WorkloadReading[] = [];
  const findings: string[] = [];
  for (const block of module.blocks.filter(
    (found) => found.type === 'resource' && WORKLOAD_TYPES.has(found.labels[0] ?? ''),
  )) {
    const resource = address(block);
    const identityBlocks = childBlocks(block.body, 'identity');
    const identityBlock = identityBlocks[0];
    const identityIds =
      identityBlock === undefined ? undefined : attribute(identityBlock.body, 'identity_ids');
    const idsExpr = identityIds?.expression;
    if (identityBlocks.length !== 1 || idsExpr?.kind !== 'tuple' || idsExpr.items.length !== 1) {
      findings.push(`${resource}: not exactly one identity block with one identity_ids entry`);
      continue;
    }
    const idsKey = workloadIdentityKey(idsExpr.items[0]);
    const registryKeys = childBlocks(block.body, 'registry').map((registry) =>
      workloadIdentityKey(attribute(registry.body, 'identity')?.expression),
    );
    const staticSecrets = childBlocks(block.body, 'secret');
    const dynamicSecrets = childBlocks(block.body, 'dynamic', 'secret');
    const secretKeys = [
      ...staticSecrets.map((secret) => attribute(secret.body, 'identity')?.expression),
      ...dynamicSecrets.map(
        (dynamic) =>
          attribute(childBlocks(dynamic.body, 'content')[0]?.body ?? EMPTY, 'identity')?.expression,
      ),
    ].map(workloadIdentityKey);
    if (idsKey === undefined) {
      findings.push(`${resource}: identity_ids is not [var.workload_identities[<key>].id]`);
      continue;
    }
    if (registryKeys.length === 0 || registryKeys.some((key) => key === undefined)) {
      findings.push(
        `${resource}: no registry block pulling with var.workload_identities[<key>].id`,
      );
      continue;
    }
    if (secretKeys.some((key) => key === undefined)) {
      findings.push(
        `${resource}: a secret reads with something else than var.workload_identities[<key>].id`,
      );
      continue;
    }
    try {
      for (const bindings of instancesOf(block, module, true)) {
        const nameAttribute = attribute(block.body, 'name');
        if (nameAttribute === undefined) throw new Error('no name');
        const name = evaluate(nameAttribute.expression, { module, bindings });
        if (typeof name !== 'string') throw new Error('the name is not a string');
        const secrets: string[] = [];
        for (const secret of staticSecrets) {
          const id = attribute(secret.body, 'key_vault_secret_id');
          if (id !== undefined) secrets.push(evaluateSecretName(id, module, bindings));
        }
        for (const dynamic of dynamicSecrets) {
          const forEach = attribute(dynamic.body, 'for_each');
          const content = childBlocks(dynamic.body, 'content')[0]?.body ?? EMPTY;
          const id = attribute(content, 'key_vault_secret_id');
          if (forEach === undefined || id === undefined) continue;
          const items = evaluate(forEach.expression, { module, bindings });
          for (const [key, value] of Array.isArray(items)
            ? items.map((item, i): [HclValue, HclValue] => [i, item])
            : forEachInstances(items)) {
            const iteratorBindings = new Map(bindings);
            iteratorBindings.set(
              'secret',
              new Map<string, HclValue>([
                ['key', key],
                ['value', value],
              ]),
            );
            secrets.push(evaluateSecretName(id, module, iteratorBindings));
          }
        }
        readings.push({
          resource,
          name,
          identities: {
            identityIds: [evaluateKey(idsKey, module, bindings)],
            registry: registryKeys.map((key) => evaluateKey(key ?? idsKey, module, bindings)),
            secretReferences: secretKeys.map((key) => evaluateKey(key ?? idsKey, module, bindings)),
          },
          secrets: secrets.sort(),
        });
      }
    } catch (error) {
      findings.push(`${resource}: cannot evaluate its instances: ${messageOf(error)}`);
    }
  }
  return { readings, findings };
}

const EMPTY: HclBody = { attributes: [], blocks: [] };

/** The secret name of `key_vault_secret_id = "${var.vault_uri}secrets/${<name>}"`. */
function evaluateSecretName(
  id: HclAttribute,
  module: HclModule,
  bindings: ReadonlyMap<string, HclValue>,
): string {
  const expr = id.expression;
  if (expr.kind !== 'template')
    throw new Error(`key_vault_secret_id = ${id.source} is not a template`);
  const last = expr.parts[expr.parts.length - 1];
  const before = expr.parts[expr.parts.length - 2];
  if (
    last?.kind !== 'interpolation' ||
    before?.kind !== 'literal' ||
    !before.text.endsWith('secrets/')
  ) {
    throw new Error(`key_vault_secret_id = ${id.source} does not end in secrets/<name>`);
  }
  const value = evaluate(last.expression, { module, bindings });
  if (typeof value !== 'string') throw new Error('a secret name is not a string');
  return value;
}

/** The `<type>.<name>` of every resource of `types` declared under `infra/`, with its file. */
function declaredResources(types: ReadonlySet<string>): { file: string; address: string }[] {
  return infraModuleDirs().flatMap((dir) =>
    loadModule(dir)
      .blocks.filter((block) => block.type === 'resource' && types.has(block.labels[0] ?? ''))
      .map((block) => ({ file: relative(REPO_ROOT, block.file), address: address(block) })),
  );
}

// ---------------------------------------------------------------------------------------
// Checkov results.
// ---------------------------------------------------------------------------------------

/** `<type>.<name>` of a Checkov address, its module path and instance key removed. */
function bareAddress(resource: string): string {
  return resource
    .replace(/\[[^\]]*\]$/, '')
    .split('.')
    .slice(-2)
    .join('.');
}

/** A Checkov address without its instance key. */
function withoutInstance(resource: string): string {
  return resource.replace(/\[[^\]]*\]$/, '');
}

function resourceType(resource: string): string {
  return bareAddress(resource).split('.')[0] ?? '';
}

function resources(results: readonly CheckovResult[]): string[] {
  return [...new Set(results.map((result) => withoutInstance(result.resource)))].sort();
}

function evaluated(outcome: CheckovPolicyOutcome): CheckovResult[] {
  return [...outcome.passed, ...outcome.failed];
}

// ---------------------------------------------------------------------------------------
// The Checkov runs.
// ---------------------------------------------------------------------------------------

let scratch = '';
const realRuns = new Map<string, CheckovReport>();
const fixtureRuns = new Map<string, CheckovReport>();

function runKey(name: string, gate: Gate): string {
  return `${name} gate ${gate}`;
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'tayzu-checkov-id-'));
  const real = ENVIRONMENTS.flatMap(({ environment, path }) =>
    GATES.map(async (gate) => {
      realRuns.set(
        runKey(environment, gate),
        await runCheckov({
          checks: [...POLICY_IDS],
          varFile: writeGateVarFile(path, scratch, environment, gate),
        }),
      );
    }),
  );
  const fixtures = (
    [
      ['TAYZU_ID_001', ID_001_FIXTURE],
      ['TAYZU_ID_002', ID_002_FIXTURE],
    ] as const
  ).flatMap(([policy, directory]) =>
    GATES.map(async (gate) => {
      fixtureRuns.set(
        runKey(policy, gate),
        await runCheckov({
          checks: [policy],
          varFile: writeGateVarFile(
            join(directory, 'fixture.tfvars.json'),
            scratch,
            `fixture-${policy}`,
            gate,
          ),
          directory,
        }),
      );
    }),
  );
  await Promise.all([...real, ...fixtures]);
}, CHECKOV_TIMEOUT_MS);

afterAll(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
});

function realRun(environment: string, gate: Gate, policy: IdentityPolicyId): CheckovPolicyOutcome {
  const report = realRuns.get(runKey(environment, gate));
  if (report === undefined) throw new Error(`no Checkov run for ${environment}, gate ${gate}`);
  return outcomeOf(report, policy);
}

function fixtureRun(policy: IdentityPolicyId, gate: Gate): CheckovPolicyOutcome {
  const report = fixtureRuns.get(runKey(policy, gate));
  if (report === undefined)
    throw new Error(`no Checkov run of the ${policy} fixture, gate ${gate}`);
  return outcomeOf(report, policy);
}

const policyRuns = environmentNames.flatMap((environment) =>
  GATES.flatMap((gate) => POLICIES.map((policy) => ({ environment, gate, ...policy }))),
);
const environmentGates = environmentNames.flatMap((environment) =>
  GATES.map((gate) => ({ environment, gate })),
);

describe('infra: the identity policies hold in both environments, the secrets gate off and on (046 D5, task 7.1)', () => {
  it.each(POLICY_IDS)('%s is a policy registered under infra/__fixtures__/checkov', (id) => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${id} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(id);
  });

  it.each(policyRuns)(
    '$environment, gate $gate: zero failed $id checks ($about)',
    ({ environment, gate, id }) => {
      const outcome = realRun(environment, gate, id);
      expect(outcome.failed.map(describeResult), `resources failing ${id}`).toEqual([]);
    },
  );

  it.each(environmentGates)(
    '$environment, gate $gate: TAYZU_ID_001 evaluates and passes every container app and job declared under infra/',
    ({ environment, gate }) => {
      const declared = declaredResources(WORKLOAD_TYPES);
      expect(
        declared.map((resource) => resource.address),
        'infra/ declares the API app, the collector app and the jobs',
      ).toEqual(
        expect.arrayContaining([
          `${CONTAINER_APP}.api`,
          `${CONTAINER_APP}.otel_collector`,
          `${CONTAINER_APP_JOB}.this`,
        ]),
      );
      const passed = realRun(environment, gate, 'TAYZU_ID_001').passed;
      for (const resource of declared) {
        expect(
          passed.some(
            (result) =>
              result.file === resource.file && bareAddress(result.resource) === resource.address,
          ),
          `TAYZU_ID_001 passes ${resource.file}: ${resource.address}`,
        ).toBe(true);
      }
    },
  );

  it.each(environmentGates)(
    '$environment, gate $gate: TAYZU_ID_002 evaluates the role assignments of the identities module',
    ({ environment, gate }) => {
      const outcome = realRun(environment, gate, 'TAYZU_ID_002');
      expect(
        resources(evaluated(outcome)).filter(
          (resource) =>
            resource.startsWith('module.identities.') && resourceType(resource) === ROLE_ASSIGNMENT,
        ),
        'TAYZU_ID_002 evaluated no role assignment of module.identities',
      ).not.toEqual([]);
    },
  );
});

describe("infra: a workload cannot read another workload's secret (046 D5, D8; spec scenario)", () => {
  const manifest = readManifest(WORKLOADS_PATH);

  it('the identities module declares one user-assigned identity per D5 workload, named tayzu-<workload>-id', () => {
    const module = loadModule(IDENTITIES_DIR);
    const identities = resourcesOf(module, IDENTITY_TYPE);
    expect(identities.map(address), 'the user-assigned identities of the module').toEqual([
      `${IDENTITY_TYPE}.workload`,
    ]);
    const [identity] = identities;
    if (identity === undefined) return;
    const names = instancesOf(identity, module, false).map((bindings) => {
      const nameAttribute = attribute(identity.body, 'name');
      return nameAttribute === undefined
        ? '(no name)'
        : evaluate(nameAttribute.expression, { module, bindings });
    });
    expect(names.sort()).toEqual(WORKLOADS.map((workload) => `tayzu-${workload}-id`).sort());
  });

  it('every app and job of the manifest names one D5 workload identity, and no two share one', () => {
    const identities = manifest.map((entry) => entry.identity);
    expect([...identities].sort(), 'the identities of the manifest apps and jobs').toEqual(
      [...WORKLOADS].sort(),
    );
    expect(new Set(identities).size, 'one identity per workload').toBe(identities.length);
  });

  it("every app and job runs under its manifest entry's identity, pulls with it, and reads through it exactly the secrets the entry declares", () => {
    const { readings, findings } = readWorkloads(loadModule(CONTAINERS_DIR));
    expect(findings, 'apps and jobs the reading cannot follow').toEqual([]);
    expect(
      readings.map((reading) => reading.name).sort(),
      'the apps and jobs of the containers module, with the gate on',
    ).toEqual(manifest.map((entry) => entry.name).sort());
    for (const reading of readings) {
      const entry = manifest.find((found) => found.name === reading.name);
      const own = entry?.identity ?? '(not in the manifest)';
      expect(reading.identities.identityIds, `${reading.name}: identity_ids`).toEqual([own]);
      expect(
        [...new Set(reading.identities.registry)],
        `${reading.name}: registry.identity`,
      ).toEqual([own]);
      expect(
        reading.identities.secretReferences.filter((identity) => identity !== own),
        `${reading.name}: secret references read with another identity`,
      ).toEqual([]);
      expect(reading.secrets, `${reading.name}: the Key Vault secrets it references`).toEqual(
        [...(entry?.secrets ?? [])].sort(),
      );
    }
  });

  it('every Key Vault Secrets User assignment under infra/ is declared in the identities module', () => {
    const elsewhere = infraModuleDirs()
      .filter((dir) => dir !== IDENTITIES_DIR)
      .flatMap((dir) =>
        loadModule(dir)
          .blocks.filter((block) => block.type === 'resource' && isSecretsUserAssignment(block))
          .map((block) => `${relative(REPO_ROOT, block.file)}: ${address(block)}`),
      );
    expect(
      elsewhere,
      'Key Vault Secrets User assignments outside infra/modules/identities',
    ).toEqual([]);
    expect(
      readSecretReads(loadModule(IDENTITIES_DIR)).assignments,
      'the Key Vault Secrets User assignments of infra/modules/identities (D5: one per secret each workload declares)',
    ).not.toEqual([]);
  });

  it("each secret read is scoped to one secret's versionless id, never the vault, and given to a workload identity as a ServicePrincipal", () => {
    const reading = readSecretReads(loadModule(IDENTITIES_DIR));
    expect(reading.assignments, 'no Key Vault Secrets User assignment').not.toEqual([]);
    expect(
      reading.findings,
      'secret reads that are not one secret, to a workload identity',
    ).toEqual([]);
  });

  it('with workload_secrets_ready on, the (workload, secret) pairs of the reads are exactly the manifest ones, no more', () => {
    const reading = readSecretReads(loadModule(IDENTITIES_DIR));
    expect(reading.findings).toEqual([]);
    const expected = manifestPairs(manifest);
    expect(expected.length, 'the manifest declares secrets').toBeGreaterThan(0);
    expect(reading.pairs, 'the (workload, secret) pairs the IaC assigns').toEqual(expected);
  });

  it('a secret several workloads declare is read by each through its own identity', () => {
    const reading = readSecretReads(loadModule(IDENTITIES_DIR));
    const shared = manifest.filter((entry) => entry.secrets.includes('database-url'));
    expect(
      shared.map((entry) => entry.identity).sort(),
      'the workloads declaring database-url',
    ).toEqual(['api', 'backfill', 'reconcile']);
    for (const entry of shared) {
      expect(reading.pairs).toContain(pairKey(entry.identity, 'database-url'));
    }
  });

  it('with workload_secrets_ready off, no secret read is created (N10)', () => {
    const reading = readSecretReads(loadModule(IDENTITIES_DIR));
    expect(reading.assignments, 'no Key Vault Secrets User assignment').not.toEqual([]);
    expect(reading.findings).toEqual([]);
    expect(reading.pairsWithGateOff).toEqual([]);
  });

  it("the identities module receives the environment's vault from the root", () => {
    const call = loadModule(INFRA_DIR).blocks.find(
      (block) => block.type === 'module' && block.labels[0] === 'identities',
    );
    expect(call, 'no module "identities" in infra/*.tf').toBeDefined();
    const sources = (call?.body.attributes ?? []).map((found) => found.source);
    expect(
      sources.filter((source) =>
        /\b(?:local\.vault_name|module\.vault\.[A-Za-z_]+)\b/.test(source),
      ),
      'an argument of module "identities" built from local.vault_name or an output of module.vault',
    ).not.toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------
// Self-tests.
// ---------------------------------------------------------------------------------------

interface SelfTestCase {
  readonly resource: string;
  readonly why: string;
}

const ID_001_PASSES: readonly SelfTestCase[] = [
  { resource: `${CONTAINER_APP}.user_assigned`, why: 'one user-assigned identity' },
  { resource: `${CONTAINER_APP_JOB}.user_assigned`, why: 'one user-assigned identity' },
  {
    resource: `module.containers.${CONTAINER_APP}.api`,
    why: 'gated, in a module, its identity from the root map',
  },
  {
    resource: `module.containers.${CONTAINER_APP_JOB}.this`,
    why: 'jobs from a manifest in a module, each its own identity',
  },
];

const ID_001_FAILS: readonly SelfTestCase[] = [
  { resource: `${CONTAINER_APP}.no_identity`, why: 'no identity' },
  { resource: `${CONTAINER_APP}.system_assigned`, why: 'a system-assigned identity' },
  { resource: `${CONTAINER_APP}.both_identities`, why: 'system- and user-assigned' },
  { resource: `${CONTAINER_APP}.two_identities`, why: 'two user-assigned identities' },
  { resource: `${CONTAINER_APP_JOB}.no_identity`, why: 'no identity' },
  { resource: `${CONTAINER_APP_JOB}.system_assigned`, why: 'a system-assigned identity' },
  { resource: `${CONTAINER_APP_JOB}.two_identities`, why: 'two user-assigned identities' },
];

const ID_002_PASSES: readonly SelfTestCase[] = [
  { resource: `${ROLE_ASSIGNMENT}.one_secret_by_id`, why: 'one secret, the role by its id' },
  { resource: `${ROLE_ASSIGNMENT}.acr_pull`, why: 'not a secret role' },
  { resource: `${ROLE_ASSIGNMENT}.vault_reader`, why: 'a vault role that reads no secret value' },
];

const ID_002_FAILS: readonly SelfTestCase[] = [
  { resource: `${ROLE_ASSIGNMENT}.on_vault_variable`, why: 'the vault, from a variable' },
  { resource: `${ROLE_ASSIGNMENT}.on_resource_group`, why: 'the resource group' },
  { resource: `${ROLE_ASSIGNMENT}.on_secrets_collection`, why: 'the secrets collection' },
  { resource: `${ROLE_ASSIGNMENT}.on_secret_version`, why: 'one version of a secret' },
  { resource: `${ROLE_ASSIGNMENT}.to_group`, why: 'to a group, not a workload identity' },
  { resource: `${ROLE_ASSIGNMENT}.principal_type_unset`, why: 'the principal type left out' },
  { resource: `${ROLE_ASSIGNMENT}.gated_on_vault`, why: 'the vault, gated' },
  { resource: `${ROLE_ASSIGNMENT}.secrets_officer`, why: 'Secrets Officer to a workload' },
  { resource: `${ROLE_ASSIGNMENT}.secrets_officer_by_id`, why: 'Secrets Officer by its id' },
  { resource: `${ROLE_ASSIGNMENT}.vault_administrator`, why: 'Administrator to a workload' },
  {
    resource: `${ROLE_ASSIGNMENT}.vault_administrator_by_id`,
    why: 'Administrator by its id',
  },
];

/** Scopes with a reference Checkov does not render: reported under neither result. */
const ID_002_UNRENDERED: readonly SelfTestCase[] = [
  { resource: `${ROLE_ASSIGNMENT}.one_secret`, why: 'one secret of a vault resource' },
  { resource: `${ROLE_ASSIGNMENT}.on_vault`, why: 'the vault resource' },
  { resource: `${ROLE_ASSIGNMENT}.on_vault_by_id`, why: 'the vault resource, the role by id' },
  {
    resource: `module.identities.${ROLE_ASSIGNMENT}.secret_read`,
    why: 'the per-pair reads, from the manifest',
  },
];

const selfTests = (
  [
    ['TAYZU_ID_001', ID_001_PASSES, ID_001_FAILS],
    ['TAYZU_ID_002', ID_002_PASSES, ID_002_FAILS],
  ] as const
).flatMap(([policy, passes, fails]) => GATES.map((gate) => ({ policy, gate, passes, fails })));

const selfTestPasses = selfTests.flatMap(({ policy, gate, passes }) =>
  passes.map((testCase) => ({ policy, gate, ...testCase })),
);
const selfTestFails = selfTests.flatMap(({ policy, gate, fails }) =>
  fails.map((testCase) => ({ policy, gate, ...testCase })),
);
const selfTestUnrendered = GATES.flatMap((gate) =>
  ID_002_UNRENDERED.map((testCase) => ({ gate, ...testCase })),
);

describe('infra: the identity policies are not vacuous (self-tests over __fixtures__/checkov-id-00*)', () => {
  it.each(selfTestPasses)(
    '$policy, gate $gate, passes $resource: $why',
    ({ policy, gate, resource }) => {
      const outcome = fixtureRun(policy, gate);
      expect(resources(outcome.passed)).toContain(resource);
      expect(resources(outcome.failed)).not.toContain(resource);
    },
  );

  it.each(selfTestFails)(
    '$policy, gate $gate, fails $resource: $why',
    ({ policy, gate, resource }) => {
      const outcome = fixtureRun(policy, gate);
      expect(resources(outcome.failed)).toContain(resource);
      expect(resources(outcome.passed)).not.toContain(resource);
    },
  );

  it.each(selfTestUnrendered)(
    'TAYZU_ID_002, gate $gate, reports $resource under neither result ($why): the scope reading decides it',
    ({ gate, resource }) => {
      expect(resources(evaluated(fixtureRun('TAYZU_ID_002', gate)))).not.toContain(resource);
    },
  );
});

describe('infra: the HCL readings of the secret reads are not vacuous (self-tests over the fixtures)', () => {
  const fixtureManifest = readManifest(ID_002_FIXTURE_MANIFEST);

  it('the scope reading accepts one secret and refuses the vault, the resource group, the collection and a version', () => {
    const root = loadModule(ID_002_FIXTURE);
    const reads = root.blocks.filter(
      (block) => block.type === 'resource' && isSecretsUserAssignment(block),
    );
    const refused = reads
      .filter((block) => scopeFinding(attribute(block.body, 'scope')) !== undefined)
      .map(address)
      .sort();
    expect(refused).toEqual(
      [
        'on_vault',
        'on_vault_variable',
        'on_vault_by_id',
        'on_resource_group',
        'on_secrets_collection',
        'on_secret_version',
        'gated_on_vault',
      ]
        .map((name) => `${ROLE_ASSIGNMENT}.${name}`)
        .sort(),
    );
    const accepted = reads
      .filter((block) => scopeFinding(attribute(block.body, 'scope')) === undefined)
      .map(address);
    expect(accepted).toEqual(
      expect.arrayContaining([
        `${ROLE_ASSIGNMENT}.one_secret`,
        `${ROLE_ASSIGNMENT}.one_secret_by_id`,
      ]),
    );
  });

  it('the pair reading finds exactly the fixture manifest pairs in the compliant module, and none with the gate off', () => {
    const reading = readSecretReads(loadModule(ID_002_FIXTURE_MODULE));
    expect(reading.findings).toEqual([]);
    expect(reading.pairs).toEqual(manifestPairs(fixtureManifest));
    expect(reading.pairs).toEqual(
      [
        pairKey('first', 'database-url'),
        pairKey('first', 'first-token'),
        pairKey('second', 'database-url'),
        pairKey('third', 'third-key'),
      ].sort(),
    );
    expect(reading.pairsWithGateOff).toEqual([]);
  });

  it('the pair reading finds the extra pairs of a cross product of workloads and secrets', () => {
    const reading = readSecretReads(loadModule(join(PAIRS_FIXTURES, 'cross-product')));
    expect(reading.findings).toEqual([]);
    expect(reading.pairs).not.toEqual(manifestPairs(fixtureManifest));
    expect(reading.pairs).toContain(pairKey('second', 'first-token'));
    expect(reading.pairs).toContain(pairKey('third', 'database-url'));
  });

  it('the pair reading finds the pairs missing from a module that leaves out the apps', () => {
    const reading = readSecretReads(loadModule(join(PAIRS_FIXTURES, 'jobs-only')));
    expect(reading.findings).toEqual([]);
    expect(reading.pairs).not.toContain(pairKey('third', 'third-key'));
    expect(reading.pairs).not.toEqual(manifestPairs(fixtureManifest));
  });

  it('the pair reading finds the wrong pairs of a module that gives every read to one identity', () => {
    const reading = readSecretReads(loadModule(join(PAIRS_FIXTURES, 'one-principal')));
    expect(reading.findings).toEqual([]);
    expect(reading.pairs).toContain(pairKey('first', 'third-key'));
    expect(reading.pairs).not.toContain(pairKey('third', 'third-key'));
  });

  it('the pair reading refuses the right pairs scoped to the vault', () => {
    const reading = readSecretReads(loadModule(join(PAIRS_FIXTURES, 'vault-scope')));
    expect(reading.findings.join('\n')).toMatch(/scope = var\.key_vault_id is not one secret/);
  });

  it('the pair reading finds the reads a module creates with the gate off', () => {
    const reading = readSecretReads(loadModule(join(PAIRS_FIXTURES, 'ungated')));
    expect(reading.findings).toEqual([]);
    expect(reading.pairsWithGateOff).toEqual(manifestPairs(fixtureManifest));
  });

  it('the evaluator reads for expressions, expanded arguments, conditionals and the manifest', () => {
    const module = loadModule(ID_002_FIXTURE_MODULE);
    const value = evaluate(
      parseExpression(
        'var.workload_secrets_ready ? merge([for k, v in { b = 2, a = 1 } : { (k) = v } if v != 2]...) : {}',
      ),
      { module, variables: { [GATE_VARIABLE]: false } },
    );
    expect(toPlain(value)).toEqual({});
    expect(
      toPlain(
        evaluate(parseExpression('[for k, v in { b = "x", a = "y" } : "${k}=${v}" if v != "x"]'), {
          module,
        }),
      ),
    ).toEqual(['a=y']);
    expect(toPlain(evaluate(parseExpression('keys(local.manifest.apps)'), { module }))).toEqual([
      'tayzu-third-app',
    ]);
  });
});
