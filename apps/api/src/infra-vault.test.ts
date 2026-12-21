/**
 * `046` task 5.3 (design D2, D4, D15; Resolved decision Q8): the key vault's own rules,
 * Checkov policy `TAYZU_KV_001`. D4: "**Key Vault**: RBAC authorization, purge protection,
 * 90-day soft delete, public network access disabled, a private endpoint." Public network
 * access and the private endpoint are the scenario "The database and the key vault are
 * private" (`specs/platform-deployment/spec.md`), in `infra-network.test.ts`
 * (`TAYZU_NET_001`, `TAYZU_NET_005`); D15 lists this file for the vault's policies.
 *
 * ## Contract (red phase: `infra/modules/vault` is a stub and the root declares no vault)
 *
 * - `TAYZU_KV_001`, YAML under `infra/__fixtures__/checkov` (D2), with its rule and the
 *   design line in its header: on every `azurerm_key_vault`, `rbac_authorization_enabled =
 *   true` (the azurerm 5.14.0 name; 4.x's `enable_rbac_authorization` no longer exists),
 *   `purge_protection_enabled = true` and `soft_delete_retention_days = 90`, each declared
 *   (an unset argument is a provider or Azure default, and fails).
 * - Zero failed `TAYZU_KV_001` checks with each environment's variables file.
 * - Not vacuous: with each environment's variables file, `TAYZU_KV_001` evaluates exactly
 *   one vault ("the key vault" of D4), and passes it (Checkov ignores an unknown `--check`
 *   id, and passes everything over a root with no vault).
 * - Self-test over `__fixtures__/checkov-kv-001/` (never part of `infra/`): the policy
 *   passes a compliant vault at the root and in a module, and fails RBAC off, only the 4.x
 *   argument, purge protection off or unset, and soft delete of 7 days or unset.
 * - The vault's layout (`infra/modules/vault`, with its private endpoint and zone) and the
 *   network ACL note for the implementer are in `infra-network.test.ts`'s 5.3 header.
 *   Neither the tenant id's source nor the vault's name is asserted: D4 fixes neither. The
 *   name must be globally unique, 3 to 24 characters of letters, digits and hyphens.
 * - The pinned Checkov cannot run: the test fails with the runner's message, never skips
 *   (D2; the runner's own failure tests are in `infra-network.test.ts`).
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import {
  CHECKOV_EXTERNAL_CHECKS_DIR,
  describeResult,
  environmentVarFiles,
  outcomeOf,
  registeredPolicyIds,
  runCheckov,
  type CheckovPolicyOutcome,
  type CheckovReport,
  type CheckovResult,
} from './__fixtures__/checkov-runner.js';

const POLICY = 'TAYZU_KV_001';
const KEY_VAULT = 'azurerm_key_vault';

const FIXTURE_DIR = fileURLToPath(new URL('./__fixtures__/checkov-kv-001/', import.meta.url));
const FIXTURE_VAR_FILE = join(FIXTURE_DIR, 'fixture.tfvars.json');

/** Each Checkov container takes about 10 s to start; the runs go in parallel. */
const CHECKOV_TIMEOUT_MS = 300_000;

const ENVIRONMENTS = environmentVarFiles();
const environmentNames = ENVIRONMENTS.map(({ environment }) => environment);

/**
 * The resource type of a Checkov address: the segment before the resource name, for
 * example `azurerm_key_vault` in `module.vault.azurerm_key_vault.this`.
 */
function resourceType(address: string): string {
  const match = /([a-z0-9_]+)\.[^.[]+(?:\[[^\]]*\])?$/.exec(address);
  return match?.[1] ?? '';
}

function vaults(results: readonly CheckovResult[]): CheckovResult[] {
  return results.filter((result) => resourceType(result.resource) === KEY_VAULT);
}

function resources(results: readonly CheckovResult[]): string[] {
  return results.map((result) => result.resource).sort();
}

const runs = new Map<string, CheckovReport>();
let fixtureRun: CheckovReport | undefined;

beforeAll(async () => {
  const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
    runs.set(environment, await runCheckov({ checks: [POLICY], varFile: path }));
  });
  const fixtureRuns = (async () => {
    fixtureRun = await runCheckov({
      checks: [POLICY],
      varFile: FIXTURE_VAR_FILE,
      directory: FIXTURE_DIR,
    });
  })();
  await Promise.all([...environmentRuns, fixtureRuns]);
}, CHECKOV_TIMEOUT_MS);

function environmentOutcome(environment: string): CheckovPolicyOutcome {
  const report = runs.get(environment);
  if (report === undefined) throw new Error(`no Checkov run of the vault for ${environment}`);
  return outcomeOf(report, POLICY);
}

function fixture(): CheckovPolicyOutcome {
  if (fixtureRun === undefined) throw new Error('no Checkov run of the kv-001 fixture');
  return outcomeOf(fixtureRun, POLICY);
}

describe('infra: the key vault has RBAC authorization, purge protection and 90-day soft delete (046 D4, TAYZU_KV_001)', () => {
  it('TAYZU_KV_001 is a policy registered under infra/__fixtures__/checkov', () => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${POLICY} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(POLICY);
  });

  it.each(environmentNames)(
    '%s: zero failed TAYZU_KV_001 checks with the environment variables file',
    (environment) => {
      const outcome = environmentOutcome(environment);
      expect(outcome.failed.map(describeResult), `resources failing ${POLICY}`).toEqual([]);
    },
  );

  it.each(environmentNames)(
    '%s: TAYZU_KV_001 evaluates exactly one key vault, and passes it',
    (environment) => {
      const outcome = environmentOutcome(environment);
      expect(
        vaults([...outcome.passed, ...outcome.failed]).map(describeResult),
        `${POLICY} evaluated ${KEY_VAULT} (the root declares exactly one)`,
      ).toHaveLength(1);
      expect(
        vaults(outcome.passed).map(describeResult),
        `${POLICY} passed no ${KEY_VAULT}: it ran vacuously`,
      ).toHaveLength(1);
    },
  );
});

interface SelfTestCase {
  readonly resource: string;
  readonly why: string;
}

const PASSES: readonly SelfTestCase[] = [
  {
    resource: 'azurerm_key_vault.compliant',
    why: 'RBAC, purge protection, 90 days, all declared',
  },
  { resource: 'module.vault.azurerm_key_vault.this', why: 'the same in a module' },
];

const FAILS: readonly SelfTestCase[] = [
  { resource: 'azurerm_key_vault.rbac_off', why: 'access policies instead of RBAC' },
  {
    resource: 'azurerm_key_vault.legacy_rbac_argument',
    why: "only azurerm 4.x's enable_rbac_authorization, which 5.14.0 no longer has",
  },
  { resource: 'azurerm_key_vault.purge_protection_off', why: 'purge protection off' },
  {
    resource: 'azurerm_key_vault.purge_protection_unset',
    why: "purge protection left to the provider's default (off)",
  },
  { resource: 'azurerm_key_vault.soft_delete_7_days', why: 'seven days of soft delete' },
  {
    resource: 'azurerm_key_vault.soft_delete_unset',
    why: "soft delete left to Azure's default",
  },
];

describe('infra: TAYZU_KV_001 is not vacuous (self-test over __fixtures__/checkov-kv-001)', () => {
  it.each(PASSES)('passes $resource: $why', ({ resource }) => {
    const outcome = fixture();
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(FAILS)('fails $resource: $why', ({ resource }) => {
    const outcome = fixture();
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });
});
