/** The types of node of a workflow and their options (006 design D2, D5, D6, D9; 055 design). */
import { parsePropertyIdentifier } from '@tayzu/catalog/pipeline';

import {
  type ExecuteWorkflowConfig,
  readExecuteWorkflow,
  readRunConcludedTrigger,
  readWorkflowTrigger,
  type RunConcludedTriggerConfig,
  type WorkflowTriggerConfig,
} from './composition.js';
import { isTooFrequent, nextTime, parseCron } from './cron.js';
import { type InputConfig, MAX_WAIT_MINUTES, readInputNode } from './input-node.js';
import { expressionsOfInputs, readUserInputs, type UserInputs } from './inputs.js';
import { type Look, readLook, readOwnBlueprint } from './contexts.js';
import { type People, readPeople } from './people.js';
import { type Policy, readPolicy } from './policy.js';
import {
  childPath,
  IDENTIFIER_PATTERN,
  mapNamed,
  readBoolean,
  readChoice,
  readInteger,
  readList,
  readMatch,
  readObject,
  readStructure,
  readText,
  readTitle,
  refuse,
} from './read.js';
import type { ExpressionAt, Template } from './template.js';
import {
  readExpression,
  readTemplate,
  readTemplateValue,
  templatesIn,
  expressionsIn,
  type TemplateValue,
} from './values.js';

export type * from './composition.js';
export type * from './input-node.js';
export { readEntityIdentifier } from './people.js';
export { IDENTIFIER_PATTERN } from './read.js';

export const TRIGGER_TYPES = [
  'SELF_SERVE_TRIGGER',
  'EVENT_TRIGGER',
  'SCHEDULE_TRIGGER',
  'WORKFLOW_TRIGGER',
  'WORKFLOW_RUN_CONCLUDED_TRIGGER',
] as const;
/** The end of a timer, as Port names it (060 design D3). Only who asks for it gets it. */
export const TIMER_EVENT = 'TIMER_PROPERTY_EXPIRED';
export const ENTITY_EVENTS = [
  'ENTITY_CREATED',
  'ENTITY_UPDATED',
  'ENTITY_DELETED',
  'ANY_ENTITY_CHANGE',
  TIMER_EVENT,
] as const;
/**
 * The results of the rules of the scorecards, as Port names them (013 design D1). It is not a blueprint:
 * only this trigger knows it.
 */
export const RULE_RESULT = '_rule_result';
const RULE_RESULT_EVENTS: readonly string[] = ['ENTITY_UPDATED', 'ANY_ENTITY_CHANGE', TIMER_EVENT];
/** The dates of a rule with a deadline (057 design D3). */
const RULE_RESULT_DATES = ['reminder_date', 'due_date'] as const;
export const WEBHOOK_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

const ON_FAILURE = ['terminate', 'continue'] as const;
const ON_TIMEOUT = ['fail', 'continue'] as const;

const DEFAULT_WAIT_MINUTES = 24 * 60;
const MAX_HEADERS = 50;
const MAX_LINKS = 3;

/** A written host, and nothing of a template before what follows it. */
const ADDRESS = /^https:\/\/([A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::443)?(?=[/?]|$)/;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** The headers of the connection, of the signature and of the trace. */
const REFUSED_HEADER =
  /^(?:host|content-length|transfer-encoding|connection|keep-alive|te|trailer|upgrade|expect|traceparent|tracestate|proxy-.*|webhook-.*)$/i;

type OnFailure = (typeof ON_FAILURE)[number];

export interface Permissions extends People {
  /** It takes away from what the lists give (055 design D5). */
  readonly policy?: Policy;
}

export interface SelfServeTriggerConfig extends Look {
  readonly type: 'SELF_SERVE_TRIGGER';
  readonly published: boolean;
  readonly userInputs?: UserInputs;
  /** With none, only administrators. */
  readonly permissions: Permissions;
}

export interface EventTriggerConfig {
  readonly type: 'EVENT_TRIGGER';
  readonly published: boolean;
  readonly event: {
    readonly type: (typeof ENTITY_EVENTS)[number];
    readonly blueprintIdentifier: string;
    /** Only of a timer. Without it, any timer of the blueprint. */
    readonly propertyIdentifier?: string;
  };
  readonly condition?: {
    readonly combinator: 'and' | 'or';
    readonly expressions: readonly ExpressionAt[];
  };
}

export interface ScheduleTriggerConfig {
  readonly type: 'SCHEDULE_TRIGGER';
  readonly published: boolean;
  readonly cron: string;
}

export interface Outlet {
  readonly identifier: string;
  readonly title?: string;
  readonly expression: ExpressionAt;
}

export interface ConditionConfig {
  readonly type: 'CONDITION';
  readonly outlets: readonly Outlet[];
}

export interface WebhookConfig {
  readonly type: 'WEBHOOK';
  readonly url: Template;
  /** As it is written in `url`. The host after the templates must be this one. */
  readonly host: string;
  readonly method: (typeof WEBHOOK_METHODS)[number];
  readonly headers: Readonly<Record<string, Template>>;
  readonly body?: TemplateValue;
  readonly synchronized: boolean;
  readonly onFailure: OnFailure;
  readonly onTimeout: (typeof ON_TIMEOUT)[number];
  /** How long it waits for the report. Only when it is not synchronized. */
  readonly timeoutMinutes?: number;
  /** For the page of the run (007 design D4). They have no secret and no token. */
  readonly links: readonly Template[];
  /** The step says what it does, in lines of its own. */
  readonly verbose: boolean;
}

export interface UpsertEntityConfig {
  readonly type: 'UPSERT_ENTITY';
  readonly blueprintIdentifier: string;
  readonly mapping: {
    readonly identifier?: Template;
    readonly title?: Template;
    readonly icon?: Template;
    readonly team?: Template;
    readonly properties: Readonly<Record<string, TemplateValue>>;
    readonly relations: Readonly<Record<string, TemplateValue>>;
  };
  readonly onFailure: OnFailure;
}

export type NodeConfig =
  | SelfServeTriggerConfig
  | EventTriggerConfig
  | ScheduleTriggerConfig
  | WorkflowTriggerConfig
  | RunConcludedTriggerConfig
  | ConditionConfig
  | WebhookConfig
  | UpsertEntityConfig
  | InputConfig
  | ExecuteWorkflowConfig;

export type NodeType = NodeConfig['type'];

export interface WorkflowNode<Config extends NodeConfig = NodeConfig> {
  readonly identifier: string;
  readonly title?: string;
  readonly config: Config;
  /** The output, in place of what the node gave. */
  readonly variables?: Readonly<Record<string, TemplateValue>>;
}

const NO_SECRETS = { secrets: false };
const WITH_SECRETS = { secrets: true };

function readPermissions(
  value: unknown,
  path: string,
  inputs: UserInputs | undefined,
): Permissions {
  const { policy, ...lists } = readObject(value ?? {}, path);
  const people = readPeople(lists, path);
  if (policy === undefined) return people;
  const at = `${path}/policy`;
  if (people.roles.length + people.users.length + people.teams.length === 0) {
    refuse(at, 'Only takes away from what roles, users or teams give, and there are none');
  }
  return { ...people, policy: readPolicy(policy, at, inputs) };
}

function readSelfServeTrigger(value: unknown, path: string): SelfServeTriggerConfig {
  const { published, userInputs, permissions, ...look } = readStructure(value, path, [
    'type',
    'published',
    'userInputs',
    'permissions',
    'contexts',
    'variant',
    'actionCardButtonText',
    'executeActionButtonText',
  ]);
  const inputs =
    userInputs === undefined
      ? undefined
      : readUserInputs(userInputs, `${path}/userInputs`, { isLive: true });
  return {
    type: 'SELF_SERVE_TRIGGER',
    published: readBoolean(published, `${path}/published`, true),
    ...(inputs !== undefined && { userInputs: inputs }),
    permissions: readPermissions(permissions, `${path}/permissions`, inputs),
    ...readLook(look, path, inputs),
  };
}

function readEventTrigger(value: unknown, path: string): EventTriggerConfig {
  const { published, event, condition } = readStructure(value, path, [
    'type',
    'published',
    'event',
    'condition',
  ]);
  const { type, blueprintIdentifier, propertyIdentifier } = readStructure(event, `${path}/event`, [
    'type',
    'blueprintIdentifier',
    'propertyIdentifier',
  ]);
  const eventType = readChoice(type, `${path}/event/type`, ENTITY_EVENTS);
  const isAboutRules = blueprintIdentifier === RULE_RESULT;
  if (isAboutRules && !RULE_RESULT_EVENTS.includes(eventType)) {
    refuse(
      `${path}/event/type`,
      `The result of a rule only changes: use ENTITY_UPDATED or ${TIMER_EVENT}`,
    );
  }
  if (propertyIdentifier !== undefined && eventType !== TIMER_EVENT) {
    refuse(`${path}/event/propertyIdentifier`, `Only for ${TIMER_EVENT}`);
  }
  return {
    type: 'EVENT_TRIGGER',
    published: readBoolean(published, `${path}/published`, true),
    event: {
      type: eventType,
      blueprintIdentifier: isAboutRules
        ? RULE_RESULT
        : readOwnBlueprint(blueprintIdentifier, `${path}/event/blueprintIdentifier`),
      ...(propertyIdentifier !== undefined && {
        propertyIdentifier: isAboutRules
          ? readChoice(propertyIdentifier, `${path}/event/propertyIdentifier`, RULE_RESULT_DATES)
          : parsePropertyIdentifier(propertyIdentifier, `${path}/event/propertyIdentifier`),
      }),
    },
    ...(condition !== undefined && {
      condition: readEventCondition(condition, `${path}/condition`),
    }),
  };
}

function readEventCondition(
  value: unknown,
  path: string,
): NonNullable<EventTriggerConfig['condition']> {
  const { type, expressions, combinator } = readStructure(value, path, [
    'type',
    'expressions',
    'combinator',
  ]);
  readChoice(type, `${path}/type`, ['JQ']);
  return {
    combinator: readChoice(combinator, `${path}/combinator`, ['and', 'or'], 'and'),
    expressions: readList(expressions, `${path}/expressions`).map((expression, index) =>
      readExpression(expression, `${path}/expressions/${String(index)}`),
    ),
  };
}

function readScheduleTrigger(value: unknown, path: string): ScheduleTriggerConfig {
  const { published, cron } = readStructure(value, path, ['type', 'published', 'cron']);
  const at = `${path}/cron`;
  const text = readText(cron, at);
  const parsed = parseCron(text);
  if (parsed === undefined) refuse(at, 'Must have the five fields of cron, with numbers');
  if (isTooFrequent(parsed)) refuse(at, 'Must leave at least 5 minutes between two times');
  if (nextTime(parsed, new Date()) === undefined) refuse(at, 'Never happens');
  return {
    type: 'SCHEDULE_TRIGGER',
    published: readBoolean(published, `${path}/published`, true),
    cron: text,
  };
}

function readCondition(value: unknown, path: string): ConditionConfig {
  const { outlets } = readStructure(value, path, ['type', 'outlets']);
  const at = `${path}/outlets`;
  const list = readList(outlets, at);
  if (list.length === 0) refuse(at, 'Must have at least one outlet');
  const seen = new Set<string>();
  return {
    type: 'CONDITION',
    outlets: list.map((item, index) => {
      const place = childPath(at, index);
      const outlet = readStructure(item, place, ['identifier', 'title', 'expression']);
      const identifier = readMatch(outlet.identifier, `${place}/identifier`, IDENTIFIER_PATTERN);
      if (seen.has(identifier)) refuse(`${place}/identifier`, 'Is already the name of an outlet');
      seen.add(identifier);
      return {
        identifier,
        ...(outlet.title !== undefined && { title: readTitle(outlet.title, `${place}/title`) }),
        expression: readExpression(outlet.expression, `${place}/expression`),
      };
    }),
  };
}

/** The host of an address, as it is written in it. */
export const writtenHost = (address: string): string | undefined => ADDRESS.exec(address)?.[1];

function readAddress(value: unknown, path: string): { url: Template; host: string } {
  const url = readTemplate(value, path, WITH_SECRETS);
  const [first] = url.parts;
  const written = first?.type === 'text' ? first.text : '';
  const [address, host] = ADDRESS.exec(written) ?? [];
  // A template right after the host would make it longer.
  if (host === undefined || (address === written && url.parts.length > 1)) {
    refuse(path, 'Must start with https:// and a written host, with port 443 and no user');
  }
  if (url.parts.some((part) => part.type === 'text' && part.text.includes('#'))) {
    refuse(path, 'Must have no fragment');
  }
  return { url, host };
}

function readHeaders(value: unknown, path: string): Readonly<Record<string, Template>> {
  const seen = new Set<string>();
  const headers = mapNamed(value ?? {}, path, (text, at, name) => {
    if (!HEADER_NAME.test(name)) refuse(at, 'Is not a valid name of a header');
    if (REFUSED_HEADER.test(name)) refuse(at, 'Is a header that the platform writes');
    if (seen.has(name.toLowerCase())) refuse(at, 'Is already there with other capital letters');
    seen.add(name.toLowerCase());
    const template = readTemplate(text, at, WITH_SECRETS);
    if (template.parts.some((part) => part.type === 'text' && /[\r\n]/.test(part.text))) {
      refuse(at, 'Must be one line');
    }
    return template;
  });
  if (seen.size > MAX_HEADERS) refuse(path, `Must have at most ${String(MAX_HEADERS)} headers`);
  return headers;
}

function readWait(value: unknown, path: string, synchronized: boolean): number | undefined {
  if (synchronized) {
    if (value !== undefined) refuse(path, 'Is only for a webhook that is not synchronized');
    return undefined;
  }
  return readInteger(value, path, {
    from: 1,
    to: MAX_WAIT_MINUTES,
    byDefault: DEFAULT_WAIT_MINUTES,
  });
}

function readLinks(value: unknown, path: string): readonly Template[] {
  const items = readList(value ?? [], path);
  if (items.length > MAX_LINKS) refuse(path, `Must have at most ${String(MAX_LINKS)} links`);
  return items.map((item, index) => {
    const at = childPath(path, index);
    const template = readTemplate(item, at, NO_SECRETS);
    // Who sees the run could report with it.
    if (expressionsIn({ type: 'template', template }).some((code) => /callbackToken/.test(code))) {
      refuse(at, 'Cannot have the token of the callback');
    }
    return template;
  });
}

function readWebhook(value: unknown, path: string): WebhookConfig {
  const config = readStructure(value, path, [
    'type',
    'url',
    'method',
    'headers',
    'body',
    'synchronized',
    'onFailure',
    'onTimeout',
    'timeoutMinutes',
    'links',
    'verbose',
  ]);
  const synchronized = readBoolean(config.synchronized, `${path}/synchronized`, true);
  const method = readChoice(config.method, `${path}/method`, WEBHOOK_METHODS, 'POST');
  if (method === 'GET' && config.body !== undefined) refuse(`${path}/body`, 'GET has no body');
  const timeoutMinutes = readWait(config.timeoutMinutes, `${path}/timeoutMinutes`, synchronized);
  return {
    type: 'WEBHOOK',
    ...readAddress(config.url, `${path}/url`),
    method,
    headers: readHeaders(config.headers, `${path}/headers`),
    ...(config.body !== undefined && {
      body: readTemplateValue(config.body, `${path}/body`, WITH_SECRETS),
    }),
    synchronized,
    onFailure: readChoice(config.onFailure, `${path}/onFailure`, ON_FAILURE, 'terminate'),
    onTimeout: readChoice(config.onTimeout, `${path}/onTimeout`, ON_TIMEOUT, 'fail'),
    ...(timeoutMinutes !== undefined && { timeoutMinutes }),
    links: readLinks(config.links, `${path}/links`),
    verbose: readBoolean(config.verbose, `${path}/verbose`, false),
  };
}

/** The values of properties or relations. `refused` is a name that would give access. */
function readValues(
  value: unknown,
  path: string,
  refused: string,
): Readonly<Record<string, TemplateValue>> {
  return mapNamed(value ?? {}, path, (item, at, name) => {
    parsePropertyIdentifier(name, at);
    if (name === refused) refuse(at, 'Cannot be written by a workflow');
    return readTemplateValue(item, at, NO_SECRETS);
  });
}

function readUpsertEntity(value: unknown, path: string): UpsertEntityConfig {
  const config = readStructure(value, path, [
    'type',
    'blueprintIdentifier',
    'mapping',
    'onFailure',
  ]);
  const at = `${path}/mapping`;
  const mapping = readStructure(config.mapping, at, [
    'identifier',
    'title',
    'icon',
    'team',
    'properties',
    'relations',
  ]);
  const read = (key: 'identifier' | 'title' | 'icon' | 'team') =>
    mapping[key] === undefined
      ? {}
      : { [key]: readTemplate(mapping[key], `${at}/${key}`, NO_SECRETS) };
  return {
    type: 'UPSERT_ENTITY',
    blueprintIdentifier: readOwnBlueprint(
      config.blueprintIdentifier,
      `${path}/blueprintIdentifier`,
    ),
    mapping: {
      ...read('identifier'),
      ...read('title'),
      ...read('icon'),
      ...read('team'),
      properties: readValues(mapping.properties, `${at}/properties`, 'locked'),
      relations: readValues(mapping.relations, `${at}/relations`, 'ownerTeam'),
    },
    onFailure: readChoice(config.onFailure, `${path}/onFailure`, ON_FAILURE, 'terminate'),
  };
}

const READERS: { readonly [Type in NodeType]: (value: unknown, path: string) => NodeConfig } = {
  SELF_SERVE_TRIGGER: readSelfServeTrigger,
  EVENT_TRIGGER: readEventTrigger,
  SCHEDULE_TRIGGER: readScheduleTrigger,
  CONDITION: readCondition,
  WEBHOOK: readWebhook,
  UPSERT_ENTITY: readUpsertEntity,
  INPUT: readInputNode,
  EXECUTE_WORKFLOW: readExecuteWorkflow,
  WORKFLOW_TRIGGER: readWorkflowTrigger,
  WORKFLOW_RUN_CONCLUDED_TRIGGER: readRunConcludedTrigger,
};

/** The types with an output that `variables` can shape. */
const SHAPED: readonly NodeType[] = ['WEBHOOK', 'UPSERT_ENTITY', 'EXECUTE_WORKFLOW'];

export function isTrigger(config: NodeConfig): boolean {
  return (TRIGGER_TYPES as readonly NodeType[]).includes(config.type);
}

export function readNode(value: unknown, path: string): WorkflowNode {
  const node = readStructure(value, path, ['identifier', 'title', 'config', 'variables']);
  const identifier = readMatch(node.identifier, `${path}/identifier`, IDENTIFIER_PATTERN);
  // `.outputs.trigger` is the trigger that fired, whatever its name.
  if (identifier === 'trigger')
    refuse(`${path}/identifier`, 'Is the name of the trigger that fired');

  const at = `${path}/config`;
  // The keys of a configuration depend on its type, so its reader checks them.
  const type = (readObject(node.config, at) as { readonly type?: unknown }).type;
  if (type === undefined) refuse(`${at}/type`, 'Must be a type of node');
  if (typeof type !== 'string' || !Object.hasOwn(READERS, type)) {
    refuse(`${at}/type`, 'Is not supported');
  }
  const config = READERS[type as NodeType](node.config, at);
  if (node.variables !== undefined && !SHAPED.includes(config.type)) {
    refuse(`${path}/variables`, 'Is not supported in a node of this type');
  }
  return {
    identifier,
    ...(node.title !== undefined && { title: readTitle(node.title, `${path}/title`) }),
    config,
    ...(node.variables !== undefined && {
      variables: mapNamed(node.variables, `${path}/variables`, (item, place) =>
        readTemplateValue(item, place, NO_SECRETS),
      ),
    }),
  };
}

/** Every template of a node, but the output that a trigger gives at the end of the run. */
export function templatesOf({ config, variables = {} }: WorkflowNode): readonly Template[] {
  const shaped = Object.values(variables).flatMap(templatesIn);
  switch (config.type) {
    case 'WEBHOOK': {
      const body = config.body === undefined ? [] : templatesIn(config.body);
      return [config.url, ...Object.values(config.headers), ...body, ...config.links, ...shaped];
    }
    case 'UPSERT_ENTITY': {
      const { identifier, title, icon, team, properties, relations } = config.mapping;
      return [
        ...[identifier, title, icon, team].filter((template) => template !== undefined),
        ...[...Object.values(properties), ...Object.values(relations)].flatMap(templatesIn),
        ...shaped,
      ];
    }
    case 'INPUT':
      return [config.description];
    case 'EXECUTE_WORKFLOW':
      return [...Object.values(config.input).flatMap(templatesIn), ...shaped];
    default:
      return [];
  }
}

/** What a trigger gives to the run that called it, once every node ended. */
export function finalExpressionsOf({ config }: WorkflowNode): readonly ExpressionAt[] {
  if (config.type !== 'WORKFLOW_TRIGGER') return [];
  return expressionsInTemplates(Object.values(config.output).flatMap(templatesIn));
}

function expressionsInTemplates(templates: readonly Template[]): readonly ExpressionAt[] {
  return templates.flatMap(({ path, parts }) =>
    parts.flatMap((part) => (part.type === 'expression' ? [{ path, code: part.code }] : [])),
  );
}

/** Every jq of a node, those of its templates included. */
export function expressionsOfNode(node: WorkflowNode): readonly ExpressionAt[] {
  const { config } = node;
  if (config.type === 'EVENT_TRIGGER') return config.condition?.expressions ?? [];
  if (config.type === 'CONDITION') return config.outlets.map(({ expression }) => expression);
  if (config.type === 'SELF_SERVE_TRIGGER' || config.type === 'WORKFLOW_TRIGGER') {
    return expressionsOfInputs(config.userInputs);
  }
  return expressionsInTemplates(templatesOf(node));
}
