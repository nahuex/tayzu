/**
 * `046` task 5.6 (design D2, D5, D17; Resolved decisions Q47, Q70, Q72, Q78 to Q82):
 * the operator path. Requirement "Operators reach private resources only through the
 * operator path" (`specs/platform-deployment/spec.md`): "Operator work inside an
 * environment's network [...] MUST go through one declared operator path, an isolated cloud
 * shell inside the environment's network, usable only by the privileged operator group with
 * personal accounts." Its scenario "The operator path is isolated and restricted":
 *
 * - **WHEN** an environment's IaC is statically checked
 * - **THEN** the operator path has its own delegated subnet, a relay reached through a
 *   private endpoint and a storage account with public access off, and only the operator
 *   group is granted its use
 *
 * D17: "Resolved shapes (Q78 to Q81), all in the `operator` module: an
 * `azurerm_network_profile` on the Cloud Shell subnet; an `azurerm_relay_namespace` with a
 * private endpoint (subresource `namespace`) in the private-endpoint subnet and
 * `privatelink.servicebus.windows.net` linked to the VNET; the storage account declared
 * through `azapi` (`Microsoft.Storage/storageAccounts`, no `response_export_values`, so its
 * keys never reach the state, Q81) with public network access disabled, default-deny network
 * rules with no bypass, HTTPS only, TLS 1.2, ZRS and shared key on (Cloud Shell mounts the
 * share with the account key, Q78), its file share and file-share soft delete, and a private
 * endpoint (subresource `file`) with `privatelink.file.core.windows.net` linked to the VNET.
 * The tenant's Azure Container Instance service principal, whose object id comes from the
 * required, uncommitted root variable `container_instance_principal_object_id` (Q79), holds
 * Network Contributor on the VNET and on the network profile and Contributor on the relay;
 * the operator group holds Reader on the network profile and on the relay and Storage
 * Account Key Operator Service Role on the storage account (Q80), and no other principal
 * holds a role on them."
 *
 * Q82 (the human, in chat, on this task's finding): the relay is declared through `azapi`
 * too (`Microsoft.Relay/namespaces`, no `response_export_values`), as Q41 and Q81 did,
 * because `azurerm_relay_namespace` stores the namespace's keys and connection strings in the
 * state. So D17's "`azurerm_relay_namespace`" reads `azapi_resource.relay` here.
 *
 * Task 5.6 Verify: policies `TAYZU_OPS_001` (a Cloud Shell container subnet delegated to
 * container instances), `TAYZU_OPS_002` (its relay reached through a private endpoint and
 * its storage account with public access off) and `TAYZU_OPS_003` (only the operator group
 * variable is granted its use).
 *
 * ## Contract (red phase: `infra/modules/operator` is a stub and the root calls no operator module)
 *
 * - Policies, YAML under `infra/__fixtures__/checkov` (D2), each with its rule and the design
 *   line in its header:
 *   - `TAYZU_OPS_001`: the VNET's inline subnet named `cloud-shell` is delegated to
 *     `Microsoft.ContainerInstance/containerGroups` with exactly `10.20.4.0/24` (Q70), and no
 *     other subnet is so delegated; every `azurerm_network_profile` has an `ip_configuration`
 *     on that subnet (rendered `local.subnet_ids["cloud-shell"]`) and none on another;
 *   - `TAYZU_OPS_002`: every `azapi_resource` of type `Microsoft.Relay/namespaces@...`
 *     declares `body.sku = { name = "Standard", tier = "Standard" }`, has no
 *     `response_export_values` (Q82), and is reached through a private endpoint in the
 *     private-endpoint subnet (`namespace` only, a zone group to a declared zone); every
 *     `azapi_resource` of type `Microsoft.Storage/storageAccounts@...` declares in its body
 *     kind `StorageV2`, sku `Standard_ZRS`, `publicNetworkAccess = "Disabled"`,
 *     `supportsHttpsTrafficOnly = true`, `minimumTlsVersion = "TLS1_2"`,
 *     `allowBlobPublicAccess = false`, `allowSharedKeyAccess = true`,
 *     `networkAcls.defaultAction = "Deny"`, `networkAcls.bypass = "None"`, has no
 *     `response_export_values`, and is reached through a private endpoint (`file` only) in
 *     the private-endpoint subnet; every file service (`.../fileServices@...`) is `default`,
 *     has a declared parent and enables `shareDeleteRetentionPolicy`. Checkov 3.4.6 reads the
 *     azapi `body` as nested attributes, so the body is checked in YAML (the self-test
 *     proves each body rule bites);
 *   - `TAYZU_OPS_003`: every role assignment scoped to a network profile,
 *     `azapi_resource.relay` or `azapi_resource.storage` is one of D17's: the operator group (`principal_id` the root
 *     variable `operator_group_object_id`, type `Group`) as `Reader` on the profile or the
 *     relay or `Storage Account Key Operator Service Role` on the storage account; the Azure
 *     Container Instance service principal (`container_instance_principal_object_id`, type
 *     `ServicePrincipal`) as `Network Contributor` on the profile or `Contributor` on the
 *     relay; and that service principal holds nothing but `Network Contributor` on the VNET
 *     (`azurerm_virtual_network.this.id`) or the profile and `Contributor` on the relay.
 * - The layout (Checkov makes no connection across modules): everything below in the
 *   `operator` module, `module.operator` of the root, except the subnet (task 4.4's
 *   `cloud-shell` subnet of `infra/modules/network`, already delegated):
 *   - `azurerm_network_profile.cloud_shell`, its `container_network_interface`'s
 *     `ip_configuration.subnet_id = var.cloud_shell_subnet_id`;
 *   - `azapi_resource.relay` (Q82) of type `Microsoft.Relay/namespaces@<YYYY-MM-DD>` (the
 *     pinned azapi 2.14.0 accepts 2016-07-01, 2017-04-01, 2021-11-01, 2024-01-01 and
 *     2026-01-01; `2024-01-01` is suggested), body `sku = { name = "Standard", tier =
 *     "Standard" }`, no `response_export_values`; no `azurerm_relay_namespace` anywhere;
 *     `azurerm_private_dns_zone.relay` (`privatelink.servicebus.windows.net`) with
 *     `azurerm_private_dns_zone_virtual_network_link.relay`; `azurerm_private_endpoint.relay`
 *     targeting `azapi_resource.relay.id`, subresource `namespace`, its zone group naming
 *     `azurerm_private_dns_zone.relay.id`;
 *   - `azapi_resource.storage` of type `Microsoft.Storage/storageAccounts@<YYYY-MM-DD>` (a GA
 *     version the pinned azapi 2.14.0 accepts with `tofu validate`, which lists up to
 *     `2026-09-01` but not `2025-10-01` or `2026-01-01`; `2025-06-01` is suggested), the body
 *     above, no
 *     `response_export_values`; `azapi_resource.file_service`
 *     (`Microsoft.Storage/storageAccounts/fileServices@...`, `name = "default"`, `parent_id =
 *     azapi_resource.storage.id`, `shareDeleteRetentionPolicy.enabled = true`);
 *     `azapi_resource.share` (`.../fileServices/shares@...`, `parent_id =
 *     azapi_resource.file_service.id`); `azurerm_private_dns_zone.file`
 *     (`privatelink.file.core.windows.net`) with
 *     `azurerm_private_dns_zone_virtual_network_link.file`; `azurerm_private_endpoint.storage`
 *     targeting `azapi_resource.storage.id`, subresource `file`, its zone group naming
 *     `azurerm_private_dns_zone.file.id`;
 *   - both endpoints' `subnet_id = var.private_endpoint_subnet_id`; both links'
 *     `virtual_network_id = var.virtual_network_id` and `registration_enabled = false`;
 *   - exactly D17's six `azurerm_role_assignment`s (three to the group, three to the service
 *     principal; the task text says seven, D17 and D5 name six), each declared once with no
 *     `count` or `for_each`, with `principal_id` the module variable of the same name as the
 *     root variable, a literal `role_definition_name`, and `scope` one of
 *     `azurerm_network_profile.cloud_shell.id`, `azapi_resource.relay.id`,
 *     `azapi_resource.storage.id` or `var.virtual_network_id`; no role assignment outside the
 *     operator module references `module.operator`;
 *   - module variables `cloud_shell_subnet_id`, `private_endpoint_subnet_id`,
 *     `virtual_network_id`, `operator_group_object_id`,
 *     `container_instance_principal_object_id` (the location, resource group, the azapi
 *     parent id and the storage account's globally unique name are the implementer's).
 * - Root: `module "operator"` with `source = "./modules/operator"`, passing
 *   `operator_group_object_id = var.operator_group_object_id`,
 *   `container_instance_principal_object_id = var.container_instance_principal_object_id`,
 *   `cloud_shell_subnet_id = module.network.cloud_shell_subnet_id`,
 *   `private_endpoint_subnet_id = module.network.private_endpoints_subnet_id` and
 *   `virtual_network_id = module.network.virtual_network_id`. Root variable
 *   `container_instance_principal_object_id` (Q79): `type = string`, no default, a
 *   `validation` whose condition is `length(var.container_instance_principal_object_id) > 0`,
 *   a description that says it is never committed, names
 *   `TF_VAR_container_instance_principal_object_id` and `049`; absent from every environment
 *   file.
 * - Zero failed checks for each policy, and for `TAYZU_NET_005` (whose zone rule now covers
 *   the two new zones), with each environment's variables file.
 * - Not vacuous: `TAYZU_OPS_001` evaluates and passes exactly the one VNET and the one
 *   network profile; `TAYZU_OPS_002` evaluates exactly one relay and one storage account and
 *   passes them, their two endpoints and the file service; `TAYZU_NET_005` passes the two
 *   zones and their links; `TAYZU_OPS_003` passes exactly the six assignments of the operator
 *   module.
 * - "From a variable": each environment is scanned again with a copy of its variables file
 *   that sets the two principals (and the release and maintenance identities) to sentinels,
 *   against the fixture policy `__fixtures__/checkov-ops-003/sentinel-checks/TAYZU_OPS_903.yaml`
 *   (each operator-path assignment to the sentinel of its principal type), which must pass
 *   exactly the six. `TAYZU_OPS_003` itself also reads the rendered `var.<name>` of an unset
 *   root variable.
 * - No Checkov skip in the operator module (the registry test asserts the global set: the
 *   registry's seven and the database's two).
 * - Self-tests over `__fixtures__/checkov-ops-00{1,2,3}/` (never part of `infra/`): each
 *   policy and the sentinel fails each bad resource and passes each good one, and the HCL
 *   readings catch what they must.
 * - The pinned Checkov cannot run: the test fails with the runner's message, never skips
 *   (D2; the runner's own failure tests are in `infra-network.test.ts`).
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isRecord, safeCopy } from '../../../scripts/ci/safe-json.js';
import {
  CHECKOV_EXTERNAL_CHECKS_DIR,
  describeResult,
  environmentVarFiles,
  INFRA_DIR,
  outcomeOf,
  REPO_ROOT,
  registeredPolicyIds,
  runCheckov,
  type CheckovPolicyOutcome,
  type CheckovReport,
  type CheckovResult,
} from './__fixtures__/checkov-runner.js';

const POLICIES = [
  { id: 'TAYZU_OPS_001', about: 'the Cloud Shell subnet, delegated, holds the network profile' },
  {
    id: 'TAYZU_OPS_002',
    about: 'the relay through a private endpoint, the storage account with public access off',
  },
  { id: 'TAYZU_OPS_003', about: 'only the operator group and the container instance principal' },
] as const;

type OperatorPolicyId = (typeof POLICIES)[number]['id'];

const POLICY_IDS: readonly OperatorPolicyId[] = POLICIES.map(({ id }) => id);

/** Task 5.3's zone rule, which now also covers the operator path's two zones. */
const ZONE_POLICY = 'TAYZU_NET_005';

const PRINCIPAL_SENTINEL = 'TAYZU_OPS_903';

const ROLE_ASSIGNMENT = 'azurerm_role_assignment';
const NETWORK_PROFILE_TYPE = 'azurerm_network_profile';
const PRIVATE_ENDPOINT = 'azurerm_private_endpoint';
const ZONE = 'azurerm_private_dns_zone';
const ZONE_LINK = 'azurerm_private_dns_zone_virtual_network_link';
const AZAPI = 'azapi_resource';
const VNET_TYPE = 'azurerm_virtual_network';

const OPERATOR = 'module.operator';
const VNET = `module.network.${VNET_TYPE}.this`;
const NETWORK_PROFILE = `${OPERATOR}.${NETWORK_PROFILE_TYPE}.cloud_shell`;
const RELAY = `${OPERATOR}.${AZAPI}.relay`;
const RELAY_ENDPOINT = `${OPERATOR}.${PRIVATE_ENDPOINT}.relay`;
const STORAGE = `${OPERATOR}.${AZAPI}.storage`;
const FILE_SERVICE = `${OPERATOR}.${AZAPI}.file_service`;
const STORAGE_ENDPOINT = `${OPERATOR}.${PRIVATE_ENDPOINT}.storage`;
const RELAY_ZONE = `${OPERATOR}.${ZONE}.relay`;
const FILE_ZONE = `${OPERATOR}.${ZONE}.file`;
const RELAY_ZONE_LINK = `${OPERATOR}.${ZONE_LINK}.relay`;
const FILE_ZONE_LINK = `${OPERATOR}.${ZONE_LINK}.file`;

const RELAY_ZONE_NAME = 'privatelink.servicebus.windows.net';
const FILE_ZONE_NAME = 'privatelink.file.core.windows.net';

const RELAY_TYPE_PREFIX = 'Microsoft.Relay/namespaces@';
const STORAGE_TYPE_PREFIX = 'Microsoft.Storage/storageAccounts@';
const FILE_SERVICE_TYPE_PREFIX = 'Microsoft.Storage/storageAccounts/fileServices@';
const SHARE_TYPE_PREFIX = 'Microsoft.Storage/storageAccounts/fileServices/shares@';

/** Q72, Q79: the two principals of the operator path, required and never committed. */
const GROUP_VARIABLE = 'operator_group_object_id';
const CONTAINER_INSTANCE_VARIABLE = 'container_instance_principal_object_id';

/**
 * Principal ids no environment has. Not GUID-shaped on purpose: Checkov 3.4.6 evaluates a
 * GUID literal as an arithmetic expression.
 */
const SENTINEL_GROUP = 'tayzu-sentinel-operator-group';
const SENTINEL_CONTAINER_INSTANCE = 'tayzu-sentinel-container-instance';
const SENTINEL_RELEASE = 'tayzu-sentinel-release-identity';
const SENTINEL_MAINTENANCE = 'tayzu-sentinel-maintenance-identity';
/** The fixture's third principal variable, `other_principal_id`. */
const SENTINEL_OTHER = 'tayzu-sentinel-other-principal';

/**
 * Every root principal variable gets a sentinel: Checkov reports nothing for a value check
 * on an unset variable, so a principal read from another variable would go unseen.
 */
const REAL_SENTINELS = {
  [GROUP_VARIABLE]: SENTINEL_GROUP,
  [CONTAINER_INSTANCE_VARIABLE]: SENTINEL_CONTAINER_INSTANCE,
  release_identity_principal_id: SENTINEL_RELEASE,
  maintenance_identity_principal_id: SENTINEL_MAINTENANCE,
};

const FIXTURE_SENTINELS = {
  [GROUP_VARIABLE]: SENTINEL_GROUP,
  [CONTAINER_INSTANCE_VARIABLE]: SENTINEL_CONTAINER_INSTANCE,
  other_principal_id: SENTINEL_OTHER,
};

/** One role assignment, as the HCL declares it. */
interface Grant {
  readonly principal: string;
  readonly principalType: string;
  readonly role: string;
  readonly scope: string;
}

/** D17 and Q80: the six assignments of the operator module, and nothing else. */
const D17_GRANTS: readonly Grant[] = [
  {
    principal: `var.${GROUP_VARIABLE}`,
    principalType: 'Group',
    role: 'Reader',
    scope: `${NETWORK_PROFILE_TYPE}.cloud_shell.id`,
  },
  {
    principal: `var.${GROUP_VARIABLE}`,
    principalType: 'Group',
    role: 'Reader',
    scope: `${AZAPI}.relay.id`,
  },
  {
    principal: `var.${GROUP_VARIABLE}`,
    principalType: 'Group',
    role: 'Storage Account Key Operator Service Role',
    scope: `${AZAPI}.storage.id`,
  },
  {
    principal: `var.${CONTAINER_INSTANCE_VARIABLE}`,
    principalType: 'ServicePrincipal',
    role: 'Network Contributor',
    scope: 'var.virtual_network_id',
  },
  {
    principal: `var.${CONTAINER_INSTANCE_VARIABLE}`,
    principalType: 'ServicePrincipal',
    role: 'Network Contributor',
    scope: `${NETWORK_PROFILE_TYPE}.cloud_shell.id`,
  },
  {
    principal: `var.${CONTAINER_INSTANCE_VARIABLE}`,
    principalType: 'ServicePrincipal',
    role: 'Contributor',
    scope: `${AZAPI}.relay.id`,
  },
];

/** What the root passes to the operator module. */
const MODULE_INPUTS: readonly { readonly name: string; readonly value: string }[] = [
  { name: GROUP_VARIABLE, value: `var.${GROUP_VARIABLE}` },
  { name: CONTAINER_INSTANCE_VARIABLE, value: `var.${CONTAINER_INSTANCE_VARIABLE}` },
  { name: 'cloud_shell_subnet_id', value: 'module.network.cloud_shell_subnet_id' },
  { name: 'private_endpoint_subnet_id', value: 'module.network.private_endpoints_subnet_id' },
  { name: 'virtual_network_id', value: 'module.network.virtual_network_id' },
];

const FIXTURES_ROOT = fileURLToPath(new URL('./__fixtures__/', import.meta.url));
const SENTINEL_CHECKS_DIR = join(FIXTURES_ROOT, 'checkov-ops-003', 'sentinel-checks');
const OPERATOR_DIR = join(INFRA_DIR, 'modules', 'operator');

/** Each Checkov container takes about 10 s to start; the runs go in parallel. */
const CHECKOV_TIMEOUT_MS = 300_000;

const ENVIRONMENTS = environmentVarFiles();
const environmentNames = ENVIRONMENTS.map(({ environment }) => environment);

function fixtureDir(policy: OperatorPolicyId): string {
  return join(FIXTURES_ROOT, `checkov-ops-${policy.slice(-3)}`);
}

function fixtureVarFile(policy: OperatorPolicyId): string {
  return join(fixtureDir(policy), 'fixture.tfvars.json');
}

function unsafeKey(): never {
  throw new Error('a variables file holds an unsafe key (__proto__, constructor or prototype)');
}

function readJsonObject(path: string): Record<string, unknown> {
  const copy = safeCopy(JSON.parse(readFileSync(path, 'utf8')) as unknown, unsafeKey);
  if (!isRecord(copy)) throw new Error(`${path} is not a JSON object`);
  return copy;
}

/** A copy of a variables file with `overrides` set, written under `dir`. */
function writeVarFileCopy(
  source: string,
  dir: string,
  suffix: string,
  overrides: Readonly<Record<string, unknown>>,
): string {
  const target = join(dir, basename(source).replace(/\.tfvars\.json$/, `.${suffix}.tfvars.json`));
  writeFileSync(target, JSON.stringify({ ...readJsonObject(source), ...overrides }));
  return target;
}

/**
 * The resource type of a Checkov address: the segment before the resource name, for
 * example `azurerm_role_assignment` in `module.operator.azurerm_role_assignment.x`.
 */
function resourceType(address: string): string {
  const match = /([a-z0-9_]+)\.[^.[]+(?:\[[^\]]*\])?$/.exec(address);
  return match?.[1] ?? '';
}

function ofType(results: readonly CheckovResult[], type: string): CheckovResult[] {
  return results.filter((result) => resourceType(result.resource) === type);
}

function resources(results: readonly CheckovResult[]): string[] {
  return [...new Set(results.map((result) => result.resource))].sort();
}

function evaluated(outcome: CheckovPolicyOutcome): CheckovResult[] {
  return [...outcome.passed, ...outcome.failed];
}

function inOperatorModule(addresses: readonly string[]): string[] {
  return addresses.filter((address) => address.startsWith(`${OPERATOR}.`));
}

/** The literal `type` of an azapi resource as Checkov prints it (its header line excluded). */
function azapiType(result: CheckovResult): string {
  return (
    /^\s*type\s*=\s*"([^"\n]*)"\s*$/m.exec(result.code.split('\n').slice(1).join('\n'))?.[1] ?? ''
  );
}

/** The azapi resources among `results` whose type starts with `prefix`, by address. */
function azapiOfType(results: readonly CheckovResult[], prefix: string): string[] {
  return resources(ofType(results, AZAPI).filter((result) => azapiType(result).startsWith(prefix)));
}

function storageAccounts(results: readonly CheckovResult[]): string[] {
  return azapiOfType(results, STORAGE_TYPE_PREFIX);
}

function relays(results: readonly CheckovResult[]): string[] {
  return azapiOfType(results, RELAY_TYPE_PREFIX);
}

// ---------------------------------------------------------------------------
// HCL text, for what Checkov's results do not carry (names, references, variables).
// ---------------------------------------------------------------------------

/** Every `.tf` file under `dir` (recursive), skipping `.terraform` directories. */
function tfFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '.terraform' ? [] : tfFiles(full);
    return full.endsWith('.tf') ? [full] : [];
  });
}

/** The `.tf` files directly in `dir` (one module, not its children). */
function moduleFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith('.tf'))
    .map((file) => join(dir, file));
}

function relativeToInfra(path: string): string {
  return relative(INFRA_DIR, path).split(sep).join('/');
}

/** HCL with `#` and `//` comments removed outside strings. */
function stripHclComments(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] ?? '';
    if (inString) {
      out += char;
      if (char === '\\') {
        out += text[i + 1] ?? '';
        i += 1;
      } else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === '#' || (char === '/' && text[i + 1] === '/')) {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }
    out += char;
  }
  return out;
}

interface HclBlock {
  readonly kind: string;
  readonly labels: readonly string[];
  /** The block's body, brace-matched, comments removed. */
  readonly body: string;
}

/** The end (exclusive) of the brace or bracket group whose opener is at `open`. */
function groupEnd(text: string, open: number): number {
  const opener = text[open];
  const closer = opener === '[' ? ']' : '}';
  let depth = 0;
  let inString = false;
  for (let i = open; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (char === '\\') i += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === opener) depth += 1;
    else if (char === closer) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

/** The blocks of an HCL text at its top level, bodies brace-matched. */
function hclBlocks(text: string): HclBlock[] {
  const code = stripHclComments(text);
  const blocks: HclBlock[] = [];
  const header = /^[ \t]*([a-z_]+)((?:[ \t]+"[^"]*")*)[ \t]*\{/gm;
  let from = 0;
  for (const match of code.matchAll(header)) {
    if (match.index < from) continue;
    const open = match.index + match[0].length - 1;
    const end = groupEnd(code, open);
    blocks.push({
      kind: match[1] ?? '',
      labels: [...(match[2] ?? '').matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? ''),
      body: code.slice(open + 1, end - 1),
    });
    from = end;
  }
  return blocks;
}

/** The body with every nested block and object emptied: its own arguments only. */
function topLevel(body: string): string {
  let out = '';
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i] ?? '';
    if (char === '"') {
      const start = i;
      i += 1;
      while (i < body.length && body[i] !== '"') i += body[i] === '\\' ? 2 : 1;
      out += body.slice(start, i + 1);
      continue;
    }
    if (char === '{') {
      out += '{}';
      i = groupEnd(body, i) - 1;
      continue;
    }
    out += char;
  }
  return out;
}

/** The value text of the argument `name` of a body, nested blocks excluded. */
function argument(body: string, name: string): string | undefined {
  const match = new RegExp(`^\\s*${name}\\s*=\\s*(.*?)\\s*$`, 'm').exec(topLevel(body));
  return match?.[1];
}

/** The literal string value of an argument, without its quotes. */
function literal(body: string, name: string): string | undefined {
  return /^"([^"]*)"$/.exec(argument(body, name) ?? '')?.[1];
}

/** The bodies of the nested blocks `kind { ... }` of a body, at any depth. */
function nestedBlocks(body: string, kind: string): string[] {
  return hclBlocks(body).flatMap((block) =>
    block.kind === kind ? [block.body] : nestedBlocks(block.body, kind),
  );
}

function blocksOf(files: readonly string[]): HclBlock[] {
  return files.flatMap((file) => hclBlocks(readFileSync(file, 'utf8')));
}

function findBlock(
  blocks: readonly HclBlock[],
  kind: string,
  ...labels: string[]
): HclBlock | undefined {
  return blocks.find(
    (block) =>
      block.kind === kind &&
      block.labels.length === labels.length &&
      block.labels.every((label, i) => label === labels[i]),
  );
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The root module's blocks (`infra/*.tf`, not the modules). */
function rootBlocks(): HclBlock[] {
  return blocksOf(moduleFiles(INFRA_DIR));
}

function operatorBlocks(): HclBlock[] {
  return blocksOf(moduleFiles(OPERATOR_DIR));
}

/** The grant a role assignment's body declares (an empty field when it is not declared). */
function grantOf(body: string): Grant {
  return {
    principal: argument(body, 'principal_id') ?? '',
    principalType: literal(body, 'principal_type') ?? '',
    role: literal(body, 'role_definition_name') ?? '',
    scope: argument(body, 'scope') ?? '',
  };
}

function grantKey(grant: Grant): string {
  return `${grant.principal} | ${grant.principalType} | ${grant.role} | ${grant.scope}`;
}

/** The role assignments of a module's blocks, by name. */
function roleAssignments(blocks: readonly HclBlock[]): { name: string; body: string }[] {
  return blocks
    .filter((block) => block.kind === 'resource' && block.labels[0] === ROLE_ASSIGNMENT)
    .map((block) => ({ name: block.labels[1] ?? '', body: block.body }));
}

/** Checkov's skip comment, as its own `COMMENT_REGEX` reads it. */
const SKIP_COMMENT = /(?:checkov|bridgecrew):skip=\s*([A-Za-z_\d]+)/;

// ---------------------------------------------------------------------------
// The Checkov runs.
// ---------------------------------------------------------------------------

interface EnvironmentRuns {
  /** The three policies and `TAYZU_NET_005` with the environment's variables file. */
  readonly real: CheckovReport;
  /** `TAYZU_OPS_903` with the sentinel principals. */
  readonly principal: CheckovReport;
}

interface FixtureRuns {
  readonly ops001: CheckovReport;
  readonly ops002: CheckovReport;
  readonly ops003: CheckovReport;
  readonly principal: CheckovReport;
}

let scratch = '';
const runs = new Map<string, EnvironmentRuns>();
let fixtureRuns: FixtureRuns | undefined;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'tayzu-checkov-ops-'));
  const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
    const [real, principal] = await Promise.all([
      runCheckov({ checks: [...POLICY_IDS, ZONE_POLICY], varFile: path }),
      runCheckov({
        checks: [PRINCIPAL_SENTINEL],
        varFile: writeVarFileCopy(path, scratch, 'sentinel-principals', REAL_SENTINELS),
        externalChecksDir: SENTINEL_CHECKS_DIR,
      }),
    ]);
    runs.set(environment, { real, principal });
  });
  const fixtures = (async () => {
    const [ops001, ops002, ops003, principal] = await Promise.all([
      runCheckov({
        checks: ['TAYZU_OPS_001'],
        varFile: fixtureVarFile('TAYZU_OPS_001'),
        directory: fixtureDir('TAYZU_OPS_001'),
      }),
      runCheckov({
        checks: ['TAYZU_OPS_002', ZONE_POLICY],
        varFile: fixtureVarFile('TAYZU_OPS_002'),
        directory: fixtureDir('TAYZU_OPS_002'),
      }),
      runCheckov({
        checks: ['TAYZU_OPS_003'],
        varFile: fixtureVarFile('TAYZU_OPS_003'),
        directory: fixtureDir('TAYZU_OPS_003'),
      }),
      runCheckov({
        checks: [PRINCIPAL_SENTINEL],
        varFile: writeVarFileCopy(
          fixtureVarFile('TAYZU_OPS_003'),
          scratch,
          'fixture-sentinel-principals',
          FIXTURE_SENTINELS,
        ),
        directory: fixtureDir('TAYZU_OPS_003'),
        externalChecksDir: SENTINEL_CHECKS_DIR,
      }),
    ]);
    fixtureRuns = { ops001, ops002, ops003, principal };
  })();
  await Promise.all([...environmentRuns, fixtures]);
}, CHECKOV_TIMEOUT_MS);

afterAll(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
});

function envRuns(environment: string): EnvironmentRuns {
  const found = runs.get(environment);
  if (found === undefined)
    throw new Error(`no Checkov run of the operator path for ${environment}`);
  return found;
}

function fixtures(): FixtureRuns {
  if (fixtureRuns === undefined) throw new Error('no Checkov run of the ops fixtures');
  return fixtureRuns;
}

const policyPairs = environmentNames.flatMap((environment) =>
  [...POLICIES, { id: ZONE_POLICY, about: 'every private DNS zone linked to the VNET' }].map(
    (policy) => ({ environment, ...policy }),
  ),
);

/** The addresses of the operator module's role assignments, read from its HCL. */
function operatorAssignmentAddresses(): string[] {
  return roleAssignments(operatorBlocks())
    .map(({ name }) => `${OPERATOR}.${ROLE_ASSIGNMENT}.${name}`)
    .sort();
}

describe('Scenario: The operator path is isolated and restricted (046 D17, task 5.6)', () => {
  it.each(POLICY_IDS)('%s is a policy registered under infra/__fixtures__/checkov', (id) => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${id} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(id);
  });

  it.each(policyPairs)(
    '$environment: zero failed $id checks ($about) with the environment variables file',
    ({ environment, id }) => {
      const outcome = outcomeOf(envRuns(environment).real, id);
      expect(outcome.failed.map(describeResult), `resources failing ${id}`).toEqual([]);
    },
  );

  it.each(environmentNames)(
    `%s: its own delegated subnet: TAYZU_OPS_001 evaluates and passes exactly ${VNET} and ${NETWORK_PROFILE}`,
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).real, 'TAYZU_OPS_001');
      expect(
        resources(ofType(evaluated(outcome), VNET_TYPE)),
        'the VNETs TAYZU_OPS_001 evaluated (D4: one VNET, in the network module)',
      ).toEqual([VNET]);
      expect(resources(ofType(outcome.passed, VNET_TYPE))).toEqual([VNET]);
      expect(
        resources(ofType(evaluated(outcome), NETWORK_PROFILE_TYPE)),
        'the network profiles TAYZU_OPS_001 evaluated (D17: one, on the Cloud Shell subnet, in the operator module)',
      ).toEqual([NETWORK_PROFILE]);
      expect(resources(ofType(outcome.passed, NETWORK_PROFILE_TYPE))).toEqual([NETWORK_PROFILE]);
    },
  );

  it.each(environmentNames)(
    `%s: a relay reached through a private endpoint: TAYZU_OPS_002 evaluates exactly ${RELAY} and passes it and ${RELAY_ENDPOINT}`,
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).real, 'TAYZU_OPS_002');
      expect(
        relays(evaluated(outcome)),
        `the azapi ${RELAY_TYPE_PREFIX}... resources TAYZU_OPS_002 evaluated (D17: one, in the operator module, Q82)`,
      ).toEqual([RELAY]);
      expect(relays(outcome.passed)).toEqual([RELAY]);
      expect(resources(ofType(outcome.passed, PRIVATE_ENDPOINT))).toContain(RELAY_ENDPOINT);
    },
  );

  it.each(environmentNames)(
    `%s: a storage account with public access off: TAYZU_OPS_002 evaluates exactly ${STORAGE} and passes it, ${STORAGE_ENDPOINT} and ${FILE_SERVICE}`,
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).real, 'TAYZU_OPS_002');
      expect(
        storageAccounts(evaluated(outcome)),
        `the azapi ${STORAGE_TYPE_PREFIX}... resources TAYZU_OPS_002 evaluated (D17: one, Q81)`,
      ).toEqual([STORAGE]);
      expect(storageAccounts(outcome.passed)).toEqual([STORAGE]);
      expect(resources(ofType(outcome.passed, PRIVATE_ENDPOINT))).toContain(STORAGE_ENDPOINT);
      expect(resources(ofType(outcome.passed, AZAPI))).toContain(FILE_SERVICE);
    },
  );

  it.each(environmentNames)(
    `%s: the relay's and the storage account's zones are linked to the VNET (${ZONE_POLICY})`,
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).real, ZONE_POLICY);
      const passed = resources(outcome.passed);
      for (const address of [RELAY_ZONE, FILE_ZONE, RELAY_ZONE_LINK, FILE_ZONE_LINK]) {
        expect(passed, `${ZONE_POLICY} does not pass ${address}`).toContain(address);
      }
    },
  );

  it.each(environmentNames)(
    '%s: only the operator group is granted its use: TAYZU_OPS_003 passes exactly the six assignments of the operator module',
    (environment) => {
      const expected = operatorAssignmentAddresses();
      expect(expected, `the role assignments of ${relativeToInfra(OPERATOR_DIR)}`).toHaveLength(
        D17_GRANTS.length,
      );
      const outcome = outcomeOf(envRuns(environment).real, 'TAYZU_OPS_003');
      expect(
        inOperatorModule(resources(ofType(evaluated(outcome), ROLE_ASSIGNMENT))),
        'the operator module role assignments TAYZU_OPS_003 evaluated',
      ).toEqual(expected);
      expect(inOperatorModule(resources(ofType(outcome.passed, ROLE_ASSIGNMENT)))).toEqual(
        expected,
      );
    },
  );

  it.each(environmentNames)(
    `%s: both principals come from their root variables (${PRINCIPAL_SENTINEL} with sentinel values)`,
    (environment) => {
      const outcome = outcomeOf(envRuns(environment).principal, PRINCIPAL_SENTINEL);
      expect(
        outcome.failed.map(describeResult),
        'operator-path assignments whose principal does not follow its root variable ' +
          '(a literal, or another variable)',
      ).toEqual([]);
      const expected = operatorAssignmentAddresses();
      expect(expected).toHaveLength(D17_GRANTS.length);
      expect(
        inOperatorModule(resources(ofType(outcome.passed, ROLE_ASSIGNMENT))),
        `assignments that took the sentinel values of ${GROUP_VARIABLE} and ` +
          `${CONTAINER_INSTANCE_VARIABLE}: the root does not pass them to the operator module`,
      ).toEqual(expected);
    },
  );
});

/** A module's blocks and where they come from, for the shape checks below. */
interface ModuleUnderCheck {
  readonly where: string;
  readonly blocks: readonly HclBlock[];
}

function resourceIn(module: ModuleUnderCheck, type: string, name: string): HclBlock | undefined {
  const found = findBlock(module.blocks, 'resource', type, name);
  expect(found, `no ${type}.${name} in ${module.where}`).toBeDefined();
  return found;
}

function expectEndpoint(
  module: ModuleUnderCheck,
  name: string,
  target: string,
  subresource: string,
  zone: string,
): void {
  const body = resourceIn(module, PRIVATE_ENDPOINT, name)?.body ?? '';
  expect(argument(body, 'subnet_id'), `${name}'s subnet`).toBe('var.private_endpoint_subnet_id');
  const connections = nestedBlocks(body, 'private_service_connection');
  expect(connections, `${name}'s private_service_connection`).toHaveLength(1);
  expect(argument(connections[0] ?? '', 'private_connection_resource_id')).toBe(target);
  expect(argument(connections[0] ?? '', 'subresource_names')).toBe(`["${subresource}"]`);
  const groups = nestedBlocks(body, 'private_dns_zone_group');
  expect(groups, `${name}'s private_dns_zone_group`).toHaveLength(1);
  expect(argument(groups[0] ?? '', 'private_dns_zone_ids')).toBe(`[${ZONE}.${zone}.id]`);
}

function expectZone(module: ModuleUnderCheck, name: string, zoneName: string): void {
  expect(literal(resourceIn(module, ZONE, name)?.body ?? '', 'name')).toBe(zoneName);
  const link = resourceIn(module, ZONE_LINK, name)?.body ?? '';
  expect(argument(link, 'private_dns_zone_id')).toBe(`${ZONE}.${name}.id`);
  expect(argument(link, 'virtual_network_id')).toBe('var.virtual_network_id');
  expect(argument(link, 'registration_enabled')).toBe('false');
}

function expectVersionedType(body: string, prefix: string): void {
  expect(literal(body, 'type') ?? '', `a ${prefix}<YYYY-MM-DD> type, no preview`).toMatch(
    new RegExp(`^${escapeRegExp(prefix)}\\d{4}-\\d{2}-\\d{2}$`),
  );
}

/** D17's shapes, as the HCL of a module declares them. */
const SHAPE_CHECKS: readonly {
  readonly shape: string;
  readonly check: (module: ModuleUnderCheck) => void;
}[] = [
  {
    shape: 'the network profile is on the Cloud Shell subnet input',
    check: (module) => {
      const profile = resourceIn(module, NETWORK_PROFILE_TYPE, 'cloud_shell');
      const configurations = nestedBlocks(profile?.body ?? '', 'ip_configuration');
      expect(configurations, 'its ip_configuration blocks').not.toEqual([]);
      for (const configuration of configurations) {
        expect(argument(configuration, 'subnet_id')).toBe('var.cloud_shell_subnet_id');
      }
    },
  },
  {
    shape: `the relay is an azapi ${RELAY_TYPE_PREFIX}<version> with no response_export_values (Q82), its endpoint targets it with the namespace subresource and registers in ${RELAY_ZONE_NAME}, linked to the VNET`,
    check: (module) => {
      const relay = resourceIn(module, AZAPI, 'relay')?.body ?? '';
      expectVersionedType(relay, RELAY_TYPE_PREFIX);
      expect(
        argument(relay, 'response_export_values'),
        'response_export_values on the relay (Q82: its keys never reach the state)',
      ).toBeUndefined();
      expectEndpoint(module, 'relay', `${AZAPI}.relay.id`, 'namespace', 'relay');
      expectZone(module, 'relay', RELAY_ZONE_NAME);
    },
  },
  {
    shape: `the storage account is an azapi ${STORAGE_TYPE_PREFIX}<version> with no response_export_values (Q81)`,
    check: (module) => {
      const storage = resourceIn(module, AZAPI, 'storage')?.body ?? '';
      expectVersionedType(storage, STORAGE_TYPE_PREFIX);
      expect(
        argument(storage, 'response_export_values'),
        'response_export_values on the storage account (Q81: its keys never reach the state)',
      ).toBeUndefined();
    },
  },
  {
    shape:
      'its file service is default under the storage account, its share under the file service',
    check: (module) => {
      const fileService = resourceIn(module, AZAPI, 'file_service')?.body ?? '';
      expectVersionedType(fileService, FILE_SERVICE_TYPE_PREFIX);
      expect(literal(fileService, 'name')).toBe('default');
      expect(argument(fileService, 'parent_id')).toBe(`${AZAPI}.storage.id`);
      const share = resourceIn(module, AZAPI, 'share')?.body ?? '';
      expectVersionedType(share, SHARE_TYPE_PREFIX);
      expect(argument(share, 'parent_id')).toBe(`${AZAPI}.file_service.id`);
    },
  },
  {
    shape: `the storage account's endpoint targets it with the file subresource and registers in ${FILE_ZONE_NAME}, linked to the VNET`,
    check: (module) => {
      expectEndpoint(module, 'storage', `${AZAPI}.storage.id`, 'file', 'file');
      expectZone(module, 'file', FILE_ZONE_NAME);
    },
  },
  {
    shape: "the role assignments are exactly D17's six, each declared once (Q79, Q80)",
    check: (module) => {
      const assignments = roleAssignments(module.blocks);
      expect(
        assignments.map(({ body }) => grantKey(grantOf(body))).sort(),
        `principal | type | role | scope of each role assignment of ${module.where}`,
      ).toEqual(D17_GRANTS.map(grantKey).sort());
      for (const { name, body } of assignments) {
        expect(argument(body, 'count'), `${ROLE_ASSIGNMENT}.${name} has a count`).toBeUndefined();
        expect(
          argument(body, 'for_each'),
          `${ROLE_ASSIGNMENT}.${name} has a for_each`,
        ).toBeUndefined();
      }
    },
  },
  ...[
    'cloud_shell_subnet_id',
    'private_endpoint_subnet_id',
    'virtual_network_id',
    GROUP_VARIABLE,
    CONTAINER_INSTANCE_VARIABLE,
  ].map((variable) => ({
    shape: `the module declares the input ${variable}`,
    check: (module: ModuleUnderCheck) => {
      expect(
        findBlock(module.blocks, 'variable', variable),
        `no variable "${variable}" in ${module.where}`,
      ).toBeDefined();
    },
  })),
];

const FIXTURE_OPERATOR_DIR = join(fixtureDir('TAYZU_OPS_003'), 'modules', 'operator');

describe('infra: the operator module declares D17 shapes (046 D17, Q78 to Q81; HCL reading)', () => {
  it.each(SHAPE_CHECKS)('infra/modules/operator: $shape', ({ check }) => {
    check({ where: 'infra/modules/operator', blocks: operatorBlocks() });
  });

  it.each(SHAPE_CHECKS)(
    "self-test, the fixtures' compliant operator module: $shape",
    ({ check }) => {
      check({
        where: relative(REPO_ROOT, FIXTURE_OPERATOR_DIR),
        blocks: blocksOf(moduleFiles(FIXTURE_OPERATOR_DIR)),
      });
    },
  );

  it.each([
    { type: 'azurerm_storage_account', decision: 'Q81' },
    { type: 'azurerm_relay_namespace', decision: 'Q82' },
  ])('no $type anywhere under infra/ ($decision: declared through azapi)', ({ type }) => {
    const azurerm = tfFiles(INFRA_DIR).flatMap((path) =>
      hclBlocks(readFileSync(path, 'utf8'))
        .filter((block) => block.kind === 'resource' && block.labels[0] === type)
        .map((block) => `${relativeToInfra(path)}: ${block.labels.join('.')}`),
    );
    expect(azurerm).toEqual([]);
  });

  it('no role assignment outside the operator module is scoped to the operator path', () => {
    const outside = tfFiles(INFRA_DIR)
      .filter((path) => !path.startsWith(`${OPERATOR_DIR}${sep}`))
      .flatMap((path) =>
        roleAssignments(hclBlocks(readFileSync(path, 'utf8')))
          .filter(({ body }) => /\bmodule\.operator\./.test(argument(body, 'scope') ?? ''))
          .map(({ name }) => `${relativeToInfra(path)}: ${ROLE_ASSIGNMENT}.${name}`),
      );
    expect(outside).toEqual([]);
  });

  it('the operator module carries no Checkov skip', () => {
    expect(moduleFiles(OPERATOR_DIR), 'the operator module has .tf files').not.toEqual([]);
    const skips = moduleFiles(OPERATOR_DIR).flatMap((path) =>
      readFileSync(path, 'utf8')
        .split('\n')
        .filter((line) => SKIP_COMMENT.test(line))
        .map((line) => `${relativeToInfra(path)}: ${line.trim()}`),
    );
    expect(skips).toEqual([]);
  });
});

describe('infra: the root calls the operator module with the network ids and both principals (046 D17, Q79)', () => {
  it.each(MODULE_INPUTS)('module "operator" passes $name = $value', ({ name, value }) => {
    const call = findBlock(rootBlocks(), 'module', 'operator');
    expect(call, 'no module "operator" in infra/*.tf').toBeDefined();
    expect(literal(call?.body ?? '', 'source')).toBe('./modules/operator');
    expect(argument(call?.body ?? '', name), `the module call passes ${name}`).toBe(value);
  });

  it(`${CONTAINER_INSTANCE_VARIABLE} is a required root variable with a non-empty validation, never committed (Q79)`, () => {
    const block = findBlock(rootBlocks(), 'variable', CONTAINER_INSTANCE_VARIABLE);
    expect(block, `no variable "${CONTAINER_INSTANCE_VARIABLE}" in infra/*.tf`).toBeDefined();
    const code = block?.body ?? '';
    expect(argument(code, 'type'), 'its type').toBe('string');
    expect(argument(code, 'default'), 'a default (Q79: required, no default)').toBeUndefined();
    expect(code, 'a validation that refuses an empty value').toMatch(
      new RegExp(
        `\\bvalidation\\s*\\{[^}]*\\bcondition\\s*=\\s*length\\(\\s*var\\.${CONTAINER_INSTANCE_VARIABLE}\\s*\\)\\s*>\\s*0\\b`,
      ),
    );
    const description =
      /^"((?:[^"\\]|\\.)*)"$/.exec(argument(code, 'description') ?? '')?.[1] ?? '';
    expect(description, 'the description says it is never committed').toMatch(/never committed/i);
    expect(description, 'the description names its TF_VAR_ variable').toContain(
      `TF_VAR_${CONTAINER_INSTANCE_VARIABLE}`,
    );
    expect(description, 'the description says 049 supplies it').toMatch(/\b049\b/);
  });

  it.each(environmentNames)(
    `%s: the environment file does not commit ${CONTAINER_INSTANCE_VARIABLE} or ${GROUP_VARIABLE} (Q72, Q79)`,
    (environment) => {
      const path = ENVIRONMENTS.find((found) => found.environment === environment)?.path ?? '';
      const keys = Object.keys(readJsonObject(path));
      expect(keys).not.toContain(CONTAINER_INSTANCE_VARIABLE);
      expect(keys).not.toContain(GROUP_VARIABLE);
    },
  );
});

interface SelfTestCase {
  readonly resource: string;
  readonly why: string;
}

type SelfTestId = OperatorPolicyId | typeof PRINCIPAL_SENTINEL;

const MODULE_GRANTS = [
  'operator_network_profile_reader',
  'operator_relay_reader',
  'operator_storage_key_operator',
  'container_instance_vnet_network_contributor',
  'container_instance_network_profile_network_contributor',
  'container_instance_relay_contributor',
].map((name) => ({
  resource: `${OPERATOR}.${ROLE_ASSIGNMENT}.${name}`,
  why: "one of D17's six, in a module",
}));

const STORAGE_FAILS: readonly SelfTestCase[] = (
  [
    ['storage_no_endpoint', 'no private endpoint'],
    ['storage_public_enabled', 'public network access enabled'],
    ['storage_public_unset', 'public network access left to the default'],
    ['storage_https_off', 'HTTP allowed'],
    ['storage_https_unset', 'HTTPS only left to the default'],
    ['storage_tls_1_0', 'TLS 1.0 allowed'],
    ['storage_tls_unset', 'the minimum TLS version left to the default'],
    ['storage_blob_public_on', 'anonymous blob access allowed'],
    ['storage_shared_key_off', 'shared key off, so Cloud Shell cannot mount the share (Q78)'],
    ['storage_acl_allow', 'network rules that allow by default'],
    ['storage_acl_bypass', 'network rules that Azure services bypass'],
    ['storage_acl_unset', 'no network rules'],
    ['storage_lrs', 'LRS, not ZRS'],
    ['storage_sku_unset', 'no sku'],
    ['storage_kind_v1', 'kind Storage, not StorageV2'],
    ['storage_exports_all', 'the whole response exported (Q81)'],
    ['storage_exports_host', 'a response exported at all, even key-free (D17)'],
    ['storage_bad_endpoints', 'only endpoints that fail'],
  ] as const satisfies readonly (readonly [string, string])[]
).map(([name, why]) => ({ resource: `${AZAPI}.${name}`, why }));

const SELF_TESTS: Record<
  SelfTestId,
  {
    readonly report: () => CheckovReport;
    readonly passes: readonly SelfTestCase[];
    readonly fails: readonly SelfTestCase[];
  }
> = {
  TAYZU_OPS_001: {
    report: () => fixtures().ops001,
    passes: [
      { resource: VNET, why: 'the cloud-shell subnet delegated, in a module' },
      { resource: NETWORK_PROFILE, why: 'on the Cloud Shell subnet input, in a module' },
      { resource: `${VNET_TYPE}.compliant`, why: 'the cloud-shell subnet delegated' },
      {
        resource: `${NETWORK_PROFILE_TYPE}.root`,
        why: "on the network module's Cloud Shell subnet output",
      },
    ],
    fails: [
      { resource: `${VNET_TYPE}.not_delegated`, why: 'the cloud-shell subnet not delegated' },
      { resource: `${VNET_TYPE}.other_delegation`, why: 'delegated to another service' },
      { resource: `${VNET_TYPE}.no_cloud_shell`, why: 'no subnet named cloud-shell' },
      { resource: `${VNET_TYPE}.other_prefix`, why: 'not 10.20.4.0/24' },
      { resource: `${VNET_TYPE}.extra_prefix`, why: 'a second prefix' },
      {
        resource: `${VNET_TYPE}.second_delegated`,
        why: 'a second subnet delegated to container instances',
      },
      {
        resource: `${NETWORK_PROFILE_TYPE}.private_endpoint_subnet`,
        why: 'on the private-endpoint subnet',
      },
      { resource: `${NETWORK_PROFILE_TYPE}.literal_subnet`, why: 'on a literal subnet id' },
      {
        resource: `${NETWORK_PROFILE_TYPE}.second_configuration`,
        why: 'a second ip_configuration on another subnet',
      },
      {
        resource: `${NETWORK_PROFILE_TYPE}.second_interface`,
        why: 'a second interface on another subnet',
      },
    ],
  },
  TAYZU_OPS_002: {
    report: () => fixtures().ops002,
    passes: [
      { resource: RELAY, why: 'an azapi Standard relay with its endpoint, in a module' },
      { resource: RELAY_ENDPOINT, why: 'the relay endpoint, in a module' },
      { resource: STORAGE, why: 'every body rule, with its endpoint, in a module' },
      { resource: STORAGE_ENDPOINT, why: 'the file endpoint, in a module' },
      { resource: FILE_SERVICE, why: 'share soft delete on, in a module' },
      { resource: `${OPERATOR}.${AZAPI}.share`, why: 'a share, outside the policy' },
      { resource: `${AZAPI}.relay_root`, why: 'an azapi Standard relay with its endpoint' },
      { resource: `${PRIVATE_ENDPOINT}.relay_root`, why: 'the relay endpoint' },
      { resource: `${AZAPI}.storage_root`, why: 'every body rule, with its endpoint' },
      { resource: `${PRIVATE_ENDPOINT}.storage_root`, why: 'the file endpoint' },
      { resource: `${AZAPI}.file_service_root`, why: 'share soft delete on' },
      { resource: `${AZAPI}.acs`, why: 'another azapi type, outside the policy' },
      { resource: `${AZAPI}.share_root`, why: 'a share, outside the policy' },
      { resource: `${PRIVATE_ENDPOINT}.vault`, why: "the vault's endpoint, another service" },
    ],
    fails: [
      { resource: `${AZAPI}.relay_no_endpoint`, why: 'a relay with no private endpoint' },
      { resource: `${AZAPI}.relay_basic`, why: 'a Basic relay' },
      { resource: `${AZAPI}.relay_tier_unset`, why: 'a relay with no sku tier' },
      {
        resource: `${AZAPI}.relay_exports_all`,
        why: 'a relay that exports its whole response (Q82)',
      },
      { resource: `${AZAPI}.relay_bad_endpoints`, why: 'a relay with only failing endpoints' },
      {
        resource: `${PRIVATE_ENDPOINT}.relay_cloud_shell_subnet`,
        why: 'a relay endpoint in the Cloud Shell subnet',
      },
      { resource: `${PRIVATE_ENDPOINT}.relay_literal_subnet`, why: 'a literal subnet id' },
      { resource: `${PRIVATE_ENDPOINT}.relay_no_subresource`, why: 'no subresource' },
      {
        resource: `${PRIVATE_ENDPOINT}.relay_extra_subresource`,
        why: 'a subresource beside namespace',
      },
      { resource: `${PRIVATE_ENDPOINT}.relay_file_subresource`, why: 'file on the relay' },
      { resource: `${PRIVATE_ENDPOINT}.relay_no_zone_group`, why: 'no zone group' },
      { resource: `${PRIVATE_ENDPOINT}.relay_literal_zone`, why: 'a literal zone id' },
      { resource: `${PRIVATE_ENDPOINT}.relay_literal_target`, why: 'a literal relay id' },
      ...STORAGE_FAILS,
      {
        resource: `${PRIVATE_ENDPOINT}.storage_cloud_shell_subnet`,
        why: 'a storage endpoint in the Cloud Shell subnet',
      },
      { resource: `${PRIVATE_ENDPOINT}.storage_blob_subresource`, why: 'blob, not file' },
      {
        resource: `${PRIVATE_ENDPOINT}.storage_extra_subresource`,
        why: 'a subresource beside file',
      },
      {
        resource: `${PRIVATE_ENDPOINT}.storage_namespace_subresource`,
        why: 'namespace on the storage account',
      },
      { resource: `${PRIVATE_ENDPOINT}.storage_no_zone_group`, why: 'no zone group' },
      { resource: `${PRIVATE_ENDPOINT}.storage_literal_target`, why: 'a literal account id' },
      { resource: `${AZAPI}.file_service_soft_delete_off`, why: 'share soft delete off' },
      { resource: `${AZAPI}.file_service_soft_delete_unset`, why: 'share soft delete unset' },
      { resource: `${AZAPI}.file_service_literal_parent`, why: 'a literal parent id' },
    ],
  },
  TAYZU_OPS_003: {
    report: () => fixtures().ops003,
    passes: [
      ...MODULE_GRANTS,
      { resource: `${ROLE_ASSIGNMENT}.group_reader_profile`, why: 'the group, Reader, profile' },
      { resource: `${ROLE_ASSIGNMENT}.group_reader_relay`, why: 'the group, Reader, relay' },
      {
        resource: `${ROLE_ASSIGNMENT}.group_key_operator_storage`,
        why: 'the group, key operator, storage',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.aci_network_contributor_vnet`,
        why: 'the container instance principal, Network Contributor, VNET',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.aci_network_contributor_profile`,
        why: 'the container instance principal, Network Contributor, profile',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.aci_contributor_relay`,
        why: 'the container instance principal, Contributor, relay',
      },
      { resource: `${ROLE_ASSIGNMENT}.other_on_registry`, why: 'outside the operator path' },
      {
        resource: `${ROLE_ASSIGNMENT}.other_on_other_relay`,
        why: "another relay, not azapi_resource.relay (OPS_002's count keeps the root at one)",
      },
      {
        resource: `${ROLE_ASSIGNMENT}.group_on_registry`,
        why: 'the group with another role outside the operator path',
      },
      { resource: `${ROLE_ASSIGNMENT}.group_reader_vnet`, why: 'the group on the VNET' },
    ],
    fails: [
      { resource: `${ROLE_ASSIGNMENT}.user_reader_relay`, why: 'a user, not the group' },
      { resource: `${ROLE_ASSIGNMENT}.group_type_unset_relay`, why: 'the principal type unset' },
      { resource: `${ROLE_ASSIGNMENT}.group_contributor_relay`, why: 'the group as Contributor' },
      { resource: `${ROLE_ASSIGNMENT}.group_owner_profile`, why: 'the group as Owner' },
      { resource: `${ROLE_ASSIGNMENT}.group_reader_storage`, why: 'Reader on the storage' },
      {
        resource: `${ROLE_ASSIGNMENT}.group_key_operator_relay`,
        why: 'the key operator role on the relay',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.group_literal_principal_relay`,
        why: 'a literal principal',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.group_other_variable_relay`,
        why: 'a principal from another variable',
      },
      { resource: `${ROLE_ASSIGNMENT}.group_role_id_relay`, why: 'a role by definition id only' },
      {
        resource: `${ROLE_ASSIGNMENT}.other_reader_profile`,
        why: 'another service principal on the profile',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.aci_network_contributor_relay`,
        why: 'the container instance principal as Network Contributor on the relay',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.aci_contributor_profile`,
        why: 'the container instance principal as Contributor on the profile',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.aci_key_operator_storage`,
        why: 'the container instance principal on the storage',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.aci_group_type_profile`,
        why: 'the container instance principal typed Group',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.aci_contributor_vnet`,
        why: 'the container instance principal as Contributor on the VNET',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.aci_network_contributor_other_vnet`,
        why: 'the container instance principal on another VNET',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.aci_on_registry`,
        why: 'the container instance principal on the registry',
      },
    ],
  },
  TAYZU_OPS_903: {
    report: () => fixtures().principal,
    passes: [
      ...MODULE_GRANTS.map(({ resource }) => ({
        resource,
        why: 'the principal from the root variable through a module',
      })),
      { resource: `${ROLE_ASSIGNMENT}.group_reader_relay`, why: 'the group variable' },
      {
        resource: `${ROLE_ASSIGNMENT}.aci_network_contributor_vnet`,
        why: 'the container instance variable',
      },
      { resource: `${ROLE_ASSIGNMENT}.other_on_registry`, why: 'outside the operator path' },
    ],
    fails: [
      { resource: `${ROLE_ASSIGNMENT}.group_literal_principal_relay`, why: 'a literal principal' },
      {
        resource: `${ROLE_ASSIGNMENT}.group_other_variable_relay`,
        why: 'a group from another variable',
      },
      {
        resource: `${ROLE_ASSIGNMENT}.other_reader_profile`,
        why: 'a service principal from another variable',
      },
    ],
  },
};

const SELF_TEST_IDS = Object.keys(SELF_TESTS) as SelfTestId[];

const selfTestPasses = SELF_TEST_IDS.flatMap((policy) =>
  SELF_TESTS[policy].passes.map((testCase) => ({ policy, ...testCase })),
);
const selfTestFails = SELF_TEST_IDS.flatMap((policy) =>
  SELF_TESTS[policy].fails.map((testCase) => ({ policy, ...testCase })),
);

function selfTestOutcome(policy: SelfTestId): CheckovPolicyOutcome {
  return outcomeOf(SELF_TESTS[policy].report(), policy);
}

describe('infra: the operator policies are not vacuous (self-tests over __fixtures__/checkov-ops-00*)', () => {
  it.each(selfTestPasses)('$policy passes $resource: $why', ({ policy, resource }) => {
    const outcome = selfTestOutcome(policy);
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(selfTestFails)('$policy fails $resource: $why', ({ policy, resource }) => {
    const outcome = selfTestOutcome(policy);
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });

  it(`${ZONE_POLICY} passes the compliant module's two zones and their links`, () => {
    const passed = resources(outcomeOf(fixtures().ops002, ZONE_POLICY).passed);
    for (const address of [RELAY_ZONE, FILE_ZONE, RELAY_ZONE_LINK, FILE_ZONE_LINK]) {
      expect(passed).toContain(address);
    }
  });

  it('TAYZU_OPS_003 alone fails a literal or another variable, which the sentinel run fails too', () => {
    const failed = resources(outcomeOf(fixtures().ops003, 'TAYZU_OPS_003').failed);
    expect(failed).toContain(`${ROLE_ASSIGNMENT}.group_literal_principal_relay`);
    expect(failed).toContain(`${ROLE_ASSIGNMENT}.group_other_variable_relay`);
  });

  it('the storage-account and relay readings find their azapi types and only those', () => {
    const all = evaluated(outcomeOf(fixtures().ops002, 'TAYZU_OPS_002'));
    const found = storageAccounts(all);
    expect(found).toContain(STORAGE);
    expect(found).toContain(`${AZAPI}.storage_root`);
    expect(found).not.toContain(FILE_SERVICE);
    expect(found).not.toContain(`${AZAPI}.acs`);
    expect(found).not.toContain(`${AZAPI}.share_root`);
    expect(found).not.toContain(RELAY);
    const relayFound = relays(all);
    expect(relayFound).toContain(RELAY);
    expect(relayFound).toContain(`${AZAPI}.relay_root`);
    expect(relayFound).not.toContain(STORAGE);
    expect(relayFound).not.toContain(`${AZAPI}.acs`);
  });

  it('the sentinel policy requires the sentinel values this test writes', () => {
    const text = readFileSync(join(SENTINEL_CHECKS_DIR, `${PRINCIPAL_SENTINEL}.yaml`), 'utf8');
    expect(text).toContain(`id: '${PRINCIPAL_SENTINEL}'`);
    expect(text).toContain(`value: '${SENTINEL_GROUP}'`);
    expect(text).toContain(`value: '${SENTINEL_CONTAINER_INSTANCE}'`);
    expect(text).not.toContain(SENTINEL_RELEASE);
    expect(text).not.toContain(SENTINEL_OTHER);
  });

  it('the HCL reading sees top-level arguments only, nested blocks apart', () => {
    const [block] = hclBlocks(
      [
        'resource "azurerm_private_endpoint" "x" {',
        '  name      = "outer" # a comment = "no"',
        '  subnet_id = var.private_endpoint_subnet_id',
        '  private_service_connection {',
        '    name                           = "inner"',
        '    private_connection_resource_id = azapi_resource.relay.id',
        '    subresource_names              = ["namespace"]',
        '  }',
        '  for_each = toset(["a"])',
        '}',
      ].join('\n'),
    );
    const body = block?.body ?? '';
    expect(literal(body, 'name')).toBe('outer');
    expect(argument(body, 'private_connection_resource_id')).toBeUndefined();
    expect(argument(body, 'for_each')).toBe('toset(["a"])');
    const [connection] = nestedBlocks(body, 'private_service_connection');
    expect(literal(connection ?? '', 'name')).toBe('inner');
    expect(argument(connection ?? '', 'subresource_names')).toBe('["namespace"]');
  });
});
