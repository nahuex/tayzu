/**
 * `050` tasks 4.4, 4.5 and 4.6 (design D7, D9; Resolved decision Q26, Q28): the email module keeps
 * only the sending domain's DNS records, a precondition stops an enabled environment without the
 * relay's values, and no Azure Communication Services resource or policy remains. This file
 * replaces the ACS tests of `046` task 7.3 (`TAYZU_ACS_001` to `TAYZU_ACS_003`).
 *
 * D7: "The sending domain stays `mail.<public host name>` with the single sender `no-reply`
 * [...], in the environment's Azure DNS zone. The `email` module keeps only the records: one TXT
 * record set at the label with the vendor's optional ownership values and the SPF record
 * `v=spf1 include:<var.email_spf_include> -all` (the `-all` a literal); the DKIM records from
 * `var.email_dkim_records` (a map from selector to `{ type = "CNAME" | "TXT", value }`, created as
 * `<selector>._domainkey.mail`); DMARC `v=DMARC1; p=reject` as a literal [...]. The vendor values
 * are per-environment variables with empty defaults, set in `049` (whose D3 removes the defaults). A `terraform_data`
 * precondition in the module fails the plan when `workload_secrets_ready` is on and the SPF
 * include or every DKIM record is missing [...]. Policy `TAYZU_ACS_003` becomes
 * `TAYZU_MAIL_001` [...]. `TAYZU_ACS_001` [...] and `TAYZU_ACS_002` [...] and their fixtures are
 * deleted".
 *
 * Spec scenarios (`specs/platform-deployment/spec.md`):
 *
 * - "The domain's authentication records are code": **WHEN** an environment's DNS records are
 *   statically checked **THEN** the sending domain has one SPF record ending in `-all`, at least
 *   one DKIM record and a DMARC record whose policy is `reject`.
 * - "Missing relay values stop an enabled environment": **WHEN** an environment is planned with
 *   its workloads enabled and no SPF include or no DKIM record for the relay **THEN** the plan
 *   fails, naming the missing variable.
 *
 * ## Contract (red phase: the email module still declares ACS, its role and ACS's records)
 *
 * - Task 4.4: policy `TAYZU_MAIL_001` (`infra/__fixtures__/checkov/TAYZU_MAIL_001.yaml`, which
 *   documents its rules) reports zero failures with each environment's variables file, the gate
 *   off and on, and evaluates and passes the SPF and DMARC records `readRecords` finds;
 *   self-tests over `__fixtures__/checkov-mail-001/` fail a `quarantine` policy, an SPF without
 *   `-all` and a missing DKIM key or target. `readRecords` (`__fixtures__/email-infra.ts`), with
 *   D9's sample vendor values on the root's variables, finds no problem on the real tree:
 *   `local.email_domain_name` is `mail.<host>`; one TXT at the domain holding exactly the
 *   ownership values and `v=spf1 include:<include> -all` (the `-all` a literal); for each
 *   `email_dkim_records` entry exactly one record of its type at `<selector>._domainkey.<domain>`
 *   with its value and no other under `_domainkey`; one TXT at `_dmarc.<domain>` whose one value
 *   is a literal with `p=reject`; all in the zone of the public host name and its resource
 *   group. The reading is not vacuous over `__fixtures__/email-infra-sample.ts`.
 * - Task 4.5 (Q29: no OpenTofu in CI's `test` job, so evaluated statically with `hcl-eval.ts`, as
 *   `046`'s precondition tests are): the preconditions of the email module's `terraform_data`
 *   resources, with the module inputs the root wires to `var.email_spf_include`,
 *   `var.email_dkim_records`, `var.email_domain_verification_values` and
 *   `var.workload_secrets_ready` set per case (every other input a sample of its type): with the
 *   gate on, an empty include fails a precondition whose `error_message` names
 *   `email_spf_include`, an empty DKIM map fails one naming `email_dkim_records`; with both set,
 *   or with the gate off and both empty, every precondition holds. The same evaluation over the
 *   sample module behaves so, finds nothing for a module whose DKIM precondition always holds,
 *   and refuses a module with no `terraform_data` precondition.
 * - Task 4.6: no `azapi_resource` of a `Microsoft.Communication/*` type, no
 *   `azurerm_communication_service`, `azurerm_email_communication_service*` resource or data
 *   source under `infra/`; no `TAYZU_ACS_*` policy registered; no `__fixtures__/checkov-acs-*`.
 * - The pinned Checkov cannot run: the test fails with the runner's message, never
 *   skips (`046` D2).
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
import {
  SAMPLE_EMAIL,
  SAMPLE_ENVIRONMENTS,
  sampleTree,
  type SampleEdit,
} from './__fixtures__/email-infra-sample.js';
import {
  EMAIL_SOURCE,
  instancesOf,
  loadInfraTree,
  moduleCall,
  readEmailWiring,
  readRecords,
  SAMPLE_DKIM_RECORDS,
  SAMPLE_SPF_INCLUDE,
  SAMPLE_VERIFICATION_VALUES,
  scenarios,
  withVendorValues,
  type InfraTree,
} from './__fixtures__/email-infra.js';
import {
  attribute,
  childBlocks,
  evaluate,
  type HclModule,
  type HclValue,
} from './__fixtures__/hcl-eval.js';

const POLICY = 'TAYZU_MAIL_001';

const GATE_VARIABLE = 'workload_secrets_ready';
const GATES = ['off', 'on'] as const;
type Gate = (typeof GATES)[number];

const FIXTURES_ROOT = fileURLToPath(new URL('./__fixtures__/', import.meta.url));
const FIXTURE_DIR = join(FIXTURES_ROOT, 'checkov-mail-001');

/** Each Checkov container takes about 10 s to start; the runs go in parallel. */
const SETUP_TIMEOUT_MS = 300_000;

const ENVIRONMENTS = environmentVarFiles();
const environmentGates = ENVIRONMENTS.flatMap(({ environment }) =>
  GATES.map((gate) => ({ environment, gate })),
);

function readJsonObject(path: string): Record<string, unknown> {
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} is not a JSON object`);
  }
  return Object.fromEntries(Object.entries(parsed));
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

/** `module.x.type.name` of a result, without an instance key (`["api"]`, `[0]`). */
function withoutInstance(resource: string): string {
  return resource.replace(/\[[^\]]*\]$/, '');
}

function resources(results: readonly CheckovResult[]): string[] {
  return [...new Set(results.map(({ resource }) => withoutInstance(resource)))].sort();
}

// ---------------------------------------------------------------------------------------
// The Checkov runs.
// ---------------------------------------------------------------------------------------

let scratch = '';
const realRuns = new Map<string, CheckovReport>();
let fixtureReport: CheckovReport | undefined;

function runKey(environment: string, gate: Gate): string {
  return `${environment}/${gate}`;
}

function realRun(environment: string, gate: Gate): CheckovPolicyOutcome {
  const report = realRuns.get(runKey(environment, gate));
  if (report === undefined) throw new Error(`no Checkov run for ${environment}, gate ${gate}`);
  return outcomeOf(report, POLICY);
}

function fixtureRun(): CheckovPolicyOutcome {
  if (fixtureReport === undefined) throw new Error(`no Checkov run of the ${POLICY} fixture`);
  return outcomeOf(fixtureReport, POLICY);
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'tayzu-infra-email-'));
  const real = environmentGates.map(async ({ environment, gate }) => {
    const path = ENVIRONMENTS.find((found) => found.environment === environment)?.path ?? '';
    realRuns.set(
      runKey(environment, gate),
      await runCheckov({
        checks: [POLICY],
        varFile: writeGateVarFile(path, scratch, environment, gate),
      }),
    );
  });
  const fixture = (async () => {
    fixtureReport = await runCheckov({
      checks: [POLICY],
      varFile: join(FIXTURE_DIR, 'fixture.tfvars.json'),
      directory: FIXTURE_DIR,
    });
  })();
  await Promise.all([...real, fixture]);
}, SETUP_TIMEOUT_MS);

afterAll(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
});

function readReal() {
  const tree = loadInfraTree();
  return { tree, records: readRecords(tree, withVendorValues(scenarios(tree))) };
}

function readSample(tree: InfraTree) {
  return readRecords(tree, withVendorValues(scenarios(tree, SAMPLE_ENVIRONMENTS)));
}

// ---------------------------------------------------------------------------------------
// Task 4.4: the records are code.
// ---------------------------------------------------------------------------------------

describe("infra: the domain's authentication records are code (050 D7, task 4.4; spec scenario)", () => {
  it(`${POLICY} is a policy registered under infra/__fixtures__/checkov`, () => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${POLICY} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(POLICY);
  });

  it("the sending domain's SPF, DKIM and DMARC records are code", () => {
    const { records } = readReal();
    expect(records.findings, 'the records of the sending domain').toEqual([]);
    expect(records.addresses.spf, 'the SPF record').toHaveLength(1);
    expect(records.addresses.dmarc, 'the DMARC record').toHaveLength(1);
    expect(records.addresses.dkim.length, 'a DKIM record').toBeGreaterThan(0);
    for (const { environment, gate } of environmentGates) {
      const outcome = realRun(environment, gate);
      expect(
        outcome.failed.map(describeResult),
        `${environment}, gate ${gate}: resources failing ${POLICY}`,
      ).toEqual([]);
      const passed = resources(outcome.passed);
      for (const address of [...records.addresses.spf, ...records.addresses.dmarc]) {
        expect(passed, `${environment}, gate ${gate}: ${POLICY} passes ${address}`).toContain(
          address,
        );
      }
    }
  });
});

interface SelfTestCase {
  readonly resource: string;
  readonly why: string;
}

const PASSES: readonly SelfTestCase[] = [
  { resource: 'azurerm_dns_txt_record.spf', why: 'an ownership value and SPF with -all' },
  { resource: 'azurerm_dns_txt_record.dmarc', why: 'DMARC p=reject' },
  { resource: 'azurerm_dns_txt_record.dmarc_with_tags', why: 'DMARC p=reject with more tags' },
  { resource: 'azurerm_dns_cname_record.dkim_cname', why: 'a DKIM CNAME under _domainkey.mail' },
  { resource: 'azurerm_dns_txt_record.dkim_txt', why: 'a DKIM TXT with a key' },
  { resource: 'azurerm_dns_txt_record.unrelated', why: 'a record outside the policy' },
];

const FAILS: readonly SelfTestCase[] = [
  { resource: 'azurerm_dns_txt_record.dmarc_quarantine', why: 'a quarantine policy' },
  { resource: 'azurerm_dns_txt_record.dmarc_none', why: 'a none policy' },
  { resource: 'azurerm_dns_txt_record.dmarc_second_value', why: 'a second, quarantine value' },
  { resource: 'azurerm_dns_cname_record.dmarc_cname', why: 'DMARC delegated by a CNAME' },
  { resource: 'azurerm_dns_txt_record.spf_softfail', why: 'an SPF without -all (~all)' },
  { resource: 'azurerm_dns_txt_record.spf_no_all', why: 'an SPF without any all' },
  { resource: 'azurerm_dns_txt_record.dkim_txt_no_key', why: 'a missing DKIM record (no key)' },
  {
    resource: 'azurerm_dns_cname_record.dkim_cname_no_target',
    why: 'a missing DKIM record (no target)',
  },
  {
    resource: 'azurerm_dns_cname_record.dkim_outside_label',
    why: 'a DKIM record outside _domainkey.mail',
  },
  { resource: 'azurerm_dns_txt_record.dkim_at_domainkey', why: 'a DKIM record with no selector' },
];

describe(`infra: ${POLICY} is not vacuous (self-tests over __fixtures__/checkov-mail-001)`, () => {
  it.each(PASSES)('passes $resource: $why', ({ resource }) => {
    const outcome = fixtureRun();
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(FAILS)('fails $resource: $why', ({ resource }) => {
    const outcome = fixtureRun();
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });
});

interface ReadingCase {
  readonly name: string;
  readonly edits: readonly SampleEdit[];
  readonly finding: RegExp;
}

const DMARC_LINE = '    value = "v=DMARC1; p=reject"';
const SPF_LINE = `    value = "v=spf1 include:\${var.spf_include} -all"`;

const READING_CASES: readonly ReadingCase[] = [
  {
    name: 'a quarantine DMARC policy',
    edits: [{ file: 'email', from: DMARC_LINE, to: '    value = "v=DMARC1; p=quarantine"' }],
    finding: /_dmarc\.mail\.\S+ does not hold exactly one DMARC value with p=reject/,
  },
  {
    name: 'a DMARC value that is not a literal',
    edits: [{ file: 'email', from: DMARC_LINE, to: `    value = "v=DMARC1; p=\${"reject"}"` }],
    finding: /the DMARC value is not a literal/,
  },
  {
    name: 'an SPF without -all',
    edits: [{ file: 'email', from: SPF_LINE, to: SPF_LINE.replace(' -all', ' ~all') }],
    finding: /does not hold exactly one SPF value/,
  },
  {
    name: 'an SPF whose -all is not a literal',
    edits: [
      {
        file: 'email',
        from: SPF_LINE,
        to: `    value = "v=spf1 include:\${var.spf_include} \${"-all"}"`,
      },
    ],
    finding: /the SPF value's -all is not a literal/,
  },
  {
    name: 'an SPF without the include',
    edits: [{ file: 'email', from: SPF_LINE, to: '    value = "v=spf1 -all"' }],
    finding: /does not hold exactly one SPF value/,
  },
  {
    name: 'a missing DKIM record (the CNAME records left out)',
    edits: [
      {
        file: 'email',
        from: 'selector => dkim if dkim.type == "CNAME"',
        to: 'selector => dkim if dkim.type == "NONE"',
      },
    ],
    finding: /0 azurerm_dns_cname_record at relay1\._domainkey\.mail\.\S+ \(DKIM relay1\), not one/,
  },
  {
    name: 'the ownership values left out',
    edits: [
      {
        file: 'email',
        from: '    for_each = var.domain_verification_values',
        to: '    for_each = []',
      },
    ],
    finding: /does not hold exactly the ownership values/,
  },
  {
    name: 'a domain that is not mail.<host>',
    edits: [
      {
        file: 'root',
        from: 'email_domain_label    = "mail"',
        to: 'email_domain_label    = "post"',
      },
    ],
    finding: /local\.email_domain_name is not mail\.<public host name>/,
  },
  {
    name: 'a CNAME at _dmarc',
    edits: [
      {
        file: 'email',
        from: 'resource "terraform_data" "vendor_values" {',
        to: `resource "azurerm_dns_cname_record" "dmarc_delegated" {
  name                = "_dmarc.\${var.domain_label}"
  zone_name           = var.dns_zone_name
  resource_group_name = var.resource_group_name
  ttl                 = 3600
  record              = "dmarc.relay.example.test"
}

resource "terraform_data" "vendor_values" {`,
      },
    ],
    finding: /a CNAME takes _dmarc\.mail\./,
  },
  {
    name: 'a record in another zone',
    edits: [
      {
        file: 'root',
        from: 'dns_zone_name              = var.public_host_name',
        to: 'dns_zone_name              = "other.example.test"',
      },
    ],
    finding: /0 azurerm_dns_txt_record at mail\.\S+ \(SPF\), not one/,
  },
];

describe('infra: the HCL reading of the records is not vacuous (self-tests over __fixtures__/email-infra-sample.ts)', () => {
  it('the compliant sample reads clean, with its SPF, its two DKIM records and its DMARC record', () => {
    const records = readSample(sampleTree());
    expect(records.findings).toEqual([]);
    expect(records.addresses).toEqual({
      spf: ['module.email.azurerm_dns_txt_record.spf'],
      dkim: [
        'module.email.azurerm_dns_cname_record.dkim',
        'module.email.azurerm_dns_txt_record.dkim',
      ],
      dmarc: ['module.email.azurerm_dns_txt_record.dmarc'],
    });
  });

  it('the sample values are the ones D9 describes, and none is a real one', () => {
    expect(SAMPLE_SPF_INCLUDE).toMatch(/\.example\.test$/);
    expect(SAMPLE_DKIM_RECORDS.map(({ type }) => type).sort()).toEqual(['CNAME', 'TXT']);
    expect(SAMPLE_VERIFICATION_VALUES.length).toBeGreaterThan(0);
  });

  it.each(READING_CASES)('the reading finds $name', ({ edits, finding }) => {
    const findings = readSample(sampleTree(edits)).findings;
    expect(
      findings.some((text) => finding.test(text)),
      findings.join('\n'),
    ).toBe(true);
  });

  it('the sender-address wiring of the sample is no-reply@mail.<host>, and another username is found', () => {
    const all = scenarios(sampleTree(), SAMPLE_ENVIRONMENTS);
    expect(readEmailWiring(sampleTree(), 'email_sender_address', all).findings).toEqual([]);
    const other = sampleTree([
      {
        file: 'root',
        from: 'email_sender_username = "no-reply"',
        to: 'email_sender_username = "bounce"',
      },
    ]);
    expect(readEmailWiring(other, 'email_sender_address', all).findings.join('\n')).toMatch(
      /is not the single sender's address/,
    );
  });
});

// ---------------------------------------------------------------------------------------
// Task 4.5: missing relay values stop an enabled environment.
// ---------------------------------------------------------------------------------------

/** D9's root variables the email module receives, and the gate. */
const PLAN_VARIABLES = [
  'email_spf_include',
  'email_dkim_records',
  'email_domain_verification_values',
  'workload_secrets_ready',
] as const;
type PlanVariable = (typeof PLAN_VARIABLES)[number];

interface PlanCase {
  readonly name: string;
  readonly spfInclude: string;
  readonly dkim: boolean;
  readonly gate: boolean;
  /** undefined: every precondition holds; otherwise the variable a failing one names. */
  readonly names: PlanVariable | undefined;
}

const PLAN_CASES: readonly PlanCase[] = [
  {
    name: 'the gate on and no SPF include',
    spfInclude: '',
    dkim: true,
    gate: true,
    names: 'email_spf_include',
  },
  {
    name: 'the gate on and no DKIM record',
    spfInclude: SAMPLE_SPF_INCLUDE,
    dkim: false,
    gate: true,
    names: 'email_dkim_records',
  },
  {
    name: 'the gate on and both values',
    spfInclude: SAMPLE_SPF_INCLUDE,
    dkim: true,
    gate: true,
    names: undefined,
  },
  {
    name: 'the gate off and neither value',
    spfInclude: '',
    dkim: false,
    gate: false,
    names: undefined,
  },
];

/** The email module's input the root sets to exactly `var.<each plan variable>`, one each. */
function wiredInputs(tree: InfraTree): Record<PlanVariable, string> {
  const call = moduleCall(tree, EMAIL_SOURCE);
  const out = {} as Record<PlanVariable, string>;
  for (const variable of PLAN_VARIABLES) {
    const inputs = (call?.body.attributes ?? []).filter(
      ({ source }) => source === `var.${variable}`,
    );
    if (inputs.length !== 1 || inputs[0] === undefined) {
      throw new Error(
        `the root's module "email" sets ${String(inputs.length)} inputs to var.${variable}, not one`,
      );
    }
    out[variable] = inputs[0].name;
  }
  return out;
}

/** A sample value for a variable of the given type source. */
function sampleOf(name: string, type: string | undefined): HclValue {
  const text = (type ?? 'string').replace(/\s+/g, '');
  if (text === 'bool') return false;
  if (text === 'number') return 1;
  if (/^(?:list|set|tuple)\(/.test(text)) return [];
  if (/^(?:map|object)\(/.test(text)) return new Map();
  return `fixture-${name}`;
}

/** The module's variables in one case: the wired inputs from the case, every other a sample. */
function caseVariables(
  module: HclModule,
  inputs: Readonly<Record<PlanVariable, string>>,
  planCase: PlanCase,
): Record<string, HclValue> {
  const values: Record<PlanVariable, HclValue> = {
    email_spf_include: planCase.spfInclude,
    email_dkim_records: new Map(
      (planCase.dkim ? SAMPLE_DKIM_RECORDS : []).map(({ selector, type, value }) => [
        selector,
        new Map<string, HclValue>([
          ['type', type],
          ['value', value],
        ]),
      ]),
    ),
    email_domain_verification_values: [...SAMPLE_VERIFICATION_VALUES],
    workload_secrets_ready: planCase.gate,
  };
  const wired = new Map(PLAN_VARIABLES.map((variable) => [inputs[variable], variable]));
  const out: Record<string, HclValue> = {};
  for (const block of module.blocks.filter(({ type }) => type === 'variable')) {
    const name = block.labels[0] ?? '';
    const variable = wired.get(name);
    out[name] =
      variable === undefined
        ? sampleOf(name, attribute(block.body, 'type')?.source)
        : values[variable];
  }
  return out;
}

/**
 * The `error_message` source of each precondition of the module's `terraform_data` resources
 * that does not hold, per instance. A module with no such precondition is refused.
 */
function failingPreconditions(module: HclModule, variables: Record<string, HclValue>): string[] {
  const targets = module.blocks.filter(
    (block) =>
      block.type === 'resource' &&
      block.labels[0] === 'terraform_data' &&
      childBlocks(block.body, 'lifecycle').some(
        (lifecycle) => childBlocks(lifecycle.body, 'precondition').length > 0,
      ),
  );
  if (targets.length === 0) {
    throw new Error('the email module has no terraform_data with a precondition (050 D7)');
  }
  return targets.flatMap((block) =>
    instancesOf(block, module, variables).flatMap((bindings) =>
      childBlocks(block.body, 'lifecycle')
        .flatMap((lifecycle) => childBlocks(lifecycle.body, 'precondition'))
        .flatMap((precondition) => {
          const condition = attribute(precondition.body, 'condition');
          const holds =
            condition !== undefined &&
            evaluate(condition.expression, { module, variables, bindings }) === true;
          return holds
            ? []
            : [attribute(precondition.body, 'error_message')?.source ?? '<no error_message>'];
        }),
    ),
  );
}

function expectCases(tree: InfraTree): void {
  const module = tree.children.get(EMAIL_SOURCE);
  if (module === undefined) throw new Error(`no ${EMAIL_SOURCE} module`);
  const inputs = wiredInputs(tree);
  for (const planCase of PLAN_CASES) {
    const failing = failingPreconditions(module, caseVariables(module, inputs, planCase));
    if (planCase.names === undefined) {
      expect(failing, `${planCase.name}: every precondition holds`).toEqual([]);
    } else {
      expect(failing.length, `${planCase.name}: a precondition fails`).toBeGreaterThan(0);
      expect(
        failing.some((message) => message.includes(planCase.names ?? '')),
        `${planCase.name}: a failing precondition names ${planCase.names}\n${failing.join('\n')}`,
      ).toBe(true);
    }
  }
}

/** `049` D3: the relay values that arrive as a string, and those that arrive as HCL text. */
const RELAY_STRINGS = { smtp_host: 'relay.example.test', email_spf_include: SAMPLE_SPF_INCLUDE };
const RELAY_COLLECTIONS = {
  email_recipient_domain_allowlist: /^list\(string\)$/,
  email_dkim_records: /^map\(object\(/,
  email_domain_verification_values: /^list\(string\)$/,
};

/** The `error_message` sources of a root variable's validations that refuse `value`. */
function refusals(root: HclModule, name: string, value: HclValue): string[] {
  const block = root.blocks.find(({ type, labels }) => type === 'variable' && labels[0] === name);
  if (block === undefined) throw new Error(`the root declares no variable "${name}"`);
  return childBlocks(block.body, 'validation').flatMap(({ body }) => {
    const condition = attribute(body, 'condition');
    if (condition === undefined) throw new Error(`a validation of "${name}" has no condition`);
    return evaluate(condition.expression, { module: root, variables: { [name]: value } }) === true
      ? []
      : [attribute(body, 'error_message')?.source ?? '<no error_message>'];
  });
}

/**
 * `049` task 2.3 (design D3), scenario "A missing relay value stops the plan": **WHEN** a plan runs
 * and the environment's relay host is not set **THEN** the plan fails and names the variable.
 *
 * GitHub gives an unset variable as an empty string. A string variable receives it as `""`, so its
 * validation must refuse it. A list or a map is parsed as HCL, and an empty text does not parse, so
 * its type is what refuses it; "none" is written `[]` or `{}`.
 */
describe('infra: the relay values have no silent absence (049 task 2.3, D3)', () => {
  it('A missing relay value stops the plan', () => {
    const { root } = loadInfraTree();
    for (const [name, sample] of Object.entries(RELAY_STRINGS)) {
      const messages = refusals(root, name, '');
      expect(messages.length, `an empty ${name} is refused`).toBeGreaterThan(0);
      expect(messages.join('\n'), 'the refusal names the variable').toContain(name);
      expect(refusals(root, name, sample), `a set ${name} is accepted`).toEqual([]);
    }
    for (const [name, type] of Object.entries(RELAY_COLLECTIONS)) {
      const body = root.blocks.find(
        (block) => block.type === 'variable' && block.labels[0] === name,
      )?.body;
      if (body === undefined) throw new Error(`the root declares no variable "${name}"`);
      expect(
        (attribute(body, 'type')?.source ?? '').replace(/\s+/g, ''),
        `${name} is a collection, so an empty text does not parse`,
      ).toMatch(type);
      expect(attribute(body, 'default'), `${name} has no default`).toBeUndefined();
    }
  });
});

const DKIM_CONDITION = '!var.workload_secrets_ready || length(var.dkim_records) > 0';

describe('infra: missing relay values stop an enabled environment (050 D7, task 4.5; spec scenario)', () => {
  it('missing relay values stop an enabled environment', () => {
    expectCases(loadInfraTree());
  });

  it('the evaluation is not vacuous: the sample module passes the cases, a module whose DKIM precondition always holds lets a missing DKIM record through, and a module without the preconditions is refused', () => {
    expectCases(sampleTree());

    expect(SAMPLE_EMAIL).toContain(DKIM_CONDITION);
    const lax = sampleTree([{ file: 'email', from: DKIM_CONDITION, to: 'true' }]);
    const laxModule = lax.children.get(EMAIL_SOURCE);
    if (laxModule === undefined) throw new Error('no sample email module');
    const noDkim = PLAN_CASES.find(({ names }) => names === 'email_dkim_records');
    if (noDkim === undefined) throw new Error('no DKIM case');
    expect(
      failingPreconditions(laxModule, caseVariables(laxModule, wiredInputs(lax), noDkim)),
      'a module whose DKIM precondition always holds',
    ).toEqual([]);

    const header = 'resource "terraform_data" "vendor_values" {';
    const none = sampleTree([
      { file: 'email', from: SAMPLE_EMAIL.slice(SAMPLE_EMAIL.indexOf(header)), to: '' },
    ]);
    const noneModule = none.children.get(EMAIL_SOURCE);
    if (noneModule === undefined) throw new Error('no sample email module');
    expect(() =>
      failingPreconditions(noneModule, caseVariables(noneModule, wiredInputs(none), noDkim)),
    ).toThrow(/has no terraform_data with a precondition/);
  });
});

// ---------------------------------------------------------------------------------------
// Task 4.6: no Azure Communication Services resource or policy remains.
// ---------------------------------------------------------------------------------------

const COMMUNICATION_TYPES =
  /^(?:azurerm_communication_service|azurerm_email_communication_service\w*)$/;

describe('infra: no Azure Communication Services resource or policy remains (050 D7, D9, task 4.6)', () => {
  it('no Microsoft.Communication resource and no ACS policy remain', () => {
    const tree = loadInfraTree();
    const modules = [
      ['infra (root)', tree.root] as const,
      ...[...tree.children].map(([source, module]) => [source, module] as const),
    ];
    const found = modules.flatMap(([source, module]) =>
      module.blocks
        .filter((block) => block.type === 'resource' || block.type === 'data')
        .filter((block) => {
          const type = block.labels[0] ?? '';
          if (COMMUNICATION_TYPES.test(type)) return true;
          if (type !== 'azapi_resource' && type !== 'azapi_data_plane_resource') return false;
          const azapiType = block.body.attributes.find(({ name }) => name === 'type')?.source ?? '';
          return /Microsoft\.Communication\//i.test(azapiType);
        })
        .map((block) => `${source}: ${block.type} ${block.labels.join('.')}`),
    );
    expect(found, 'Microsoft.Communication resources and data sources under infra/').toEqual([]);
    expect(
      [...registeredPolicyIds()].filter((id) => id.startsWith('TAYZU_ACS_')),
      'ACS policies registered under infra/__fixtures__/checkov',
    ).toEqual([]);
    expect(
      readdirSync(FIXTURES_ROOT).filter((name) => name.startsWith('checkov-acs-')),
      "the ACS policies' self-test fixtures",
    ).toEqual([]);
    expect(existsSync(join(CHECKOV_EXTERNAL_CHECKS_DIR, 'TAYZU_MAIL_001.yaml'))).toBe(true);
  });
});
