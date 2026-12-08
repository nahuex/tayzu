/**
 * `046` task 4.5 (design D1, D2, D3; N7; Resolved decisions Q5, Q25, Q34 and Q51): Front
 * Door, the WAF and the custom domain. Scenario "The edge filters and limits traffic"
 * (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** an environment's IaC is statically checked
 * - **THEN** the Front Door security policy is in prevention mode with managed rules,
 *   rate-limit rules and body inspection, the route is HTTPS only with a fixed origin host
 *   and no default domain, and the custom domain refuses TLS below 1.2
 *
 * Its requirement, "Only the edge is public": "The only public endpoint of an environment
 * MUST be its Front Door endpoint, with a web application firewall policy in prevention
 * mode that applies managed rules and rate-limit rules, including a rule for the hashed
 * assets and the root build files, inspection of request bodies, a minimum TLS version of
 * 1.2 on the custom domain, HTTPS only towards the client and the origin, a fixed origin
 * host and no default Front Door domain. The Container Apps environment MUST be internal
 * and reachable from Front Door only through Private Link".
 *
 * ## Contract (red phase: the root declares no edge resource yet)
 *
 * - Task 4.5's policies, YAML under `infra/__fixtures__/checkov` (D2), each with its rule
 *   and the design line in its header:
 *   - `TAYZU_EDGE_001`: Front Door Premium (D3 "Front Door Premium, one endpoint");
 *   - `TAYZU_EDGE_002`: every origin is a Private Link origin, `target_type =
 *     "managedEnvironments"`, to the Container Apps environment, in the region (D3, Q25);
 *   - `TAYZU_EDGE_003`: the WAF policy in `Prevention` mode with
 *     `request_body_check_enabled = true`, `Microsoft_DefaultRuleSet` 2.2 (Block) and
 *     `Microsoft_BotManagerRuleSet` 1.1 (task 1.2's versions, design Context), and the
 *     security policy attaching it to the custom domain for `/*` (D3);
 *   - `TAYZU_EDGE_004`: the global rate-limit rule (every request) and the stricter rule for
 *     `/assets/` and the root build files, both `Block` per minute (D3, Q34);
 *   - `TAYZU_EDGE_005`: the custom domain has a managed certificate and
 *     `minimum_version = "TLS12"`, its Azure DNS zone, its `_dnsauth` TXT record, and a
 *     CNAME or alias A record to the endpoint (D3);
 *   - `TAYZU_EDGE_006`: the route accepts HTTP only to redirect it, forwards `HttpsOnly`,
 *     has `link_to_default_domain = false` and the custom domain; the origin checks the
 *     certificate name and has the API app's host name as `host_name` and
 *     `origin_host_header` (D3, N7).
 * - Zero failed checks for each of the six policies with each environment's variables file.
 * - Not vacuous: with each environment's variables file, each policy passes at least one
 *   resource of each type it is about (Checkov ignores an unknown `--check` id, and reports
 *   nothing for a resource it cannot evaluate).
 * - "One endpoint" (D3), a count no YAML check expresses: `TAYZU_EDGE_001` evaluates
 *   exactly one Front Door profile and exactly one endpoint.
 * - "Values are per-environment variables" (D3, Q34; D1 "Environment differences are
 *   variables only: [...] WAF thresholds"), which a value check cannot see: each
 *   environment is scanned again with a copy of its variables file whose two thresholds
 *   are sentinel values no environment has, against the fixture policy
 *   `__fixtures__/checkov-edge-004/sentinel-checks/TAYZU_EDGE_904.yaml`, which requires
 *   each sentinel on its own rule. A literal threshold, or the two variables swapped,
 *   fails it. The values themselves (1 000 and 300) are `infra-environments.test.ts`.
 * - The assets rule's paths follow the application: `TAYZU_EDGE_004` names exactly
 *   `/assets/` and `/<name>` for each name of `ROOT_BUILD_FILES` (`web-static.ts`).
 * - Self-tests over `__fixtures__/checkov-edge-00{1..6}/` (never part of `infra/`): each
 *   policy fails each bad resource and passes each good one; `TAYZU_EDGE_005` reports
 *   neither the zone's unrelated records; the sentinel policy passes the rules fed by the
 *   variables and fails literal and swapped thresholds.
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
import { ROOT_BUILD_FILES } from './web-static.js';

const EDGE_POLICIES = [
  {
    id: 'TAYZU_EDGE_001',
    about: 'Front Door Premium and its endpoint',
    types: ['azurerm_cdn_frontdoor_profile', 'azurerm_cdn_frontdoor_endpoint'],
  },
  {
    id: 'TAYZU_EDGE_002',
    about: 'a Private Link origin to the environment',
    types: ['azurerm_cdn_frontdoor_origin'],
  },
  {
    id: 'TAYZU_EDGE_003',
    about: 'the WAF policy and the security policy',
    types: ['azurerm_cdn_frontdoor_firewall_policy', 'azurerm_cdn_frontdoor_security_policy'],
  },
  {
    id: 'TAYZU_EDGE_004',
    about: 'the global and the assets rate-limit rules',
    types: ['azurerm_cdn_frontdoor_firewall_policy'],
  },
  {
    id: 'TAYZU_EDGE_005',
    about: 'the custom domain, its certificate, TLS and DNS records',
    types: ['azurerm_cdn_frontdoor_custom_domain', 'azurerm_cdn_frontdoor_endpoint'],
  },
  {
    id: 'TAYZU_EDGE_006',
    about: 'the HTTPS-only route and the origin host',
    types: ['azurerm_cdn_frontdoor_route', 'azurerm_cdn_frontdoor_origin'],
  },
] as const;

type EdgePolicyId = (typeof EDGE_POLICIES)[number]['id'];

const EDGE_POLICY_IDS: readonly EdgePolicyId[] = EDGE_POLICIES.map(({ id }) => id);

/**
 * The root variables of the two thresholds (D1, D3, Q34), the keys of each
 * `infra/environments/<env>.tfvars.json` (`infra-environments.test.ts`).
 */
const THRESHOLD_VARIABLES = {
  global: 'waf_global_rate_limit_threshold',
  assets: 'waf_assets_rate_limit_threshold',
} as const;

/** Threshold values no environment has; `TAYZU_EDGE_904.yaml` requires each on its rule. */
const SENTINEL_THRESHOLDS = { global: 987654, assets: 456789 } as const;

const SENTINEL_POLICY = 'TAYZU_EDGE_904';

const FIXTURES_ROOT = fileURLToPath(new URL('./__fixtures__/', import.meta.url));
const SENTINEL_CHECKS_DIR = join(FIXTURES_ROOT, 'checkov-edge-004', 'sentinel-checks');
const SENTINEL_POLICY_PATH = join(SENTINEL_CHECKS_DIR, `${SENTINEL_POLICY}.yaml`);
const ASSETS_POLICY_PATH = join(CHECKOV_EXTERNAL_CHECKS_DIR, 'TAYZU_EDGE_004.yaml');

/** Each Checkov container takes about 10 s to start; the runs go in parallel. */
const CHECKOV_TIMEOUT_MS = 300_000;

const ENVIRONMENTS = environmentVarFiles();
const environmentNames = ENVIRONMENTS.map(({ environment }) => environment);

function fixtureDir(policy: EdgePolicyId): string {
  return join(FIXTURES_ROOT, `checkov-edge-${policy.slice(-3)}`);
}

function unsafeKey(): never {
  throw new Error('a variables file holds an unsafe key (__proto__, constructor or prototype)');
}

/**
 * A copy of a variables file with the two thresholds set to the sentinel values, written
 * under `dir`. The keys are set whether or not the file already has them: a file without
 * them is reported by the sentinel run (nothing passes) and by `infra-environments.test.ts`.
 */
function writeSentinelVarFile(source: string, dir: string): string {
  const copy = safeCopy(JSON.parse(readFileSync(source, 'utf8')) as unknown, unsafeKey);
  if (!isRecord(copy)) throw new Error(`${source} is not a JSON object`);
  const target = join(dir, basename(source).replace(/\.tfvars\.json$/, '.sentinel.tfvars.json'));
  writeFileSync(
    target,
    JSON.stringify({
      ...copy,
      [THRESHOLD_VARIABLES.global]: SENTINEL_THRESHOLDS.global,
      [THRESHOLD_VARIABLES.assets]: SENTINEL_THRESHOLDS.assets,
    }),
  );
  return target;
}

/**
 * The resource type of a Checkov address: the segment before the resource name, for
 * example `azurerm_cdn_frontdoor_route` in `module.edge.azurerm_cdn_frontdoor_route.api[0]`.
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

/** The `match_values` paths of `TAYZU_EDGE_004`'s assets rule (`[?(@ == '/...')]`). */
function assetsRulePaths(policyText: string): string[] {
  const paths = new Set<string>();
  for (const match of policyText.matchAll(/match_values\[\?\(@ == '([^']+)'\)\]/g)) {
    if (match[1] !== undefined) paths.add(match[1]);
  }
  return [...paths].sort();
}

let scratch = '';
const edgeRuns = new Map<string, CheckovReport>();
const sentinelRuns = new Map<string, CheckovReport>();
const edgeFixtureRuns = new Map<EdgePolicyId, CheckovReport>();
let sentinelFixtureRun: CheckovReport | undefined;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'tayzu-checkov-edge-'));
  const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
    const [real, sentinel] = await Promise.all([
      runCheckov({ checks: EDGE_POLICY_IDS, varFile: path }),
      runCheckov({
        checks: [SENTINEL_POLICY],
        varFile: writeSentinelVarFile(path, scratch),
        externalChecksDir: SENTINEL_CHECKS_DIR,
      }),
    ]);
    edgeRuns.set(environment, real);
    sentinelRuns.set(environment, sentinel);
  });
  const fixtureRuns = EDGE_POLICY_IDS.map(async (policy) => {
    const directory = fixtureDir(policy);
    edgeFixtureRuns.set(
      policy,
      await runCheckov({
        checks: [policy],
        varFile: join(directory, 'fixture.tfvars.json'),
        directory,
      }),
    );
  });
  const sentinelFixture = (async () => {
    const directory = fixtureDir('TAYZU_EDGE_004');
    sentinelFixtureRun = await runCheckov({
      checks: [SENTINEL_POLICY],
      varFile: writeSentinelVarFile(join(directory, 'fixture.tfvars.json'), scratch),
      directory,
      externalChecksDir: SENTINEL_CHECKS_DIR,
    });
  })();
  await Promise.all([...environmentRuns, ...fixtureRuns, sentinelFixture]);
}, CHECKOV_TIMEOUT_MS);

afterAll(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
});

function edgeRun(environment: string): CheckovReport {
  const found = edgeRuns.get(environment);
  if (found === undefined)
    throw new Error(`no Checkov run of the edge policies for ${environment}`);
  return found;
}

function sentinelRun(environment: string): CheckovPolicyOutcome {
  const found = sentinelRuns.get(environment);
  if (found === undefined) throw new Error(`no sentinel Checkov run for ${environment}`);
  return outcomeOf(found, SENTINEL_POLICY);
}

function edgeFixture(policy: EdgePolicyId): CheckovPolicyOutcome {
  const report = edgeFixtureRuns.get(policy);
  if (report === undefined) throw new Error(`no Checkov run of the ${policy} fixture`);
  return outcomeOf(report, policy);
}

function sentinelFixture(): CheckovPolicyOutcome {
  if (sentinelFixtureRun === undefined) throw new Error('no sentinel run of the 004 fixture');
  return outcomeOf(sentinelFixtureRun, SENTINEL_POLICY);
}

const environmentPolicyPairs = environmentNames.flatMap((environment) =>
  EDGE_POLICIES.map((policy) => ({ environment, ...policy })),
);

describe('infra: the edge filters and limits traffic (046 D3, N7, Q34)', () => {
  it.each(EDGE_POLICY_IDS)('%s is a policy registered under infra/__fixtures__/checkov', (id) => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${id} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(id);
  });

  it.each(environmentPolicyPairs)(
    '$environment: zero failed $id checks ($about) with the environment variables file',
    ({ environment, id }) => {
      const outcome = outcomeOf(edgeRun(environment), id);
      expect(outcome.failed.map(describeResult), `resources failing ${id}`).toEqual([]);
    },
  );

  it.each(environmentPolicyPairs)(
    '$environment: $id evaluates at least one resource of each type it is about ($about)',
    ({ environment, id, types }) => {
      const outcome = outcomeOf(edgeRun(environment), id);
      for (const type of types) {
        expect(
          ofType(outcome.passed, type).map(describeResult),
          `${id} passed no ${type}: it ran vacuously (not registered, or the root declares none)`,
        ).not.toEqual([]);
      }
    },
  );

  it.each(environmentNames)(
    '%s: the edge is one Front Door profile with one endpoint (TAYZU_EDGE_001)',
    (environment) => {
      const outcome = outcomeOf(edgeRun(environment), 'TAYZU_EDGE_001');
      const evaluated = [...outcome.passed, ...outcome.failed];
      expect(
        ofType(evaluated, 'azurerm_cdn_frontdoor_profile').map(describeResult),
        'Front Door profiles',
      ).toHaveLength(1);
      expect(
        ofType(evaluated, 'azurerm_cdn_frontdoor_endpoint').map(describeResult),
        'Front Door endpoints',
      ).toHaveLength(1);
    },
  );

  it.each(environmentNames)(
    '%s: each rate-limit rule takes its threshold from its own environment variable',
    (environment) => {
      const outcome = sentinelRun(environment);
      expect(
        outcome.failed.map(describeResult),
        `WAF policies whose rate-limit thresholds do not follow ${THRESHOLD_VARIABLES.global} ` +
          `and ${THRESHOLD_VARIABLES.assets} (they keep a literal, or read the other variable)`,
      ).toEqual([]);
      expect(
        ofType(outcome.passed, 'azurerm_cdn_frontdoor_firewall_policy').map(describeResult),
        `no WAF policy took the sentinel thresholds of ${THRESHOLD_VARIABLES.global} and ` +
          `${THRESHOLD_VARIABLES.assets}: the root does not pass them to its rate-limit rules`,
      ).not.toEqual([]);
    },
  );

  it("the assets rule names exactly /assets/ and the application's root build files", () => {
    const expected = ['/assets/', ...Object.keys(ROOT_BUILD_FILES).map((name) => `/${name}`)];
    expect(assetsRulePaths(readFileSync(ASSETS_POLICY_PATH, 'utf8'))).toEqual(expected.sort());
  });

  it('the sentinel policy requires the sentinel values this test writes', () => {
    const text = readFileSync(SENTINEL_POLICY_PATH, 'utf8');
    expect(text).toContain(`id: '${SENTINEL_POLICY}'`);
    expect(text).toContain(
      `@.match_condition.operator == 'Any' & @.rate_limit_threshold == ${String(SENTINEL_THRESHOLDS.global)})]`,
    );
    expect(text).toContain(
      `@.match_condition.match_variable == 'RequestUri' & @.rate_limit_threshold == ${String(SENTINEL_THRESHOLDS.assets)})]`,
    );
  });
});

interface SelfTestCase {
  readonly resource: string;
  readonly why: string;
}

/** Each policy's fixture: the resources it must pass and the ones it must fail. */
const SELF_TESTS: Record<
  EdgePolicyId,
  { readonly passes: readonly SelfTestCase[]; readonly fails: readonly SelfTestCase[] }
> = {
  TAYZU_EDGE_001: {
    passes: [
      { resource: 'azurerm_cdn_frontdoor_profile.premium', why: 'Front Door Premium' },
      {
        resource: 'azurerm_cdn_frontdoor_endpoint.default_enabled',
        why: "an endpoint left enabled by the provider's default",
      },
      { resource: 'azurerm_cdn_frontdoor_endpoint.enabled', why: 'an endpoint enabled explicitly' },
    ],
    fails: [
      { resource: 'azurerm_cdn_frontdoor_profile.standard', why: 'Front Door Standard' },
      { resource: 'azurerm_frontdoor.classic', why: 'the classic Front Door' },
      { resource: 'azurerm_cdn_frontdoor_endpoint.disabled', why: 'a disabled endpoint' },
    ],
  },
  TAYZU_EDGE_002: {
    passes: [
      {
        resource: 'azurerm_cdn_frontdoor_origin.private_link',
        why: 'a Private Link origin to the environment, through a module output',
      },
    ],
    fails: [
      { resource: 'azurerm_cdn_frontdoor_origin.public', why: 'a public origin' },
      {
        resource: 'azurerm_cdn_frontdoor_origin.other_target_type',
        why: 'a Private Link origin of target type sites',
      },
      {
        resource: 'azurerm_cdn_frontdoor_origin.other_target',
        why: 'a Private Link origin to a storage account',
      },
      {
        resource: 'azurerm_cdn_frontdoor_origin.literal_target',
        why: 'a Private Link origin to a literal resource id',
      },
      {
        resource: 'azurerm_cdn_frontdoor_origin.other_region',
        why: 'a Private Link origin in westeurope',
      },
    ],
  },
  TAYZU_EDGE_003: {
    passes: [
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.prevention',
        why: 'prevention, body inspection, DRS 2.2 (Block) and bot manager 1.1',
      },
      {
        resource: 'azurerm_cdn_frontdoor_security_policy.custom_domain',
        why: 'the WAF policy on the custom domain for /*',
      },
    ],
    fails: [
      { resource: 'azurerm_cdn_frontdoor_firewall_policy.detection', why: 'detection mode' },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.body_check_off',
        why: 'body inspection off',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.body_check_unset',
        why: "body inspection left to the provider's default",
      },
      { resource: 'azurerm_cdn_frontdoor_firewall_policy.disabled', why: 'a disabled policy' },
      { resource: 'azurerm_cdn_frontdoor_firewall_policy.standard', why: 'the Standard tier' },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.no_default_rule_set',
        why: 'no Microsoft_DefaultRuleSet',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.default_rule_set_other_version',
        why: 'Microsoft_DefaultRuleSet 1.1',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.default_rule_set_log',
        why: 'Microsoft_DefaultRuleSet with action Log',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.no_bot_rule_set',
        why: 'no Microsoft_BotManagerRuleSet',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.bot_rule_set_other_version',
        why: 'Microsoft_BotManagerRuleSet 1.0',
      },
      {
        resource: 'azurerm_cdn_frontdoor_security_policy.some_paths',
        why: 'the WAF policy on /v1/* only',
      },
      {
        resource: 'azurerm_cdn_frontdoor_security_policy.other_domain',
        why: 'the WAF policy on a domain the IaC does not declare',
      },
      {
        resource: 'azurerm_cdn_frontdoor_security_policy.other_firewall_policy',
        why: 'a firewall policy the IaC does not declare',
      },
    ],
  },
  TAYZU_EDGE_004: {
    passes: [
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.from_variables',
        why: 'both rules, thresholds from the root variables',
      },
      {
        resource: 'module.edge.azurerm_cdn_frontdoor_firewall_policy.this',
        why: 'both rules in a module fed the root variables',
      },
    ],
    fails: [
      { resource: 'azurerm_cdn_frontdoor_firewall_policy.no_rules', why: 'no rate-limit rule' },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.no_global_rule',
        why: 'only the assets rule',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.no_assets_rule',
        why: 'only the global rule',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.global_log_only',
        why: 'a global rule with action Log',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.global_five_minutes',
        why: 'a global rule over 5 minutes',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.global_narrowed',
        why: 'a global rule narrowed by a second condition',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.global_negated',
        why: 'a global rule whose condition is negated',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.global_match_rule',
        why: 'the global rule as a match rule',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.global_disabled',
        why: 'a disabled global rule',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.assets_without_root_files',
        why: 'an assets rule without the root build files',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.assets_without_favicon',
        why: 'an assets rule without /favicon.svg',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.assets_extra_value',
        why: 'an assets rule also matching /',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.assets_begins_with',
        why: 'an assets rule with operator BeginsWith',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.assets_query_string',
        why: 'an assets rule on the query string',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.assets_negated',
        why: 'an assets rule whose condition is negated',
      },
      {
        resource: 'azurerm_cdn_frontdoor_firewall_policy.assets_disabled',
        why: 'a disabled assets rule',
      },
    ],
  },
  TAYZU_EDGE_005: {
    passes: [
      {
        resource: 'azurerm_cdn_frontdoor_custom_domain.managed',
        why: 'a managed certificate, TLS12, its zone and its _dnsauth record',
      },
      {
        resource: 'azurerm_cdn_frontdoor_endpoint.cname',
        why: 'an endpoint a CNAME record routes to',
      },
      {
        resource: 'azurerm_cdn_frontdoor_endpoint.apex',
        why: 'an endpoint an alias A record routes to',
      },
    ],
    fails: [
      {
        resource: 'azurerm_cdn_frontdoor_custom_domain.data_zone',
        why: 'a zone read through a data source, not declared by the root',
      },
      {
        resource: 'azurerm_cdn_frontdoor_custom_domain.customer_certificate',
        why: 'a customer certificate',
      },
      {
        resource: 'azurerm_cdn_frontdoor_custom_domain.tls_default',
        why: "the minimum TLS version left to the provider's default",
      },
      { resource: 'azurerm_cdn_frontdoor_custom_domain.no_zone', why: 'no Azure DNS zone' },
      {
        resource: 'azurerm_cdn_frontdoor_custom_domain.literal_zone',
        why: 'a literal zone id the IaC does not declare',
      },
      {
        resource: 'azurerm_cdn_frontdoor_custom_domain.no_validation_record',
        why: 'no _dnsauth validation record',
      },
      {
        resource: 'azurerm_cdn_frontdoor_endpoint.unrouted',
        why: 'an endpoint no DNS record routes to',
      },
    ],
  },
  TAYZU_EDGE_006: {
    passes: [
      {
        resource: 'azurerm_cdn_frontdoor_route.https_only',
        why: 'HTTPS only with a redirect, HttpsOnly, no default domain, the custom domain',
      },
      {
        resource: 'azurerm_cdn_frontdoor_origin.api_host_name',
        why: "the API app's host name from its name and the environment's default domain",
      },
      {
        resource: 'azurerm_cdn_frontdoor_origin.api_fqdn',
        why: "the API app's ingress FQDN read from the app",
      },
    ],
    fails: [
      {
        resource: 'azurerm_cdn_frontdoor_route.no_http_redirect',
        why: 'plain HTTP refused instead of redirected',
      },
      {
        resource: 'azurerm_cdn_frontdoor_route.http_served',
        why: 'plain HTTP served without a redirect',
      },
      {
        resource: 'azurerm_cdn_frontdoor_route.match_request',
        why: 'forwarding protocol MatchRequest',
      },
      {
        resource: 'azurerm_cdn_frontdoor_route.http_to_origin',
        why: 'forwarding protocol HttpOnly',
      },
      {
        resource: 'azurerm_cdn_frontdoor_route.forwarding_default',
        why: "the forwarding protocol left to the provider's default",
      },
      {
        resource: 'azurerm_cdn_frontdoor_route.default_domain',
        why: 'link_to_default_domain = true',
      },
      {
        resource: 'azurerm_cdn_frontdoor_route.default_domain_unset',
        why: "the default domain left to the provider's default",
      },
      { resource: 'azurerm_cdn_frontdoor_route.disabled', why: 'a disabled route' },
      {
        resource: 'azurerm_cdn_frontdoor_route.no_custom_domain',
        why: 'no custom domain',
      },
      {
        resource: 'azurerm_cdn_frontdoor_origin.no_name_check',
        why: 'the certificate name check off',
      },
      {
        resource: 'azurerm_cdn_frontdoor_origin.host_header_unset',
        why: 'no fixed origin host header',
      },
      {
        resource: 'azurerm_cdn_frontdoor_origin.host_header_other_app',
        why: "the collector's host name as host header",
      },
      {
        resource: 'azurerm_cdn_frontdoor_origin.host_name_other_app',
        why: "the collector's host name as host name",
      },
      {
        resource: 'azurerm_cdn_frontdoor_origin.host_header_literal',
        why: 'a literal host header',
      },
      {
        resource: 'azurerm_cdn_frontdoor_origin.latest_revision',
        why: "one revision's FQDN",
      },
    ],
  },
};

const selfTestPasses = EDGE_POLICY_IDS.flatMap((policy) =>
  SELF_TESTS[policy].passes.map((testCase) => ({ policy, ...testCase })),
);
const selfTestFails = EDGE_POLICY_IDS.flatMap((policy) =>
  SELF_TESTS[policy].fails.map((testCase) => ({ policy, ...testCase })),
);

describe('infra: the edge policies are not vacuous (self-tests over __fixtures__/checkov-edge-00*)', () => {
  it.each(selfTestPasses)('$policy passes $resource: $why', ({ policy, resource }) => {
    const outcome = edgeFixture(policy);
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(selfTestFails)('$policy fails $resource: $why', ({ policy, resource }) => {
    const outcome = edgeFixture(policy);
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });

  it.each([
    'azurerm_dns_txt_record.spf',
    'azurerm_dns_cname_record.dkim',
    'azurerm_dns_txt_record.managed_validation',
    'azurerm_dns_zone.public',
  ])('TAYZU_EDGE_005 reports neither pass nor failure for the record or zone %s', (resource) => {
    const outcome = edgeFixture('TAYZU_EDGE_005');
    expect(resources([...outcome.passed, ...outcome.failed])).not.toContain(resource);
  });

  it.each([
    {
      resource: 'azurerm_cdn_frontdoor_firewall_policy.from_variables',
      why: 'thresholds from the root variables',
    },
    {
      resource: 'module.edge.azurerm_cdn_frontdoor_firewall_policy.this',
      why: 'thresholds from the root variables through a module',
    },
  ])('the sentinel run passes $resource: $why', ({ resource }) => {
    const outcome = sentinelFixture();
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each([
    {
      resource: 'azurerm_cdn_frontdoor_firewall_policy.literal_thresholds',
      why: "literal thresholds equal to Q34's values",
    },
    {
      resource: 'azurerm_cdn_frontdoor_firewall_policy.swapped_variables',
      why: "each rule reading the other rule's variable",
    },
  ])('the sentinel run fails $resource: $why', ({ resource }) => {
    const outcome = sentinelFixture();
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });

  it('TAYZU_EDGE_004 alone passes literal and swapped thresholds, which only the sentinel run fails', () => {
    // A value check cannot see "from variables", which is why the sentinel run exists.
    const outcome = edgeFixture('TAYZU_EDGE_004');
    expect(resources(outcome.passed)).toEqual(
      expect.arrayContaining([
        'azurerm_cdn_frontdoor_firewall_policy.literal_thresholds',
        'azurerm_cdn_frontdoor_firewall_policy.swapped_variables',
      ]),
    );
  });

  it('the assets-paths reader finds the paths of a policy text', () => {
    expect(
      assetsRulePaths(
        "x.match_values[?(@ == '/assets/')]\ny.match_values[?(@ == '/a.js')]\nmatch_values[3]",
      ),
    ).toEqual(['/a.js', '/assets/']);
  });
});
