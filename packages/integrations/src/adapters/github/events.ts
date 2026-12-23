/**
 * The live events of GitHub (004 design D6): what the webhook keeps of one, and what it asks for. An
 * event only points at an object, and the worker reads that object again.
 */
import type { EventRequest, LiveEvent } from '../types.js';

/** What is read of a body or of a stored row. Both are untrusted, and nothing else is copied. */
type Fields = Readonly<Record<string, unknown>>;
type Ids = Readonly<Record<string, number>>;

interface EventType {
  /** The ids to store, or `null` when one is missing. */
  readonly keep: (body: Fields) => Ids | null;
  readonly ask: (object: Fields, action: string | null) => EventRequest;
}

/** The actions of GitHub are words like `converted_to_draft`. Any other text is not kept. */
const ACTION = /^[a-z_]{1,64}$/;

function fieldsOf(value: unknown): Fields {
  return typeof value === 'object' && value !== null ? (value as Fields) : {};
}

function idOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** All of them, or `null`. */
function allIds<Name extends string>(
  values: Readonly<Record<Name, unknown>>,
): Readonly<Record<Name, number>> | null {
  const valid = Object.values(values).every((value) => idOf(value) !== null);
  return valid ? (values as Readonly<Record<Name, number>>) : null;
}

const INSTALLATION_CHANGES: ReadonlyMap<string | null, EventRequest> = new Map([
  ['suspend', { state: 'suspended', sync: false }],
  ['unsuspend', { state: 'active', sync: true }],
  ['deleted', { state: 'needs_attention', sync: false }],
]);

const EVENT_TYPES: ReadonlyMap<string, EventType> = new Map<string, EventType>([
  [
    'pull_request',
    {
      keep: ({ repository, pull_request }) =>
        allIds({
          repository: fieldsOf(repository)['id'],
          pullRequest: fieldsOf(pull_request)['number'],
        }),
      ask: ({ repository, pullRequest }) => {
        const ids = allIds({ repository, pullRequest });
        return ids === null ? 'ignored' : { read: { kind: 'pull-request', ...ids } };
      },
    },
  ],
  [
    'repository',
    {
      keep: ({ repository }) => allIds({ repository: fieldsOf(repository)['id'] }),
      ask: ({ repository }) => {
        const ids = allIds({ repository });
        return ids === null ? 'ignored' : { read: { kind: 'repository', ...ids } };
      },
    },
  ],
  [
    'team',
    {
      keep: ({ organization, team }) =>
        allIds({ organization: fieldsOf(organization)['id'], team: fieldsOf(team)['id'] }),
      ask: ({ organization, team }) => {
        const ids = allIds({ organization, team });
        return ids === null ? 'ignored' : { read: { kind: 'team', ...ids } };
      },
    },
  ],
  [
    'installation',
    { keep: () => ({}), ask: (_object, action) => INSTALLATION_CHANGES.get(action) ?? 'ignored' },
  ],
  ['installation_repositories', { keep: () => ({}), ask: () => ({ sync: true }) }],
]);

/**
 * What to store of an event: its type, its action and ids. `null` for a type that nobody reads, and
 * for a body without the ids of its type. Call it only with a body whose signature is good.
 */
export function readGithubEvent(type: string, body: unknown): LiveEvent | null {
  const fields = fieldsOf(body);
  const installation = idOf(fieldsOf(fields['installation'])['id']);
  const object = EVENT_TYPES.get(type)?.keep(fields) ?? null;
  if (installation === null || object === null) return null;
  const { action } = fields;
  return {
    externalId: String(installation),
    type,
    action: typeof action === 'string' && ACTION.test(action) ? action : null,
    object,
  };
}

/** What a stored event asks for. One that cannot be read asks for nothing. */
export function fromEvent({ type, action, object }: LiveEvent): EventRequest {
  return EVENT_TYPES.get(type)?.ask(fieldsOf(object), action) ?? 'ignored';
}
