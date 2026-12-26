/** Builders of definitions with Port's structure (006 design D2), as an administrator sends them. */
import { expect } from 'vitest';

export type Json = Record<string, unknown>;

/** Text of the tenant that no error may repeat. */
export const MARKER = 'tenant-marker-7f3a';

/** Where each node of `fullDefinition` has its configuration, as JSON Pointers. */
export const FORM = '/nodes/0/config';
export const EVENT = '/nodes/1/config';
export const SCHEDULE = '/nodes/2/config';
export const CHECK = '/nodes/3/config';
export const DEPLOY = '/nodes/4/config';
export const RECORD = '/nodes/5/config';

/** One node of each type, with every option that this version supports. */
export function fullDefinition(): Json {
  return {
    identifier: 'deploy-service',
    title: 'Deploy a service',
    description: 'Deploys and records it',
    icon: 'Rocket',
    ownerTeam: 'platform',
    nodes: [
      {
        identifier: 'form',
        title: 'Form',
        config: {
          type: 'SELF_SERVE_TRIGGER',
          userInputs: {
            properties: {
              service: { type: 'string', format: 'entity', blueprint: 'service', title: 'Service' },
              replicas: { type: 'integer', title: { en: 'Replicas' }, minimum: 1, default: 2 },
              reviewers: { type: 'array', items: { type: 'string', format: 'user' } },
              team: { type: 'string', format: 'team', description: 'Who is told' },
              environment: { type: 'string', enum: ['test', 'production'] },
            },
            required: ['service'],
            order: ['service', 'environment'],
          },
          permissions: { roles: ['admin', 'Member'], users: ['ana'], teams: ['payments'] },
          published: false,
        },
      },
      {
        identifier: 'changed',
        config: {
          type: 'EVENT_TRIGGER',
          event: { type: 'ENTITY_UPDATED', blueprintIdentifier: 'release' },
          condition: {
            type: 'JQ',
            expressions: ['.diff.after.properties.ready', '.diff.before != null'],
            combinator: 'or',
          },
        },
      },
      { identifier: 'nightly', config: { type: 'SCHEDULE_TRIGGER', cron: '0 3 * * *' } },
      {
        identifier: 'check',
        config: {
          type: 'CONDITION',
          outlets: [{ identifier: 'yes', title: 'Yes', expression: '.outputs.trigger.ok' }],
        },
      },
      {
        identifier: 'deploy',
        config: {
          type: 'WEBHOOK',
          url: 'https://deploy.example.com/{{ .outputs.trigger.service }}?key={{ .secrets.URL_KEY }}',
          method: 'PUT',
          headers: { Authorization: 'Bearer {{ .secrets["deploy-token"] }}' },
          body: { count: '{{ .outputs.trigger.replicas }}', list: ['a', 1, null, true] },
          synchronized: false,
          onFailure: 'continue',
          onTimeout: 'continue',
          timeoutMinutes: 60,
        },
        variables: { link: '{{ .result.link }}' },
      },
      {
        identifier: 'record',
        config: {
          type: 'UPSERT_ENTITY',
          blueprintIdentifier: 'deployment',
          mapping: {
            identifier: '{{ .workflowRun.id }}',
            title: 'Deployment',
            icon: 'Rocket',
            team: 'platform',
            properties: { link: '{{ .outputs["deploy"].link }}' },
            relations: { service: '{{ .outputs.trigger.service }}' },
          },
          onFailure: 'terminate',
        },
        variables: { name: '{{ .result.identifier }}' },
      },
      webhook('notify'),
    ],
    connections: [
      link('form', 'check'),
      link('changed', 'check'),
      link('nightly', 'check'),
      link('check', 'deploy', { sourceOutletIdentifier: 'yes' }),
      link('check', 'notify', { fallback: true }),
      link('deploy', 'record'),
    ],
  };
}

/** Every jq of `fullDefinition`. A secret alone is not one. */
export const FULL_EXPRESSIONS: readonly (readonly [path: string, code: string])[] = [
  [`${EVENT}/condition/expressions/0`, '.diff.after.properties.ready'],
  [`${EVENT}/condition/expressions/1`, '.diff.before != null'],
  [`${CHECK}/outlets/0/expression`, '.outputs.trigger.ok'],
  [`${DEPLOY}/url`, '.outputs.trigger.service'],
  [`${DEPLOY}/body/count`, '.outputs.trigger.replicas'],
  ['/nodes/4/variables/link', '.result.link'],
  [`${RECORD}/mapping/identifier`, '.workflowRun.id'],
  [`${RECORD}/mapping/properties/link`, '.outputs["deploy"].link'],
  [`${RECORD}/mapping/relations/service`, '.outputs.trigger.service'],
  ['/nodes/5/variables/name', '.result.identifier'],
];

export function trigger(identifier: string): Json {
  return { identifier, config: { type: 'SELF_SERVE_TRIGGER' } };
}

export function webhook(identifier: string, config: Json = {}): Json {
  return { identifier, config: { type: 'WEBHOOK', url: 'https://hooks.example.com/', ...config } };
}

export function condition(identifier: string, ...outlets: readonly string[]): Json {
  return {
    identifier,
    config: {
      type: 'CONDITION',
      outlets: outlets.map((outlet) => ({ identifier: outlet, expression: 'true' })),
    },
  };
}

export function link(source: string, target: string, from: Json = {}): Json {
  return { sourceIdentifier: source, targetIdentifier: target, ...from };
}

/** A definition with only these nodes and connections. */
export function graph(nodes: readonly Json[], connections: readonly Json[]): Json {
  return { identifier: 'graph', title: 'Graph', nodes, connections };
}

/** `form` (a trigger) and `hook` (a webhook with `config`). */
export function oneWebhook(config: Json = {}): Json {
  return graph([trigger('form'), webhook('hook', config)], [link('form', 'hook')]);
}

/** A copy of `input` with `value` at a JSON Pointer; `undefined` removes the key. */
export function changed(input: Json, pointer: string, value: unknown): Json {
  const copy = structuredClone(input);
  const keys = pointer.slice(1).split('/');
  const last = keys.pop() ?? '';
  let target = copy;
  for (const key of keys) target = target[key] as Json;
  if (value === undefined) Reflect.deleteProperty(target, last);
  // Not an assignment, which would lose `__proto__`.
  else {
    const property = { value, enumerable: true, writable: true, configurable: true };
    Object.defineProperty(target, last, property);
  }
  return copy;
}

function thrownBy(run: () => unknown): Error & Json {
  try {
    run();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(Error);
    return error as Error & Json;
  }
  throw new Error('It was accepted');
}

/** Checks a refusal: one issue at `path`, and no value of the definition. Returns its message. */
export function expectInvalid(run: () => unknown, path: string | RegExp): string {
  const error = thrownBy(run);
  expect(error['code']).toBe('CATALOG_VALIDATION_FAILED');
  const issues = error['issues'] as readonly { path: string; message: string }[];
  expect(issues).toHaveLength(1);
  if (typeof path === 'string') expect(issues[0]?.path).toBe(path);
  else expect(issues[0]?.path).toMatch(path);
  expect(JSON.stringify([error.message, issues, error['details']])).not.toContain(MARKER);
  return issues[0]?.message ?? '';
}

export function expectOverLimit(run: () => unknown): void {
  const error = thrownBy(run);
  expect(error['code']).toBe('CATALOG_LIMIT_EXCEEDED');
  expect(JSON.stringify([error.message, error['issues'], error['details']])).not.toContain(MARKER);
}
