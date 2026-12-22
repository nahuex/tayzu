/**
 * `046` tasks 5.1 and 5.2 (design D1, D2, D4; ADR-0024; B4, B5; Resolved decisions Q7,
 * Q41, Q45, Q53, Q70): the database server's data rules and its high availability by
 * environment. Requirement "The database server meets the platform's data rules"
 * (`specs/platform-deployment/spec.md`): "Each environment's database server MUST run
 * the PostgreSQL major the platform tracks (ADR-0024), require TLS on every connection,
 * allow the `pg_trgm` extension, keep backups for 7 days and never store geo-redundant
 * backups. The production server MUST be highly available, with its high-availability
 * mode declared explicitly in the IaC (same-zone while the region blocks new
 * zone-redundant deployments); the sandbox server MUST NOT be highly available."
 *
 * Scenario "Backups and TLS are set in both environments" (task 5.1):
 *
 * - **WHEN** each environment's IaC is statically checked
 * - **THEN** the server runs major 18, requires secure transport, allows `pg_trgm`, keeps
 *   backups 7 days and has geo-redundant backup disabled
 *
 * Scenario "High availability differs by environment" (task 5.2):
 *
 * - **WHEN** the two environments' variables and IaC are statically checked
 * - **THEN** production has high availability with its mode declared explicitly as
 *   same-zone, and the sandbox has none
 *
 * ## Contract (red phase: `infra/modules/database` is empty and the policies are new)
 *
 * - Task 5.1's policies, YAML under `infra/__fixtures__/checkov` (D2), each with its rule
 *   and the design line in its header:
 *   - `TAYZU_DB_001`: `version = "18"`, `sku_name` General Purpose (starts with `GP_`;
 *     the SKU is a variable, `GP_Standard_D2ds_v5`; storage is not checked),
 *     `delegated_subnet_id` the network module's database subnet, `private_dns_zone_id`
 *     an `azurerm_private_dns_zone` the IaC declares, `public_network_access_enabled =
 *     false` (D4, ADR-0024, Q7, Q53, Q70);
 *   - `TAYZU_DB_002`: the `require_secure_transport` configuration `on` and the
 *     `azure.extensions` configuration exactly `PG_TRGM` (D4, B4);
 *   - `TAYZU_DB_003`: `backup_retention_days = 7` and `geo_redundant_backup_enabled =
 *     false`, both declared (D4, B5, Q7);
 *   - `TAYZU_DB_004`: Entra and password authentication on, and every Entra
 *     administrator of the server a `Group` (D4);
 *   - `TAYZU_DB_006`: the `log_connections` and `log_disconnections` configurations
 *     `on` (D4, Q45);
 *   - `TAYZU_DB_007`: `administrator_password_wo` from an ephemeral source with
 *     `administrator_password_wo_version`, and no `administrator_password` (D2, Q41; task
 *     1.2 found the write-only argument, so D2's placeholder fallback fails).
 * - `049` task 3.7 (Q36): `TAYZU_DB_008`, the `log_error_verbosity` configuration `terse`, so
 *   the server's log never holds the `DETAIL` of an error, which quotes the row.
 * - Task 5.2's policy `TAYZU_DB_005`: any `high_availability` block, static or
 *   `dynamic`, has the literal `mode = "SameZone"` (D4, Q53).
 * - The module layout the HCL follows, because Checkov makes no connection across
 *   modules: the server, its `azurerm_postgresql_flexible_server_configuration`
 *   resources and its `azurerm_postgresql_flexible_server_active_directory_administrator`
 *   in one `database` module (`infra/modules/database`), called from the root. The
 *   server's `delegated_subnet_id` is fed with `module.network.database_subnet_id`, which
 *   Checkov renders as the network module's `local.subnet_ids["database"]` (Q70: inline
 *   subnets). The private DNS zone may live in the `database` or the `network` module:
 *   `TAYZU_DB_001` only needs the server to reference a declared zone, and the zone's link
 *   to the VNET is `TAYZU_NET_005` of task 5.3.
 * - The root variables this file names: `database_high_availability_enabled` (bool, in
 *   both environment files, on in production only; `infra-environments.test.ts` asserts
 *   the values) and `operator_group_object_id` (Q72: the object id of the PIM operator
 *   group, which is both the server's Entra administrator and the group granted Cloud
 *   Shell; a required, uncommitted variable supplied at plan time as `TF_VAR_*` in `049`:
 *   a GUID cannot be committed in an environment file, `infra-environments.test.ts`).
 * - Zero failed checks for each of the eight policies with each environment's variables
 *   file.
 * - Not vacuous: with each environment's variables file, each policy passes at least one
 *   resource of each type it is about (Checkov ignores an unknown `--check` id, and
 *   reports nothing for a value it cannot render). "The server" is one: `TAYZU_DB_001`
 *   evaluates exactly one server. A configuration policy passes a resource of any other
 *   name, so `TAYZU_DB_002` must pass exactly one configuration named
 *   `require_secure_transport` and one named `azure.extensions`, and `TAYZU_DB_006` one
 *   named `log_connections` and one named `log_disconnections` (literal names, D2).
 * - "From a variable", which a value check cannot see (D2 "invariant-bearing arguments are
 *   literals or plain variables"): each environment is scanned again with a copy of its
 *   variables file whose `operator_group_object_id` is a sentinel, against the
 *   fixture policy `__fixtures__/checkov-db-004/sentinel-checks/TAYZU_DB_904.yaml`, which
 *   requires the sentinel on every Entra administrator.
 * - High availability by environment (5.2): each environment is scanned against the
 *   fixture probes `__fixtures__/checkov-db-005/probe-checks/TAYZU_DB_905.yaml`
 *   (same-zone HA in effect) and `TAYZU_DB_906.yaml` (no HA in effect). With its own
 *   variables file, production's server has same-zone HA and the sandbox's has none; with
 *   `database_high_availability_enabled` flipped, each server flips too, so HA follows
 *   the variable and is not a literal or a module default.
 * - Self-tests over `__fixtures__/checkov-db-00{1..8}/` (never part of `infra/`): each
 *   policy fails each bad resource and passes each good one; the sentinel policy passes
 *   the administrators fed by the variable and fails a literal object id; the probes read
 *   a `dynamic` block behind the variable both ways, and a literal block as always on.
 * - The pinned Checkov cannot run: the test fails with the runner's message, never skips
 *   (D2; the runner's own failure tests are in `infra-network.test.ts`).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isRecord, safeCopy } from '../../../scripts/ci/safe-json.js';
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

const SERVER = 'azurerm_postgresql_flexible_server';
const CONFIGURATION = 'azurerm_postgresql_flexible_server_configuration';
const ENTRA_ADMINISTRATOR = 'azurerm_postgresql_flexible_server_active_directory_administrator';

const DATABASE_POLICIES = [
  {
    id: 'TAYZU_DB_001',
    about: 'major 18, General Purpose, with private access',
    types: [SERVER],
  },
  {
    id: 'TAYZU_DB_002',
    about: 'secure transport and pg_trgm',
    types: [CONFIGURATION],
  },
  { id: 'TAYZU_DB_003', about: '7-day backups, no geo-redundant backup', types: [SERVER] },
  {
    id: 'TAYZU_DB_004',
    about: 'Entra and password authentication, a group as Entra administrator',
    types: [SERVER, ENTRA_ADMINISTRATOR],
  },
  { id: 'TAYZU_DB_005', about: 'same-zone high availability when declared', types: [SERVER] },
  {
    id: 'TAYZU_DB_006',
    about: 'connection and disconnection logs',
    types: [CONFIGURATION],
  },
  { id: 'TAYZU_DB_007', about: 'a write-only administrator password', types: [SERVER] },
  { id: 'TAYZU_DB_008', about: 'no error detail in the log', types: [CONFIGURATION] },
] as const;

type DatabasePolicyId = (typeof DATABASE_POLICIES)[number]['id'];

const DATABASE_POLICY_IDS: readonly DatabasePolicyId[] = DATABASE_POLICIES.map(({ id }) => id);

/** The policies of task 5.1 and of `049` task 3.7; `TAYZU_DB_005` is task 5.2's. */
const DATA_RULE_POLICIES = DATABASE_POLICIES.filter(({ id }) => id !== 'TAYZU_DB_005');

/** The configurations each configuration policy must pass, by their literal `name`. */
const REQUIRED_CONFIGURATIONS: readonly {
  readonly policy: DatabasePolicyId;
  readonly name: string;
}[] = [
  { policy: 'TAYZU_DB_002', name: 'require_secure_transport' },
  { policy: 'TAYZU_DB_002', name: 'azure.extensions' },
  { policy: 'TAYZU_DB_006', name: 'log_connections' },
  { policy: 'TAYZU_DB_006', name: 'log_disconnections' },
];

/** The root variable of HA (D1 "Environment differences are variables only: [...] HA"). */
const HA_VARIABLE = 'database_high_availability_enabled';

/** The spec: "production has high availability [...], and the sandbox has none". */
const HIGH_AVAILABILITY_BY_ENVIRONMENT: Readonly<Record<string, boolean>> = {
  production: true,
  sandbox: false,
};

/**
 * The root variable of the PIM operator group's object id: the group is the server's Entra
 * administrator (D4) and the only group granted Cloud Shell (D5, D17), one variable (Q72).
 */
const OPERATOR_GROUP_VARIABLE = 'operator_group_object_id';

/**
 * An object id no environment has. Not GUID-shaped on purpose: Checkov 3.4.6 evaluates a
 * GUID literal as an arithmetic expression.
 */
const SENTINEL_OPERATOR_GROUP = 'tayzu-sentinel-operator-group';

const SENTINEL_POLICY = 'TAYZU_DB_904';
const HA_PROBE = 'TAYZU_DB_905';
const NO_HA_PROBE = 'TAYZU_DB_906';

const FIXTURES_ROOT = fileURLToPath(new URL('./__fixtures__/', import.meta.url));
const SENTINEL_CHECKS_DIR = join(FIXTURES_ROOT, 'checkov-db-004', 'sentinel-checks');
const SENTINEL_POLICY_PATH = join(SENTINEL_CHECKS_DIR, `${SENTINEL_POLICY}.yaml`);
const PROBE_CHECKS_DIR = join(FIXTURES_ROOT, 'checkov-db-005', 'probe-checks');

/** Each Checkov container takes about 10 s to start; the runs go in parallel. */
const CHECKOV_TIMEOUT_MS = 300_000;

const ENVIRONMENTS = environmentVarFiles();
const environmentNames = ENVIRONMENTS.map(({ environment }) => environment);

function fixtureDir(policy: DatabasePolicyId): string {
  return join(FIXTURES_ROOT, `checkov-db-${policy.slice(-3)}`);
}

function fixtureVarFile(policy: DatabasePolicyId): string {
  return join(fixtureDir(policy), 'fixture.tfvars.json');
}

function unsafeKey(): never {
  throw new Error('a variables file holds an unsafe key (__proto__, constructor or prototype)');
}

/**
 * A copy of a variables file with `overrides` set, written under `dir`. The keys are set
 * whether or not the file already has them: a file without them is reported by the runs
 * (nothing passes) and by `infra-environments.test.ts`.
 */
function writeVarFileCopy(
  source: string,
  dir: string,
  suffix: string,
  overrides: Readonly<Record<string, unknown>>,
): string {
  const copy = safeCopy(JSON.parse(readFileSync(source, 'utf8')) as unknown, unsafeKey);
  if (!isRecord(copy)) throw new Error(`${source} is not a JSON object`);
  const target = join(dir, basename(source).replace(/\.tfvars\.json$/, `.${suffix}.tfvars.json`));
  writeFileSync(target, JSON.stringify({ ...copy, ...overrides }));
  return target;
}

/** The environment's declared HA (the spec's scenario), failing closed on any other name. */
function expectedHighAvailability(environment: string): boolean {
  const expected = HIGH_AVAILABILITY_BY_ENVIRONMENT[environment];
  if (expected === undefined) {
    throw new Error(`no declared high availability for the environment ${environment}`);
  }
  return expected;
}

/**
 * The resource type of a Checkov address: the segment before the resource name, for
 * example `azurerm_postgresql_flexible_server` in
 * `module.database.azurerm_postgresql_flexible_server.this`.
 */
function resourceType(address: string): string {
  const match = /([a-z0-9_]+)\.[^.[]+(?:\[[^\]]*\])?$/.exec(address);
  return match?.[1] ?? '';
}

function ofType(results: readonly CheckovResult[], type: string): CheckovResult[] {
  return results.filter((result) => resourceType(result.resource) === type);
}

function resources(results: readonly CheckovResult[]): string[] {
  return results.map((result) => result.resource).sort();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The resource sets its `name` to the literal `name` (its header line excluded). */
function isNamed(result: CheckovResult, name: string): boolean {
  const body = result.code.split('\n').slice(1).join('\n');
  return new RegExp(`^\\s*name\\s*=\\s*"${escapeRegExp(name)}"\\s*$`, 'm').test(body);
}

/** The servers with same-zone HA in effect, and those with none, in one probe run. */
interface HighAvailabilityReading {
  readonly evaluated: readonly string[];
  readonly withHighAvailability: readonly string[];
  readonly withoutHighAvailability: readonly string[];
}

function readHighAvailability(report: CheckovReport): HighAvailabilityReading {
  const ha = outcomeOf(report, HA_PROBE);
  const noHa = outcomeOf(report, NO_HA_PROBE);
  const evaluated = new Set(
    [...ha.passed, ...ha.failed, ...noHa.passed, ...noHa.failed]
      .filter((result) => resourceType(result.resource) === SERVER)
      .map((result) => result.resource),
  );
  return {
    evaluated: [...evaluated].sort(),
    withHighAvailability: resources(ofType(ha.passed, SERVER)),
    withoutHighAvailability: resources(ofType(noHa.passed, SERVER)),
  };
}

interface EnvironmentRuns {
  /** The seven policies with the environment's own variables file. */
  readonly real: CheckovReport;
  /** The HA probes with the environment's own variables file. */
  readonly probes: CheckovReport;
  /** The HA probes with the HA variable flipped. */
  readonly flippedProbes: CheckovReport;
  /** `TAYZU_DB_904` with the sentinel object id. */
  readonly sentinel: CheckovReport;
}

let scratch = '';
const runs = new Map<string, EnvironmentRuns>();
const fixtureRuns = new Map<DatabasePolicyId, CheckovReport>();
let sentinelFixtureRun: CheckovReport | undefined;
let probeFixtureOn: CheckovReport | undefined;
let probeFixtureOff: CheckovReport | undefined;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'tayzu-checkov-db-'));
  const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
    const highAvailability = expectedHighAvailability(environment);
    const [real, probes, flippedProbes, sentinel] = await Promise.all([
      runCheckov({ checks: DATABASE_POLICY_IDS, varFile: path }),
      runCheckov({
        checks: [HA_PROBE, NO_HA_PROBE],
        varFile: path,
        externalChecksDir: PROBE_CHECKS_DIR,
      }),
      runCheckov({
        checks: [HA_PROBE, NO_HA_PROBE],
        varFile: writeVarFileCopy(path, scratch, 'ha-flipped', {
          [HA_VARIABLE]: !highAvailability,
        }),
        externalChecksDir: PROBE_CHECKS_DIR,
      }),
      runCheckov({
        checks: [SENTINEL_POLICY],
        varFile: writeVarFileCopy(path, scratch, 'sentinel', {
          [OPERATOR_GROUP_VARIABLE]: SENTINEL_OPERATOR_GROUP,
        }),
        externalChecksDir: SENTINEL_CHECKS_DIR,
      }),
    ]);
    runs.set(environment, { real, probes, flippedProbes, sentinel });
  });
  const policyFixtureRuns = DATABASE_POLICY_IDS.map(async (policy) => {
    const directory = fixtureDir(policy);
    fixtureRuns.set(
      policy,
      await runCheckov({ checks: [policy], varFile: fixtureVarFile(policy), directory }),
    );
  });
  const sentinelFixture = (async () => {
    sentinelFixtureRun = await runCheckov({
      checks: [SENTINEL_POLICY],
      varFile: writeVarFileCopy(fixtureVarFile('TAYZU_DB_004'), scratch, 'fixture-sentinel', {
        [OPERATOR_GROUP_VARIABLE]: SENTINEL_OPERATOR_GROUP,
      }),
      directory: fixtureDir('TAYZU_DB_004'),
      externalChecksDir: SENTINEL_CHECKS_DIR,
    });
  })();
  const probeFixtures = (async () => {
    const directory = fixtureDir('TAYZU_DB_005');
    [probeFixtureOn, probeFixtureOff] = await Promise.all([
      runCheckov({
        checks: [HA_PROBE, NO_HA_PROBE],
        varFile: writeVarFileCopy(fixtureVarFile('TAYZU_DB_005'), scratch, 'fixture-ha-on', {
          [HA_VARIABLE]: true,
        }),
        directory,
        externalChecksDir: PROBE_CHECKS_DIR,
      }),
      runCheckov({
        checks: [HA_PROBE, NO_HA_PROBE],
        varFile: writeVarFileCopy(fixtureVarFile('TAYZU_DB_005'), scratch, 'fixture-ha-off', {
          [HA_VARIABLE]: false,
        }),
        directory,
        externalChecksDir: PROBE_CHECKS_DIR,
      }),
    ]);
  })();
  await Promise.all([...environmentRuns, ...policyFixtureRuns, sentinelFixture, probeFixtures]);
}, CHECKOV_TIMEOUT_MS);

afterAll(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
});

function envRuns(environment: string): EnvironmentRuns {
  const found = runs.get(environment);
  if (found === undefined) throw new Error(`no Checkov run of the database for ${environment}`);
  return found;
}

function fixture(policy: DatabasePolicyId): CheckovPolicyOutcome {
  const report = fixtureRuns.get(policy);
  if (report === undefined) throw new Error(`no Checkov run of the ${policy} fixture`);
  return outcomeOf(report, policy);
}

function sentinelFixture(): CheckovPolicyOutcome {
  if (sentinelFixtureRun === undefined) throw new Error('no sentinel run of the 004 fixture');
  return outcomeOf(sentinelFixtureRun, SENTINEL_POLICY);
}

function probeFixture(which: 'on' | 'off'): HighAvailabilityReading {
  const report = which === 'on' ? probeFixtureOn : probeFixtureOff;
  if (report === undefined) throw new Error(`no probe run of the 005 fixture (${which})`);
  return readHighAvailability(report);
}

const dataRulePairs = environmentNames.flatMap((environment) =>
  DATA_RULE_POLICIES.map((policy) => ({ environment, ...policy })),
);

const requiredConfigurationPairs = environmentNames.flatMap((environment) =>
  REQUIRED_CONFIGURATIONS.map((configuration) => ({ environment, ...configuration })),
);

describe('infra: backups and TLS are set in both environments (046 D4, task 5.1)', () => {
  it.each(DATA_RULE_POLICIES.map(({ id }) => id))(
    '%s is a policy registered under infra/__fixtures__/checkov',
    (id) => {
      expect(
        [...registeredPolicyIds()],
        `no policy with id ${id} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
      ).toContain(id);
    },
  );

  it.each(dataRulePairs)(
    '$environment: zero failed $id checks ($about) with the environment variables file',
    ({ environment, id }) => {
      const outcome = outcomeOf(envRuns(environment).real, id);
      expect(outcome.failed.map(describeResult), `resources failing ${id}`).toEqual([]);
    },
  );

  it.each(dataRulePairs)(
    '$environment: $id evaluates at least one resource of each type it is about ($about)',
    ({ environment, id, types }) => {
      const outcome = outcomeOf(envRuns(environment).real, id);
      for (const type of types) {
        expect(
          ofType(outcome.passed, type).map(describeResult),
          `${id} passed no ${type}: it ran vacuously (not registered, or the root declares none)`,
        ).not.toEqual([]);
      }
    },
  );

  it.each(environmentNames)('%s: the root declares exactly one database server', (environment) => {
    const outcome = outcomeOf(envRuns(environment).real, 'TAYZU_DB_001');
    expect(
      ofType([...outcome.passed, ...outcome.failed], SERVER).map(describeResult),
      'PostgreSQL Flexible Servers',
    ).toHaveLength(1);
  });

  it.each(requiredConfigurationPairs)(
    '$environment: $policy passes exactly one configuration named $name',
    ({ environment, policy, name }) => {
      const outcome = outcomeOf(envRuns(environment).real, policy);
      const evaluated = ofType([...outcome.passed, ...outcome.failed], CONFIGURATION).filter(
        (result) => isNamed(result, name),
      );
      expect(
        evaluated.map(describeResult),
        `${policy} evaluated no single ${CONFIGURATION} with the literal name "${name}"`,
      ).toHaveLength(1);
      expect(
        ofType(outcome.passed, CONFIGURATION)
          .filter((result) => isNamed(result, name))
          .map(describeResult),
        `the "${name}" configuration does not pass ${policy}`,
      ).toHaveLength(1);
    },
  );

  it.each(environmentNames)(
    '%s: the Entra administrator is the operator group of the root variable (Q72)',
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).sentinel, SENTINEL_POLICY);
      expect(
        outcome.failed.map(describeResult),
        `Entra administrators whose object id does not follow ${OPERATOR_GROUP_VARIABLE} ` +
          '(a literal, or another variable)',
      ).toEqual([]);
      expect(
        ofType(outcome.passed, ENTRA_ADMINISTRATOR).map(describeResult),
        `no Entra administrator took the sentinel value of ${OPERATOR_GROUP_VARIABLE}: the root ` +
          'does not pass it to the administrator',
      ).not.toEqual([]);
    },
  );

  it('the sentinel policy requires the sentinel value this test writes', () => {
    const text = readFileSync(SENTINEL_POLICY_PATH, 'utf8');
    expect(text).toContain(`id: '${SENTINEL_POLICY}'`);
    expect(text).toContain(`value: '${SENTINEL_OPERATOR_GROUP}'`);
  });
});

describe("infra: the server's log (049 Q36, task 3.7)", () => {
  it.each(environmentNames)("The server's log never quotes a row (%s)", (environment) => {
    const { passed, failed } = outcomeOf(envRuns(environment).real, 'TAYZU_DB_008');
    const verbosity = (results: readonly CheckovResult[]): string[] =>
      ofType(results, CONFIGURATION)
        .filter((result) => isNamed(result, 'log_error_verbosity'))
        .map(describeResult);
    expect(verbosity(failed)).toEqual([]);
    expect(verbosity(passed), 'one log_error_verbosity configuration, terse').toHaveLength(1);
  });
});

describe('infra: high availability differs by environment (046 D4, Q7, Q53, task 5.2)', () => {
  it('TAYZU_DB_005 is a policy registered under infra/__fixtures__/checkov', () => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id TAYZU_DB_005 in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain('TAYZU_DB_005');
  });

  it('every environment has a declared high availability, production on and sandbox off', () => {
    expect([...environmentNames].sort()).toEqual(
      Object.keys(HIGH_AVAILABILITY_BY_ENVIRONMENT).sort(),
    );
  });

  it.each(environmentNames)(
    '%s: zero failed TAYZU_DB_005 checks with the environment variables file',
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).real, 'TAYZU_DB_005');
      expect(outcome.failed.map(describeResult), 'resources failing TAYZU_DB_005').toEqual([]);
      expect(
        ofType(outcome.passed, SERVER).map(describeResult),
        `TAYZU_DB_005 passed no ${SERVER}: it ran vacuously`,
      ).not.toEqual([]);
    },
  );

  it.each(environmentNames.filter((environment) => expectedHighAvailability(environment)))(
    '%s: the server has high availability, declared as same-zone',
    (environment) => {
      const reading = readHighAvailability(envRuns(environment).probes);
      expect(reading.evaluated, `the probes evaluated no ${SERVER}`).not.toEqual([]);
      expect(
        reading.withHighAvailability,
        `servers without same-zone HA in ${environment}`,
      ).toEqual(reading.evaluated);
      expect(reading.withoutHighAvailability).toEqual([]);
    },
  );

  it.each(environmentNames.filter((environment) => !expectedHighAvailability(environment)))(
    '%s: the server has no high availability',
    (environment) => {
      const reading = readHighAvailability(envRuns(environment).probes);
      expect(reading.evaluated, `the probes evaluated no ${SERVER}`).not.toEqual([]);
      expect(reading.withoutHighAvailability, `servers with HA in ${environment}`).toEqual(
        reading.evaluated,
      );
      expect(reading.withHighAvailability).toEqual([]);
    },
  );

  it.each(environmentNames)(
    `%s: high availability follows ${HA_VARIABLE} (the run with it flipped flips the server)`,
    (environment) => {
      const flipped = !expectedHighAvailability(environment);
      const reading = readHighAvailability(envRuns(environment).flippedProbes);
      expect(reading.evaluated, `the probes evaluated no ${SERVER}`).not.toEqual([]);
      if (flipped) {
        expect(
          reading.withHighAvailability,
          `servers without same-zone HA when ${HA_VARIABLE} is true`,
        ).toEqual(reading.evaluated);
        expect(reading.withoutHighAvailability).toEqual([]);
      } else {
        expect(
          reading.withoutHighAvailability,
          `servers with HA when ${HA_VARIABLE} is false (a literal block, or a default)`,
        ).toEqual(reading.evaluated);
        expect(reading.withHighAvailability).toEqual([]);
      }
    },
  );
});

interface SelfTestCase {
  readonly resource: string;
  readonly why: string;
}

/** Each policy's fixture: the resources it must pass and the ones it must fail. */
const SELF_TESTS: Record<
  DatabasePolicyId,
  { readonly passes: readonly SelfTestCase[]; readonly fails: readonly SelfTestCase[] }
> = {
  TAYZU_DB_001: {
    passes: [
      {
        resource: 'azurerm_postgresql_flexible_server.private',
        why: 'major 18, a literal GP SKU, the delegated database subnet, a declared zone, no public access',
      },
      {
        resource: 'module.database.azurerm_postgresql_flexible_server.this',
        why: "the same in a module, the GP SKU from the root variable, the subnet and the zone through the network module's outputs",
      },
    ],
    fails: [
      {
        resource: 'azurerm_postgresql_flexible_server.burstable',
        why: 'a Burstable SKU (B_Standard_B1ms)',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.memory_optimized',
        why: 'a Memory Optimized SKU (MO_Standard_E2ds_v5)',
      },
      { resource: 'azurerm_postgresql_flexible_server.major_17', why: 'major 17' },
      {
        resource: 'azurerm_postgresql_flexible_server.version_unset',
        why: "the major left to the provider's default",
      },
      {
        resource: 'azurerm_postgresql_flexible_server.public',
        why: 'public access: no subnet, no zone',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.literal_subnet',
        why: 'a literal subnet id',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.other_subnet',
        why: 'the private-endpoint subnet',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.no_dns_zone',
        why: 'no private DNS zone',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.literal_dns_zone',
        why: 'a literal private DNS zone id',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.other_dns_zone',
        why: "a storage account's id as the zone",
      },
      {
        resource: 'azurerm_postgresql_flexible_server.public_access_enabled',
        why: 'public network access on',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.public_access_unset',
        why: "public network access left to the provider's default",
      },
    ],
  },
  TAYZU_DB_002: {
    passes: [
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.secure_transport',
        why: 'require_secure_transport on',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.extensions',
        why: 'azure.extensions PG_TRGM',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.extensions_lower_case',
        why: 'azure.extensions pg_trgm',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.unrelated',
        why: 'a configuration of another name',
      },
    ],
    fails: [
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.secure_transport_off',
        why: 'require_secure_transport off',
      },
      {
        resource:
          'azurerm_postgresql_flexible_server_configuration.secure_transport_literal_server',
        why: 'a server the IaC does not declare',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.extensions_without_trgm',
        why: 'azure.extensions without pg_trgm',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.extensions_extra',
        why: 'azure.extensions with a second extension',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.extensions_empty',
        why: 'azure.extensions empty',
      },
    ],
  },
  TAYZU_DB_003: {
    passes: [
      {
        resource: 'azurerm_postgresql_flexible_server.seven_days',
        why: '7 days, geo-redundant backup off',
      },
    ],
    fails: [
      { resource: 'azurerm_postgresql_flexible_server.thirty_five_days', why: '35 days' },
      {
        resource: 'azurerm_postgresql_flexible_server.retention_unset',
        why: "the retention left to Azure's default",
      },
      {
        resource: 'azurerm_postgresql_flexible_server.geo_redundant',
        why: 'geo-redundant backup on',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.geo_redundant_unset',
        why: "geo-redundant backup left to the provider's default",
      },
    ],
  },
  TAYZU_DB_004: {
    passes: [
      {
        resource: 'azurerm_postgresql_flexible_server.entra_group',
        why: 'both methods on, a group as Entra administrator',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_active_directory_administrator.group',
        why: 'a group',
      },
      {
        resource: 'module.database.azurerm_postgresql_flexible_server.this',
        why: 'the server and its group administrator in one module',
      },
      {
        resource:
          'module.database.azurerm_postgresql_flexible_server_active_directory_administrator.this',
        why: 'a group in a module',
      },
    ],
    fails: [
      {
        resource: 'azurerm_postgresql_flexible_server.no_admin',
        why: 'no Entra administrator',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.user_admin',
        why: 'a user as Entra administrator',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_active_directory_administrator.user',
        why: 'a user',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.group_and_service_principal',
        why: 'a service principal beside the group',
      },
      {
        resource:
          'azurerm_postgresql_flexible_server_active_directory_administrator.service_principal',
        why: 'a service principal',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.entra_off',
        why: 'Entra authentication off',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.password_off',
        why: 'password authentication off',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.authentication_unset',
        why: 'no authentication block',
      },
    ],
  },
  TAYZU_DB_005: {
    passes: [
      {
        resource: 'azurerm_postgresql_flexible_server.dynamic_same_zone',
        why: 'same-zone behind the variable',
      },
      {
        resource: 'module.database.azurerm_postgresql_flexible_server.this',
        why: 'same-zone behind the variable, in a module',
      },
      { resource: 'azurerm_postgresql_flexible_server.none', why: 'no HA' },
      {
        resource: 'azurerm_postgresql_flexible_server.static_same_zone',
        why: 'a static same-zone block',
      },
    ],
    fails: [
      {
        resource: 'azurerm_postgresql_flexible_server.static_zone_redundant',
        why: 'a static zone-redundant block',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.dynamic_zone_redundant',
        why: 'zone-redundant behind the variable',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.dynamic_mode_not_literal',
        why: 'a mode that is not a literal',
      },
    ],
  },
  TAYZU_DB_006: {
    passes: [
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.log_connections',
        why: 'log_connections on',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.log_disconnections',
        why: 'log_disconnections on',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.unrelated',
        why: 'a configuration of another name',
      },
    ],
    fails: [
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.log_connections_off',
        why: 'log_connections off',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.log_disconnections_off',
        why: 'log_disconnections off',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.log_connections_literal_server',
        why: 'a server the IaC does not declare',
      },
    ],
  },
  TAYZU_DB_007: {
    passes: [
      {
        resource: 'azurerm_postgresql_flexible_server.write_only_variable',
        why: 'write-only from an ephemeral variable, with a version',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.write_only_ephemeral',
        why: 'write-only from an ephemeral resource, with a version',
      },
      {
        resource: 'module.database.azurerm_postgresql_flexible_server.this',
        why: 'write-only from a module input fed by the root variable',
      },
    ],
    fails: [
      {
        resource: 'azurerm_postgresql_flexible_server.stored_password',
        why: 'the stored administrator_password',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.placeholder_ignored',
        why: "D2's placeholder under ignore_changes (task 1.2 found the write-only argument)",
      },
      {
        resource: 'azurerm_postgresql_flexible_server.both_arguments',
        why: 'both the stored and the write-only arguments',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.no_version',
        why: 'write-only with no version',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.literal_write_only',
        why: 'write-only from a literal',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.data_source_write_only',
        why: 'write-only from a data source, stored in the state',
      },
      {
        resource: 'azurerm_postgresql_flexible_server.no_password',
        why: 'no administrator password',
      },
    ],
  },
  TAYZU_DB_008: {
    passes: [
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.terse',
        why: 'terse',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.unrelated',
        why: 'a configuration of another name',
      },
    ],
    fails: [
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.no_value',
        why: 'no value',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.default',
        why: 'default',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.verbose',
        why: 'verbose',
      },
      {
        resource: 'azurerm_postgresql_flexible_server_configuration.literal_server',
        why: 'a server the IaC does not declare',
      },
    ],
  },
};

const selfTestPasses = DATABASE_POLICY_IDS.flatMap((policy) =>
  SELF_TESTS[policy].passes.map((testCase) => ({ policy, ...testCase })),
);
const selfTestFails = DATABASE_POLICY_IDS.flatMap((policy) =>
  SELF_TESTS[policy].fails.map((testCase) => ({ policy, ...testCase })),
);

describe('infra: the database policies are not vacuous (self-tests over __fixtures__/checkov-db-00*)', () => {
  it.each(selfTestPasses)('$policy passes $resource: $why', ({ policy, resource }) => {
    const outcome = fixture(policy);
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(selfTestFails)('$policy fails $resource: $why', ({ policy, resource }) => {
    const outcome = fixture(policy);
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });

  it('TAYZU_DB_002 and TAYZU_DB_006 recognize the fixture configurations by their literal names', () => {
    const named = (policy: DatabasePolicyId, name: string): string[] =>
      resources(
        [...fixture(policy).passed, ...fixture(policy).failed].filter((result) =>
          isNamed(result, name),
        ),
      );
    expect(named('TAYZU_DB_002', 'require_secure_transport')).toEqual([
      'azurerm_postgresql_flexible_server_configuration.secure_transport',
      'azurerm_postgresql_flexible_server_configuration.secure_transport_literal_server',
      'azurerm_postgresql_flexible_server_configuration.secure_transport_off',
    ]);
    expect(named('TAYZU_DB_006', 'log_disconnections')).toEqual([
      'azurerm_postgresql_flexible_server_configuration.log_disconnections',
      'azurerm_postgresql_flexible_server_configuration.log_disconnections_off',
    ]);
    // `azure.extensions` is matched literally, not as a regular expression.
    expect(named('TAYZU_DB_002', 'azureXextensions')).toEqual([]);
  });

  it.each([
    {
      resource: 'azurerm_postgresql_flexible_server_active_directory_administrator.group',
      why: 'the object id from the root variable',
    },
    {
      resource:
        'module.database.azurerm_postgresql_flexible_server_active_directory_administrator.this',
      why: 'the object id from the root variable through a module',
    },
  ])('the sentinel run passes $resource: $why', ({ resource }) => {
    const outcome = sentinelFixture();
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it('the sentinel run fails an Entra administrator with a literal object id', () => {
    const resource =
      'azurerm_postgresql_flexible_server_active_directory_administrator.literal_group';
    const outcome = sentinelFixture();
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });

  it('TAYZU_DB_004 alone passes a literal object id, which only the sentinel run fails', () => {
    // A value check cannot see "from a variable", which is why the sentinel run exists.
    expect(resources(fixture('TAYZU_DB_004').passed)).toContain(
      'azurerm_postgresql_flexible_server_active_directory_administrator.literal_group',
    );
  });

  it('the probes read same-zone HA behind the variable as on when the variable is on', () => {
    const reading = probeFixture('on');
    expect(reading.withHighAvailability).toEqual(
      expect.arrayContaining([
        'azurerm_postgresql_flexible_server.dynamic_same_zone',
        'module.database.azurerm_postgresql_flexible_server.this',
      ]),
    );
    expect(reading.withoutHighAvailability).not.toContain(
      'azurerm_postgresql_flexible_server.dynamic_same_zone',
    );
    expect(reading.withoutHighAvailability).not.toContain(
      'module.database.azurerm_postgresql_flexible_server.this',
    );
  });

  it('the probes read same-zone HA behind the variable as off when the variable is off', () => {
    const reading = probeFixture('off');
    expect(reading.withoutHighAvailability).toEqual(
      expect.arrayContaining([
        'azurerm_postgresql_flexible_server.dynamic_same_zone',
        'module.database.azurerm_postgresql_flexible_server.this',
      ]),
    );
    expect(reading.withHighAvailability).not.toContain(
      'azurerm_postgresql_flexible_server.dynamic_same_zone',
    );
    expect(reading.withHighAvailability).not.toContain(
      'module.database.azurerm_postgresql_flexible_server.this',
    );
  });

  it.each(['on', 'off'] as const)(
    'with the variable %s, the probes read a server with no block as without HA',
    (which) => {
      const reading = probeFixture(which);
      expect(reading.withoutHighAvailability).toContain('azurerm_postgresql_flexible_server.none');
      expect(reading.withHighAvailability).not.toContain('azurerm_postgresql_flexible_server.none');
    },
  );

  it.each(['on', 'off'] as const)(
    'with the variable %s, the probes read a literal same-zone block as HA (only the flipped run catches it)',
    (which) => {
      const reading = probeFixture(which);
      for (const resource of [
        'azurerm_postgresql_flexible_server.static_same_zone',
        'azurerm_postgresql_flexible_server.dynamic_always',
      ]) {
        expect(reading.withHighAvailability).toContain(resource);
        expect(reading.withoutHighAvailability).not.toContain(resource);
      }
    },
  );

  it.each(['on', 'off'] as const)(
    'with the variable %s, the HA probe never passes a zone-redundant server',
    (which) => {
      const reading = probeFixture(which);
      expect(reading.withHighAvailability).not.toContain(
        'azurerm_postgresql_flexible_server.static_zone_redundant',
      );
      expect(reading.withHighAvailability).not.toContain(
        'azurerm_postgresql_flexible_server.dynamic_zone_redundant',
      );
    },
  );
});
