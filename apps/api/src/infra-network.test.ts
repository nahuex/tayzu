/**
 * `046` task 4.3 (design D1, D2; Resolved decisions Q3, Q22 and Q53): one region per
 * environment, Checkov policy `TAYZU_NET_006`. Scenario "Both environments validate from
 * the same root" (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** CI validates the root and runs the static checks with each environment's
 *   variables file, with no Azure credentials
 * - **THEN** both pass, and every resource that has a location takes it from the
 *   environment's region variable
 *
 * Its requirement: "Every resource of an environment MUST be in the one region its
 * variables name." The data half (each variables file names exactly one allowed region)
 * is `infra-environments.test.ts`; this file is the resource half.
 *
 * ## Contract (red phase: `infra/main.tf` is empty and the policy does not exist)
 *
 * - D2: "Checkov policy tests: one Vitest file per invariant family (for example
 *   `apps/api/src/infra-network.test.ts`) runs the pinned Checkov over `infra/` with
 *   `--external-checks-dir infra/__fixtures__/checkov` and each environment's
 *   `--var-file`, through a shared helper under `apps/api/src/__fixtures__/`, and asserts
 *   zero failed checks for its policy ids." The helper is `__fixtures__/checkov-runner.ts`.
 * - D2: "The custom policies are YAML attribute or connection-graph checks with ids
 *   `TAYZU_<AREA>_<NNN>`". `TAYZU_NET_006` is declared under `infra/__fixtures__/checkov`.
 * - Not vacuous: with each environment's variables file, `TAYZU_NET_006` evaluates at least
 *   one resource that has a `location` argument, and has at least one passed result.
 *   (Checkov silently ignores an unknown `--check` id, and passes everything over an empty
 *   root.)
 * - Zero failed `TAYZU_NET_006` checks with each environment's variables file.
 * - "Takes it from the environment's region variable": a resource whose location is a
 *   literal equal to the allowed region would pass a value check with the real file. So
 *   each environment is also scanned with a copy of its variables file whose `region` is a
 *   value no environment may have (`SENTINEL_REGION`). A resource that follows the
 *   variable then fails the policy; any resource that has a location and still passes does
 *   not take its location from `var.region`.
 * - Resources inside modules (D1's layout: the root calls `infra/modules/<name>`): Checkov
 *   resolves module inputs, so `module "network" { location = var.region }` with
 *   `location = var.location` inside the module evaluates to the environment's region, and
 *   follows the sentinel too. That is what "takes it from the root's region variable"
 *   means here: the evaluated location changes when, and only when, the root's `region`
 *   changes. A module with a literal location, or a `location` input whose default the
 *   root does not override, fails one of the two runs.
 * - A resource with no `location` argument is outside the policy's scope (the scenario
 *   says "every resource that has a location"): the policy never fails it. Whether the
 *   policy reports it as passed, or not at all, is left open.
 * - Self-test over `__fixtures__/checkov-net-006/` (never part of `infra/`): the policy
 *   fails a literal `location = "westeurope"` in the root and in a module, passes
 *   `location = var.region` and a module resource fed `var.region` through an input, never
 *   fails a resource without a location, and the sentinel run flags a literal
 *   `"northeurope"`. A nested `private_link.location` is a location too (046 task 4.5's
 *   Front Door origin has no top-level one): a literal `"westeurope"` there fails, and
 *   `var.region` there passes and follows the sentinel.
 * - The pinned Checkov cannot run: the test fails with the runner's message, never skips
 *   (D2: "A test fails with an explicit message, never a skip").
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

const POLICY = 'TAYZU_NET_006';

/** A region no environment may have (D1, Q53: `northeurope` only). */
const SENTINEL_REGION = 'tayzu-sentinel-not-a-region';

const FIXTURE_DIR = fileURLToPath(new URL('./__fixtures__/checkov-net-006/', import.meta.url));
const FIXTURE_VAR_FILE = join(FIXTURE_DIR, 'region.tfvars.json');

/** Each Checkov container takes about 10 s to start; the runs go in parallel. */
const CHECKOV_TIMEOUT_MS = 300_000;

const ENVIRONMENTS = environmentVarFiles();

function unsafeKey(): never {
  throw new Error('a variables file holds an unsafe key (__proto__, constructor or prototype)');
}

/** A copy of a variables file with `region` replaced, written under `dir`. */
function writeSentinelVarFile(source: string, dir: string): string {
  const copy = safeCopy(JSON.parse(readFileSync(source, 'utf8')) as unknown, unsafeKey);
  if (!isRecord(copy)) throw new Error(`${source} is not a JSON object`);
  if (typeof copy.region !== 'string') throw new Error(`${source} has no string region`);
  const target = join(dir, basename(source).replace(/\.tfvars\.json$/, '.sentinel.tfvars.json'));
  writeFileSync(target, JSON.stringify({ ...copy, region: SENTINEL_REGION }));
  return target;
}

/** The resource has a `location` argument (its header line excluded). */
function hasLocation(result: CheckovResult): boolean {
  const body = result.code.split('\n').slice(1).join('\n');
  return /^\s*location\s*=/m.test(body);
}

function withLocation(outcome: CheckovPolicyOutcome): CheckovResult[] {
  return [...outcome.passed, ...outcome.failed].filter(hasLocation);
}

/**
 * The resources that have a location and still pass with a region no environment may
 * have: their location does not come from the root's region variable.
 */
function notFollowingRegion(sentinel: CheckovPolicyOutcome): string[] {
  return sentinel.passed.filter(hasLocation).map(describeResult).sort();
}

function resources(results: readonly CheckovResult[]): string[] {
  return results.map((result) => result.resource).sort();
}

interface EnvironmentRuns {
  readonly real: CheckovReport;
  readonly sentinel: CheckovReport;
}

let scratch = '';
const runs = new Map<string, EnvironmentRuns>();
let fixtureReal: CheckovReport | undefined;
let fixtureSentinel: CheckovReport | undefined;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'tayzu-checkov-net-006-'));
  const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
    const [real, sentinel] = await Promise.all([
      runCheckov({ checks: [POLICY], varFile: path }),
      runCheckov({ checks: [POLICY], varFile: writeSentinelVarFile(path, scratch) }),
    ]);
    runs.set(environment, { real, sentinel });
  });
  const fixtureRuns = (async () => {
    [fixtureReal, fixtureSentinel] = await Promise.all([
      runCheckov({ checks: [POLICY], varFile: FIXTURE_VAR_FILE, directory: FIXTURE_DIR }),
      runCheckov({
        checks: [POLICY],
        varFile: writeSentinelVarFile(FIXTURE_VAR_FILE, scratch),
        directory: FIXTURE_DIR,
      }),
    ]);
  })();
  await Promise.all([...environmentRuns, fixtureRuns]);
}, CHECKOV_TIMEOUT_MS);

afterAll(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
});

function envRuns(environment: string): EnvironmentRuns {
  const found = runs.get(environment);
  if (found === undefined) throw new Error(`no Checkov run for ${environment}`);
  return found;
}

function fixture(which: 'real' | 'sentinel'): CheckovPolicyOutcome {
  const report = which === 'real' ? fixtureReal : fixtureSentinel;
  if (report === undefined) throw new Error(`no Checkov run of the fixture (${which})`);
  return outcomeOf(report, POLICY);
}

const environmentNames = ENVIRONMENTS.map(({ environment }) => environment);

describe('infra: both environments validate from the same root (046 D1, TAYZU_NET_006)', () => {
  it('TAYZU_NET_006 is a policy registered under infra/__fixtures__/checkov', () => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${POLICY} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(POLICY);
  });

  it.each(environmentNames)(
    '%s: TAYZU_NET_006 evaluates at least one resource that has a location',
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).real, POLICY);
      expect(
        withLocation(outcome).length,
        `${POLICY} evaluated no resource with a location (not registered, or the root declares none)`,
      ).toBeGreaterThan(0);
    },
  );

  it.each(environmentNames)(
    '%s: zero failed TAYZU_NET_006 checks with the environment variables file',
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).real, POLICY);
      expect(outcome.failed.map(describeResult), 'resources failing TAYZU_NET_006').toEqual([]);
      expect(
        withLocation(outcome).length,
        `${POLICY} passed nothing: it ran vacuously`,
      ).toBeGreaterThan(0);
    },
  );

  it.each(environmentNames)(
    '%s: every resource that has a location takes it from the region variable',
    (environment) => {
      const sentinel = outcomeOf(envRuns(environment).sentinel, POLICY);
      expect(
        withLocation(sentinel).length,
        `${POLICY} evaluated no resource with a location in the region-variable run`,
      ).toBeGreaterThan(0);
      expect(
        notFollowingRegion(sentinel),
        `resources whose location does not follow var.region (they pass with region = ${SENTINEL_REGION})`,
      ).toEqual([]);
    },
  );
});

describe('infra: TAYZU_NET_006 is not vacuous (self-test over __fixtures__/checkov-net-006)', () => {
  it('fails a root resource with a literal location = "westeurope"', () => {
    expect(resources(fixture('real').failed)).toContain('azurerm_resource_group.literal_other');
  });

  it('fails a module resource with a literal location = "westeurope"', () => {
    expect(resources(fixture('real').failed)).toContain(
      'module.regional.azurerm_virtual_network.literal_other',
    );
  });

  it('passes a root resource with location = var.region', () => {
    const outcome = fixture('real');
    expect(resources(outcome.passed)).toContain('azurerm_resource_group.from_region');
    expect(resources(outcome.failed)).not.toContain('azurerm_resource_group.from_region');
  });

  it('passes a module resource whose location is the input the root sets to var.region', () => {
    const outcome = fixture('real');
    expect(resources(outcome.passed)).toContain(
      'module.regional.azurerm_virtual_network.from_input',
    );
    expect(resources(outcome.failed)).not.toContain(
      'module.regional.azurerm_virtual_network.from_input',
    );
  });

  it('fails a nested private_link block with a literal location = "westeurope"', () => {
    const outcome = fixture('real');
    expect(resources(outcome.failed)).toContain(
      'azurerm_cdn_frontdoor_origin.private_link_literal_other',
    );
    expect(resources(outcome.passed)).not.toContain(
      'azurerm_cdn_frontdoor_origin.private_link_literal_other',
    );
  });

  it('passes a nested private_link block with location = var.region, and fails it when the region variable is not an allowed region', () => {
    const real = fixture('real');
    expect(resources(real.passed)).toContain(
      'azurerm_cdn_frontdoor_origin.private_link_from_region',
    );
    expect(resources(real.failed)).not.toContain(
      'azurerm_cdn_frontdoor_origin.private_link_from_region',
    );
    const sentinel = fixture('sentinel');
    expect(resources(sentinel.failed)).toContain(
      'azurerm_cdn_frontdoor_origin.private_link_from_region',
    );
    expect(resources(sentinel.passed)).not.toContain(
      'azurerm_cdn_frontdoor_origin.private_link_from_region',
    );
  });

  it('never fails a resource that has no location', () => {
    const outcome = fixture('real');
    expect(
      withLocation(outcome).length,
      `${POLICY} evaluated nothing in the fixture`,
    ).toBeGreaterThan(0);
    expect(resources(outcome.failed)).not.toContain('azurerm_subnet.no_location');
  });

  it('fails the resources that use var.region when the region variable is not an allowed region', () => {
    const failed = resources(fixture('sentinel').failed);
    expect(failed).toContain('azurerm_resource_group.from_region');
    expect(failed).toContain('module.regional.azurerm_virtual_network.from_input');
  });

  it('the region-variable run flags a literal location equal to the allowed region', () => {
    const flagged = notFollowingRegion(fixture('sentinel'));
    expect(flagged.some((line) => line.startsWith('azurerm_resource_group.literal_allowed '))).toBe(
      true,
    );
    expect(flagged.some((line) => line.startsWith('azurerm_resource_group.from_region '))).toBe(
      false,
    );
    expect(
      flagged.some((line) =>
        line.startsWith('module.regional.azurerm_virtual_network.from_input '),
      ),
    ).toBe(false);
  });
});

describe('checkov-runner: the pinned Checkov cannot run, so the test fails (046 D2)', () => {
  it('rejects an empty policy list, which would run every check', async () => {
    await expect(runCheckov({ checks: [], varFile: FIXTURE_VAR_FILE })).rejects.toThrow(
      /no policy id requested/,
    );
  });

  it('fails with an explicit message when docker is not on the PATH', async () => {
    const path = process.env.PATH;
    process.env.PATH = scratch;
    try {
      await expect(
        runCheckov({ checks: [POLICY], varFile: FIXTURE_VAR_FILE, directory: FIXTURE_DIR }),
      ).rejects.toThrow(/docker is not installed/);
    } finally {
      process.env.PATH = path;
    }
  });
});

/**
 * `046` task 4.4 (design D3, D4, D6 and D17; N8, N11, N12; Resolved decisions Q25, Q67):
 * the network and the internal application environment. Scenario "The application
 * environment has no public endpoint" (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** an environment's IaC is statically checked
 * - **THEN** the Container Apps environment is internal, its only inbound path is Front
 *   Door's Private Link origin, only the API and the collector accept traffic from the
 *   environment's network, and the collector accepts it only from the application subnet
 *   and the operator path
 *
 * ## Contract (red phase: the root has no network resource yet)
 *
 * - Task 4.4's policies, YAML under `infra/__fixtures__/checkov` (D2), each with its rule
 *   and the design line in its header:
 *   - `TAYZU_NET_002`: the VNET `10.20.0.0/16` has the Container Apps infrastructure subnet,
 *     the subnet delegated to PostgreSQL Flexible Server, the private-endpoint subnet and
 *     Cloud Shell's container subnet, each with exactly its Q70 prefix (D4, D17, Q70);
 *   - `TAYZU_NET_003`: the Container Apps environment is internal, in the VNET, with public
 *     network access disabled and a Consumption workload profile (D3, N8);
 *   - `TAYZU_NET_004`: only `tayzu-api` and `tayzu-otel-collector` have
 *     `external_enabled = true`, and the collector's IP security restrictions admit only the
 *     two subnets (D3, D6, Q67);
 *   - `TAYZU_NET_007`: the database and private-endpoint subnets have NSGs that admit only
 *     the two subnets, the database NSG also its own subnet for same-zone HA, and each
 *     denies the rest (D4, N11, D17, Q70);
 *   - `TAYZU_NET_008`: peer-to-peer encryption on in the environment (D6, N12, Q71).
 * - The address plan is Q70's, the same in both environments: VNET `10.20.0.0/16`,
 *   Container Apps `10.20.0.0/23` ("the application subnet"), database `10.20.2.0/24`,
 *   private endpoints `10.20.3.0/24`, Cloud Shell `10.20.4.0/24` ("the operator path",
 *   D17), as literal prefixes of inline subnet blocks. `TAYZU_NET_002` ties each prefix to
 *   its subnet; `TAYZU_NET_004` and `TAYZU_NET_007` admit only the application subnet and
 *   the operator path, and the database NSG also `10.20.2.0/24`. The database NSG is the
 *   one whose `name` contains `database`: a check on an NSG cannot see which subnet it is
 *   attached to, and every other NSG gets the stricter rule set.
 * - Zero failed checks for each of the five policies with each environment's variables
 *   file.
 * - Not vacuous: with each environment's variables file, each policy passes at least one
 *   resource of the type it is about (Checkov ignores an unknown `--check` id, and reports
 *   nothing for a resource it cannot evaluate). `TAYZU_NET_004` also evaluates the
 *   collector app itself, named by a literal `tayzu-otel-collector` (D2: "invariant-bearing
 *   arguments are literals or plain variables"), so its restriction is never vacuous.
 * - "Its only inbound path is Front Door's Private Link origin" is the edge's half (task
 *   4.5, `infra-edge.test.ts`); here, the environment has no public access at all.
 * - Self-tests over `__fixtures__/checkov-net-00{2,3,4,7,8}/` (never part of `infra/`):
 *   each policy fails each bad resource and passes each good one.
 */

const NETWORK_POLICIES = [
  {
    id: 'TAYZU_NET_002',
    about: 'the VNET and its four subnets',
    types: ['azurerm_virtual_network'],
  },
  {
    id: 'TAYZU_NET_003',
    about: 'an internal environment with a workload profile',
    types: ['azurerm_container_app_environment'],
  },
  {
    id: 'TAYZU_NET_004',
    about: 'the ingresses reachable from the VNET',
    types: ['azurerm_container_app'],
  },
  {
    id: 'TAYZU_NET_007',
    about: 'the database and private-endpoint NSGs',
    types: ['azurerm_virtual_network', 'azurerm_network_security_group'],
  },
  {
    id: 'TAYZU_NET_008',
    about: 'peer-to-peer encryption',
    types: ['azurerm_container_app_environment'],
  },
] as const;

type NetworkPolicyId = (typeof NETWORK_POLICIES)[number]['id'];

const NETWORK_POLICY_IDS: readonly NetworkPolicyId[] = NETWORK_POLICIES.map(({ id }) => id);

/** The collector app's name (TAYZU_NET_004; the `tayzu-<workload>` names of D6). */
const COLLECTOR_APP_NAME = 'tayzu-otel-collector';

/**
 * The resource type of a Checkov address: the segment before the resource name, for
 * example `azurerm_subnet` in `module.network.azurerm_subnet.database[0]`.
 */
function resourceType(address: string): string {
  const match = /([a-z0-9_]+)\.[^.[]+(?:\[[^\]]*\])?$/.exec(address);
  return match?.[1] ?? '';
}

function ofType(results: readonly CheckovResult[], type: string): CheckovResult[] {
  return results.filter((result) => resourceType(result.resource) === type);
}

/** The resource sets its `name` to the literal `name` (its header line excluded). */
function isNamed(result: CheckovResult, name: string): boolean {
  const body = result.code.split('\n').slice(1).join('\n');
  return new RegExp(`^\\s*name\\s*=\\s*"${name}"\\s*$`, 'm').test(body);
}

function fixtureDir(policy: NetworkPolicyId): string {
  const suffix = policy.slice(-3);
  return fileURLToPath(new URL(`./__fixtures__/checkov-net-${suffix}/`, import.meta.url));
}

const networkRuns = new Map<string, CheckovReport>();
const networkFixtureRuns = new Map<NetworkPolicyId, CheckovReport>();

function networkRun(environment: string): CheckovReport {
  const found = networkRuns.get(environment);
  if (found === undefined)
    throw new Error(`no Checkov run of the network policies for ${environment}`);
  return found;
}

function networkFixture(policy: NetworkPolicyId): CheckovPolicyOutcome {
  const report = networkFixtureRuns.get(policy);
  if (report === undefined) throw new Error(`no Checkov run of the ${policy} fixture`);
  return outcomeOf(report, policy);
}

const environmentPolicyPairs = environmentNames.flatMap((environment) =>
  NETWORK_POLICIES.map((policy) => ({ environment, ...policy })),
);

describe('infra: the application environment has no public endpoint (046 D3, D4, D6, D17)', () => {
  beforeAll(async () => {
    const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
      networkRuns.set(environment, await runCheckov({ checks: NETWORK_POLICY_IDS, varFile: path }));
    });
    const fixtureRuns = NETWORK_POLICY_IDS.map(async (policy) => {
      const directory = fixtureDir(policy);
      networkFixtureRuns.set(
        policy,
        await runCheckov({
          checks: [policy],
          varFile: join(directory, 'fixture.tfvars.json'),
          directory,
        }),
      );
    });
    await Promise.all([...environmentRuns, ...fixtureRuns]);
  }, CHECKOV_TIMEOUT_MS);

  it.each(NETWORK_POLICY_IDS)(
    '%s is a policy registered under infra/__fixtures__/checkov',
    (id) => {
      expect(
        [...registeredPolicyIds()],
        `no policy with id ${id} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
      ).toContain(id);
    },
  );

  it.each(environmentPolicyPairs)(
    '$environment: zero failed $id checks ($about) with the environment variables file',
    ({ environment, id }) => {
      const outcome = outcomeOf(networkRun(environment), id);
      expect(outcome.failed.map(describeResult), `resources failing ${id}`).toEqual([]);
    },
  );

  it.each(environmentPolicyPairs)(
    '$environment: $id evaluates at least one resource of each type it is about ($about)',
    ({ environment, id, types }) => {
      const outcome = outcomeOf(networkRun(environment), id);
      for (const type of types) {
        expect(
          ofType(outcome.passed, type).map(describeResult),
          `${id} passed no ${type}: it ran vacuously (not registered, or the root declares none)`,
        ).not.toEqual([]);
      }
    },
  );

  it.each(environmentNames)(
    '%s: TAYZU_NET_004 evaluates the collector app, so its IP restrictions are checked',
    (environment) => {
      const outcome = outcomeOf(networkRun(environment), 'TAYZU_NET_004');
      const collectors = [...outcome.passed, ...outcome.failed].filter(
        (result) =>
          resourceType(result.resource) === 'azurerm_container_app' &&
          isNamed(result, COLLECTOR_APP_NAME),
      );
      expect(
        collectors.map(describeResult),
        `TAYZU_NET_004 evaluated no azurerm_container_app named "${COLLECTOR_APP_NAME}"`,
      ).not.toEqual([]);
    },
  );
});

interface SelfTestCase {
  readonly resource: string;
  readonly why: string;
}

/** Each policy's fixture: the resources it must pass and the ones it must fail. */
const SELF_TESTS: Record<
  NetworkPolicyId,
  { readonly passes: readonly SelfTestCase[]; readonly fails: readonly SelfTestCase[] }
> = {
  TAYZU_NET_002: {
    passes: [
      { resource: 'azurerm_virtual_network.complete', why: 'the four subnets, block syntax' },
      {
        resource: 'azurerm_virtual_network.complete_attribute_syntax',
        why: 'the four subnets, attribute syntax, NetworkSecurityGroupEnabled',
      },
    ],
    fails: [
      {
        resource: 'azurerm_virtual_network.no_database',
        why: 'a VNET missing the delegated database subnet',
      },
      {
        resource: 'azurerm_virtual_network.no_infrastructure',
        why: 'no subnet delegated to Microsoft.App/environments',
      },
      {
        resource: 'azurerm_virtual_network.infrastructure_other_prefix',
        why: 'the infrastructure subnet is not 10.20.0.0/23',
      },
      {
        resource: 'azurerm_virtual_network.infrastructure_extra_prefix',
        why: 'the infrastructure subnet has a second prefix',
      },
      {
        resource: 'azurerm_virtual_network.private_endpoint_policies_off',
        why: 'the private-endpoint subnet has network policies off',
      },
      {
        resource: 'azurerm_virtual_network.no_operator',
        why: 'no Cloud Shell container subnet (the operator path)',
      },
      {
        resource: 'azurerm_virtual_network.operator_other_prefix',
        why: 'the Cloud Shell container subnet is not 10.20.4.0/24',
      },
      {
        resource: 'azurerm_virtual_network.database_other_prefix',
        why: 'the database subnet is not 10.20.2.0/24',
      },
      {
        resource: 'azurerm_virtual_network.database_extra_prefix',
        why: 'the database subnet has a second prefix',
      },
      {
        resource: 'azurerm_virtual_network.private_endpoints_other_prefix',
        why: 'the private-endpoint subnet is not 10.20.3.0/24',
      },
      {
        resource: 'azurerm_virtual_network.private_endpoints_extra_prefix',
        why: 'the private-endpoint subnet has a second prefix',
      },
      {
        resource: 'azurerm_virtual_network.other_address_space',
        why: 'the VNET address space is not 10.20.0.0/16',
      },
      {
        resource: 'azurerm_virtual_network.extra_address_space',
        why: 'the VNET has a second address space',
      },
    ],
  },
  TAYZU_NET_003: {
    passes: [
      {
        resource: 'azurerm_container_app_environment.internal',
        why: 'internal, in the VNET, no public access, a Consumption profile',
      },
      {
        resource: 'azurerm_container_app_environment.internal_two_profiles',
        why: 'the same with a dedicated profile too',
      },
    ],
    fails: [
      { resource: 'azurerm_container_app_environment.public', why: 'a public environment' },
      {
        resource: 'azurerm_container_app_environment.public_access',
        why: 'public network access enabled',
      },
      {
        resource: 'azurerm_container_app_environment.public_access_default',
        why: "public network access left to Azure's default",
      },
      {
        resource: 'azurerm_container_app_environment.no_workload_profile',
        why: 'no workload profile',
      },
      {
        resource: 'azurerm_container_app_environment.no_consumption_profile',
        why: 'no Consumption profile',
      },
      { resource: 'azurerm_container_app_environment.no_subnet', why: 'not in the VNET' },
    ],
  },
  TAYZU_NET_004: {
    passes: [
      { resource: 'azurerm_container_app.api', why: 'the API, reachable from the VNET' },
      {
        resource: 'azurerm_container_app.collector',
        why: 'the collector, restricted to the two subnets',
      },
      {
        resource: 'azurerm_container_app.environment_only',
        why: 'another app with an environment-only ingress',
      },
      { resource: 'azurerm_container_app.no_ingress', why: 'another app with no ingress' },
    ],
    fails: [
      {
        resource: 'azurerm_container_app.third_external',
        why: 'a third app with external_enabled = true',
      },
      {
        resource: 'azurerm_container_app.collector_unrestricted',
        why: 'a collector with no IP restriction',
      },
      {
        resource: 'azurerm_container_app.collector_no_operator',
        why: 'a collector that does not admit the operator path',
      },
      {
        resource: 'azurerm_container_app.collector_extra_range',
        why: 'a collector that admits a third range',
      },
      {
        resource: 'azurerm_container_app.collector_other_range',
        why: 'a collector that admits 0.0.0.0/0',
      },
      {
        resource: 'azurerm_container_app.collector_deny_rules',
        why: 'a collector whose restrictions are Deny rules',
      },
    ],
  },
  TAYZU_NET_007: {
    passes: [
      {
        resource: 'azurerm_virtual_network.with_nsgs',
        why: 'the database and private-endpoint subnets have NSGs',
      },
      {
        resource: 'azurerm_network_security_group.database',
        why: '5432 from the two subnets, then deny the rest',
      },
      {
        resource: 'azurerm_network_security_group.private_endpoints',
        why: '443 from the two subnets as a prefix list, then deny the rest',
      },
      {
        resource: 'azurerm_network_security_group.database_high_availability',
        why: 'the database NSG also admitting its own subnet 10.20.2.0/24 (same-zone HA)',
      },
    ],
    fails: [
      {
        resource: 'azurerm_virtual_network.database_without_nsg',
        why: 'the database subnet has no NSG',
      },
      {
        resource: 'azurerm_virtual_network.private_endpoints_without_nsg',
        why: 'the private-endpoint subnet has no NSG',
      },
      {
        resource: 'azurerm_network_security_group.postgres_from_any',
        why: 'the database NSG admitting 5432 from *',
      },
      {
        resource: 'azurerm_network_security_group.postgres_from_internet',
        why: 'the database NSG admitting 5432 from the internet',
      },
      {
        resource: 'azurerm_network_security_group.postgres_from_virtual_network',
        why: 'the database NSG admitting 5432 from the whole VNET',
      },
      {
        resource: 'azurerm_network_security_group.https_from_extra_range',
        why: 'an NSG admitting 443 from a third range',
      },
      {
        resource: 'azurerm_network_security_group.https_from_application_security_group',
        why: 'an NSG admitting 443 from an application security group',
      },
      {
        resource: 'azurerm_network_security_group.no_deny_all',
        why: 'the database NSG with no explicit deny, so AllowVnetInBound admits the VNET',
      },
      {
        resource: 'azurerm_network_security_group.database_from_private_endpoints',
        why: 'the database NSG admitting the private-endpoint subnet 10.20.3.0/24',
      },
      {
        resource: 'azurerm_network_security_group.private_endpoints_from_database_subnet',
        why: 'the private-endpoint NSG admitting the database subnet 10.20.2.0/24',
      },
      {
        resource: 'azurerm_network_security_group.private_endpoints_from_database_subnet_list',
        why: 'the private-endpoint NSG admitting 10.20.2.0/24 in a prefix list',
      },
    ],
  },
  TAYZU_NET_008: {
    passes: [
      {
        resource: 'azurerm_container_app_environment.encrypted',
        why: 'peer-to-peer encryption on',
      },
    ],
    fails: [
      {
        resource: 'azurerm_container_app_environment.encryption_off',
        why: 'peer-to-peer encryption off',
      },
      {
        resource: 'azurerm_container_app_environment.encryption_unset',
        why: 'peer-to-peer encryption never set',
      },
      {
        resource: 'azurerm_container_app_environment.mutual_tls_only',
        why: "only azurerm's mutual_tls_enabled (peerAuthentication.mtls)",
      },
      {
        resource: 'azurerm_container_app_environment.wrong_type',
        why: 'the update targets another resource type',
      },
    ],
  },
};

const selfTestPasses = NETWORK_POLICY_IDS.flatMap((policy) =>
  SELF_TESTS[policy].passes.map((testCase) => ({ policy, ...testCase })),
);
const selfTestFails = NETWORK_POLICY_IDS.flatMap((policy) =>
  SELF_TESTS[policy].fails.map((testCase) => ({ policy, ...testCase })),
);

describe('infra: the network policies are not vacuous (self-tests over __fixtures__/checkov-net-00*)', () => {
  it.each(selfTestPasses)('$policy passes $resource: $why', ({ policy, resource }) => {
    const outcome = networkFixture(policy);
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(selfTestFails)('$policy fails $resource: $why', ({ policy, resource }) => {
    const outcome = networkFixture(policy);
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });

  it('TAYZU_NET_004 recognizes the fixture collector by its literal name', () => {
    const outcome = networkFixture('TAYZU_NET_004');
    const named = [...outcome.passed, ...outcome.failed]
      .filter((result) => isNamed(result, COLLECTOR_APP_NAME))
      .map((result) => result.resource)
      .sort();
    expect(named).toEqual([
      'azurerm_container_app.collector',
      'azurerm_container_app.collector_deny_rules',
      'azurerm_container_app.collector_extra_range',
      'azurerm_container_app.collector_no_operator',
      'azurerm_container_app.collector_other_range',
      'azurerm_container_app.collector_unrestricted',
    ]);
  });
});
