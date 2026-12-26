/**
 * Task 8.1 of 004-integrations-sdk-core without its HTTP part, and what 8.2 and 8.4 do with it: what
 * the webhook keeps of an event of GitHub, and what an event asks for (design D1, D6). The bodies are
 * those of the stub of GitHub.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  startGithubStub,
  type GithubStub,
  type StubEvent,
  type StubInstallation,
  type StubPull,
  type StubRepository,
  type StubTeam,
} from '../../__fixtures__/github-stub.js';
import { fromEvent, readGithubEvent } from './events.js';

/** Text of the source that nothing may keep. */
const MARKER = 'source-marker-51c8';

let stub: GithubStub;
let installation: StubInstallation;
let repository: StubRepository;
let pull: StubPull;
let team: StubTeam;

beforeAll(async () => {
  stub = await startGithubStub();
  installation = stub.addOrganization(`${MARKER}-org`);
  repository = stub.addRepository(installation.account, {
    name: `${MARKER}-repo`,
    description: MARKER,
  });
  pull = stub.addPull(repository, { title: MARKER, author: MARKER, headRef: MARKER });
  team = stub.addTeam(installation.account, { name: MARKER, description: MARKER });
});
afterAll(async () => {
  await stub.close();
});

const bodyOf = (event: StubEvent) => JSON.parse(event.body) as Record<string, unknown>;

/** What the webhook would store of this event. */
function stored(event: StubEvent) {
  const kept = readGithubEvent(event.event, bodyOf(event));
  if (kept === null) throw new Error('the event was not kept');
  return kept;
}

/** The event after the database, which holds JSON. */
const asked = (event: StubEvent) =>
  fromEvent(JSON.parse(JSON.stringify(stored(event))) as ReturnType<typeof stored>);

const repositoriesEvent = (action: string): StubEvent => ({
  event: 'installation_repositories',
  body: JSON.stringify({
    ...bodyOf(stub.installationEvent(action, installation)),
    repositories: undefined,
    repository_selection: 'selected',
    repositories_added: [{ id: repository.id, name: MARKER, full_name: MARKER, private: true }],
    repositories_removed: [],
  }),
});

/** Every value inside `value` that is not an object or a list. */
function leaves(value: unknown): unknown[] {
  if (typeof value !== 'object' || value === null) return [value];
  return Object.values(value).flatMap(leaves);
}

const EVENTS: readonly [string, () => StubEvent][] = [
  ['pull_request', () => stub.pullRequestEvent('opened', repository, pull)],
  ['repository', () => stub.repositoryEvent('edited', repository)],
  ['team', () => stub.teamEvent('edited', team)],
  ['installation', () => stub.installationEvent('suspend', installation)],
  ['installation_repositories', () => repositoriesEvent('added')],
];

describe('What an event keeps', () => {
  it.each(EVENTS)('%s: its installation, its type, its action, and only ids', (type, build) => {
    const event = build();
    const kept = stored(event);

    expect(kept).toMatchObject({
      externalId: String(installation.id),
      type,
      action: bodyOf(event)['action'],
    });
    expect(Object.keys(kept).sort()).toEqual(['action', 'externalId', 'object', 'type']);
    for (const leaf of leaves(kept.object)) expect(leaf).toSatisfy(Number.isSafeInteger);
    expect(JSON.stringify(kept)).not.toContain(MARKER);
  });

  it.each(['push', 'ping', 'issues', 'installation_target', 'constructor', '__proto__', ''])(
    'nothing of another type: "%s"',
    (type) => {
      expect(readGithubEvent(type, bodyOf(stub.repositoryEvent('edited', repository)))).toBeNull();
    },
  );

  it.each(EVENTS)('%s: nothing without an installation', (type, build) => {
    expect(readGithubEvent(type, { ...bodyOf(build()), installation: undefined })).toBeNull();
  });

  describe('a malformed body', () => {
    /** Null or an error with a code, and never something to store. */
    function expectRefused(type: string, body: unknown): void {
      let kept: unknown;
      try {
        kept = readGithubEvent(type, body);
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(Error);
        const { code, message, cause } = error as Error & { code?: unknown };
        expect(code).toMatch(/^[A-Za-z_]+$/);
        expect(message).not.toContain(MARKER);
        expect(cause).toBeUndefined();
        return;
      }
      expect(kept).toBeNull();
    }

    it.each([null, undefined, MARKER, 7, true, [], [MARKER], {}])('is refused: %j', (body) => {
      for (const [type] of EVENTS) expectRefused(type, body);
    });

    const NOT_IDS = [MARKER, '7', null, undefined, 1.5, -1, 0, 2 ** 60, {}, [7]];

    it.each(NOT_IDS)('is refused with %j where an id goes', (id) => {
      const pullEvent = bodyOf(stub.pullRequestEvent('opened', repository, pull));
      const repositoryEvent = bodyOf(stub.repositoryEvent('edited', repository));
      const teamEvent = bodyOf(stub.teamEvent('edited', team));
      for (const [type, build] of EVENTS) {
        expectRefused(type, { ...bodyOf(build()), installation: { id } });
      }
      expectRefused('pull_request', { ...pullEvent, repository: { id } });
      expectRefused('pull_request', { ...pullEvent, number: id, pull_request: { number: id } });
      expectRefused('repository', { ...repositoryEvent, repository: { id } });
      expectRefused('team', { ...teamEvent, team: { id } });
      expectRefused('team', { ...teamEvent, organization: { id } });
    });

    it.each([MARKER, null, 7, []])('is refused with %j where an object goes', (part) => {
      for (const [type, build] of EVENTS) {
        expectRefused(type, { ...bodyOf(build()), installation: part });
      }
      const pullEvent = bodyOf(stub.pullRequestEvent('opened', repository, pull));
      expectRefused('pull_request', { ...pullEvent, repository: part });
      const repositoryEvent = bodyOf(stub.repositoryEvent('edited', repository));
      expectRefused('repository', { ...repositoryEvent, repository: part });
    });

    it.each([`${MARKER} wrote this`, 'a'.repeat(10_000), 7, { text: MARKER }])(
      'an action that is not one of GitHub is not kept',
      (action) => {
        const body = { ...bodyOf(stub.repositoryEvent('edited', repository)), action };
        let kept: ReturnType<typeof readGithubEvent> = null;
        try {
          kept = readGithubEvent('repository', body);
        } catch {
          // Refused as a whole, as above.
        }
        expect(kept?.action ?? null).toBeNull();
        expect(JSON.stringify(kept)).not.toContain(MARKER);
      },
    );
  });
});

describe('what an event asks for', () => {
  it.each(['opened', 'closed', 'edited', 'synchronize'])(
    'a pull request that was %s: read it again',
    (action) => {
      expect(asked(stub.pullRequestEvent(action, repository, pull))).toEqual({
        read: { kind: 'pull-request', repository: repository.id, pullRequest: pull.number },
      });
    },
  );

  // Also a deletion: the source says that it is gone, not the event.
  it.each(['created', 'renamed', 'archived', 'deleted'])(
    'a repository that was %s: read it again',
    (action) => {
      expect(asked(stub.repositoryEvent(action, repository))).toEqual({
        read: { kind: 'repository', repository: repository.id },
      });
    },
  );

  it.each(['created', 'edited', 'deleted'])('a team that was %s: read it again', (action) => {
    expect(asked(stub.teamEvent(action, team))).toEqual({
      read: { kind: 'team', organization: installation.account.id, team: team.id },
    });
  });

  it.each([
    ['suspend', { state: 'suspended', sync: false }],
    ['unsuspend', { state: 'active', sync: true }],
    ['deleted', { state: 'needs_attention', sync: false }],
  ])('an installation with the action %s changes the state', (action, expected) => {
    expect(asked(stub.installationEvent(action, installation))).toEqual(expected);
  });

  it.each(['added', 'removed'])('repositories %s: a full sync', (action) => {
    expect(asked(repositoriesEvent(action))).toEqual({ sync: true });
  });

  it('an action of an installation that changes nothing is ignored', () => {
    expect(asked(stub.installationEvent('created', installation))).toBe('ignored');
  });

  const UNREADABLE: readonly { type: string; action: string | null; object: unknown }[] = [
    { type: 'push', action: null, object: {} },
    { type: 'pull_request', action: 'opened', object: null },
    { type: 'pull_request', action: 'opened', object: { number: 7 } },
    { type: 'repository', action: 'edited', object: MARKER },
  ];
  it.each(UNREADABLE)('a row that it cannot read is ignored: %j', (event) => {
    expect(fromEvent({ externalId: '1', ...event })).toBe('ignored');
  });
});
