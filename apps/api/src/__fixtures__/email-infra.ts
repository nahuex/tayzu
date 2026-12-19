/**
 * The static readings of the email setup (`046` task 7.3; design D3, D5, D6; Resolved
 * decisions Q3, Q41, Q55, Q80, Q89, Q90; N25), shared by `apps/api/src/infra-email.test.ts` and the
 * assignee block of `apps/api/src/infra-workloads.test.ts`. They answer what the pinned
 * Checkov cannot: Checkov makes no connection across modules, counts no resource, and does
 * not render a value built from `data.*` or from an unset root variable.
 *
 * The tree is evaluated per scenario (an environment's variables file, a sample public host
 * name, the `workload_secrets_ready` gate on or off) with `hcl-eval.ts`:
 *
 * - the root's variables: their literal defaults, the environment file's scalars, a sample
 *   `public_host_name` and a sentinel for each required, uncommitted variable (the operator
 *   group's object id is `OPERATOR_GROUP_SENTINEL`);
 * - `data.azurerm_resource_group.environment` is bound to a sentinel id and name;
 * - `module.identities.<output>` is bound to the identities module's outputs, evaluated with
 *   each workload identity bound to markers (`principal-id:<workload>`, ...), so an argument
 *   such as `module.identities.workload_identities["api"].principal_id` evaluates to
 *   `principal-id:api`;
 * - a child module's variables are the root's arguments of its `module` block, evaluated so,
 *   over the module's own defaults. An argument that cannot be evaluated (another module's
 *   output, a resource attribute) is left out, and whatever reads it fails with that reason;
 * - in the ACS resource's `linkedDomains` only, `azapi_resource.<label>.id` of each azapi
 *   resource of its module is bound to the marker `azapi-id:<label>` (`azapiIdMarker`).
 *
 * Nothing here guesses: a reading that cannot evaluate what it needs reports a finding
 * naming the resource and the reason.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

import { isRecord, safeCopy } from '../../../../scripts/ci/safe-json.js';
import { ENVIRONMENTS_DIR, INFRA_DIR } from './checkov-runner.js';
import {
  attribute,
  childBlocks,
  eachBinding,
  evaluate,
  forEachInstances,
  isMap,
  loadModule,
  parseHcl,
  type Expr,
  type HclBlock,
  type HclMap,
  type HclModule,
  type HclValue,
} from './hcl-eval.js';

// ---------------------------------------------------------------------------------------
// What the design names.
// ---------------------------------------------------------------------------------------

/** D5: the custom role's name. */
export const SENDER_ROLE_NAME = 'Tayzu ACS Email Sender';
/** D5, Q55: the only actions the role holds, spelled as Q55 spells them. */
export const SENDER_ROLE_ACTIONS: readonly string[] = [
  'Microsoft.Communication/CommunicationServices/Read',
  'Microsoft.Communication/CommunicationServices/Write',
  'Microsoft.Communication/EmailServices/write',
];
/** What the assignee reading calls the operator PIM group (`var.operator_group_object_id`). */
export const OPERATOR_GROUP = 'operator group';
/** The value the root's `operator_group_object_id` takes in every scenario. */
export const OPERATOR_GROUP_SENTINEL = 'operator-group-object-id-sentinel';
/** Two public host names, so a value hard-coded for one of them shows. */
export const SAMPLE_HOSTS: readonly string[] = ['tayzu.example.test', 'app.tayzu-sample.test'];

export const EMAIL_SOURCE = './modules/email';
export const EDGE_SOURCE = './modules/edge';
export const IDENTITIES_SOURCE = './modules/identities';
export const CONTAINERS_SOURCE = './modules/containers';

/** Azure's DKIM selectors for a custom ACS domain, and the hosts they point at. */
export const DKIM_SELECTORS: readonly { readonly name: string; readonly target: string }[] = [
  {
    name: 'selector1-azurecomm-prod-net._domainkey',
    target: 'selector1-azurecomm-prod-net._domainkey.azurecomm.net',
  },
  {
    name: 'selector2-azurecomm-prod-net._domainkey',
    target: 'selector2-azurecomm-prod-net._domainkey.azurecomm.net',
  },
];
/** The SPF value Azure gives a custom ACS domain, with the hard fail N25's phishing aim needs. */
export const SPF_VALUE = /^v=spf1(?: \S+)* include:spf\.protection\.outlook\.com(?: \S+)* -all$/i;
/** RFC 7489: `v=DMARC1;` then the policy; D5/N25: quarantine or reject. */
export const DMARC_VALUE = /^v=DMARC1;\s*p=(?:quarantine|reject)\s*(?:;.*)?$/;
/** One label of a DNS name. */
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** One local part: letters, digits, and single `.`, `_` or `-` between them. */
export const LOCAL_PART = /^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/;

const ACS_TYPE = /^Microsoft\.Communication\/communicationServices@/i;
const EMAIL_SERVICE_TYPE = /^Microsoft\.Communication\/emailServices@/i;
const DOMAIN_TYPE = /^Microsoft\.Communication\/emailServices\/domains@/i;
const SENDER_TYPE = /^Microsoft\.Communication\/emailServices\/domains\/senderUsernames@/i;

const RESOURCE_GROUP_ADDRESS = 'data.azurerm_resource_group.environment';
const META_ARGUMENTS: ReadonlySet<string> = new Set([
  'source',
  'version',
  'providers',
  'depends_on',
  'count',
  'for_each',
]);

// ---------------------------------------------------------------------------------------
// The tree.
// ---------------------------------------------------------------------------------------

export interface InfraTree {
  readonly root: HclModule;
  /** Each module under `modules/`, by the `source` the root calls it with. */
  readonly children: ReadonlyMap<string, HclModule>;
}

export function loadInfraTree(dir: string = INFRA_DIR): InfraTree {
  const modules = join(dir, 'modules');
  return {
    root: loadModule(dir),
    children: new Map(
      readdirSync(modules)
        .map((name) => join(modules, name))
        .filter((path) => statSync(path).isDirectory())
        .sort()
        .map((path) => [`./modules/${basename(path)}`, loadModule(path)]),
    ),
  };
}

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

/** A tree from HCL texts, for the self-tests of the readings. */
export function treeFromText(root: string, children: Readonly<Record<string, string>>): InfraTree {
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

/** The root and each child, with the source the root calls it by (`''` for the root). */
function modulesOf(tree: InfraTree): [string, HclModule][] {
  return [['', tree.root], ...tree.children];
}

function staticString(expr: Expr | undefined): string | undefined {
  if (expr?.kind === 'literal' && typeof expr.value === 'string') return expr.value;
  if (expr?.kind !== 'template') return undefined;
  let text = '';
  for (const part of expr.parts) {
    if (part.kind !== 'literal') return undefined;
    text += part.text;
  }
  return text;
}

/** `a.b.c` of a reference with attribute access only, or undefined. */
export function dotted(expr: Expr | undefined): string | undefined {
  if (expr?.kind === 'ref') return expr.name;
  if (expr?.kind === 'template' && expr.parts.length === 1) {
    const only = expr.parts[0];
    return only?.kind === 'interpolation' ? dotted(only.expression) : undefined;
  }
  if (expr?.kind !== 'attr') return undefined;
  const target = dotted(expr.target);
  return target === undefined ? undefined : `${target}.${expr.name}`;
}

/** The root's `module` block that calls `source`. */
export function moduleCall(tree: InfraTree, source: string): HclBlock | undefined {
  return tree.root.blocks.find(
    (block) =>
      block.type === 'module' &&
      staticString(attribute(block.body, 'source')?.expression) === source,
  );
}

/** Checkov's address of a resource of a module: `module.<call>.<type>.<name>`. */
export function checkovAddress(tree: InfraTree, source: string, block: HclBlock): string {
  const call = source === '' ? undefined : moduleCall(tree, source);
  const prefix = call === undefined ? '' : `module.${call.labels[0] ?? ''}.`;
  return `${prefix}${block.labels.join('.')}`;
}

function located(source: string, block: HclBlock): string {
  return `${source === '' ? 'infra (root)' : source}: ${block.labels.join('.')}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------------------
// Scenarios and evaluation.
// ---------------------------------------------------------------------------------------

export interface Scenario {
  readonly environment: string;
  readonly host: string;
  readonly gate: boolean;
  /** The root's variables. */
  readonly variables: Readonly<Record<string, HclValue>>;
}

function unsafeKey(): never {
  throw new Error('a JSON file holds an unsafe key (__proto__, constructor or prototype)');
}

function readJsonObject(path: string): Record<string, unknown> {
  const copy = safeCopy(JSON.parse(readFileSync(path, 'utf8')) as unknown, unsafeKey);
  if (!isRecord(copy)) throw new Error(`${path} is not a JSON object`);
  return copy;
}

/** Each environment's variables file, `infra/environments/<env>.tfvars.json`, as scalars. */
export function environmentFiles(): { environment: string; values: Record<string, HclValue> }[] {
  return readdirSync(ENVIRONMENTS_DIR)
    .filter((file) => file.endsWith('.tfvars.json'))
    .sort()
    .map((file) => {
      const values: Record<string, HclValue> = {};
      for (const [name, value] of Object.entries(readJsonObject(join(ENVIRONMENTS_DIR, file)))) {
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
          values[name] = value;
        }
      }
      return { environment: file.slice(0, -'.tfvars.json'.length), values };
    });
}

/** The literal defaults of a module's variables. */
function variableDefaults(module: HclModule): Record<string, HclValue> {
  const defaults: Record<string, HclValue> = {};
  for (const block of module.blocks) {
    if (block.type !== 'variable') continue;
    const found = attribute(block.body, 'default');
    if (found === undefined) continue;
    try {
      defaults[block.labels[0] ?? ''] = evaluate(found.expression, { module, variables: {} });
    } catch {
      // A default that is not a literal is left out.
    }
  }
  return defaults;
}

/** The sentinels of the root's required, uncommitted variables (never real values). */
const ROOT_SENTINELS: Readonly<Record<string, HclValue>> = {
  operator_group_object_id: OPERATOR_GROUP_SENTINEL,
  release_identity_principal_id: 'release-identity-principal-id-sentinel',
  maintenance_identity_principal_id: 'maintenance-identity-principal-id-sentinel',
  container_instance_principal_object_id: 'container-instance-principal-object-id-sentinel',
  visma_connect_discovery_url:
    'https://visma-connect.example.test/.well-known/openid-configuration',
  visma_connect_client_id: 'visma-connect-client-id-sentinel',
  state_encryption_vault_uri: 'https://state-vault.example.test/',
  state_encryption_key_name: 'state-key-sentinel',
};

/** Every (environment, host, gate) scenario of the given environment files. */
export function scenarios(
  tree: InfraTree,
  environments: readonly {
    environment: string;
    values: Record<string, HclValue>;
  }[] = environmentFiles(),
): Scenario[] {
  const defaults = variableDefaults(tree.root);
  return environments.flatMap(({ environment, values }) =>
    SAMPLE_HOSTS.flatMap((host) =>
      [false, true].map((gate) => ({
        environment,
        host,
        gate,
        variables: {
          ...defaults,
          ...values,
          ...ROOT_SENTINELS,
          public_host_name: host,
          workload_secrets_ready: gate,
        },
      })),
    ),
  );
}

/** `data.azurerm_resource_group.environment`'s sentinel id and name in a scenario. */
export function resourceGroupOf(scenario: Scenario): { id: string; name: string } {
  const environment = scenario.variables['environment'];
  const name = `tayzu-${typeof environment === 'string' ? environment : '<no environment>'}`;
  return { id: `/subscriptions/subscription-sentinel/resourceGroups/${name}`, name };
}

function map(entries: readonly (readonly [string, HclValue])[]): HclMap {
  return new Map(entries);
}

/** The workload identities of the identities module, bound to markers. */
function identityBindings(identities: HclModule | undefined): ReadonlyMap<string, HclValue> {
  if (identities === undefined) return new Map();
  const workloads = ((): HclValue => {
    try {
      return evaluate(
        { kind: 'attr', target: { kind: 'ref', name: 'local' }, name: 'workloads' },
        { module: identities, variables: {} },
      );
    } catch {
      return [];
    }
  })();
  const keys = isMap(workloads)
    ? [...workloads.keys()]
    : Array.isArray(workloads)
      ? workloads.filter((key): key is string => typeof key === 'string')
      : [];
  return map([
    [
      'azurerm_user_assigned_identity',
      map([
        [
          'workload',
          map(
            keys.map((key) => [
              key,
              map([
                ['id', `identity-id:${key}`],
                ['client_id', `client-id:${key}`],
                ['principal_id', `principal-id:${key}`],
                ['name', `tayzu-${key}-id`],
              ]),
            ]),
          ),
        ],
      ]),
    ],
  ]);
}

/** The workload a `principal-id:<workload>` marker names, or undefined. */
export function workloadOfPrincipal(value: HclValue): string | undefined {
  return typeof value === 'string' && value.startsWith('principal-id:')
    ? value.slice('principal-id:'.length)
    : undefined;
}

/** What the root's expressions may reference besides variables and locals. */
export function rootBindings(tree: InfraTree, scenario: Scenario): ReadonlyMap<string, HclValue> {
  const group = resourceGroupOf(scenario);
  const identities = tree.children.get(IDENTITIES_SOURCE);
  const call = moduleCall(tree, IDENTITIES_SOURCE);
  const outputs: [string, HclValue][] = [];
  if (identities !== undefined) {
    const bindings = identityBindings(identities);
    for (const block of identities.blocks) {
      if (block.type !== 'output') continue;
      const value = attribute(block.body, 'value');
      if (value === undefined) continue;
      try {
        outputs.push([
          block.labels[0] ?? '',
          evaluate(value.expression, { module: identities, variables: {}, bindings }),
        ]);
      } catch {
        // An output built from anything but the workload identities is left out.
      }
    }
  }
  return map([
    [
      'data',
      map([
        [
          'azurerm_resource_group',
          map([
            [
              'environment',
              map([
                ['id', group.id],
                ['name', group.name],
              ]),
            ],
          ]),
        ],
      ]),
    ],
    ['module', map(call === undefined ? [] : [[call.labels[0] ?? 'identities', map(outputs)]])],
  ]);
}

/** Evaluates one of the root's expressions in a scenario. */
export function evaluateInRoot(tree: InfraTree, expr: Expr, scenario: Scenario): HclValue {
  return evaluate(expr, {
    module: tree.root,
    variables: scenario.variables,
    bindings: rootBindings(tree, scenario),
  });
}

/** A child module's variables in a scenario: its defaults, then the root's arguments. */
export function moduleVariables(
  tree: InfraTree,
  source: string,
  scenario: Scenario,
): Record<string, HclValue> {
  if (source === '') return { ...scenario.variables };
  const module = tree.children.get(source);
  const call = moduleCall(tree, source);
  const variables: Record<string, HclValue> = module === undefined ? {} : variableDefaults(module);
  // An argument that cannot be evaluated here (a resource attribute) is unset, not its default.
  const unset = new Set<string>();
  for (const argument of call?.body.attributes ?? []) {
    if (META_ARGUMENTS.has(argument.name)) continue;
    try {
      variables[argument.name] = evaluateInRoot(tree, argument.expression, scenario);
      unset.delete(argument.name);
    } catch {
      unset.add(argument.name);
    }
  }
  return Object.fromEntries(Object.entries(variables).filter(([name]) => !unset.has(name)));
}

/** The `each`/`count` bindings of a resource's instances in a module's variables. */
export function instancesOf(
  block: HclBlock,
  module: HclModule,
  variables: Readonly<Record<string, HclValue>>,
): ReadonlyMap<string, HclValue>[] {
  const forEach = attribute(block.body, 'for_each');
  const count = attribute(block.body, 'count');
  if (forEach !== undefined) {
    return forEachInstances(evaluate(forEach.expression, { module, variables })).map(
      ([key, value]) => eachBinding(key, value),
    );
  }
  if (count !== undefined) {
    const n = evaluate(count.expression, { module, variables });
    if (typeof n !== 'number')
      throw new Error(`count of ${block.labels.join('.')} is not a number`);
    return Array.from({ length: n }, (_, index) => map([['count', map([['index', index]])]]));
  }
  return [new Map()];
}

// ---------------------------------------------------------------------------------------
// The email resources (TAYZU_ACS_002's what-a-YAML-check-cannot-see).
// ---------------------------------------------------------------------------------------

interface Located {
  readonly source: string;
  readonly module: HclModule;
  readonly block: HclBlock;
}

const NULL_EXPR: Expr = { kind: 'literal', value: null };

/** An argument's expression of a located resource, or undefined. */
function argumentOf(entry: Located | undefined, name: string): Expr | undefined {
  return entry === undefined ? undefined : attribute(entry.block.body, name)?.expression;
}

/** Evaluates an argument of a located resource in a scenario, with its module's variables. */
function evaluateArgument(
  tree: InfraTree,
  entry: Located,
  expr: Expr | undefined,
  scenario: Scenario,
  bindings?: ReadonlyMap<string, HclValue>,
): HclValue {
  return evaluate(expr ?? NULL_EXPR, {
    module: entry.module,
    variables: moduleVariables(tree, entry.source, scenario),
    ...(bindings === undefined ? {} : { bindings }),
  });
}

/** The marker `azapi_resource.<label>.id` evaluates to in the linked-domain reading. */
export function azapiIdMarker(label: string): string {
  return `azapi-id:${label}`;
}

/** `azapi_resource.<label>.id` of each azapi resource of a module, bound to its marker. */
function azapiIdBindings(module: HclModule): ReadonlyMap<string, HclValue> {
  return map([
    [
      'azapi_resource',
      map(
        module.blocks
          .filter((block) => block.type === 'resource' && block.labels[0] === 'azapi_resource')
          .map((block) => {
            const label = block.labels[1] ?? '';
            return [label, map([['id', azapiIdMarker(label)]])] as const;
          }),
      ),
    ],
  ]);
}

function describeScenario(scenario: Scenario): string {
  return `${scenario.environment}, host ${scenario.host}, gate ${scenario.gate ? 'on' : 'off'}`;
}

function azapiOfType(tree: InfraTree, type: RegExp): Located[] {
  return modulesOf(tree).flatMap(([source, module]) =>
    module.blocks
      .filter(
        (block) =>
          block.type === 'resource' &&
          block.labels[0] === 'azapi_resource' &&
          type.test(staticString(attribute(block.body, 'type')?.expression) ?? ''),
      )
      .map((block) => ({ source, module, block })),
  );
}

/** One scenario's evaluated email values. */
export interface EmailValues {
  readonly scenario: Scenario;
  readonly acsName: string | undefined;
  readonly domain: string | undefined;
  readonly username: string | undefined;
}

export interface EmailResourcesReading {
  /** Checkov's addresses of the four azapi resources, when each is found once. */
  readonly addresses: {
    readonly acs?: string;
    readonly emailService?: string;
    readonly domain?: string;
    readonly sender?: string;
  };
  /** `<label>` of `azapi_resource.<label>` for the ACS resource, in the email module. */
  readonly acsLabel: string | undefined;
  readonly values: readonly EmailValues[];
  readonly findings: readonly string[];
}

/** The expression at `body.<path...>` of an azapi resource, or undefined. */
function bodyProperty(entry: Located | undefined, path: readonly string[]): Expr | undefined {
  let expr: Expr | undefined = argumentOf(entry, 'body');
  for (const key of path) {
    if (expr?.kind !== 'object') return undefined;
    expr = expr.items.find((item) => {
      const name =
        item.key.kind === 'ref' ? item.key.name : (staticString(item.key) ?? dotted(item.key));
      return name === key;
    })?.value;
  }
  return expr;
}

/** An argument evaluated to a string, or undefined with a finding. */
function evaluateString(
  tree: InfraTree,
  entry: Located | undefined,
  expr: Expr | undefined,
  scenario: Scenario,
  what: string,
  findings: string[],
): string | undefined {
  if (entry === undefined) return undefined;
  const where = `${describeScenario(scenario)}: ${what}`;
  if (expr === undefined) {
    findings.push(`${where} is not set`);
    return undefined;
  }
  try {
    const value = evaluateArgument(tree, entry, expr, scenario);
    if (typeof value === 'string') return value;
    findings.push(`${where} is not a string`);
  } catch (error) {
    findings.push(`${where} cannot be evaluated: ${messageOf(error)}`);
  }
  return undefined;
}

/**
 * The ACS resource, the email service, the domain and the single sender: each declared
 * exactly once under `infra/`, in the email module, through azapi, with no count or
 * for_each; the service and the ACS resource in the environment's resource group; the
 * domain under the service, one label under the public host name; the ACS resource's
 * `body.properties.linkedDomains` exactly `[azapi_resource.<domain>.id]` with the
 * `workload_secrets_ready` gate on and `[]` with it off, since Azure links only a verified
 * domain (Q90); the sender under the domain, its name and username one same local part; the
 * location the top-level argument, `"global"` on the ACS resource and the service (none or
 * `"global"` on the domain and the sender), never in the body (Q41, Q89). And no azurerm ACS
 * or email resource anywhere (Q41; the secrets check of task 5.4).
 */
export function readEmailResources(
  tree: InfraTree,
  all: readonly Scenario[],
): EmailResourcesReading {
  const findings: string[] = [];
  if (moduleCall(tree, EMAIL_SOURCE) === undefined) {
    findings.push(`the root does not call ${EMAIL_SOURCE}`);
  }
  for (const [source, module] of modulesOf(tree)) {
    for (const block of module.blocks) {
      if (
        (block.type === 'resource' || block.type === 'data') &&
        /^azurerm_(?:communication_service|email_communication_service)/.test(block.labels[0] ?? '')
      ) {
        findings.push(`${located(source, block)} is an azurerm ACS or email resource (Q41)`);
      }
    }
  }

  const kinds = [
    ['acs', ACS_TYPE, 'the ACS resource (Microsoft.Communication/communicationServices)'],
    [
      'emailService',
      EMAIL_SERVICE_TYPE,
      'the email service (Microsoft.Communication/emailServices)',
    ],
    ['domain', DOMAIN_TYPE, 'the domain (Microsoft.Communication/emailServices/domains)'],
    [
      'sender',
      SENDER_TYPE,
      'the sender (Microsoft.Communication/emailServices/domains/senderUsernames)',
    ],
  ] as const;
  const found: Partial<Record<(typeof kinds)[number][0], Located>> = {};
  const addresses: Partial<Record<(typeof kinds)[number][0], string>> = {};
  for (const [key, type, what] of kinds) {
    const matches = azapiOfType(tree, type);
    const [only] = matches;
    if (only === undefined || matches.length !== 1) {
      findings.push(
        `${String(matches.length)} azapi resources of ${what} under infra/, not exactly one: ` +
          `[${matches.map(({ source, block }) => located(source, block)).join(', ')}]`,
      );
      continue;
    }
    if (only.source !== EMAIL_SOURCE) {
      findings.push(`${located(only.source, only.block)}: ${what} is not in ${EMAIL_SOURCE}`);
    }
    for (const meta of ['count', 'for_each']) {
      if (attribute(only.block.body, meta) !== undefined) {
        findings.push(`${located(only.source, only.block)}: ${what} has ${meta} (one, always)`);
      }
    }
    found[key] = only;
    addresses[key] = checkovAddress(tree, only.source, only.block);
  }

  const { acs, emailService, domain, sender } = found;
  const label = (entry: Located | undefined): string => entry?.block.labels[1] ?? '<none>';
  const parentIs = (
    entry: Located | undefined,
    parent: Located | undefined,
    what: string,
  ): void => {
    if (entry === undefined || parent === undefined) return;
    if (dotted(argumentOf(entry, 'parent_id')) !== `azapi_resource.${label(parent)}.id`) {
      findings.push(`${what}'s parent_id is not azapi_resource.${label(parent)}.id`);
    }
  };
  parentIs(domain, emailService, 'the domain');
  parentIs(sender, domain, 'the sender');

  // Resolved decision Q89: the location is the top-level argument, the literal "global" on
  // the ACS resource and the email service (none or "global" on the domain and the sender),
  // and never in the body.
  const locationIs = (entry: Located | undefined, what: string, required: boolean): void => {
    if (entry === undefined) return;
    if (bodyProperty(entry, ['location']) !== undefined) {
      findings.push(`${what} has a location in its body (Q89: never in the body)`);
    }
    const location = argumentOf(entry, 'location');
    if ((required || location !== undefined) && staticString(location) !== 'global') {
      findings.push(`${what}'s top-level location is not "global" (Q41, Q89)`);
    }
  };
  locationIs(acs, 'the ACS resource', true);
  locationIs(emailService, 'the email service', true);
  locationIs(domain, 'the domain', false);
  locationIs(sender, 'the sender', false);

  // Resolved decision Q90: Azure links only a verified domain, so the ACS resource's
  // body.properties.linkedDomains is exactly [the domain's id] when workload_secrets_ready is
  // on and [] when it is off. Evaluated per scenario, with each azapi resource's id of the
  // ACS resource's module bound to a marker.
  const linked = bodyProperty(acs, ['properties', 'linkedDomains']);
  const domainId = `azapi_resource.${label(domain)}.id`;

  const values: EmailValues[] = [];
  for (const scenario of all) {
    const where = describeScenario(scenario);
    if (acs !== undefined && domain !== undefined) {
      const what = "the ACS resource's body.properties.linkedDomains";
      const expected = scenario.gate ? [azapiIdMarker(label(domain))] : [];
      const shown = scenario.gate ? `[${domainId}]` : '[]';
      try {
        const value = evaluateArgument(tree, acs, linked, scenario, azapiIdBindings(acs.module));
        if (
          !Array.isArray(value) ||
          value.length !== expected.length ||
          value.some((item, index) => item !== expected[index])
        ) {
          findings.push(
            `${where}: ${what} is not ${shown} (Q90: the domain is linked exactly when ` +
              `workload_secrets_ready is on)`,
          );
        }
      } catch (error) {
        findings.push(`${where}: ${what} cannot be evaluated: ${messageOf(error)}`);
      }
    }
    const text = (entry: Located | undefined, expr: Expr | undefined, what: string) =>
      evaluateString(tree, entry, expr, scenario, what, findings);
    const group = resourceGroupOf(scenario);
    for (const [entry, what] of [
      [acs, "the ACS resource's parent_id"],
      [emailService, "the email service's parent_id"],
    ] as const) {
      const parent = text(entry, argumentOf(entry, 'parent_id'), what);
      if (parent !== undefined && parent !== group.id) {
        findings.push(
          `${where}: ${what} is not the environment's resource group (${RESOURCE_GROUP_ADDRESS}.id)`,
        );
      }
    }
    const acsName = text(acs, argumentOf(acs, 'name'), "the ACS resource's name");
    if (acsName !== undefined && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(acsName)) {
      findings.push(`${where}: the ACS resource's name is not one host label`);
    }
    const domainName = text(domain, argumentOf(domain, 'name'), "the domain's name");
    if (domainName !== undefined) {
      const suffix = `.${scenario.host}`;
      const head = domainName.endsWith(suffix) ? domainName.slice(0, -suffix.length) : undefined;
      if (head === undefined || !DNS_LABEL.test(head)) {
        findings.push(
          `${where}: the domain ${domainName} is not one label under the public host name ` +
            `${scenario.host} (a dedicated domain in its zone)`,
        );
      }
    }
    const name = text(sender, argumentOf(sender, 'name'), "the sender's name");
    const username = text(
      sender,
      bodyProperty(sender, ['properties', 'username']),
      "the sender's body.properties.username",
    );
    if (name !== undefined && username !== undefined) {
      if (name !== username) findings.push(`${where}: the sender's name and username differ`);
      if (!LOCAL_PART.test(username)) {
        findings.push(`${where}: the sender's username is not one local part`);
      }
    }
    values.push({ scenario, acsName, domain: domainName, username });
  }
  return {
    addresses,
    acsLabel: acs?.source === EMAIL_SOURCE ? acs.block.labels[1] : undefined,
    values,
    findings: [...new Set(findings)],
  };
}

// ---------------------------------------------------------------------------------------
// The role and its assignments (TAYZU_ACS_001's what-a-YAML-check-cannot-see).
// ---------------------------------------------------------------------------------------

export interface SenderRoleReading {
  /** Checkov's address of the role definition, when it is found once in the email module. */
  readonly definitionAddress: string | undefined;
  /** Every assignment of the role under infra/, `<source>: <type>.<name>`. */
  readonly assignments: readonly string[];
  /** Per scenario, the assignees of the role's instances: workloads, or OPERATOR_GROUP. */
  readonly assignees: readonly {
    readonly scenario: Scenario;
    readonly assignees: readonly string[];
  }[];
  readonly findings: readonly string[];
}

function roleActions(definition: HclBlock): string[] | undefined {
  const actions: string[] = [];
  if (childBlocks(definition.body, 'dynamic').length > 0) return undefined;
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
  return actions;
}

/**
 * The `Tayzu ACS Email Sender` role: one definition under `infra/`, in the email module,
 * with exactly Q55's three actions, defined and assignable at the ACS resource only; every
 * assignment of it in the email module, naming it by reference, scoped to the ACS resource;
 * each assignee a workload identity (`ServicePrincipal`) or the operator group (`Group`);
 * and no other role assignment under `infra/` on the ACS resource.
 */
export function readSenderRole(
  tree: InfraTree,
  acsLabel: string | undefined,
  all: readonly Scenario[],
): SenderRoleReading {
  const findings: string[] = [];
  const acsId = acsLabel === undefined ? undefined : `azapi_resource.${acsLabel}.id`;
  if (acsId === undefined)
    findings.push('no ACS resource in the email module to scope the role to');

  const definitions = modulesOf(tree).flatMap(([source, module]) =>
    module.blocks
      .filter(
        (block) =>
          block.type === 'resource' &&
          block.labels[0] === 'azurerm_role_definition' &&
          staticString(attribute(block.body, 'name')?.expression) === SENDER_ROLE_NAME,
      )
      .map((block) => ({ source, module, block })),
  );
  const [definition] = definitions;
  let definitionAddress: string | undefined;
  if (definition === undefined || definitions.length !== 1) {
    findings.push(
      `${String(definitions.length)} role definitions named "${SENDER_ROLE_NAME}" under infra/, not exactly one`,
    );
  } else {
    const where = located(definition.source, definition.block);
    if (definition.source !== EMAIL_SOURCE) {
      findings.push(`${where} is not in ${EMAIL_SOURCE}, with the ACS resource`);
    } else {
      definitionAddress = checkovAddress(tree, definition.source, definition.block);
    }
    for (const meta of ['count', 'for_each']) {
      if (attribute(definition.block.body, meta) !== undefined) {
        findings.push(`${where} has ${meta} (one, always)`);
      }
    }
    const actions = roleActions(definition.block);
    if (
      actions === undefined ||
      [...new Set(actions)].sort().join('\n') !== [...SENDER_ROLE_ACTIONS].sort().join('\n')
    ) {
      findings.push(`${where}: its actions are not exactly ${SENDER_ROLE_ACTIONS.join(', ')}`);
    }
    for (const permissions of childBlocks(definition.block.body, 'permissions')) {
      const data = attribute(permissions.body, 'data_actions');
      if (
        data !== undefined &&
        !(data.expression.kind === 'tuple' && data.expression.items.length === 0)
      ) {
        findings.push(`${where}: it holds data actions`);
      }
    }
    const scope = dotted(attribute(definition.block.body, 'scope')?.expression);
    if (acsId !== undefined && scope !== acsId) {
      findings.push(`${where}: its scope is not ${acsId}, the ACS resource`);
    }
    const assignable = attribute(definition.block.body, 'assignable_scopes')?.expression;
    if (
      acsId !== undefined &&
      !(
        assignable?.kind === 'tuple' &&
        assignable.items.length === 1 &&
        dotted(assignable.items[0]) === acsId
      )
    ) {
      findings.push(`${where}: its assignable_scopes are not exactly [${acsId}]`);
    }
  }
  const definitionLabel =
    definition?.source === EMAIL_SOURCE ? definition.block.labels[1] : undefined;

  const isSenderAssignment = (source: string, block: HclBlock): boolean => {
    const name = staticString(attribute(block.body, 'role_definition_name')?.expression);
    const id = dotted(attribute(block.body, 'role_definition_id')?.expression);
    return (
      name === SENDER_ROLE_NAME ||
      (source === EMAIL_SOURCE &&
        definitionLabel !== undefined &&
        id?.startsWith(`azurerm_role_definition.${definitionLabel}.`) === true)
    );
  };

  const assignmentBlocks: Located[] = [];
  for (const [source, module] of modulesOf(tree)) {
    for (const block of module.blocks) {
      if (block.type !== 'resource' || block.labels[0] !== 'azurerm_role_assignment') continue;
      const where = located(source, block);
      const scope = attribute(block.body, 'scope');
      const onAcs =
        (source === EMAIL_SOURCE && acsId !== undefined && dotted(scope?.expression) === acsId) ||
        /communicationServices/i.test(scope?.source ?? '');
      if (!isSenderAssignment(source, block)) {
        if (onAcs) findings.push(`${where} gives another role on the ACS resource`);
        continue;
      }
      assignmentBlocks.push({ source, module, block });
      if (source !== EMAIL_SOURCE) {
        findings.push(
          `${where} assigns the sender role outside ${EMAIL_SOURCE}, its definition's module`,
        );
        continue;
      }
      if (
        definitionLabel === undefined ||
        dotted(attribute(block.body, 'role_definition_id')?.expression) !==
          `azurerm_role_definition.${definitionLabel}.role_definition_resource_id`
      ) {
        findings.push(
          `${where}: role_definition_id is not azurerm_role_definition.<the role>.role_definition_resource_id`,
        );
      }
      if (acsId !== undefined && dotted(scope?.expression) !== acsId) {
        findings.push(`${where}: its scope is not ${acsId}, the ACS resource`);
      }
    }
  }

  const assignees: { scenario: Scenario; assignees: string[] }[] = [];
  for (const scenario of all) {
    const where = describeScenario(scenario);
    const holders: string[] = [];
    for (const { source, module, block } of assignmentBlocks) {
      if (source !== EMAIL_SOURCE) continue;
      const name = `${located(source, block)} (${where})`;
      const variables = moduleVariables(tree, source, scenario);
      let instances: ReadonlyMap<string, HclValue>[];
      try {
        instances = instancesOf(block, module, variables);
      } catch (error) {
        findings.push(`${name}: cannot evaluate its instances: ${messageOf(error)}`);
        continue;
      }
      const principalType = staticString(attribute(block.body, 'principal_type')?.expression);
      for (const bindings of instances) {
        const principal = attribute(block.body, 'principal_id');
        let value: HclValue;
        try {
          if (principal === undefined) throw new Error('no principal_id');
          value = evaluate(principal.expression, { module, variables, bindings });
        } catch (error) {
          findings.push(`${name}: cannot evaluate its principal: ${messageOf(error)}`);
          continue;
        }
        const workload = workloadOfPrincipal(value);
        if (workload !== undefined) {
          holders.push(workload);
          if (principalType !== 'ServicePrincipal') {
            findings.push(
              `${name}: the ${workload} identity's principal_type is not "ServicePrincipal"`,
            );
          }
        } else if (value === OPERATOR_GROUP_SENTINEL) {
          holders.push(OPERATOR_GROUP);
          if (principalType !== 'Group') {
            findings.push(`${name}: the operator group's principal_type is not "Group"`);
          }
        } else {
          findings.push(
            `${name}: its principal is neither a workload identity nor var.operator_group_object_id`,
          );
        }
      }
    }
    assignees.push({ scenario, assignees: holders.sort() });
  }
  return {
    definitionAddress,
    assignments: assignmentBlocks.map(({ source, block }) => located(source, block)),
    assignees,
    findings: [...new Set(findings)],
  };
}

// ---------------------------------------------------------------------------------------
// The DNS records (TAYZU_ACS_003's what-a-YAML-check-cannot-see).
// ---------------------------------------------------------------------------------------

export const RECORD_KINDS = ['spf', 'dkim1', 'dkim2', 'dmarc'] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

export interface RecordsReading {
  /**
   * Checkov's addresses of the SPF TXT, the two DKIM CNAMEs and the DMARC TXT, each when
   * one same record is right in every scenario.
   */
  readonly addresses: Readonly<Partial<Record<RecordKind, string>>>;
  readonly findings: readonly string[];
}

interface RecordInScenario {
  readonly located: Located;
  readonly fqdn: string;
  readonly zone: string;
  readonly resourceGroup: string | undefined;
}

/** The zone a record names: a variable the root sets, or a zone of its own module. */
function recordZone(entry: Located, variables: Readonly<Record<string, HclValue>>): string {
  const zone = attribute(entry.block.body, 'zone_name');
  const path = dotted(zone?.expression)?.split('.');
  if (path?.length === 3 && path[0] === 'azurerm_dns_zone' && path[2] === 'name') {
    const block = entry.module.blocks.find(
      (found) =>
        found.type === 'resource' &&
        found.labels[0] === 'azurerm_dns_zone' &&
        found.labels[1] === path[1],
    );
    const name = block === undefined ? undefined : attribute(block.body, 'name');
    if (name === undefined) throw new Error(`no azurerm_dns_zone.${path[1] ?? ''} in its module`);
    const value = evaluate(name.expression, { module: entry.module, variables });
    if (typeof value !== 'string') throw new Error('the zone name is not a string');
    return value;
  }
  if (zone === undefined) throw new Error('no zone_name');
  const value = evaluate(zone.expression, { module: entry.module, variables });
  if (typeof value !== 'string') throw new Error('zone_name is not a string');
  return value;
}

function staticValues(
  entry: Located,
  variables: Readonly<Record<string, HclValue>>,
): {
  values: string[];
  unreadable: number;
} {
  const values: string[] = [];
  let unreadable = 0;
  if (childBlocks(entry.block.body, 'dynamic').length > 0) unreadable += 1;
  for (const record of childBlocks(entry.block.body, 'record')) {
    const value = attribute(record.body, 'value');
    try {
      if (value === undefined) throw new Error('no value');
      const evaluated = evaluate(value.expression, { module: entry.module, variables });
      if (typeof evaluated !== 'string') throw new Error('not a string');
      values.push(evaluated);
    } catch {
      unreadable += 1;
    }
  }
  return { values, unreadable };
}

/**
 * The records of the sending domain in the zone of the public host name: one TXT record
 * set at the domain with exactly one SPF value, ACS's include and a hard fail; a CNAME at
 * each of Azure's two DKIM selectors under the domain, to Azure's keys; and one TXT record
 * set at `_dmarc.<domain>` whose only value has the policy `quarantine` or `reject`. The
 * zone is the one `azurerm_dns_zone` of the public host name (D3), and each record is in
 * its resource group.
 */
export function readRecords(tree: InfraTree, emailValues: readonly EmailValues[]): RecordsReading {
  const findings: string[] = [];
  const types = ['azurerm_dns_txt_record', 'azurerm_dns_cname_record'];
  const records = modulesOf(tree).flatMap(([source, module]) =>
    module.blocks
      .filter((block) => block.type === 'resource' && types.includes(block.labels[0] ?? ''))
      .map((block) => ({ source, module, block })),
  );
  const zones = modulesOf(tree).flatMap(([source, module]) =>
    module.blocks
      .filter((block) => block.type === 'resource' && block.labels[0] === 'azurerm_dns_zone')
      .map((block) => ({ source, module, block })),
  );
  const addresses: Record<RecordKind, Set<string>> = {
    spf: new Set(),
    dkim1: new Set(),
    dkim2: new Set(),
    dmarc: new Set(),
  };
  const tryString = (entry: Located, name: string, scenario: Scenario): string | undefined => {
    try {
      const value = evaluateArgument(tree, entry, argumentOf(entry, name), scenario);
      return typeof value === 'string' ? value : undefined;
    } catch {
      return undefined;
    }
  };
  for (const { scenario, domain } of emailValues) {
    const where = describeScenario(scenario);
    if (domain === undefined) {
      findings.push(`${where}: no domain to look the records up for`);
      continue;
    }
    const zoneGroups = zones
      .filter((zone) => tryString(zone, 'name', scenario) === scenario.host)
      .map((zone) => tryString(zone, 'resource_group_name', scenario));
    if (zoneGroups.length !== 1) {
      findings.push(
        `${where}: ${String(zoneGroups.length)} DNS zones of the public host name, not one`,
      );
    }
    const inScenario: RecordInScenario[] = [];
    for (const entry of records) {
      const name = tryString(entry, 'name', scenario);
      let zone: string;
      try {
        zone = recordZone(entry, moduleVariables(tree, entry.source, scenario));
      } catch {
        // A record whose zone cannot be evaluated is none of the domain's.
        continue;
      }
      if (name === undefined) continue;
      inScenario.push({
        located: entry,
        fqdn: name === '@' ? zone : `${name}.${zone}`,
        zone,
        resourceGroup: tryString(entry, 'resource_group_name', scenario),
      });
    }
    const at = (fqdn: string, type: string): RecordInScenario[] =>
      inScenario.filter(
        (record) => record.fqdn === fqdn && record.located.block.labels[0] === type,
      );
    const inZone = (record: RecordInScenario, what: string): void => {
      if (record.zone !== scenario.host) {
        findings.push(`${where}: ${what} is not in the zone of the public host name`);
      }
      if (zoneGroups.length === 1 && record.resourceGroup !== zoneGroups[0]) {
        findings.push(`${where}: ${what} is not in the zone's resource group`);
      }
    };
    const one = (fqdn: string, type: string, what: string): RecordInScenario | undefined => {
      const found = at(fqdn, type);
      if (found.length !== 1) {
        findings.push(`${where}: ${String(found.length)} ${type} at ${fqdn} (${what}), not one`);
        return undefined;
      }
      const [record] = found;
      if (record !== undefined) inZone(record, what);
      return record;
    };

    const spf = one(domain, 'azurerm_dns_txt_record', 'SPF');
    if (spf !== undefined) {
      const variables = moduleVariables(tree, spf.located.source, scenario);
      const spfValues = staticValues(spf.located, variables).values.filter((value) =>
        /^v=spf1\b/i.test(value),
      );
      if (spfValues.length !== 1 || !SPF_VALUE.test(spfValues[0] ?? '')) {
        findings.push(
          `${where}: the TXT at ${domain} does not hold exactly one SPF value with include:spf.protection.outlook.com and -all`,
        );
      } else {
        addresses.spf.add(checkovAddress(tree, spf.located.source, spf.located.block));
      }
    }
    for (const [index, selector] of DKIM_SELECTORS.entries()) {
      const fqdn = `${selector.name}.${domain}`;
      const dkim = one(fqdn, 'azurerm_dns_cname_record', `DKIM ${String(index + 1)}`);
      if (dkim === undefined) continue;
      const target = tryString(dkim.located, 'record', scenario);
      if (target?.replace(/\.$/, '') !== selector.target) {
        findings.push(`${where}: the CNAME at ${fqdn} does not point at ${selector.target}`);
      } else {
        addresses[index === 0 ? 'dkim1' : 'dkim2'].add(
          checkovAddress(tree, dkim.located.source, dkim.located.block),
        );
      }
    }
    const dmarc = one(`_dmarc.${domain}`, 'azurerm_dns_txt_record', 'DMARC');
    if (dmarc !== undefined) {
      const variables = moduleVariables(tree, dmarc.located.source, scenario);
      const { values, unreadable } = staticValues(dmarc.located, variables);
      if (unreadable > 0 || values.length !== 1 || !DMARC_VALUE.test(values[0] ?? '')) {
        findings.push(
          `${where}: the TXT at _dmarc.${domain} does not hold exactly one DMARC value with p=quarantine or p=reject`,
        );
      } else {
        addresses.dmarc.add(checkovAddress(tree, dmarc.located.source, dmarc.located.block));
      }
    }
    if (at(`_dmarc.${domain}`, 'azurerm_dns_cname_record').length > 0) {
      findings.push(`${where}: a CNAME takes _dmarc.${domain}`);
    }
  }
  const single: Partial<Record<RecordKind, string>> = {};
  for (const kind of RECORD_KINDS) {
    const [only] = addresses[kind];
    if (only !== undefined && addresses[kind].size === 1) single[kind] = only;
  }
  return { addresses: single, findings: [...new Set(findings)] };
}

// ---------------------------------------------------------------------------------------
// The workloads' ACS_ENDPOINT and EMAIL_SENDER_ADDRESS (design D6).
// ---------------------------------------------------------------------------------------

/** `https://<ACS name>.<geography>.communication.azure.com`, an optional trailing slash. */
export function endpointPattern(acsName: string): RegExp {
  const escaped = acsName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^https://${escaped}\\.(?:[a-z]+\\.)?communication\\.azure\\.com/?$`);
}

/**
 * What the root's `module "containers"` sets the two email inputs to: per scenario, the ACS
 * resource's endpoint (`https://<its name>.[<geography>.]communication.azure.com`) and the
 * single sender's address (`<username>@<domain>`). Both are built in the root from locals
 * and variables, never from a `module.email` output: Checkov stops rendering a module's
 * outputs once the module reads another module's (see the vault URI in `infra/main.tf`), and
 * the edge policies read the containers module's outputs. Neither carries a credential.
 */
export function readEmailWiring(
  tree: InfraTree,
  inputs: { readonly endpoint: string; readonly address: string },
  emailValues: readonly EmailValues[],
): { readonly findings: readonly string[] } {
  const findings: string[] = [];
  const call = moduleCall(tree, CONTAINERS_SOURCE);
  if (call === undefined) return { findings: [`the root does not call ${CONTAINERS_SOURCE}`] };
  const argumentFor = (input: string) => {
    const found = attribute(call.body, input);
    if (found === undefined) {
      findings.push(`the root's module "containers" does not set ${input}`);
      return undefined;
    }
    if (/\bmodule\.email\b/.test(found.source)) {
      findings.push(
        `the root's ${input} reads a module.email output; build it from root locals (Checkov rendering)`,
      );
    }
    if (/access\s*key|accesskey|connection\s*string|endpoint=/i.test(found.source)) {
      findings.push(`the root's ${input} holds credential material`);
    }
    return found;
  };
  const endpoint = argumentFor(inputs.endpoint);
  const address = argumentFor(inputs.address);
  for (const { scenario, acsName, domain, username } of emailValues) {
    const where = describeScenario(scenario);
    const valueOf = (found: typeof endpoint, input: string): string | undefined => {
      if (found === undefined) return undefined;
      try {
        const value = evaluateInRoot(tree, found.expression, scenario);
        if (typeof value === 'string') return value;
        findings.push(`${where}: the root's ${input} is not a string`);
      } catch (error) {
        findings.push(`${where}: the root's ${input} cannot be evaluated: ${messageOf(error)}`);
      }
      return undefined;
    };
    const endpointValue = valueOf(endpoint, inputs.endpoint);
    if (endpointValue !== undefined) {
      const clean = ((): boolean => {
        try {
          const url = new URL(endpointValue);
          return url.username === '' && url.password === '' && url.search === '' && url.hash === '';
        } catch {
          return false;
        }
      })();
      if (acsName === undefined || !endpointPattern(acsName).test(endpointValue) || !clean) {
        findings.push(
          `${where}: ${inputs.endpoint} is not the ACS resource's endpoint ` +
            `(https://${acsName ?? '<ACS name>'}.<geography>.communication.azure.com)`,
        );
      }
    }
    const addressValue = valueOf(address, inputs.address);
    if (addressValue !== undefined) {
      const expected =
        username === undefined || domain === undefined ? undefined : `${username}@${domain}`;
      if (addressValue !== expected) {
        findings.push(
          `${where}: ${inputs.address} is not the single sender's address (<username>@<domain>)`,
        );
      }
    }
  }
  return { findings: [...new Set(findings)] };
}
