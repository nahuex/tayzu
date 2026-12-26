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
 * - `050` design D7 and D9 (task 4.6) retire Resolved decision Q89 (046 task 7.3): the ACS
 *   resources are gone, so the policy has no exception. A top-level `location = "global"`
 *   fails on every type, the four former Communication azapi types included, in the root and
 *   in a module, and the region-variable run leaves nothing out.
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
import { loadInfraTree, treeFromText, type InfraTree } from './__fixtures__/email-infra.js';
import { attribute, childBlocks, type Expr, type HclBody } from './__fixtures__/hcl-eval.js';
import { appBlock, containersModule, WORKERS } from './__fixtures__/workers-infra.js';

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

/** The resources that have a location and still pass with a region no environment may have. */
function notFollowingRegion(sentinel: CheckovPolicyOutcome): string[] {
  return sentinel.passed.filter(hasLocation).map(describeResult).sort();
}

function resources(results: readonly CheckovResult[]): string[] {
  return results.map((result) => result.resource).sort();
}

interface GlobalCase {
  readonly resource: string;
  readonly why: string;
}

/** The fixture's location = "global" resources: each fails, with no exception (050 D7). */
const GLOBAL_FAILS: readonly GlobalCase[] = [
  {
    resource: 'azapi_resource.global_communication_service',
    why: 'Microsoft.Communication/communicationServices@<version>, Q89 retired',
  },
  {
    resource: 'azapi_resource.global_email_service',
    why: 'Microsoft.Communication/emailServices@<version>, Q89 retired',
  },
  {
    resource: 'azapi_resource.global_email_domain',
    why: 'Microsoft.Communication/emailServices/domains@<version>, Q89 retired',
  },
  {
    resource: 'azapi_resource.global_sender_username',
    why: 'Microsoft.Communication/emailServices/domains/senderUsernames, Q89 retired',
  },
  {
    resource: 'module.regional.azapi_resource.global_communication_service',
    why: 'the ACS type inside a module, Q89 retired',
  },
  { resource: 'azapi_resource.global_storage_account', why: '"global" on another azapi type' },
  {
    resource: 'azapi_resource.global_dns_zone',
    why: '"global" on another azapi type Azure deploys globally',
  },
  {
    resource: 'azapi_resource.global_suppression_list',
    why: '"global" on a longer Communication type',
  },
  {
    resource: 'azapi_resource.global_communication_other_case',
    why: '"global" on the ACS type in another casing',
  },
  {
    resource: 'module.regional.azapi_resource.global_storage_account',
    why: '"global" on another azapi type inside a module',
  },
  { resource: 'azurerm_resource_group.global_azurerm', why: '"global" on an azurerm resource' },
  {
    resource: 'azurerm_resource_group.global_azurerm_named_type',
    why: '"global" on an azurerm resource that names a Communication type',
  },
  {
    resource: 'azapi_resource.communication_service_westeurope',
    why: "a Communication type in a region that is not the environment's",
  },
];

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
    "%s: every resource of the root is in the environment's region, with no exception",
    (environment) => {
      const real = outcomeOf(envRuns(environment).real, POLICY);
      expect(real.failed.map(describeResult), 'resources outside the region').toEqual([]);
      expect(
        withLocation(real)
          .filter((result) => /^\s*location\s*=\s*"global"\s*$/m.test(result.code))
          .map(describeResult),
        'resources with location = "global" (Q89 retired, 050 D7)',
      ).toEqual([]);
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

  it.each(GLOBAL_FAILS)('fails $resource ($why)', ({ resource }) => {
    const outcome = fixture('real');
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });

  it('the region-variable run leaves nothing out: every location = "global" resource fails it too (050 D7)', () => {
    const sentinel = fixture('sentinel');
    for (const { resource } of GLOBAL_FAILS) {
      expect(resources(sentinel.failed), `${resource} fails the region-variable run`).toContain(
        resource,
      );
    }
    expect(
      notFollowingRegion(sentinel).some((line) =>
        line.startsWith('azurerm_resource_group.literal_allowed '),
      ),
    ).toBe(true);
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

/**
 * `046` task 5.3 (design D4; Resolved decisions Q8, Q70): the database and the key vault
 * are private. Scenario "The database and the key vault are private"
 * (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** an environment's IaC is statically checked
 * - **THEN** the database server and the key vault have public network access disabled,
 *   and their subnets admit only the application subnet and the operator path
 *
 * D4: "private DNS zones for the database and the vault linked to the VNET"; the server has
 * "private access, `public_network_access_enabled = false`"; the Key Vault has "public
 * network access disabled, a private endpoint". The vault's own rules (RBAC, purge
 * protection, 90-day soft delete) are `TAYZU_KV_001`, in `infra-vault.test.ts`.
 *
 * ## Contract (red phase: the root has no vault, and the server's zone has no link)
 *
 * - Task 5.3's policies, YAML under `infra/__fixtures__/checkov` (D2), each with its rule
 *   and the design line in its header:
 *   - `TAYZU_NET_001`: `public_network_access_enabled = false`, declared, on every
 *     `azurerm_postgresql_flexible_server` and every `azurerm_key_vault` (D4, Q8);
 *   - `TAYZU_NET_005`: every vault is connected to a private endpoint, and the vault's
 *     endpoint is in the network module's private-endpoint subnet
 *     (`local.subnet_ids["private-endpoints"]`, 10.20.3.0/24), targets the declared vault
 *     with exactly the `vault` subresource and has a zone group with a declared zone; every
 *     `azurerm_private_dns_zone` is connected to an
 *     `azurerm_private_dns_zone_virtual_network_link`, and every link points at the network
 *     module's VNET (rendered `azurerm_virtual_network.this.id`) and at a declared zone. A
 *     private endpoint of another service (Cloud Shell's relay, task 5.6) is outside it.
 * - "Their subnets admit only the application subnet and the operator path" is task 4.4's
 *   `TAYZU_NET_007` (the database NSG and the private-endpoint NSG, Q70); this scenario
 *   runs it again beside the two new policies.
 * - Zero failed checks for the three policies with each environment's variables file.
 * - Not vacuous: each policy passes at least one resource of each type it is about;
 *   `TAYZU_NET_001` evaluates exactly one server and exactly one vault ("the database server
 *   and the key vault").
 * - What a YAML check cannot see, read here from each resource's source text in the same
 *   Checkov run (the references are written `<type>.<name>.id` inside one module):
 *   - the vault has exactly one private endpoint that `TAYZU_NET_005` passes, whose
 *     `private_connection_resource_id` names that vault;
 *   - that endpoint's `private_dns_zone_ids` name a zone of its module called exactly
 *     `privatelink.vaultcore.azure.net`, which `TAYZU_NET_005` passes, and which a link of
 *     the same module that `TAYZU_NET_005` passes names;
 *   - the server's `private_dns_zone_id` names a zone of its module whose name ends with
 *     `.postgres.database.azure.com`, which `TAYZU_NET_005` passes, and which a link of the
 *     same module that `TAYZU_NET_005` passes names.
 * - Self-tests over `__fixtures__/checkov-net-001/` and `__fixtures__/checkov-net-005/`
 *   (never part of `infra/`): each policy fails each bad resource and passes each good one,
 *   and the source-text reading finds the vault's endpoint, the vault's zone and the server's
 *   zone in the good modules, and nothing for a vault with no endpoint or a zone with no
 *   link.
 *
 * ## The layout the HCL follows (for the implementer)
 *
 * Checkov makes no connection between resources of two child modules, and the reading
 * above looks inside one module, so:
 * - `infra/modules/vault` (a stub today) declares the `azurerm_key_vault`, its
 *   `azurerm_private_endpoint`, the `azurerm_private_dns_zone` named
 *   `privatelink.vaultcore.azure.net` and that zone's
 *   `azurerm_private_dns_zone_virtual_network_link`, all four in that one module. The root
 *   calls `module "vault"` with `location = var.region` (`TAYZU_NET_006`),
 *   `private_endpoint_subnet_id = module.network.private_endpoints_subnet_id` and
 *   `virtual_network_id = module.network.virtual_network_id` (both outputs exist).
 * - `infra/modules/database` gains a `virtual_network_id` input (the root passes
 *   `module.network.virtual_network_id`) and an
 *   `azurerm_private_dns_zone_virtual_network_link` with
 *   `private_dns_zone_id = azurerm_private_dns_zone.database.id`. The server should
 *   `depends_on` that link, because Azure refuses a Flexible Server whose private DNS zone
 *   is not yet linked to its VNET; no policy can see an apply-time ordering, so this is not
 *   asserted.
 * - Network ACLs on the vault: D4 does not name them (it disables public network access
 *   instead), so neither `TAYZU_NET_001` nor `TAYZU_KV_001` asserts a `network_acls` block.
 *   Checkov's built-in `CKV_AZURE_109`, which `scripts/ci/infra-check.sh` runs, fails a
 *   vault with no `network_acls { default_action = "Deny" }`: declare it (with
 *   `bypass = "None"`, since no trusted Azure service needs the vault in this design) or
 *   commit a skip with its reason.
 * - Not this task: the operator group's role on the vault and the workloads' secret-scoped
 *   roles (group 7, D5), the vault's diagnostic settings (group 8, D10), and its
 *   `CanNotDelete` lock (the bootstrap, D4 N24).
 */

const KEY_VAULT = 'azurerm_key_vault';
const POSTGRES_SERVER = 'azurerm_postgresql_flexible_server';
const PRIVATE_ENDPOINT = 'azurerm_private_endpoint';
const PRIVATE_DNS_ZONE = 'azurerm_private_dns_zone';
const ZONE_LINK = 'azurerm_private_dns_zone_virtual_network_link';

/** The vault's private DNS zone (D4; Azure's zone for the `vault` subresource). */
const VAULT_ZONE_NAME = 'privatelink.vaultcore.azure.net';
/** The suffix Azure requires of a Flexible Server's private DNS zone (D4). */
const POSTGRES_ZONE_SUFFIX = '.postgres.database.azure.com';

const PRIVATE_POLICIES = [
  {
    id: 'TAYZU_NET_001',
    about: 'public network access off on the server and the vault',
    types: [POSTGRES_SERVER, KEY_VAULT],
  },
  {
    id: 'TAYZU_NET_005',
    about: "the vault's private endpoint and the zones linked to the VNET",
    types: [KEY_VAULT, PRIVATE_ENDPOINT, PRIVATE_DNS_ZONE, ZONE_LINK],
  },
  {
    id: 'TAYZU_NET_007',
    about: 'the database and private-endpoint NSGs',
    types: ['azurerm_virtual_network', 'azurerm_network_security_group'],
  },
] as const;

type PrivatePolicyId = (typeof PRIVATE_POLICIES)[number]['id'];

const PRIVATE_POLICY_IDS: readonly PrivatePolicyId[] = PRIVATE_POLICIES.map(({ id }) => id);

/** The policies task 5.3 adds; `TAYZU_NET_007` is task 4.4's. */
const NEW_PRIVATE_POLICY_IDS = ['TAYZU_NET_001', 'TAYZU_NET_005'] as const;

type NewPrivatePolicyId = (typeof NEW_PRIVATE_POLICY_IDS)[number];

const FIXTURES_ROOT = fileURLToPath(new URL('./__fixtures__/', import.meta.url));

function privateFixtureDir(policy: NewPrivatePolicyId): string {
  return join(FIXTURES_ROOT, `checkov-net-${policy.slice(-3)}`);
}

/** The module path of a Checkov address, for example `module.vault.` (empty at the root). */
function modulePath(address: string): string {
  const match = /[a-z0-9_]+\.[^.[]+(?:\[[^\]]*\])?$/.exec(address);
  return match === null ? address : address.slice(0, match.index);
}

/** The resource's body, its header line excluded. */
function body(result: CheckovResult): string {
  return result.code.split('\n').slice(1).join('\n');
}

/** The resource's own literal `name` (top level, as `tofu fmt` indents it), if any. */
function topLevelName(result: CheckovResult): string | undefined {
  return /^ {2}name\s*=\s*"([^"\n]*)"\s*$/m.exec(body(result))?.[1];
}

/**
 * The names of the `<type>.<name>.id` references in the value of `attribute`, wherever the
 * attribute sits in the resource (a nested block too); a list value may span lines.
 */
function referencedNames(result: CheckovResult, attribute: string, type: string): string[] {
  const names: string[] = [];
  const values = body(result).matchAll(
    new RegExp(`^\\s*${attribute}\\s*=\\s*(\\[[^\\]]*\\]|[^\\n]*)`, 'gm'),
  );
  for (const value of values) {
    for (const reference of (value[1] ?? '').matchAll(
      new RegExp(`\\b${type}\\.([A-Za-z0-9_-]+)\\.id\\b`, 'g'),
    )) {
      if (reference[1] !== undefined) names.push(reference[1]);
    }
  }
  return names;
}

function evaluated(outcome: CheckovPolicyOutcome): CheckovResult[] {
  return [...outcome.passed, ...outcome.failed];
}

function byAddress(results: readonly CheckovResult[], address: string): CheckovResult | undefined {
  return results.find((result) => result.resource === address);
}

/** The vault's private endpoints that `TAYZU_NET_005` passes: same module, naming the vault. */
function vaultEndpoints(report: CheckovReport, vault: string): CheckovResult[] {
  const prefix = modulePath(vault);
  const vaultName = vault.slice(prefix.length + KEY_VAULT.length + 1);
  return ofType(outcomeOf(report, 'TAYZU_NET_005').passed, PRIVATE_ENDPOINT).filter(
    (endpoint) =>
      modulePath(endpoint.resource) === prefix &&
      referencedNames(endpoint, 'private_connection_resource_id', KEY_VAULT).includes(vaultName),
  );
}

/** The zones of `owner`'s module that `owner` names in `attribute`. */
function zonesNamedBy(owner: CheckovResult, attribute: string): string[] {
  const prefix = modulePath(owner.resource);
  return referencedNames(owner, attribute, PRIVATE_DNS_ZONE).map(
    (name) => `${prefix}${PRIVATE_DNS_ZONE}.${name}`,
  );
}

/** The links of `zone`'s module that `TAYZU_NET_005` passes and that name `zone`. */
function zoneLinks(report: CheckovReport, zone: string): CheckovResult[] {
  const prefix = modulePath(zone);
  const zoneName = zone.slice(prefix.length + PRIVATE_DNS_ZONE.length + 1);
  return ofType(outcomeOf(report, 'TAYZU_NET_005').passed, ZONE_LINK).filter(
    (link) =>
      modulePath(link.resource) === prefix &&
      referencedNames(link, 'private_dns_zone_id', PRIVATE_DNS_ZONE).includes(zoneName),
  );
}

/** What the reading finds for one zone: whether NET_005 passes it, its name, its links. */
interface ZoneReading {
  readonly address: string;
  readonly passed: boolean;
  readonly name: string | undefined;
  readonly links: readonly string[];
}

function readZone(report: CheckovReport, zone: string): ZoneReading {
  const outcome = outcomeOf(report, 'TAYZU_NET_005');
  const found = byAddress(evaluated(outcome), zone);
  return {
    address: zone,
    passed: byAddress(outcome.passed, zone) !== undefined,
    name: found === undefined ? undefined : topLevelName(found),
    links: resources(zoneLinks(report, zone)),
  };
}

/** The vault's endpoint and the zones its zone group names. */
function readVaultZones(report: CheckovReport, vault: string): ZoneReading[] {
  return vaultEndpoints(report, vault).flatMap((endpoint) =>
    zonesNamedBy(endpoint, 'private_dns_zone_ids').map((zone) => readZone(report, zone)),
  );
}

/** The zones the server's `private_dns_zone_id` names (the server from `TAYZU_NET_001`). */
function readServerZones(report: CheckovReport, server: string): ZoneReading[] {
  const found = byAddress(evaluated(outcomeOf(report, 'TAYZU_NET_001')), server);
  if (found === undefined) return [];
  return zonesNamedBy(found, 'private_dns_zone_id').map((zone) => readZone(report, zone));
}

const privateRuns = new Map<string, CheckovReport>();
const privateFixtureRuns = new Map<NewPrivatePolicyId, CheckovReport>();

function privateRun(environment: string): CheckovReport {
  const found = privateRuns.get(environment);
  if (found === undefined)
    throw new Error(`no Checkov run of the private policies for ${environment}`);
  return found;
}

function privateFixtureReport(policy: NewPrivatePolicyId): CheckovReport {
  const report = privateFixtureRuns.get(policy);
  if (report === undefined) throw new Error(`no Checkov run of the ${policy} fixture`);
  return report;
}

function privateFixture(policy: NewPrivatePolicyId): CheckovPolicyOutcome {
  return outcomeOf(privateFixtureReport(policy), policy);
}

/** The one evaluated resource of `type` (the scenario names one server and one vault). */
function theOne(report: CheckovReport, type: string): string {
  const found = resources(ofType(evaluated(outcomeOf(report, 'TAYZU_NET_001')), type));
  expect(found, `TAYZU_NET_001 evaluated ${type} (the root declares exactly one)`).toHaveLength(1);
  return found[0] ?? '';
}

const privatePolicyPairs = environmentNames.flatMap((environment) =>
  PRIVATE_POLICIES.map((policy) => ({ environment, ...policy })),
);

describe('infra: the database and the key vault are private (046 D4, Q8, Q70, task 5.3)', () => {
  beforeAll(async () => {
    const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
      privateRuns.set(environment, await runCheckov({ checks: PRIVATE_POLICY_IDS, varFile: path }));
    });
    const fixtureRuns = NEW_PRIVATE_POLICY_IDS.map(async (policy) => {
      const directory = privateFixtureDir(policy);
      privateFixtureRuns.set(
        policy,
        // NET_001 runs over the NET_005 fixture too, so the reading finds its server.
        await runCheckov({
          checks: ['TAYZU_NET_001', 'TAYZU_NET_005'],
          varFile: join(directory, 'fixture.tfvars.json'),
          directory,
        }),
      );
    });
    await Promise.all([...environmentRuns, ...fixtureRuns]);
  }, CHECKOV_TIMEOUT_MS);

  it.each(NEW_PRIVATE_POLICY_IDS)(
    '%s is a policy registered under infra/__fixtures__/checkov',
    (id) => {
      expect(
        [...registeredPolicyIds()],
        `no policy with id ${id} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
      ).toContain(id);
    },
  );

  it.each(privatePolicyPairs)(
    '$environment: zero failed $id checks ($about) with the environment variables file',
    ({ environment, id }) => {
      const outcome = outcomeOf(privateRun(environment), id);
      expect(outcome.failed.map(describeResult), `resources failing ${id}`).toEqual([]);
    },
  );

  it.each(privatePolicyPairs)(
    '$environment: $id evaluates at least one resource of each type it is about ($about)',
    ({ environment, id, types }) => {
      const outcome = outcomeOf(privateRun(environment), id);
      for (const type of types) {
        expect(
          ofType(outcome.passed, type).map(describeResult),
          `${id} passed no ${type}: it ran vacuously (not registered, or the root declares none)`,
        ).not.toEqual([]);
      }
    },
  );

  it.each(environmentNames)(
    '%s: the database server and the key vault have public network access disabled (TAYZU_NET_001, exactly one of each)',
    (environment) => {
      const outcome = outcomeOf(privateRun(environment), 'TAYZU_NET_001');
      for (const type of [POSTGRES_SERVER, KEY_VAULT]) {
        expect(
          ofType(evaluated(outcome), type).map(describeResult),
          `TAYZU_NET_001 evaluated ${type}`,
        ).toHaveLength(1);
        expect(
          ofType(outcome.passed, type).map(describeResult),
          `the ${type} does not pass TAYZU_NET_001`,
        ).toHaveLength(1);
      }
    },
  );

  it.each(environmentNames)(
    '%s: the key vault has exactly one private endpoint, in the private-endpoint subnet (TAYZU_NET_005)',
    (environment) => {
      const report = privateRun(environment);
      const vault = theOne(report, KEY_VAULT);
      expect(
        resources(ofType(outcomeOf(report, 'TAYZU_NET_005').passed, KEY_VAULT)),
        `TAYZU_NET_005 does not pass ${vault} (no private endpoint connected to it)`,
      ).toContain(vault);
      expect(
        resources(vaultEndpoints(report, vault)),
        `private endpoints passing TAYZU_NET_005 in ${modulePath(vault) || 'the root'} that name ${vault}`,
      ).toHaveLength(1);
    },
  );

  it.each(environmentNames)(
    `%s: the vault's endpoint registers in the ${VAULT_ZONE_NAME} zone, linked to the VNET (TAYZU_NET_005)`,
    (environment) => {
      const report = privateRun(environment);
      const zones = readVaultZones(report, theOne(report, KEY_VAULT));
      expect(zones, "the zones the vault endpoint's private_dns_zone_ids name").toHaveLength(1);
      for (const zone of zones) {
        expect(zone.name, `${zone.address}'s name`).toBe(VAULT_ZONE_NAME);
        expect(zone.passed, `${zone.address} does not pass TAYZU_NET_005`).toBe(true);
        expect(zone.links, `links of ${zone.address} passing TAYZU_NET_005`).not.toEqual([]);
      }
    },
  );

  it.each(environmentNames)(
    "%s: the database server's private DNS zone is linked to the VNET (TAYZU_NET_005)",
    (environment) => {
      const report = privateRun(environment);
      const zones = readServerZones(report, theOne(report, POSTGRES_SERVER));
      expect(zones, "the zones the server's private_dns_zone_id names").toHaveLength(1);
      for (const zone of zones) {
        expect(
          zone.name?.endsWith(POSTGRES_ZONE_SUFFIX),
          `${zone.address}'s name (${String(zone.name)}) ends with ${POSTGRES_ZONE_SUFFIX}`,
        ).toBe(true);
        expect(zone.passed, `${zone.address} does not pass TAYZU_NET_005`).toBe(true);
        expect(zone.links, `links of ${zone.address} passing TAYZU_NET_005`).not.toEqual([]);
      }
    },
  );

  it.each(environmentNames)(
    '%s: their subnets admit only the application subnet and the operator path (TAYZU_NET_007)',
    (environment) => {
      const outcome = outcomeOf(privateRun(environment), 'TAYZU_NET_007');
      expect(outcome.failed.map(describeResult), 'resources failing TAYZU_NET_007').toEqual([]);
      const nsgs = ofType(outcome.passed, 'azurerm_network_security_group');
      expect(
        nsgs.filter((nsg) => topLevelName(nsg)?.includes('database') === true).map(describeResult),
        "the database subnet's NSG (its name contains database)",
      ).not.toEqual([]);
      expect(
        nsgs.filter((nsg) => topLevelName(nsg)?.includes('database') !== true).map(describeResult),
        "the private-endpoint subnet's NSG",
      ).not.toEqual([]);
    },
  );

  describe('the private policies are not vacuous (self-tests over __fixtures__/checkov-net-00{1,5})', () => {
    const PRIVATE_SELF_TESTS: Record<
      NewPrivatePolicyId,
      { readonly passes: readonly SelfTestCase[]; readonly fails: readonly SelfTestCase[] }
    > = {
      TAYZU_NET_001: {
        passes: [
          {
            resource: 'azurerm_postgresql_flexible_server.private',
            why: 'a server with public network access off',
          },
          { resource: 'azurerm_key_vault.private', why: 'a vault with public network access off' },
          {
            resource: 'module.vault.azurerm_key_vault.this',
            why: 'a vault in a module, public access off through a plain variable',
          },
        ],
        fails: [
          {
            resource: 'azurerm_postgresql_flexible_server.public',
            why: 'a server with public network access on',
          },
          {
            resource: 'azurerm_postgresql_flexible_server.public_unset',
            why: "a server with public network access left to the provider's default",
          },
          { resource: 'azurerm_key_vault.public', why: 'a vault with public network access on' },
          {
            resource: 'azurerm_key_vault.public_unset',
            why: "a vault with public network access left to Azure's default",
          },
          {
            resource: 'azurerm_key_vault.public_with_acls',
            why: 'a public vault behind deny-by-default network ACLs (Q8: rejected)',
          },
        ],
      },
      TAYZU_NET_005: {
        passes: [
          { resource: 'azurerm_key_vault.root', why: 'a vault whose one endpoint passes' },
          {
            resource: 'azurerm_private_endpoint.vault',
            why: "the vault's endpoint: private-endpoint subnet, vault subresource, a declared zone",
          },
          {
            resource: 'azurerm_private_endpoint.other_service',
            why: "another service's endpoint, outside the policy",
          },
          {
            resource: 'azurerm_private_dns_zone.root_linked',
            why: "a zone linked to the network module's VNET",
          },
          {
            resource: 'azurerm_private_dns_zone_virtual_network_link.root_linked',
            why: "a link to the network module's VNET",
          },
          {
            resource: 'azurerm_private_dns_zone_virtual_network_link.half_good',
            why: 'the good link of a zone with a bad one',
          },
          { resource: 'module.vault.azurerm_key_vault.this', why: 'the vault in its module' },
          {
            resource: 'module.vault.azurerm_private_endpoint.this',
            why: "the vault's endpoint in the vault's module, the subnet through an input",
          },
          {
            resource: 'module.vault.azurerm_private_dns_zone.vault',
            why: `the ${VAULT_ZONE_NAME} zone in the vault's module`,
          },
          {
            resource: 'module.vault.azurerm_private_dns_zone_virtual_network_link.vault',
            why: 'its link, the VNET through an input',
          },
          {
            resource: 'module.database.azurerm_private_dns_zone.database',
            why: "the server's zone in the database module",
          },
          {
            resource: 'module.database.azurerm_private_dns_zone_virtual_network_link.database',
            why: 'its link, the VNET through an input',
          },
        ],
        fails: [
          { resource: 'azurerm_key_vault.no_endpoint', why: 'a vault with no private endpoint' },
          {
            resource: 'azurerm_key_vault.bad_endpoints',
            why: 'a vault whose endpoints fail',
          },
          {
            resource: 'azurerm_private_endpoint.vault_database_subnet',
            why: "the vault's endpoint in the database subnet",
          },
          {
            resource: 'azurerm_private_endpoint.vault_literal_subnet',
            why: "the vault's endpoint in a literal subnet id",
          },
          {
            resource: 'azurerm_private_endpoint.vault_no_subresource',
            why: 'an endpoint to the vault with no subresource',
          },
          {
            resource: 'azurerm_private_endpoint.vault_extra_subresource',
            why: 'an endpoint to the vault with a second subresource',
          },
          {
            resource: 'azurerm_private_endpoint.vault_literal_target',
            why: 'the vault subresource of a literal resource id',
          },
          {
            resource: 'azurerm_private_endpoint.vault_no_dns_zone_group',
            why: "the vault's endpoint with no zone group",
          },
          {
            resource: 'azurerm_private_endpoint.vault_literal_dns_zone',
            why: "the vault's endpoint with a literal zone id",
          },
          { resource: 'azurerm_private_dns_zone.unlinked', why: 'a zone with no link' },
          {
            resource: 'azurerm_private_dns_zone.other_vnet',
            why: 'a zone linked only to another VNET',
          },
          {
            resource: 'azurerm_private_dns_zone_virtual_network_link.other_vnet',
            why: 'a link to another VNET',
          },
          {
            resource: 'azurerm_private_dns_zone.literal_vnet',
            why: 'a zone linked to a literal VNET id',
          },
          {
            resource: 'azurerm_private_dns_zone_virtual_network_link.literal_vnet',
            why: 'a link to a literal VNET id',
          },
          {
            resource: 'azurerm_private_dns_zone_virtual_network_link.literal_zone',
            why: 'a link to a literal zone id',
          },
          {
            resource: 'azurerm_private_dns_zone.half_linked',
            why: 'a zone linked to the VNET and to another VNET',
          },
          {
            resource: 'azurerm_private_dns_zone_virtual_network_link.half_bad',
            why: 'the link to another VNET of that zone',
          },
        ],
      },
    };

    const privateSelfTestPasses = NEW_PRIVATE_POLICY_IDS.flatMap((policy) =>
      PRIVATE_SELF_TESTS[policy].passes.map((testCase) => ({ policy, ...testCase })),
    );
    const privateSelfTestFails = NEW_PRIVATE_POLICY_IDS.flatMap((policy) =>
      PRIVATE_SELF_TESTS[policy].fails.map((testCase) => ({ policy, ...testCase })),
    );

    it.each(privateSelfTestPasses)('$policy passes $resource: $why', ({ policy, resource }) => {
      const outcome = privateFixture(policy);
      expect(resources(outcome.passed)).toContain(resource);
      expect(resources(outcome.failed)).not.toContain(resource);
    });

    it.each(privateSelfTestFails)('$policy fails $resource: $why', ({ policy, resource }) => {
      const outcome = privateFixture(policy);
      expect(resources(outcome.failed)).toContain(resource);
      expect(resources(outcome.passed)).not.toContain(resource);
    });

    it.each([
      { vault: 'azurerm_key_vault.root', endpoint: 'azurerm_private_endpoint.vault' },
      {
        vault: 'module.vault.azurerm_key_vault.this',
        endpoint: 'module.vault.azurerm_private_endpoint.this',
      },
    ])('the reading finds $endpoint as the endpoint of $vault', ({ vault, endpoint }) => {
      expect(resources(vaultEndpoints(privateFixtureReport('TAYZU_NET_005'), vault))).toEqual([
        endpoint,
      ]);
    });

    it('the reading finds no endpoint for a vault with none, nor one that fails', () => {
      const report = privateFixtureReport('TAYZU_NET_005');
      expect(resources(vaultEndpoints(report, 'azurerm_key_vault.no_endpoint'))).toEqual([]);
      expect(resources(vaultEndpoints(report, 'azurerm_key_vault.bad_endpoints'))).toEqual([]);
    });

    it.each([
      {
        vault: 'azurerm_key_vault.root',
        zone: 'azurerm_private_dns_zone.root_linked',
        link: 'azurerm_private_dns_zone_virtual_network_link.root_linked',
      },
      {
        vault: 'module.vault.azurerm_key_vault.this',
        zone: 'module.vault.azurerm_private_dns_zone.vault',
        link: 'module.vault.azurerm_private_dns_zone_virtual_network_link.vault',
      },
    ])(
      `the reading finds $zone, named ${VAULT_ZONE_NAME} and linked, for $vault`,
      ({ vault, zone, link }) => {
        expect(readVaultZones(privateFixtureReport('TAYZU_NET_005'), vault)).toEqual([
          { address: zone, passed: true, name: VAULT_ZONE_NAME, links: [link] },
        ]);
      },
    );

    it("the reading finds the database module's zone and its link for the server", () => {
      const zones = readServerZones(
        privateFixtureReport('TAYZU_NET_005'),
        'module.database.azurerm_postgresql_flexible_server.this',
      );
      expect(zones).toEqual([
        {
          address: 'module.database.azurerm_private_dns_zone.database',
          passed: true,
          name: `\${var.server_name}.private${POSTGRES_ZONE_SUFFIX}`,
          links: ['module.database.azurerm_private_dns_zone_virtual_network_link.database'],
        },
      ]);
    });

    it('the reading finds no passing link for a zone with none, or with one to another VNET', () => {
      const report = privateFixtureReport('TAYZU_NET_005');
      expect(readZone(report, 'azurerm_private_dns_zone.unlinked')).toMatchObject({
        passed: false,
        links: [],
      });
      expect(readZone(report, 'azurerm_private_dns_zone.other_vnet')).toMatchObject({
        passed: false,
        links: [],
      });
    });
  });
});

/**
 * `050` task 4.7 (design D8, Resolved decision Q14): egress to the SMTP relay. Scenario
 * "Submission traffic is not blocked" (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** the network security rules and route tables of an environment's IaC are
 *   statically checked
 * - **THEN** no rule denies outbound TCP 587 or 465 from the Container Apps or operator
 *   subnets, and no workload is configured with port 25
 *
 * D8: "no network module change. A static test pins that no NSG rule denies outbound TCP 587
 * or 465 and that the `container-apps` and `cloud-shell` subnets have no route table, so a
 * later egress change must update the test deliberately." The port-25 half of the scenario is
 * D3's and `infra-environments.test.ts`'s (`smtp_port` validation).
 *
 * ## Contract (a guard: the current root already meets it)
 *
 * - The reading is static, over the parsed root and every module under `infra/modules/`
 *   (`loadInfraTree`), so it is the same for both environments: no NSG rule depends on a
 *   variables file.
 * - A rule is an inline `security_rule` block of an `azurerm_network_security_group`, or an
 *   `azurerm_network_security_rule` resource. It blocks submission when its `direction` is
 *   `Outbound` and its `access` is `Deny` (case-insensitive), its `protocol` is `Tcp` or `*`,
 *   and some `destination_port_range` or `destination_port_ranges` item is `*`, `587`, `465`,
 *   or a `low-high` range that holds either. Any of those arguments that is not a literal
 *   string (a variable, an expression) is read as blocking: the reading fails closed. Rules
 *   are not tied to subnets (an NSG's association is not always static), so any such rule
 *   anywhere in the tree is a finding.
 * - A route table on a target subnet: a `route_table_id` on an inline `subnet` block (of an
 *   `azurerm_virtual_network`) or an `azurerm_subnet` resource whose `name` is
 *   `container-apps` or `cloud-shell`, or whose name is not a literal; or an
 *   `azurerm_subnet_route_table_association` whose `subnet_id` names either subnet
 *   (`container-apps`, `container_apps`, `cloud-shell`, `cloud_shell` in its source text) or
 *   names neither of the other two (`database`, `private-endpoints`), which fails closed.
 * - Not vacuous: the real tree holds both target subnets as inline blocks with those literal
 *   names, and at least one `security_rule` is read; a self-test over inline HCL
 *   (`treeFromText`) shows each kind of finding and each near miss.
 */

const SUBMISSION_PORTS = [587, 465] as const;
const TARGET_SUBNETS = ['container-apps', 'cloud-shell'] as const;
const NSG = 'azurerm_network_security_group';
const NSG_RULE = 'azurerm_network_security_rule';
const VNET = 'azurerm_virtual_network';
const SUBNET = 'azurerm_subnet';
const ROUTE_ASSOCIATION = 'azurerm_subnet_route_table_association';

/** The literal string of an expression (a quoted string with no interpolation), or undefined. */
function literalString(expr: Expr | undefined): string | undefined {
  if (expr?.kind === 'literal' && typeof expr.value === 'string') return expr.value;
  if (expr?.kind !== 'template') return undefined;
  let text = '';
  for (const part of expr.parts) {
    if (part.kind !== 'literal') return undefined;
    text += part.text;
  }
  return text;
}

/** The port expressions a rule reads, each as a literal string or undefined (not literal). */
function destinationPorts(body: HclBody): (string | undefined)[] {
  const single = attribute(body, 'destination_port_range');
  const many = attribute(body, 'destination_port_ranges');
  const ports: (string | undefined)[] = [];
  if (single !== undefined) ports.push(literalString(single.expression));
  if (many !== undefined) {
    if (many.expression.kind === 'tuple') {
      ports.push(...many.expression.items.map((item) => literalString(item)));
    } else {
      ports.push(undefined);
    }
  }
  return ports;
}

function covers(ports: readonly number[], port: string | undefined): boolean {
  if (port === undefined) return true;
  const text = port.trim();
  if (text === '*') return true;
  const range = /^(\d+)\s*-\s*(\d+)$/.exec(text);
  if (range !== null) {
    const low = Number(range[1]);
    const high = Number(range[2]);
    return ports.some((p) => p >= low && p <= high);
  }
  return ports.some((p) => String(p) === text);
}

/** Literal equal to one of `values` (case-insensitive), or not a literal (fails closed). */
function mayBe(body: HclBody, name: string, values: readonly string[]): boolean {
  const found = attribute(body, name);
  if (found === undefined) return false;
  const text = literalString(found.expression);
  return text === undefined || values.includes(text.toLowerCase());
}

function blocksOutbound(rule: HclBody, ports: readonly number[]): boolean {
  return (
    mayBe(rule, 'direction', ['outbound']) &&
    mayBe(rule, 'access', ['deny']) &&
    mayBe(rule, 'protocol', ['tcp', '*']) &&
    destinationPorts(rule).some((port) => covers(ports, port))
  );
}

interface EgressReading {
  /** Every rule read, `<module>: <resource address> <rule name>`. */
  readonly rules: string[];
  /** The rules that deny outbound TCP to one of the ports, 587 and 465 unless said. */
  readonly denying: string[];
  /** The target subnets found, `<module>: <subnet name>`. */
  readonly targetSubnets: string[];
  /** Route tables on, or possibly on, a target subnet. */
  readonly routeTables: string[];
}

function where(source: string): string {
  return source === '' ? 'infra (root)' : source;
}

function readEgress(tree: InfraTree, ports: readonly number[] = SUBMISSION_PORTS): EgressReading {
  const reading: EgressReading = { rules: [], denying: [], targetSubnets: [], routeTables: [] };
  const modules: [string, InfraTree['root']][] = [['', tree.root], ...tree.children];
  for (const [source, module] of modules) {
    for (const block of module.blocks) {
      if (block.type !== 'resource') continue;
      const [type, name = ''] = block.labels;
      const address = `${where(source)}: ${type ?? ''}.${name}`;
      const rules: [string, HclBody][] =
        type === NSG
          ? childBlocks(block.body, 'security_rule').map((rule) => [
              `${address} ${literalString(attribute(rule.body, 'name')?.expression) ?? '(unnamed)'}`,
              rule.body,
            ])
          : type === NSG_RULE
            ? [[address, block.body]]
            : [];
      for (const [label, body] of rules) {
        reading.rules.push(label);
        if (blocksOutbound(body, ports)) reading.denying.push(label);
      }
      const subnets: [string | undefined, HclBody][] =
        type === VNET
          ? childBlocks(block.body, 'subnet').map((subnet) => [
              literalString(attribute(subnet.body, 'name')?.expression),
              subnet.body,
            ])
          : type === SUBNET
            ? [[literalString(attribute(block.body, 'name')?.expression), block.body]]
            : [];
      for (const [subnetName, body] of subnets) {
        const target =
          subnetName === undefined || (TARGET_SUBNETS as readonly string[]).includes(subnetName);
        if (subnetName !== undefined && target) {
          reading.targetSubnets.push(`${where(source)}: ${subnetName}`);
        }
        if (target && attribute(body, 'route_table_id') !== undefined) {
          reading.routeTables.push(`${address} subnet ${subnetName ?? '(name not a literal)'}`);
        }
      }
      if (type === ROUTE_ASSOCIATION) {
        const subnetId = attribute(block.body, 'subnet_id')?.source ?? '';
        const namesTarget = /container[-_]apps|cloud[-_]shell/.test(subnetId);
        const namesOther = /database|private[-_]endpoints/.test(subnetId);
        if (namesTarget || !namesOther) reading.routeTables.push(`${address} (${subnetId})`);
      }
    }
  }
  return reading;
}

describe('infra: Submission traffic is not blocked (050 D8, Q14, task 4.7)', () => {
  const reading = readEgress(loadInfraTree());

  it('no NSG rule denies outbound TCP 587 or 465 and the container-apps and cloud-shell subnets have no route table', () => {
    expect(reading.denying, 'NSG rules that deny outbound TCP 587 or 465').toEqual([]);
    expect(reading.routeTables, 'route tables on the container-apps or cloud-shell subnet').toEqual(
      [],
    );
  });

  it('the reading is not vacuous over the real root: it finds both target subnets and reads NSG rules', () => {
    expect(reading.targetSubnets.map((found) => found.replace(/^.*: /, '')).sort()).toEqual([
      'cloud-shell',
      'container-apps',
    ]);
    expect(reading.rules, 'NSG rules read from infra/').not.toHaveLength(0);
  });
});

describe('infra: the egress reading is not vacuous (self-test over inline HCL, 050 task 4.7)', () => {
  interface RuleCase {
    readonly why: string;
    readonly settings: Readonly<Record<string, string>>;
  }

  function rule(name: string, settings: Readonly<Record<string, string>>): string {
    const lines = Object.entries({
      name: `"${name}"`,
      priority: '100',
      direction: '"Outbound"',
      access: '"Deny"',
      protocol: '"Tcp"',
      source_port_range: '"*"',
      destination_port_range: '"587"',
      source_address_prefix: '"*"',
      destination_address_prefix: '"*"',
      ...settings,
    })
      .filter(([, value]) => value !== '')
      .map(([key, value]) => `    ${key} = ${value}`);
    return `  security_rule {\n${lines.join('\n')}\n  }`;
  }

  function nsg(...rules: string[]): string {
    return `resource "${NSG}" "probe" {\n  name = "probe-nsg"\n${rules.join('\n')}\n}\n`;
  }

  function denying(root: string, children: Readonly<Record<string, string>> = {}): string[] {
    return readEgress(treeFromText(root, children)).denying;
  }

  function routed(root: string): string[] {
    return readEgress(treeFromText(root, {})).routeTables;
  }

  it.each<RuleCase>([
    { why: 'outbound TCP 587', settings: {} },
    { why: 'outbound TCP 465', settings: { destination_port_range: '"465"' } },
    { why: 'any port', settings: { destination_port_range: '"*"' } },
    { why: 'a range that holds 587', settings: { destination_port_range: '"500-600"' } },
    { why: 'a range that holds 465', settings: { destination_port_range: '"400-470"' } },
    {
      why: 'a list that holds 465',
      settings: { destination_port_range: '', destination_port_ranges: '["443", "465"]' },
    },
    { why: 'any protocol', settings: { protocol: '"*"' } },
    { why: 'lower-case values', settings: { direction: '"outbound"', access: '"deny"' } },
    { why: 'a port that is not a literal', settings: { destination_port_range: 'var.port' } },
    { why: 'an access that is not a literal', settings: { access: 'var.access' } },
  ])('finds a rule that denies $why', ({ settings }) => {
    expect(denying(nsg(rule('probe', settings)))).toEqual([
      'infra (root): azurerm_network_security_group.probe probe',
    ]);
  });

  it.each<RuleCase>([
    { why: 'an inbound deny on 587', settings: { direction: '"Inbound"' } },
    { why: 'an outbound allow on 587', settings: { access: '"Allow"' } },
    { why: 'an outbound UDP deny on 587', settings: { protocol: '"Udp"' } },
    { why: 'an outbound deny on 443', settings: { destination_port_range: '"443"' } },
    {
      why: 'an outbound deny on a range without 587 or 465',
      settings: { destination_port_range: '"588-1000"' },
    },
    { why: 'an outbound deny on port 25', settings: { destination_port_range: '"25"' } },
  ])('passes $why', ({ settings }) => {
    expect(denying(nsg(rule('probe', settings)))).toEqual([]);
  });

  it('finds a standalone azurerm_network_security_rule in a module', () => {
    const text = `resource "${NSG_RULE}" "deny_smtp" {\n  name = "deny-smtp"\n  direction = "Outbound"\n  access = "Deny"\n  protocol = "Tcp"\n  destination_port_range = "465"\n}\n`;
    expect(denying('', { './modules/network': text })).toEqual([
      './modules/network: azurerm_network_security_rule.deny_smtp',
    ]);
  });

  it.each(TARGET_SUBNETS)('finds a route table on the inline %s subnet', (name) => {
    const text = `resource "${VNET}" "this" {\n  subnet {\n    name = "${name}"\n    route_table_id = azurerm_route_table.egress.id\n  }\n}\n`;
    expect(routed(text)).toEqual([`infra (root): azurerm_virtual_network.this subnet ${name}`]);
  });

  it('finds a route table on an azurerm_subnet named cloud-shell, and on a subnet whose name is not a literal', () => {
    const text = [
      `resource "${SUBNET}" "shell" {\n  name = "cloud-shell"\n  route_table_id = "rt"\n}\n`,
      `resource "${SUBNET}" "other" {\n  name = var.subnet_name\n  route_table_id = "rt"\n}\n`,
    ].join('\n');
    expect(routed(text)).toHaveLength(2);
  });

  it('finds a route table association to a target subnet, or to a subnet it cannot tell', () => {
    const text = [
      `resource "${ROUTE_ASSOCIATION}" "apps" {\n  subnet_id = module.network.container_apps_subnet_id\n  route_table_id = "rt"\n}\n`,
      `resource "${ROUTE_ASSOCIATION}" "unknown" {\n  subnet_id = var.subnet_id\n  route_table_id = "rt"\n}\n`,
    ].join('\n');
    expect(routed(text)).toHaveLength(2);
  });

  it('passes a route table on the database or private-endpoints subnet, and the target subnets without one', () => {
    const text = [
      `resource "${VNET}" "this" {`,
      '  subnet {\n    name = "container-apps"\n  }',
      '  subnet {\n    name = "cloud-shell"\n  }',
      '  subnet {\n    name = "database"\n    route_table_id = "rt"\n  }',
      '}',
      `resource "${ROUTE_ASSOCIATION}" "db" {\n  subnet_id = module.network.database_subnet_id\n  route_table_id = "rt"\n}`,
      `resource "${ROUTE_ASSOCIATION}" "pe" {\n  subnet_id = module.network.private_endpoints_subnet_id\n  route_table_id = "rt"\n}`,
      '',
    ].join('\n');
    const result = readEgress(treeFromText(text, {}));
    expect(result.routeTables).toEqual([]);
    expect(result.targetSubnets).toEqual([
      'infra (root): container-apps',
      'infra (root): cloud-shell',
    ]);
  });
});

/*
 * `004` task 9.3 (design D1, D11): the worker calls `api.github.com` and nothing calls the worker.
 * The network does not limit the egress of the Container Apps subnet by name (`046`), so the list of
 * hosts is of the code; the database, the vault and the collector already admit that whole subnet
 * (TAYZU_NET_002, TAYZU_NET_004 and TAYZU_NET_007 above). The workflows worker (`006` D9) calls the
 * addresses that a tenant writes, and checks in its code that each one is public.
 */
describe.each(WORKERS)('infra: the network of $app (004 task 9.3, 006 task 10.4)', ({ app }) => {
  it('What the worker can reach: the subnet of the apps, with 443, 5432 and no route that takes it away', () => {
    // The worker takes the network of its environment, the one of the API.
    const worker = appBlock(containersModule(), app);
    expect(attribute(worker.body, 'container_app_environment_id')?.source).toBe(
      'azurerm_container_app_environment.this.id',
    );
    const reading = readEgress(loadInfraTree(), [443, 5432]);
    expect(reading.denying, 'NSG rules that deny outbound TCP 443 or 5432').toEqual([]);
    expect(reading.routeTables).toEqual([]);
  });
});
