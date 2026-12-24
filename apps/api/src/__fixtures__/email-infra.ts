/**
 * The static readings of the email setup, shared by `apps/api/src/infra-email.test.ts`, the email
 * block of `apps/api/src/infra-workloads.test.ts` and the other IaC readings that import the tree
 * and scenario helpers below. First written for `046` task 7.3 (ACS); rewritten by `050` tasks 4.2
 * and 4.4 (design D6, D7, D9) for the SMTP relay: the email module keeps only the sending
 * domain's DNS records, and no workload or operator role reaches a Microsoft.Communication
 * resource. They answer what the pinned Checkov cannot: Checkov makes no connection across
 * modules, counts no resource, and does not render a value built from `data.*` or from an unset
 * root variable.
 *
 * The tree is evaluated per scenario (an environment's variables file, a sample public host
 * name, the `workload_secrets_ready` gate on or off) with `hcl-eval.ts`:
 *
 * - the root's variables: their literal defaults, the environment file's scalars, a sample
 *   `public_host_name` and a sentinel for each required, uncommitted variable (the operator
 *   group's object id is `OPERATOR_GROUP_SENTINEL`); `withVendorValues` adds D9's sample relay
 *   values (`email_spf_include`, `email_dkim_records`, `email_domain_verification_values`);
 * - `data.azurerm_resource_group.environment` is bound to a sentinel id and name;
 * - `module.identities.<output>` is bound to the identities module's outputs, evaluated with
 *   each workload identity bound to markers (`principal-id:<workload>`, ...), so an argument
 *   such as `module.identities.workload_identities["api"].principal_id` evaluates to
 *   `principal-id:api`;
 * - a child module's variables are the root's arguments of its `module` block, evaluated so,
 *   over the module's own defaults. An argument that cannot be evaluated (another module's
 *   output, a resource attribute) is left out, and whatever reads it fails with that reason.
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
  type HclBody,
  type HclMap,
  type HclModule,
  type HclValue,
} from './hcl-eval.js';

// ---------------------------------------------------------------------------------------
// What the design names.
// ---------------------------------------------------------------------------------------

/** What the grant reading calls the operator PIM group (`var.operator_group_object_id`). */
export const OPERATOR_GROUP = 'operator group';
/** The value the root's `operator_group_object_id` takes in every scenario. */
export const OPERATOR_GROUP_SENTINEL = 'operator-group-object-id-sentinel';
/** Two public host names, so a value hard-coded for one of them shows. */
export const SAMPLE_HOSTS: readonly string[] = ['tayzu.example.test', 'app.tayzu-sample.test'];

export const EMAIL_SOURCE = './modules/email';
export const EDGE_SOURCE = './modules/edge';
export const IDENTITIES_SOURCE = './modules/identities';
export const CONTAINERS_SOURCE = './modules/containers';

/** `050` D7 (`046` N25): the sending domain is `mail.<public host name>`, one sender `no-reply`. */
export const SENDING_LABEL = 'mail';
export const SENDER_USERNAME = 'no-reply';

/** `050` D9: the root variables of the relay vendor's DNS values. */
export const VENDOR_VARIABLES = {
  spfInclude: 'email_spf_include',
  dkimRecords: 'email_dkim_records',
  verificationValues: 'email_domain_verification_values',
} as const;

/** Sample vendor values for the readings (never real ones). */
export const SAMPLE_SPF_INCLUDE = 'spf.relay.example.test';
export const SAMPLE_DKIM_RECORDS: readonly {
  readonly selector: string;
  readonly type: 'CNAME' | 'TXT';
  readonly value: string;
}[] = [
  { selector: 'relay1', type: 'CNAME', value: 'relay1.dkim.relay.example.test' },
  { selector: 'relay2', type: 'TXT', value: 'v=DKIM1; k=rsa; p=probekey' },
];
export const SAMPLE_VERIFICATION_VALUES: readonly string[] = ['relay-verification=probe'];

/** RFC 7489: `v=DMARC1;` then the policy; `050` D7: `reject`. */
export const DMARC_REJECT = /^v=DMARC1;\s*p=reject\s*(?:;.*)?$/;

/** A name, type, action or scope that reaches Azure Communication Services. */
const COMMUNICATION = /Microsoft\.Communication|communication_service|\bacs(?:_|\b)|_acs\b/i;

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
  // `049` D3: the relay's values have no default and are in no variables file. The explicit "none"
  // of each collection; `withVendorValues` sets the vendor's sample values.
  smtp_host: 'relay.example.test',
  email_recipient_domain_allowlist: [],
  email_spf_include: 'spf-include-sentinel.example.test',
  email_dkim_records: new Map(),
  email_domain_verification_values: [],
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
          // `004` task 9.3: the worker of integrations and its alerts need both switches.
          github_app_enabled: gate,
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
// Shared helpers of the readings.
// ---------------------------------------------------------------------------------------

interface Located {
  readonly source: string;
  readonly module: HclModule;
  readonly block: HclBlock;
}

function describeScenario(scenario: Scenario): string {
  return `${scenario.environment}, host ${scenario.host}, gate ${scenario.gate ? 'on' : 'off'}`;
}

/** Every resource of the given types in the tree, with its module. */
function resourcesOfTypes(tree: InfraTree, types: readonly string[]): Located[] {
  return modulesOf(tree).flatMap(([source, module]) =>
    module.blocks
      .filter((block) => block.type === 'resource' && types.includes(block.labels[0] ?? ''))
      .map((block) => ({ source, module, block })),
  );
}

/** The source text of every attribute of a body and its nested blocks, `description` aside. */
function sourcesDeep(body: HclBody): string[] {
  return [
    ...body.attributes.filter(({ name }) => name !== 'description').map(({ source }) => source),
    ...body.blocks.flatMap((block) => sourcesDeep(block.body)),
  ];
}

/** The root's argument sources for the `var.<name>` references of a child module's text. */
function rootArgumentSources(tree: InfraTree, source: string, text: string): string[] {
  if (source === '') return [];
  const call = moduleCall(tree, source);
  if (call === undefined) return [];
  return [...text.matchAll(/\bvar\.([A-Za-z0-9_]+)/g)].flatMap(([, name]) => {
    const found = name === undefined ? undefined : attribute(call.body, name);
    return found === undefined ? [] : [found.source];
  });
}

/** One scenario with D9's sample vendor values set on the root's variables. */
export function withVendorValues(all: readonly Scenario[]): Scenario[] {
  return all.map((scenario) => ({
    ...scenario,
    variables: {
      ...scenario.variables,
      [VENDOR_VARIABLES.spfInclude]: SAMPLE_SPF_INCLUDE,
      [VENDOR_VARIABLES.dkimRecords]: map(
        SAMPLE_DKIM_RECORDS.map(({ selector, type, value }) => [
          selector,
          map([
            ['type', type],
            ['value', value],
          ]),
        ]),
      ),
      [VENDOR_VARIABLES.verificationValues]: [...SAMPLE_VERIFICATION_VALUES],
    },
  }));
}

// ---------------------------------------------------------------------------------------
// The DNS records (TAYZU_MAIL_001's what-a-YAML-check-cannot-see; `050` D7).
// ---------------------------------------------------------------------------------------

export const RECORD_KINDS = ['spf', 'dkim', 'dmarc'] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

export interface RecordsReading {
  /** Checkov's addresses of the records found right, per kind, without instance keys. */
  readonly addresses: Readonly<Record<RecordKind, readonly string[]>>;
  readonly findings: readonly string[];
}

interface RecordInstance {
  readonly located: Located;
  readonly type: string;
  readonly fqdn: string;
  readonly zone: string;
  readonly resourceGroup: string | undefined;
  readonly values: readonly string[];
  readonly unreadable: number;
}

const TXT = 'azurerm_dns_txt_record';
const CNAME = 'azurerm_dns_cname_record';

/** The zone a record names: a variable the root sets, or a zone of its own module. */
function recordZone(
  entry: Located,
  variables: Readonly<Record<string, HclValue>>,
  bindings: ReadonlyMap<string, HclValue>,
): string {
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
  const value = evaluate(zone.expression, { module: entry.module, variables, bindings });
  if (typeof value !== 'string') throw new Error('zone_name is not a string');
  return value;
}

/** A TXT record set's values: its `record` blocks and its `dynamic "record"` blocks. */
function txtValues(
  entry: Located,
  variables: Readonly<Record<string, HclValue>>,
  bindings: ReadonlyMap<string, HclValue>,
): { values: string[]; unreadable: number } {
  const values: string[] = [];
  let unreadable = 0;
  const push = (expr: Expr | undefined, scope: ReadonlyMap<string, HclValue>): void => {
    try {
      if (expr === undefined) throw new Error('no value');
      const value = evaluate(expr, { module: entry.module, variables, bindings: scope });
      if (typeof value !== 'string') throw new Error('not a string');
      values.push(value);
    } catch {
      unreadable += 1;
    }
  };
  for (const record of childBlocks(entry.block.body, 'record')) {
    push(attribute(record.body, 'value')?.expression, bindings);
  }
  for (const dynamic of childBlocks(entry.block.body, 'dynamic', 'record')) {
    const iterator = dotted(attribute(dynamic.body, 'iterator')?.expression) ?? 'record';
    const content = childBlocks(dynamic.body, 'content')[0];
    const forEach = attribute(dynamic.body, 'for_each');
    try {
      if (forEach === undefined || content === undefined) throw new Error('no for_each');
      const items = evaluate(forEach.expression, { module: entry.module, variables, bindings });
      const entries: [HclValue, HclValue][] = Array.isArray(items)
        ? items.map((item, index) => [index, item])
        : forEachInstances(items);
      for (const [key, value] of entries) {
        const scope = new Map(bindings);
        scope.set(
          iterator,
          map([
            ['key', key],
            ['value', value],
          ]),
        );
        push(attribute(content.body, 'value')?.expression, scope);
      }
    } catch {
      unreadable += 1;
    }
  }
  return { values, unreadable };
}

/** Every TXT and CNAME record instance of the tree in one scenario. */
function recordInstances(
  tree: InfraTree,
  scenario: Scenario,
  findings: string[],
): RecordInstance[] {
  const out: RecordInstance[] = [];
  for (const entry of resourcesOfTypes(tree, [TXT, CNAME])) {
    const variables = moduleVariables(tree, entry.source, scenario);
    let instances: ReadonlyMap<string, HclValue>[];
    try {
      instances = instancesOf(entry.block, entry.module, variables);
    } catch (error) {
      findings.push(
        `${describeScenario(scenario)}: ${located(entry.source, entry.block)}: cannot evaluate its instances: ${messageOf(error)}`,
      );
      continue;
    }
    for (const bindings of instances) {
      const text = (name: string): string | undefined => {
        const found = attribute(entry.block.body, name);
        if (found === undefined) return undefined;
        try {
          const value = evaluate(found.expression, { module: entry.module, variables, bindings });
          return typeof value === 'string' ? value : undefined;
        } catch {
          return undefined;
        }
      };
      const name = text('name');
      let zone: string;
      try {
        zone = recordZone(entry, variables, bindings);
      } catch {
        // A record whose zone cannot be evaluated is none of the domain's.
        continue;
      }
      if (name === undefined) continue;
      const type = entry.block.labels[0] ?? '';
      const read =
        type === TXT
          ? txtValues(entry, variables, bindings)
          : ((): { values: string[]; unreadable: number } => {
              const target = text('record');
              return target === undefined
                ? { values: [], unreadable: 1 }
                : { values: [target], unreadable: 0 };
            })();
      out.push({
        located: entry,
        type,
        fqdn: name === '@' ? zone : `${name}.${zone}`,
        zone,
        resourceGroup: text('resource_group_name'),
        values: read.values,
        unreadable: read.unreadable,
      });
    }
  }
  return out;
}

const LOCAL_EMAIL_DOMAIN: Expr = {
  kind: 'attr',
  target: { kind: 'ref', name: 'local' },
  name: 'email_domain_name',
};

/** The vendor's DKIM records of a scenario, from the root's `email_dkim_records`. */
function dkimRecordsOf(scenario: Scenario): { selector: string; type: string; value: string }[] {
  const records = scenario.variables[VENDOR_VARIABLES.dkimRecords];
  if (records === undefined || !isMap(records)) return [];
  return [...records].flatMap(([selector, record]) => {
    if (!isMap(record)) return [];
    const type = record.get('type');
    const value = record.get('value');
    return typeof type === 'string' && typeof value === 'string' ? [{ selector, type, value }] : [];
  });
}

/**
 * `050` D7: the records of the sending domain `mail.<public host name>` (the root's
 * `local.email_domain_name`) in the zone of the public host name and its resource group:
 *
 * - one TXT record set at the domain holding exactly the vendor's ownership values and one SPF
 *   value, `v=spf1 include:<email_spf_include> -all`, the `-all` a literal of the HCL;
 * - for each entry `<selector> = { type, value }` of `email_dkim_records`, exactly one record of
 *   that type at `<selector>._domainkey.<domain>` holding that value (a CNAME's trailing dot
 *   allowed), and no other record under `_domainkey.<domain>`; at least one;
 * - one TXT record set at `_dmarc.<domain>` whose only value is a literal with `p=reject`, and
 *   no CNAME there.
 */
export function readRecords(tree: InfraTree, all: readonly Scenario[]): RecordsReading {
  const findings: string[] = [];
  const zones = resourcesOfTypes(tree, ['azurerm_dns_zone']);
  const addresses: Record<RecordKind, Set<string>> = {
    spf: new Set(),
    dkim: new Set(),
    dmarc: new Set(),
  };
  const zoneArgument = (entry: Located, name: string, scenario: Scenario): string | undefined => {
    const found = attribute(entry.block.body, name);
    if (found === undefined) return undefined;
    try {
      const value = evaluate(found.expression, {
        module: entry.module,
        variables: moduleVariables(tree, entry.source, scenario),
      });
      return typeof value === 'string' ? value : undefined;
    } catch {
      return undefined;
    }
  };
  for (const scenario of all) {
    const where = describeScenario(scenario);
    const domain = `${SENDING_LABEL}.${scenario.host}`;
    try {
      const rootDomain = evaluateInRoot(tree, LOCAL_EMAIL_DOMAIN, scenario);
      if (rootDomain !== domain) {
        findings.push(
          `${where}: local.email_domain_name is not ${SENDING_LABEL}.<public host name>`,
        );
      }
    } catch (error) {
      findings.push(`${where}: local.email_domain_name cannot be evaluated: ${messageOf(error)}`);
    }
    const zoneGroups = zones
      .filter((zone) => zoneArgument(zone, 'name', scenario) === scenario.host)
      .map((zone) => zoneArgument(zone, 'resource_group_name', scenario));
    if (zoneGroups.length !== 1) {
      findings.push(
        `${where}: ${String(zoneGroups.length)} DNS zones of the public host name, not one`,
      );
    }
    const records = recordInstances(tree, scenario, findings);
    const at = (fqdn: string, type: string): RecordInstance[] =>
      records.filter((record) => record.fqdn === fqdn && record.type === type);
    const inZone = (record: RecordInstance, what: string): void => {
      if (record.zone !== scenario.host) {
        findings.push(`${where}: ${what} is not in the zone of the public host name`);
      }
      if (zoneGroups.length === 1 && record.resourceGroup !== zoneGroups[0]) {
        findings.push(`${where}: ${what} is not in the zone's resource group`);
      }
    };
    const one = (fqdn: string, type: string, what: string): RecordInstance | undefined => {
      const found = at(fqdn, type);
      if (found.length !== 1) {
        findings.push(`${where}: ${String(found.length)} ${type} at ${fqdn} (${what}), not one`);
        return undefined;
      }
      const [record] = found;
      if (record !== undefined) inZone(record, what);
      return record;
    };
    const address = (record: RecordInstance): string =>
      checkovAddress(tree, record.located.source, record.located.block);

    // SPF and the ownership values.
    const include = scenario.variables[VENDOR_VARIABLES.spfInclude];
    const ownership = scenario.variables[VENDOR_VARIABLES.verificationValues];
    const spf = one(domain, TXT, 'SPF');
    if (spf !== undefined) {
      const spfValues = spf.values.filter((value) => /^v=spf1\b/i.test(value));
      const others = spf.values.filter((value) => !/^v=spf1\b/i.test(value)).sort();
      const expectedOthers = (Array.isArray(ownership) ? ownership : [])
        .filter((value): value is string => typeof value === 'string')
        .sort();
      if (
        spf.unreadable > 0 ||
        spfValues.length !== 1 ||
        typeof include !== 'string' ||
        spfValues[0] !== `v=spf1 include:${include} -all`
      ) {
        findings.push(
          `${where}: the TXT at ${domain} does not hold exactly one SPF value, v=spf1 include:<${VENDOR_VARIABLES.spfInclude}> -all`,
        );
      } else if (!sourcesDeep(spf.located.block.body).some((text) => / -all"/.test(text))) {
        findings.push(`${where}: the SPF value's -all is not a literal of the HCL`);
      } else {
        addresses.spf.add(address(spf));
      }
      if (JSON.stringify(others) !== JSON.stringify(expectedOthers)) {
        findings.push(
          `${where}: the TXT at ${domain} does not hold exactly the ownership values of ${VENDOR_VARIABLES.verificationValues}`,
        );
      }
    }

    // DKIM.
    const dkim = dkimRecordsOf(scenario);
    if (dkim.length === 0) findings.push(`${where}: ${VENDOR_VARIABLES.dkimRecords} is empty`);
    const suffix = `._domainkey.${domain}`;
    const expectedNames = new Set(dkim.map(({ selector }) => `${selector}${suffix}`));
    if (dkim.length > 0 && !records.some((record) => record.fqdn.endsWith(suffix))) {
      findings.push(`${where}: no DKIM record under _domainkey.${domain}`);
    }
    for (const record of records.filter(({ fqdn }) => fqdn.endsWith(suffix))) {
      if (!expectedNames.has(record.fqdn)) {
        findings.push(
          `${where}: ${record.fqdn} is not a DKIM record of ${VENDOR_VARIABLES.dkimRecords}`,
        );
      }
    }
    for (const { selector, type, value } of dkim) {
      const fqdn = `${selector}${suffix}`;
      const resourceType = type === 'CNAME' ? CNAME : TXT;
      const record = one(fqdn, resourceType, `DKIM ${selector}`);
      if (record === undefined) continue;
      const values = record.values.map((found) =>
        resourceType === CNAME ? found.replace(/\.$/, '') : found,
      );
      if (record.unreadable > 0 || values.length !== 1 || values[0] !== value) {
        findings.push(`${where}: the ${type} at ${fqdn} does not hold the vendor's value`);
      } else {
        addresses.dkim.add(address(record));
      }
    }

    // DMARC.
    const dmarc = one(`_dmarc.${domain}`, TXT, 'DMARC');
    if (dmarc !== undefined) {
      const literal = childBlocks(dmarc.located.block.body, 'record').every((record) => {
        const value = attribute(record.body, 'value')?.expression;
        return (
          value?.kind === 'literal' ||
          (value?.kind === 'template' && value.parts.every((part) => part.kind === 'literal'))
        );
      });
      if (
        dmarc.unreadable > 0 ||
        dmarc.values.length !== 1 ||
        !DMARC_REJECT.test(dmarc.values[0] ?? '')
      ) {
        findings.push(
          `${where}: the TXT at _dmarc.${domain} does not hold exactly one DMARC value with p=reject`,
        );
      } else if (!literal || childBlocks(dmarc.located.block.body, 'dynamic').length > 0) {
        findings.push(`${where}: the DMARC value is not a literal of the HCL`);
      } else {
        addresses.dmarc.add(address(dmarc));
      }
    }
    if (at(`_dmarc.${domain}`, CNAME).length > 0) {
      findings.push(`${where}: a CNAME takes _dmarc.${domain}`);
    }
  }
  return {
    addresses: {
      spf: [...addresses.spf].sort(),
      dkim: [...addresses.dkim].sort(),
      dmarc: [...addresses.dmarc].sort(),
    },
    findings: [...new Set(findings)],
  };
}

// ---------------------------------------------------------------------------------------
// The workloads' EMAIL_SENDER_ADDRESS (design D6; `050` D7).
// ---------------------------------------------------------------------------------------

/**
 * What the root's `module "containers"` sets the sender-address input to: per scenario, the
 * single sender's address `no-reply@mail.<public host name>`, built in the root from locals and
 * variables, never from a `module.email` output (Checkov stops rendering a module's outputs
 * once the module reads another module's). It carries no credential.
 */
export function readEmailWiring(
  tree: InfraTree,
  input: string,
  all: readonly Scenario[],
): { readonly findings: readonly string[] } {
  const findings: string[] = [];
  const call = moduleCall(tree, CONTAINERS_SOURCE);
  if (call === undefined) return { findings: [`the root does not call ${CONTAINERS_SOURCE}`] };
  const found = attribute(call.body, input);
  if (found === undefined)
    return { findings: [`the root's module "containers" does not set ${input}`] };
  if (/\bmodule\.email\b/.test(found.source)) {
    findings.push(
      `the root's ${input} reads a module.email output; build it from root locals (Checkov rendering)`,
    );
  }
  if (/password|secret|access\s*key|connection\s*string/i.test(found.source)) {
    findings.push(`the root's ${input} holds credential material`);
  }
  for (const scenario of all) {
    const where = describeScenario(scenario);
    try {
      const value = evaluateInRoot(tree, found.expression, scenario);
      if (value !== `${SENDER_USERNAME}@${SENDING_LABEL}.${scenario.host}`) {
        findings.push(
          `${where}: ${input} is not the single sender's address (${SENDER_USERNAME}@${SENDING_LABEL}.<public host name>)`,
        );
      }
    } catch (error) {
      findings.push(`${where}: the root's ${input} cannot be evaluated: ${messageOf(error)}`);
    }
  }
  return { findings: [...new Set(findings)] };
}

// ---------------------------------------------------------------------------------------
// No workload or operator role reaches Azure Communication Services (`050` D6, D9; task 4.2).
// ---------------------------------------------------------------------------------------

export interface CommunicationGrantsReading {
  /** The workload identities and the operator group seen as a principal of an assignment. */
  readonly principals: readonly string[];
  readonly findings: readonly string[];
}

/**
 * Every `azurerm_role_definition` under the tree that names a Microsoft.Communication action,
 * scope or resource, and every `azurerm_role_assignment` that gives a workload identity or the
 * operator group a role or scope that names one (directly, through a role definition of its
 * module, or through the root's argument for a module variable), per scenario and instance.
 */
export function readCommunicationGrants(
  tree: InfraTree,
  all: readonly Scenario[],
): CommunicationGrantsReading {
  const findings: string[] = [];
  const principals = new Set<string>();
  const definitions = resourcesOfTypes(tree, ['azurerm_role_definition']);
  const communicationDefinitions = new Set<string>();
  for (const entry of definitions) {
    const sources = sourcesDeep(entry.block.body);
    const reached = [
      ...sources,
      ...sources.flatMap((text) => rootArgumentSources(tree, entry.source, text)),
    ];
    if (reached.some((text) => COMMUNICATION.test(text))) {
      communicationDefinitions.add(`${entry.source} ${entry.block.labels[1] ?? ''}`);
      findings.push(
        `${located(entry.source, entry.block)}: a role definition names Microsoft.Communication`,
      );
    }
  }
  const identities = tree.children.get(IDENTITIES_SOURCE);
  for (const entry of resourcesOfTypes(tree, ['azurerm_role_assignment'])) {
    const sources = sourcesDeep(entry.block.body);
    const reached = [
      ...sources,
      ...sources.flatMap((text) => rootArgumentSources(tree, entry.source, text)),
    ];
    const viaDefinition = [
      ...sources.join('\n').matchAll(/\bazurerm_role_definition\.([A-Za-z0-9_-]+)/g),
    ].some(([, name]) => communicationDefinitions.has(`${entry.source} ${name ?? ''}`));
    const named = viaDefinition || reached.some((text) => COMMUNICATION.test(text));
    const extra =
      entry.source === IDENTITIES_SOURCE
        ? identityBindings(identities)
        : new Map<string, HclValue>();
    for (const scenario of all) {
      const variables = moduleVariables(tree, entry.source, scenario);
      let instances: ReadonlyMap<string, HclValue>[];
      try {
        instances = instancesOf(entry.block, entry.module, variables);
      } catch {
        continue;
      }
      for (const instance of instances) {
        const bindings = new Map([...extra, ...instance]);
        const value = (name: string): HclValue | undefined => {
          const found = attribute(entry.block.body, name);
          if (found === undefined) return undefined;
          try {
            return evaluate(found.expression, { module: entry.module, variables, bindings });
          } catch {
            return undefined;
          }
        };
        const principal = value('principal_id');
        const who =
          workloadOfPrincipal(principal ?? null) ??
          (principal === OPERATOR_GROUP_SENTINEL ? OPERATOR_GROUP : undefined);
        if (who === undefined) continue;
        principals.add(who);
        const scope = value('scope');
        if (named || (typeof scope === 'string' && COMMUNICATION.test(scope))) {
          findings.push(
            `${describeScenario(scenario)}: ${located(entry.source, entry.block)} gives ${who} a Microsoft.Communication role or scope`,
          );
        }
      }
    }
  }
  return { principals: [...principals].sort(), findings: [...new Set(findings)] };
}
