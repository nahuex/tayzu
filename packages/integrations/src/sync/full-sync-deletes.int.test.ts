/**
 * Integration tests of tasks 6.3 and 6.4 of 004-integrations-sdk-core (design D5): what a full sync
 * deletes, and when it deletes nothing. The scenarios are of `specs/integrations/spec.md`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SourceError, type SourceErrorCode } from '../adapters/types.js';
import { MappingError } from '../mapping/mapping-error.js';
import {
  counts,
  countsOf,
  openSyncWorld,
  pullRequest,
  PULL_REQUESTS,
  REPOSITORIES,
  repositories,
  repository,
} from './__fixtures__/sync-world.js';

const world = openSyncWorld();

beforeAll(() => world.prepare());
afterAll(() => world.close());

/** An integration that already created these repositories. */
async function withRepositories(...names: readonly string[]) {
  const tenant = await world.newTenant();
  const github = await tenant.connect(REPOSITORIES);
  github.source.set(
    'repository',
    names.map((name) => repository(name)),
  );
  await github.sync();
  return { tenant, github };
}

describe('reconciliation (task 6.3)', () => {
  it('A repository that was deleted: its entity is deleted', async () => {
    const { tenant, github } = await withRepositories('api', 'web');
    github.source.set('repository', [repository('api')]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'succeeded', problems: [], problemCount: 0 });
    expect(countsOf(report, 'repository')).toEqual(counts({ unchanged: 1, deleted: 1 }));
    expect(await tenant.identifiers('service')).toEqual(['api']);
    expect((await tenant.events()).at(-1)).toEqual({
      action: 'deleted',
      actor_type: 'integration',
      actor_id: github.id,
      resource_identifier: 'web',
    });
  });

  it('a repository and its pull requests that are gone are deleted together', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES, PULL_REQUESTS);
    github.source.set('repository', [repository('api'), repository('web')]);
    github.source.set('pull-request', [pullRequest('pr-1', 'api'), pullRequest('pr-2', 'web')]);
    await github.sync();
    github.source.set('repository', [repository('web')]);
    github.source.set('pull-request', [pullRequest('pr-2', 'web')]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'succeeded', problemCount: 0 });
    expect(await tenant.identifiers('service')).toEqual(['web']);
    expect(await tenant.identifiers('pull_request')).toEqual(['pr-2']);
  });

  it('A page that moves: what only the second read sees stays, and the rest is deleted', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES, PULL_REQUESTS);
    const [open, other, gone] = ['pr-open', 'pr-other', 'pr-gone'].map((name) =>
      pullRequest(name, null),
    );
    github.source.set('repository', [repository('api')]);
    github.source.set('pull-request', [open, other, gone]);
    await github.sync();
    github.source.setReads('pull-request', [[other], []], [[other], [open]]);

    const report = await github.sync();

    expect(await tenant.identifiers('pull_request')).toEqual(['pr-open', 'pr-other']);
    expect(countsOf(report, 'pull-request').deleted).toBe(1);
    // Only the resources of the blueprint with something missing are read again.
    expect(github.source.timesRead('pull-request')).toBe(2);
    expect(github.source.timesRead('repository')).toBe(1);
  });

  it('reads once when nothing is missing', async () => {
    const { github } = await withRepositories('api');
    github.source.set('repository', [repository('api'), repository('web')]);

    await github.sync();

    expect(github.source.timesRead('repository')).toBe(1);
  });

  it.each(['a person', 'another integration'])(
    'An entity that %s created stays, after the integration updated it',
    async (author) => {
      const tenant = await world.newTenant();
      if (author === 'a person') {
        await tenant.edit('service', 'api');
      } else {
        const another = await tenant.connect(REPOSITORIES);
        another.source.set('repository', [repository('api')]);
        await another.sync();
      }
      const github = await tenant.connect(REPOSITORIES);
      github.source.set('repository', [repository('api', { stars: 8 })]);
      await github.sync();
      const before = await tenant.find('service', 'api');
      expect(before?.spec.properties.stars).toBe(8);
      github.source.set('repository', []);

      const report = await github.sync();

      expect(report).toMatchObject({ state: 'succeeded', problemCount: 0 });
      expect(await tenant.find('service', 'api')).toEqual(before);
    },
  );

  it.each([
    { when: 'before the integration sees it again', syncedAgain: false },
    { when: 'and the integration updated it since', syncedAgain: true },
  ])('A person created it again, $when: it stays', async ({ syncedAgain }) => {
    const { tenant, github } = await withRepositories('api');
    await tenant.remove('service', 'api');
    await tenant.edit('service', 'api');
    if (syncedAgain) await github.sync();
    const before = await tenant.find('service', 'api');
    github.source.set('repository', []);

    const report = await github.sync();

    expect(report.state).toBe('succeeded');
    expect(await tenant.find('service', 'api')).toEqual(before);
  });

  it('A person created it again, just after the integration created it: it stays', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', [repository('api')]);
    const recreate = async <Output>(output: Output) => {
      await tenant.remove('service', 'api');
      await tenant.edit('service', 'api');
      return output;
    };
    // The entity and the record that the integration created it are two writes: this is between them.
    await github.sync({
      entities: {
        ...world.entities,
        create: (...args) => world.entities.create(...args).then(recreate),
        upsert: (...args) => world.entities.upsert(...args).then(recreate),
      },
    });
    github.source.set('repository', []);

    await github.sync();

    expect(await tenant.find('service', 'api')).toMatchObject({ createdBy: tenant.person });
  });

  it('A locked entity that is no longer in the source stays, and is a problem', async () => {
    const { tenant, github } = await withRepositories('api', 'web', 'old');
    await tenant.edit('service', 'api', { properties: { locked: true } });
    const before = await tenant.find('service', 'api');
    github.source.set('repository', [repository('web')]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'with_problems', problemCount: 1 });
    expect(report.problems).toEqual([
      { kind: 'repository', code: 'entity_locked', blueprint: 'service', entity: 'api' },
    ]);
    expect(await tenant.find('service', 'api')).toEqual(before);
    expect(await tenant.identifiers('service')).toEqual(['api', 'web']);
  });

  it.each([
    { change: 'locks', parts: { properties: { locked: true } } },
    { change: 'changes', parts: { properties: { notes: 'Still in use' } } },
  ])('an entity that a person $change just before its delete stays', async ({ parts }) => {
    const { tenant, github } = await withRepositories('api', 'web');
    github.source.set('repository', [repository('web')]);
    let edited: unknown;

    const report = await github.sync({
      entities: {
        ...world.entities,
        delete: async (...args) => {
          edited ??= await tenant.edit('service', 'api', parts);
          return world.entities.delete(...args);
        },
      },
    });

    expect(edited).toBeDefined();
    expect(countsOf(report, 'repository').deleted).toBe(0);
    expect(await tenant.find('service', 'api')).toMatchObject({
      spec: parts,
      updatedBy: tenant.person,
    });
  });

  it('A blueprint that leaves the mapping: its entities stay', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES, PULL_REQUESTS);
    github.source.set('repository', [repository('api'), repository('web')]);
    github.source.set('pull-request', [pullRequest('pr-1', null)]);
    await github.sync();
    github.remap(REPOSITORIES);
    github.source.set('repository', [repository('api')]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'succeeded', problemCount: 0 });
    expect(await tenant.identifiers('pull_request')).toEqual(['pr-1']);
    // The blueprints that the mapping still names are reconciled.
    expect(await tenant.identifiers('service')).toEqual(['api']);
  });

  it('an entity that another one needs stays, and is a problem', async () => {
    const { tenant, github } = await withRepositories('api', 'web', 'old');
    await tenant.edit('deployment', 'production', { relations: { service: 'api' } });
    const before = await Promise.all([
      tenant.find('service', 'api'),
      tenant.find('deployment', 'production'),
    ]);
    github.source.set('repository', [repository('web')]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'with_problems', problemCount: 1 });
    expect(report.problems).toEqual([
      { kind: 'repository', code: 'entity_in_use', blueprint: 'service', entity: 'api' },
    ]);
    expect(
      await Promise.all([tenant.find('service', 'api'), tenant.find('deployment', 'production')]),
    ).toEqual(before);
    expect(await tenant.identifiers('service')).toEqual(['api', 'web']);
  });

  it('An object that the mapping cannot read any more: it stays as it was, a problem', async () => {
    const { tenant, github } = await withRepositories('api', 'web');
    const before = await tenant.find('service', 'api');
    github.source.set('repository', [repository('api', { title: 'New', stars: 'many' })]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'with_problems', problemCount: 1 });
    expect(report.problems).toEqual([
      {
        kind: 'repository',
        code: 'expression_failed',
        blueprint: 'service',
        entity: 'api',
        field: 'properties.stars',
      },
    ]);
    expect(await tenant.find('service', 'api')).toEqual(before);
    // The one that is really gone is deleted.
    expect(await tenant.identifiers('service')).toEqual(['api']);
  });

  it('every entity of an object stays when the mapping cannot read one of them', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect({
      blueprint: '"service"',
      itemsToParse: '.parts',
      identifier: '.item.name',
      title: '.item.name',
      properties: { stars: '.item.stars | tonumber' },
    });
    const parts = (stars: unknown) => [
      { name: 'one', stars: 1 },
      { name: 'two', stars },
    ];
    github.source.set('repository', [{ parts: parts(2) }]);
    await github.sync();
    github.source.set('repository', [{ parts: parts('many') }]);

    const report = await github.sync();

    expect(report.state).toBe('with_problems');
    expect(await tenant.identifiers('service')).toEqual(['one', 'two']);
  });

  it('two resources of the same blueprint do not delete what the other one created', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(
      { ...REPOSITORIES, query: '.language == "go"' },
      { ...REPOSITORIES, query: '.language == "rust"' },
    );
    const [go, rust] = [repository('go-1'), repository('rust-1', { language: 'rust' })];
    github.source.set('repository', [go, rust, repository('go-2')]);
    await github.sync();
    github.source.set('repository', [go, rust]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'succeeded', problemCount: 0 });
    expect(await tenant.identifiers('service')).toEqual(['go-1', 'rust-1']);
  });

  it('an entity that a live event wrote during the sync was seen, so it stays', async () => {
    const { tenant, github } = await withRepositories('api');
    github.source.onPage = ({ read }) => (read === 1 ? github.seeEverythingNow() : undefined);
    github.source.set('repository', [repository('web')]);

    await github.sync();

    expect(await tenant.identifiers('service')).toEqual(['api', 'web']);
  });
});

describe('when it deletes nothing (task 6.4)', () => {
  /** Two repositories and two pull requests, and then one of each is gone. */
  async function withOneOfEachGone() {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES, PULL_REQUESTS);
    const [kept, gone] = [pullRequest('pr-1', null), pullRequest('pr-2', null)];
    github.source.set('repository', [repository('api'), repository('web')]);
    github.source.set('pull-request', [kept, gone]);
    await github.sync();
    github.source.set('repository', [repository('api')]);
    github.source.set('pull-request', [kept], []);
    const expectNothingDeleted = async () => {
      expect(await tenant.identifiers('service')).toEqual(['api', 'web']);
      expect(await tenant.identifiers('pull_request')).toEqual(['pr-1', 'pr-2']);
    };
    return { github, expectNothingDeleted };
  }

  const CODES: readonly SourceErrorCode[] = [
    'source_unavailable',
    'source_unauthorized',
    'source_rate_limited',
  ];

  describe.each(CODES)('A read that fails, with %s', (code) => {
    it.each([{ acceptDeletions: false }, { acceptDeletions: true }])(
      'deletes nothing of any kind and says why, %o',
      async ({ acceptDeletions }) => {
        const { github, expectNothingDeleted } = await withOneOfEachGone();
        github.source.failAt({ kind: 'pull-request', read: 1, page: 2 }, new SourceError(code));

        const report = await github.sync({ acceptDeletions });

        expect(report).toMatchObject({ state: 'with_problems', reason: code });
        expect(report.problems).toContainEqual(
          expect.objectContaining({ kind: 'pull-request', code }),
        );
        await expectNothingDeleted();
      },
    );
  });

  it('deletes nothing when the second read fails', async () => {
    const { github, expectNothingDeleted } = await withOneOfEachGone();
    github.source.failAt(
      { kind: 'pull-request', read: 2, page: 1 },
      new SourceError('source_unavailable'),
    );

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'with_problems', reason: 'source_unavailable' });
    await expectNothingDeleted();
  });

  it('deletes nothing when the mapping fails for a whole page', async () => {
    const { github, expectNothingDeleted } = await withOneOfEachGone();
    const { evaluator } = world;

    const report = await github.sync({
      evaluator: {
        ...evaluator,
        evaluate: (resource, objects) =>
          resource.kind === 'pull-request'
            ? Promise.reject(new MappingError('mapping_timeout'))
            : evaluator.evaluate(resource, objects),
      },
    });

    expect(report).toMatchObject({ state: 'with_problems', reason: 'mapping_timeout' });
    await expectNothingDeleted();
  });

  it.each([{ acceptDeletions: false }, { acceptDeletions: true }])(
    'deletes nothing when a blueprint of the mapping does not exist, %o',
    async ({ acceptDeletions }) => {
      const { github, expectNothingDeleted } = await withOneOfEachGone();
      github.remap(REPOSITORIES, PULL_REQUESTS, { blueprint: '"ghost"', title: '.name' });

      const report = await github.sync({ acceptDeletions });

      expect(report).toMatchObject({ state: 'with_problems', reason: 'blueprint_not_found' });
      await expectNothingDeleted();
    },
  );

  it('deletes nothing when an object with a problem has no identifier either', async () => {
    const { github, expectNothingDeleted } = await withOneOfEachGone();
    github.source.set('repository', [repository('api'), { ...repository('web'), name: null }]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'with_problems', reason: 'object_not_identified' });
    await expectNothingDeleted();
  });

  describe('Too many deletions', () => {
    async function withRepositoriesLeft(created: number, left: number) {
      const tenant = await world.newTenant();
      const github = await tenant.connect(REPOSITORIES);
      github.source.set('repository', repositories(created));
      await github.sync();
      github.source.set('repository', repositories(left));
      return { tenant, github };
    }

    it('deletes nothing, says how many, and a sync that accepts it deletes them', async () => {
      const { tenant, github } = await withRepositoriesLeft(12, 5);

      const report = await github.sync();

      expect(report).toMatchObject({ state: 'with_problems', reason: 'too_many_deletions' });
      expect(report.counts.repository?.held).toBe(7);
      expect(countsOf(report, 'repository').deleted).toBe(0);
      expect(await tenant.identifiers('service')).toHaveLength(12);

      const accepted = await github.sync({ acceptDeletions: true });

      expect(accepted.state).toBe('succeeded');
      expect(accepted.reason).toBeUndefined();
      expect(countsOf(accepted, 'repository').deleted).toBe(7);
      expect(await tenant.identifiers('service')).toHaveLength(5);
    });

    it.each([
      { created: 12, left: 6, why: 'half is not more than half' },
      { created: 3, left: 1, why: 'a small organization can lose two' },
      { created: 5, left: 0, why: 'five can always go' },
    ])('deletes them from $created to $left: $why', async ({ created, left }) => {
      const { tenant, github } = await withRepositoriesLeft(created, left);

      const report = await github.sync();

      expect(report.state).toBe('succeeded');
      expect(await tenant.identifiers('service')).toHaveLength(left);
    });

    it('six of six is too many', async () => {
      const { tenant, github } = await withRepositoriesLeft(6, 0);

      expect((await github.sync()).reason).toBe('too_many_deletions');
      expect(await tenant.identifiers('service')).toHaveLength(6);
    });

    it('counts only what the integration created, not what it updates', async () => {
      const tenant = await world.newTenant();
      const github = await tenant.connect(REPOSITORIES);
      const ofPeople = repositories(10).map((each) => ({ ...each, name: `person-${each.name}` }));
      for (const { name } of ofPeople) await tenant.edit('service', name);
      github.source.set('repository', [...ofPeople, ...repositories(8)]);
      await github.sync();
      github.source.set('repository', [...ofPeople, ...repositories(2)]);

      const report = await github.sync();

      expect(report.reason).toBe('too_many_deletions');
      expect(report.counts.repository?.held).toBe(6);
      expect(await tenant.identifiers('service')).toHaveLength(18);
    });
  });
});
