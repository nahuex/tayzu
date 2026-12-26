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
 *   instances are D5's nine and, since task 10a.5 (design D19, Q101), the orphan-marker
 *   check's `orphan-marker-check`, each named `tayzu-<workload>-id`; the manifest's apps and
 *   jobs name exactly those ten, `integrations-worker` (`004` task 9.3) and `workflows-worker` (`006` task 10.4), one each; each app and job of the containers module runs under the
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
import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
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
  parseHcl,
  resourcesOf,
  toPlain,
  type Expr,
  type HclAttribute,
  type HclBlock,
  type HclBody,
  type HclModule,
  type HclValue,
} from './__fixtures__/hcl-eval.js';
import {
  MAINTENANCE_ACTIONS,
  MAINTENANCE_ROLE_NAME,
  MAINTENANCE_VARIABLE,
  readMaintenanceRole,
} from './__fixtures__/maintenance-role.js';
import {
  MIGRATION_JOB,
  MIGRATION_STARTER_ACTIONS,
  MIGRATION_STARTER_ROLE_NAME,
  PUSH_ROLE,
  readPipelinePrincipals,
  readReleaseRole,
  RELEASE_ACTIONS,
  RELEASE_ROLE_NAME,
  RELEASE_VARIABLE,
} from './__fixtures__/release-role.js';
import {
  loadInfraTree as loadInfraTreeAt,
  scenarios,
  type InfraTree as EmailInfraTree,
} from './__fixtures__/email-infra.js';
import {
  API_GITHUB_SECRETS,
  GITHUB_SWITCH,
  GITHUB_VAULT_SECRETS,
  INTEGRATIONS_WORKER,
  switches,
  WORKERS,
  WORKFLOWS_WORKER,
} from './__fixtures__/workers-infra.js';
import {
  ORPHAN_CHECK_WORKLOAD,
  ORPHAN_ROLE_ACTIONS,
  ORPHAN_ROLE_KEY,
  ORPHAN_ROLE_NAME,
  readOrphanMarkerRole,
  type OrphanRoleReading,
} from './__fixtures__/orphan-marker-role.js';
import {
  ENVIRONMENT_VARIABLE,
  readRoleDefinitionIds,
  type RoleDefinitionIdReading,
} from './__fixtures__/role-definition-ids.js';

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

/**
 * D5: "One user-assigned managed identity per workload", and D19: "a user-assigned identity
 * for the job", the orphan-marker check's (task 10a.5, Q101).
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
  INTEGRATIONS_WORKER.identity,
  // `006` task 10.4.
  WORKFLOWS_WORKER.identity,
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

/**
 * The variables with the gate set. GitHub's switch goes with it where the file has one, so that
 * the gate-on runs see the integrations worker too (`004` task 9.3).
 */
function withGate(values: Record<string, unknown>, on: boolean): Record<string, unknown> {
  return {
    ...values,
    [GATE_VARIABLE]: on,
    ...(Object.hasOwn(values, GITHUB_SWITCH) ? { [GITHUB_SWITCH]: on } : {}),
  };
}

/** A copy of a variables file with the gate set, written under `dir`. */
function writeGateVarFile(source: string, dir: string, tag: string, gate: Gate): string {
  const target = join(dir, `${tag}.gate-${gate}.tfvars.json`);
  writeFileSync(target, JSON.stringify(withGate(readJsonObject(source), gate === 'on')));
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
  github = gate,
): ReadonlyMap<string, HclValue>[] {
  const variables = switches(gate, github);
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
function readSecretReads(module: HclModule, github = true): SecretReadReading {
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
        for (const bindings of instancesOf(block, module, gate, gate && github)) {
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
  const value = evaluate(key, { module, variables: switches(true, true), bindings });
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
          const items = evaluate(forEach.expression, {
            module,
            variables: switches(true, true),
            bindings,
          });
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
    ).toEqual([
      'api',
      'backfill',
      INTEGRATIONS_WORKER.identity,
      'reconcile',
      WORKFLOWS_WORKER.identity,
    ]);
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

  it.each(WORKERS)(
    'What the worker can reach: the identity of $app reads its own secrets, and nothing else (004 D11, 006 D10)',
    ({ identity, secrets }) => {
      const { pairs, findings } = readSecretReads(loadModule(IDENTITIES_DIR));
      expect(findings).toEqual([]);
      expect(pairs.filter((pair) => pair.startsWith(`${identity} reads `))).toEqual(
        Object.values(secrets)
          .map((secret) => pairKey(identity, secret))
          .sort(),
      );
    },
  );

  it('only the workflows worker reads the private key of the secrets and the address of its role, with GitHub or without it (006 D10)', () => {
    const module = loadModule(IDENTITIES_DIR);
    for (const github of [true, false]) {
      const { pairs, findings } = readSecretReads(module, github);
      expect(findings).toEqual([]);
      const readersOf = (secret: string): string[] =>
        pairs.filter((pair) => pair.endsWith(` reads ${secret}`));
      for (const secret of ['workflow-secrets-private-key', 'workflows-database-url']) {
        expect(readersOf(secret)).toEqual([pairKey(WORKFLOWS_WORKER.identity, secret)]);
      }
      expect(readersOf('workflow-secrets-public-key')).toEqual([
        pairKey('api', 'workflow-secrets-public-key'),
      ]);
      expect(readersOf('workflow-callback-key')).toEqual([
        pairKey('api', 'workflow-callback-key'),
        pairKey(WORKFLOWS_WORKER.identity, 'workflow-callback-key'),
      ]);
    }
  });

  it('without the App of GitHub, no identity reads a secret that only an environment with the App has (004 D2)', () => {
    const module = loadModule(IDENTITIES_DIR);
    const readsOf = (github: boolean): string[] => {
      const { pairs, findings } = readSecretReads(module, github);
      expect(findings).toEqual([]);
      return pairs.filter((pair) =>
        GITHUB_VAULT_SECRETS.some((secret) => pair.endsWith(` reads ${secret}`)),
      );
    };
    expect(readsOf(true)).toEqual(
      [
        ...Object.values(API_GITHUB_SECRETS).map((secret) => pairKey('api', secret)),
        pairKey(INTEGRATIONS_WORKER.identity, 'github-app-private-key'),
        pairKey(INTEGRATIONS_WORKER.identity, 'integrations-database-url'),
      ].sort(),
    );
    expect(readsOf(false)).toEqual([]);
    // Two of the API and the three of the integrations worker: the private key is not of the API (Q13).
    expect(readSecretReads(module, true).pairs).toHaveLength(
      readSecretReads(module, false).pairs.length + 5,
    );
    // The API keeps its own.
    expect(readSecretReads(module, false).pairs).toContain(pairKey('api', 'database-url'));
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

// =======================================================================================
// `046` task 7.2 (design D5; Q65): no broad role for a workload, and the collector's
// ingestion role.
// =======================================================================================

/*
 * D5: "No workload identity holds Owner, Contributor, User Access Administrator or a
 * role-assignment role; a Checkov policy test asserts it (D2)."
 *
 * Spec scenario "No workload holds a broad role" (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** every role assignment of an environment's IaC is statically checked
 * - **THEN** no managed identity of a workload holds Owner, Contributor, User Access
 *   Administrator or a role-assignment role
 *
 * Q65: "the identity holds `Monitoring Metrics Publisher` on the Application Insights
 * resource only [...] task 7.2 asserts the role."
 *
 * ## Contract (red phase: the root declares no Monitoring Metrics Publisher assignment)
 *
 * - Policy `TAYZU_ID_003` (`infra/__fixtures__/checkov/TAYZU_ID_003.yaml`): no
 *   `azurerm_role_assignment` connected to an `azurerm_user_assigned_identity` names Owner
 *   or Contributor (exact names, any case), a role-assignment role by name (one containing
 *   "role assignment", "access administrator", "access control administrator" or "RBAC
 *   admin": User Access Administrator, Role Based Access Control Administrator, Key Vault
 *   Data Access Administrator), or the built-in id of Owner, Contributor, User Access
 *   Administrator, Role Based Access Control Administrator or Key Vault Data Access
 *   Administrator. Zero failed checks for each environment, the gate off and on; self-tests
 *   over `__fixtures__/checkov-id-003/`.
 * - What Checkov cannot connect or render, read from the HCL: every role assignment under
 *   `infra/` whose principal may be a workload identity (anything but a variable the root
 *   takes from its own variables, the bootstrap principals of D5 and D17) names its role
 *   statically, and that role is not broad by name, by built-in id, or as a custom
 *   `azurerm_role_definition` of the same module whose name is broad or whose `actions`
 *   cover `Microsoft.Authorization/roleAssignments/write`.
 * - The built-in role ids live in `__fixtures__/checkov-id-003/built-in-roles.json`, not in
 *   this file (gitleaks' generic rule).
 * - Q65, read from the HCL:
 *   - exactly one `azurerm_role_assignment` under `infra/` names Monitoring Metrics
 *     Publisher (by name or by its built-in id), declared in `infra/modules/identities`;
 *   - it makes exactly one instance with `workload_secrets_ready` on, at most one with it
 *     off (whether it is gated is left open), and its principal is
 *     `azurerm_user_assigned_identity.workload["otel-collector"].principal_id`;
 *   - its `scope` is `var.<argument>`, and the root's `module "identities"` sets that
 *     argument to `"${data.azurerm_resource_group.environment.id}/providers/Microsoft.Insights/components/${<name>}"`
 *     (one literal or interpolated name segment, evaluated for each environment): the
 *     Application Insights resource, never the resource group or the workspace;
 *   - `TAYZU_ID_003` evaluates and passes that assignment.
 *
 * ## The shape the implementation needs (for the implementer)
 *
 * - The Application Insights component is not declared yet (task 8.1, `azapi`
 *   `Microsoft.Insights/components`). Its id reaches the identities module the way the
 *   vault's does (see the root's locals): the root builds it from
 *   `data.azurerm_resource_group.environment.id` and a root local holding the component's
 *   name, never from an output of `module.monitoring`, so Checkov keeps rendering the
 *   identities module; the monitoring module of task 8.1 then names the component with that
 *   same local.
 * - In `infra/modules/identities`: a variable for that id, and one
 *   `azurerm_role_assignment` with `role_definition_name = "Monitoring Metrics Publisher"`,
 *   `scope = var.<that variable>`,
 *   `principal_id = azurerm_user_assigned_identity.workload["otel-collector"].principal_id`.
 */

const ID_003 = 'TAYZU_ID_003';
const ID_003_FIXTURE = join(FIXTURES_ROOT, 'checkov-id-003');
const BUILT_IN_ROLES_PATH = join(ID_003_FIXTURE, 'built-in-roles.json');

const ROLE_DEFINITION = 'azurerm_role_definition';
const COLLECTOR_WORKLOAD = 'otel-collector';
const IDENTITIES_SOURCE = './modules/identities';
const ROOT_SOURCE = '';
const ENVIRONMENT_RESOURCE_GROUP_ID = 'data.azurerm_resource_group.environment.id';
/** The operation a role-assignment role exists to grant. */
const ROLE_ASSIGNMENTS_WRITE = 'microsoft.authorization/roleassignments/write';

/** D5's broad roles by name: Owner, Contributor, and any role-assignment role. */
const BROAD_ROLE_NAME =
  /^\s*(?:owner|contributor)\s*$|role\s*assignment|access\s*(?:control\s*)?administrator|rbac\s*admin/i;

/** `${<resource group id>}/providers/Microsoft.Insights/components/<one segment>`. */
const APPLICATION_INSIGHTS_ID_SHAPE =
  /^\/providers\/Microsoft\.Insights\/components\/(?:|[^/]+)$/;

interface BuiltInRole {
  readonly name: string;
  /** Lowercase. */
  readonly id: string;
}

interface BuiltInRoles {
  readonly broad: readonly BuiltInRole[];
  readonly collectorIngestion: BuiltInRole;
}

function builtInRole(value: unknown, where: string): BuiltInRole {
  if (!isRecord(value) || typeof value.name !== 'string' || typeof value.id !== 'string') {
    throw new Error(`${BUILT_IN_ROLES_PATH}: ${where} is not { name, id }`);
  }
  return { name: value.name, id: value.id.toLowerCase() };
}

function readBuiltInRoles(): BuiltInRoles {
  const json = readJsonObject(BUILT_IN_ROLES_PATH);
  if (!Array.isArray(json.broad)) throw new Error(`${BUILT_IN_ROLES_PATH}: broad is not a list`);
  return {
    broad: (json.broad as unknown[]).map((role, i) => builtInRole(role, `broad[${String(i)}]`)),
    collectorIngestion: builtInRole(json.collectorIngestion, 'collectorIngestion'),
  };
}

/** The text of a template with no interpolation, or undefined. */
function staticString(expr: Expr | undefined): string | undefined {
  if (expr?.kind !== 'template') return undefined;
  let text = '';
  for (const part of expr.parts) {
    if (part.kind !== 'literal') return undefined;
    text += part.text;
  }
  return text;
}

/** `a.b.c` of a reference with attribute access only, or undefined. */
function dotted(expr: Expr | undefined): string | undefined {
  if (expr?.kind === 'ref') return expr.name;
  if (expr?.kind !== 'attr') return undefined;
  const target = dotted(expr.target);
  return target === undefined ? undefined : `${target}.${expr.name}`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whether an action pattern (`*` a wildcard, any case) covers `operation`. */
function actionCovers(action: string, operation: string): boolean {
  const pattern = action.toLowerCase().split('*').map(escapeRegExp).join('.*');
  return new RegExp(`^${pattern}$`).test(operation);
}

interface InfraTree {
  readonly root: HclModule;
  /** Each module the root may call, by its `source` (`./modules/<name>`). */
  readonly children: ReadonlyMap<string, HclModule>;
}

function loadInfraTree(): InfraTree {
  return {
    root: loadModule(INFRA_DIR),
    children: new Map(
      infraModuleDirs()
        .filter((dir) => dir !== INFRA_DIR)
        .map((dir) => [`./modules/${basename(dir)}`, loadModule(dir)]),
    ),
  };
}

/** A module read from text, for the self-tests of the readings. */
function moduleFromText(dir: string, text: string): HclModule {
  const body = parseHcl(text);
  const locals = new Map<string, Expr>();
  for (const block of body.blocks) {
    if (block.type !== 'locals') continue;
    for (const found of block.body.attributes) locals.set(found.name, found.expression);
  }
  return {
    dir,
    blocks: body.blocks.map((block) => ({ ...block, file: join(dir, 'main.tf') })),
    locals,
  };
}

function treeFromText(root: string, children: Readonly<Record<string, string>>): InfraTree {
  return {
    root: moduleFromText('/inline', root),
    children: new Map(
      Object.entries(children).map(([source, text]) => [
        source,
        moduleFromText(join('/inline', source), text),
      ]),
    ),
  };
}

/** The root and each child module, with the `source` the root calls it by ('' for the root). */
function modulesOf(tree: InfraTree): [string, HclModule][] {
  return [[ROOT_SOURCE, tree.root], ...tree.children];
}

function moduleCall(tree: InfraTree, source: string): HclBlock | undefined {
  return tree.root.blocks.find(
    (block) =>
      block.type === 'module' &&
      staticString(attribute(block.body, 'source')?.expression) === source,
  );
}

function located(source: string, block: HclBlock): string {
  return `${source === ROOT_SOURCE ? 'infra (root)' : source}: ${address(block)}`;
}

/**
 * Whether an assignment's principal is a bootstrap principal, never a workload identity:
 * `var.<x>` of the root, or `var.<x>` of a module the root sets from a root variable.
 */
function isBootstrapPrincipal(tree: InfraTree, source: string, block: HclBlock): boolean {
  const path = dotted(attribute(block.body, 'principal_id')?.expression)?.split('.');
  if (path?.length !== 2 || path[0] !== 'var') return false;
  if (source === ROOT_SOURCE) return true;
  const call = moduleCall(tree, source);
  const passed = call === undefined ? undefined : attribute(call.body, path[1] ?? '');
  const passedPath = dotted(passed?.expression)?.split('.');
  return passedPath?.length === 2 && passedPath[0] === 'var';
}

type RoleReading =
  | { readonly kind: 'name'; readonly name: string }
  | { readonly kind: 'id'; readonly id: string }
  | {
      readonly kind: 'custom';
      readonly definition: string;
      readonly name: string | undefined;
      readonly actions: readonly string[] | undefined;
    }
  | { readonly kind: 'unreadable'; readonly source: string };

/** The `actions` of a custom role's `permissions` blocks, or undefined if not static. */
function customActions(definition: HclBlock): string[] | undefined {
  const actions: string[] = [];
  for (const permissions of childBlocks(definition.body, 'permissions')) {
    const found = attribute(permissions.body, 'actions');
    if (found === undefined) continue;
    if (found.expression.kind !== 'tuple') return undefined;
    for (const item of found.expression.items) {
      const action = staticString(item);
      if (action === undefined) return undefined;
      actions.push(action);
    }
  }
  if (childBlocks(definition.body, 'dynamic').length > 0) return undefined;
  return actions;
}

/** The role an assignment names, read statically. */
function readRole(block: HclBlock, module: HclModule): RoleReading {
  const name = attribute(block.body, 'role_definition_name');
  if (name !== undefined) {
    const value = staticString(name.expression);
    return value === undefined
      ? { kind: 'unreadable', source: `role_definition_name = ${name.source}` }
      : { kind: 'name', name: value };
  }
  const id = attribute(block.body, 'role_definition_id');
  if (id === undefined) {
    return { kind: 'unreadable', source: 'no role_definition_name or role_definition_id' };
  }
  const literal = staticString(id.expression);
  if (literal !== undefined) return { kind: 'id', id: literal };
  const path = dotted(id.expression)?.split('.');
  if (
    path?.length === 3 &&
    path[0] === ROLE_DEFINITION &&
    ['role_definition_resource_id', 'role_definition_id', 'id'].includes(path[2] ?? '')
  ) {
    const definition = resourcesOf(module, ROLE_DEFINITION).find(
      (found) => found.labels[1] === path[1],
    );
    if (definition !== undefined) {
      return {
        kind: 'custom',
        definition: address(definition),
        name: staticString(attribute(definition.body, 'name')?.expression),
        actions: customActions(definition),
      };
    }
  }
  return { kind: 'unreadable', source: `role_definition_id = ${id.source}` };
}

/** Why a role is broad (D5), or undefined when it is not. */
function broadRoleFinding(role: RoleReading, roles: BuiltInRoles): string | undefined {
  switch (role.kind) {
    case 'name': {
      const lower = role.name.trim().toLowerCase();
      if (
        BROAD_ROLE_NAME.test(role.name) ||
        roles.broad.some((broad) => broad.name.toLowerCase() === lower)
      ) {
        return `names the broad role "${role.name}"`;
      }
      return undefined;
    }
    case 'id': {
      const lower = role.id.toLowerCase();
      const broad = roles.broad.find((found) => lower.includes(found.id));
      return broad === undefined ? undefined : `names ${broad.name} by its built-in id`;
    }
    case 'custom': {
      if (role.name === undefined || role.actions === undefined) {
        return `names the custom role ${role.definition}, whose name or actions are not static`;
      }
      if (BROAD_ROLE_NAME.test(role.name)) {
        return `names the custom role ${role.definition}, "${role.name}"`;
      }
      const writer = role.actions.find((action) => actionCovers(action, ROLE_ASSIGNMENTS_WRITE));
      return writer === undefined
        ? undefined
        : `names the custom role ${role.definition}, whose action ${writer} writes role assignments`;
    }
    case 'unreadable':
      return `does not name its role statically (${role.source})`;
  }
}

interface BroadRoleReading {
  /** Every role assignment of the tree, `<source>: <type>.<name>`. */
  readonly assignments: readonly string[];
  /** The assignments whose principal may be a workload identity. */
  readonly workloadReachable: readonly string[];
  /** Each assignment that may give a workload identity a broad or unreadable role. */
  readonly findings: readonly string[];
}

/** Every role assignment of the tree that may reach a workload identity, and its role. */
function readBroadRoles(tree: InfraTree, roles: BuiltInRoles): BroadRoleReading {
  const assignments: string[] = [];
  const workloadReachable: string[] = [];
  const findings: string[] = [];
  for (const [source, module] of modulesOf(tree)) {
    for (const block of resourcesOf(module, ROLE_ASSIGNMENT)) {
      const name = located(source, block);
      assignments.push(name);
      if (isBootstrapPrincipal(tree, source, block)) continue;
      workloadReachable.push(name);
      const finding = broadRoleFinding(readRole(block, module), roles);
      if (finding !== undefined) {
        findings.push(`${name} ${finding}, and its principal may be a workload identity`);
      }
    }
  }
  return { assignments, workloadReachable, findings };
}

/** A Monitoring Metrics Publisher assignment, by name (any case) or by its built-in id. */
function isCollectorIngestionAssignment(block: HclBlock, roles: BuiltInRoles): boolean {
  if (block.labels[0] !== ROLE_ASSIGNMENT) return false;
  const name = staticString(attribute(block.body, 'role_definition_name')?.expression);
  const id = attribute(block.body, 'role_definition_id')?.source.toLowerCase() ?? '';
  return (
    name?.trim().toLowerCase() === roles.collectorIngestion.name.toLowerCase() ||
    id.includes(roles.collectorIngestion.id)
  );
}

interface CollectorIngestionReading {
  /** Every Monitoring Metrics Publisher assignment of the tree, `<source>: <type>.<name>`. */
  readonly assignments: readonly string[];
  /** `<type>.<name>` of the one assignment, when it is in the identities module. */
  readonly identitiesAddress: string | undefined;
  /** The workload of each instance with the gate on. */
  readonly principalsWithGateOn: readonly string[];
  readonly findings: readonly string[];
}

/** Why the root's argument is not the Application Insights resource's id, or undefined. */
function applicationInsightsIdFinding(
  argument: HclAttribute,
  root: HclModule,
  environments: readonly Readonly<Record<string, HclValue>>[],
): string | undefined {
  const expr = argument.expression;
  const shape = templateShape(expr);
  const first = expr.kind === 'template' ? expr.parts[0] : undefined;
  const last = expr.kind === 'template' ? expr.parts[expr.parts.length - 1] : undefined;
  if (
    shape === undefined ||
    !APPLICATION_INSIGHTS_ID_SHAPE.test(shape) ||
    first?.kind !== 'interpolation' ||
    dotted(first.expression) !== ENVIRONMENT_RESOURCE_GROUP_ID ||
    last === undefined
  ) {
    return (
      `${argument.name} = ${argument.source} is not the Application Insights resource's id, ` +
      `\${${ENVIRONMENT_RESOURCE_GROUP_ID}}/providers/Microsoft.Insights/components/<name>`
    );
  }
  for (const variables of environments) {
    let name: HclValue;
    try {
      name =
        last.kind === 'interpolation'
          ? evaluate(last.expression, { module: root, variables })
          : last.text.slice(last.text.lastIndexOf('/') + 1);
    } catch (error) {
      return `${argument.name}: cannot evaluate the component's name: ${messageOf(error)}`;
    }
    if (typeof name !== 'string' || !/^[^/\s]+$/.test(name)) {
      return `${argument.name}: the component's name is not one segment`;
    }
  }
  return undefined;
}

/** The collector's ingestion role (Q65): its assignments, principal and scope. */
function readCollectorIngestion(
  tree: InfraTree,
  roles: BuiltInRoles,
  environments: readonly Readonly<Record<string, HclValue>>[],
): CollectorIngestionReading {
  const found = modulesOf(tree).flatMap(([source, module]) =>
    resourcesOf(module, ROLE_ASSIGNMENT)
      .filter((block) => isCollectorIngestionAssignment(block, roles))
      .map((block) => ({ source, module, block })),
  );
  const assignments = found.map(({ source, block }) => located(source, block));
  const findings: string[] = [];
  const principalsWithGateOn: string[] = [];
  const result = (identitiesAddress?: string): CollectorIngestionReading => ({
    assignments,
    identitiesAddress,
    principalsWithGateOn,
    findings,
  });
  const [only] = found;
  if (only === undefined || found.length !== 1) {
    findings.push(
      `${String(found.length)} Monitoring Metrics Publisher assignments under infra/, not ` +
        `exactly one: [${assignments.join(', ')}]`,
    );
    return result();
  }
  const { source, module, block } = only;
  const name = located(source, block);
  if (source !== IDENTITIES_SOURCE) {
    findings.push(`${name} is not declared in ${IDENTITIES_SOURCE}`);
    return result();
  }
  const key = workloadPrincipalKey(attribute(block.body, 'principal_id'));
  if (key === undefined) {
    findings.push(
      `${name}: principal_id is not ${IDENTITY_TYPE}.workload[<workload>].principal_id`,
    );
  }
  for (const gate of [true, false]) {
    let instances: ReadonlyMap<string, HclValue>[];
    try {
      instances = instancesOf(block, module, gate);
    } catch (error) {
      findings.push(`${name}: cannot evaluate its instances: ${messageOf(error)}`);
      continue;
    }
    if (gate ? instances.length !== 1 : instances.length > 1) {
      findings.push(
        `${name}: ${String(instances.length)} instances with the gate ${gate ? 'on' : 'off'}`,
      );
    }
    if (key === undefined) continue;
    for (const bindings of instances) {
      try {
        const workload = evaluateKey(key, module, bindings);
        if (gate) principalsWithGateOn.push(workload);
        if (workload !== COLLECTOR_WORKLOAD) {
          findings.push(`${name}: an instance is given to the ${workload} identity`);
        }
      } catch (error) {
        findings.push(`${name}: cannot evaluate its principal: ${messageOf(error)}`);
      }
    }
  }
  const scope = attribute(block.body, 'scope');
  const scopePath = dotted(scope?.expression)?.split('.');
  if (scopePath?.length !== 2 || scopePath[0] !== 'var') {
    findings.push(`${name}: scope = ${scope?.source ?? '(none)'} is not a variable the root sets`);
    return result(address(block));
  }
  const call = moduleCall(tree, source);
  const argument = call === undefined ? undefined : attribute(call.body, scopePath[1] ?? '');
  if (argument === undefined) {
    findings.push(`${name}: the root's module call does not set ${scopePath[1] ?? ''}`);
    return result(address(block));
  }
  const scopeFindingText = applicationInsightsIdFinding(argument, tree.root, environments);
  if (scopeFindingText !== undefined) findings.push(`${name}: ${scopeFindingText}`);
  return result(address(block));
}

/** Each environment's scalar variables, for evaluating root locals. */
function environmentVariables(): Record<string, HclValue>[] {
  return ENVIRONMENTS.map(({ path }) => {
    const variables: Record<string, HclValue> = {};
    for (const [name, value] of Object.entries(readJsonObject(path))) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        variables[name] = value;
      }
    }
    return variables;
  });
}

// ---------------------------------------------------------------------------------------
// The TAYZU_ID_003 Checkov runs.
// ---------------------------------------------------------------------------------------

const id003RealRuns = new Map<string, CheckovReport>();
const id003FixtureRuns = new Map<Gate, CheckovReport>();

function id003RealRun(environment: string, gate: Gate): CheckovPolicyOutcome {
  const report = id003RealRuns.get(runKey(environment, gate));
  if (report === undefined) throw new Error(`no ${ID_003} run for ${environment}, gate ${gate}`);
  return outcomeOf(report, ID_003);
}

function id003FixtureRun(gate: Gate): CheckovPolicyOutcome {
  const report = id003FixtureRuns.get(gate);
  if (report === undefined) throw new Error(`no ${ID_003} run of its fixture, gate ${gate}`);
  return outcomeOf(report, ID_003);
}

const ID_003_PASSES: readonly SelfTestCase[] = [
  { resource: `${ROLE_ASSIGNMENT}.acr_pull`, why: 'a narrow role to a workload identity' },
  { resource: `${ROLE_ASSIGNMENT}.metrics_publisher`, why: "the collector's ingestion role" },
  {
    resource: `${ROLE_ASSIGNMENT}.metrics_publisher_by_id`,
    why: "the collector's ingestion role by its id",
  },
  {
    resource: `${ROLE_ASSIGNMENT}.network_contributor`,
    why: 'a resource-specific Contributor role is not Contributor',
  },
  {
    resource: `${ROLE_ASSIGNMENT}.contributor_to_bootstrap_principal`,
    why: 'Contributor to a bootstrap principal, not a workload',
  },
  { resource: `${ROLE_ASSIGNMENT}.owner_to_group`, why: 'Owner to a group, not a workload' },
  {
    resource: `module.identities.${ROLE_ASSIGNMENT}.acr_pull`,
    why: 'a narrow role to each workload identity of a module',
  },
];

const ID_003_FAILS: readonly SelfTestCase[] = [
  { resource: `${ROLE_ASSIGNMENT}.owner`, why: 'Owner' },
  { resource: `${ROLE_ASSIGNMENT}.owner_by_id`, why: 'Owner by its id' },
  { resource: `${ROLE_ASSIGNMENT}.owner_lowercase`, why: 'Owner in another case' },
  { resource: `${ROLE_ASSIGNMENT}.contributor`, why: 'Contributor' },
  { resource: `${ROLE_ASSIGNMENT}.contributor_by_id`, why: 'Contributor by its id' },
  {
    resource: `${ROLE_ASSIGNMENT}.contributor_by_uppercase_id`,
    why: 'Contributor by its id in upper case',
  },
  { resource: `${ROLE_ASSIGNMENT}.user_access_administrator`, why: 'User Access Administrator' },
  {
    resource: `${ROLE_ASSIGNMENT}.user_access_administrator_by_id`,
    why: 'User Access Administrator by its id',
  },
  {
    resource: `${ROLE_ASSIGNMENT}.rbac_administrator`,
    why: 'Role Based Access Control Administrator',
  },
  {
    resource: `${ROLE_ASSIGNMENT}.rbac_administrator_by_id`,
    why: 'Role Based Access Control Administrator by its id',
  },
  {
    resource: `${ROLE_ASSIGNMENT}.vault_data_access_administrator`,
    why: 'Key Vault Data Access Administrator, a role-assignment role',
  },
  {
    resource: `${ROLE_ASSIGNMENT}.vault_data_access_administrator_by_id`,
    why: 'Key Vault Data Access Administrator by its id',
  },
  {
    resource: `${ROLE_ASSIGNMENT}.role_assignment_writer`,
    why: 'a role named for writing role assignments',
  },
  { resource: `${ROLE_ASSIGNMENT}.gated_contributor`, why: 'Contributor, gated' },
  {
    resource: `module.identities.${ROLE_ASSIGNMENT}.workload_contributor`,
    why: 'Contributor to each workload identity of a module, gated',
  },
];

describe('infra: no workload holds a broad role (046 D5; spec scenario "No workload holds a broad role")', () => {
  beforeAll(async () => {
    const real = ENVIRONMENTS.flatMap(({ environment, path }) =>
      GATES.map(async (gate) => {
        id003RealRuns.set(
          runKey(environment, gate),
          await runCheckov({
            checks: [ID_003],
            varFile: writeGateVarFile(path, scratch, `${environment}-id-003`, gate),
          }),
        );
      }),
    );
    const fixtures = GATES.map(async (gate) => {
      id003FixtureRuns.set(
        gate,
        await runCheckov({
          checks: [ID_003],
          varFile: writeGateVarFile(
            join(ID_003_FIXTURE, 'fixture.tfvars.json'),
            scratch,
            `fixture-${ID_003}`,
            gate,
          ),
          directory: ID_003_FIXTURE,
        }),
      );
    });
    await Promise.all([...real, ...fixtures]);
  }, CHECKOV_TIMEOUT_MS);

  it(`${ID_003} is a policy registered under infra/__fixtures__/checkov`, () => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${ID_003} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(ID_003);
  });

  it.each(environmentGates)(
    `$environment, gate $gate: zero failed ${ID_003} checks (no workload identity holds Owner, Contributor, User Access Administrator or a role-assignment role)`,
    ({ environment, gate }) => {
      const outcome = id003RealRun(environment, gate);
      expect(outcome.failed.map(describeResult), `resources failing ${ID_003}`).toEqual([]);
    },
  );

  it.each(environmentGates)(
    `$environment, gate $gate: ${ID_003} evaluates and passes the workloads' registry pulls in module.identities`,
    ({ environment, gate }) => {
      expect(
        resources(id003RealRun(environment, gate).passed),
        `${ID_003} passes module.identities.${ROLE_ASSIGNMENT}.acr_pull`,
      ).toContain(`module.identities.${ROLE_ASSIGNMENT}.acr_pull`);
    },
  );

  it.each(environmentGates)(
    `$environment, gate $gate: ${ID_003} never fails the collector's Monitoring Metrics Publisher assignment, and passes it with the gate on`,
    ({ environment, gate }) => {
      const reading = readCollectorIngestion(
        loadInfraTree(),
        readBuiltInRoles(),
        environmentVariables(),
      );
      expect(
        reading.identitiesAddress,
        `no Monitoring Metrics Publisher assignment in ${IDENTITIES_SOURCE}`,
      ).toBeDefined();
      const passed = resources(id003RealRun(environment, gate).passed);
      if (gate === 'on') {
        expect(passed).toContain(`module.identities.${reading.identitiesAddress ?? ''}`);
      }
      expect(resources(id003RealRun(environment, gate).failed)).not.toContain(
        `module.identities.${reading.identitiesAddress ?? ''}`,
      );
    },
  );

  it('every role assignment under infra/ that may reach a workload identity names a narrow role, statically (what Checkov cannot connect across modules)', () => {
    const reading = readBroadRoles(loadInfraTree(), readBuiltInRoles());
    expect(
      reading.workloadReachable,
      'the reading sees the workload identities assignments',
    ).toContain(`${IDENTITIES_SOURCE}: ${ROLE_ASSIGNMENT}.acr_pull`);
    expect(
      reading.findings,
      'role assignments that may give a workload a broad or unreadable role',
    ).toEqual([]);
  });

  it('the built-in roles the readings use are D5 broad roles and Q65 ingestion role', () => {
    const roles = readBuiltInRoles();
    expect(roles.broad.map((role) => role.name)).toEqual(
      expect.arrayContaining(['Owner', 'Contributor', 'User Access Administrator']),
    );
    expect(roles.broad.map((role) => role.name)).toContain(
      'Role Based Access Control Administrator',
    );
    for (const role of roles.broad) {
      expect(role.id, role.name).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    }
    expect(roles.collectorIngestion.name).toBe('Monitoring Metrics Publisher');
  });

  it.each(GATES.flatMap((gate) => ID_003_PASSES.map((testCase) => ({ gate, ...testCase }))))(
    `${ID_003} self-test, gate $gate, passes $resource: $why`,
    ({ gate, resource }) => {
      const outcome = id003FixtureRun(gate);
      expect(resources(outcome.passed)).toContain(resource);
      expect(resources(outcome.failed)).not.toContain(resource);
    },
  );

  it.each(GATES.flatMap((gate) => ID_003_FAILS.map((testCase) => ({ gate, ...testCase }))))(
    `${ID_003} self-test, gate $gate, fails $resource: $why`,
    ({ gate, resource }) => {
      const outcome = id003FixtureRun(gate);
      expect(resources(outcome.failed)).toContain(resource);
      expect(resources(outcome.passed)).not.toContain(resource);
    },
  );
});

describe("infra: the collector's identity holds Monitoring Metrics Publisher on the Application Insights resource only (046 Q65)", () => {
  const roles = readBuiltInRoles();

  it('exactly one Monitoring Metrics Publisher assignment exists under infra/, in the identities module', () => {
    const reading = readCollectorIngestion(loadInfraTree(), roles, environmentVariables());
    expect(reading.assignments, 'the Monitoring Metrics Publisher assignments').toHaveLength(1);
    expect(reading.identitiesAddress, `declared in ${IDENTITIES_SOURCE}`).toBeDefined();
  });

  it("it is given to the collector's identity only, once: no other workload holds the role", () => {
    const reading = readCollectorIngestion(loadInfraTree(), roles, environmentVariables());
    expect(reading.principalsWithGateOn, 'the identities holding the role, gate on').toEqual([
      COLLECTOR_WORKLOAD,
    ]);
  });

  it("its scope is the environment's Application Insights resource, never the resource group or the workspace", () => {
    const reading = readCollectorIngestion(loadInfraTree(), roles, environmentVariables());
    expect(reading.assignments).toHaveLength(1);
    expect(reading.findings, "the collector's ingestion role").toEqual([]);
  });
});

describe('infra: the HCL readings of the broad roles and the ingestion role are not vacuous (self-tests)', () => {
  const roles = readBuiltInRoles();
  const ownerId = roles.broad.find((role) => role.name === 'Owner')?.id ?? 'no-owner-id';
  const ingestionId = roles.collectorIngestion.id;
  const environments: Record<string, HclValue>[] = [
    { environment: 'sandbox' },
    { environment: 'production' },
  ];

  const IDENTITIES = `
locals {
  workloads = toset(["api", "otel-collector"])
}

resource "azurerm_user_assigned_identity" "workload" {
  for_each = local.workloads
  name     = "tayzu-\${each.key}-id"
}

resource "azurerm_role_assignment" "acr_pull" {
  for_each             = local.workloads
  scope                = "registry"
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.workload[each.key].principal_id
}

resource "azurerm_role_assignment" "acr_push" {
  scope                = "registry"
  role_definition_name = "AcrPush"
  principal_id         = var.release_identity_principal_id
}

resource "azurerm_role_definition" "job_starter" {
  name  = "Tayzu Job Starter"
  scope = "rg"
  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }
}

resource "azurerm_role_assignment" "job_starter" {
  scope              = "jobs"
  role_definition_id = azurerm_role_definition.job_starter.role_definition_resource_id
  principal_id       = azurerm_user_assigned_identity.workload["api"].principal_id
}

resource "azurerm_role_assignment" "collector_ingestion" {
  scope                = var.application_insights_id
  role_definition_name = "Monitoring Metrics Publisher"
  principal_id         = azurerm_user_assigned_identity.workload["otel-collector"].principal_id
  principal_type       = "ServicePrincipal"
}
`;

  const OPERATOR = `
resource "azurerm_role_assignment" "container_instance_relay_contributor" {
  scope                = "relay"
  role_definition_name = "Contributor"
  principal_id         = var.container_instance_principal_object_id
}
`;

  const EMAIL = `
resource "azurerm_role_definition" "email_sender" {
  name  = "Tayzu ACS Email Sender"
  scope = "acs"
  permissions {
    actions = ["Microsoft.Communication/CommunicationServices/Read"]
  }
}

resource "azurerm_role_assignment" "api_email" {
  scope              = "acs"
  role_definition_id = azurerm_role_definition.email_sender.role_definition_resource_id
  principal_id       = var.api_principal_id
}
`;

  const ROOT = `
data "azurerm_resource_group" "environment" {
  name = "tayzu-\${var.environment}"
}

locals {
  application_insights_name = "tayzu-\${var.environment}-appi"
}

resource "azurerm_role_assignment" "bootstrap_owner" {
  scope                = "subscription"
  role_definition_name = "Owner"
  principal_id         = var.apply_identity_principal_id
}

module "identities" {
  source = "./modules/identities"

  release_identity_principal_id = var.release_identity_principal_id
  application_insights_id       = "\${data.azurerm_resource_group.environment.id}/providers/Microsoft.Insights/components/\${local.application_insights_name}"
}

module "operator" {
  source = "./modules/operator"

  container_instance_principal_object_id = var.container_instance_principal_object_id
}

module "email" {
  source = "./modules/email"

  api_principal_id = module.identities.workload_principals["api"]
}
`;

  function tree(
    changes: {
      readonly root?: string;
      readonly identities?: string;
      readonly operator?: string;
      readonly email?: string;
    } = {},
  ): InfraTree {
    return treeFromText(changes.root ?? ROOT, {
      './modules/identities': changes.identities ?? IDENTITIES,
      './modules/operator': changes.operator ?? OPERATOR,
      './modules/email': changes.email ?? EMAIL,
    });
  }

  function replaced(text: string, from: string, to: string): string {
    if (!text.includes(from)) throw new Error(`the self-test text has no ${from}`);
    return text.replace(from, to);
  }

  const ROOT_APPLICATION_INSIGHTS_ID =
    '"${data.azurerm_resource_group.environment.id}/providers/Microsoft.Insights/components/${local.application_insights_name}"';
  const COLLECTOR_PRINCIPAL =
    'azurerm_user_assigned_identity.workload["otel-collector"].principal_id';

  it('the broad-role reading accepts narrow roles to workloads and broad roles to bootstrap principals', () => {
    const reading = readBroadRoles(tree(), roles);
    expect(reading.findings).toEqual([]);
    expect(reading.workloadReachable).toEqual(
      expect.arrayContaining([
        `./modules/identities: ${ROLE_ASSIGNMENT}.acr_pull`,
        `./modules/identities: ${ROLE_ASSIGNMENT}.job_starter`,
        `./modules/email: ${ROLE_ASSIGNMENT}.api_email`,
      ]),
    );
    expect(reading.workloadReachable).not.toContain(
      `./modules/operator: ${ROLE_ASSIGNMENT}.container_instance_relay_contributor`,
    );
    expect(reading.workloadReachable).not.toContain(
      `infra (root): ${ROLE_ASSIGNMENT}.bootstrap_owner`,
    );
  });

  it.each([
    {
      why: 'Contributor in another module, to a workload principal passed in as a variable',
      changes: {
        email: replaced(
          EMAIL,
          'role_definition_id = azurerm_role_definition.email_sender.role_definition_resource_id',
          'role_definition_name = "Contributor"',
        ),
      },
      finding:
        /\.\/modules\/email: azurerm_role_assignment\.api_email names the broad role "Contributor"/,
    },
    {
      why: 'a bootstrap module variable set from a workload identity',
      changes: {
        root: replaced(
          ROOT,
          'container_instance_principal_object_id = var.container_instance_principal_object_id',
          'container_instance_principal_object_id = module.identities.workload_principals["api"]',
        ),
      },
      finding:
        /\.\/modules\/operator: azurerm_role_assignment\.container_instance_relay_contributor names the broad role "Contributor"/,
    },
    {
      why: 'Owner by its built-in id',
      changes: {
        identities: replaced(
          IDENTITIES,
          'role_definition_name = "AcrPull"',
          `role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/${ownerId}"`,
        ),
      },
      finding: /acr_pull names Owner by its built-in id/,
    },
    {
      why: 'User Access Administrator by name',
      changes: {
        identities: replaced(IDENTITIES, '"AcrPull"', '"User Access Administrator"'),
      },
      finding: /acr_pull names the broad role "User Access Administrator"/,
    },
    {
      why: 'a custom role whose action writes role assignments',
      changes: {
        identities: replaced(
          IDENTITIES,
          '"Microsoft.App/jobs/start/action"',
          '"Microsoft.Authorization/roleAssignments/write"',
        ),
      },
      finding:
        /job_starter names the custom role azurerm_role_definition\.job_starter, whose action Microsoft\.Authorization\/roleAssignments\/write writes role assignments/,
    },
    {
      why: 'a custom role with every action',
      changes: { identities: replaced(IDENTITIES, '"Microsoft.App/jobs/start/action"', '"*"') },
      finding: /job_starter names the custom role .* whose action \* writes role assignments/,
    },
    {
      why: 'a custom role with every authorization action',
      changes: {
        identities: replaced(
          IDENTITIES,
          '"Microsoft.App/jobs/start/action"',
          '"Microsoft.Authorization/*"',
        ),
      },
      finding:
        /job_starter names the custom role .* whose action Microsoft\.Authorization\/\* writes/,
    },
    {
      why: 'a role named by a variable',
      changes: { identities: replaced(IDENTITIES, '"AcrPull"', 'var.pull_role') },
      finding:
        /acr_pull does not name its role statically \(role_definition_name = var\.pull_role\)/,
    },
  ])('the broad-role reading refuses $why', ({ changes, finding }) => {
    expect(readBroadRoles(tree(changes), roles).findings.join('\n')).toMatch(finding);
  });

  it('the ingestion reading accepts the root-built Application Insights id, and a gated assignment', () => {
    const reading = readCollectorIngestion(tree(), roles, environments);
    expect(reading.findings).toEqual([]);
    expect(reading.identitiesAddress).toBe(`${ROLE_ASSIGNMENT}.collector_ingestion`);
    expect(reading.principalsWithGateOn).toEqual([COLLECTOR_WORKLOAD]);
    const gated = readCollectorIngestion(
      tree({
        identities: replaced(
          IDENTITIES,
          'scope                = var.application_insights_id',
          'count = var.workload_secrets_ready ? 1 : 0\n  scope = var.application_insights_id',
        ),
      }),
      roles,
      environments,
    );
    expect(gated.findings).toEqual([]);
  });

  it.each([
    {
      why: 'no ingestion assignment',
      changes: {
        identities: replaced(IDENTITIES, '"Monitoring Metrics Publisher"', '"Monitoring Reader"'),
      },
      finding: /0 Monitoring Metrics Publisher assignments under infra\/, not exactly one/,
    },
    {
      why: 'the resource group',
      changes: {
        root: replaced(
          ROOT,
          ROOT_APPLICATION_INSIGHTS_ID,
          'data.azurerm_resource_group.environment.id',
        ),
      },
      finding:
        /application_insights_id = data\.azurerm_resource_group\.environment\.id is not the Application Insights resource's id/,
    },
    {
      why: 'the workspace',
      changes: {
        root: replaced(
          ROOT,
          ROOT_APPLICATION_INSIGHTS_ID,
          '"${data.azurerm_resource_group.environment.id}/providers/Microsoft.OperationalInsights/workspaces/${local.application_insights_name}"',
        ),
      },
      finding: /is not the Application Insights resource's id/,
    },
    {
      why: 'an output of another module',
      changes: {
        root: replaced(
          ROOT,
          ROOT_APPLICATION_INSIGHTS_ID,
          'module.monitoring.application_insights_id',
        ),
      },
      finding:
        /application_insights_id = module\.monitoring\.application_insights_id is not the Application Insights resource's id/,
    },
    {
      why: 'a child of the component',
      changes: {
        root: replaced(
          ROOT,
          '${local.application_insights_name}"',
          '${local.application_insights_name}/extra"',
        ),
      },
      finding: /is not the Application Insights resource's id/,
    },
    {
      why: 'a scope the root does not set',
      changes: {
        identities: replaced(
          IDENTITIES,
          'scope                = var.application_insights_id',
          'scope                = "/subscriptions/sub/resourceGroups/rg/providers/Microsoft.Insights/components/x"',
        ),
      },
      finding: /scope = .* is not a variable the root sets/,
    },
    {
      why: 'the API identity instead of the collector',
      changes: {
        identities: replaced(
          IDENTITIES,
          COLLECTOR_PRINCIPAL,
          'azurerm_user_assigned_identity.workload["api"].principal_id',
        ),
      },
      finding: /an instance is given to the api identity/,
    },
    {
      why: 'every workload identity',
      changes: {
        identities: replaced(
          replaced(
            IDENTITIES,
            COLLECTOR_PRINCIPAL,
            'azurerm_user_assigned_identity.workload[each.key].principal_id',
          ),
          'scope                = var.application_insights_id',
          'for_each = local.workloads\n  scope = var.application_insights_id',
        ),
      },
      finding: /collector_ingestion: 2 instances with the gate on/,
    },
    {
      why: 'a second assignment of the role, by its id, to another workload',
      changes: {
        identities: `${IDENTITIES}
resource "azurerm_role_assignment" "api_ingestion" {
  scope              = var.application_insights_id
  role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/${ingestionId}"
  principal_id       = azurerm_user_assigned_identity.workload["api"].principal_id
}
`,
      },
      finding: /2 Monitoring Metrics Publisher assignments under infra\/, not exactly one/,
    },
    {
      why: 'the assignment in another module',
      changes: {
        identities: replaced(IDENTITIES, '"Monitoring Metrics Publisher"', '"Monitoring Reader"'),
        operator: `${OPERATOR}
resource "azurerm_role_assignment" "collector_ingestion" {
  scope                = var.application_insights_id
  role_definition_name = "Monitoring Metrics Publisher"
  principal_id         = var.collector_principal_id
}
`,
      },
      finding:
        /\.\/modules\/operator: azurerm_role_assignment\.collector_ingestion is not declared in \.\/modules\/identities/,
    },
  ])('the ingestion reading refuses $why', ({ changes, finding }) => {
    expect(readCollectorIngestion(tree(changes), roles, environments).findings.join('\n')).toMatch(
      finding,
    );
  });
});

// =======================================================================================
// `046` task 7.4 (design D5, C4 item 4; Q75, Q76): the maintenance identity starts only its
// three jobs.
// =======================================================================================

/*
 * D5: "**Maintenance** (C4 item 4): a custom role allowing only to read and start jobs
 * (`Microsoft.App/jobs/read`, `Microsoft.App/jobs/start/action`; task 1.2 confirms the
 * names), assigned at the scope of the three jobs to the maintenance workflow's federated
 * identity." Q76: its principal id comes from "the required, uncommitted root variable
 * `maintenance_identity_principal_id`". D6: the maintenance jobs are
 * `tayzu-backfill-user-blueprint`, `tayzu-reconcile-users` and `tayzu-cancel-org-deletion`.
 *
 * Spec scenario "The maintenance identity starts only its three jobs"
 * (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** the maintenance identity's role and the maintenance workflow are compared
 * - **THEN** the role's scope is exactly the reversal, backfill and reconcile jobs, and those
 *   are the jobs the workflow starts
 *
 * The second half (the jobs the workflow starts) is in `identity-maintenance-workflow.test.ts`.
 *
 * ## Contract (red phase: the root declares no maintenance role)
 *
 * - Policy `TAYZU_ID_004` (`infra/__fixtures__/checkov/TAYZU_ID_004.yaml`): the role
 *   definition named `Tayzu Maintenance Job Starter` holds exactly the two actions (D5's
 *   spelling), no wildcard, no data action, and its `assignable_scopes` are exactly three
 *   references `azurerm_container_app_job.<name>["<job>"].id` to the three jobs; no other role
 *   definition holds `Microsoft.App/jobs/start/action` or a wildcard that could cover it, except
 *   `Tayzu Migration Starter` (task 7.5, Q91) when its `assignable_scopes` are exactly the
 *   `tayzu-migrate` job and no wildcard covers a start. Zero failed checks in each environment,
 *   the gate off and on, and the policy evaluates and passes the maintenance role in both;
 *   self-tests over `__fixtures__/checkov-id-004/`.
 * - What Checkov cannot see, read from the HCL (`__fixtures__/maintenance-role.ts`):
 *   - exactly one role definition with that name under `infra/`, declared in
 *     `infra/modules/containers`, the module that declares the jobs;
 *   - it is created only with `workload_secrets_ready` on (one instance on, none off), as the
 *     jobs are;
 *   - its scopes are exactly the three jobs, and each is a job the containers module creates;
 *   - its assignments make exactly three instances with the gate on, one per job (scope
 *     `azurerm_container_app_job.<name>[<job>].id`), none with the gate off; each is
 *     `principal_type = "ServicePrincipal"` with the principal the root variable
 *     `maintenance_identity_principal_id`;
 *   - that principal holds no other role assignment anywhere under `infra/`, and no other
 *     role definition can start a job, except the migration starter role at the migration job
 *     only (Q91).
 *
 * ## The shape the implementation needs (for the implementer)
 *
 * Why the containers module, not the identities module: Checkov renders the role's scopes and
 * the assignments' per-job instances only when the jobs are resources of the same module and
 * the scopes list them one by one. Ids built at the root from
 * `data.azurerm_resource_group.environment.id` and passed in as a module variable stay
 * unrendered (`values(...)`, `each.value`), and a `for` expression over the jobs is not
 * rendered either. Referencing the job resources also makes Terraform create the role and its
 * assignments after the jobs, and again when a job is replaced; the identities module cannot
 * wait for the jobs, because the containers module already reads its outputs (a cycle).
 *
 * - Root: the `module "containers"` call passes
 *   `maintenance_identity_principal_id = var.maintenance_identity_principal_id`.
 * - `infra/modules/containers`: a variable `maintenance_identity_principal_id`, and
 *   - `resource "azurerm_role_definition" "<name>"` with
 *     `count = var.workload_secrets_ready ? 1 : 0`, `name = "Tayzu Maintenance Job Starter"`,
 *     a `scope` of the implementer's choice (for example the first job's id),
 *     `assignable_scopes = [azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
 *     azurerm_container_app_job.this["tayzu-reconcile-users"].id,
 *     azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id]` (listed one by one), and
 *     one `permissions` block with
 *     `actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]`;
 *   - `resource "azurerm_role_assignment" "<name>"` with
 *     `for_each = var.workload_secrets_ready ? <a local map or set of the three job names> : {}`
 *     (the gate form `TAYZU_APP_006` renders), `scope = azurerm_container_app_job.this[each.key].id`,
 *     `role_definition_id = azurerm_role_definition.<name>[0].role_definition_resource_id`,
 *     `principal_id = var.maintenance_identity_principal_id` and
 *     `principal_type = "ServicePrincipal"`.
 * - The identities module keeps receiving `maintenance_identity_principal_id` (task 5.5's
 *   registry test) and gives it no role.
 */

const ID_004 = 'TAYZU_ID_004';
const ID_004_FIXTURE = join(FIXTURES_ROOT, 'checkov-id-004');
const CONTAINERS_SOURCE = './modules/containers';

/** D6: the three jobs the maintenance workflow starts, sorted. */
const MAINTENANCE_JOBS: readonly string[] = [
  'tayzu-backfill-user-blueprint',
  'tayzu-cancel-org-deletion',
  'tayzu-reconcile-users',
];

const id004RealRuns = new Map<string, CheckovReport>();
const id004FixtureRuns = new Map<Gate, CheckovReport>();

function id004RealRun(environment: string, gate: Gate): CheckovPolicyOutcome {
  const report = id004RealRuns.get(runKey(environment, gate));
  if (report === undefined) throw new Error(`no ${ID_004} run for ${environment}, gate ${gate}`);
  return outcomeOf(report, ID_004);
}

function id004FixtureRun(gate: Gate): CheckovPolicyOutcome {
  const report = id004FixtureRuns.get(gate);
  if (report === undefined) throw new Error(`no ${ID_004} run of its fixture, gate ${gate}`);
  return outcomeOf(report, ID_004);
}

const ID_004_PASSES: readonly SelfTestCase[] = [
  {
    resource: `${ROLE_DEFINITION}.maintenance`,
    why: 'the two actions, assignable at the three jobs listed one by one',
  },
  {
    resource: `${ROLE_DEFINITION}.maintenance_reordered`,
    why: 'the same in another order, defined at the resource group, with a not_action',
  },
  {
    resource: `${ROLE_DEFINITION}.release_like`,
    why: 'another role that reads and writes apps and jobs but never starts one',
  },
  { resource: `${ROLE_DEFINITION}.email_like`, why: 'another role outside Microsoft.App' },
  {
    resource: `module.containers.${ROLE_DEFINITION}.maintenance`,
    why: 'the real shape: in the module of the jobs, gated as they are',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_starter`,
    why: 'the migration starter role (Q91), assignable only at the migration job',
  },
  {
    resource: `module.containers.${ROLE_DEFINITION}.migration_starter`,
    why: 'the migration starter role (Q91) in the module of the jobs, gated as they are',
  },
];

const ID_004_FAILS: readonly SelfTestCase[] = [
  {
    resource: `${ROLE_DEFINITION}.executions_read`,
    why: 'Microsoft.App/jobs/executions/read, which the maintenance workflow does not need',
  },
  { resource: `${ROLE_DEFINITION}.job_write`, why: 'Microsoft.App/jobs/write in a second block' },
  { resource: `${ROLE_DEFINITION}.jobs_wildcard`, why: 'Microsoft.App/jobs/*' },
  { resource: `${ROLE_DEFINITION}.star`, why: 'the two actions and *' },
  { resource: `${ROLE_DEFINITION}.read_only`, why: 'no start action' },
  { resource: `${ROLE_DEFINITION}.start_only`, why: 'no read action' },
  { resource: `${ROLE_DEFINITION}.data_action`, why: 'a data action' },
  {
    resource: `${ROLE_DEFINITION}.lowercase_actions`,
    why: 'the actions not spelled as D5 spells them',
  },
  { resource: `${ROLE_DEFINITION}.fourth_job`, why: 'assignable at the purge job too' },
  {
    resource: `${ROLE_DEFINITION}.purge_for_reconcile`,
    why: 'assignable at the purge job instead of the reconcile job',
  },
  { resource: `${ROLE_DEFINITION}.two_jobs`, why: 'assignable at two jobs only' },
  { resource: `${ROLE_DEFINITION}.resource_group_scope`, why: 'assignable at the resource group' },
  {
    resource: `${ROLE_DEFINITION}.built_job_ids`,
    why: 'job ids built from a resource group id, which Checkov cannot tie to the jobs',
  },
  {
    resource: `${ROLE_DEFINITION}.for_expression_scopes`,
    why: 'the scopes as a for expression, which Checkov does not render',
  },
  { resource: `${ROLE_DEFINITION}.other_starter`, why: 'another role that starts jobs' },
  {
    resource: `${ROLE_DEFINITION}.other_starter_lowercase`,
    why: 'another role that starts jobs, in lower case',
  },
  { resource: `${ROLE_DEFINITION}.other_app_wildcard`, why: 'another role with Microsoft.App/*' },
  {
    resource: `${ROLE_DEFINITION}.other_jobs_wildcard`,
    why: 'another role with Microsoft.App/jobs/*',
  },
  {
    resource: `${ROLE_DEFINITION}.other_action_wildcard`,
    why: 'another role with Microsoft.App/*/action',
  },
  { resource: `${ROLE_DEFINITION}.other_star`, why: 'another role with *' },
  {
    resource: `module.containers.${ROLE_DEFINITION}.gated_executions_read`,
    why: 'the gated real shape with an extra action',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_starter_other_job`,
    why: 'the migration starter role (Q91) assignable at the purge job instead',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_starter_two_jobs`,
    why: 'the migration starter role (Q91) assignable at the purge job too',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_starter_resource_group`,
    why: 'the migration starter role (Q91) assignable at the resource group',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_starter_built_id`,
    why: 'the migration starter role (Q91) at a job id built from a resource group id',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_starter_wildcard`,
    why: 'the migration starter role (Q91) with Microsoft.App/jobs/*',
  },
  {
    resource: `${ROLE_DEFINITION}.release_starter`,
    why: 'a third role that starts a job, even at the migration job',
  },
];

describe('infra: the maintenance identity starts only its three jobs (046 D5; spec scenario "The maintenance identity starts only its three jobs")', () => {
  beforeAll(async () => {
    const real = ENVIRONMENTS.flatMap(({ environment, path }) =>
      GATES.map(async (gate) => {
        id004RealRuns.set(
          runKey(environment, gate),
          await runCheckov({
            checks: [ID_004],
            varFile: writeGateVarFile(path, scratch, `${environment}-id-004`, gate),
          }),
        );
      }),
    );
    const fixtures = GATES.map(async (gate) => {
      id004FixtureRuns.set(
        gate,
        await runCheckov({
          checks: [ID_004],
          varFile: writeGateVarFile(
            join(ID_004_FIXTURE, 'fixture.tfvars.json'),
            scratch,
            `fixture-${ID_004}`,
            gate,
          ),
          directory: ID_004_FIXTURE,
        }),
      );
    });
    await Promise.all([...real, ...fixtures]);
  }, CHECKOV_TIMEOUT_MS);

  it(`${ID_004} is a policy registered under infra/__fixtures__/checkov`, () => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${ID_004} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(ID_004);
  });

  it.each(environmentGates)(
    `$environment, gate $gate: zero failed ${ID_004} checks (the maintenance role holds only job read and start, at the three jobs; no other role starts a job)`,
    ({ environment, gate }) => {
      const outcome = id004RealRun(environment, gate);
      expect(outcome.failed.map(describeResult), `resources failing ${ID_004}`).toEqual([]);
    },
  );

  it.each(environmentGates)(
    `$environment, gate $gate: ${ID_004} evaluates and passes the maintenance role of module.containers`,
    ({ environment, gate }) => {
      const reading = readMaintenanceRole(loadInfraTree());
      expect(
        reading.checkovAddress,
        `no role definition named "${MAINTENANCE_ROLE_NAME}" under infra/`,
      ).toBeDefined();
      const outcome = id004RealRun(environment, gate);
      expect(resources(outcome.passed), `${ID_004} passes the maintenance role`).toContain(
        reading.checkovAddress,
      );
      expect(resources(outcome.failed)).not.toContain(reading.checkovAddress);
    },
  );

  it(`exactly one role definition named "${MAINTENANCE_ROLE_NAME}" exists under infra/, in the containers module that declares the jobs`, () => {
    const reading = readMaintenanceRole(loadInfraTree());
    expect(reading.definitions, 'the maintenance role definitions').toHaveLength(1);
    expect(reading.source, `declared in ${CONTAINERS_SOURCE}`).toBe(CONTAINERS_SOURCE);
  });

  it('its actions are exactly Microsoft.App/jobs/read and Microsoft.App/jobs/start/action', () => {
    const reading = readMaintenanceRole(loadInfraTree());
    expect(reading.actions, 'the maintenance role actions').toEqual(
      [...MAINTENANCE_ACTIONS].sort(),
    );
  });

  it("the role's scope is exactly the reversal, backfill and reconcile jobs, each a job the containers module creates", () => {
    const reading = readMaintenanceRole(loadInfraTree());
    expect(reading.scopeJobs, 'the jobs of its assignable scopes').toEqual(MAINTENANCE_JOBS);
    for (const job of MAINTENANCE_JOBS) {
      expect(reading.createdJobs, `the containers module creates ${job}`).toContain(job);
    }
  });

  it('the role and its assignments follow workload_secrets_ready, as the jobs do (N10)', () => {
    const reading = readMaintenanceRole(loadInfraTree());
    expect(reading.definitionInstances, 'the role definition instances').toEqual({
      on: 1,
      off: 0,
    });
    expect(reading.assignedJobsWithGateOff, 'assignments created with the gate off').toEqual([]);
  });

  it('it is assigned once per maintenance job, exactly three, to the maintenance principal as a ServicePrincipal', () => {
    const reading = readMaintenanceRole(loadInfraTree());
    expect(reading.assignments.length, 'the maintenance role assignments').toBeGreaterThan(0);
    expect(reading.assignedJobs, 'the job of each assignment instance, gate on').toEqual(
      MAINTENANCE_JOBS,
    );
    expect(reading.findings, 'the maintenance role and its assignments').toEqual([]);
  });

  it(`the maintenance principal (root variable ${MAINTENANCE_VARIABLE}) holds no other role assignment under infra/`, () => {
    const reading = readMaintenanceRole(loadInfraTree());
    expect(reading.maintenancePrincipalAssignments.length).toBeGreaterThan(0);
    expect(
      reading.maintenancePrincipalAssignments,
      'the assignments to the maintenance principal',
    ).toEqual(reading.assignments);
    expect(reading.findings.filter((finding) => finding.includes('maintenance principal'))).toEqual(
      [],
    );
  });

  it.each(GATES.flatMap((gate) => ID_004_PASSES.map((testCase) => ({ gate, ...testCase }))))(
    `${ID_004} self-test, gate $gate, passes $resource: $why`,
    ({ gate, resource }) => {
      const outcome = id004FixtureRun(gate);
      expect(resources(outcome.passed)).toContain(resource);
      expect(resources(outcome.failed)).not.toContain(resource);
    },
  );

  it.each(GATES.flatMap((gate) => ID_004_FAILS.map((testCase) => ({ gate, ...testCase }))))(
    `${ID_004} self-test, gate $gate, fails $resource: $why`,
    ({ gate, resource }) => {
      const outcome = id004FixtureRun(gate);
      expect(resources(outcome.failed)).toContain(resource);
      expect(resources(outcome.passed)).not.toContain(resource);
    },
  );
});

describe('infra: the HCL reading of the maintenance role is not vacuous (self-tests)', () => {
  const ROOT = `
module "containers" {
  source = "./modules/containers"

  workload_secrets_ready            = var.workload_secrets_ready
  maintenance_identity_principal_id = var.maintenance_identity_principal_id
}

module "identities" {
  source = "./modules/identities"

  maintenance_identity_principal_id = var.maintenance_identity_principal_id
  release_identity_principal_id     = var.release_identity_principal_id
}
`;

  const CONTAINERS = `
locals {
  job_names = {
    "tayzu-backfill-user-blueprint" = "tayzu-backfill-user-blueprint"
    "tayzu-reconcile-users"         = "tayzu-reconcile-users"
    "tayzu-cancel-org-deletion"     = "tayzu-cancel-org-deletion"
    "tayzu-purge"                   = "tayzu-purge"
  }
  maintenance_jobs = toset([
    "tayzu-backfill-user-blueprint",
    "tayzu-reconcile-users",
    "tayzu-cancel-org-deletion",
  ])
}

resource "azurerm_container_app_job" "this" {
  for_each = var.workload_secrets_ready ? local.job_names : {}
  name     = each.key
}

resource "azurerm_role_definition" "maintenance_job_starter" {
  count = var.workload_secrets_ready ? 1 : 0

  name  = "Tayzu Maintenance Job Starter"
  scope = azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
  ]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }
}

resource "azurerm_role_assignment" "maintenance_job_start" {
  for_each = var.workload_secrets_ready ? local.maintenance_jobs : []

  scope              = azurerm_container_app_job.this[each.key].id
  role_definition_id = azurerm_role_definition.maintenance_job_starter[0].role_definition_resource_id
  principal_id       = var.maintenance_identity_principal_id
  principal_type     = "ServicePrincipal"
}
`;

  const IDENTITIES = `
resource "azurerm_role_assignment" "acr_push" {
  scope                = "registry"
  role_definition_name = "AcrPush"
  principal_id         = var.release_identity_principal_id
  principal_type       = "ServicePrincipal"
}
`;

  const EMAIL = `
resource "azurerm_role_definition" "acs_email_sender" {
  name  = "Tayzu ACS Email Sender"
  scope = "acs"
  permissions {
    actions = ["Microsoft.Communication/CommunicationServices/Read"]
  }
}
`;

  function tree(
    changes: {
      readonly root?: string;
      readonly containers?: string;
      readonly identities?: string;
      readonly email?: string;
    } = {},
  ): InfraTree {
    return treeFromText(changes.root ?? ROOT, {
      './modules/containers': changes.containers ?? CONTAINERS,
      './modules/identities': changes.identities ?? IDENTITIES,
      './modules/email': changes.email ?? EMAIL,
    });
  }

  function replaced(text: string, from: string, to: string): string {
    if (!text.includes(from)) throw new Error(`the self-test text has no ${from}`);
    return text.replace(from, to);
  }

  const DEFINITION_ACTIONS =
    'actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]';
  const ASSIGNMENT_FOR_EACH = 'for_each = var.workload_secrets_ready ? local.maintenance_jobs : []';

  it('the reading accepts the compliant shape: one role in the containers module, three scopes, three gated assignments', () => {
    const reading = readMaintenanceRole(tree());
    expect(reading.findings).toEqual([]);
    expect(reading.definitions).toEqual([
      `${CONTAINERS_SOURCE}: ${ROLE_DEFINITION}.maintenance_job_starter`,
    ]);
    expect(reading.source).toBe(CONTAINERS_SOURCE);
    expect(reading.checkovAddress).toBe(
      `module.containers.${ROLE_DEFINITION}.maintenance_job_starter`,
    );
    expect(reading.actions).toEqual([...MAINTENANCE_ACTIONS].sort());
    expect(reading.scopeJobs).toEqual(MAINTENANCE_JOBS);
    expect(reading.createdJobs).toEqual([...MAINTENANCE_JOBS, 'tayzu-purge'].sort());
    expect(reading.definitionInstances).toEqual({ on: 1, off: 0 });
    expect(reading.assignedJobs).toEqual(MAINTENANCE_JOBS);
    expect(reading.assignedJobsWithGateOff).toEqual([]);
    expect(reading.maintenancePrincipalAssignments).toEqual([
      `${CONTAINERS_SOURCE}: ${ROLE_ASSIGNMENT}.maintenance_job_start`,
    ]);
    expect(reading.maintenancePrincipalAssignments).toEqual(reading.assignments);
  });

  it('the reading finds no role, and two roles', () => {
    expect(
      readMaintenanceRole(
        tree({
          containers: replaced(
            CONTAINERS,
            'name  = "Tayzu Maintenance Job Starter"',
            'name  = "Tayzu Job Starter"',
          ),
        }),
      ).findings.join('\n'),
    ).toMatch(/0 role definitions named "Tayzu Maintenance Job Starter"/);
    expect(
      readMaintenanceRole(
        tree({
          email: `${EMAIL}
resource "azurerm_role_definition" "second" {
  name  = "Tayzu Maintenance Job Starter"
  scope = "rg"
  permissions {
    actions = ["Microsoft.App/jobs/read"]
  }
}
`,
        }),
      ).findings.join('\n'),
    ).toMatch(/2 role definitions named "Tayzu Maintenance Job Starter"/);
  });

  it.each([
    {
      why: 'an extra action',
      containers: replaced(
        CONTAINERS,
        DEFINITION_ACTIONS,
        'actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action", "Microsoft.App/jobs/executions/read"]',
      ),
      finding: /its actions are \[.*executions\/read.*\], not exactly/,
    },
    {
      why: 'a wildcard action',
      containers: replaced(CONTAINERS, DEFINITION_ACTIONS, 'actions = ["Microsoft.App/jobs/*"]'),
      finding: /its actions are \[Microsoft\.App\/jobs\/\*\], not exactly/,
    },
    {
      why: 'a data action',
      containers: replaced(
        CONTAINERS,
        DEFINITION_ACTIONS,
        `${DEFINITION_ACTIONS}\n    data_actions = ["Microsoft.App/containerApps/exec/action"]`,
      ),
      finding: /it holds data actions/,
    },
    {
      why: 'actions built from a local',
      containers: replaced(CONTAINERS, DEFINITION_ACTIONS, 'actions = local.start_actions'),
      finding: /its actions are not static/,
    },
    {
      why: 'scopes as a for expression',
      containers: replaced(
        CONTAINERS,
        `assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
  ]`,
        'assignable_scopes = [for job in local.maintenance_jobs : azurerm_container_app_job.this[job].id]',
      ),
      finding:
        /assignable_scopes = \[for job in .*\] is not a list of azurerm_container_app_job\.<name>\[<job>\]\.id/,
    },
    {
      why: 'a scope that is the resource group',
      containers: replaced(
        CONTAINERS,
        '    azurerm_container_app_job.this["tayzu-reconcile-users"].id,\n',
        '    var.resource_group_id,\n',
      ),
      finding: /an assignable scope is not azurerm_container_app_job\.<name>\[<job>\]\.id/,
    },
    {
      why: 'an assignment to a workload identity',
      containers: replaced(
        CONTAINERS,
        'principal_id       = var.maintenance_identity_principal_id',
        'principal_id       = var.workload_identities["reversal"].principal_id',
      ),
      finding:
        /principal_id = var\.workload_identities\["reversal"\]\.principal_id is not the root variable maintenance_identity_principal_id/,
    },
    {
      why: 'an assignment without principal_type',
      containers: replaced(CONTAINERS, '  principal_type     = "ServicePrincipal"\n', ''),
      finding: /principal_type = \(none\), not "ServicePrincipal"/,
    },
    {
      why: 'an assignment scoped to the resource group',
      containers: replaced(
        CONTAINERS,
        'scope              = azurerm_container_app_job.this[each.key].id',
        'scope              = var.resource_group_id',
      ),
      finding:
        /scope = var\.resource_group_id is not azurerm_container_app_job\.<name>\[<job>\]\.id/,
    },
    {
      why: 'an assignment whose for_each the gate does not drive',
      containers: replaced(
        CONTAINERS,
        ASSIGNMENT_FOR_EACH,
        'for_each = var.purge_job_enabled ? local.maintenance_jobs : []',
      ),
      finding: /cannot evaluate its instances: .*purge_job_enabled/,
    },
    {
      why: 'an assignment that names the role by name',
      containers: replaced(
        CONTAINERS,
        'role_definition_id = azurerm_role_definition.maintenance_job_starter[0].role_definition_resource_id',
        'role_definition_name = "Tayzu Maintenance Job Starter"',
      ),
      finding: /names the role by name/,
    },
  ])('the reading refuses $why', ({ containers, finding }) => {
    expect(readMaintenanceRole(tree({ containers })).findings.join('\n')).toMatch(finding);
  });

  it('the reading refuses the role in a module without the jobs (the identities module, with root-built ids)', () => {
    const reading = readMaintenanceRole(
      tree({
        containers: replaced(
          CONTAINERS,
          CONTAINERS.slice(CONTAINERS.indexOf('resource "azurerm_role_definition"')),
          '',
        ),
        identities: `${IDENTITIES}
resource "azurerm_role_definition" "maintenance_job_starter" {
  name              = "Tayzu Maintenance Job Starter"
  scope             = var.resource_group_id
  assignable_scopes = values(var.maintenance_job_ids)

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }
}

resource "azurerm_role_assignment" "maintenance_job_start" {
  for_each = var.workload_secrets_ready ? var.maintenance_job_ids : {}

  scope              = each.value
  role_definition_id = azurerm_role_definition.maintenance_job_starter.role_definition_resource_id
  principal_id       = var.maintenance_identity_principal_id
  principal_type     = "ServicePrincipal"
}
`,
      }),
    );
    const findings = reading.findings.join('\n');
    expect(reading.source).toBe('./modules/identities');
    expect(findings).toMatch(/is not declared in the module that declares the jobs/);
    expect(findings).toMatch(
      /assignable_scopes = values\(var\.maintenance_job_ids\) is not a list/,
    );
    expect(findings).toMatch(/scope = each\.value is not azurerm_container_app_job/);
  });

  it('the reading reports a fourth job in the scopes and in the assignments, so the comparison with the three jobs fails', () => {
    const reading = readMaintenanceRole(
      tree({
        containers: replaced(
          replaced(
            CONTAINERS,
            '    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,\n  ]',
            '    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,\n    azurerm_container_app_job.this["tayzu-purge"].id,\n  ]',
          ),
          ASSIGNMENT_FOR_EACH,
          'for_each = var.workload_secrets_ready ? local.job_names : {}',
        ),
      }),
    );
    expect(reading.findings).toEqual([]);
    expect(reading.scopeJobs).toEqual([...MAINTENANCE_JOBS, 'tayzu-purge'].sort());
    expect(reading.assignedJobs).toEqual([...MAINTENANCE_JOBS, 'tayzu-purge'].sort());
    expect(reading.scopeJobs).not.toEqual(MAINTENANCE_JOBS);
  });

  it('the reading reports ungated definitions and assignments, so the gate comparison fails', () => {
    const reading = readMaintenanceRole(
      tree({
        containers: replaced(
          replaced(CONTAINERS, '  count = var.workload_secrets_ready ? 1 : 0\n', ''),
          ASSIGNMENT_FOR_EACH,
          'for_each = local.maintenance_jobs',
        ),
      }),
    );
    expect(reading.definitionInstances).toEqual({ on: 1, off: 1 });
    expect(reading.assignedJobsWithGateOff).toEqual(MAINTENANCE_JOBS);
  });

  it('the reading refuses another role for the maintenance principal, in the root or through a module variable', () => {
    expect(
      readMaintenanceRole(
        tree({
          root: `${ROOT}
resource "azurerm_role_assignment" "maintenance_reader" {
  scope                = "rg"
  role_definition_name = "Reader"
  principal_id         = var.maintenance_identity_principal_id
}
`,
        }),
      ).findings.join('\n'),
    ).toMatch(
      /infra \(root\): azurerm_role_assignment\.maintenance_reader gives the maintenance principal a role other than the job start/,
    );
    expect(
      readMaintenanceRole(
        tree({
          identities: `${IDENTITIES}
resource "azurerm_role_assignment" "maintenance_acr_push" {
  scope                = "registry"
  role_definition_name = "AcrPush"
  principal_id         = var.maintenance_identity_principal_id
}
`,
        }),
      ).findings.join('\n'),
    ).toMatch(
      /\.\/modules\/identities: azurerm_role_assignment\.maintenance_acr_push gives the maintenance principal a role other than the job start/,
    );
  });

  it('the reading refuses another role definition that starts a job, even through a wildcard', () => {
    for (const action of [
      'Microsoft.App/jobs/start/action',
      'microsoft.app/jobs/start/action',
      'Microsoft.App/*',
      'Microsoft.App/jobs/*',
      '*',
    ]) {
      expect(
        readMaintenanceRole(
          tree({
            email: replaced(
              EMAIL,
              '"Microsoft.Communication/CommunicationServices/Read"',
              `"${action}"`,
            ),
          }),
        ).findings.join('\n'),
        action,
      ).toMatch(
        /\.\/modules\/email: azurerm_role_definition\.acs_email_sender is not the maintenance role, but an action starts a job/,
      );
    }
  });

  /** CONTAINERS with the migration job and a migration starter role (Q91) of `scopes`/`actions`. */
  function withMigrationStarter(scopes: string, actions: string): string {
    return `${replaced(
      CONTAINERS,
      '    "tayzu-purge"                   = "tayzu-purge"\n',
      '    "tayzu-purge"                   = "tayzu-purge"\n    "tayzu-migrate"                 = "tayzu-migrate"\n',
    )}
resource "azurerm_role_definition" "migration_starter" {
  count = var.workload_secrets_ready ? 1 : 0

  name              = "Tayzu Migration Starter"
  scope             = azurerm_container_app_job.this["tayzu-migrate"].id
  assignable_scopes = ${scopes}

  permissions {
    actions = ${actions}
  }
}
`;
  }

  const MIGRATION_ACTIONS =
    '["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action", "Microsoft.App/jobs/executions/read"]';

  it('the reading accepts the migration starter role (Q91) that starts only the migration job', () => {
    expect(
      readMaintenanceRole(
        tree({
          containers: withMigrationStarter(
            '[azurerm_container_app_job.this["tayzu-migrate"].id]',
            MIGRATION_ACTIONS,
          ),
        }),
      ).findings,
    ).toEqual([]);
  });

  it.each([
    {
      why: 'at another job',
      scopes: '[azurerm_container_app_job.this["tayzu-purge"].id]',
      actions: MIGRATION_ACTIONS,
      finding: /is the migration starter role, but its assignable scopes are not exactly/,
    },
    {
      why: 'at the migration job and another job',
      scopes:
        '[azurerm_container_app_job.this["tayzu-migrate"].id, azurerm_container_app_job.this["tayzu-purge"].id]',
      actions: MIGRATION_ACTIONS,
      finding: /is the migration starter role, but its assignable scopes are not exactly/,
    },
    {
      why: 'at the resource group',
      scopes: '[var.resource_group_id]',
      actions: MIGRATION_ACTIONS,
      finding: /is the migration starter role, but its assignable scopes are not exactly/,
    },
    {
      why: 'with scopes from a variable',
      scopes: 'var.migration_scopes',
      actions: MIGRATION_ACTIONS,
      finding: /is the migration starter role, but its assignable scopes are not exactly/,
    },
    {
      why: 'with a wildcard that starts jobs',
      scopes: '[azurerm_container_app_job.this["tayzu-migrate"].id]',
      actions: '["Microsoft.App/jobs/*"]',
      finding:
        /is the migration starter role, but its action Microsoft\.App\/jobs\/\* starts jobs through a wildcard/,
    },
  ])(
    'the reading refuses the migration starter role (Q91) $why',
    ({ scopes, actions, finding }) => {
      expect(
        readMaintenanceRole(
          tree({ containers: withMigrationStarter(scopes, actions) }),
        ).findings.join('\n'),
      ).toMatch(finding);
    },
  );

  it('the reading refuses a third role that starts only the migration job', () => {
    expect(
      readMaintenanceRole(
        tree({
          containers: withMigrationStarter(
            '[azurerm_container_app_job.this["tayzu-migrate"].id]',
            MIGRATION_ACTIONS,
          ).replace(
            'name              = "Tayzu Migration Starter"',
            'name              = "Tayzu Release"',
          ),
        }),
      ).findings.join('\n'),
    ).toMatch(
      /\.\/modules\/containers: azurerm_role_definition\.migration_starter is not the maintenance role, but an action starts a job/,
    );
  });
});

// =======================================================================================
// `046` task 7.5 (design D5, D9; Q46, Q75, Q76): the release identity.
// =======================================================================================

/*
 * D5: "the **release** identity (`AcrPush` and write on the environment's container apps and
 * jobs only) to `environment:release-<env>`"; the IaC declares "the release identity's
 * `AcrPush` [...], whose principal ids it reads from the required, uncommitted root variables
 * `release_identity_principal_id` and `maintenance_identity_principal_id`" (Q76). Q46: "a
 * separate release identity (`AcrPush` and write on the apps and jobs only) runs the image and
 * `az containerapp update` steps". Q75: the apply identity's condition "still forbids any
 * assignment to the plan and apply identities". D9: the release updates the migration job, then
 * "the jobs' images, then the API".
 *
 * Spec requirement "Deployments go through the reviewed pipeline only"
 * (`specs/platform-deployment/spec.md`): "Images MUST be pushed and rolled out by a separate
 * release identity that can only push images and update the apps and jobs, always by digest;
 * the identity that applies MUST NOT be able to grant roles to people or to the pipeline's own
 * identities." Scenario "The approved plan is what is applied": "the release job updates every
 * app and job by image digest with the release identity".
 *
 * Task 7.5 Verify: policy `TAYZU_ID_005` (the release identity's principal variable holds only
 * `AcrPush` on the registry and a custom release role, assignable only at the container apps
 * and jobs, whose actions are reading and writing apps and jobs) and that no assignment in the
 * root targets the plan, apply or maintenance identities' principal variables.
 *
 * ## Contract (red phase: the root declares no release role)
 *
 * - Policy `TAYZU_ID_005` (`infra/__fixtures__/checkov/TAYZU_ID_005.yaml`): the role definition
 *   named `Tayzu Release` holds exactly `Microsoft.App/containerApps/read`,
 *   `Microsoft.App/containerApps/write`, `Microsoft.App/jobs/read` and
 *   `Microsoft.App/jobs/write`, no wildcard, no data action, and its `assignable_scopes` are
 *   exactly twelve references (eleven while `github_app_enabled` is off, `004` task 9.3): `azurerm_container_app.api[0].id`,
 *   `azurerm_container_app.workflows_worker[0].id` (`006` task 10.4),
 *   `azurerm_container_app.otel_collector[0].id` and
 *   `azurerm_container_app_job.<name>["<job>"].id` for the eight jobs of
 *   `infra/workloads.json` (task 10a.5 adds `tayzu-orphan-marker-check`, design D9, D19;
 *   Q101); no other role definition holds `containerApps/write`,
 *   `jobs/write` or a wildcard that could cover either. Zero failed checks in each
 *   environment, the gate off and on, and the policy evaluates and passes the release role in
 *   both. Q91: the role definition named `Tayzu Migration Starter` holds exactly
 *   `Microsoft.App/jobs/read`, `Microsoft.App/jobs/start/action` and
 *   `Microsoft.App/jobs/executions/read`, no wildcard, no data action, and its
 *   `assignable_scopes` are exactly one reference, `azurerm_container_app_job.<name>["tayzu-migrate"].id`;
 *   `TAYZU_ID_004` passes it too, and zero failed `TAYZU_ID_004` checks remain. Self-tests over
 *   `__fixtures__/checkov-id-005/`.
 * - What Checkov cannot see, read from the HCL (`__fixtures__/release-role.ts`):
 *   - exactly one role definition with that name under `infra/`, declared in
 *     `infra/modules/containers`, the module that declares the apps and the jobs;
 *   - it is created only with `workload_secrets_ready` on (one instance on, none off), as the
 *     apps and jobs are;
 *   - its scopes are exactly the four apps and the eight jobs, every app and job of the
 *     manifest, each one the containers module creates;
 *   - its assignments make exactly twelve instances with the gate on, one per app and job, none
 *     with the gate off; each is `principal_type = "ServicePrincipal"` with the principal the
 *     root variable `release_identity_principal_id`;
 *   - the migration starter role (Q91) likewise: exactly one definition, in the containers
 *     module, one instance with the gate on and none off, its scope exactly `tayzu-migrate`,
 *     and exactly one assignment, at that job, gated, `ServicePrincipal`, to the root variable
 *     `release_identity_principal_id`;
 *   - that principal holds no other role assignment anywhere under `infra/` but its one
 *     `AcrPush` on the registry (task 5.5), the release role's twelve and the migration starter
 *     role's one, and no other role definition writes an app or a job;
 *   - the root's pipeline principal variables are only `maintenance_identity_principal_id`
 *     (Q76: the plan and apply identities have none), no role assignment declared in the root
 *     module itself (`infra/*.tf`) has a principal that reaches it, directly or through a
 *     local, and no assignment anywhere under `infra/` reaches a plan or apply principal
 *     variable (Q75).
 *
 * ## The shape the implementation needs (for the implementer)
 *
 * Why the containers module, as for the maintenance role (task 7.4): Checkov renders the role's
 * scopes only when the apps and the jobs are resources of the same module and the scopes list
 * them one by one. Ids built at the root from `data.azurerm_resource_group.environment.id` and
 * passed in as a module variable stay unrendered, and a `for` expression over the jobs is not
 * rendered either. Referencing the app and job resources also makes Terraform create the role
 * and its assignments after them, and again when one is replaced; the identities module
 * cannot wait for them, because the containers module already reads its outputs (a cycle).
 *
 * - Root: the `module "containers"` call passes
 *   `release_identity_principal_id = var.release_identity_principal_id`. No
 *   `azurerm_role_assignment` in `infra/*.tf`.
 * - `infra/modules/containers`: a variable `release_identity_principal_id`, and
 *   - `resource "azurerm_role_definition" "<name>"` with
 *     `count = var.workload_secrets_ready ? 1 : 0`, `name = "Tayzu Release"`, a `scope` of the
 *     implementer's choice (for example the API app's id),
 *     `assignable_scopes = [azurerm_container_app.api[0].id,
 *     azurerm_container_app.otel_collector[0].id, azurerm_container_app_job.this["tayzu-migrate"].id,
 *     ... one per job of the manifest ...]` (listed one by one), and one `permissions` block with
 *     `actions = ["Microsoft.App/containerApps/read", "Microsoft.App/containerApps/write",
 *     "Microsoft.App/jobs/read", "Microsoft.App/jobs/write"]`;
 *   - `azurerm_role_assignment`s of that role, in the gate forms `TAYZU_APP_006` renders: one
 *     per app with `count = var.workload_secrets_ready ? 1 : 0` and
 *     `scope = azurerm_container_app.<label>[0].id`, and one for the jobs with
 *     `for_each = var.workload_secrets_ready ? local.job_names : {}` and
 *     `scope = azurerm_container_app_job.this[each.key].id`; each with
 *     `role_definition_id = azurerm_role_definition.<name>[0].role_definition_resource_id`,
 *     `principal_id = var.release_identity_principal_id` and
 *     `principal_type = "ServicePrincipal"`;
 *   - Q91: `resource "azurerm_role_definition" "<name2>"` with
 *     `count = var.workload_secrets_ready ? 1 : 0`, `name = "Tayzu Migration Starter"`,
 *     `assignable_scopes = [azurerm_container_app_job.this["tayzu-migrate"].id]` and one
 *     `permissions` block with `actions = ["Microsoft.App/jobs/read",
 *     "Microsoft.App/jobs/start/action", "Microsoft.App/jobs/executions/read"]`, and one
 *     `azurerm_role_assignment` with `count = var.workload_secrets_ready ? 1 : 0`,
 *     `scope = azurerm_container_app_job.this["tayzu-migrate"].id`,
 *     `role_definition_id = azurerm_role_definition.<name2>[0].role_definition_resource_id`,
 *     `principal_id = var.release_identity_principal_id` and
 *     `principal_type = "ServicePrincipal"`.
 * - The identities module keeps the release principal's one `AcrPush` (task 5.5) and gives it
 *   no other role.
 */

const ID_005 = 'TAYZU_ID_005';
const ID_005_FIXTURE = join(FIXTURES_ROOT, 'checkov-id-005');

/**
 * D5, D9: the apps and the jobs the release updates, every app and job of
 * `infra/workloads.json`, sorted; task 10a.5 adds the orphan-marker check's job (D19, Q101).
 */
const RELEASE_TARGETS: readonly string[] = [
  'tayzu-api',
  'tayzu-backfill-user-blueprint',
  'tayzu-cancel-org-deletion',
  INTEGRATIONS_WORKER.app,
  'tayzu-migrate',
  'tayzu-orphan-marker-check',
  'tayzu-otel-collector',
  'tayzu-purge',
  'tayzu-purge-warning',
  'tayzu-rate-limit-prune',
  'tayzu-reconcile-users',
  WORKFLOWS_WORKER.app,
];

const id005RealRuns = new Map<string, CheckovReport>();
const id005FixtureRuns = new Map<Gate, CheckovReport>();

/** A policy's outcome in the 7.5 run of an environment, which runs both TAYZU_ID_004 and 005. */
function id005RealRun(
  environment: string,
  gate: Gate,
  policy: typeof ID_004 | typeof ID_005 = ID_005,
): CheckovPolicyOutcome {
  const report = id005RealRuns.get(runKey(environment, gate));
  if (report === undefined) throw new Error(`no ${ID_005} run for ${environment}, gate ${gate}`);
  return outcomeOf(report, policy);
}

function id005FixtureRun(gate: Gate): CheckovPolicyOutcome {
  const report = id005FixtureRuns.get(gate);
  if (report === undefined) throw new Error(`no ${ID_005} run of its fixture, gate ${gate}`);
  return outcomeOf(report, ID_005);
}

/** The manifest's apps and jobs, sorted. */
function manifestTargets(): string[] {
  const manifest = readJsonObject(WORKLOADS_PATH);
  const { apps, jobs } = manifest;
  if (!isRecord(apps) || !isRecord(jobs)) {
    throw new Error(`${WORKLOADS_PATH}: apps or jobs is not an object`);
  }
  return [...Object.keys(apps), ...Object.keys(jobs)].sort();
}

const ID_005_PASSES: readonly SelfTestCase[] = [
  {
    resource: `${ROLE_DEFINITION}.release`,
    why: 'the four actions, assignable at the three apps and the eight jobs listed one by one',
  },
  {
    resource: `${ROLE_DEFINITION}.release_reordered`,
    why: 'the same in another order, defined at the resource group, with a not_action',
  },
  {
    resource: `${ROLE_DEFINITION}.release_with_worker`,
    why: 'the integrations worker too, with its switch on (004 task 9.3)',
  },
  {
    resource: `${ROLE_DEFINITION}.release_without_worker`,
    why: 'the same definition with the switch off',
  },
  {
    resource: `${ROLE_DEFINITION}.maintenance_like`,
    why: 'another role that reads and starts jobs but never writes one',
  },
  { resource: `${ROLE_DEFINITION}.email_like`, why: 'another role outside Microsoft.App' },
  {
    resource: `module.containers.${ROLE_DEFINITION}.release`,
    why: 'the expected shape: in the module of the apps and jobs, gated as they are',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_starter`,
    why: 'the migration starter role (Q91): job read, start and execution read, at the migration job only',
  },
  {
    resource: `module.containers.${ROLE_DEFINITION}.migration_starter`,
    why: 'the migration starter role (Q91) in the module of the jobs, gated as they are',
  },
];

const ID_005_FAILS: readonly SelfTestCase[] = [
  { resource: `${ROLE_DEFINITION}.job_start`, why: 'Microsoft.App/jobs/start/action' },
  { resource: `${ROLE_DEFINITION}.app_delete`, why: 'Microsoft.App/containerApps/delete' },
  {
    resource: `${ROLE_DEFINITION}.role_assignment_write`,
    why: 'Microsoft.Authorization/roleAssignments/write in a second block',
  },
  { resource: `${ROLE_DEFINITION}.apps_wildcard`, why: 'Microsoft.App/containerApps/*' },
  { resource: `${ROLE_DEFINITION}.star`, why: 'the four actions and *' },
  { resource: `${ROLE_DEFINITION}.data_action`, why: 'a data action' },
  { resource: `${ROLE_DEFINITION}.read_only`, why: 'no write action' },
  { resource: `${ROLE_DEFINITION}.no_job_write`, why: 'no Microsoft.App/jobs/write' },
  {
    resource: `${ROLE_DEFINITION}.lowercase_actions`,
    why: 'the actions not spelled as Microsoft spells them',
  },
  { resource: `${ROLE_DEFINITION}.no_collector`, why: 'not assignable at the collector app' },
  {
    resource: `${ROLE_DEFINITION}.other_app_for_collector`,
    why: 'assignable at another app instead of the collector',
  },
  {
    resource: `${ROLE_DEFINITION}.release_other_twelfth`,
    why: 'a twelfth app that is not the integrations worker',
  },
  {
    resource: `${ROLE_DEFINITION}.release_worker_for_collector`,
    why: 'the integrations worker instead of the collector',
  },
  {
    resource: `${ROLE_DEFINITION}.no_workflows_worker`,
    why: 'not assignable at the workflows worker (006 task 10.4)',
  },
  {
    resource: `${ROLE_DEFINITION}.release_worker_for_workflows_worker`,
    why: 'the integrations worker instead of the workflows worker',
  },
  { resource: `${ROLE_DEFINITION}.no_migrate`, why: 'not assignable at the migration job' },
  {
    resource: `${ROLE_DEFINITION}.no_orphan_marker_check`,
    why: "not assignable at the orphan-marker check's job (D19, Q101)",
  },
  {
    resource: `${ROLE_DEFINITION}.purge_twice`,
    why: 'the purge job twice instead of the warning job',
  },
  {
    resource: `${ROLE_DEFINITION}.resource_group_too`,
    why: 'assignable at the resource group too',
  },
  {
    resource: `${ROLE_DEFINITION}.resource_group_scope`,
    why: 'assignable at the resource group only',
  },
  {
    resource: `${ROLE_DEFINITION}.built_ids`,
    why: 'app and job ids built from a resource group id, which Checkov cannot tie to them',
  },
  {
    resource: `${ROLE_DEFINITION}.for_expression_scopes`,
    why: 'the job scopes as a for expression, which Checkov does not render',
  },
  {
    resource: `${ROLE_DEFINITION}.other_app_writer`,
    why: 'another role with Microsoft.App/containerApps/write',
  },
  {
    resource: `${ROLE_DEFINITION}.other_job_writer`,
    why: 'another role with Microsoft.App/jobs/write',
  },
  {
    resource: `${ROLE_DEFINITION}.other_writer_lowercase`,
    why: 'another role that writes apps, in lower case',
  },
  { resource: `${ROLE_DEFINITION}.other_app_wildcard`, why: 'another role with Microsoft.App/*' },
  {
    resource: `${ROLE_DEFINITION}.other_apps_wildcard`,
    why: 'another role with Microsoft.App/containerApps/*',
  },
  {
    resource: `${ROLE_DEFINITION}.other_jobs_wildcard`,
    why: 'another role with Microsoft.App/jobs/*',
  },
  {
    resource: `${ROLE_DEFINITION}.other_write_wildcard`,
    why: 'another role with Microsoft.App/*/write',
  },
  { resource: `${ROLE_DEFINITION}.other_star`, why: 'another role with *' },
  {
    resource: `module.containers.${ROLE_DEFINITION}.gated_job_start`,
    why: 'the gated expected shape with a job start',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_no_executions_read`,
    why: 'the migration starter role (Q91) without the execution read',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_job_write`,
    why: 'the migration starter role (Q91) with Microsoft.App/jobs/write',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_wildcard`,
    why: 'the migration starter role (Q91) with Microsoft.App/jobs/*',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_data_action`,
    why: 'the migration starter role (Q91) with a data action',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_lowercase`,
    why: 'the migration starter role (Q91), its actions not spelled as Microsoft spells them',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_other_job`,
    why: 'the migration starter role (Q91) assignable at the purge job instead',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_two_jobs`,
    why: 'the migration starter role (Q91) assignable at the purge job too',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_api_app`,
    why: 'the migration starter role (Q91) assignable at the API app',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_resource_group`,
    why: 'the migration starter role (Q91) assignable at the resource group',
  },
  {
    resource: `${ROLE_DEFINITION}.migration_built_id`,
    why: 'the migration starter role (Q91) at a job id built from a resource group id',
  },
];

describe('infra: the release identity only pushes images and updates the apps and jobs (046 D5, D9, Q46; spec requirement "Deployments go through the reviewed pipeline only")', () => {
  beforeAll(async () => {
    const real = ENVIRONMENTS.flatMap(({ environment, path }) =>
      GATES.map(async (gate) => {
        id005RealRuns.set(
          runKey(environment, gate),
          await runCheckov({
            checks: [ID_005, ID_004],
            varFile: writeGateVarFile(path, scratch, `${environment}-id-005`, gate),
          }),
        );
      }),
    );
    const fixtures = GATES.map(async (gate) => {
      id005FixtureRuns.set(
        gate,
        await runCheckov({
          checks: [ID_005],
          varFile: writeGateVarFile(
            join(ID_005_FIXTURE, 'fixture.tfvars.json'),
            scratch,
            `fixture-${ID_005}`,
            gate,
          ),
          directory: ID_005_FIXTURE,
        }),
      );
    });
    await Promise.all([...real, ...fixtures]);
  }, CHECKOV_TIMEOUT_MS);

  it(`${ID_005} is a policy registered under infra/__fixtures__/checkov`, () => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${ID_005} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(ID_005);
  });

  it.each(environmentGates)(
    `$environment, gate $gate: zero failed ${ID_005} checks (the release role only reads and writes the apps and jobs, at them only; no other role writes an app or a job)`,
    ({ environment, gate }) => {
      const outcome = id005RealRun(environment, gate);
      expect(outcome.failed.map(describeResult), `resources failing ${ID_005}`).toEqual([]);
    },
  );

  it.each(environmentGates)(
    `$environment, gate $gate: ${ID_005} evaluates and passes the release role of module.containers`,
    ({ environment, gate }) => {
      const reading = readReleaseRole(loadInfraTree());
      expect(
        reading.checkovAddress,
        `no role definition named "${RELEASE_ROLE_NAME}" under infra/`,
      ).toBeDefined();
      const outcome = id005RealRun(environment, gate);
      expect(resources(outcome.passed), `${ID_005} passes the release role`).toContain(
        reading.checkovAddress,
      );
      expect(resources(outcome.failed)).not.toContain(reading.checkovAddress);
    },
  );

  it(`exactly one role definition named "${RELEASE_ROLE_NAME}" exists under infra/, in the containers module that declares the apps and the jobs`, () => {
    const reading = readReleaseRole(loadInfraTree());
    expect(reading.definitions, 'the release role definitions').toHaveLength(1);
    expect(reading.source, `declared in ${CONTAINERS_SOURCE}`).toBe(CONTAINERS_SOURCE);
  });

  it('its actions are exactly reading and writing container apps and jobs: no start, no delete, no role assignment, no wildcard, no data action', () => {
    const reading = readReleaseRole(loadInfraTree());
    expect(reading.actions, 'the release role actions').toEqual([...RELEASE_ACTIONS].sort());
    expect(
      reading.findings.filter((finding) => finding.includes('data actions')),
      'the release role data actions',
    ).toEqual([]);
  });

  it('no other role definition under infra/ writes an app or a job', () => {
    const reading = readReleaseRole(loadInfraTree());
    expect(
      reading.findings.filter((finding) => finding.includes('is not the release role')),
    ).toEqual([]);
  });

  it("the role is assignable only at the container apps and jobs: exactly the manifest's four apps and eight jobs, each one the containers module creates", () => {
    expect(manifestTargets(), 'the apps and jobs of infra/workloads.json').toEqual(RELEASE_TARGETS);
    const reading = readReleaseRole(loadInfraTree());
    expect(reading.scopeTargets, 'the apps and jobs of its assignable scopes').toEqual(
      RELEASE_TARGETS,
    );
    for (const target of RELEASE_TARGETS) {
      expect(reading.createdTargets, `the containers module creates ${target}`).toContain(target);
    }
  });

  it('the role and its assignments follow workload_secrets_ready, as the apps and jobs do (N10)', () => {
    const reading = readReleaseRole(loadInfraTree());
    expect(reading.definitionInstances, 'the role definition instances').toEqual({
      on: 1,
      off: 0,
    });
    expect(reading.assignments.length, 'the release role assignments').toBeGreaterThan(0);
    expect(reading.assignedTargetsWithGateOff, 'assignments created with the gate off').toEqual([]);
  });

  it('without the App of GitHub, the role and its assignments leave out the integrations worker only, which does not exist (004 D2)', () => {
    const { withoutGithub } = readReleaseRole(loadInfraTree());
    const targets = RELEASE_TARGETS.filter((target) => target !== INTEGRATIONS_WORKER.app);
    expect(withoutGithub).toEqual({ scopeTargets: targets, assignedTargets: targets });
  });

  it('it is assigned once per app and job, exactly twelve, to the release principal as a ServicePrincipal', () => {
    const reading = readReleaseRole(loadInfraTree());
    expect(reading.assignments.length, 'the release role assignments').toBeGreaterThan(0);
    expect(reading.assignedTargets, 'the app or job of each assignment instance, gate on').toEqual(
      RELEASE_TARGETS,
    );
    expect(reading.findings, 'the release role, its assignments and its principal').toEqual([]);
  });

  it.each(environmentGates)(
    `$environment, gate $gate: ${ID_005} evaluates and passes the migration starter role of module.containers (Q91)`,
    ({ environment, gate }) => {
      const reading = readReleaseRole(loadInfraTree()).migration;
      expect(
        reading.checkovAddress,
        `no role definition named "${MIGRATION_STARTER_ROLE_NAME}" under infra/`,
      ).toBeDefined();
      const outcome = id005RealRun(environment, gate);
      expect(resources(outcome.passed), `${ID_005} passes the migration starter role`).toContain(
        reading.checkovAddress,
      );
      expect(resources(outcome.failed)).not.toContain(reading.checkovAddress);
    },
  );

  it.each(environmentGates)(
    `$environment, gate $gate: ${ID_004} evaluates and passes the migration starter role, the one other role that starts a job (Q91)`,
    ({ environment, gate }) => {
      const reading = readReleaseRole(loadInfraTree()).migration;
      expect(
        reading.checkovAddress,
        `no role definition named "${MIGRATION_STARTER_ROLE_NAME}" under infra/`,
      ).toBeDefined();
      const outcome = id005RealRun(environment, gate, ID_004);
      expect(outcome.failed.map(describeResult), `resources failing ${ID_004}`).toEqual([]);
      expect(resources(outcome.passed), `${ID_004} passes the migration starter role`).toContain(
        reading.checkovAddress,
      );
    },
  );

  it(`exactly one role definition named "${MIGRATION_STARTER_ROLE_NAME}" exists under infra/, in the containers module (Q91)`, () => {
    const reading = readReleaseRole(loadInfraTree()).migration;
    expect(reading.definitions, 'the migration starter role definitions').toHaveLength(1);
    expect(reading.source, `declared in ${CONTAINERS_SOURCE}`).toBe(CONTAINERS_SOURCE);
  });

  it('the migration starter role holds exactly job read, job start and execution read, and no data action (Q91)', () => {
    const reading = readReleaseRole(loadInfraTree()).migration;
    expect(reading.actions, 'the migration starter role actions').toEqual(
      [...MIGRATION_STARTER_ACTIONS].sort(),
    );
    expect(
      reading.findings.filter((finding) => finding.includes('data actions')),
      'the migration starter role data actions',
    ).toEqual([]);
  });

  it(`the migration starter role is assignable only at ${MIGRATION_JOB}, a job the containers module creates (Q91)`, () => {
    const reading = readReleaseRole(loadInfraTree()).migration;
    expect(reading.scopeTargets, 'the jobs of its assignable scopes').toEqual([MIGRATION_JOB]);
    expect(reading.createdTargets, `the containers module creates ${MIGRATION_JOB}`).toContain(
      MIGRATION_JOB,
    );
  });

  it('the migration starter role and its assignment follow workload_secrets_ready (Q91, N10)', () => {
    const reading = readReleaseRole(loadInfraTree()).migration;
    expect(reading.definitionInstances, 'the role definition instances').toEqual({
      on: 1,
      off: 0,
    });
    expect(reading.assignments.length, 'the migration starter role assignments').toBeGreaterThan(0);
    expect(reading.assignedTargetsWithGateOff, 'assignments created with the gate off').toEqual([]);
  });

  it(`the migration starter role is assigned exactly once, at ${MIGRATION_JOB}, to the release principal as a ServicePrincipal (Q91)`, () => {
    const reading = readReleaseRole(loadInfraTree()).migration;
    expect(reading.assignments, 'the migration starter role assignments').toHaveLength(1);
    expect(reading.assignedTargets, 'the job of each assignment instance, gate on').toEqual([
      MIGRATION_JOB,
    ]);
    expect(reading.findings, 'the migration starter role and its assignment').toEqual([]);
  });

  it(`the release principal (root variable ${RELEASE_VARIABLE}) holds exactly ${PUSH_ROLE} on the registry, the release role and the migration starter role`, () => {
    const reading = readReleaseRole(loadInfraTree());
    expect(reading.pushAssignments, `the release principal's ${PUSH_ROLE}`).toEqual([
      `${IDENTITIES_SOURCE}: ${ROLE_ASSIGNMENT}.acr_push`,
    ]);
    expect(reading.assignments.length, 'the release role assignments').toBeGreaterThan(0);
    expect(reading.migration.assignments, 'the migration starter role assignments').toHaveLength(1);
    expect(
      [...reading.releasePrincipalAssignments].sort(),
      'the assignments to the release principal',
    ).toEqual(
      [...reading.pushAssignments, ...reading.assignments, ...reading.migration.assignments].sort(),
    );
    expect(reading.findings.filter((finding) => finding.includes('release principal'))).toEqual([]);
  });

  it.each(GATES.flatMap((gate) => ID_005_PASSES.map((testCase) => ({ gate, ...testCase }))))(
    `${ID_005} self-test, gate $gate, passes $resource: $why`,
    ({ gate, resource }) => {
      const outcome = id005FixtureRun(gate);
      expect(resources(outcome.passed)).toContain(resource);
      expect(resources(outcome.failed)).not.toContain(resource);
    },
  );

  it.each(GATES.flatMap((gate) => ID_005_FAILS.map((testCase) => ({ gate, ...testCase }))))(
    `${ID_005} self-test, gate $gate, fails $resource: $why`,
    ({ gate, resource }) => {
      const outcome = id005FixtureRun(gate);
      expect(resources(outcome.failed)).toContain(resource);
      expect(resources(outcome.passed)).not.toContain(resource);
    },
  );
});

describe("infra: no assignment in the root targets the plan, apply or maintenance identities' principal variables (046 D5, Q75, Q76)", () => {
  it(`the root's pipeline principal variables are only ${MAINTENANCE_VARIABLE}: the plan and apply identities have none (Q76)`, () => {
    expect(readPipelinePrincipals(loadInfraTree()).variables).toEqual([MAINTENANCE_VARIABLE]);
  });

  it('no role assignment declared in infra/*.tf reaches them, and no assignment under infra/ reaches a plan or apply principal (Q75)', () => {
    const reading = readPipelinePrincipals(loadInfraTree());
    expect(reading.findings, 'assignments to the pipeline identities').toEqual([]);
  });
});

describe('infra: the HCL readings of the release role and the pipeline principals are not vacuous (self-tests)', () => {
  const ROOT = `
variable "release_identity_principal_id" {
  type = string
}

variable "maintenance_identity_principal_id" {
  type = string
}

variable "operator_group_object_id" {
  type = string
}

module "containers" {
  source = "./modules/containers"

  workload_secrets_ready            = var.workload_secrets_ready
  release_identity_principal_id     = var.release_identity_principal_id
  maintenance_identity_principal_id = var.maintenance_identity_principal_id
}

module "identities" {
  source = "./modules/identities"

  release_identity_principal_id     = var.release_identity_principal_id
  maintenance_identity_principal_id = var.maintenance_identity_principal_id
}

module "email" {
  source = "./modules/email"

  operator_group_object_id = var.operator_group_object_id
}
`;

  const CONTAINERS = `
locals {
  job_names = {
    "tayzu-migrate" = "tayzu-migrate"
    "tayzu-purge"   = "tayzu-purge"
  }
}

resource "azurerm_container_app" "api" {
  count = var.workload_secrets_ready ? 1 : 0
  name  = "tayzu-api"
}

resource "azurerm_container_app" "otel_collector" {
  count = var.workload_secrets_ready ? 1 : 0
  name  = "tayzu-otel-collector"
}

resource "azurerm_container_app_job" "this" {
  for_each = var.workload_secrets_ready ? local.job_names : {}
  name     = each.key
}

resource "azurerm_role_definition" "release" {
  count = var.workload_secrets_ready ? 1 : 0

  name  = "Tayzu Release"
  scope = azurerm_container_app.api[0].id
  assignable_scopes = [
    azurerm_container_app.api[0].id,
    azurerm_container_app.otel_collector[0].id,
    azurerm_container_app_job.this["tayzu-migrate"].id,
    azurerm_container_app_job.this["tayzu-purge"].id,
  ]

  permissions {
    actions = ["Microsoft.App/containerApps/read", "Microsoft.App/containerApps/write", "Microsoft.App/jobs/read", "Microsoft.App/jobs/write"]
  }
}

resource "azurerm_role_assignment" "release_api" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azurerm_container_app.api[0].id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "release_otel_collector" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azurerm_container_app.otel_collector[0].id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "release_jobs" {
  for_each = var.workload_secrets_ready ? local.job_names : {}

  scope              = azurerm_container_app_job.this[each.key].id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_definition" "migration_starter" {
  count = var.workload_secrets_ready ? 1 : 0

  name              = "Tayzu Migration Starter"
  scope             = azurerm_container_app_job.this["tayzu-migrate"].id
  assignable_scopes = [azurerm_container_app_job.this["tayzu-migrate"].id]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action", "Microsoft.App/jobs/executions/read"]
  }
}

resource "azurerm_role_assignment" "migration_starter" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azurerm_container_app_job.this["tayzu-migrate"].id
  role_definition_id = azurerm_role_definition.migration_starter[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "maintenance_job_starter" {
  for_each = var.workload_secrets_ready ? local.job_names : {}

  scope                = azurerm_container_app_job.this[each.key].id
  role_definition_name = "Tayzu Maintenance Job Starter"
  principal_id         = var.maintenance_identity_principal_id
  principal_type       = "ServicePrincipal"
}
`;

  const IDENTITIES = `
resource "azurerm_container_registry" "this" {
  name = "registry"
}

resource "azurerm_role_assignment" "acr_push" {
  scope                = azurerm_container_registry.this.id
  role_definition_name = "AcrPush"
  principal_id         = var.release_identity_principal_id
  principal_type       = "ServicePrincipal"
}
`;

  const EMAIL = `
resource "azurerm_role_definition" "acs_email_sender" {
  name  = "Tayzu ACS Email Sender"
  scope = "acs"
  permissions {
    actions = ["Microsoft.Communication/CommunicationServices/Read"]
  }
}

resource "azurerm_role_assignment" "operator_sender" {
  scope              = "acs"
  role_definition_id = azurerm_role_definition.acs_email_sender.role_definition_resource_id
  principal_id       = var.operator_group_object_id
  principal_type     = "Group"
}
`;

  const SELF_TEST_TARGETS = ['tayzu-api', 'tayzu-migrate', 'tayzu-otel-collector', 'tayzu-purge'];

  function tree(
    changes: {
      readonly root?: string;
      readonly containers?: string;
      readonly identities?: string;
      readonly email?: string;
    } = {},
  ): InfraTree {
    return treeFromText(changes.root ?? ROOT, {
      './modules/containers': changes.containers ?? CONTAINERS,
      './modules/identities': changes.identities ?? IDENTITIES,
      './modules/email': changes.email ?? EMAIL,
    });
  }

  function replaced(text: string, from: string, to: string): string {
    if (!text.includes(from)) throw new Error(`the self-test text has no ${from}`);
    return text.replace(from, to);
  }

  const DEFINITION_ACTIONS =
    'actions = ["Microsoft.App/containerApps/read", "Microsoft.App/containerApps/write", "Microsoft.App/jobs/read", "Microsoft.App/jobs/write"]';
  const SCOPES = `assignable_scopes = [
    azurerm_container_app.api[0].id,
    azurerm_container_app.otel_collector[0].id,
    azurerm_container_app_job.this["tayzu-migrate"].id,
    azurerm_container_app_job.this["tayzu-purge"].id,
  ]`;
  const JOBS_FOR_EACH = `resource "azurerm_role_assignment" "release_jobs" {
  for_each = var.workload_secrets_ready ? local.job_names : {}`;
  const JOBS_PRINCIPAL = `  scope              = azurerm_container_app_job.this[each.key].id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id`;

  it('the release reading accepts the expected shape: one role in the containers module, four scopes, four gated assignments, one AcrPush', () => {
    const reading = readReleaseRole(tree());
    expect(reading.findings).toEqual([]);
    expect(reading.definitions).toEqual([`${CONTAINERS_SOURCE}: ${ROLE_DEFINITION}.release`]);
    expect(reading.source).toBe(CONTAINERS_SOURCE);
    expect(reading.checkovAddress).toBe(`module.containers.${ROLE_DEFINITION}.release`);
    expect(reading.actions).toEqual([...RELEASE_ACTIONS].sort());
    expect(reading.scopeTargets).toEqual(SELF_TEST_TARGETS);
    expect(reading.createdTargets).toEqual(SELF_TEST_TARGETS);
    expect(reading.definitionInstances).toEqual({ on: 1, off: 0 });
    expect(reading.assignments).toEqual([
      `${CONTAINERS_SOURCE}: ${ROLE_ASSIGNMENT}.release_api`,
      `${CONTAINERS_SOURCE}: ${ROLE_ASSIGNMENT}.release_otel_collector`,
      `${CONTAINERS_SOURCE}: ${ROLE_ASSIGNMENT}.release_jobs`,
    ]);
    expect(reading.assignedTargets).toEqual(SELF_TEST_TARGETS);
    expect(reading.assignedTargetsWithGateOff).toEqual([]);
    expect(reading.pushAssignments).toEqual([`${IDENTITIES_SOURCE}: ${ROLE_ASSIGNMENT}.acr_push`]);
    expect(reading.migration.findings).toEqual([]);
    expect(reading.migration.definitions).toEqual([
      `${CONTAINERS_SOURCE}: ${ROLE_DEFINITION}.migration_starter`,
    ]);
    expect(reading.migration.checkovAddress).toBe(
      `module.containers.${ROLE_DEFINITION}.migration_starter`,
    );
    expect(reading.migration.actions).toEqual([...MIGRATION_STARTER_ACTIONS].sort());
    expect(reading.migration.scopeTargets).toEqual([MIGRATION_JOB]);
    expect(reading.migration.definitionInstances).toEqual({ on: 1, off: 0 });
    expect(reading.migration.assignments).toEqual([
      `${CONTAINERS_SOURCE}: ${ROLE_ASSIGNMENT}.migration_starter`,
    ]);
    expect(reading.migration.assignedTargets).toEqual([MIGRATION_JOB]);
    expect(reading.migration.assignedTargetsWithGateOff).toEqual([]);
    expect([...reading.releasePrincipalAssignments].sort()).toEqual(
      [...reading.pushAssignments, ...reading.assignments, ...reading.migration.assignments].sort(),
    );
  });

  it('the release reading finds no role, and two roles', () => {
    expect(
      readReleaseRole(
        tree({
          containers: replaced(CONTAINERS, 'name  = "Tayzu Release"', 'name  = "Tayzu Deployer"'),
        }),
      ).findings.join('\n'),
    ).toMatch(/0 role definitions named "Tayzu Release"/);
    expect(
      readReleaseRole(
        tree({
          email: `${EMAIL}
resource "azurerm_role_definition" "second" {
  name  = "Tayzu Release"
  scope = "rg"
  permissions {
    actions = ["Microsoft.App/jobs/read"]
  }
}
`,
        }),
      ).findings.join('\n'),
    ).toMatch(/2 role definitions named "Tayzu Release"/);
  });

  it.each([
    {
      why: 'a job start',
      containers: replaced(
        CONTAINERS,
        DEFINITION_ACTIONS,
        'actions = ["Microsoft.App/containerApps/read", "Microsoft.App/containerApps/write", "Microsoft.App/jobs/read", "Microsoft.App/jobs/write", "Microsoft.App/jobs/start/action"]',
      ),
      finding: /its actions are \[.*jobs\/start\/action.*\], not exactly/,
    },
    {
      why: 'no job write',
      containers: replaced(
        CONTAINERS,
        DEFINITION_ACTIONS,
        'actions = ["Microsoft.App/containerApps/read", "Microsoft.App/containerApps/write", "Microsoft.App/jobs/read"]',
      ),
      finding: /its actions are \[.*\], not exactly/,
    },
    {
      why: 'a wildcard action',
      containers: replaced(
        CONTAINERS,
        DEFINITION_ACTIONS,
        'actions = ["Microsoft.App/containerApps/*", "Microsoft.App/jobs/*"]',
      ),
      finding:
        /its actions are \[Microsoft\.App\/containerApps\/\*, Microsoft\.App\/jobs\/\*\], not exactly/,
    },
    {
      why: 'a data action',
      containers: replaced(
        CONTAINERS,
        DEFINITION_ACTIONS,
        `${DEFINITION_ACTIONS}\n    data_actions = ["Microsoft.App/containerApps/exec/action"]`,
      ),
      finding: /it holds data actions/,
    },
    {
      why: 'actions built from a local',
      containers: replaced(CONTAINERS, DEFINITION_ACTIONS, 'actions = local.release_actions'),
      finding: /its actions are not static/,
    },
    {
      why: 'scopes as a for expression',
      containers: replaced(
        CONTAINERS,
        SCOPES,
        'assignable_scopes = [for job in keys(local.job_names) : azurerm_container_app_job.this[job].id]',
      ),
      finding: /assignable_scopes = \[for job in .*\] is not a list of/,
    },
    {
      why: 'a scope that is the resource group',
      containers: replaced(
        CONTAINERS,
        '    azurerm_container_app_job.this["tayzu-purge"].id,\n  ]',
        '    azurerm_container_app_job.this["tayzu-purge"].id,\n    var.resource_group_id,\n  ]',
      ),
      finding: /an assignable scope is not azurerm_container_app\.<label>\[0\]\.id or/,
    },
    {
      why: 'an assignment to a workload identity',
      containers: replaced(
        CONTAINERS,
        JOBS_PRINCIPAL,
        JOBS_PRINCIPAL.replace(
          'var.release_identity_principal_id',
          'var.workload_identities["migrate"].principal_id',
        ),
      ),
      finding:
        /release_jobs: principal_id = var\.workload_identities\["migrate"\]\.principal_id is not the root variable release_identity_principal_id/,
    },
    {
      why: 'an assignment without principal_type',
      containers: replaced(
        CONTAINERS,
        `${JOBS_PRINCIPAL}\n  principal_type     = "ServicePrincipal"\n`,
        `${JOBS_PRINCIPAL}\n`,
      ),
      finding: /release_jobs: principal_type = \(none\), not "ServicePrincipal"/,
    },
    {
      why: 'an assignment scoped to the resource group',
      containers: replaced(
        CONTAINERS,
        'scope              = azurerm_container_app_job.this[each.key].id',
        'scope              = var.resource_group_id',
      ),
      finding: /release_jobs: scope = var\.resource_group_id is not azurerm_container_app\.<label>/,
    },
    {
      why: 'an assignment scoped to an id from each.value',
      containers: replaced(
        CONTAINERS,
        'scope              = azurerm_container_app_job.this[each.key].id',
        'scope              = each.value',
      ),
      finding: /release_jobs: scope = each\.value is not azurerm_container_app\.<label>/,
    },
    {
      why: 'an assignment whose for_each the gate does not drive',
      containers: replaced(
        CONTAINERS,
        JOBS_FOR_EACH,
        JOBS_FOR_EACH.replace('var.workload_secrets_ready', 'var.purge_job_enabled'),
      ),
      finding: /release_jobs: cannot evaluate its instances: .*purge_job_enabled/,
    },
    {
      why: 'an assignment that names the role by name',
      containers: replaced(
        CONTAINERS,
        `  scope              = azurerm_container_app.api[0].id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id`,
        `  scope                = azurerm_container_app.api[0].id
  role_definition_name = "Tayzu Release"`,
      ),
      finding: /release_api names the role by name/,
    },
  ])('the release reading refuses $why', ({ containers, finding }) => {
    expect(readReleaseRole(tree({ containers })).findings.join('\n')).toMatch(finding);
  });

  it('the release reading refuses the role in a module without the apps and jobs (the identities module, with root-built ids)', () => {
    const reading = readReleaseRole(
      tree({
        containers: replaced(
          CONTAINERS,
          CONTAINERS.slice(
            CONTAINERS.indexOf('resource "azurerm_role_definition"'),
            CONTAINERS.indexOf('resource "azurerm_role_assignment" "maintenance_job_starter"'),
          ),
          '',
        ),
        identities: `${IDENTITIES}
resource "azurerm_role_definition" "release" {
  name              = "Tayzu Release"
  scope             = var.resource_group_id
  assignable_scopes = values(var.release_target_ids)

  permissions {
    actions = ["Microsoft.App/containerApps/read", "Microsoft.App/containerApps/write", "Microsoft.App/jobs/read", "Microsoft.App/jobs/write"]
  }
}

resource "azurerm_role_assignment" "release" {
  for_each = var.workload_secrets_ready ? var.release_target_ids : {}

  scope              = each.value
  role_definition_id = azurerm_role_definition.release.role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}
`,
      }),
    );
    const findings = reading.findings.join('\n');
    expect(reading.source).toBe(IDENTITIES_SOURCE);
    expect(findings).toMatch(/is not declared in the module that declares the apps and the jobs/);
    expect(findings).toMatch(/assignable_scopes = values\(var\.release_target_ids\) is not a list/);
    expect(findings).toMatch(/scope = each\.value is not azurerm_container_app\.<label>/);
  });

  it('the release reading reports a missing app in the scopes and in the assignments, so the comparison with every app and job fails', () => {
    const reading = readReleaseRole(
      tree({
        containers: replaced(
          replaced(CONTAINERS, '    azurerm_container_app.otel_collector[0].id,\n', ''),
          CONTAINERS.slice(
            CONTAINERS.indexOf('resource "azurerm_role_assignment" "release_otel_collector"'),
            CONTAINERS.indexOf('resource "azurerm_role_assignment" "release_jobs"'),
          ),
          '',
        ),
      }),
    );
    expect(reading.findings).toEqual([]);
    expect(reading.scopeTargets).toEqual(['tayzu-api', 'tayzu-migrate', 'tayzu-purge']);
    expect(reading.assignedTargets).toEqual(['tayzu-api', 'tayzu-migrate', 'tayzu-purge']);
    expect(reading.createdTargets).toEqual(SELF_TEST_TARGETS);
  });

  it('the release reading reports ungated definitions and assignments, so the gate comparison fails', () => {
    const reading = readReleaseRole(
      tree({
        containers: replaced(
          replaced(
            CONTAINERS,
            `resource "azurerm_role_definition" "release" {
  count = var.workload_secrets_ready ? 1 : 0
`,
            `resource "azurerm_role_definition" "release" {
`,
          ),
          JOBS_FOR_EACH,
          JOBS_FOR_EACH.replace(
            'var.workload_secrets_ready ? local.job_names : {}',
            'local.job_names',
          ),
        ),
      }),
    );
    expect(reading.definitionInstances).toEqual({ on: 1, off: 1 });
    expect(reading.assignedTargetsWithGateOff).toEqual(['tayzu-migrate', 'tayzu-purge']);
  });

  it('the release reading refuses another role for the release principal: in the root, in a module, or through a local', () => {
    expect(
      readReleaseRole(
        tree({
          root: `${ROOT}
resource "azurerm_role_assignment" "release_reader" {
  scope                = "rg"
  role_definition_name = "Reader"
  principal_id         = var.release_identity_principal_id
}
`,
        }),
      ).findings.join('\n'),
    ).toMatch(
      /infra \(root\): azurerm_role_assignment\.release_reader gives the release principal a role other than AcrPush, the release role and the migration starter role/,
    );
    expect(
      readReleaseRole(
        tree({
          identities: `${IDENTITIES}
resource "azurerm_role_assignment" "release_contributor" {
  scope                = var.resource_group_id
  role_definition_name = "Contributor"
  principal_id         = var.release_identity_principal_id
}
`,
        }),
      ).findings.join('\n'),
    ).toMatch(
      /\.\/modules\/identities: azurerm_role_assignment\.release_contributor gives the release principal a role other than AcrPush/,
    );
    expect(
      readReleaseRole(
        tree({
          identities: `${IDENTITIES}
locals {
  pipeline = var.release_identity_principal_id
}

resource "azurerm_role_assignment" "release_pull" {
  scope                = azurerm_container_registry.this.id
  role_definition_name = "AcrPull"
  principal_id         = local.pipeline
}
`,
        }),
      ).findings.join('\n'),
    ).toMatch(
      /\.\/modules\/identities: azurerm_role_assignment\.release_pull gives the release principal a role other than AcrPush/,
    );
  });

  it('the release reading refuses a second AcrPush, and an AcrPush that is not on the registry', () => {
    expect(
      readReleaseRole(
        tree({
          identities: `${IDENTITIES}
resource "azurerm_role_assignment" "acr_push_again" {
  scope                = azurerm_container_registry.this.id
  role_definition_name = "AcrPush"
  principal_id         = var.release_identity_principal_id
  principal_type       = "ServicePrincipal"
}
`,
        }),
      ).findings.join('\n'),
    ).toMatch(/the release principal holds 2 AcrPush assignments, not exactly one/);
    expect(
      readReleaseRole(
        tree({
          identities: replaced(
            IDENTITIES,
            'scope                = azurerm_container_registry.this.id',
            'scope                = var.resource_group_id',
          ),
        }),
      ).findings.join('\n'),
    ).toMatch(/acr_push: the release principal's AcrPush scope = var\.resource_group_id is not/);
  });

  it('the release reading refuses another role definition that writes an app or a job, even through a wildcard', () => {
    for (const action of [
      'Microsoft.App/containerApps/write',
      'microsoft.app/jobs/write',
      'Microsoft.App/*',
      'Microsoft.App/*/write',
      'Microsoft.App/jobs/*',
      '*',
    ]) {
      expect(
        readReleaseRole(
          tree({
            email: replaced(
              EMAIL,
              '"Microsoft.Communication/CommunicationServices/Read"',
              `"${action}"`,
            ),
          }),
        ).findings.join('\n'),
        action,
      ).toMatch(
        /\.\/modules\/email: azurerm_role_definition\.acs_email_sender is not the release role, but an action writes an app or a job/,
      );
    }
  });

  const MIGRATION_ACTIONS_LINE =
    'actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action", "Microsoft.App/jobs/executions/read"]';
  const MIGRATION_SCOPES =
    'assignable_scopes = [azurerm_container_app_job.this["tayzu-migrate"].id]';
  const MIGRATION_ASSIGNMENT_SCOPE = `  scope              = azurerm_container_app_job.this["tayzu-migrate"].id
  role_definition_id = azurerm_role_definition.migration_starter[0].role_definition_resource_id`;

  it('the release reading finds no migration starter role, and two (Q91)', () => {
    expect(
      readReleaseRole(
        tree({
          containers: replaced(
            CONTAINERS,
            'name              = "Tayzu Migration Starter"',
            'name              = "Tayzu Migrator"',
          ),
        }),
      ).migration.findings.join('\n'),
    ).toMatch(/0 role definitions named "Tayzu Migration Starter"/);
    expect(
      readReleaseRole(
        tree({
          email: `${EMAIL}
resource "azurerm_role_definition" "second_migration_starter" {
  name  = "Tayzu Migration Starter"
  scope = "rg"
  permissions {
    actions = ["Microsoft.App/jobs/read"]
  }
}
`,
        }),
      ).migration.findings.join('\n'),
    ).toMatch(/2 role definitions named "Tayzu Migration Starter"/);
  });

  it.each([
    {
      why: 'without the execution read',
      containers: replaced(
        CONTAINERS,
        MIGRATION_ACTIONS_LINE,
        'actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]',
      ),
      finding: /migration_starter: its actions are \[.*\], not exactly/,
    },
    {
      why: 'with a job write',
      containers: replaced(
        CONTAINERS,
        MIGRATION_ACTIONS_LINE,
        'actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action", "Microsoft.App/jobs/executions/read", "Microsoft.App/jobs/write"]',
      ),
      finding: /migration_starter: its actions are \[.*jobs\/write.*\], not exactly/,
    },
    {
      why: 'with a wildcard',
      containers: replaced(
        CONTAINERS,
        MIGRATION_ACTIONS_LINE,
        'actions = ["Microsoft.App/jobs/*"]',
      ),
      finding: /migration_starter: its actions are \[Microsoft\.App\/jobs\/\*\], not exactly/,
    },
    {
      why: 'with a data action',
      containers: replaced(
        CONTAINERS,
        MIGRATION_ACTIONS_LINE,
        `${MIGRATION_ACTIONS_LINE}\n    data_actions = ["Microsoft.App/containerApps/exec/action"]`,
      ),
      finding: /migration_starter: it holds data actions/,
    },
    {
      why: 'assignable at a scope that is not a job of the module',
      containers: replaced(
        CONTAINERS,
        MIGRATION_SCOPES,
        'assignable_scopes = [var.resource_group_id]',
      ),
      finding: /migration_starter: an assignable scope is not/,
    },
    {
      why: 'assigned to a workload identity',
      containers: replaced(
        CONTAINERS,
        `${MIGRATION_ASSIGNMENT_SCOPE}\n  principal_id       = var.release_identity_principal_id`,
        `${MIGRATION_ASSIGNMENT_SCOPE}\n  principal_id       = var.workload_identities["migrate"].principal_id`,
      ),
      finding:
        /migration_starter: principal_id = var\.workload_identities\["migrate"\]\.principal_id is not the root variable release_identity_principal_id/,
    },
    {
      why: 'assigned by name',
      containers: replaced(
        CONTAINERS,
        MIGRATION_ASSIGNMENT_SCOPE,
        `  scope                = azurerm_container_app_job.this["tayzu-migrate"].id
  role_definition_name = "Tayzu Migration Starter"`,
      ),
      finding: /migration_starter names the role by name/,
    },
  ])(
    'the release reading refuses the migration starter role (Q91) $why',
    ({ containers, finding }) => {
      expect(readReleaseRole(tree({ containers })).migration.findings.join('\n')).toMatch(finding);
    },
  );

  it('the release reading reports the migration starter role at another job, assigned twice and ungated, so the comparisons fail (Q91)', () => {
    const elsewhere = readReleaseRole(
      tree({
        containers: replaced(
          replaced(
            CONTAINERS,
            MIGRATION_SCOPES,
            'assignable_scopes = [azurerm_container_app_job.this["tayzu-purge"].id]',
          ),
          MIGRATION_ASSIGNMENT_SCOPE,
          MIGRATION_ASSIGNMENT_SCOPE.replace('"tayzu-migrate"', '"tayzu-purge"'),
        ),
      }),
    ).migration;
    expect(elsewhere.findings).toEqual([]);
    expect(elsewhere.scopeTargets).toEqual(['tayzu-purge']);
    expect(elsewhere.assignedTargets).toEqual(['tayzu-purge']);

    const twice = readReleaseRole(
      tree({
        containers: replaced(
          CONTAINERS,
          `resource "azurerm_role_assignment" "migration_starter" {
  count = var.workload_secrets_ready ? 1 : 0
`,
          `resource "azurerm_role_assignment" "migration_starter" {
  count = var.workload_secrets_ready ? 2 : 0
`,
        ),
      }),
    ).migration;
    expect(twice.assignedTargets).toEqual([MIGRATION_JOB, MIGRATION_JOB]);

    const ungated = readReleaseRole(
      tree({
        containers: replaced(
          replaced(
            CONTAINERS,
            `resource "azurerm_role_definition" "migration_starter" {
  count = var.workload_secrets_ready ? 1 : 0
`,
            `resource "azurerm_role_definition" "migration_starter" {
`,
          ),
          `resource "azurerm_role_assignment" "migration_starter" {
  count = var.workload_secrets_ready ? 1 : 0
`,
          `resource "azurerm_role_assignment" "migration_starter" {
  count = 1
`,
        ),
      }),
    ).migration;
    expect(ungated.definitionInstances).toEqual({ on: 1, off: 1 });
    expect(ungated.assignedTargetsWithGateOff).toEqual([MIGRATION_JOB]);
  });

  it("the pipeline reading accepts the expected shape: the maintenance variable, no root assignment, the maintenance role's assignments in a module", () => {
    const reading = readPipelinePrincipals(tree());
    expect(reading.variables).toEqual([MAINTENANCE_VARIABLE]);
    expect(reading.rootAssignments).toEqual([]);
    expect(reading.findings).toEqual([]);
  });

  it('the pipeline reading refuses a root assignment to the maintenance principal, directly or through a local', () => {
    expect(
      readPipelinePrincipals(
        tree({
          root: `${ROOT}
resource "azurerm_role_assignment" "maintenance_reader" {
  scope                = "rg"
  role_definition_name = "Reader"
  principal_id         = var.maintenance_identity_principal_id
}
`,
        }),
      ).findings.join('\n'),
    ).toMatch(
      /infra \(root\): azurerm_role_assignment\.maintenance_reader targets the maintenance identity's principal variable maintenance_identity_principal_id/,
    );
    expect(
      readPipelinePrincipals(
        tree({
          root: `${ROOT}
locals {
  principals = [var.operator_group_object_id, var.maintenance_identity_principal_id]
}

resource "azurerm_role_assignment" "readers" {
  count                = 2
  scope                = "rg"
  role_definition_name = "Reader"
  principal_id         = local.principals[count.index]
}
`,
        }),
      ).findings.join('\n'),
    ).toMatch(
      /infra \(root\): azurerm_role_assignment\.readers targets the maintenance identity's/,
    );
  });

  it('the pipeline reading finds a plan or apply principal variable, and refuses any assignment to it, in the root or in a module (Q75)', () => {
    const root = `${ROOT}
variable "plan_identity_principal_id" {
  type = string
}

variable "apply_identity_object_id" {
  type = string
}

resource "azurerm_role_assignment" "plan_reader" {
  scope                = "rg"
  role_definition_name = "Reader"
  principal_id         = var.plan_identity_principal_id
}
`;
    const reading = readPipelinePrincipals(
      tree({
        root: replaced(
          root,
          '  operator_group_object_id = var.operator_group_object_id\n',
          '  operator_group_object_id = var.operator_group_object_id\n  deployer_id              = var.apply_identity_object_id\n',
        ),
        email: `${EMAIL}
resource "azurerm_role_assignment" "deployer" {
  scope                = "acs"
  role_definition_name = "Reader"
  principal_id         = var.deployer_id
}
`,
      }),
    );
    expect(reading.variables).toEqual([
      'apply_identity_object_id',
      MAINTENANCE_VARIABLE,
      'plan_identity_principal_id',
    ]);
    expect(reading.rootAssignments).toEqual([`infra (root): ${ROLE_ASSIGNMENT}.plan_reader`]);
    const findings = reading.findings.join('\n');
    expect(findings).toMatch(
      /infra \(root\): azurerm_role_assignment\.plan_reader targets the plan identity's principal variable plan_identity_principal_id/,
    );
    expect(findings).toMatch(
      /\.\/modules\/email: azurerm_role_assignment\.deployer targets the apply identity's principal variable apply_identity_object_id, which the IaC never assigns/,
    );
  });

  it('the pipeline reading leaves the release and operator principals alone', () => {
    const reading = readPipelinePrincipals(
      tree({
        root: `${ROOT}
resource "azurerm_role_assignment" "operator_reader" {
  scope                = "rg"
  role_definition_name = "Reader"
  principal_id         = var.operator_group_object_id
}
`,
      }),
    );
    expect(reading.variables).not.toContain(RELEASE_VARIABLE);
    expect(reading.findings).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------
// 046 Resolved decision Q93: the custom roles' deterministic ids.
// ---------------------------------------------------------------------------------------

/**
 * `046` Resolved decision Q93 (amends D5 and Q75): "every `azurerm_role_definition` sets a
 * deterministic `role_definition_id`, `uuidv5("url",
 * "https://tayzu.dev/<environment>/role/<role key>")` or an equivalent stable derivation from
 * the environment and the role, so the bootstrap can write the condition before the first
 * apply and a recreation keeps the id; a test pins the derivation and the ids' uniqueness
 * across roles and environments".
 *
 * ## Contract (red phase: no role definition sets role_definition_id)
 *
 * - Every `azurerm_role_definition` under `infra/` is one of the four custom roles (task 10a.5
 *   adds D19's `Tayzu Orphan Marker Reader`; `050` D9 and Q25 remove the ACS sender role), and
 *   each sets `role_definition_id`.
 * - In both environments' variables files, with the gate off and on (and for any public host
 *   name), it evaluates to exactly `uuidv5("url", "https://tayzu.dev/<environment>/role/<key>")`,
 *   a lowercase RFC 4122 UUID string, with the role keys pinned in `Q93_ROLE_KEYS`:
 *   `maintenance-job-starter`, `release`, `migration-starter` and (D19)
 *   `orphan-marker-reader`. The expected
 *   value is computed here with `node:crypto` (RFC 4122 section 4.3, SHA-1, the URL namespace),
 *   checked against OpenTofu's published `uuidv5("url", ...)` example.
 * - The four ids are distinct within an environment and differ between sandbox and
 *   production; each is one id per environment, whether the gate is off or on.
 * - Read statically (`__fixtures__/role-definition-ids.ts`): the id reaches no resource, data
 *   source, module output, `each`, `count` or `path`, calls no non-deterministic function
 *   (`uuid`, `timestamp`, `plantimestamp`, `bcrypt`), and its only root variable, through
 *   the module's locals and the root's `module` argument, is `var.environment`.
 * - Self-tests on a scratch copy of `infra/` (never `infra/` itself): the compliant shape
 *   passes, and a missing id, `uuid()`, a literal GUID shared by the environments, an id built
 *   from a resource attribute (in the module, or in the root's argument to the monitoring
 *   module, `050`), an id that changes
 *   with the gate, and one role key reused for two roles are each refused.
 * - `hcl-eval.ts` evaluates `uuidv5` as OpenTofu documents it: the keywords `dns`, `url`,
 *   `oid`, `x500` or a namespace UUID, checked against RFC 9562 Appendix A.4 and OpenTofu's
 *   examples.
 *
 * ## The shape the implementation needs (for the implementer)
 *
 * - In `infra/modules/containers/main.tf`, in each of the three gated definitions:
 *   `role_definition_id = uuidv5("url", "https://tayzu.dev/${var.environment}/role/<key>")`,
 *   the keys `maintenance-job-starter`, `release` and `migration-starter`.
 * - Task 10a.5 (D19): in the module that declares the Log Analytics workspace, the orphan
 *   marker reader's `role_definition_id = uuidv5("url",
 *   "https://tayzu.dev/${<the environment's name, from the root's var.environment>}/role/orphan-marker-reader")`.
 *   The scratch-copy self-tests rewrite the ids of the containers module only, so that role
 *   keeps its own id there and must already be compliant.
 */

/** RFC 4122 Appendix C: the name space id for URLs (OpenTofu's `"url"`). */
const URL_NAMESPACE = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';
const LOWERCASE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** Q93: the role key of each custom role, pinned. */
const Q93_ROLE_KEYS: ReadonlyMap<string, string> = new Map([
  [MAINTENANCE_ROLE_NAME, 'maintenance-job-starter'],
  [RELEASE_ROLE_NAME, 'release'],
  [MIGRATION_STARTER_ROLE_NAME, 'migration-starter'],
  [ORPHAN_ROLE_NAME, ORPHAN_ROLE_KEY],
]);
const Q93_ROLES: readonly string[] = [...Q93_ROLE_KEYS.keys()].sort();
const Q93_ENVIRONMENTS: readonly string[] = ['production', 'sandbox'];

/** RFC 4122 section 4.3, version 5 (SHA-1), written apart from `hcl-eval.ts` on purpose. */
function rfc4122v5(namespace: string, name: string): string {
  const digest = createHash('sha1')
    .update(Buffer.from(namespace.split('-').join(''), 'hex'))
    .update(name, 'utf8')
    .digest('hex');
  const timeHigh = `5${digest.slice(13, 16)}`;
  const clockHigh = ((Number.parseInt(digest.slice(16, 18), 16) & 0x3f) | 0x80)
    .toString(16)
    .padStart(2, '0');
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    timeHigh,
    `${clockHigh}${digest.slice(18, 20)}`,
    digest.slice(20, 32),
  ].join('-');
}

function roleIdUrl(environment: string, key: string): string {
  return `https://tayzu.dev/${environment}/role/${key}`;
}

function expectedRoleId(environment: string, key: string): string {
  return rfc4122v5(URL_NAMESPACE, roleIdUrl(environment, key));
}

function scenarioLabel(value: { environment: string; host: string; gate: boolean }): string {
  return `${value.environment}, host ${value.host}, gate ${value.gate ? 'on' : 'off'}`;
}

/** The reading's findings, and what Q93 says the values must be. */
function roleIdProblems(reading: RoleDefinitionIdReading): string[] {
  const problems = [...reading.findings];
  const byScenario = new Map<string, Map<string, Set<string>>>();
  const byRole = new Map<string, Map<string, Set<string>>>();
  for (const value of reading.values) {
    const label = scenarioLabel(value);
    if (!LOWERCASE_UUID.test(value.id)) {
      problems.push(`${value.role} (${label}): ${value.id} is not a lowercase RFC 4122 UUID`);
    }
    const key = Q93_ROLE_KEYS.get(value.role);
    if (key === undefined) {
      problems.push(`${value.role} has no Q93 role key`);
    } else if (value.id !== expectedRoleId(value.environment, key)) {
      problems.push(
        `${value.role} (${label}): ${value.id} is not uuidv5("url", "${roleIdUrl(value.environment, key)}")`,
      );
    }
    const ids = byScenario.get(label) ?? new Map<string, Set<string>>();
    byScenario.set(label, ids);
    const roles = ids.get(value.id) ?? new Set<string>();
    ids.set(value.id, roles);
    roles.add(value.role);
    const environments = byRole.get(value.role) ?? new Map<string, Set<string>>();
    byRole.set(value.role, environments);
    const roleIds = environments.get(value.environment) ?? new Set<string>();
    environments.set(value.environment, roleIds);
    roleIds.add(value.id);
  }
  for (const [label, ids] of byScenario) {
    for (const [id, roles] of ids) {
      if (roles.size > 1) {
        problems.push(`${[...roles].sort().join(' and ')} share the id ${id} (${label})`);
      }
    }
  }
  for (const [role, environments] of byRole) {
    for (const [environment, ids] of environments) {
      if (ids.size > 1) {
        problems.push(
          `${role} has ${String(ids.size)} ids in ${environment}: it changes with the gate or the host`,
        );
      }
      for (const [other, otherIds] of environments) {
        if (other <= environment) continue;
        const shared = [...ids].filter((id) => otherIds.has(id));
        if (shared.length > 0) {
          problems.push(
            `${role} has the same id in ${environment} and ${other}: ${shared.join(', ')}`,
          );
        }
      }
    }
  }
  return problems;
}

let q93Reading: RoleDefinitionIdReading | undefined;

function realRoleIds(): RoleDefinitionIdReading {
  q93Reading ??= readRoleDefinitionIds(loadInfraTree());
  return q93Reading;
}

/** One id per (role, environment) with the gate on and the gate off, from the reading. */
function idsByGate(reading: RoleDefinitionIdReading, gate: boolean): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const value of reading.values) {
    if (value.gate !== gate) continue;
    const label = `${value.environment} ${value.role}`;
    const ids = out[label] ?? [];
    if (!ids.includes(value.id)) ids.push(value.id);
    out[label] = ids;
  }
  return out;
}

describe('infra: every custom role has a deterministic id, derived from the environment and the role only (046 Q93)', () => {
  it('every role definition under infra/ is one of the four custom roles, and each sets role_definition_id', () => {
    const reading = realRoleIds();
    expect(
      reading.definitions.map(({ name }) => name ?? '<no literal name>').sort(),
      'the role definitions under infra/',
    ).toEqual(Q93_ROLES);
    expect(
      reading.definitions
        .filter(({ hasId }) => !hasId)
        .map(({ where, name }) => `${where} (${String(name)})`),
      'role definitions without a role_definition_id',
    ).toEqual([]);
  });

  it('in both environments, with the gate off and on, each id evaluates to a lowercase RFC 4122 UUID string', () => {
    const reading = realRoleIds();
    expect(
      reading.findings.filter((finding) => /cannot be evaluated|is not a string/.test(finding)),
    ).toEqual([]);
    const evaluated = [
      ...new Set(
        reading.values.map(
          ({ role, environment, gate }) => `${environment} ${role} gate ${String(gate)}`,
        ),
      ),
    ].sort();
    expect(evaluated, 'an id for each role, environment and gate').toEqual(
      Q93_ENVIRONMENTS.flatMap((environment) =>
        Q93_ROLES.flatMap((role) =>
          [false, true].map((gate) => `${environment} ${role} gate ${String(gate)}`),
        ),
      ).sort(),
    );
    expect(
      reading.values
        .filter(({ id }) => !LOWERCASE_UUID.test(id))
        .map((value) => `${value.role} (${scenarioLabel(value)}): ${value.id}`),
    ).toEqual([]);
  });

  it('each id is exactly uuidv5("url", "https://tayzu.dev/<environment>/role/<role key>"), the role keys pinned', () => {
    const reading = realRoleIds();
    const expected: Record<string, string[]> = {};
    for (const environment of Q93_ENVIRONMENTS) {
      for (const role of Q93_ROLES) {
        expected[`${environment} ${role}`] = [
          expectedRoleId(environment, Q93_ROLE_KEYS.get(role) ?? '<no key>'),
        ];
      }
    }
    expect(idsByGate(reading, true), 'the ids with the gate on').toEqual(expected);
    expect(idsByGate(reading, false), 'the ids with the gate off').toEqual(expected);
  });

  it('the four ids are distinct within an environment, and each differs between sandbox and production', () => {
    const reading = realRoleIds();
    for (const environment of Q93_ENVIRONMENTS) {
      const ids = Q93_ROLES.map(
        (role) =>
          reading.values.find((value) => value.environment === environment && value.role === role)
            ?.id,
      );
      expect(
        ids.filter((id) => id !== undefined),
        `an id for each role in ${environment}`,
      ).toHaveLength(Q93_ROLES.length);
      expect(new Set(ids).size, `${String(Q93_ROLES.length)} distinct ids in ${environment}`).toBe(
        Q93_ROLES.length,
      );
    }
    for (const role of Q93_ROLES) {
      const sandbox = reading.values.filter((v) => v.role === role && v.environment === 'sandbox');
      const production = reading.values.filter(
        (v) => v.role === role && v.environment === 'production',
      );
      expect(sandbox.length, `${role} has an id in sandbox`).toBeGreaterThan(0);
      expect(production.length, `${role} has an id in production`).toBeGreaterThan(0);
      const productionIds = new Set(production.map(({ id }) => id));
      expect(
        sandbox.filter(({ id }) => productionIds.has(id)).map(({ id }) => id),
        `${role}: sandbox and production share no id`,
      ).toEqual([]);
    }
  });

  it('the id is the same with the gate off and on, for any host: it depends on nothing but the environment and the role key', () => {
    const reading = realRoleIds();
    for (const environment of Q93_ENVIRONMENTS) {
      for (const role of Q93_ROLES) {
        const values = reading.values.filter(
          (value) => value.environment === environment && value.role === role,
        );
        expect(
          values.map(({ gate }) => gate).sort(),
          `${role} in ${environment} is evaluated with the gate off and on`,
        ).toEqual(expect.arrayContaining([false, true]));
        expect(
          [...new Set(values.map(({ id }) => id))],
          `${role} in ${environment}: one id whatever the gate and the host`,
        ).toHaveLength(1);
      }
    }
    expect(
      reading.definitions.map(({ name, rootVariables }) => ({ name, rootVariables })),
      'the root variables each id reaches',
    ).toEqual(
      expect.arrayContaining(
        Q93_ROLES.map((name) => ({ name, rootVariables: [ENVIRONMENT_VARIABLE] })),
      ),
    );
    expect(
      reading.findings.filter((finding) =>
        /references|depends on|does not depend|not deterministic|does not pass/.test(finding),
      ),
    ).toEqual([]);
  });

  it('the reading of the ids under infra/ reports nothing', () => {
    expect(roleIdProblems(realRoleIds())).toEqual([]);
  });
});

describe('infra: hcl-eval evaluates uuidv5 as OpenTofu does (self-tests, 046 Q93)', () => {
  const inline: HclModule = { dir: '/inline', blocks: [], locals: new Map() };
  const evaluateText = (text: string): HclValue =>
    evaluate(parseExpression(text), { module: inline, variables: {} });

  it('matches the RFC 9562 Appendix A.4 test vector (DNS namespace, www.example.com)', () => {
    expect(evaluateText('uuidv5("dns", "www.example.com")')).toBe(
      '2ed6657d-e927-568b-95e1-2665a8aea6a2',
    );
  });

  it("matches OpenTofu's documented examples for the url, oid and x500 keywords", () => {
    expect(evaluateText('uuidv5("url", "https://www.opentofu.org/")')).toBe(
      'ace93eea-1a2c-5eed-b41b-718be15d2e50',
    );
    expect(evaluateText('uuidv5("oid", "1.3.6.1.4")')).toBe('af9d40a5-7a36-5c07-b23a-851cd99fbfa5');
    expect(evaluateText('uuidv5("x500", "CN=Example,C=GB")')).toBe(
      '84e09961-4aa4-57f8-95b7-03edb1073253',
    );
  });

  it('accepts a namespace UUID, in either case, as its keyword', () => {
    const name = 'https://tayzu.dev/sandbox/role/release';
    const byKeyword = evaluateText(`uuidv5("url", "${name}")`);
    expect(evaluateText(`uuidv5("${URL_NAMESPACE}", "${name}")`)).toBe(byKeyword);
    expect(evaluateText(`uuidv5("${URL_NAMESPACE.toUpperCase()}", "${name}")`)).toBe(byKeyword);
  });

  it('evaluates a template name and answers in lowercase', () => {
    const value = evaluate(
      parseExpression('uuidv5("url", "https://tayzu.dev/${var.environment}/role/release")'),
      {
        module: inline,
        variables: { environment: 'production' },
      },
    );
    expect(value).toBe(expectedRoleId('production', 'release'));
    expect(value).toMatch(LOWERCASE_UUID);
  });

  it("the test's own RFC 4122 computation matches OpenTofu's published url example and hcl-eval", () => {
    expect(rfc4122v5(URL_NAMESPACE, 'https://www.opentofu.org/')).toBe(
      'ace93eea-1a2c-5eed-b41b-718be15d2e50',
    );
    for (const environment of Q93_ENVIRONMENTS) {
      for (const key of Q93_ROLE_KEYS.values()) {
        expect(evaluateText(`uuidv5("url", "${roleIdUrl(environment, key)}")`)).toBe(
          expectedRoleId(environment, key),
        );
      }
    }
  });

  it('refuses an unknown namespace keyword and a wrong number of arguments', () => {
    expect(() => evaluateText('uuidv5("urn", "x")')).toThrow(/uuidv5 namespace urn/);
    expect(() => evaluateText('uuidv5("not-a-uuid-at-all", "x")')).toThrow(/uuidv5 namespace/);
    expect(() => evaluateText('uuidv5("url")')).toThrow(/uuidv5 takes 2 arguments/);
  });

  it('still refuses uuid(), which is not deterministic', () => {
    expect(() => evaluateText('uuid()')).toThrow(/the function uuid is not supported/);
  });
});

describe("infra: the HCL reading of the custom roles' ids is not vacuous (self-tests on a scratch copy of infra/, 046 Q93)", () => {
  /**
   * The orphan marker reader (D19) lives in the workspace's module, which the copy does not
   * rewrite: it keeps its own id, and the root's `environment` argument to that module is the
   * one the root-argument case edits (`050` removed the ACS sender role and its module's).
   */
  const MONITORING_ENVIRONMENT_ARGUMENT =
    /(module "monitoring" \{[^}]*?\n {2}environment\s*=\s*)var\.environment\n/;
  const ENVIRONMENT_REFERENCE: ReadonlyMap<string, string> = new Map([
    [MAINTENANCE_ROLE_NAME, 'var.environment'],
    [RELEASE_ROLE_NAME, 'var.environment'],
    [MIGRATION_STARTER_ROLE_NAME, 'var.environment'],
  ]);
  const ROLE_DEFINITION_HEADER = /resource\s+"azurerm_role_definition"\s+"[^"]+"\s*\{/g;

  let parent = '';
  beforeAll(() => {
    parent = mkdtempSync(join(tmpdir(), 'tayzu-q93-'));
  });
  afterAll(() => {
    if (parent !== '') rmSync(parent, { recursive: true, force: true });
  });

  /** The index after a string starting at `start` (its opening quote). */
  function stringEnd(text: string, start: number): number {
    let depth = 0;
    let i = start + 1;
    while (i < text.length) {
      const char = text[i];
      if (char === '\\') i += 2;
      else if (char === '$' && text[i + 1] === '{') {
        depth += 1;
        i += 2;
      } else if (char === '}' && depth > 0) {
        depth -= 1;
        i += 1;
      } else if (char === '"' && depth === 0) return i + 1;
      else i += 1;
    }
    throw new Error('unterminated string in the scratch copy');
  }

  /** The index after the bracket that closes the one at `open`. */
  function closingBracket(text: string, open: number): number {
    let depth = 0;
    let i = open;
    while (i < text.length) {
      const char = text[i] ?? '';
      if (char === '"') {
        i = stringEnd(text, i);
        continue;
      }
      if (char === '#') {
        while (i < text.length && text[i] !== '\n') i += 1;
        continue;
      }
      if ('([{'.includes(char)) depth += 1;
      else if (')]}'.includes(char)) {
        depth -= 1;
        if (depth === 0) return i + 1;
      }
      i += 1;
    }
    throw new Error('unbalanced brackets in the scratch copy');
  }

  /** A block body without its top-level `role_definition_id`, however many lines it takes. */
  function withoutRoleDefinitionId(body: string): string {
    const match = /^ {2}role_definition_id\s*=/m.exec(body);
    if (match === null) return body;
    let i = match.index + match[0].length;
    while (i < body.length && body[i] !== '\n') {
      const char = body[i] ?? '';
      if (char === '"') i = stringEnd(body, i);
      else if ('([{'.includes(char)) i = closingBracket(body, i);
      else i += 1;
    }
    return withoutRoleDefinitionId(body.slice(0, match.index) + body.slice(i + 1));
  }

  /** Each role definition of a `.tf` text, its id replaced by `ids[name]` (none if null). */
  function rewriteDefinitions(text: string, ids: ReadonlyMap<string, string | null>): string {
    let out = '';
    let last = 0;
    for (const header of text.matchAll(ROLE_DEFINITION_HEADER)) {
      const open = header.index + header[0].length - 1;
      const close = closingBracket(text, open);
      const body = withoutRoleDefinitionId(text.slice(open + 1, close - 1));
      const name = /^\s*name\s*=\s*"([^"]+)"/m.exec(body)?.[1];
      if (name === undefined || !ids.has(name)) {
        throw new Error(
          `the scratch copy has a role definition the self-tests do not know: ${String(name)}`,
        );
      }
      const id = ids.get(name) ?? null;
      const line = id === null ? '' : `  role_definition_id = ${id}\n`;
      out += `${text.slice(last, open + 1)}\n${line}${body.replace(/^\n/, '')}}`;
      last = close;
    }
    return out + text.slice(last);
  }

  function compliantId(role: string): string {
    const reference = ENVIRONMENT_REFERENCE.get(role) ?? '<no reference>';
    const key = Q93_ROLE_KEYS.get(role) ?? '<no key>';
    return `uuidv5("url", "https://tayzu.dev/\${${reference}}/role/${key}")`;
  }

  /**
   * A scratch copy of `infra/` with each role definition's id set as Q93 says, then
   * `overrides[role]` (an HCL expression, or null for no id), and the root edited by `root`.
   */
  function scratchTree(
    overrides: Readonly<Record<string, string | null>> = {},
    root: (text: string) => string = (text) => text,
  ): EmailInfraTree {
    const dir = mkdtempSync(join(parent, 'infra-'));
    cpSync(INFRA_DIR, dir, { recursive: true });
    const ids = new Map<string, string | null>(
      Q93_ROLES.filter((role) => ENVIRONMENT_REFERENCE.has(role)).map((role) => [
        role,
        Object.hasOwn(overrides, role) ? (overrides[role] ?? null) : compliantId(role),
      ]),
    );
    const moduleDir = join(dir, 'modules', 'containers');
    for (const file of readdirSync(moduleDir).filter((name) => name.endsWith('.tf'))) {
      const path = join(moduleDir, file);
      const text = readFileSync(path, 'utf8');
      const rewritten = rewriteDefinitions(text, ids);
      if (rewritten !== text) writeFileSync(path, rewritten);
    }
    const mainPath = join(dir, 'main.tf');
    writeFileSync(mainPath, root(readFileSync(mainPath, 'utf8')));
    return loadInfraTreeAt(dir);
  }

  function problemsOf(tree: EmailInfraTree): string {
    return roleIdProblems(readRoleDefinitionIds(tree)).join('\n');
  }

  it('accepts the compliant copy: four ids, each Q93 derivation, in every scenario', () => {
    const reading = readRoleDefinitionIds(scratchTree());
    expect(roleIdProblems(reading)).toEqual([]);
    expect(reading.definitions.map(({ name }) => name).sort()).toEqual(Q93_ROLES);
    expect(reading.definitions.every(({ hasId }) => hasId)).toBe(true);
    // 2 environments x 2 sample hosts x the gate off and on, for each of the four roles.
    expect(reading.values).toHaveLength(Q93_ROLES.length * Q93_ENVIRONMENTS.length * 2 * 2);
  });

  it('refuses a role definition without role_definition_id', () => {
    expect(problemsOf(scratchTree({ [RELEASE_ROLE_NAME]: null }))).toMatch(
      /azurerm_role_definition\.release \(Tayzu Release\) has no role_definition_id/,
    );
  });

  it('refuses uuid(), which changes on every plan', () => {
    const problems = problemsOf(scratchTree({ [MAINTENANCE_ROLE_NAME]: 'uuid()' }));
    expect(problems).toMatch(
      /\(Tayzu Maintenance Job Starter\): role_definition_id calls uuid\(\), which is not deterministic/,
    );
    expect(problems).toMatch(
      /\(Tayzu Maintenance Job Starter\): role_definition_id does not depend on var\.environment/,
    );
  });

  it('refuses a literal GUID that every environment shares', () => {
    // Computed, not written down: no GUID literal in the source (gitleaks).
    const shared = rfc4122v5(URL_NAMESPACE, 'https://tayzu.dev/shared/role/release');
    const problems = problemsOf(scratchTree({ [RELEASE_ROLE_NAME]: `"${shared}"` }));
    expect(problems).toMatch(
      /\(Tayzu Release\): role_definition_id does not depend on var\.environment, so every environment shares it/,
    );
    expect(problems).toMatch(/Tayzu Release has the same id in production and sandbox/);
  });

  it('refuses an id built from a resource attribute, in the module or in the root argument', () => {
    const inModule = problemsOf(
      scratchTree({
        [MIGRATION_STARTER_ROLE_NAME]:
          'uuidv5("url", azurerm_container_app_job.this["tayzu-migrate"].id)',
      }),
    );
    expect(inModule).toMatch(
      /\(Tayzu Migration Starter\): role_definition_id references azurerm_container_app_job\.this, not only the environment and the role/,
    );
    const inRoot = problemsOf(
      scratchTree({}, (text) => {
        if (!MONITORING_ENVIRONMENT_ARGUMENT.test(text)) {
          throw new Error('the scratch root has no environment argument to module "monitoring"');
        }
        return text.replace(
          MONITORING_ENVIRONMENT_ARGUMENT,
          '$1data.azurerm_resource_group.environment.name\n',
        );
      }),
    );
    expect(inRoot).toMatch(
      /\(Tayzu Orphan Marker Reader\): role_definition_id references data\.azurerm_resource_group \(the root's environment argument\)/,
    );
    expect(inRoot).toMatch(
      /Tayzu Orphan Marker Reader \(production, .*\): .* is not uuidv5\("url", "https:\/\/tayzu\.dev\/production\/role\/orphan-marker-reader"\)/,
    );
  });

  it('refuses an id that changes with the gate', () => {
    const problems = problemsOf(
      scratchTree({
        [RELEASE_ROLE_NAME]:
          'uuidv5("url", "https://tayzu.dev/${var.environment}/role/release-${var.workload_secrets_ready}")',
      }),
    );
    expect(problems).toMatch(
      /\(Tayzu Release\): role_definition_id depends on var\.workload_secrets_ready, not only the environment and the role/,
    );
    expect(problems).toMatch(
      /Tayzu Release has 2 ids in sandbox: it changes with the gate or the host/,
    );
  });

  it('refuses one role key reused for two roles', () => {
    const problems = problemsOf(
      scratchTree({
        [MIGRATION_STARTER_ROLE_NAME]:
          'uuidv5("url", "https://tayzu.dev/${var.environment}/role/release")',
      }),
    );
    expect(problems).toMatch(
      /Tayzu Migration Starter and Tayzu Release share the id \S+ \(sandbox, /,
    );
    expect(problems).toMatch(
      /Tayzu Migration Starter and Tayzu Release share the id \S+ \(production, /,
    );
  });
});

// ---------------------------------------------------------------------------------------
// 046 task 10a.5: the orphan-marker check's identity and role (design D19; Q93, Q96, Q101).
// ---------------------------------------------------------------------------------------

/**
 * `046` design D19, "Identity and role": "a user-assigned identity for the job, holding the
 * custom role `Tayzu Orphan Marker Reader` (`Microsoft.OperationalInsights/workspaces/read`,
 * `Microsoft.OperationalInsights/workspaces/query/read` and
 * `Microsoft.OperationalInsights/workspaces/query/AppTraces/read`, assignable only at the
 * workspace, id `uuidv5("url", "https://tayzu.dev/<environment>/role/orphan-marker-reader")` as
 * Q93 requires), so it reads `AppTraces` and no other table. The apply identity's condition
 * lists the new role id (`secrets.md`, Q93)."
 *
 * Task 10a.5 Verify: policy `TAYZU_ID_006`: the custom role `Tayzu Orphan Marker Reader` with
 * exactly the three actions of D19 and no data action, assignable only at the workspace, its
 * id from `uuidv5` with the key `orphan-marker-reader`, assigned only to the check job's
 * identity and gated like the other workload assignments; `TAYZU_ID_003` stays green; the
 * identities module declares the `orphan-marker-check` workload identity, which holds `AcrPull`
 * on the registry like every workload, and the release role's assignable scopes and
 * assignments cover the new job (`TAYZU_ID_005`, D9). Q101: committed together with task 10a.4,
 * which added the job `tayzu-orphan-marker-check` (identity `orphan-marker-check`) to
 * `infra/workloads.json`.
 *
 * ## Contract (red phase: no orphan marker reader role, no orphan-marker-check identity)
 *
 * - Policy `TAYZU_ID_006` (`infra/__fixtures__/checkov/TAYZU_ID_006.yaml`), grading role
 *   definitions only:
 *   - named `Tayzu Orphan Marker Reader`: its permissions hold exactly the three actions,
 *     spelled as D19 spells them, and nothing else, in any permissions block (no other table,
 *     no `search/action`, no `sharedKeys/action`), no wildcard and no data action
 *     (`not_actions` only take away, so they are left open); its `assignable_scopes` are
 *     exactly one reference, `azurerm_log_analytics_workspace.<name>.id` (never the
 *     workspace's customer id `workspace_id`, the resource group, a second workspace, or an
 *     id built from a resource group id, which Checkov cannot tie to the workspace); its
 *     `scope` is left open;
 *   - any other name: no action under `Microsoft.OperationalInsights/workspaces/query/` (any
 *     case) and no wildcard that could cover one (`*`, `Microsoft.OperationalInsights/*`,
 *     `.../workspaces/query/*`, ...), so no second role reads a Log Analytics query.
 *   Zero failed checks in each environment, the gate off and on, and the policy evaluates and
 *   passes the role in both; self-tests over `__fixtures__/checkov-id-006/`.
 * - What Checkov cannot see, read from the HCL (`__fixtures__/orphan-marker-role.ts`):
 *   - exactly one role definition with that name under `infra/`, in the module that declares
 *     the Log Analytics workspace (Checkov renders `assignable_scopes` only for a workspace of
 *     the same module, as for any role scoped to a resource);
 *   - its actions are exactly the three, it holds no data action, and its
 *     `assignable_scopes` are exactly `[azurerm_log_analytics_workspace.<name>.id]` of its
 *     module; no other role definition under `infra/` reads a Log Analytics query;
 *   - its assignments are in its module, name it by `role_definition_id`, are scoped to that
 *     workspace reference and declare `principal_type = "ServicePrincipal"`; in each
 *     environment and for each sample host, with `workload_secrets_ready` on they make
 *     exactly one instance, whose principal is the `orphan-marker-check` workload identity's
 *     (`module.identities.workload_identities["orphan-marker-check"].principal_id`, through
 *     the root's module argument), and with it off none, as the other workload role
 *     assignments (the email sender role's) are gated (N10);
 *   - its id is Q93's derivation with the key `orphan-marker-reader` (the Q93 tests above,
 *     whose role keys now include it, and one test here).
 * - `TAYZU_ID_003`: its Checkov runs above stay at zero failed checks; here, the HCL
 *   broad-role reading reaches the role's assignment (its principal is a workload identity)
 *   and finds the role narrow.
 * - The identity: `WORKLOADS` (task 7.1) and `infra-registry.test.ts` include
 *   `orphan-marker-check`; here, the identities module's identity and `acr_pull` instances
 *   include it.
 * - The release role (task 7.5): `RELEASE_TARGETS` and the `checkov-id-005` fixtures include
 *   `tayzu-orphan-marker-check`; a release role without it fails `TAYZU_ID_005`.
 *
 * ## The shape the implementation needs (for the implementer)
 *
 * - `infra/modules/identities`: `orphan-marker-check` in `local.workloads` (its identity
 *   `tayzu-orphan-marker-check-id` and its `acr_pull` follow from it).
 * - The module that declares `azurerm_log_analytics_workspace` (`infra/modules/monitoring`):
 *   - a string variable carrying the environment's name, set by the root from
 *     `var.environment`; a variable `workload_secrets_ready`, set from
 *     `var.workload_secrets_ready`; a variable for the check identity's principal id, set by
 *     the root to `module.identities.workload_identities["orphan-marker-check"].principal_id`;
 *   - `resource "azurerm_role_definition" "<name>"` with
 *     `role_definition_id = uuidv5("url", "https://tayzu.dev/${var.<environment>}/role/orphan-marker-reader")`,
 *     `name = "Tayzu Orphan Marker Reader"`, `assignable_scopes =
 *     [azurerm_log_analytics_workspace.this.id]` and one `permissions` block with the three
 *     actions (whether the definition itself is gated is left open);
 *   - one `azurerm_role_assignment` with `count = var.workload_secrets_ready ? 1 : 0`,
 *     `scope = azurerm_log_analytics_workspace.this.id`,
 *     `role_definition_id = azurerm_role_definition.<name>.role_definition_resource_id`
 *     (`[0]` if gated), `principal_id = var.<that principal variable>` and
 *     `principal_type = "ServicePrincipal"`.
 * - `docs/security/secrets.md` lists the role in the apply identity's condition and in the
 *   role-assignment and custom-role tables (no test reads those tables; the orchestrator
 *   checks them).
 */

const ID_006 = 'TAYZU_ID_006';
const ID_006_FIXTURE = join(FIXTURES_ROOT, 'checkov-id-006');
const ORPHAN_CHECK_JOB = 'tayzu-orphan-marker-check';

const id006RealRuns = new Map<string, CheckovReport>();
const id006FixtureRuns = new Map<Gate, CheckovReport>();

function id006RealRun(environment: string, gate: Gate): CheckovPolicyOutcome {
  const report = id006RealRuns.get(runKey(environment, gate));
  if (report === undefined) throw new Error(`no ${ID_006} run for ${environment}, gate ${gate}`);
  return outcomeOf(report, ID_006);
}

function id006FixtureRun(gate: Gate): CheckovPolicyOutcome {
  const report = id006FixtureRuns.get(gate);
  if (report === undefined) throw new Error(`no ${ID_006} run of its fixture, gate ${gate}`);
  return outcomeOf(report, ID_006);
}

let orphanReading: OrphanRoleReading | undefined;

function realOrphanRole(): OrphanRoleReading {
  orphanReading ??= readOrphanMarkerRole(loadInfraTree());
  return orphanReading;
}

const ID_006_PASSES: readonly SelfTestCase[] = [
  {
    resource: `${ROLE_DEFINITION}.reader`,
    why: 'the three actions, defined and assignable at the workspace',
  },
  {
    resource: `${ROLE_DEFINITION}.reader_reordered`,
    why: 'the same in another order, defined at the resource group, with a not_action',
  },
  { resource: `${ROLE_DEFINITION}.release_like`, why: 'another role outside Log Analytics' },
  { resource: `${ROLE_DEFINITION}.email_like`, why: 'another role outside Log Analytics' },
  {
    resource: `module.monitoring.${ROLE_DEFINITION}.orphan_marker_reader`,
    why: 'the expected shape: in the module of the workspace, its id the Q93 derivation',
  },
];

const ID_006_FAILS: readonly SelfTestCase[] = [
  { resource: `${ROLE_DEFINITION}.extra_table`, why: 'a second table, AzureDiagnostics' },
  {
    resource: `${ROLE_DEFINITION}.extra_action_second_block`,
    why: 'workspaces/search/action in a second block',
  },
  { resource: `${ROLE_DEFINITION}.shared_keys`, why: "the workspace's shared keys" },
  {
    resource: `${ROLE_DEFINITION}.tables_wildcard`,
    why: 'every table through workspaces/query/*/read instead of AppTraces',
  },
  { resource: `${ROLE_DEFINITION}.star`, why: 'the three actions and *' },
  { resource: `${ROLE_DEFINITION}.data_action`, why: 'a data action' },
  { resource: `${ROLE_DEFINITION}.no_apptraces`, why: 'no AppTraces read' },
  { resource: `${ROLE_DEFINITION}.no_query_read`, why: 'no workspaces/query/read' },
  { resource: `${ROLE_DEFINITION}.no_workspace_read`, why: 'no workspaces/read' },
  {
    resource: `${ROLE_DEFINITION}.lowercase_actions`,
    why: 'the actions not spelled as D19 spells them',
  },
  {
    resource: `${ROLE_DEFINITION}.resource_group_scope`,
    why: 'assignable at the resource group only',
  },
  {
    resource: `${ROLE_DEFINITION}.resource_group_too`,
    why: 'assignable at the resource group too',
  },
  { resource: `${ROLE_DEFINITION}.two_workspaces`, why: 'assignable at a second workspace too' },
  {
    resource: `${ROLE_DEFINITION}.customer_id_scope`,
    why: "assignable at the workspace's customer id, which is not a resource id",
  },
  {
    resource: `${ROLE_DEFINITION}.built_workspace_id`,
    why: 'a workspace id built from a resource group id, which Checkov cannot tie to it',
  },
  {
    resource: `${ROLE_DEFINITION}.other_query_reader`,
    why: 'another role with the three actions',
  },
  {
    resource: `${ROLE_DEFINITION}.other_query_lowercase`,
    why: 'another role that reads a query, in lower case',
  },
  {
    resource: `${ROLE_DEFINITION}.other_insights_wildcard`,
    why: 'another role with Microsoft.OperationalInsights/*',
  },
  {
    resource: `${ROLE_DEFINITION}.other_query_wildcard`,
    why: 'another role with Microsoft.OperationalInsights/workspaces/query/*',
  },
  { resource: `${ROLE_DEFINITION}.other_star`, why: 'another role with *' },
  {
    resource: `module.monitoring.${ROLE_DEFINITION}.gated_extra_table`,
    why: 'the gated expected shape with a second table',
  },
];

describe('infra: the orphan-marker check reads AppTraces only, through its own identity (046 D19, Q93, Q101; task 10a.5)', () => {
  beforeAll(async () => {
    const real = ENVIRONMENTS.flatMap(({ environment, path }) =>
      GATES.map(async (gate) => {
        id006RealRuns.set(
          runKey(environment, gate),
          await runCheckov({
            checks: [ID_006],
            varFile: writeGateVarFile(path, scratch, `${environment}-id-006`, gate),
          }),
        );
      }),
    );
    const fixtures = GATES.map(async (gate) => {
      id006FixtureRuns.set(
        gate,
        await runCheckov({
          checks: [ID_006],
          varFile: writeGateVarFile(
            join(ID_006_FIXTURE, 'fixture.tfvars.json'),
            scratch,
            `fixture-${ID_006}`,
            gate,
          ),
          directory: ID_006_FIXTURE,
        }),
      );
    });
    await Promise.all([...real, ...fixtures]);
  }, CHECKOV_TIMEOUT_MS);

  it(`${ID_006} is a policy registered under infra/__fixtures__/checkov`, () => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${ID_006} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(ID_006);
  });

  it.each(environmentGates)(
    `$environment, gate $gate: zero failed ${ID_006} checks (the orphan marker reader holds only the three D19 actions, at the workspace only; no other role reads a Log Analytics query)`,
    ({ environment, gate }) => {
      const outcome = id006RealRun(environment, gate);
      expect(outcome.failed.map(describeResult), `resources failing ${ID_006}`).toEqual([]);
    },
  );

  it.each(environmentGates)(
    `$environment, gate $gate: ${ID_006} evaluates and passes the orphan marker reader role`,
    ({ environment, gate }) => {
      const reading = realOrphanRole();
      expect(
        reading.checkovAddress,
        `no role definition named "${ORPHAN_ROLE_NAME}" under infra/`,
      ).toBeDefined();
      const outcome = id006RealRun(environment, gate);
      expect(resources(outcome.passed), `${ID_006} passes the orphan marker reader`).toContain(
        reading.checkovAddress,
      );
      expect(resources(outcome.failed)).not.toContain(reading.checkovAddress);
    },
  );

  it(`exactly one role definition named "${ORPHAN_ROLE_NAME}" exists under infra/, in the module that declares the Log Analytics workspace`, () => {
    const reading = realOrphanRole();
    expect(reading.workspaceSources, 'the modules that declare a workspace').toHaveLength(1);
    expect(reading.definitions, 'the orphan marker reader role definitions').toHaveLength(1);
    expect(reading.source, 'declared beside the workspace').toBe(reading.workspaceSources[0]);
  });

  it('its actions are exactly the three of D19, and it holds no data action', () => {
    const reading = realOrphanRole();
    expect(reading.actions, 'the orphan marker reader actions').toEqual(
      [...ORPHAN_ROLE_ACTIONS].sort(),
    );
    expect(reading.dataActions, 'the orphan marker reader data actions').toEqual([]);
    expect(
      reading.findings.filter((finding) => finding.includes('data actions')),
      'the orphan marker reader data actions',
    ).toEqual([]);
  });

  it('it is assignable only at the workspace: exactly [azurerm_log_analytics_workspace.<name>.id] of its own module', () => {
    const reading = realOrphanRole();
    expect(reading.workspaceScope, "the workspace of the role's module").toBeDefined();
    expect(reading.assignableScopes, 'its assignable scopes').toEqual([reading.workspaceScope]);
    expect(reading.findings.filter((finding) => finding.includes('assignable_scopes'))).toEqual([]);
  });

  it(`its id is uuidv5("url", "https://tayzu.dev/<environment>/role/${ORPHAN_ROLE_KEY}") in both environments, the gate off and on (Q93)`, () => {
    const values = realRoleIds().values.filter(({ role }) => role === ORPHAN_ROLE_NAME);
    expect(
      [
        ...new Set(values.map(({ environment, gate }) => `${environment} gate ${String(gate)}`)),
      ].sort(),
      'the scenarios the id is evaluated in',
    ).toEqual(
      Q93_ENVIRONMENTS.flatMap((environment) =>
        [false, true].map((gate) => `${environment} gate ${String(gate)}`),
      ).sort(),
    );
    for (const value of values) {
      expect(value.id, scenarioLabel(value)).toBe(
        expectedRoleId(value.environment, ORPHAN_ROLE_KEY),
      );
    }
  });

  it('no other role definition under infra/ reads a Log Analytics query', () => {
    const reading = realOrphanRole();
    expect(
      reading.findings.filter((finding) => finding.includes('is not the orphan marker reader')),
    ).toEqual([]);
  });

  it(`with workload_secrets_ready on, it is assigned exactly once, at the workspace, to the ${ORPHAN_CHECK_WORKLOAD} identity as a ServicePrincipal, in every environment`, () => {
    const reading = realOrphanRole();
    expect(reading.assignments.length, 'the orphan marker reader assignments').toBeGreaterThan(0);
    const gateOn = reading.assignees.filter(({ gate }) => gate);
    expect(gateOn.length, 'the scenarios with the gate on').toBeGreaterThan(0);
    for (const { scenario, assignees } of gateOn) {
      expect(assignees, `the identities holding the role (${scenario})`).toEqual([
        ORPHAN_CHECK_WORKLOAD,
      ]);
    }
    expect(
      reading.findings.filter((finding) =>
        /principal|its scope|not declared in the module of the role|names the role by name/.test(
          finding,
        ),
      ),
      'the orphan marker reader assignments',
    ).toEqual([]);
  });

  it('with workload_secrets_ready off, it is assigned to no one, as the other workload role assignments are gated (N10)', () => {
    const reading = realOrphanRole();
    expect(reading.assignments.length, 'the orphan marker reader assignments').toBeGreaterThan(0);
    const gateOff = reading.assignees.filter(({ gate }) => !gate);
    expect(gateOff.length, 'the scenarios with the gate off').toBeGreaterThan(0);
    for (const { scenario, assignees } of gateOff) {
      expect(assignees, `the identities holding the role (${scenario})`).toEqual([]);
    }
    expect(reading.findings.filter((finding) => finding.includes('cannot evaluate'))).toEqual([]);
  });

  it('the reading of the orphan marker reader and its assignments reports nothing', () => {
    expect(realOrphanRole().findings).toEqual([]);
  });

  it(`the identities module declares the ${ORPHAN_CHECK_WORKLOAD} workload identity, which holds AcrPull on the registry like every workload`, () => {
    const module = loadModule(IDENTITIES_DIR);
    const keysOf = (type: string, label: string): string[] => {
      const block = resourcesOf(module, type).find((found) => found.labels[1] === label);
      if (block === undefined) return [];
      return instancesOf(block, module, true).map((bindings) => {
        const each = bindings.get('each');
        const key = each instanceof Map ? each.get('key') : undefined;
        return typeof key === 'string' ? key : '<not keyed>';
      });
    };
    const identities = keysOf(IDENTITY_TYPE, 'workload');
    const pulls = keysOf(ROLE_ASSIGNMENT, 'acr_pull');
    expect(identities, 'the workload identities').toContain(ORPHAN_CHECK_WORKLOAD);
    expect(pulls, 'the AcrPull assignments, one per workload identity').toEqual(identities);
    const manifest = readManifest(WORKLOADS_PATH);
    expect(
      manifest.find((entry) => entry.name === ORPHAN_CHECK_JOB)?.identity,
      `the identity of ${ORPHAN_CHECK_JOB} in infra/workloads.json`,
    ).toBe(ORPHAN_CHECK_WORKLOAD);
  });

  it(`${ID_003} stays green: the broad-role reading reaches the orphan marker reader's assignment, a workload identity's, and finds the role narrow`, () => {
    const orphan = realOrphanRole();
    expect(orphan.assignments.length, 'the orphan marker reader assignments').toBeGreaterThan(0);
    const reading = readBroadRoles(loadInfraTree(), readBuiltInRoles());
    expect(reading.workloadReachable, 'the assignments that may reach a workload identity').toEqual(
      expect.arrayContaining([...orphan.assignments]),
    );
    expect(
      reading.findings,
      'role assignments that may give a workload a broad or unreadable role',
    ).toEqual([]);
  });

  it.each(GATES.flatMap((gate) => ID_006_PASSES.map((testCase) => ({ gate, ...testCase }))))(
    `${ID_006} self-test, gate $gate, passes $resource: $why`,
    ({ gate, resource }) => {
      const outcome = id006FixtureRun(gate);
      expect(resources(outcome.passed)).toContain(resource);
      expect(resources(outcome.failed)).not.toContain(resource);
    },
  );

  it.each(GATES.flatMap((gate) => ID_006_FAILS.map((testCase) => ({ gate, ...testCase }))))(
    `${ID_006} self-test, gate $gate, fails $resource: $why`,
    ({ gate, resource }) => {
      const outcome = id006FixtureRun(gate);
      expect(resources(outcome.failed)).toContain(resource);
      expect(resources(outcome.passed)).not.toContain(resource);
    },
  );
});

describe('infra: the HCL reading of the orphan marker reader is not vacuous (self-tests)', () => {
  const ROOT = `
module "identities" {
  source = "./modules/identities"
}

module "monitoring" {
  source = "./modules/monitoring"

  environment               = var.environment
  workload_secrets_ready    = var.workload_secrets_ready
  orphan_check_principal_id = module.identities.workload_identities["orphan-marker-check"].principal_id
}
`;

  const IDENTITIES = `
locals {
  workloads = toset(["api", "orphan-marker-check"])
}

resource "azurerm_user_assigned_identity" "workload" {
  for_each = local.workloads
  name     = "tayzu-\${each.key}-id"
}

output "workload_identities" {
  value = {
    for workload, identity in azurerm_user_assigned_identity.workload : workload => {
      principal_id = identity.principal_id
    }
  }
}
`;

  const ACTIONS = `[
      "Microsoft.OperationalInsights/workspaces/read",
      "Microsoft.OperationalInsights/workspaces/query/read",
      "Microsoft.OperationalInsights/workspaces/query/AppTraces/read",
    ]`;

  const DEFINITION = `
resource "azurerm_role_definition" "orphan_marker_reader" {
  role_definition_id = uuidv5("url", "https://tayzu.dev/\${var.environment}/role/orphan-marker-reader")

  name              = "Tayzu Orphan Marker Reader"
  scope             = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [azurerm_log_analytics_workspace.this.id]

  permissions {
    actions = ${ACTIONS}
  }
}
`;

  const ASSIGNMENT = `
resource "azurerm_role_assignment" "orphan_marker_reader" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azurerm_log_analytics_workspace.this.id
  role_definition_id = azurerm_role_definition.orphan_marker_reader.role_definition_resource_id
  principal_id       = var.orphan_check_principal_id
  principal_type     = "ServicePrincipal"
}
`;

  const WORKSPACE = `
resource "azurerm_log_analytics_workspace" "this" {
  name = "tayzu-\${var.environment}-log"
}
`;

  const MONITORING = `${WORKSPACE}${DEFINITION}${ASSIGNMENT}`;

  const ENVS = [
    { environment: 'sandbox', values: { environment: 'sandbox' } },
    { environment: 'production', values: { environment: 'production' } },
  ];

  function read(
    monitoring: string,
    root: string = ROOT,
    identities: string = IDENTITIES,
  ): OrphanRoleReading {
    const tree = treeFromText(root, {
      './modules/identities': identities,
      './modules/monitoring': monitoring,
    });
    return readOrphanMarkerRole(tree, scenarios(tree, ENVS));
  }

  function holders(reading: OrphanRoleReading, gate: boolean): string[][] {
    return reading.assignees
      .filter((found) => found.gate === gate)
      .map((found) => [...found.assignees]);
  }

  it('accepts the expected shape: one role beside the workspace, one gated assignment to the check identity', () => {
    const reading = read(MONITORING);
    expect(reading.findings).toEqual([]);
    expect(reading.source).toBe('./modules/monitoring');
    expect(reading.checkovAddress).toBe(
      'module.monitoring.azurerm_role_definition.orphan_marker_reader',
    );
    expect(reading.actions).toEqual([...ORPHAN_ROLE_ACTIONS].sort());
    expect(reading.assignableScopes).toEqual(['azurerm_log_analytics_workspace.this.id']);
    expect(reading.assignments).toEqual([
      './modules/monitoring: azurerm_role_assignment.orphan_marker_reader',
    ]);
    // 2 environments x 2 sample hosts.
    expect(holders(reading, true)).toEqual(
      Array.from({ length: 4 }, () => [ORPHAN_CHECK_WORKLOAD]),
    );
    expect(holders(reading, false)).toEqual(Array.from({ length: 4 }, () => []));
  });

  it('finds no role, and two roles', () => {
    expect(read(WORKSPACE).findings.join('\n')).toMatch(
      /0 role definitions named "Tayzu Orphan Marker Reader" under infra\/, not exactly one/,
    );
    const twice = DEFINITION.replace('"orphan_marker_reader" {', '"second" {');
    expect(read(`${MONITORING}${twice}`).findings.join('\n')).toMatch(
      /2 role definitions named "Tayzu Orphan Marker Reader"/,
    );
  });

  it('refuses the role in a module without the workspace (the identities module, with a root-built scope)', () => {
    const identities = `${IDENTITIES}
variable "log_analytics_workspace_id" {
  type = string
}
${DEFINITION.replaceAll('azurerm_log_analytics_workspace.this.id', 'var.log_analytics_workspace_id')}`;
    const reading = read(WORKSPACE, ROOT, identities);
    expect(reading.findings.join('\n')).toMatch(
      /\.\/modules\/identities: azurerm_role_definition\.orphan_marker_reader is not declared in the module that declares the Log Analytics workspace/,
    );
  });

  it('refuses another action, a missing action and a data action', () => {
    const extra = MONITORING.replace(
      '"Microsoft.OperationalInsights/workspaces/query/AppTraces/read",',
      '"Microsoft.OperationalInsights/workspaces/query/AppTraces/read",\n      "Microsoft.OperationalInsights/workspaces/query/AzureDiagnostics/read",',
    );
    expect(read(extra).findings.join('\n')).toMatch(
      /: its actions are \[.*AzureDiagnostics.*\], not exactly/,
    );
    const missing = MONITORING.replace(
      '"Microsoft.OperationalInsights/workspaces/query/AppTraces/read",',
      '',
    );
    expect(read(missing).findings.join('\n')).toMatch(/: its actions are \[.*\], not exactly/);
    const data = MONITORING.replace(
      `actions = ${ACTIONS}`,
      `actions = ${ACTIONS}\n    data_actions = ["Microsoft.OperationalInsights/workspaces/tables/data/read"]`,
    );
    const reading = read(data);
    expect(reading.findings.join('\n')).toMatch(/: it holds data actions/);
    expect(reading.dataActions).toEqual([
      'Microsoft.OperationalInsights/workspaces/tables/data/read',
    ]);
  });

  it("refuses a scope other than the module's workspace: the resource group, a second scope, the customer id", () => {
    for (const scopes of [
      '[var.resource_group_id]',
      '[azurerm_log_analytics_workspace.this.id, var.resource_group_id]',
      '[azurerm_log_analytics_workspace.this.workspace_id]',
    ]) {
      const monitoring = MONITORING.replace(
        'assignable_scopes = [azurerm_log_analytics_workspace.this.id]',
        `assignable_scopes = ${scopes}`,
      );
      expect(read(monitoring).findings.join('\n'), scopes).toMatch(
        /: its assignable_scopes are \[.*\], not exactly \[azurerm_log_analytics_workspace\.this\.id\]/,
      );
    }
  });

  it("reports an assignment to another workload's identity", () => {
    const root = ROOT.replace(
      'workload_identities["orphan-marker-check"]',
      'workload_identities["api"]',
    );
    expect(holders(read(MONITORING, root), true)).toEqual(Array.from({ length: 4 }, () => ['api']));
  });

  it('reports an ungated assignment, so the gate comparison fails', () => {
    const ungated = MONITORING.replace('  count = var.workload_secrets_ready ? 1 : 0\n', '');
    expect(holders(read(ungated), false)).toEqual(
      Array.from({ length: 4 }, () => [ORPHAN_CHECK_WORKLOAD]),
    );
  });

  it('reports an assignment that names the role by name, is scoped elsewhere, or is not a ServicePrincipal', () => {
    const byName = MONITORING.replace(
      'role_definition_id = azurerm_role_definition.orphan_marker_reader.role_definition_resource_id',
      'role_definition_name = "Tayzu Orphan Marker Reader"',
    );
    expect(read(byName).findings.join('\n')).toMatch(/names the role by name/);
    const elsewhere = MONITORING.replace(
      'scope              = azurerm_log_analytics_workspace.this.id',
      'scope              = var.resource_group_id',
    );
    expect(read(elsewhere).findings.join('\n')).toMatch(
      /azurerm_role_assignment\.orphan_marker_reader: its scope = var\.resource_group_id is not azurerm_log_analytics_workspace\.this\.id/,
    );
    const group = MONITORING.replace('"ServicePrincipal"', '"Group"');
    expect(read(group).findings.join('\n')).toMatch(
      /principal_type = Group, not "ServicePrincipal"/,
    );
  });

  it("reports an assignment outside the role's module, and one whose principal is not a workload identity", () => {
    const root = `${ROOT}
resource "azurerm_role_assignment" "root_reader" {
  scope                = "workspace"
  role_definition_name = "Tayzu Orphan Marker Reader"
  principal_id         = var.operator_group_object_id
  principal_type       = "ServicePrincipal"
}
`;
    const findings = read(MONITORING, root).findings.join('\n');
    expect(findings).toMatch(
      /infra \(root\): azurerm_role_assignment\.root_reader is not declared in the module of the role/,
    );
    expect(findings).toMatch(/root_reader \(.*\): its principal is not a workload identity/);
  });

  it('refuses another role definition that reads a Log Analytics query, even through a wildcard', () => {
    for (const action of [
      'Microsoft.OperationalInsights/workspaces/query/read',
      'microsoft.operationalinsights/workspaces/query/AppTraces/read',
      'Microsoft.OperationalInsights/workspaces/query/*',
      'Microsoft.OperationalInsights/*',
      '*',
    ]) {
      const other = `
resource "azurerm_role_definition" "log_reader" {
  name              = "Tayzu Log Reader"
  scope             = azurerm_log_analytics_workspace.this.id
  assignable_scopes = [azurerm_log_analytics_workspace.this.id]

  permissions {
    actions = ["${action}"]
  }
}
`;
      expect(read(`${MONITORING}${other}`).findings.join('\n'), action).toMatch(
        /azurerm_role_definition\.log_reader is not the orphan marker reader, but an action reads a Log Analytics query/,
      );
    }
    const unrelated = `
resource "azurerm_role_definition" "job_starter" {
  name              = "Tayzu Job Starter"
  scope             = "rg"
  assignable_scopes = ["rg"]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.OperationalInsights/workspaces/read"]
  }
}
`;
    expect(read(`${MONITORING}${unrelated}`).findings).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------
// 050 task 4.2: the relay credential is read only by the email workloads (design D6; Q25).
// ---------------------------------------------------------------------------------------

/**
 * `050` design D6: "`SMTP_USERNAME` and `SMTP_PASSWORD` are versionless Key Vault references to
 * the secrets `smtp-username` and `smtp-password`, declared in `infra/workloads.json` only by
 * `tayzu-api` and `tayzu-purge-warning`; the identities module already derives one secret-scoped
 * `Key Vault Secrets User` assignment per declared pair". D9 and Q25: the ACS role leaves, and
 * the apply identity's condition in `docs/security/secrets.md` names four custom roles, the
 * operator group limited to Reader and Storage Account Key Operator Service Role.
 *
 * Spec scenario "The email role is narrow" (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** the workload definitions, role definitions and role assignments that serve email
 *   in an environment's IaC are evaluated
 * - **THEN** the only access is the secret-reader role on the relay username and password
 *   secrets, declared and read only by the API and the pre-purge warning job, and no role
 *   definition or assignment targets an email-sending Azure resource
 *
 * ## Contract (red phase: the email module still defines and assigns the ACS sender role)
 *
 * - The manifest's apps and jobs declaring `smtp-username` or `smtp-password` are exactly
 *   `tayzu-api` and `tayzu-purge-warning`, each declaring both; with the gate on, the reads of
 *   those secrets are exactly the four (api, purge-warning) x (username, password) pairs.
 * - No `azurerm_role_definition` or `azurerm_role_assignment` under `infra/` names or targets
 *   a `Microsoft.Communication` resource, read from its attributes (its `description` aside)
 *   and, for a module variable, from the root's argument for it; `infra/modules/email`
 *   declares neither.
 * - The apply identity's condition (`secrets.md`, "The apply identity's role-assignment
 *   condition") never names `Tayzu ACS Email Sender`; its bullet on fixed ids names exactly
 *   the four custom roles; its bullet on the operator group lists exactly Reader and Storage
 *   Account Key Operator Service Role.
 */

const RELAY_SECRETS: readonly string[] = ['smtp-password', 'smtp-username'];
const RELAY_READERS: ReadonlyMap<string, string> = new Map([
  ['tayzu-api', 'api'],
  ['tayzu-purge-warning', 'purge-warning'],
]);
const EMAIL_DIR = join(INFRA_DIR, 'modules', 'email');
const COMMUNICATION_TARGET = /Microsoft\.Communication|communication|\bacs(?:_|\b)|_acs\b/i;
const SECRETS_DOC = join(REPO_ROOT, 'docs', 'security', 'secrets.md');
const CONDITION_HEADING = "### The apply identity's role-assignment condition";
const Q25_CUSTOM_ROLES: readonly string[] = [
  MAINTENANCE_ROLE_NAME,
  MIGRATION_STARTER_ROLE_NAME,
  ORPHAN_ROLE_NAME,
  RELEASE_ROLE_NAME,
].sort();
const Q25_OPERATOR_GROUP_ROLES: readonly string[] = [
  'Reader',
  'Storage Account Key Operator Service Role',
];

/** Every attribute of a body and its nested blocks, `description` aside. */
function attributesDeep(body: HclBody): HclAttribute[] {
  return [
    ...body.attributes.filter(({ name }) => name !== 'description'),
    ...body.blocks.flatMap((block) => attributesDeep(block.body)),
  ];
}

/** The source of each root `module` argument that sets `var.<name>` of the module in `dir`. */
function rootArguments(dir: string, name: string): string[] {
  const source = `"./${relative(INFRA_DIR, dir)}"`;
  return loadModule(INFRA_DIR)
    .blocks.filter(
      (block) => block.type === 'module' && attribute(block.body, 'source')?.source === source,
    )
    .flatMap((block) => {
      const found = attribute(block.body, name);
      return found === undefined ? [] : [found.source];
    });
}

/** Each role definition or assignment under `infra/` that names or targets a Communication resource. */
function communicationRoles(): string[] {
  const roleTypes = new Set([ROLE_DEFINITION, ROLE_ASSIGNMENT]);
  return infraModuleDirs().flatMap((dir) =>
    loadModule(dir)
      .blocks.filter((block) => block.type === 'resource' && roleTypes.has(block.labels[0] ?? ''))
      .flatMap((block) => {
        const sources = attributesDeep(block.body).flatMap(({ source }) => [
          source,
          ...[...source.matchAll(/\bvar\.([A-Za-z0-9_]+)/g)].flatMap(([, variable]) =>
            dir === INFRA_DIR || variable === undefined ? [] : rootArguments(dir, variable),
          ),
        ]);
        return sources
          .filter((source) => COMMUNICATION_TARGET.test(source))
          .map((source) => `${relative(REPO_ROOT, dir)}: ${address(block)}: ${source}`);
      }),
  );
}

/** The bullet of the condition section that starts with `start`, unwrapped. */
function conditionBullet(section: string, start: string): string {
  const bullet = section
    .split(/\n(?=- )/)
    .map((item) => item.replace(/\s+/g, ' ').trim())
    .find((item) => item.startsWith(`- ${start}`));
  if (bullet === undefined) throw new Error(`no condition bullet starting "${start}"`);
  return bullet;
}

function conditionSection(): string {
  const doc = readFileSync(SECRETS_DOC, 'utf8');
  const start = doc.indexOf(CONDITION_HEADING);
  if (start < 0) throw new Error(`${SECRETS_DOC} has no "${CONDITION_HEADING}"`);
  const body = doc.slice(start + CONDITION_HEADING.length);
  const end = body.search(/\n#{1,3} /);
  return end < 0 ? body : body.slice(0, end);
}

describe('infra: the relay credential is read only by the email workloads (050 D6, Q25; spec scenario "The email role is narrow")', () => {
  it('the smtp-username and smtp-password reads belong only to the api and purge-warning identities, and no role definition or assignment targets a Microsoft.Communication resource', () => {
    const manifest = readManifest(WORKLOADS_PATH);
    const declaring = manifest
      .filter((entry) => entry.secrets.some((secret) => RELAY_SECRETS.includes(secret)))
      .map(
        (entry) =>
          `${entry.name} declares ${[...entry.secrets]
            .filter((secret) => RELAY_SECRETS.includes(secret))
            .sort()
            .join(', ')}`,
      )
      .sort();
    expect(declaring, 'the apps and jobs declaring the relay secrets').toEqual(
      [...RELAY_READERS.keys()].map((name) => `${name} declares ${RELAY_SECRETS.join(', ')}`),
    );

    const reading = readSecretReads(loadModule(IDENTITIES_DIR));
    expect(reading.findings).toEqual([]);
    const relayPair = new RegExp(` reads (?:${RELAY_SECRETS.join('|')})$`);
    expect(
      reading.pairs.filter((pair) => relayPair.test(pair)),
      'the relay secret reads with the gate on',
    ).toEqual(
      [...RELAY_READERS.values()]
        .flatMap((identity) => RELAY_SECRETS.map((secret) => pairKey(identity, secret)))
        .sort(),
    );
    expect(
      reading.pairsWithGateOff.filter((pair) => relayPair.test(pair)),
      'no relay secret read with the gate off (N10)',
    ).toEqual([]);

    expect(
      communicationRoles(),
      'role definitions or assignments naming or targeting a Microsoft.Communication resource',
    ).toEqual([]);
    expect(
      loadModule(EMAIL_DIR)
        .blocks.filter(
          (block) =>
            block.type === 'resource' &&
            [ROLE_DEFINITION, ROLE_ASSIGNMENT].includes(block.labels[0] ?? ''),
        )
        .map(address),
      'role definitions or assignments in infra/modules/email',
    ).toEqual([]);
  });

  it("the apply identity's condition in docs/security/secrets.md names four custom roles, no Tayzu ACS Email Sender, and allows only Reader and Storage Account Key Operator Service Role for the operator group (Q25)", () => {
    const section = conditionSection();
    expect(section, 'the condition names the retired ACS role').not.toMatch(
      /Tayzu ACS Email Sender/,
    );

    const ids = conditionBullet(section, 'the role is named by its fixed id');
    expect(ids, 'the fixed-id bullet counts four custom roles').toMatch(/\bfour custom roles\b/);
    expect(
      [...new Set([...ids.matchAll(/`(Tayzu [^`]+)`/g)].map(([, name]) => name))].sort(),
      'the custom roles the fixed-id bullet names',
    ).toEqual(Q25_CUSTOM_ROLES);

    const group = conditionBullet(section, 'the principal type is `ServicePrincipal`');
    const listed = /:\s*([^:]+?)\s*(?:\([^)]*\))?\s*;?$/.exec(group)?.[1];
    expect(listed, 'the operator group bullet lists its roles after its last colon').toBeDefined();
    expect(
      (listed ?? '')
        .split(/,\s*|\s+and\s+/)
        .map((role) => role.replace(/`/g, '').trim())
        .filter((role) => role !== ''),
      "the operator group's roles in the condition",
    ).toEqual(Q25_OPERATOR_GROUP_ROLES);
  });
});
