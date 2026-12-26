/**
 * `046` task 4.1 (design D1, D5, D10, D16; N10; Resolved decisions Q2, Q3, Q23, Q35, Q45 and
 * Q53): the environment files hold only the declared differences. Scenario "Both
 * environments validate from the same root" (`specs/platform-deployment/spec.md`), at the
 * data level:
 *
 * - **WHEN** CI validates the root and runs the static checks with each environment's
 *   variables file, with no Azure credentials
 * - **THEN** both pass, and every resource that has a location takes it from the
 *   environment's region variable
 *
 * Its requirement, "Each environment is declared as code from one root": "one OpenTofu root
 * shared by every environment, with one variables file per environment, `sandbox` and
 * `production`, and no other difference between environments than those variables. Every
 * resource of an environment MUST be in the one region its variables name."
 *
 * The resource half ("every resource that has a location takes it from the region
 * variable") is Checkov policy `TAYZU_NET_006` of task 4.3, in `infra-network.test.ts`.
 * This file reads `infra/environments/<env>.tfvars.json` (Q23: "Environments, workloads
 * and alerts as JSON read by the HCL and tested by Vitest").
 *
 * ## Contract (red phase: the files hold only `environment` and `region`)
 *
 * - `infra/environments/` holds exactly `sandbox.tfvars.json` and
 *   `production.tfvars.json` (Q2, the requirement's "one variables file per environment").
 *   Each is a JSON object, parsed into null-prototype objects with `__proto__`,
 *   `constructor` and `prototype` rejected at every depth (`scripts/ci/safe-json.ts`).
 * - Both files have the same set of keys, and their values differ only in the keys of
 *   `DECLARED_DIFFERENCES`. D1: "Environment differences are variables only: region, HA,
 *   replica ceilings, WAF thresholds, the Defender toggle (D16), the Activity Log export
 *   toggle (D10, Q45) and `workload_secrets_ready` (D5, N10)." `environment` is the
 *   environment's own name and equals the file's base name.
 * - Each file names exactly one region in `region`, a single string from the allowed list,
 *   and no other key names a region or location. D1 and Q53: "one EU region for every
 *   resource, **North Europe** (`northeurope`)".
 * - `workload_secrets_ready` is what `__fixtures__/rollout-stages.ts` declares for each
 *   environment (`049` D4), `false` in both until `049` Part B. D5: the secret-scoped assignments, apps
 *   and jobs are created "only when the per-environment variable `workload_secrets_ready`
 *   is true (default `false`, N10), so the first apply builds the network, the data stores
 *   and the vault, and `049` flips it after setting the secret values".
 * - `activity_log_export_enabled` is `true` in both. D10: the Activity Log export is
 *   "behind `activity_log_export_enabled` (default `true`, the Q35 pattern, ...)".
 * - `defender_plans_enabled` is `true` in both (task 8.9). D16: the plans are "behind
 *   `var.defender_plans_enabled` (default `true`)"; Q35: "on by default; `049` turns it off if
 *   Visma's landing zone already manages it", so `049`, not `046`, changes a file's value.
 * - Neither holds a required-but-uncommitted input. D1: "Values that must not be committed
 *   (the public host name, the notification addresses, the budget amounts, the Visma
 *   Connect client id) are required variables with no default, supplied in `049` as GitHub
 *   environment variables (`TF_VAR_*`)". Checked twice: no key whose name names one of
 *   these inputs, and no string value at any depth shaped like a host name, an email
 *   address, an IP address or range, or a GUID client id. A budget amount is a number like
 *   any threshold or ceiling, so it is caught by its key name only.
 * - Every key of each file is declared as a `variable` in the root's `infra/*.tf`. The
 *   files are OpenTofu variables files (`--var-file` in `scripts/ci/infra-check.sh`), and
 *   D1 says the differences "are variables only"; a key with no declaration would be a
 *   value the root never reads.
 *
 * ## Added by later tasks, not asserted here
 *
 * Each later task adds its key to `DECLARED_DIFFERENCES` when it names the variable, and
 * its value assertion to this file: the WAF thresholds' values (4.5, D3, Q34), the HA
 * variable on in production only (5.2, D4, Q7, Q53), the API replica ceilings 3 and 2
 * (6.4, D6, Q33), "Addresses are not committed" with the `sensitive = true` text rule
 * (8.8, N5; at the end of this file) and `defender_plans_enabled` per environment (8.9, D16, Q35).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { isRecord, safeCopy } from '../../../scripts/ci/safe-json.js';

import {
  attribute,
  childBlocks,
  eachBinding,
  evaluate,
  forEachInstances,
  isMap,
  loadModule,
  type HclBlock,
  type HclModule,
  type HclValue,
} from './__fixtures__/hcl-eval.js';
import {
  ROLLOUT_STAGES,
  STAGE_SWITCHES,
  stageOf,
  stageViolations,
  switchOrderViolations,
} from './__fixtures__/rollout-stages.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const INFRA_DIR = join(repoRoot, 'infra');
const ENVIRONMENTS_DIR = join(INFRA_DIR, 'environments');
const ENV_FILE_SUFFIX = '.tfvars.json';

/** Q2 and the requirement: `sandbox` and `production`, one variables file each. */
const ENVIRONMENTS = ['production', 'sandbox'] as const;
type Environment = (typeof ENVIRONMENTS)[number];

/** D1 and Q53: one region for every resource, North Europe. */
const ALLOWED_REGIONS: readonly string[] = ['northeurope'];

/**
 * The keys whose values may differ between the two files (D1). `environment` is each
 * file's own name. Tasks 4.5 (WAF thresholds), 5.2 (HA) and 6.4 (replica ceilings) add
 * their variables' names here when they name them.
 */
const DECLARED_DIFFERENCES: ReadonlySet<string> = new Set([
  'environment',
  'region',
  'defender_plans_enabled',
  'activity_log_export_enabled',
  'workload_secrets_ready',
  // Task 4.5: the WAF thresholds (D1 "WAF thresholds"; D3, Q34 "per-environment variables").
  'waf_global_rate_limit_threshold',
  'waf_assets_rate_limit_threshold',
  // Task 5.2: high availability (D1 "HA"; D4, Q7, Q53 "in production only").
  'database_high_availability_enabled',
  // Task 6.4: the API's replica ceiling (D1 "replica ceilings"; D6, Q33 "3 [...] and 2").
  'api_max_replicas',
  // `050` task 4.3: the relay port (D8). The relay's other values left the files (`049` D3).
  'smtp_port',
  // `049` D3, D4: the other two staged switches, each turned on in one environment at a time, and
  // the reset's minimum response time, a per-environment value.
  'mount_identity_routes',
  'purge_job_enabled',
  'password_reset_min_response_ms',
  // `004` task 9.3: the App of GitHub is registered for one environment at a time.
  'github_app_enabled',
]);

/**
 * `049` D3: of the relay's values only the port is committed. The exemption `050` gave the other
 * five from the key-name rule is gone: in a variables file, each is an uncommitted input.
 */
const COMMITTED_RELAY_KEYS: ReadonlySet<string> = new Set(['smtp_port']);

/**
 * `049` D3: the relay's values that a variable of `plan-<env>` supplies, never a variables file.
 * They name hosts and domains, not a person's address, so they are not N5's sensitive addresses.
 */
const UNCOMMITTED_RELAY_VARIABLES = [
  'smtp_host',
  'email_recipient_domain_allowlist',
  'email_spf_include',
  'email_dkim_records',
  'email_domain_verification_values',
] as const;

/**
 * `050` task 4.8 (design "Observability contract"): the Sev 2 email provider alert's
 * per-environment threshold is a committed number, not a notification address, although its name
 * holds `email`. Exactly this key is exempt from the key-name and address-variable rules; its
 * value is still scanned by value shape.
 */
const COMMITTED_ALERT_KEYS: ReadonlySet<string> = new Set(['email_provider_failure_threshold']);

function isCommittedKey(name: string): boolean {
  return COMMITTED_RELAY_KEYS.has(name) || COMMITTED_ALERT_KEYS.has(name);
}

/**
 * Key names that name an input D1 says is supplied at plan time and never committed: the
 * public host name, the notification addresses, the budget amounts and the Visma Connect
 * client id. Matched on the snake_case key split into words.
 */
const UNCOMMITTED_KEY_WORDS: readonly { readonly input: string; readonly words: RegExp }[] = [
  { input: 'public host name', words: /^(host|hostname|fqdn|domain)$/ },
  {
    input: 'notification address',
    words: /^(address|addresses|email|emails|mail|ip|ips|cidr|cidrs)$/,
  },
  { input: 'budget amount', words: /^(budget|budgets|amount|amounts)$/ },
  { input: 'client id', words: /^(clientid|client)$/ },
];

/** String values shaped like an input that must not be committed. */
const UNCOMMITTED_VALUE_SHAPES: readonly { readonly input: string; readonly shape: RegExp }[] = [
  { input: 'email address', shape: /[^\s@]+@[^\s@]+/ },
  { input: 'IPv4 address or range', shape: /\b\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?\b/ },
  { input: 'IPv6 address or range', shape: /\b[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7}(\/\d{1,3})?\b/i },
  { input: 'host name', shape: /\b([a-z0-9](-?[a-z0-9])*\.)+[a-z]{2,}\b/i },
  {
    input: 'client id (GUID)',
    shape: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  },
];

function unsafeKey(): never {
  throw new Error('an environment file holds an unsafe key (__proto__, constructor or prototype)');
}

function parseEnvironmentFile(text: string): Record<string, unknown> {
  const copy = safeCopy(JSON.parse(text) as unknown, unsafeKey);
  if (!isRecord(copy)) throw new Error('an environment file is not a JSON object');
  return copy;
}

function environmentPath(environment: Environment): string {
  return join(ENVIRONMENTS_DIR, `${environment}${ENV_FILE_SUFFIX}`);
}

function readEnvironment(environment: Environment): Record<string, unknown> {
  return parseEnvironmentFile(readFileSync(environmentPath(environment), 'utf8'));
}

function keysOf(record: Record<string, unknown>): string[] {
  return Object.keys(record).sort();
}

/** Every `variable "<name>"` block of the root module (`infra/*.tf`, not the modules). */
function declaredRootVariables(): Set<string> {
  const names = new Set<string>();
  for (const file of readdirSync(INFRA_DIR)) {
    if (!file.endsWith('.tf')) continue;
    const text = readFileSync(join(INFRA_DIR, file), 'utf8');
    for (const match of text.matchAll(/^\s*variable\s+"([A-Za-z_][A-Za-z0-9_-]*)"\s*\{/gm)) {
      const name = match[1];
      if (name !== undefined) names.add(name);
    }
  }
  return names;
}

/** Each key at any depth, with its path, and each string value, with its path. */
function walk(
  value: unknown,
  path: string,
  onKey: (key: string, path: string) => void,
  onString: (text: string, path: string) => void,
): void {
  if (typeof value === 'string') {
    onString(value, path);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item: unknown, index) => {
      walk(item, `${path}[${String(index)}]`, onKey, onString);
    });
    return;
  }
  if (!isRecord(value)) return;
  for (const key of Object.keys(value)) {
    const keyPath = path === '' ? key : `${path}.${key}`;
    onKey(key, keyPath);
    walk(value[key], keyPath, onKey, onString);
  }
}

/** The committed inputs D1 forbids, one line per finding, never the value itself. */
function uncommittedInputFindings(record: Record<string, unknown>): string[] {
  const findings: string[] = [];
  walk(
    record,
    '',
    (key, path) => {
      if (path === key && isCommittedKey(key)) return;
      const words = key.toLowerCase().split(/[_-]+/);
      for (const { input, words: pattern } of UNCOMMITTED_KEY_WORDS) {
        if (words.some((word) => pattern.test(word)))
          findings.push(`${path}: key names a ${input}`);
      }
    },
    (text, path) => {
      for (const { input, shape } of UNCOMMITTED_VALUE_SHAPES) {
        if (shape.test(text)) findings.push(`${path}: value shaped like a ${input}`);
      }
    },
  );
  return findings;
}

function deepEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

describe('infra/environments: both environments validate from the same root (046 D1)', () => {
  it('holds exactly one variables file per environment, sandbox and production', () => {
    const files = readdirSync(ENVIRONMENTS_DIR)
      .filter((file) => file.endsWith(ENV_FILE_SUFFIX))
      .sort();
    expect(files).toEqual(ENVIRONMENTS.map((environment) => `${environment}${ENV_FILE_SUFFIX}`));
  });

  it.each(ENVIRONMENTS)('%s: is a JSON object whose environment is its own name', (environment) => {
    const record = readEnvironment(environment);
    expect(record.environment).toBe(basename(environmentPath(environment), ENV_FILE_SUFFIX));
  });

  it('both files have the same set of keys', () => {
    expect(keysOf(readEnvironment('sandbox'))).toEqual(keysOf(readEnvironment('production')));
  });

  it('their values differ only in the keys design D1 lists', () => {
    const sandbox = readEnvironment('sandbox');
    const production = readEnvironment('production');
    const keys = new Set([...keysOf(sandbox), ...keysOf(production)]);
    const undeclared = [...keys]
      .filter((key) => !DECLARED_DIFFERENCES.has(key))
      .filter((key) => !deepEqual(sandbox[key], production[key]))
      .sort();
    expect(undeclared, 'keys whose values differ but are not a D1 difference').toEqual([]);
  });

  it.each(ENVIRONMENTS)('%s: names exactly one region, from the allowed list', (environment) => {
    const record = readEnvironment(environment);
    expect(typeof record.region, 'region is a single string').toBe('string');
    expect(ALLOWED_REGIONS).toContain(record.region);
    const otherRegionKeys: string[] = [];
    walk(
      record,
      '',
      (key, path) => {
        if (path !== 'region' && /region|location/i.test(key)) otherRegionKeys.push(path);
      },
      () => undefined,
    );
    expect(otherRegionKeys, 'no other key names a region or location').toEqual([]);
  });

  it.each(ENVIRONMENTS)(
    '%s: workload_secrets_ready is its declared stage (D5, N10; 049 D4)',
    (environment) => {
      const record = readEnvironment(environment);
      expect(Object.keys(record)).toContain('workload_secrets_ready');
      expect(record.workload_secrets_ready).toBe(stageOf(environment).workload_secrets_ready);
    },
  );

  it.each(ENVIRONMENTS)('%s: activity_log_export_enabled is true (D10, Q45)', (environment) => {
    const record = readEnvironment(environment);
    expect(Object.keys(record)).toContain('activity_log_export_enabled');
    expect(record.activity_log_export_enabled).toBe(true);
  });

  it.each(ENVIRONMENTS)('%s: defender_plans_enabled is true (D16, Q35)', (environment) => {
    const record = readEnvironment(environment);
    expect(Object.keys(record)).toContain('defender_plans_enabled');
    expect(record.defender_plans_enabled).toBe(true);
  });

  it.each(ENVIRONMENTS)(
    '%s: holds no required-but-uncommitted input (host name, addresses, budget amounts, client id)',
    (environment) => {
      expect(uncommittedInputFindings(readEnvironment(environment))).toEqual([]);
    },
  );

  it.each(ENVIRONMENTS)('%s: every key is a variable declared in infra/*.tf', (environment) => {
    const declared = declaredRootVariables();
    const undeclared = keysOf(readEnvironment(environment)).filter((key) => !declared.has(key));
    expect(undeclared, 'keys with no `variable` block in the root').toEqual([]);
  });
});

describe('infra/environments: the checks are not vacuous', () => {
  it('rejects __proto__, constructor and prototype at any depth', () => {
    expect(() => parseEnvironmentFile('{"__proto__": {"x": 1}}')).toThrow(/unsafe key/);
    expect(() => parseEnvironmentFile('{"a": {"constructor": 1}}')).toThrow(/unsafe key/);
    expect(() => parseEnvironmentFile('{"a": [{"prototype": 1}]}')).toThrow(/unsafe key/);
    expect(() => parseEnvironmentFile('[]')).toThrow(/not a JSON object/);
  });

  it('flags each kind of required-but-uncommitted input by key name', () => {
    const findings = uncommittedInputFindings({
      public_host_name: 'x',
      owner_email: 'x',
      gsoc_address: 'x',
      allowed_ip_ranges: ['x'],
      operator_cidrs: ['x'],
      monthly_budget: 100,
      budget_amount: 100,
      visma_connect_client_id: 'x',
      nested: { custom_domain: 'x' },
    });
    for (const path of [
      'public_host_name',
      'owner_email',
      'gsoc_address',
      'allowed_ip_ranges',
      'operator_cidrs',
      'monthly_budget',
      'budget_amount',
      'visma_connect_client_id',
      'nested.custom_domain',
    ]) {
      expect(
        findings.some((finding) => finding.startsWith(`${path}:`)),
        path,
      ).toBe(true);
    }
  });

  it('flags each kind of required-but-uncommitted input by value shape, at any depth', () => {
    const findings = uncommittedInputFindings({
      a: 'tayzu.example.com',
      b: 'owner@example.org',
      c: ['10.0.0.0/16'],
      d: { e: '2001:db8::/32' },
      f: '0f8fad5b-d9cb-469f-a165-70867728950e',
    });
    for (const path of ['a', 'b', 'c[0]', 'd.e', 'f']) {
      expect(
        findings.some((finding) => finding.startsWith(`${path}:`)),
        path,
      ).toBe(true);
    }
  });

  it('does not flag the declared keys and values', () => {
    expect(
      uncommittedInputFindings({
        environment: 'production',
        region: 'northeurope',
        workload_secrets_ready: false,
        activity_log_export_enabled: true,
        defender_plans_enabled: true,
      }),
    ).toEqual([]);
  });

  it('accepts the relay port, and refuses each other relay key by name, even empty, and by value (049 D3)', () => {
    expect(uncommittedInputFindings({ smtp_port: 587 })).toEqual([]);
    const empty = uncommittedInputFindings({
      smtp_host: null,
      email_recipient_domain_allowlist: [],
      email_spf_include: '',
      email_dkim_records: {},
      email_domain_verification_values: [],
    });
    for (const name of UNCOMMITTED_RELAY_VARIABLES) {
      expect(
        empty.some((finding) => finding.startsWith(`${name}: key names a `)),
        name,
      ).toBe(true);
    }
    const findings = uncommittedInputFindings({
      smtp_host: 'relay.example.test',
      email_recipient_domain_allowlist: ['example.test'],
      nested: { smtp_host: null },
    });
    for (const path of ['smtp_host', 'email_recipient_domain_allowlist[0]', 'nested.smtp_host']) {
      expect(
        findings.some((finding) => finding.startsWith(`${path}:`)),
        path,
      ).toBe(true);
    }
  });
});

/**
 * `046` task 4.5 (design D1, D3; Resolved decision Q34): the WAF thresholds' values.
 *
 * - D3: "custom rate-limit rules keyed on the socket address: a global rule (1 000
 *   requests per minute per address) and a stricter rule for the hashed assets and root
 *   build files (300 per minute) [...]; values are per-environment variables, tuned in
 *   `049` under load (Q34)". Q34: "1 000 requests per minute per address globally and 300
 *   for the hashed assets and root build files, per-environment variables tuned in `049`".
 * - D1 lists "WAF thresholds" among the environment differences, so both keys are in
 *   `DECLARED_DIFFERENCES`; today both environments hold Q34's values, and `049` changes
 *   them per environment through a reviewed change of the files and of this test.
 * - The thresholds are committed: D1's list of values that must not be committed (the
 *   public host name, the notification addresses, the budget amounts, the Visma Connect
 *   client id) does not name them.
 * - That the HCL reads them, each on its own rule, is `infra-edge.test.ts` (the sentinel
 *   run of `TAYZU_EDGE_004`).
 */
const WAF_THRESHOLDS = {
  waf_global_rate_limit_threshold: 1000,
  waf_assets_rate_limit_threshold: 300,
} as const;

type WafThresholdKey = keyof typeof WAF_THRESHOLDS;

const WAF_THRESHOLD_KEYS = Object.keys(WAF_THRESHOLDS) as WafThresholdKey[];

const environmentThresholdPairs = ENVIRONMENTS.flatMap((environment) =>
  WAF_THRESHOLD_KEYS.map((key) => ({ environment, key, expected: WAF_THRESHOLDS[key] })),
);

describe('infra/environments: the WAF thresholds (046 D1, D3, Q34)', () => {
  it.each(environmentThresholdPairs)(
    '$environment: $key is a positive integer of requests per minute',
    ({ environment, key }) => {
      const record = readEnvironment(environment);
      expect(Object.keys(record), `${key} is not in ${environment}${ENV_FILE_SUFFIX}`).toContain(
        key,
      );
      const value = record[key];
      expect(typeof value, `${key} is a number`).toBe('number');
      expect(Number.isSafeInteger(value), `${key} is an integer`).toBe(true);
      expect(value as number).toBeGreaterThan(0);
    },
  );

  it.each(environmentThresholdPairs)(
    "$environment: $key is Q34's value, $expected",
    ({ environment, key, expected }) => {
      expect(readEnvironment(environment)[key]).toBe(expected);
    },
  );

  it.each(ENVIRONMENTS)('%s: the assets rule is stricter than the global rule', (environment) => {
    const record = readEnvironment(environment);
    const global = record.waf_global_rate_limit_threshold;
    const assets = record.waf_assets_rate_limit_threshold;
    expect(typeof global, 'waf_global_rate_limit_threshold is a number').toBe('number');
    expect(typeof assets, 'waf_assets_rate_limit_threshold is a number').toBe('number');
    expect(assets as number).toBeLessThan(global as number);
  });

  it('the thresholds are declared differences (D1 "WAF thresholds")', () => {
    for (const key of WAF_THRESHOLD_KEYS) expect(DECLARED_DIFFERENCES.has(key), key).toBe(true);
  });

  it('the threshold keys and values are not flagged as uncommitted inputs', () => {
    expect(uncommittedInputFindings({ ...WAF_THRESHOLDS })).toEqual([]);
  });
});

/**
 * `046` task 5.2 (design D1, D4; Resolved decisions Q7 and Q53): high availability by
 * environment, at the data level. Scenario "High availability differs by environment"
 * (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** the two environments' variables and IaC are statically checked
 * - **THEN** production has high availability with its mode declared explicitly as
 *   same-zone, and the sandbox has none
 *
 * - D1: "Environment differences are variables only: region, HA, [...]"; D4: "high
 *   availability in production only, declared explicitly as **same-zone**"; Q7: "no HA
 *   in the sandbox", amended by Q53 to same-zone HA in production.
 * - The variable is `database_high_availability_enabled`, a boolean in both files: `true`
 *   in production and `false` in the sandbox. It is a declared difference (D1 "HA").
 * - That the HCL reads it, and declares the mode as `SameZone`, is `infra-database.test.ts`
 *   (`TAYZU_DB_005` and the probes run with each file and with the variable flipped).
 */
const HIGH_AVAILABILITY_VARIABLE = 'database_high_availability_enabled';

const HIGH_AVAILABILITY: Readonly<Record<Environment, boolean>> = {
  production: true,
  sandbox: false,
};

describe('infra/environments: high availability in production only (046 D1, D4, Q7, Q53)', () => {
  it.each(ENVIRONMENTS)(`%s: ${HIGH_AVAILABILITY_VARIABLE} is a boolean`, (environment) => {
    const record = readEnvironment(environment);
    expect(
      Object.keys(record),
      `${HIGH_AVAILABILITY_VARIABLE} is not in ${environment}${ENV_FILE_SUFFIX}`,
    ).toContain(HIGH_AVAILABILITY_VARIABLE);
    expect(
      typeof record[HIGH_AVAILABILITY_VARIABLE],
      `${HIGH_AVAILABILITY_VARIABLE} is a boolean`,
    ).toBe('boolean');
  });

  it.each(ENVIRONMENTS)(
    `%s: ${HIGH_AVAILABILITY_VARIABLE} is on in production only`,
    (environment) => {
      expect(readEnvironment(environment)[HIGH_AVAILABILITY_VARIABLE]).toBe(
        HIGH_AVAILABILITY[environment],
      );
    },
  );

  it('the high-availability variable is a declared difference (D1 "HA")', () => {
    expect(DECLARED_DIFFERENCES.has(HIGH_AVAILABILITY_VARIABLE)).toBe(true);
  });

  it('the high-availability key and values are not flagged as uncommitted inputs', () => {
    expect(uncommittedInputFindings({ [HIGH_AVAILABILITY_VARIABLE]: true })).toEqual([]);
  });
});

/**
 * `046` task 6.4 (design D1, D6; Resolved decision Q33): the API's replica ceilings, at the
 * data level.
 *
 * - D6: "`minReplicas 1` (`openspec/project.md:113`), `maxReplicas` 3 in production and 2
 *   in the sandbox (Q33: two replicas let `049` exercise the shared limiters)". Q33:
 *   "API 3 in production and 2 in the sandbox; collector 1 (D6)".
 * - D1 lists "replica ceilings" among the environment differences, so the variable,
 *   `api_max_replicas`, is in `DECLARED_DIFFERENCES`: a positive integer in both files, 3
 *   in production and 2 in the sandbox.
 * - The ceiling is committed: D1's list of values that must not be committed does not name
 *   it.
 * - That the HCL reads it as the API app's `max_replicas`, with `min_replicas = 1`, is
 *   `infra-containers.test.ts` (`TAYZU_APP_001` and its sentinel run).
 */
const REPLICA_CEILING_VARIABLE = 'api_max_replicas';

const REPLICA_CEILINGS: Readonly<Record<Environment, number>> = {
  production: 3,
  sandbox: 2,
};

describe('infra/environments: the API replica ceilings (046 D1, D6, Q33)', () => {
  it.each(ENVIRONMENTS)(`%s: ${REPLICA_CEILING_VARIABLE} is a positive integer`, (environment) => {
    const record = readEnvironment(environment);
    expect(
      Object.keys(record),
      `${REPLICA_CEILING_VARIABLE} is not in ${environment}${ENV_FILE_SUFFIX}`,
    ).toContain(REPLICA_CEILING_VARIABLE);
    const value = record[REPLICA_CEILING_VARIABLE];
    expect(typeof value, `${REPLICA_CEILING_VARIABLE} is a number`).toBe('number');
    expect(Number.isSafeInteger(value), `${REPLICA_CEILING_VARIABLE} is an integer`).toBe(true);
    expect(value as number).toBeGreaterThanOrEqual(1);
  });

  it.each(ENVIRONMENTS)(
    `%s: ${REPLICA_CEILING_VARIABLE} is Q33's ceiling (3 in production, 2 in the sandbox)`,
    (environment) => {
      expect(readEnvironment(environment)[REPLICA_CEILING_VARIABLE]).toBe(
        REPLICA_CEILINGS[environment],
      );
    },
  );

  it('the replica ceiling is a declared difference (D1 "replica ceilings")', () => {
    expect(DECLARED_DIFFERENCES.has(REPLICA_CEILING_VARIABLE)).toBe(true);
  });

  it('the replica ceiling key and values are not flagged as uncommitted inputs', () => {
    expect(uncommittedInputFindings({ [REPLICA_CEILING_VARIABLE]: 3 })).toEqual([]);
  });
});

/**
 * `046` task 8.8 (design D1, D11; Resolved decisions Q11, Q13; N5): "Addresses are not
 * committed" (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** the repository's IaC files are read
 * - **THEN** no notification address or budget amount is committed, and both are declared as
 *   required inputs
 *
 * D1: "Values that must not be committed (the public host name, the notification addresses,
 * the budget amounts, the Visma Connect client id) are required variables with no default,
 * supplied in `049` as GitHub environment variables (`TF_VAR_*`); the address and budget
 * variables are `sensitive = true` (N5)." D11: "One action group per environment emailing the
 * owner and the Visma GSOC channel, both addresses supplied as sensitive variables (never
 * committed) [...]; the amount is a sensitive variable supplied in `049` (Q11)."
 *
 * A text rule over the root's `infra/*.tf`, with no HCL parser:
 *
 * - the address variables are the root `variable` blocks whose snake_case name has the word
 *   `email`, `emails`, `address` or `addresses`; one of them has the word `owner` and another
 *   the word `gsoc` (D11: the owner and the Visma GSOC channel);
 * - the budget variables are those whose name has the word `budget` or `amount`; there is at
 *   least one;
 * - each of them has `sensitive = true` and no `default` in its block, and no environment
 *   file sets it;
 * - no `.tf`, `.json`, `.kql` or `.hcl` file under `infra/` (its `__fixtures__` and
 *   `.terraform` aside) holds a string shaped like an email address.
 *
 * That the action group's receivers and the budget's amount read exactly these variables is
 * `infra-monitoring.test.ts` (`TAYZU_MON_005`, `TAYZU_MON_006` and their HCL readings). Today
 * the root declares none of them, so the declaration tests fail; the email-shape scan already
 * passes (red by mutation, Q84).
 */
interface RootVariableText {
  readonly name: string;
  /** The block's text between its braces. */
  readonly body: string;
}

/** Every root `variable "<name>" { ... }` block of a `.tf` text, by brace matching. */
function variableBlocks(text: string): RootVariableText[] {
  const blocks: RootVariableText[] = [];
  for (const match of text.matchAll(/^\s*variable\s+"([A-Za-z_][A-Za-z0-9_-]*)"\s*\{/gm)) {
    const start = match.index + match[0].length;
    let depth = 1;
    let end = start;
    while (end < text.length && depth > 0) {
      const char = text.charAt(end);
      if (char === '{') depth += 1;
      if (char === '}') depth -= 1;
      end += 1;
    }
    blocks.push({ name: match[1] ?? '', body: text.slice(start, end - 1) });
  }
  return blocks;
}

function rootVariableBlocks(): RootVariableText[] {
  return readdirSync(INFRA_DIR)
    .filter((file) => file.endsWith('.tf'))
    .sort()
    .flatMap((file) => variableBlocks(readFileSync(join(INFRA_DIR, file), 'utf8')));
}

function nameWords(name: string): string[] {
  return name.toLowerCase().split(/[_-]+/);
}

const ADDRESS_WORDS = /^(email|emails|address|addresses)$/;
const BUDGET_WORDS = /^(budget|budgets|amount|amounts)$/;

/**
 * `050` D8, `049` D3: the relay's values name hosts and domains, not an address
 * (`UNCOMMITTED_RELAY_VARIABLES`);
 * `050` task 4.8: the email provider failure threshold is a number (`COMMITTED_ALERT_KEYS`).
 */
function isAddressVariable(name: string): boolean {
  if (isCommittedKey(name)) return false;
  if (UNCOMMITTED_RELAY_VARIABLES.some((relay) => relay === name)) return false;
  return nameWords(name).some((word) => ADDRESS_WORDS.test(word));
}

function isBudgetVariable(name: string): boolean {
  return nameWords(name).some((word) => BUDGET_WORDS.test(word));
}

/** What the text rule refuses in one variable block, one line each. */
function uncommittedVariableFindings(block: RootVariableText): string[] {
  const findings: string[] = [];
  const body = block.body
    .split('\n')
    .map((line) => line.replace(/#.*$/, '').replace(/\/\/.*$/, ''))
    .join('\n');
  if (!/^\s*sensitive\s*=\s*true\s*$/m.test(body)) {
    findings.push(`variable "${block.name}": no sensitive = true (N5)`);
  }
  if (/^\s*default\s*=/m.test(body)) {
    findings.push(`variable "${block.name}": has a default (D1: required, no default)`);
  }
  return findings;
}

const EMAIL_SHAPE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const SCANNED_EXTENSIONS = /\.(?:tf|json|kql|hcl)$/;

/** Every file under `dir` that the email-shape scan reads. */
function scannedInfraFiles(dir: string = INFRA_DIR): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__fixtures__' || entry.name === '.terraform'
        ? []
        : scannedInfraFiles(path);
    }
    return SCANNED_EXTENSIONS.test(entry.name) ? [path] : [];
  });
}

/** The lines of a text holding an email-shaped string, as `<line>` numbers (never the value). */
function emailShapedLines(text: string): number[] {
  return text.split('\n').flatMap((line, index) => (EMAIL_SHAPE.test(line) ? [index + 1] : []));
}

describe('infra/environments: Addresses are not committed (046 D1, D11, Q11, Q13, N5)', () => {
  it('the root declares an address variable for the owner and one for the GSOC channel', () => {
    const addresses = rootVariableBlocks()
      .map((block) => block.name)
      .filter(isAddressVariable);
    expect(
      addresses.filter((name) => nameWords(name).includes('owner')),
      `address variables naming the owner (address variables: ${addresses.join(', ') || 'none'})`,
    ).not.toHaveLength(0);
    expect(
      addresses.filter((name) => nameWords(name).includes('gsoc')),
      `address variables naming the GSOC channel (address variables: ${addresses.join(', ') || 'none'})`,
    ).not.toHaveLength(0);
  });

  it('the root declares a budget amount variable', () => {
    expect(
      rootVariableBlocks()
        .map((block) => block.name)
        .filter(isBudgetVariable),
    ).not.toHaveLength(0);
  });

  it('every address and budget variable is sensitive = true and required, with no default (N5)', () => {
    const blocks = rootVariableBlocks().filter(
      (block) => isAddressVariable(block.name) || isBudgetVariable(block.name),
    );
    expect(blocks, 'address and budget variables').not.toHaveLength(0);
    expect(blocks.flatMap(uncommittedVariableFindings)).toEqual([]);
  });

  it.each(ENVIRONMENTS)('%s: sets no address or budget variable', (environment) => {
    const keys = keysOf(readEnvironment(environment));
    expect(
      keys.filter((key) => isAddressVariable(key) || isBudgetVariable(key)),
      'address or budget keys',
    ).toEqual([]);
  });

  it('no IaC file under infra/ holds an email address', () => {
    const files = scannedInfraFiles();
    expect(files, 'the files scanned').not.toHaveLength(0);
    const found = files.flatMap((path) =>
      emailShapedLines(readFileSync(path, 'utf8')).map(
        (line) => `${relative(repoRoot, path)}:${String(line)}`,
      ),
    );
    expect(found, 'lines holding an email-shaped string (the value is not printed)').toEqual([]);
  });
});

describe('infra/environments: the address rule is not vacuous', () => {
  it('reads each root variable block, nested braces included', () => {
    expect(
      variableBlocks(
        'variable "a_email" {\n  type = string\n  validation {\n    condition = true\n  }\n}\nvariable "b" {}\n',
      ).map((block) => block.name),
    ).toEqual(['a_email', 'b']);
  });

  it('recognises address and budget variables by their words', () => {
    expect(isAddressVariable('alert_owner_email')).toBe(true);
    expect(isAddressVariable('gsoc_notification_address')).toBe(true);
    expect(isBudgetVariable('monthly_budget_amount')).toBe(true);
    expect(isAddressVariable('public_host_name')).toBe(false);
    expect(isAddressVariable('email_recipient_domain_allowlist')).toBe(false);
    expect(isAddressVariable('email_spf_include')).toBe(false);
    expect(isAddressVariable('email_dkim_records')).toBe(false);
    expect(isAddressVariable('email_domain_verification_values')).toBe(false);
    expect(isAddressVariable('email_recipient_address')).toBe(true);
    expect(isBudgetVariable('api_max_replicas')).toBe(false);
  });

  it('exempts exactly the email provider failure threshold, and still catches an email-named address (050 task 4.8)', () => {
    expect(isAddressVariable('email_provider_failure_threshold')).toBe(false);
    expect(isAddressVariable('email_provider_failure_address')).toBe(true);
    expect(isAddressVariable('email_provider_owner_email')).toBe(true);
    expect(isAddressVariable('email_failure_threshold')).toBe(true);
    expect(uncommittedInputFindings({ email_provider_failure_threshold: 5 })).toEqual([]);
    expect(uncommittedInputFindings({ email_provider_failure_contact: 'x' })).toEqual([
      'email_provider_failure_contact: key names a notification address',
    ]);
    expect(
      uncommittedInputFindings({ nested: { email_provider_failure_threshold: 5 } }),
      'the exemption is for the top-level key only',
    ).toEqual(['nested.email_provider_failure_threshold: key names a notification address']);
  });

  it('refuses a variable that is not sensitive, or that has a default', () => {
    expect(
      uncommittedVariableFindings({ name: 'x_email', body: '\n  type = string\n' }).join('\n'),
    ).toMatch(/no sensitive = true/);
    expect(
      uncommittedVariableFindings({
        name: 'x_email',
        body: '\n  type = string\n  # sensitive = true\n',
      }).join('\n'),
    ).toMatch(/no sensitive = true/);
    expect(
      uncommittedVariableFindings({
        name: 'x_amount',
        body: '\n  type = number\n  sensitive = true\n  default = 100\n',
      }).join('\n'),
    ).toMatch(/has a default/);
    expect(
      uncommittedVariableFindings({
        name: 'x_amount',
        body: '\n  type      = number\n  sensitive = true\n',
      }),
    ).toEqual([]);
  });

  it('finds an email-shaped string, and not an interpolated sender address', () => {
    expect(emailShapedLines('a = 1\nb = "owner@example.com"\n')).toEqual([2]);
    expect(emailShapedLines('x = "${local.user}@${local.domain}"\n')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------
// 050 task 4.3: the relay's per-environment values and the sandbox allowlist (design D8).
// ---------------------------------------------------------------------------------------

/**
 * `050` design D8: "the root variable `email_recipient_domain_allowlist` is set per
 * environment; a precondition of the containers module fails the plan when the sandbox's
 * workloads are enabled with an empty list. Production sets its value explicitly (empty until
 * the human decides otherwise). The relay host and port are the root variables `smtp_host` (no
 * default) and `smtp_port` (validation `587` or `465`), passed as the placeholders
 * `${smtp_host}` and `${smtp_port}`; while `smtp_host` is null an email workload fails its
 * precondition, as `acs_endpoint` did." D3: `SMTP_PORT` can never be 25. D9: the ACS locals
 * and `acs_endpoint` leave the root and the containers module.
 *
 * Spec scenario "The sandbox sends only to allowlisted domains"
 * (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** the sandbox's email configuration is evaluated
 * - **THEN** the API and the warning job receive a non-empty recipient-domain allowlist, and
 *   the production value is supplied explicitly by its environment, an empty list written as such
 *
 * ## Contract (red phase: no relay variable exists, and the containers module maps acs_endpoint)
 *
 * Read with `__fixtures__/hcl-eval.ts`, no Checkov, no `tofu`:
 *
 * - The root declares `smtp_host` with no `default`, `smtp_port` with at least one
 *   `validation` whose conditions all hold for 587 and 465 and one fails for 25 and 2525, and
 *   `email_recipient_domain_allowlist`.
 * - Both variables files set `smtp_port`, 587 or 465, and neither sets the host or the allowlist,
 *   which each environment supplies as `TF_VAR_*` (`049` D3).
 * - The root's `module "containers"` sets one input to exactly `var.smtp_host`, one to
 *   `var.smtp_port` and one to `var.email_recipient_domain_allowlist`, and no `acs_endpoint`;
 *   the root has no `acs_endpoint` local and the containers module no `acs_endpoint` variable.
 * - The placeholder maps of the API (`templatestring(entry.value, local.<map>)` in its
 *   precondition) and of `tayzu-purge-warning` (`local.<map>[each.key]`), evaluated with the gate
 *   off: with the host input null, the map has no `smtp_host` (so the precondition fails);
 *   with a host, it maps `smtp_host`, `smtp_port` and `email_recipient_domain_allowlist` (an
 *   empty allowlist included, so production's explicit empty value starts its workloads).
 * - The containers module has a precondition whose condition names the allowlist; over every
 *   such precondition whose resource exists (its `count`/`for_each` evaluated), the plan fails
 *   for the sandbox with the gate on and an empty list, and passes for the sandbox with the
 *   gate on and a non-empty list, the sandbox with the gate off and an empty list, and
 *   production with the gate on and an empty list.
 */

const RELAY_CONTAINERS_DIR = join(INFRA_DIR, 'modules', 'containers');
const RELAY_VARIABLES = ['smtp_host', 'smtp_port', 'email_recipient_domain_allowlist'] as const;
type RelayVariable = (typeof RELAY_VARIABLES)[number];
const SUBMISSION_PORTS: readonly number[] = [465, 587];
const REFUSED_PORTS: readonly number[] = [25, 2525];
const SAMPLE_RELAY_HOST = 'relay.example.test';
const SAMPLE_RECIPIENT_DOMAIN = 'example.test';
const EMAIL_WORKLOADS = { api: 'tayzu-api', warning: 'tayzu-purge-warning' } as const;

function variableBlock(module: HclModule, name: string): HclBlock | undefined {
  return module.blocks.find((block) => block.type === 'variable' && block.labels[0] === name);
}

/** The root's `module "containers"` input set to exactly `var.<variable>`, one each. */
function containersInputs(root: HclModule): Record<RelayVariable, string[]> {
  const call = root.blocks.find(
    (block) => block.type === 'module' && block.labels[0] === 'containers',
  );
  const attributes = call?.body.attributes ?? [];
  const out = {} as Record<RelayVariable, string[]>;
  for (const variable of RELAY_VARIABLES) {
    out[variable] = attributes
      .filter(({ source }) => source === `var.${variable}`)
      .map(({ name }) => name);
  }
  return out;
}

function manifestIdentities(): string[] {
  const manifest = JSON.parse(readFileSync(join(INFRA_DIR, 'workloads.json'), 'utf8')) as {
    apps: Record<string, { identity: string }>;
    jobs: Record<string, { identity: string }>;
  };
  return [...Object.values(manifest.apps), ...Object.values(manifest.jobs)].map(
    ({ identity }) => identity,
  );
}

/** A value for every variable of the containers module: `overrides`, its default, or a sample. */
function containersVariables(
  module: HclModule,
  overrides: Readonly<Record<string, HclValue>>,
): Record<string, HclValue> {
  const out: Record<string, HclValue> = {};
  for (const block of module.blocks.filter(({ type }) => type === 'variable')) {
    const name = block.labels[0] ?? '';
    const type = attribute(block.body, 'type')?.source ?? '';
    const fallback = attribute(block.body, 'default');
    if (Object.hasOwn(overrides, name)) out[name] = overrides[name] ?? null;
    else if (name === 'workload_identities') {
      out[name] = new Map(
        manifestIdentities().map((identity) => [
          identity,
          new Map<string, HclValue>([
            ['id', `probe-${identity}-id`],
            ['client_id', `probe-${identity}-client`],
            ['principal_id', `probe-${identity}-principal`],
          ]),
        ]),
      );
    } else if (fallback !== undefined) out[name] = evaluate(fallback.expression, { module });
    else if (type === 'bool') out[name] = false;
    else if (type === 'number') out[name] = 1;
    else out[name] = `probe-${name}`;
  }
  return out;
}

/** The allowlist in the shape of the containers input: a list, or a comma-joined string. */
function allowlistValue(module: HclModule, input: string, domains: readonly string[]): HclValue {
  const type = attribute(
    variableBlock(module, input)?.body ?? { attributes: [], blocks: [] },
    'type',
  )?.source;
  return type !== undefined && /^(?:list|set|tuple)\(/.test(type)
    ? [...domains]
    : domains.join(',');
}

/** The local named by a precondition `templatestring(entry.value, local.<map>...)` of a resource. */
function placeholderMap(module: HclModule, type: string, name: string): string | undefined {
  const resource = module.blocks.find(
    (block) => block.type === 'resource' && block.labels[0] === type && block.labels[1] === name,
  );
  const conditions = childBlocks(resource?.body ?? { attributes: [], blocks: [] }, 'lifecycle')
    .flatMap((lifecycle) => childBlocks(lifecycle.body, 'precondition'))
    .map((precondition) => attribute(precondition.body, 'condition')?.source ?? '');
  for (const condition of conditions) {
    const found = /templatestring\(\s*entry\.value\s*,\s*local\.([A-Za-z0-9_]+)/.exec(condition);
    if (found?.[1] !== undefined) return found[1];
  }
  return undefined;
}

function plainKeys(value: HclValue): string[] {
  return isMap(value) ? [...value.keys()].sort() : [];
}

interface AllowlistScenario {
  readonly environment: string;
  readonly gate: boolean;
  readonly domains: readonly string[];
  readonly fails: boolean;
}

const ALLOWLIST_SCENARIOS: readonly AllowlistScenario[] = [
  { environment: 'sandbox', gate: true, domains: [], fails: true },
  { environment: 'sandbox', gate: true, domains: [SAMPLE_RECIPIENT_DOMAIN], fails: false },
  { environment: 'sandbox', gate: false, domains: [], fails: false },
  { environment: 'production', gate: true, domains: [], fails: false },
];

/** The allowlist preconditions of the containers module that fail, with their resource. */
function failingAllowlistPreconditions(
  module: HclModule,
  variables: Readonly<Record<string, HclValue>>,
): string[] {
  const failing: string[] = [];
  for (const block of module.blocks.filter(({ type }) => type === 'resource' || type === 'data')) {
    const preconditions = childBlocks(block.body, 'lifecycle')
      .flatMap((lifecycle) => childBlocks(lifecycle.body, 'precondition'))
      .flatMap((precondition) => {
        const condition = attribute(precondition.body, 'condition');
        return condition !== undefined && /allowlist/.test(condition.source) ? [condition] : [];
      });
    if (preconditions.length === 0) continue;
    const count = attribute(block.body, 'count');
    const forEach = attribute(block.body, 'for_each');
    let instances: ReadonlyMap<string, HclValue>[] = [new Map()];
    if (count !== undefined) {
      const n = evaluate(count.expression, { module, variables });
      instances = typeof n === 'number' && n > 0 ? [new Map()] : [];
    } else if (forEach !== undefined) {
      instances = forEachInstances(evaluate(forEach.expression, { module, variables })).map(
        ([key, value]) => eachBinding(key, value),
      );
    }
    for (const bindings of instances) {
      for (const condition of preconditions) {
        if (evaluate(condition.expression, { module, variables, bindings }) !== true) {
          failing.push(`${block.labels.join('.')}: ${condition.source}`);
        }
      }
    }
  }
  return failing;
}

describe("infra/environments: the relay's values are never committed (049 task 2.3, D3)", () => {
  it.each(UNCOMMITTED_RELAY_VARIABLES)(
    '%s is in no variables file, and is required and never null',
    (name) => {
      for (const environment of ENVIRONMENTS) {
        expect(keysOf(readEnvironment(environment)), environment).not.toContain(name);
      }
      const body = variableBlock(loadModule(INFRA_DIR), name)?.body;
      if (body === undefined) throw new Error(`the root declares no variable "${name}"`);
      expect(attribute(body, 'default'), 'no default: a missing value fails the plan').toBe(
        undefined,
      );
      expect(attribute(body, 'nullable')?.source, 'nullable').toBe('false');
    },
  );
});

/**
 * `049` tasks 2.5 and 2.7 (design D3, D4; Q7). Requirement "An environment's switches follow their
 * order": the switches "MUST be committed per environment and MUST change only through a reviewed
 * change that also states the environment's new stage. The identity routes and the purge schedule
 * MUST NOT be enabled in an environment whose workloads are not. The minimum response time of the
 * password-reset request route MUST be a committed per-environment value."
 */
const RESET_RESPONSE_VARIABLE = 'password_reset_min_response_ms';
/** D3: 400 in both files until `G-LOAD-I5` measures the route in `049` Part B. */
const RESET_RESPONSE_MS: Readonly<Record<Environment, number>> = { production: 400, sandbox: 400 };

describe('infra/environments: the staged switches (049 D3, D4)', () => {
  it('A switch changed alone is refused', () => {
    expect(Object.keys(ROLLOUT_STAGES).sort(), 'one stage per environment').toEqual([
      ...ENVIRONMENTS,
    ]);
    for (const environment of ENVIRONMENTS) {
      const record = readEnvironment(environment);
      expect(stageViolations(environment, record)).toEqual([]);
      // Copies: the file changes one switch, or drops it, and the declared stage does not.
      const stage = stageOf(environment);
      for (const name of STAGE_SWITCHES) {
        const declared = { ...record, ...stage };
        expect(stageViolations(environment, { ...declared, [name]: !stage[name] })).toEqual([
          `${environment}: ${name} is not its declared stage (${String(stage[name])})`,
        ]);
        const dropped = Object.fromEntries(
          Object.entries(declared).filter(([key]) => key !== name),
        );
        expect(stageViolations(environment, dropped)).toEqual([
          `${environment}: ${name} is not set`,
        ]);
        // The same change with its stage is accepted.
        expect(
          stageViolations(
            environment,
            { ...declared, [name]: !stage[name] },
            { ...stage, [name]: !stage[name] },
          ),
        ).toEqual([]);
      }
    }
  });

  it('The identity routes wait for the workloads', () => {
    for (const environment of ENVIRONMENTS) {
      const record = readEnvironment(environment);
      expect(switchOrderViolations(environment, record)).toEqual([]);
      expect(switchOrderViolations(environment, stageOf(environment))).toEqual([]);
      // Copies: each dependent switch on, with the workloads off and then on.
      for (const name of [
        'mount_identity_routes',
        'purge_job_enabled',
        'github_app_enabled',
      ] as const) {
        const off = {
          ...record,
          workload_secrets_ready: false,
          mount_identity_routes: false,
          purge_job_enabled: false,
          github_app_enabled: false,
        };
        const refusal = [`${environment}: ${name} is on while workload_secrets_ready is off`];
        expect(switchOrderViolations(environment, off)).toEqual([]);
        expect(switchOrderViolations(environment, { ...off, [name]: true })).toEqual(refusal);
        // OpenTofu converts the string "true" to a bool.
        expect(switchOrderViolations(environment, { ...off, [name]: 'true' })).toEqual(refusal);
        expect(
          switchOrderViolations(environment, {
            ...off,
            workload_secrets_ready: true,
            [name]: true,
          }),
        ).toEqual([]);
      }
    }
  });

  it.each(ENVIRONMENTS)(
    '%s: has no App of GitHub yet, one switch turns it on, and its variables are optional (004 D2)',
    (environment) => {
      expect(readEnvironment(environment)['github_app_enabled']).toBe(false);
      const root = loadModule(INFRA_DIR);
      const variable = (name: string) => {
        const block = variableBlock(root, name);
        if (block === undefined) throw new Error(`the root has no variable "${name}"`);
        return block.body;
      };
      expect(attribute(variable('github_app_enabled'), 'type')?.source).toBe('bool');
      expect(attribute(variable('github_app_enabled'), 'default')?.source).toBe('false');
      for (const name of ['github_app_id', 'github_app_slug', 'github_app_client_id']) {
        // A default, so that an environment without the App plans without them.
        expect(attribute(variable(name), 'default'), `${name} has a default`).toBeDefined();
      }
    },
  );

  it.each(ENVIRONMENTS)(
    '%s: commits the minimum response time of the reset route',
    (environment) => {
      expect(readEnvironment(environment)[RESET_RESPONSE_VARIABLE]).toBe(
        RESET_RESPONSE_MS[environment],
      );
    },
  );
});

describe('infra/environments: the relay values and the sandbox allowlist (050 D8; spec scenario "The sandbox sends only to allowlisted domains")', () => {
  it('the relay host, port and allowlist are per-environment values, port 25 is refused, and the sandbox needs a non-empty allowlist once enabled', () => {
    const root = loadModule(INFRA_DIR);
    const containers = loadModule(RELAY_CONTAINERS_DIR);

    // The root variables.
    for (const variable of RELAY_VARIABLES) {
      expect(variableBlock(root, variable), `variable "${variable}" in infra/*.tf`).toBeDefined();
    }
    expect(
      attribute(
        variableBlock(root, 'smtp_host')?.body ?? { attributes: [], blocks: [] },
        'default',
      ),
      'smtp_host has no default (D8)',
    ).toBeUndefined();
    const validations = childBlocks(
      variableBlock(root, 'smtp_port')?.body ?? { attributes: [], blocks: [] },
      'validation',
    ).flatMap((validation) => {
      const condition = attribute(validation.body, 'condition');
      return condition === undefined ? [] : [condition];
    });
    expect(validations.length, 'smtp_port has a validation').toBeGreaterThan(0);
    const accepts = (port: number): boolean =>
      validations.every(
        (condition) =>
          evaluate(condition.expression, { module: root, variables: { smtp_port: port } }) === true,
      );
    for (const port of SUBMISSION_PORTS)
      expect(accepts(port), `smtp_port ${String(port)}`).toBe(true);
    for (const port of REFUSED_PORTS)
      expect(accepts(port), `smtp_port ${String(port)}`).toBe(false);

    // Both variables files.
    for (const environment of ENVIRONMENTS) {
      const record = readEnvironment(environment);
      for (const variable of RELAY_VARIABLES) {
        expect(Object.hasOwn(record, variable), `${environment} sets ${variable}`).toBe(
          variable === 'smtp_port',
        );
      }
      expect(SUBMISSION_PORTS, `${environment}: smtp_port`).toContain(record.smtp_port);
    }

    // The root passes them to the containers module, and acs_endpoint is gone.
    const inputs = containersInputs(root);
    for (const variable of RELAY_VARIABLES) {
      expect(
        inputs[variable],
        `module "containers" sets one input to var.${variable}`,
      ).toHaveLength(1);
    }
    expect(
      root.blocks
        .filter((block) => block.type === 'module' && block.labels[0] === 'containers')
        .flatMap((block) => block.body.attributes.map(({ name }) => name)),
      'module "containers" arguments',
    ).not.toContain('acs_endpoint');
    expect([...root.locals.keys()], 'the root locals').not.toContain('acs_endpoint');
    expect(
      variableBlock(containers, 'acs_endpoint'),
      'variable "acs_endpoint" in the containers module',
    ).toBeUndefined();

    const hostInput = inputs.smtp_host[0] ?? 'smtp_host';
    const portInput = inputs.smtp_port[0] ?? 'smtp_port';
    const allowlistInput =
      inputs.email_recipient_domain_allowlist[0] ?? 'email_recipient_domain_allowlist';

    // The placeholder maps of the API and the warning job, the gate off.
    const apiMap = placeholderMap(containers, 'azurerm_container_app', 'api');
    const jobMap = placeholderMap(containers, 'azurerm_container_app_job', 'this');
    expect(apiMap, "the API app's placeholder precondition").toBeDefined();
    expect(jobMap, "the jobs' placeholder precondition").toBeDefined();
    const maps = (overrides: Record<string, HclValue>): Record<string, HclValue> => {
      const variables = containersVariables(containers, {
        workload_secrets_ready: false,
        environment: 'sandbox',
        ...overrides,
      });
      const job = evaluateLocal(containers, jobMap ?? '', variables);
      return {
        [EMAIL_WORKLOADS.api]: evaluateLocal(containers, apiMap ?? '', variables),
        [EMAIL_WORKLOADS.warning]: isMap(job) ? (job.get(EMAIL_WORKLOADS.warning) ?? null) : null,
      };
    };
    const withoutHost = maps({
      [hostInput]: null,
      [portInput]: 587,
      [allowlistInput]: allowlistValue(containers, allowlistInput, [SAMPLE_RECIPIENT_DOMAIN]),
    });
    for (const workload of Object.values(EMAIL_WORKLOADS)) {
      expect(
        plainKeys(withoutHost[workload] ?? null),
        `${workload}: no smtp_host while null`,
      ).not.toContain('smtp_host');
    }
    for (const domains of [[SAMPLE_RECIPIENT_DOMAIN], []]) {
      const withHost = maps({
        [hostInput]: SAMPLE_RELAY_HOST,
        [portInput]: 587,
        [allowlistInput]: allowlistValue(containers, allowlistInput, domains),
      });
      for (const workload of Object.values(EMAIL_WORKLOADS)) {
        const values = withHost[workload] ?? null;
        expect(
          plainKeys(values),
          `${workload}: the relay placeholders, allowlist [${domains.join(',')}]`,
        ).toEqual(expect.arrayContaining([...RELAY_VARIABLES]));
        expect(isMap(values) ? values.get('smtp_host') : undefined, `${workload}: smtp_host`).toBe(
          SAMPLE_RELAY_HOST,
        );
        const port = isMap(values) ? values.get('smtp_port') : undefined;
        expect(
          typeof port === 'number' || typeof port === 'string' ? String(port) : port,
          `${workload}: smtp_port`,
        ).toBe('587');
      }
    }

    // The sandbox's allowlist precondition.
    expect(
      containers.blocks.some((block) =>
        childBlocks(block.body, 'lifecycle')
          .flatMap((lifecycle) => childBlocks(lifecycle.body, 'precondition'))
          .some((precondition) =>
            /allowlist/.test(attribute(precondition.body, 'condition')?.source ?? ''),
          ),
      ),
      'a precondition of the containers module names the allowlist',
    ).toBe(true);
    for (const scenario of ALLOWLIST_SCENARIOS) {
      const variables = containersVariables(containers, {
        environment: scenario.environment,
        workload_secrets_ready: scenario.gate,
        [hostInput]: SAMPLE_RELAY_HOST,
        [portInput]: 587,
        [allowlistInput]: allowlistValue(containers, allowlistInput, scenario.domains),
      });
      const label = `${scenario.environment}, gate ${scenario.gate ? 'on' : 'off'}, allowlist [${scenario.domains.join(',')}]`;
      expect(
        failingAllowlistPreconditions(containers, variables).length > 0,
        `${label}: the plan fails`,
      ).toBe(scenario.fails);
    }
  });
});

/** `local.<name>` of a module, evaluated with `variables`. */
function evaluateLocal(
  module: HclModule,
  name: string,
  variables: Readonly<Record<string, HclValue>>,
): HclValue {
  return evaluate(
    { kind: 'attr', target: { kind: 'ref', name: 'local' }, name },
    { module, variables },
  );
}
