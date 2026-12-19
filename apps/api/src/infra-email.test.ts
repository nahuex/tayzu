/**
 * `046` task 7.3 (design D3, D5, D6; Resolved decisions Q3, Q41, Q55, Q80, Q89, Q90; N25): the email
 * resource and its narrow role. D5: "**Email** (C1, Q55): a custom role definition, `Tayzu
 * ACS Email Sender`, holding only `Microsoft.Communication/CommunicationServices/Read`,
 * `Microsoft.Communication/CommunicationServices/Write` and
 * `Microsoft.Communication/EmailServices/write`, the only set Microsoft documents for sending
 * with an Entra identity [...], assignable only at the one sending ACS resource. [...] It is
 * assigned to the identities of the API and the warning job (the only workloads that declare
 * `ACS_ENDPOINT` [...]) and to the operator PIM group". Q3: "ACS data location Europe".
 * Context, Q41: ACS through azapi, `Microsoft.Communication/communicationServices@2026-03-18`,
 * `location = "global"`, `dataLocation = "Europe"`, `disableLocalAuth = true`. SEC11 (N25):
 * "ACS with a dedicated domain, a single sender, tracking off, SPF, DKIM and a DMARC policy of
 * `quarantine` or `reject` as code".
 *
 * Spec scenario "The email role is narrow" (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** the email role and its assignments are evaluated
 * - **THEN** the role holds only the documented send actions, its scope is the one email
 *   resource, and its assignees are exactly the email-sending workloads and the operator group
 *
 * This file covers the role's actions and scope, the email resource and its records; the
 * assignees are covered by the task 7.3 block of `infra-workloads.test.ts`, which compares them
 * with the manifest.
 *
 * Task 7.3 Verify: policies `TAYZU_ACS_001` (the custom role holds only the three actions, Q55,
 * and is assignable only at the ACS resource), `TAYZU_ACS_002` (Europe as the data location, a
 * dedicated domain, engagement and click tracking off, a single sender username) and
 * `TAYZU_ACS_003` (SPF, DKIM and DMARC records in the DNS zone, the DMARC policy `p=quarantine`
 * or `p=reject`).
 *
 * ## Contract (red phase: `infra/modules/email` is an empty placeholder)
 *
 * - The three policies, YAML under `infra/__fixtures__/checkov` (each file documents its
 *   rules): zero failed checks with each environment's variables file, the
 *   `workload_secrets_ready` gate off and on; and each evaluates and passes what it is about
 *   on the real tree, so none is vacuous: `TAYZU_ACS_001` the role definition,
 *   `TAYZU_ACS_002` the ACS resource, the email service, the domain and the sender,
 *   `TAYZU_ACS_003` the SPF, both DKIM and the DMARC records. Self-tests over
 *   `__fixtures__/checkov-acs-00{1,2,3}/` (never part of `infra/`).
 * - What Checkov cannot see (no connection across modules, no count of resources, no value
 *   built from `data.*` or an unset root variable), read from the HCL by
 *   `__fixtures__/email-infra.ts`, per environment, per sample public host name and with the
 *   gate off and on:
 *   - exactly one ACS resource, one email service, one domain and one sender username under
 *     `infra/`, all `azapi_resource`s in `infra/modules/email`, none with count or for_each,
 *     and no `azurerm_communication_service` or `azurerm_email_communication_service*` (Q41;
 *     the secrets check of task 5.4 already refuses them as key-bearing);
 *   - the ACS resource and the email service in the environment's resource group
 *     (`parent_id` evaluates to `data.azurerm_resource_group.environment.id`), the domain
 *     under the service, the sender under the domain;
 *   - Resolved decision Q90 (Azure links only a verified email domain): the ACS resource's
 *     `body.properties.linkedDomains`, evaluated per scenario, is exactly
 *     `[azapi_resource.<the domain>.id]` with the `workload_secrets_ready` gate on and `[]`
 *     with it off, as `linkedDomains = var.workload_secrets_ready ?
 *     [azapi_resource.domain.id] : []` gives; an ungated, inverted or otherwise gated link,
 *     a link to another resource, or no `linkedDomains`, is found;
 *   - the dedicated domain is one DNS label under the public host name (so it is in D3's zone
 *     and is not the web host itself), whatever the host name; the sender's name and
 *     `body.properties.username` are one same local part;
 *   - the location is the top-level argument: the literal `"global"` on the ACS resource and
 *     the email service, none or `"global"` on the domain and the sender, never a `location`
 *     in `body` (Q41, Q89);
 *   - one role definition named `Tayzu ACS Email Sender` under `infra/`, in the email module,
 *     no count or for_each, its actions exactly Q55's three and no data action, its `scope`
 *     `azapi_resource.<the ACS resource>.id` and its `assignable_scopes` exactly that one;
 *   - every assignment of the role is in the email module, names it as
 *     `azurerm_role_definition.<the role>.role_definition_resource_id`, is scoped to the ACS
 *     resource, and gives it to a workload identity as `ServicePrincipal` or to
 *     `var.operator_group_object_id` as `Group`; no other role assignment under `infra/` is on
 *     the ACS resource;
 *   - in the zone of the public host name (the one `azurerm_dns_zone` named after it, D3) and
 *     in that zone's resource group: one TXT record set at the domain holding exactly one SPF
 *     value, `include:spf.protection.outlook.com` and ` -all`; a CNAME at
 *     `selector1-azurecomm-prod-net._domainkey.<domain>` to
 *     `selector1-azurecomm-prod-net._domainkey.azurecomm.net`, and one for `selector2`; one TXT
 *     record set at `_dmarc.<domain>` whose one value is `v=DMARC1; p=quarantine|reject...`;
 *     no CNAME at `_dmarc.<domain>`.
 * - The readings are not vacuous: a compliant sample (`__fixtures__/email-infra-sample.ts`)
 *   reads clean, and each mutation of it is found.
 * - The pinned Checkov cannot run: the test fails with the runner's message, never skips (D2).
 *
 * ## The shape the implementation needs (for the implementer)
 *
 * `__fixtures__/email-infra-sample.ts` is a compliant sample (names may differ). In short:
 *
 * - `infra/modules/email`, called by the root as `module "email"`, holds everything Checkov
 *   must connect: the four `azapi_resource`s (the secrets check refuses the azurerm email
 *   resources), the role definition and its assignments (`scope` and `assignable_scopes`
 *   reference `azapi_resource.<acs>.id`, which Checkov renders; a root-built id such as
 *   `${data.azurerm_resource_group.environment.id}/providers/...` is not rendered, so the
 *   policy would report the role under neither result), and the DNS records, with
 *   `zone_name` a variable the root sets to `var.public_host_name` and `resource_group_name`
 *   the environment's resource group (the edge module's zone is named the same). The records
 *   may live in the edge module instead, with `zone_name = azurerm_dns_zone.<zone>.name`.
 * - The root builds the ACS name, the domain (`<label>.${var.public_host_name}`) and the
 *   sender's username as locals, passes them to the email module, and builds the containers'
 *   `acs_endpoint` and `email_sender_address` from the same locals (task 7.3 block of
 *   `infra-workloads.test.ts`).
 * - The principals of the workload assignments reach the email module from an identities
 *   module output that maps each workload to its identity's `principal_id` (for example a
 *   `principal_id` added to `workload_identities`); the operator group's is
 *   `var.operator_group_object_id`, passed through from the root's variable.
 * - `location = "global"` is what Azure requires of the ACS resource and the email service
 *   (design Context, Q41), as the top-level argument, never in `body` (Resolved decision
 *   Q89): `TAYZU_ACS_002` requires it there, and `TAYZU_NET_006` (task 4.3, amended by Q89)
 *   accepts a top-level `"global"` on exactly the four Communication azapi types, and no
 *   Checkov skip is added. The domain and the sender may have no location, or `"global"`.
 *
 * ## Why this fails right now
 *
 * `infra/modules/email` declares nothing and the root does not call it: the readings report
 * the missing resources, role and records, and the policies evaluate nothing on the real tree,
 * so the "evaluates and passes" cases fail. The policies' zero-failed cases and self-tests pass.
 *
 * Amendment (Resolved decision Q90, red): `infra/modules/email` links the domain with no gate
 * (`linkedDomains = [azapi_resource.domain.id]`), so the readings find the link with the gate
 * off. TAYZU_ACS_002 does not read `linkedDomains` and is unchanged; the gate is read here.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  SAMPLE_ENVIRONMENTS,
  sampleTree,
  type SampleEdit,
} from './__fixtures__/email-infra-sample.js';
import {
  loadInfraTree,
  readEmailResources,
  readEmailWiring,
  readRecords,
  readSenderRole,
  RECORD_KINDS,
  SAMPLE_HOSTS,
  scenarios,
  type InfraTree,
} from './__fixtures__/email-infra.js';

const POLICIES = [
  {
    id: 'TAYZU_ACS_001',
    about: 'the custom role holds only the three documented send actions, at the ACS resource',
  },
  {
    id: 'TAYZU_ACS_002',
    about: 'Europe, a dedicated domain, tracking off and a single sender username',
  },
  {
    id: 'TAYZU_ACS_003',
    about: 'SPF, DKIM and DMARC records, the DMARC policy quarantine or reject',
  },
] as const;

type AcsPolicyId = (typeof POLICIES)[number]['id'];

const POLICY_IDS: readonly AcsPolicyId[] = POLICIES.map(({ id }) => id);

const GATE_VARIABLE = 'workload_secrets_ready';
const GATES = ['off', 'on'] as const;
type Gate = (typeof GATES)[number];

const FIXTURES_ROOT = fileURLToPath(new URL('./__fixtures__/', import.meta.url));
const FIXTURE_DIRS: Readonly<Record<AcsPolicyId, string>> = {
  TAYZU_ACS_001: join(FIXTURES_ROOT, 'checkov-acs-001'),
  TAYZU_ACS_002: join(FIXTURES_ROOT, 'checkov-acs-002'),
  TAYZU_ACS_003: join(FIXTURES_ROOT, 'checkov-acs-003'),
};

/** Each Checkov container takes about 10 s to start; the runs go in parallel. */
const CHECKOV_TIMEOUT_MS = 300_000;

const ENVIRONMENTS = environmentVarFiles();
const environmentGates = ENVIRONMENTS.flatMap(({ environment }) =>
  GATES.map((gate) => ({ environment, gate })),
);
const policyRuns = environmentGates.flatMap(({ environment, gate }) =>
  POLICY_IDS.map((id) => ({ environment, gate, id })),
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
const fixtureRuns = new Map<AcsPolicyId, CheckovReport>();

function runKey(environment: string, gate: Gate): string {
  return `${environment}/${gate}`;
}

function realRun(environment: string, gate: Gate, id: AcsPolicyId): CheckovPolicyOutcome {
  const report = realRuns.get(runKey(environment, gate));
  if (report === undefined) throw new Error(`no Checkov run for ${environment}, gate ${gate}`);
  return outcomeOf(report, id);
}

function fixtureRun(id: AcsPolicyId): CheckovPolicyOutcome {
  const report = fixtureRuns.get(id);
  if (report === undefined) throw new Error(`no Checkov run of the ${id} fixture`);
  return outcomeOf(report, id);
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'tayzu-infra-email-'));
  const real = environmentGates.map(async ({ environment, gate }) => {
    const path = ENVIRONMENTS.find((found) => found.environment === environment)?.path ?? '';
    realRuns.set(
      runKey(environment, gate),
      await runCheckov({
        checks: POLICY_IDS,
        varFile: writeGateVarFile(path, scratch, environment, gate),
      }),
    );
  });
  const fixtures = POLICY_IDS.map(async (id) => {
    fixtureRuns.set(
      id,
      await runCheckov({
        checks: [id],
        varFile: join(FIXTURE_DIRS[id], 'fixture.tfvars.json'),
        directory: FIXTURE_DIRS[id],
      }),
    );
  });
  await Promise.all([...real, ...fixtures]);
}, CHECKOV_TIMEOUT_MS);

afterAll(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------
// The readings of the real tree.
// ---------------------------------------------------------------------------------------

function readAll(tree: InfraTree, environments = SAMPLE_ENVIRONMENTS) {
  const all = scenarios(tree, environments);
  const email = readEmailResources(tree, all);
  const role = readSenderRole(tree, email.acsLabel, all);
  const records = readRecords(tree, email.values);
  return { all, email, role, records };
}

function readReal() {
  const tree = loadInfraTree();
  const all = scenarios(tree);
  const email = readEmailResources(tree, all);
  const role = readSenderRole(tree, email.acsLabel, all);
  const records = readRecords(tree, email.values);
  return { tree, all, email, role, records };
}

// ---------------------------------------------------------------------------------------
// The policies on the real tree.
// ---------------------------------------------------------------------------------------

describe('infra: the email policies hold in both environments, the secrets gate off and on (046 D5, task 7.3)', () => {
  it.each(POLICY_IDS)('%s is a policy registered under infra/__fixtures__/checkov', (id) => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${id} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(id);
  });

  it.each(policyRuns)(
    '$environment, gate $gate: zero failed $id checks',
    ({ environment, gate, id }) => {
      expect(
        realRun(environment, gate, id).failed.map(describeResult),
        `resources failing ${id} (${POLICIES.find((policy) => policy.id === id)?.about ?? ''})`,
      ).toEqual([]);
    },
  );

  it.each(environmentGates)(
    '$environment, gate $gate: TAYZU_ACS_001 evaluates and passes the Tayzu ACS Email Sender role definition of the email module',
    ({ environment, gate }) => {
      const { role } = readReal();
      expect(
        role.definitionAddress,
        'the email module declares the Tayzu ACS Email Sender role definition',
      ).toBeDefined();
      expect(resources(realRun(environment, gate, 'TAYZU_ACS_001').passed)).toContain(
        role.definitionAddress ?? '<the role definition>',
      );
    },
  );

  it.each(environmentGates)(
    '$environment, gate $gate: TAYZU_ACS_002 evaluates and passes the ACS resource, the email service, the domain and the sender',
    ({ environment, gate }) => {
      const { email } = readReal();
      const passed = resources(realRun(environment, gate, 'TAYZU_ACS_002').passed);
      for (const kind of ['acs', 'emailService', 'domain', 'sender'] as const) {
        const address = email.addresses[kind];
        expect(address, `the email module declares the ${kind} azapi resource once`).toBeDefined();
        expect(passed, `TAYZU_ACS_002 passes the ${kind}`).toContain(address ?? `<${kind}>`);
      }
    },
  );

  it.each(environmentGates)(
    '$environment, gate $gate: TAYZU_ACS_003 evaluates and passes the SPF, both DKIM and the DMARC records',
    ({ environment, gate }) => {
      const { records } = readReal();
      const passed = resources(realRun(environment, gate, 'TAYZU_ACS_003').passed);
      for (const kind of RECORD_KINDS) {
        const address = records.addresses[kind];
        expect(address, `the ${kind} record of the sending domain is declared`).toBeDefined();
        expect(passed, `TAYZU_ACS_003 passes the ${kind} record`).toContain(address ?? `<${kind}>`);
      }
    },
  );
});

// ---------------------------------------------------------------------------------------
// What Checkov cannot see, on the real tree.
// ---------------------------------------------------------------------------------------

describe('infra: The email role is narrow: the role holds only the documented send actions and its scope is the one email resource (spec scenario; 046 D5, Q55)', () => {
  it('one Tayzu ACS Email Sender role definition exists under infra/, in the email module with the ACS resource, never repeated', () => {
    const { role } = readReal();
    expect(
      role.definitionAddress,
      'one role definition named "Tayzu ACS Email Sender" under infra/, in the email module',
    ).toBeDefined();
    expect(role.definitionAddress ?? '', 'module.<email>.azurerm_role_definition.<name>').toMatch(
      /^module\.[\w-]+\.azurerm_role_definition\.[\w-]+$/,
    );
    expect(
      role.findings.filter((finding) => / has (?:count|for_each) \(one, always\)$/.test(finding)),
      'the role definition is never repeated',
    ).toEqual([]);
  });

  it("the role holds exactly Q55's three actions and no data action, is defined and assignable at the ACS resource only, and every assignment of it names it by reference and is scoped to the ACS resource", () => {
    const { role } = readReal();
    expect(role.definitionAddress, 'the email module declares the role definition').toBeDefined();
    expect(role.assignments.length, 'the role has assignments').toBeGreaterThan(0);
    expect(role.findings, 'the role, its scope and its assignments').toEqual([]);
  });
});

describe('infra: the email resource: Europe, a dedicated domain, tracking off, a single sender (046 D5; Q3, Q41; N25)', () => {
  it('exactly one ACS resource, one email service, one domain and one sender username exist under infra/, as azapi resources of the email module, linked together, in the environment, the domain one label under the public host name', () => {
    const { email } = readReal();
    expect(email.acsLabel, 'the email module declares the ACS resource').toBeDefined();
    expect(email.findings, 'the email resources').toEqual([]);
  });

  it('the ACS resource links the domain exactly when workload_secrets_ready is on: [the domain id] with the gate on, [] with it off (Resolved decision Q90)', () => {
    const { all, email } = readReal();
    expect(email.acsLabel, 'the email module declares the ACS resource').toBeDefined();
    expect(
      all.map(({ gate }) => gate),
      'every environment and host is read with the gate off and on',
    ).toEqual(expect.arrayContaining([false, true]));
    expect(
      email.findings.filter((finding) => /linkedDomains/.test(finding)),
      "the ACS resource's body.properties.linkedDomains per scenario",
    ).toEqual([]);
  });

  it('the dedicated domain follows the public host name: a different host name gives a different domain under it', () => {
    const { email } = readReal();
    for (const host of SAMPLE_HOSTS) {
      const domains = new Set(
        email.values.filter(({ scenario }) => scenario.host === host).map(({ domain }) => domain),
      );
      expect([...domains], `the domain for ${host}`).toHaveLength(1);
      const [domain] = domains;
      expect(domain ?? '', `the domain for ${host}`).toMatch(
        new RegExp(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.${host.replace(/\./g, '\\.')}$`),
      );
    }
  });

  it('the single sender has one username in every environment', () => {
    const { email } = readReal();
    const usernames = new Set(email.values.map(({ username }) => username));
    expect([...usernames], 'the sender usernames').toHaveLength(1);
    expect([...usernames][0] ?? '', 'one local part').toMatch(
      /^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/,
    );
  });
});

describe("infra: the sending domain's SPF, DKIM and DMARC records are in the DNS zone (046 D3, D5; N25)", () => {
  it('the SPF, both DKIM and the DMARC records of the domain are in the zone of the public host name and its resource group, with the values ACS needs and a DMARC policy of quarantine or reject', () => {
    const { records } = readReal();
    expect(records.findings, 'the records of the sending domain').toEqual([]);
    for (const kind of RECORD_KINDS) {
      expect(records.addresses[kind], `the ${kind} record`).toBeDefined();
    }
  });
});

// ---------------------------------------------------------------------------------------
// The policies are not vacuous.
// ---------------------------------------------------------------------------------------

interface SelfTestCase {
  readonly resource: string;
  readonly why: string;
}

const PASSES: Readonly<Record<AcsPolicyId, readonly SelfTestCase[]>> = {
  TAYZU_ACS_001: [
    { resource: 'azurerm_role_definition.sender', why: 'the three actions at the ACS resource' },
    {
      resource: 'azurerm_role_definition.other_role',
      why: 'another role, no Communication action',
    },
    {
      resource: 'module.email.azurerm_role_definition.acs_email_sender',
      why: 'the real shape, in the module of the ACS resource',
    },
  ],
  TAYZU_ACS_002: [
    { resource: 'azapi_resource.acs', why: 'global, Europe, local auth off' },
    { resource: 'azapi_resource.email_service', why: 'the email service in Europe' },
    { resource: 'azapi_resource.domain', why: 'customer managed, tracking off' },
    { resource: 'azapi_resource.sender', why: 'one local part' },
    { resource: 'azapi_resource.relay', why: 'another provider' },
  ],
  TAYZU_ACS_003: [
    { resource: 'azurerm_dns_txt_record.spf', why: 'SPF with the ACS include and -all' },
    { resource: 'azurerm_dns_cname_record.dkim1', why: 'DKIM selector 1' },
    { resource: 'azurerm_dns_cname_record.dkim2', why: 'DKIM selector 2, a trailing dot' },
    { resource: 'azurerm_dns_txt_record.dmarc_reject', why: 'DMARC p=reject' },
    { resource: 'azurerm_dns_txt_record.dmarc_quarantine', why: 'DMARC p=quarantine' },
    { resource: 'azurerm_dns_txt_record.other_txt', why: 'another TXT record' },
    { resource: 'azurerm_dns_cname_record.other_cname', why: 'another CNAME' },
  ],
};

const FAILS: Readonly<Record<AcsPolicyId, readonly SelfTestCase[]>> = {
  TAYZU_ACS_001: [
    { resource: 'azurerm_role_definition.extra_action', why: 'a fourth action (listKeys)' },
    {
      resource: 'azurerm_role_definition.extra_action_second_block',
      why: 'a fourth action in a second permissions block',
    },
    { resource: 'azurerm_role_definition.wildcard', why: 'Microsoft.Communication/*' },
    { resource: 'azurerm_role_definition.missing_action', why: 'a documented action missing' },
    { resource: 'azurerm_role_definition.data_action', why: 'a data action' },
    { resource: 'azurerm_role_definition.resource_group_scope', why: 'the resource group' },
    {
      resource: 'azurerm_role_definition.resource_group_assignable',
      why: 'also assignable at the resource group',
    },
    { resource: 'azurerm_role_definition.relay_scope', why: 'another azapi resource' },
    { resource: 'azurerm_role_definition.second_acs_role', why: 'a second role reaching ACS' },
    { resource: 'azurerm_role_definition.other_role_wildcard', why: 'a * action' },
  ],
  TAYZU_ACS_002: [
    { resource: 'azapi_resource.acs_regional', why: 'a region, not "global"' },
    { resource: 'azapi_resource.acs_body_location', why: 'location "global" in the body (Q89)' },
    {
      resource: 'azapi_resource.acs_both_locations',
      why: 'location "global" top-level and in the body (Q89)',
    },
    { resource: 'azapi_resource.acs_no_location', why: 'no location' },
    {
      resource: 'azapi_resource.email_service_body_location',
      why: "the email service's location in the body (Q89)",
    },
    { resource: 'azapi_resource.domain_body_location', why: "the domain's location in the body" },
    { resource: 'azapi_resource.domain_regional', why: 'the domain in a region' },
    { resource: 'azapi_resource.sender_body_location', why: "the sender's location in the body" },
    { resource: 'azapi_resource.acs_united_states', why: 'data outside Europe' },
    { resource: 'azapi_resource.acs_local_auth', why: 'local auth on' },
    { resource: 'azapi_resource.acs_local_auth_default', why: 'local auth left to the default' },
    { resource: 'azapi_resource.email_service_united_states', why: 'email data outside Europe' },
    { resource: 'azapi_resource.email_service_regional', why: 'the email service in a region' },
    { resource: 'azapi_resource.domain_azure_managed', why: 'the shared Azure-managed domain' },
    { resource: 'azapi_resource.domain_tracking', why: 'engagement tracking on' },
    { resource: 'azapi_resource.domain_tracking_default', why: 'tracking left to the default' },
    { resource: 'azapi_resource.sender_address', why: 'a whole address, not a local part' },
    {
      resource: 'azapi_resource.suppression_list',
      why: 'a Communication type D5 does not declare',
    },
  ],
  TAYZU_ACS_003: [
    { resource: 'azurerm_dns_txt_record.dmarc_none', why: 'DMARC p=none' },
    { resource: 'azurerm_dns_txt_record.dmarc_no_policy', why: 'DMARC with no policy' },
    {
      resource: 'azurerm_dns_txt_record.dmarc_policy_not_second',
      why: 'the policy not right after the version',
    },
    { resource: 'azurerm_dns_txt_record.dmarc_two_values', why: 'a second, weaker DMARC value' },
    { resource: 'azurerm_dns_cname_record.dmarc_cname', why: 'DMARC handed away by a CNAME' },
    { resource: 'azurerm_dns_txt_record.spf_soft_fail', why: 'SPF ~all' },
    { resource: 'azurerm_dns_txt_record.spf_pass_all', why: 'SPF +all' },
    { resource: 'azurerm_dns_txt_record.spf_no_include', why: "SPF without ACS's include" },
    { resource: 'azurerm_dns_txt_record.spf_look_alike', why: 'a look-alike include' },
    { resource: 'azurerm_dns_cname_record.dkim_wrong_target', why: 'DKIM to another host' },
    { resource: 'azurerm_dns_cname_record.dkim_crossed', why: 'the selectors crossed' },
    { resource: 'azurerm_dns_cname_record.dkim_selector3', why: 'a selector ACS does not use' },
  ],
};

const selfTestPasses = POLICY_IDS.flatMap((id) =>
  PASSES[id].map((testCase) => ({ id, ...testCase })),
);
const selfTestFails = POLICY_IDS.flatMap((id) =>
  FAILS[id].map((testCase) => ({ id, ...testCase })),
);

describe('infra: the email policies are not vacuous (self-tests over __fixtures__/checkov-acs-00*)', () => {
  it.each(selfTestPasses)('$id passes $resource: $why', ({ id, resource }) => {
    const outcome = fixtureRun(id);
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(selfTestFails)('$id fails $resource: $why', ({ id, resource }) => {
    const outcome = fixtureRun(id);
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });
});

// ---------------------------------------------------------------------------------------
// The readings are not vacuous.
// ---------------------------------------------------------------------------------------

const SECOND_SENDER = `resource "azapi_resource" "sender_two" {
  type      = "Microsoft.Communication/emailServices/domains/senderUsernames@2023-04-01"
  name      = "alerts"
  parent_id = azapi_resource.domain.id

  body = {
    properties = {
      username = "alerts"
    }
  }
}

resource "azurerm_role_definition"`;

const ROLE_SCOPE = 'scope             = azapi_resource.communication.id';
const ASSIGNMENT_SCOPE = 'scope              = azapi_resource.communication.id';

interface ReadingCase {
  readonly name: string;
  readonly edits: readonly SampleEdit[];
  readonly reading: 'email' | 'role' | 'records' | 'wiring';
  readonly finding: RegExp;
}

/** The compliant sample's link of the domain, gated by `workload_secrets_ready` (Q90). */
const GATED_LINK =
  'linkedDomains    = var.workload_secrets_ready ? [azapi_resource.domain.id] : []';
/** The domain linked while the gate is off (Q90: Azure links only a verified domain). */
const LINKED_WITH_GATE_OFF =
  /gate off: the ACS resource's body\.properties\.linkedDomains is not \[\] \(Q90/;
/** The domain not linked exactly once the gate is on. */
const NOT_LINKED_WITH_GATE_ON =
  /gate on: the ACS resource's body\.properties\.linkedDomains is not \[azapi_resource\.domain\.id\] \(Q90/;

const ACS_LOCATION =
  'parent_id = var.resource_group_id\n  location  = "global"\n\n  body = {\n    properties = {\n      dataLocation     = "Europe"';

const READING_CASES: readonly ReadingCase[] = [
  {
    name: "the ACS resource's location moved into the body (Q89)",
    edits: [
      {
        file: 'email',
        from: ACS_LOCATION,
        to: 'parent_id = var.resource_group_id\n\n  body = {\n    location = "global"\n    properties = {\n      dataLocation     = "Europe"',
      },
    ],
    reading: 'email',
    finding: /the ACS resource has a location in its body/,
  },
  {
    name: 'the email service with no location',
    edits: [
      {
        file: 'email',
        from: 'name      = "tayzu-email"\n  parent_id = var.resource_group_id\n  location  = "global"',
        to: 'name      = "tayzu-email"\n  parent_id = var.resource_group_id',
      },
    ],
    reading: 'email',
    finding: /the email service's top-level location is not "global"/,
  },
  {
    name: 'the domain in a region',
    edits: [
      {
        file: 'email',
        from: 'parent_id = azapi_resource.email_service.id\n  location  = "global"',
        to: 'parent_id = azapi_resource.email_service.id\n  location  = "northeurope"',
      },
    ],
    reading: 'email',
    finding: /the domain's top-level location is not "global"/,
  },
  {
    name: 'a second sender username',
    edits: [{ file: 'email', from: 'resource "azurerm_role_definition"', to: SECOND_SENDER }],
    reading: 'email',
    finding: /2 azapi resources of the sender/,
  },
  {
    name: 'a sender repeated by for_each',
    edits: [
      {
        file: 'email',
        from: 'name      = var.sender_username',
        to: 'for_each  = toset([var.sender_username])\n  name      = each.key',
      },
    ],
    reading: 'email',
    finding: /the sender .* has for_each/,
  },
  {
    name: 'the web host itself as the domain',
    edits: [
      {
        file: 'root',
        from: 'email_domain_name          = "mail.${var.public_host_name}"',
        to: 'email_domain_name          = var.public_host_name',
      },
    ],
    reading: 'email',
    finding: /is not one label under the public host name/,
  },
  {
    name: 'a domain hard-coded for one host name',
    edits: [
      {
        file: 'root',
        from: 'email_domain_name          = "mail.${var.public_host_name}"',
        to: 'email_domain_name          = "mail.tayzu.example.test"',
      },
    ],
    reading: 'email',
    finding:
      /mail\.tayzu\.example\.test is not one label under the public host name app\.tayzu-sample\.test/,
  },
  {
    name: 'the ACS resource outside the environment',
    edits: [
      {
        file: 'email',
        from: 'name      = var.communication_service_name\n  parent_id = var.resource_group_id',
        to: 'name      = var.communication_service_name\n  parent_id = "/subscriptions/other/resourceGroups/other"',
      },
    ],
    reading: 'email',
    finding: /the ACS resource's parent_id is not the environment's resource group/,
  },
  {
    name: 'the domain linked with no gate (Q90)',
    edits: [
      { file: 'email', from: GATED_LINK, to: 'linkedDomains    = [azapi_resource.domain.id]' },
    ],
    reading: 'email',
    finding: LINKED_WITH_GATE_OFF,
  },
  {
    name: 'the gate inverted (Q90)',
    edits: [
      {
        file: 'email',
        from: GATED_LINK,
        to: 'linkedDomains    = var.workload_secrets_ready ? [] : [azapi_resource.domain.id]',
      },
    ],
    reading: 'email',
    finding: NOT_LINKED_WITH_GATE_ON,
  },
  {
    name: 'the link gated on another variable (Q90)',
    edits: [
      {
        file: 'email',
        from: GATED_LINK,
        to: 'linkedDomains    = var.link_domain ? [azapi_resource.domain.id] : []',
      },
      {
        file: 'email',
        from: 'variable "workload_secrets_ready" {',
        to: 'variable "link_domain" {\n  type    = bool\n  default = true\n}\n\nvariable "workload_secrets_ready" {',
      },
    ],
    reading: 'email',
    finding: LINKED_WITH_GATE_OFF,
  },
  {
    name: "the email module's gate set to a constant by the root (Q90)",
    edits: [
      {
        file: 'root',
        from: 'workload_secrets_ready     = var.workload_secrets_ready',
        to: 'workload_secrets_ready     = true',
      },
    ],
    reading: 'email',
    finding: LINKED_WITH_GATE_OFF,
  },
  {
    name: 'a link to a resource other than the domain (Q90)',
    edits: [
      {
        file: 'email',
        from: GATED_LINK,
        to: 'linkedDomains    = var.workload_secrets_ready ? [azapi_resource.email_service.id] : []',
      },
    ],
    reading: 'email',
    finding: NOT_LINKED_WITH_GATE_ON,
  },
  {
    name: 'the domain linked twice (Q90)',
    edits: [
      {
        file: 'email',
        from: GATED_LINK,
        to: 'linkedDomains    = var.workload_secrets_ready ? [azapi_resource.domain.id, azapi_resource.domain.id] : []',
      },
    ],
    reading: 'email',
    finding: NOT_LINKED_WITH_GATE_ON,
  },
  {
    name: 'no linkedDomains on the ACS resource (Q90)',
    edits: [{ file: 'email', from: GATED_LINK, to: '' }],
    reading: 'email',
    finding: NOT_LINKED_WITH_GATE_ON,
  },
  {
    name: 'an azurerm email resource',
    edits: [
      {
        file: 'email',
        from: 'resource "azurerm_role_definition"',
        to: 'resource "azurerm_email_communication_service" "legacy" {\n  name = "legacy"\n}\n\nresource "azurerm_role_definition"',
      },
    ],
    reading: 'email',
    finding: /azurerm_email_communication_service\.legacy is an azurerm ACS or email resource/,
  },
  {
    name: 'a sender whose name is not its username',
    edits: [
      {
        file: 'email',
        from: 'name      = var.sender_username',
        to: 'name      = "noreply"',
      },
    ],
    reading: 'email',
    finding: /the sender's name and username differ/,
  },
  {
    name: 'a fourth action',
    edits: [
      {
        file: 'email',
        from: '"Microsoft.Communication/EmailServices/write",',
        to: '"Microsoft.Communication/EmailServices/write",\n      "Microsoft.Communication/CommunicationServices/listKeys/action",',
      },
    ],
    reading: 'role',
    finding: /its actions are not exactly/,
  },
  {
    name: 'the role also assignable at the resource group',
    edits: [
      {
        file: 'email',
        from: 'assignable_scopes = [azapi_resource.communication.id]',
        to: 'assignable_scopes = [azapi_resource.communication.id, var.resource_group_id]',
      },
    ],
    reading: 'role',
    finding: /its assignable_scopes are not exactly/,
  },
  {
    name: 'the role defined at the resource group',
    edits: [{ file: 'email', from: ROLE_SCOPE, to: 'scope             = var.resource_group_id' }],
    reading: 'role',
    finding: /azurerm_role_definition\.acs_email_sender: its scope is not/,
  },
  {
    name: 'an assignment scoped to the resource group',
    edits: [
      { file: 'email', from: ASSIGNMENT_SCOPE, to: 'scope              = var.resource_group_id' },
    ],
    reading: 'role',
    finding: /azurerm_role_assignment\.acs_email_sender: its scope is not/,
  },
  {
    name: 'the operator group as a service principal',
    edits: [
      {
        file: 'email',
        from: 'principal_id       = var.operator_group_object_id\n  principal_type     = "Group"',
        to: 'principal_id       = var.operator_group_object_id\n  principal_type     = "ServicePrincipal"',
      },
    ],
    reading: 'role',
    finding: /the operator group's principal_type is not "Group"/,
  },
  {
    name: 'the role named by name instead of by reference',
    edits: [
      {
        file: 'email',
        from: 'role_definition_id = azurerm_role_definition.acs_email_sender.role_definition_resource_id\n  principal_id       = var.operator_group_object_id',
        to: 'role_definition_name = "Tayzu ACS Email Sender"\n  principal_id       = var.operator_group_object_id',
      },
    ],
    reading: 'role',
    finding: /operator_acs_email_sender: role_definition_id is not/,
  },
  {
    name: 'the role assigned from another module',
    edits: [
      {
        file: 'identities',
        from: 'output "workload_identities"',
        to: 'resource "azurerm_role_assignment" "acs" {\n  scope                = "acs"\n  role_definition_name = "Tayzu ACS Email Sender"\n  principal_id         = azurerm_user_assigned_identity.workload["migrate"].principal_id\n}\n\noutput "workload_identities"',
      },
    ],
    reading: 'role',
    finding:
      /\.\/modules\/identities: azurerm_role_assignment\.acs assigns the sender role outside/,
  },
  {
    name: 'another role on the ACS resource',
    edits: [
      {
        file: 'email',
        from: 'resource "azurerm_dns_txt_record" "spf"',
        to: 'resource "azurerm_role_assignment" "owner" {\n  scope                = azapi_resource.communication.id\n  role_definition_name = "Communication and Email Service Owner"\n  principal_id         = var.operator_group_object_id\n  principal_type       = "Group"\n}\n\nresource "azurerm_dns_txt_record" "spf"',
      },
    ],
    reading: 'role',
    finding: /azurerm_role_assignment\.owner gives another role on the ACS resource/,
  },
  {
    name: 'a DMARC policy of none',
    edits: [{ file: 'email', from: 'p=reject; adkim=s', to: 'p=none; adkim=s' }],
    reading: 'records',
    finding: /_dmarc\.mail\.[^ ]+ does not hold exactly one DMARC value/,
  },
  {
    name: 'a soft-failing SPF',
    edits: [{ file: 'email', from: 'outlook.com -all', to: 'outlook.com ~all' }],
    reading: 'records',
    finding: /does not hold exactly one SPF value/,
  },
  {
    name: 'the second DKIM selector missing',
    edits: [
      {
        file: 'email',
        from: 'name                = "selector2-azurecomm-prod-net._domainkey.mail"',
        to: 'name                = "selector3-azurecomm-prod-net._domainkey.mail"',
      },
    ],
    reading: 'records',
    finding: /0 azurerm_dns_cname_record at selector2-azurecomm-prod-net\._domainkey\.mail\./,
  },
  {
    name: 'DMARC in another zone',
    edits: [
      {
        file: 'email',
        from: 'name                = "_dmarc.mail"\n  zone_name           = var.dns_zone_name',
        to: 'name                = "_dmarc.mail"\n  zone_name           = "other.example.test"',
      },
    ],
    reading: 'records',
    finding: /0 azurerm_dns_txt_record at _dmarc\.mail\./,
  },
  {
    name: "a DKIM record outside the zone's resource group",
    edits: [
      {
        file: 'email',
        from: 'name                = "selector1-azurecomm-prod-net._domainkey.mail"\n  zone_name           = var.dns_zone_name\n  resource_group_name = var.resource_group_name',
        to: 'name                = "selector1-azurecomm-prod-net._domainkey.mail"\n  zone_name           = var.dns_zone_name\n  resource_group_name = "elsewhere"',
      },
    ],
    reading: 'records',
    finding: /DKIM 1 is not in the zone's resource group/,
  },
  {
    name: 'the endpoint read from a module.email output',
    edits: [
      {
        file: 'root',
        from: 'acs_endpoint         = "https://${local.communication_service_name}.europe.communication.azure.com"',
        to: 'acs_endpoint         = module.email.endpoint',
      },
    ],
    reading: 'wiring',
    finding: /reads a module\.email output/,
  },
  {
    name: 'an endpoint that is not the ACS resource',
    edits: [
      {
        file: 'root',
        from: 'acs_endpoint         = "https://${local.communication_service_name}.europe.communication.azure.com"',
        to: 'acs_endpoint         = "https://acs.example.test"',
      },
    ],
    reading: 'wiring',
    finding: /acs_endpoint is not the ACS resource's endpoint/,
  },
  {
    name: 'a sender address with another username',
    edits: [
      {
        file: 'root',
        from: 'email_sender_address = "${local.email_sender_username}@${local.email_domain_name}"',
        to: 'email_sender_address = "noreply@${local.email_domain_name}"',
      },
    ],
    reading: 'wiring',
    finding: /email_sender_address is not the single sender's address/,
  },
];

function findingsOf(tree: InfraTree, reading: ReadingCase['reading']): readonly string[] {
  const { email, role, records } = readAll(tree);
  switch (reading) {
    case 'email':
      return email.findings;
    case 'role':
      return role.findings;
    case 'records':
      return records.findings;
    case 'wiring':
      return readEmailWiring(
        tree,
        { endpoint: 'acs_endpoint', address: 'email_sender_address' },
        email.values,
      ).findings;
  }
}

describe('infra: the HCL readings of the email setup are not vacuous (self-tests over __fixtures__/email-infra-sample.ts)', () => {
  it('the compliant sample reads clean: its resources, its role, its records and its wiring', () => {
    const tree = sampleTree();
    const { email, role, records } = readAll(tree);
    expect(email.findings).toEqual([]);
    expect(role.findings).toEqual([]);
    expect(records.findings).toEqual([]);
    expect(
      readEmailWiring(
        tree,
        { endpoint: 'acs_endpoint', address: 'email_sender_address' },
        email.values,
      ).findings,
    ).toEqual([]);
    expect(email.addresses).toEqual({
      acs: 'module.email.azapi_resource.communication',
      emailService: 'module.email.azapi_resource.email_service',
      domain: 'module.email.azapi_resource.domain',
      sender: 'module.email.azapi_resource.sender',
    });
    expect(role.definitionAddress).toBe('module.email.azurerm_role_definition.acs_email_sender');
    expect(records.addresses).toEqual({
      spf: 'module.email.azurerm_dns_txt_record.spf',
      dkim1: 'module.email.azurerm_dns_cname_record.dkim1',
      dkim2: 'module.email.azurerm_dns_cname_record.dkim2',
      dmarc: 'module.email.azurerm_dns_txt_record.dmarc',
    });
  });

  it("the compliant sample's values: the ACS name, the domain under each host name and the one username", () => {
    const { email } = readAll(sampleTree());
    for (const { scenario, acsName, domain, username } of email.values) {
      expect(acsName).toBe(`tayzu-${scenario.environment}-acs`);
      expect(domain).toBe(`mail.${scenario.host}`);
      expect(username).toBe('no-reply');
    }
  });

  it.each(READING_CASES)('the $reading reading finds $name', ({ edits, reading, finding }) => {
    const findings = findingsOf(sampleTree(edits), reading);
    expect(
      findings.some((text) => finding.test(text)),
      findings.join('\n'),
    ).toBe(true);
  });
});
