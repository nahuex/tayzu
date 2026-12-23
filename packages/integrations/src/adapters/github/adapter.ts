/** Reads repositories, pull requests and teams of an installation of GitHub (004 design D1, D5, D6). */
import {
  SourceError,
  type Installation,
  type ObjectPage,
  type ObjectRef,
  type SourceAdapter,
} from '../types.js';
import type { GithubClient } from './client.js';
import { GITHUB_DEFAULTS, GITHUB_OBJECT_KINDS } from './defaults.js';
import { fromEvent } from './events.js';
import { invalidAnswer, readIdentified, readObject, readTime, type JsonObject } from './shape.js';

const PAGE_SIZE = 100;
const MAX_PULLS = 500;
const CLOSED_PULLS_MS = 30 * 24 * 60 * 60 * 1000;

type Identified = ReturnType<typeof readIdentified>;

export interface GithubAdapterOptions {
  readonly client: GithubClient;
  readonly now?: () => number;
}

/** One installation, for the length of one read. */
interface Reading {
  readonly installationId: string;
  readonly signal: AbortSignal;
}

const isGone = (error: unknown): boolean =>
  error instanceof SourceError && error.code === 'source_gone';

/** The repository where the pull request is, which GitHub puts inside `base`. */
function withRepository(pull: JsonObject): JsonObject {
  return { ...pull, repository: readIdentified(readObject(pull['base'])['repo']) };
}

type Reader = (reading: Reading) => AsyncGenerator<JsonObject[]>;

export function createGithubAdapter({
  client,
  now = Date.now,
}: GithubAdapterOptions): SourceAdapter {
  async function getOne({ installationId, signal }: Reading, path: string): Promise<Identified> {
    return readIdentified((await client.get(installationId, path, { signal })).data);
  }

  async function* listPages(
    { installationId, signal }: Reading,
    path: string,
    { query = {}, field }: { query?: Record<string, string>; field?: string } = {},
  ): AsyncGenerator<Identified[]> {
    for (let page = 1; ; page += 1) {
      const search = new URLSearchParams({
        ...query,
        per_page: String(PAGE_SIZE),
        page: String(page),
      });
      const { data, hasNext } = await client.get(installationId, `${path}?${search.toString()}`, {
        signal,
      });
      const list = field === undefined ? data : readObject(data)[field];
      if (!Array.isArray(list)) throw invalidAnswer();
      // Neither the end nor a reason to ask for ever.
      if (hasNext && list.length === 0) throw invalidAnswer();
      yield list.map(readIdentified);
      if (!hasNext) return;
    }
  }

  const repositoryPages = (reading: Reading): AsyncGenerator<Identified[]> =>
    listPages(reading, '/installation/repositories', { field: 'repositories' });

  async function* pullPagesOf(reading: Reading, repository: number): AsyncGenerator<JsonObject[]> {
    const since = now() - CLOSED_PULLS_MS;
    let left = MAX_PULLS;
    for (const state of ['open', 'closed'] as const) {
      const pages = listPages(reading, `/repositories/${String(repository)}/pulls`, {
        query: { state, sort: 'updated', direction: 'desc' },
      });
      for await (const page of pages) {
        const wanted =
          state === 'open' ? page : page.filter((pull) => readTime(pull['closed_at']) >= since);
        const objects = wanted.slice(0, left).map(withRepository);
        left -= objects.length;
        yield objects;
        if (left === 0) return;
        // Closing updates it, so every one after this was closed before too.
        const last = page.at(-1);
        if (state === 'closed' && last !== undefined && readTime(last['updated_at']) < since) break;
      }
    }
  }

  async function* pullPages(reading: Reading): AsyncGenerator<JsonObject[]> {
    for await (const repositories of repositoryPages(reading)) {
      for (const { id } of repositories) {
        try {
          yield* pullPagesOf(reading, id);
        } catch (error: unknown) {
          // The repository disappeared during the read.
          if (!isGone(error)) throw error;
        }
      }
    }
  }

  /** The list has no count of members, so each team is read alone. */
  const getTeam = (reading: Reading, organization: number, team: number): Promise<Identified> =>
    getOne(reading, `/organizations/${String(organization)}/team/${String(team)}`);

  async function* teamPages(reading: Reading): AsyncGenerator<JsonObject[]> {
    const { installationId, signal } = reading;
    // Asked each time: a removed App must not look like a personal account, which has no teams.
    const account = await client.account(installationId, { signal });
    if (account.type === 'User') return;
    for await (const page of listPages(reading, `/organizations/${String(account.id)}/teams`)) {
      const teams: JsonObject[] = [];
      for (const { id } of page) {
        try {
          teams.push(await getTeam(reading, account.id, id));
        } catch (error: unknown) {
          if (!isGone(error)) throw error;
        }
      }
      yield teams;
    }
  }

  const readers = new Map<string, Reader>(
    Object.entries({
      repository: repositoryPages,
      'pull-request': pullPages,
      team: teamPages,
    } satisfies Record<(typeof GITHUB_OBJECT_KINDS)[number], Reader>),
  );

  async function readRef(reading: Reading, ref: ObjectRef): Promise<JsonObject> {
    switch (ref.kind) {
      case 'repository':
        return await getOne(reading, `/repositories/${String(ref.repository)}`);
      case 'pull-request': {
        const path = `/repositories/${String(ref.repository)}/pulls/${String(ref.pullRequest)}`;
        return withRepository(await getOne(reading, path));
      }
      case 'team':
        return await getTeam(reading, ref.organization, ref.team);
    }
  }

  const readingOf = ({ externalId }: Installation, signal: AbortSignal): Reading => ({
    installationId: externalId,
    signal,
  });

  return {
    kind: 'github',
    objectKinds: GITHUB_OBJECT_KINDS,
    defaults: GITHUB_DEFAULTS,
    fromEvent,
    readAll: async function* (installation, kind, { signal }): AsyncGenerator<ObjectPage> {
      const reader = readers.get(kind);
      if (reader === undefined) throw new Error('GitHub does not have this kind of object');
      for await (const objects of reader(readingOf(installation, signal))) yield { kind, objects };
    },
    readOne: async (installation, ref, { signal }) => {
      try {
        return { kind: ref.kind, objects: [await readRef(readingOf(installation, signal), ref)] };
      } catch (error: unknown) {
        if (isGone(error)) return 'gone';
        throw error;
      }
    },
  };
}
