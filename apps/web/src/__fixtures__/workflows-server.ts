/**
 * The fake API of `catalog-app.tsx` with workflows, their runs and their secrets, for the tests of
 * 006 tasks 11.1 to 11.5 (design D12 and D14), of 055 tasks 7.3 and 7.4 (design D8), of 007 tasks
 * 7.2 to 7.4 (design D3 and D9) and of 010 tasks 5.1 to 6.4 (design D1, D4 to D7 and D9).
 *
 * Every answer goes through the contract, so it cannot drift. It answers as the API does: to write a
 * workflow or a secret needs a verification, and a member gets no `management` and no definition. No
 * worker runs: a test moves a run with `setRun`, and what waits for the caller with `setWaiting`.
 */
import { workflowsContract, type WorkflowsContractClient } from '@tayzu/workflows/contract';

import { blueprintFixture, createCatalogServer, entityFixture } from './catalog-app.js';
import { SERVER_TEXT } from './customization-server.js';
import { MIA, VALID_CODE } from './teams-server.js';

type Json = Readonly<Record<string, unknown>>;
type Workflows = WorkflowsContractClient['workflows'];
type Secrets = Awaited<ReturnType<WorkflowsContractClient['workflowSecrets']['list']>>;

type Summary = Awaited<ReturnType<Workflows['list']>>['items'][number];
export type TriggerFixture = Summary['triggers'][number];
export type InputFixture = TriggerFixture['inputs'][number];
export type FormAnswer = Awaited<ReturnType<Workflows['getForm']>>;
export type FormFieldFixture = FormAnswer['fields'][number];
export type RunFixture = Awaited<ReturnType<Workflows['getRun']>>;
export type NodeFixture = RunFixture['nodes'][number];
export type LogLineFixture = Awaited<ReturnType<Workflows['listRunLogs']>>['items'][number];
export type EntityRunFixture = Awaited<ReturnType<Workflows['listEntityRuns']>>['items'][number];
export type WaitingFixture = Awaited<
  ReturnType<WorkflowsContractClient['workflowInputs']['list']>
>['items'][number];

export interface WorkflowFixture extends Omit<Summary, 'management'> {
  readonly triggerTypes: NonNullable<Summary['management']>['triggerTypes'];
  /** The blueprints of its `UPSERT_ENTITY` nodes. Without it, none. */
  readonly writesTo?: readonly string[];
  readonly version: number;
  readonly lastProblem: unknown;
  readonly skippedEvents: number;
  readonly definition: Record<string, unknown>;
  /** Every manual trigger, published or not. Without it, they are `triggers`. */
  readonly forms?: readonly TriggerFixture[];
}

interface Failure {
  readonly status: number;
  readonly code: string;
  readonly data?: unknown;
}

export interface WorkflowCall {
  /** `METHOD /path`. */
  readonly call: string;
  readonly search: URLSearchParams;
  readonly body: Json | undefined;
  /** When it was sent, in milliseconds. */
  readonly at: number;
}

export const TIME = '2026-11-01T10:00:00.000Z';
export const DEADLINE = '2026-11-08T10:00:00.000Z';

export const LIST_PATH = '/workflows';
export const WORKFLOW_PATH = '/workflows/deploy';
export const NEW_PATH = '/new-workflow';
export const RUN_PATH = '/workflow-runs/run-1';
/** Where a launch goes. */
export const NEW_RUN_PATH = '/workflow-runs/run-new-1';
export const SECRETS_PATH = '/settings/workflow-secrets';

export const ROUTES = {
  list: 'GET /v1/workflows',
  create: 'POST /v1/workflows',
  get: 'GET /v1/workflows/deploy',
  update: 'PUT /v1/workflows/deploy',
  delete: 'DELETE /v1/workflows/deploy',
  run: 'POST /v1/workflows/deploy/runs',
  getForm: 'POST /v1/workflows/deploy/triggers/form/form',
  searchServices: 'POST /v1/blueprints/service/entities/search',
  listServices: 'GET /v1/blueprints/service/entities',
  listRuns: 'GET /v1/workflow-runs',
  getRun: 'GET /v1/workflow-runs/run-1',
  cancelRun: 'POST /v1/workflow-runs/run-1/cancellation',
  retryRun: 'POST /v1/workflow-runs/run-1/attempts',
  listLogs: 'GET /v1/workflow-runs/run-1/logs',
  entityRuns: 'GET /v1/blueprints/service/entities/checkout/workflow-runs',
  listInputs: 'GET /v1/workflow-inputs',
  respond: 'POST /v1/workflow-inputs/input-1/responses',
  listSecrets: 'GET /v1/workflow-secrets',
  rotateKey: 'POST /v1/workflow-signing-key',
} as const;

export const secretRoute = (method: 'PUT' | 'DELETE', name: string): string =>
  `${method} /v1/workflow-secrets/${name}`;

/** What the fake API answers for a new signing key. */
export const NEW_KEY = 'the-new-key-of-the-tests';

export const DEFINITION = {
  identifier: 'deploy',
  title: 'Deploy a service',
  nodes: [
    { identifier: 'form', config: { type: 'SELF_SERVE_TRIGGER', published: true } },
    { identifier: 'notify', config: { type: 'WEBHOOK', url: 'https://hooks.example.com/' } },
  ],
  connections: [{ sourceIdentifier: 'form', targetIdentifier: 'notify' }],
};

/** An input that is a text, unless `change` says something else. */
export function inputFixture(
  identifier: string,
  title: string,
  change: Partial<InputFixture> = {},
): InputFixture {
  return {
    identifier,
    description: null,
    required: false,
    reference: null,
    sort: null,
    ...change,
    definition: { type: 'string', title: { en: title }, ...change.definition },
  };
}

export function triggerFixture(change: Partial<TriggerFixture> = {}): TriggerFixture {
  return {
    identifier: 'form',
    title: null,
    inputs: [],
    isLive: false,
    steps: null,
    offers: [],
    isListed: true,
    variant: 'default',
    openText: null,
    launchText: null,
    ...change,
  };
}

/** A field that can be written, unless `change` says something else. */
export function formFieldFixture(
  identifier: string,
  change: Partial<FormFieldFixture> = {},
): FormFieldFixture {
  return {
    identifier,
    visible: true,
    disabled: false,
    readOnly: false,
    list: null,
    filter: null,
    failed: false,
    failedOptions: null,
    ...change,
  };
}

export function workflowFixture(change: Partial<WorkflowFixture> = {}): WorkflowFixture {
  return {
    identifier: 'deploy',
    title: 'Deploy a service',
    description: 'Deploys and records it.',
    icon: null,
    triggers: [triggerFixture()],
    triggerTypes: ['manual'],
    version: 3,
    lastProblem: null,
    skippedEvents: 0,
    definition: DEFINITION,
    ...change,
  };
}

export function nodeFixture(change: Partial<NodeFixture> = {}): NodeFixture {
  return {
    node: 'notify',
    title: 'Notify',
    type: 'WEBHOOK',
    attempt: 1,
    state: 'succeeded',
    output: {},
    outlet: null,
    request: null,
    reason: null,
    deadline: null,
    startedAt: TIME,
    finishedAt: TIME,
    asks: null,
    responses: [],
    calledRun: null,
    links: [],
    entity: null,
    ...change,
  };
}

/** A line that the receiver of `notify` sent in its first try. */
export function logLineFixture(change: Partial<LogLineFixture> = {}): LogLineFixture {
  return {
    node: 'notify',
    attempt: 1,
    at: TIME,
    level: 'INFO',
    source: 'receiver',
    message: 'Cloning the template',
    ...change,
  };
}

/** A step that waits for the caller: a text to fill in, _Approve_ and _Reject_. */
export function waitingFixture(change: Partial<WaitingFixture> = {}): WaitingFixture {
  return {
    id: 'input-1',
    workflow: 'deploy',
    workflowTitle: 'Deploy a service',
    node: 'approval',
    title: 'Approve the deploy',
    description: 'It goes to production.',
    inputs: [inputFixture('note', 'Note')],
    buttons: [
      { identifier: 'approve', label: 'Approve', variant: 'primary' },
      { identifier: 'reject', label: 'Reject', variant: 'danger' },
    ],
    launchedBy: { type: 'user', id: 'u_2', name: 'Ana Alba' },
    unknownCause: false,
    waitingSince: TIME,
    deadline: DEADLINE,
    ...change,
  };
}

/** One that the caller launched. */
export function runFixture(change: Partial<RunFixture> = {}): RunFixture {
  return {
    id: 'run-1',
    workflow: 'deploy',
    workflowTitle: 'Deploy a service',
    version: 3,
    trigger: 'form',
    triggerType: 'manual',
    state: 'succeeded',
    reason: null,
    failedNode: null,
    launchedBy: { type: 'user', id: 'u_1' },
    createdAt: TIME,
    startedAt: TIME,
    finishedAt: TIME,
    triggerOutput: {},
    unknownCause: false,
    calledBy: null,
    cancelRequestedAt: null,
    cancelledBy: null,
    canCancel: false,
    retries: 0,
    retry: null,
    nodes: [],
    graph: null,
    ...change,
  };
}

const dates = () => {
  const by = { type: 'user', id: 'u_1' };
  return { createdAt: TIME, createdBy: by, updatedAt: TIME, updatedBy: by };
};

export const secretFixture = (name: string): Secrets['items'][number] => ({ name, ...dates() });
export const signingKeyFixture = (): Secrets['signingKey'] => dates();

/** What the API answers for a part of what was sent. */
export const refusedAt = (code: string, ...paths: readonly string[]): Failure => ({
  status: 400,
  code,
  data: { issues: paths.map((path) => ({ path, message: SERVER_TEXT })) },
});

export const limited = (limit: string): Failure => ({
  status: 422,
  code: 'CATALOG_LIMIT_EXCEEDED',
  data: { details: { limit } },
});

export const NOT_FOUND: Failure = { status: 404, code: 'CATALOG_NOT_FOUND' };
export const BROKEN: Failure = { status: 500, code: 'INTERNAL_SERVER_ERROR' };

/** The step ended, or the caller answered it before. */
export const CLOSED: Failure = { status: 409, code: 'WORKFLOW_INPUT_CLOSED' };

/** The run ended before it was cancelled. */
export const ENDED: Failure = { status: 409, code: 'WORKFLOW_RUN_ENDED' };
export const NOT_RETRYABLE: Failure = { status: 409, code: 'WORKFLOW_RUN_NOT_RETRYABLE' };

const STEP_UP: Failure = { status: 403, code: 'AUTH_STEP_UP_REQUIRED' };

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const failed = ({ status, code, data }: Failure): Response =>
  answer(status, { defined: false, code, status, message: SERVER_TEXT, data });

const done = (): Response => new Response(null, { status: 204 });

const outputs = {
  list: workflowsContract.workflows.list['~orpc'].outputSchema,
  detail: workflowsContract.workflows.get['~orpc'].outputSchema,
  run: workflowsContract.workflows.run['~orpc'].outputSchema,
  form: workflowsContract.workflows.getForm['~orpc'].outputSchema,
  runs: workflowsContract.workflows.listRuns['~orpc'].outputSchema,
  runDetail: workflowsContract.workflows.getRun['~orpc'].outputSchema,
  logs: workflowsContract.workflows.listRunLogs['~orpc'].outputSchema,
  entityRuns: workflowsContract.workflows.listEntityRuns['~orpc'].outputSchema,
  inputs: workflowsContract.workflowInputs.list['~orpc'].outputSchema,
  response: workflowsContract.workflowInputs.respond['~orpc'].outputSchema,
  secrets: workflowsContract.workflowSecrets.list['~orpc'].outputSchema,
  secret: workflowsContract.workflowSecrets.set['~orpc'].outputSchema,
  key: workflowsContract.workflowSecrets.rotateSigningKey['~orpc'].outputSchema,
} as const;

/** An answer that the contract has. */
function answerAs(output: keyof typeof outputs, body: unknown): Response {
  const schema = outputs[output];
  if (schema === undefined) throw new Error(`The contract has no output for ${output}`);
  return answer(200, schema.parse(body));
}

type EntityFixture = ReturnType<typeof entityFixture>;

function fieldOf({ identifier, title, spec }: EntityFixture, property: unknown): unknown {
  if (property === '$title') return title;
  return property === '$identifier' ? identifier : spec.properties[String(property)];
}

/** The meaning of the operators in 005 design D1: `contains` ignores case. */
export function passes(entity: EntityFixture, rule: Json): boolean {
  const { combinator, rules } = rule;
  if (Array.isArray(rules)) {
    const passesOne = (item: Json): boolean => passes(entity, item);
    return combinator === 'and' ? rules.every(passesOne) : rules.some(passesOne);
  }
  const value = String(fieldOf(entity, rule['property']));
  const wanted = [rule['value']].flat().map(String);
  switch (rule['operator']) {
    case '=':
    case 'in':
      return wanted.includes(value);
    case '!=':
    case 'notIn':
      return !wanted.includes(value);
    case 'contains':
      return value.toLowerCase().includes(wanted.join().toLowerCase());
    default:
      throw new Error(`The fake API has no operator for ${JSON.stringify(rule)}`);
  }
}

function page<Item>(items: readonly Item[], search: URLSearchParams, size: number) {
  const from = Number(search.get('cursor') ?? 0);
  const to = from + size;
  return { items: items.slice(from, to), ...(to < items.length && { cursor: String(to) }) };
}

/** What only the detail of a run has. */
const DETAIL_KEYS = new Set([
  'triggerOutput',
  'unknownCause',
  'calledBy',
  'cancelledBy',
  'canCancel',
  'retry',
  'nodes',
  'graph',
]);

const ENDED_STATES: ReadonlySet<string> = new Set(['succeeded', 'failed', 'cancelled']);

/** Whether the filters of the list take `run`. */
function isWanted(run: RunFixture, search: URLSearchParams): boolean {
  const is = (key: string, value: string): boolean => (search.get(key) ?? value) === value;
  const created = Date.parse(run.createdAt);
  const [from, to] = [search.get('from'), search.get('to')];
  return (
    is('workflow', run.workflow) &&
    is('state', run.state) &&
    is('triggerType', run.triggerType) &&
    (search.get('mine') !== 'true' || run.launchedBy?.id === 'u_1') &&
    (from === null || created >= Date.parse(from)) &&
    (to === null || created < Date.parse(to))
  );
}

export function createWorkflowsServer(
  options: {
    readonly role?: 'owner' | 'admin' | 'member';
    readonly workflows?: readonly WorkflowFixture[];
    /** The newest first. */
    readonly runs?: readonly RunFixture[];
    /** The lines of every run, the oldest first. */
    readonly logs?: readonly LogLineFixture[];
    /** The runs that changed `checkout`. */
    readonly entityRuns?: readonly EntityRunFixture[];
    /** What waits for the caller, the oldest first. */
    readonly waiting?: readonly WaitingFixture[];
    /** An answer of the caller is enough for the run to go on. */
    readonly decides?: boolean;
    readonly secrets?: readonly string[];
    readonly signingKey?: Secrets['signingKey'];
    /** This environment can keep secrets. */
    readonly available?: boolean;
    /** The caller verified their identity a moment ago. */
    readonly verified?: boolean;
    /** The most items of a page. */
    readonly pageCap?: number;
    readonly entities?: readonly EntityFixture[];
    /** How a form is with what is written. Without it, every field can be written. */
    readonly form?: (inputs: Record<string, unknown>) => FormAnswer;
  } = {},
) {
  const isAdministrator = options.role !== 'member';
  const pageCap = options.pageCap ?? 25;
  let workflows = [...(options.workflows ?? [workflowFixture()])];
  let runs = [...(options.runs ?? [])];
  let waiting = [...(options.waiting ?? [])];
  let logs = [...(options.logs ?? [])];
  let secrets = (options.secrets ?? []).map(secretFixture);
  let signingKey = options.signingKey ?? null;
  let verified = options.verified ?? true;
  const calls: WorkflowCall[] = [];
  const failures = new Map<string, Failure>();
  const held = new Map<string, Promise<void>>();
  const entities = options.entities ?? [];
  const base = createCatalogServer({
    blueprints: [
      blueprintFixture('service', 'Service'),
      blueprintFixture('_user', 'User'),
      blueprintFixture('_team', 'Team'),
    ],
    entities,
  });

  const me = {
    user: { id: 'u_1', name: MIA.name, email: MIA.email },
    organization: { id: 'org_1', name: 'Acme' },
    role: options.role ?? 'admin',
    signInMethod: 'password',
    mfa: { enrolled: true },
    gate: 'none',
  };

  const management = ({ version, lastProblem, skippedEvents }: WorkflowFixture) => ({
    version,
    createdAt: TIME,
    updatedAt: TIME,
    lastProblem,
    skippedEvents,
  });
  const summary = (workflow: WorkflowFixture) => {
    const {
      identifier,
      title,
      description,
      icon,
      triggers,
      triggerTypes,
      writesTo = [],
    } = workflow;
    return {
      ...{ identifier, title, description, icon, triggers },
      management: isAdministrator ? { ...management(workflow), triggerTypes, writesTo } : null,
    };
  };
  const detail = (workflow: WorkflowFixture) => {
    const { identifier, title, definition, triggers, forms = triggers } = workflow;
    return { identifier, title, definition, forms, ...management(workflow) };
  };
  const runSummary = (run: RunFixture): Json =>
    Object.fromEntries(Object.entries(run).filter(([key]) => !DETAIL_KEYS.has(key)));

  function list(search: URLSearchParams): Response {
    const only = search.get('workflow');
    const place = search.get('offeredFor');
    const isOffered = ({ offers }: TriggerFixture): boolean =>
      offers.some(({ blueprint }) => blueprint === place);
    const visible = workflows
      .filter(({ triggers }) => isAdministrator || triggers.length > 0)
      .filter(({ identifier }) => only === null || identifier === only)
      .map((item) =>
        place === null ? item : { ...item, triggers: item.triggers.filter(isOffered) },
      )
      .filter(({ triggers }) => place === null || triggers.length > 0);
    return answerAs('list', page(visible.map(summary), search, pageCap));
  }

  function listRuns(search: URLSearchParams): Response {
    const found = runs.filter((run) => isWanted(run, search));
    return answerAs('runs', page(found.map(runSummary), search, pageCap));
  }

  /** The cursor says how many lines were given. */
  function listLogs(search: URLSearchParams): Response {
    const { items } = page(logs, search, pageCap);
    const given = Number(search.get('cursor') ?? 0) + items.length;
    const cursor = given === 0 ? null : String(given);
    return answerAs('logs', { items, cursor, hasMore: given < logs.length });
  }

  function change(run: RunFixture, next: Partial<RunFixture>): Response {
    const changed = { ...run, ...next };
    runs = runs.map((item) => (item === run ? changed : item));
    return answerAs('run', runSummary(changed));
  }

  /** At once, or, while a step is under way, when `setRun` says it. */
  function cancel(run: RunFixture): Response {
    if (ENDED_STATES.has(run.state)) return failed(ENDED);
    const asked = {
      canCancel: false,
      cancelRequestedAt: TIME,
      cancelledBy: { type: 'user', id: 'u_1', name: MIA.name },
    };
    if (run.state === 'running') return change(run, asked);
    return change(run, { ...asked, state: 'cancelled', finishedAt: TIME });
  }

  function retry(run: RunFixture): Response {
    if (run.retry?.refusal !== null) return failed(NOT_RETRYABLE);
    return change(run, {
      state: 'queued',
      reason: null,
      failedNode: null,
      finishedAt: null,
      retries: run.retries + 1,
      retry: null,
      canCancel: true,
    });
  }

  function runRoute(id: string, part: string | undefined, search: URLSearchParams): Response {
    const found = runs.find((run) => run.id === id);
    if (found === undefined) return failed(NOT_FOUND);
    if (part === 'logs') return listLogs(search);
    if (part === 'cancellation') return cancel(found);
    return part === 'attempts' ? retry(found) : answerAs('runDetail', found);
  }

  function launch(workflow: WorkflowFixture, { trigger, inputs }: Json): Response {
    if (!workflow.triggers.some(({ identifier }) => identifier === trigger)) {
      return failed(NOT_FOUND);
    }
    const run = runFixture({
      id: 'run-new-1',
      workflow: workflow.identifier,
      workflowTitle: workflow.title,
      trigger: String(trigger),
      state: 'queued',
      startedAt: null,
      finishedAt: null,
      triggerOutput: inputs ?? {},
    });
    runs = [run, ...runs];
    return answerAs('run', runSummary(run));
  }

  function getForm(workflow: string, trigger: string, { inputs }: Json): Response {
    const stored = workflows.find(({ identifier }) => identifier === workflow);
    // Who may change the workflow gets the form of one that is not published too.
    const known = isAdministrator ? (stored?.forms ?? stored?.triggers) : stored?.triggers;
    const found = known?.find(({ identifier }) => identifier === trigger);
    if (found === undefined) return failed(NOT_FOUND);
    const fields = found.inputs.map(({ identifier, reference }) =>
      formFieldFixture(identifier, { list: reference?.type === 'entity' ? 'all' : null }),
    );
    const given = (inputs ?? {}) as Record<string, unknown>;
    return answerAs('form', options.form?.(given) ?? { fields, rules: [] });
  }

  function create({ definition }: Json): Response {
    const sent = definition as Record<string, unknown>;
    const identifier = String(sent['identifier']);
    if (workflows.some((workflow) => workflow.identifier === identifier)) {
      return failed({ status: 409, code: 'CATALOG_ALREADY_EXISTS' });
    }
    const title = String(sent['title']);
    const created = workflowFixture({ identifier, title, definition: sent, version: 1 });
    workflows = [...workflows, created];
    return answerAs('detail', detail(created));
  }

  function update(stored: WorkflowFixture, { definition, expectedVersion }: Json): Response {
    if (expectedVersion !== stored.version) {
      return failed({ status: 409, code: 'CATALOG_VERSION_CONFLICT' });
    }
    const sent = definition as Record<string, unknown>;
    const title = String(sent['title']);
    const next = { ...stored, title, definition: sent, version: stored.version + 1 };
    workflows = workflows.map((item) => (item === stored ? next : item));
    return answerAs('detail', detail(next));
  }

  function workflowRoute(method: string, pathname: string, body: Json): Response | undefined {
    const match = /^\/v1\/workflows\/([^/]+)(\/runs)?$/.exec(pathname);
    if (match === null) return undefined;
    const stored = workflows.find(({ identifier }) => identifier === match[1]);
    if (stored === undefined) return failed(NOT_FOUND);
    if (match[2] !== undefined) return launch(stored, body);
    if (!isAdministrator) return failed(NOT_FOUND);
    if (method === 'GET') return answerAs('detail', detail(stored));
    if (!verified) return failed(STEP_UP);
    if (method === 'PUT') return update(stored, body);
    workflows = workflows.filter((item) => item !== stored);
    return done();
  }

  function secretRouteAnswer(method: string, name: string): Response {
    if (!verified) return failed(STEP_UP);
    const others = secrets.filter((secret) => secret.name !== name);
    if (method === 'DELETE') {
      secrets = others;
      return done();
    }
    const saved = secretFixture(name);
    secrets = [...others, saved];
    return answerAs('secret', saved);
  }

  function answerInput(id: string, { button }: Json): Response {
    const asked = waiting.find((item) => item.id === id);
    if (asked === undefined) return failed(CLOSED);
    if (!asked.buttons.some(({ identifier }) => identifier === button)) {
      return failed(refusedAt('WORKFLOW_INPUT_INVALID', '/button'));
    }
    waiting = waiting.filter((item) => item !== asked);
    return answerAs('response', { decided: options.decides ?? true });
  }

  function searchEntities(blueprint: string, body: Json): Response {
    const query = (body['query'] ?? { combinator: 'and', rules: [] }) as Json;
    const items = entities.filter(
      (entity) => entity.blueprint === blueprint && passes(entity, query),
    );
    return answer(200, { items });
  }

  function respond(request: Request, body: Json): Response | undefined {
    const { pathname, searchParams } = new URL(request.url);
    switch (`${request.method} ${pathname}`) {
      case 'GET /v1/me':
        return answer(200, me);
      case 'POST /api/auth/sign-out':
        return answer(200, { success: true });
      case 'POST /api/auth/two-factor/verify-totp':
        verified = body['code'] === VALID_CODE;
        return verified
          ? answer(200, { token: 'session-token', user: me.user })
          : answer(401, { code: 'INVALID_CODE', message: SERVER_TEXT });
      case ROUTES.list:
        return list(searchParams);
      case ROUTES.create:
        return verified ? create(body) : failed(STEP_UP);
      case ROUTES.listRuns:
        return listRuns(searchParams);
      case ROUTES.entityRuns:
        return answerAs('entityRuns', { items: options.entityRuns ?? [] });
      case ROUTES.listInputs:
        return answerAs('inputs', { items: waiting });
      case ROUTES.listSecrets:
        return answerAs('secrets', {
          items: secrets,
          signingKey,
          available: options.available ?? true,
        });
      case ROUTES.rotateKey:
        if (!verified) return failed(STEP_UP);
        signingKey = signingKeyFixture();
        return answerAs('key', { key: NEW_KEY });
      default:
        break;
    }
    const run = /^\/v1\/workflow-runs\/([^/]+)(?:\/(logs|cancellation|attempts))?$/.exec(pathname);
    if (run?.[1] !== undefined) return runRoute(run[1], run[2], searchParams);
    const asked = /^\/v1\/workflow-inputs\/([^/]+)\/responses$/.exec(pathname)?.[1];
    if (asked !== undefined) return answerInput(asked, body);
    const secret = /^\/v1\/workflow-secrets\/([^/]+)$/.exec(pathname)?.[1];
    if (secret !== undefined) return secretRouteAnswer(request.method, secret);
    const searched = /^\/v1\/blueprints\/([^/]+)\/entities\/search$/.exec(pathname)?.[1];
    if (searched !== undefined) return searchEntities(searched, body);
    const [, workflow, trigger] =
      /^\/v1\/workflows\/([^/]+)\/triggers\/([^/]+)\/form$/.exec(pathname) ?? [];
    if (workflow !== undefined && trigger !== undefined) return getForm(workflow, trigger, body);
    return workflowRoute(request.method, pathname, body);
  }

  const fetch = async (input: Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const { pathname, searchParams } = new URL(request.url);
    const call = `${request.method} ${pathname}`;
    const text = request.method === 'GET' ? '' : await request.clone().text();
    const body = text === '' ? undefined : (JSON.parse(text) as Json);
    calls.push({ call, search: searchParams, body, at: Date.now() });
    await held.get(call);
    const failure = failures.get(call);
    if (failure !== undefined) return failed(failure);
    return respond(request, body ?? {}) ?? base.fetch(request);
  };

  return {
    fetch,
    /** Every request, in order. */
    calls: (): readonly WorkflowCall[] => calls,
    /** Every request to `call` (`METHOD /path`), refused ones included. */
    callsTo: (call: string): readonly WorkflowCall[] => calls.filter((item) => item.call === call),
    /** What was sent to `call`. */
    sentTo: (call: string): readonly (Json | undefined)[] =>
      calls.filter((item) => item.call === call).map(({ body }) => body),
    /** From now on `call` fails, or answers again. */
    fail(call: string, failure: Failure | undefined): void {
      if (failure === undefined) failures.delete(call);
      else failures.set(call, failure);
    },
    /** From now on `call` waits for its answer, until the test calls what this gives. */
    hold(call: string): () => void {
      let release = (): void => undefined;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      held.set(call, wait);
      return () => {
        held.delete(call);
        release();
      };
    },
    /** What waits for the caller now: a step began to wait, ended, or somebody else answered it. */
    setWaiting(next: readonly WaitingFixture[]): void {
      waiting = [...next];
    },
    /** What the worker did with a run. */
    setRun(id: string, next: Partial<RunFixture>): void {
      runs = runs.map((run) => (run.id === id ? { ...run, ...next } : run));
    },
    /** What the receiver of a step said since then. */
    addLogs(...lines: readonly LogLineFixture[]): void {
      logs = [...logs, ...lines];
    },
    /** Someone else's change of the definition of `deploy`. */
    changeDefinition(definition: Record<string, unknown>): void {
      workflows = workflows.map((item) =>
        item.identifier === 'deploy' ? { ...item, definition, version: item.version + 1 } : item,
      );
    },
  };
}
