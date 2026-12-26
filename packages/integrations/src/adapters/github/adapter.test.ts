/**
 * Unit tests for task 5.4 of openspec/changes/archive/2026-12-26-004-integrations-sdk-core (design D1, D5, D6): the
 * objects of GitHub, a page at a time.
 *
 * Assumed API: `createGithubAdapter({ client, now? }): SourceAdapter` of `./adapter.js`. An
 * `Installation` is `{ externalId, accountName }`, like the columns of `integration`. An
 * `ObjectRef` has the ids that a webhook gives: `{ kind: 'repository', repository }`,
 * `{ kind: 'pull-request', repository, pullRequest }` (its number) and
 * `{ kind: 'team', organization, team }`.
 */
import { describe, expect, it } from 'vitest';

import type { StubPull, StubRepository, StubTeam } from '../../__fixtures__/github-stub.js';
import type { ObjectRef } from '../types.js';
import {
  expectSourceError,
  installationOf,
  rejection,
  useGithub,
  type ClientOptions,
} from './__fixtures__/harness.js';
import { createGithubAdapter } from './adapter.js';

type Row = Record<string, unknown>;

const DAY = 24 * 60 * 60 * 1000;
const LIST = '/installation/repositories';
const KINDS = ['repository', 'pull-request', 'team'] as const;

const github = useGithub();
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString();
const { signal } = new AbortController();

function adapter(options?: ClientOptions) {
  return createGithubAdapter({ client: github.client(options), now: () => Date.now() });
}

function read(kind: string, options?: ClientOptions) {
  return adapter(options).readAll(installationOf(github.organization), kind, { signal });
}

async function pagesOf(pages: AsyncIterable<{ objects: unknown[] }>): Promise<Row[][]> {
  const all: Row[][] = [];
  for await (const { objects } of pages) all.push(objects as Row[]);
  return all;
}

const objectsOf = async (kind: string): Promise<Row[]> => (await pagesOf(read(kind))).flat();

const addRepository = (values?: Partial<StubRepository>): StubRepository =>
  github.stub.addRepository(github.organization.account, values);

const closed = (repository: StubRepository, days: number, values?: Partial<StubPull>): StubPull =>
  github.stub.addPull(repository, {
    state: 'closed',
    created_at: ago(400),
    closed_at: ago(days),
    updated_at: ago(days),
    ...values,
  });

describe('the adapter of GitHub (5.4)', () => {
  it('names its kind and the kinds of its objects', () => {
    expect(adapter().kind).toBe('github');
    expect([...adapter().objectKinds].sort()).toEqual([...KINDS].sort());
  });

  it('refuses a kind that it does not have', async () => {
    await rejection(pagesOf(read('issue')));
  });
});

describe('repositories (5.4)', () => {
  it('reads 250 in three pages, in order, and none of another account', async () => {
    const names = Array.from({ length: 250 }, () => addRepository().name);
    github.stub.addRepository(github.stub.addOrganization('foreign-example').account);
    const pages = await pagesOf(read('repository'));
    expect(pages.map((page) => page.length)).toEqual([100, 100, 50]);
    expect(pages.flat().map(({ name }) => name)).toEqual(names);
  });

  it('asks for a page only when it is needed', async () => {
    for (let index = 0; index < 101; index += 1) addRepository();
    for await (const { objects } of read('repository')) {
      expect(objects).toHaveLength(100);
      expect(github.stub.countRequests('GET', LIST)).toBe(1);
      break;
    }
  });

  it('never follows the next page to another host', async () => {
    addRepository();
    const hosts = new Set<string>();
    const fetchWithLink: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      hosts.add(url.origin);
      if (url.origin !== github.stub.url) return Response.json({ repositories: [] });
      const response = await fetch(input, init);
      const headers = new Headers(response.headers);
      headers.set('link', '<https://evil.example/installation/repositories?page=2>; rel="next"');
      return new Response(await response.text(), { status: response.status, headers });
    };
    // Refusing it and not using that address are both safe.
    await pagesOf(read('repository', { fetch: fetchWithLink })).catch(() => undefined);
    expect([...hosts]).toEqual([github.stub.url]);
  });
});

describe('pull requests (5.4)', () => {
  it('reads the open ones and those closed in the last 30 days', async () => {
    const repository = addRepository();
    const expected = [
      github.stub.addPull(repository, { created_at: ago(400), updated_at: ago(400) }),
      github.stub.addPull(repository),
      closed(repository, 29),
      closed(repository, 1, { merged_at: ago(1) }),
    ];
    closed(repository, 31);
    closed(repository, 60, { updated_at: ago(1) }); // a comment does not close it again
    const found = await objectsOf('pull-request');
    expect(found.map(({ id }) => id).sort()).toEqual(expected.map(({ id }) => id).sort());
  });

  /** `count` moments in the last two weeks, all different and not in order. */
  const moments = (count: number): string[] =>
    Array.from({ length: count }, (_, index) => ago((((index * 7) % count) * 14) / count));

  const newestFirst = (pulls: StubPull[]): number[] =>
    pulls
      .toSorted((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
      .map(({ id }) => id);

  const open = (repository: StubRepository, updated_at: string): StubPull =>
    github.stub.addPull(repository, { created_at: ago(400), updated_at });

  it('keeps the open ones first, up to 500 of a repository, and still reads the next one', async () => {
    const [busy, quiet] = [addRepository(), addRepository()];
    const done = moments(300).map((updated_at) => closed(busy, 20, { updated_at }));
    const opened = moments(300).map((updated_at) => open(busy, updated_at));
    const last = github.stub.addPull(quiet);
    const found = await objectsOf('pull-request');
    expect(found.map(({ id }) => id)).toEqual([
      ...newestFirst(opened),
      ...newestFirst(done).slice(0, 200),
      last.id,
    ]);
  });

  it('keeps the open ones that were updated last when they are more than 500', async () => {
    const repository = addRepository();
    const opened = moments(510).map((updated_at) => open(repository, updated_at));
    closed(repository, 0);
    const found = await objectsOf('pull-request');
    expect(found.map(({ id }) => id)).toEqual(newestFirst(opened).slice(0, 500));
  });

  it('skips a repository that disappears during the read, and goes on', async () => {
    const repositories = [addRepository(), addRepository(), addRepository()] as const;
    const [first, , third] = repositories.map((one) => github.stub.addPull(one).id);
    const { id, name } = repositories[1];
    const { login } = github.organization.account;
    github.fail({
      path: new RegExp(`^/(?:repositories/${String(id)}|repos/${login}/${name})/pulls`),
      failure: { kind: 'status', status: 404 },
    });
    expect((await objectsOf('pull-request')).map((pull) => pull['id'])).toEqual([first, third]);
  });

  it('gives each one its repository', async () => {
    const repository = addRepository({ name: 'lighthouse' });
    github.stub.addPull(repository);
    const [pull] = await objectsOf('pull-request');
    expect(pull?.['repository']).toMatchObject({
      id: repository.id,
      name: 'lighthouse',
      full_name: `${github.organization.account.login}/lighthouse`,
    });
  });
});

describe('teams (5.4)', () => {
  it('reads each one with the count of its members, over many pages', async () => {
    const teams = Array.from({ length: 101 }, (_, index) =>
      github.stub.addTeam(github.organization.account, { members_count: index }),
    );
    const found = await objectsOf('team');
    expect(found.map(({ id, members_count: count }) => [id, count])).toEqual(
      teams.map((team) => [team.id, team.members_count]),
    );
  });

  it('skips a team that disappears during the read, and goes on', async () => {
    const [first, second, third] = [1, 2, 3].map(
      () => github.stub.addTeam(github.organization.account).id,
    );
    github.fail({
      path: new RegExp(`/team/${String(second)}$`),
      failure: { kind: 'status', status: 404 },
    });
    expect((await objectsOf('team')).map(({ id }) => id)).toEqual([first, third]);
  });

  it('are an empty list for a personal account', async () => {
    github.organization.account.type = 'User';
    expect(await objectsOf('team')).toEqual([]);
  });

  it('are a failed read when an organization answers 404', async () => {
    github.fail({ path: /\/teams\b/, failure: { kind: 'status', status: 404 } });
    expectSourceError(await rejection(pagesOf(read('team'))), [
      'source_gone',
      'source_unavailable',
      'source_unauthorized',
    ]);
  });
});

describe('a read that fails is never the end (5.4)', () => {
  it('rejects at the second page, after the first', async () => {
    for (let index = 0; index < 101; index += 1) addRepository();
    github.fail({ path: /[?&]page=2(?:&|$)/, failure: { kind: 'status', status: 502 } });
    const sizes: number[] = [];
    const reading = (async () => {
      for await (const { objects } of read('repository')) sizes.push(objects.length);
    })();
    expectSourceError(await rejection(reading), 'source_unavailable');
    expect(sizes).toEqual([100]);
  });

  it.each([
    ['repository', LIST],
    ['pull-request', /\/pulls\b/],
    ['team', /\/teams\b/],
    ['team', /\/team\/\d+$/],
  ])('rejects for %s when %s fails or has another shape', async (kind, path) => {
    github.stub.addPull(addRepository());
    github.stub.addTeam(github.organization.account);
    const failWith = (status: number) => ({ path, failure: { kind: 'status', status } as const });
    const remove = github.stub.fail(failWith(500));
    expectSourceError(await rejection(pagesOf(read(kind))), 'source_unavailable');
    remove();
    github.fail(failWith(200)); // an object with only a message
    expectSourceError(await rejection(pagesOf(read(kind))), 'source_response_invalid');
  });

  it.each(
    (['Organization', 'User'] as const).flatMap((type) =>
      KINDS.flatMap((kind) => [
        { type, kind, how: 'removed' },
        { type, kind, how: 'suspended' },
      ]),
    ),
  )('rejects for $kind when the App of a $type is $how', async ({ type, kind, how }) => {
    const { organization, stub } = github;
    organization.account.type = type;
    stub.addPull(addRepository());
    const source = adapter();
    const again = () => pagesOf(source.readAll(installationOf(organization), kind, { signal }));
    await again(); // what it remembers of this read must not hide the change

    if (how === 'removed') stub.removeInstallation(organization.id);
    else organization.suspended_at = '2026-01-01T00:00:00Z';
    expectSourceError(await rejection(again()), 'source_unauthorized');
  });

  it.each(KINDS)('rejects for %s when it is aborted', async (kind) => {
    const pages = adapter().readAll(installationOf(github.organization), kind, {
      signal: AbortSignal.abort(),
    });
    await rejection(pagesOf(pages));
  });
});

describe('one object, after an event (5.4)', () => {
  function seed(): {
    refs: ObjectRef[];
    pull: StubPull;
    repository: StubRepository;
    team: StubTeam;
  } {
    const repository = addRepository();
    const pull = github.stub.addPull(repository);
    const team = github.stub.addTeam(github.organization.account, { members_count: 4 });
    const organization = github.organization.account.id;
    return {
      repository,
      pull,
      team,
      refs: [
        { kind: 'repository', repository: repository.id },
        { kind: 'pull-request', repository: repository.id, pullRequest: pull.number },
        { kind: 'team', organization, team: team.id },
      ],
    };
  }

  const readOne = (ref: ObjectRef) =>
    adapter().readOne(installationOf(github.organization), ref, { signal });

  it('reads it again, with what a full read gives it', async () => {
    const { refs, repository, pull, team } = seed();
    const [one, two, three] = await Promise.all(refs.map(readOne));
    expect(one).toMatchObject({ kind: 'repository', objects: [{ id: repository.id }] });
    expect(two).toMatchObject({
      kind: 'pull-request',
      objects: [{ id: pull.id, repository: { id: repository.id, name: repository.name } }],
    });
    expect(three).toMatchObject({ kind: 'team', objects: [{ id: team.id, members_count: 4 }] });
  });

  it('is gone when GitHub no longer has it', async () => {
    const { refs, repository } = seed();
    const { world } = github.stub;
    world.repositories.splice(world.repositories.indexOf(repository), 1);
    world.teams.pop();
    for (const ref of refs) expect(await readOne(ref)).toBe('gone');
  });

  it('is not gone when GitHub fails, or when the App is removed', async () => {
    const { refs } = seed();
    const remove = github.stub.fail({
      method: 'GET',
      path: /./,
      failure: { kind: 'status', status: 500 },
    });
    for (const ref of refs) expectSourceError(await rejection(readOne(ref)), 'source_unavailable');
    remove();
    github.stub.removeInstallation(github.organization.id);
    for (const ref of refs) expectSourceError(await rejection(readOne(ref)), 'source_unauthorized');
  });
});
