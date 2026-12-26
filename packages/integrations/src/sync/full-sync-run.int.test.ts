/**
 * Integration tests of tasks 6.5 and 6.6 of 004-integrations-sdk-core (design D5, D8): the
 * isolation of a run, when it stops, and its problems and counts. The scenarios are of
 * `specs/integrations/spec.md`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SourceError } from '../adapters/types.js';
import { MARKER } from '../mapping/__fixtures__/mapping.js';
import {
  counts,
  countsOf,
  openSyncWorld,
  pullRequest,
  PULL_REQUESTS,
  REPOSITORIES,
  repository,
} from './__fixtures__/sync-world.js';

const world = openSyncWorld();

beforeAll(() => world.prepare());
afterAll(() => world.close());

describe('the isolation (task 6.5)', () => {
  it('Two organizations with the same names: each has its own', async () => {
    const [one, two] = await Promise.all([world.newTenant(), world.newTenant()]);
    const [ofOne, ofTwo] = await Promise.all([
      one.connect(REPOSITORIES),
      two.connect(REPOSITORIES),
    ]);
    ofOne.source.set('repository', [repository('api', { title: 'One' }), repository('web')]);
    ofTwo.source.set('repository', [repository('api', { title: 'Two' }), repository('web')]);

    const reports = await Promise.all([ofOne.sync(), ofTwo.sync()]);

    for (const report of reports) {
      expect(report.state).toBe('succeeded');
      expect(countsOf(report, 'repository')).toEqual(counts({ created: 2 }));
    }
    expect(await one.find('service', 'api')).toMatchObject({
      title: 'One',
      createdBy: ofOne.actor,
    });
    const read = () =>
      Promise.all([two.find('service', 'api'), two.find('service', 'web'), two.events()]);
    const before = await read();
    expect(before[0]).toMatchObject({ title: 'Two', createdBy: ofTwo.actor });

    // One changes a repository and loses the other. Nothing of the second organization moves.
    ofOne.source.set('repository', [repository('api', { title: 'Changed' })]);
    const report = await ofOne.sync();

    expect(countsOf(report, 'repository')).toEqual(counts({ updated: 1, deleted: 1 }));
    expect(await one.identifiers('service')).toEqual(['api']);
    expect(await read()).toEqual(before);
    expect(await ofTwo.saysItCreated('service', 'web')).toBe(true);
  });

  it('a target of another organization is a target that does not exist', async () => {
    const [one, two] = await Promise.all([world.newTenant(), world.newTenant()]);
    await two.edit('service', 'theirs');
    const github = await one.connect(PULL_REQUESTS);
    github.source.set('pull-request', [pullRequest('pr-1', 'theirs')]);

    const report = await github.sync();

    expect(report.problems).toMatchObject([{ code: 'target_not_found', entity: 'pr-1' }]);
    expect(await one.identifiers('pull_request')).toEqual([]);
  });

  it('An organization that is being deleted: nothing is read and nothing is written', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', [repository('api')]);
    const before = await tenant.events();

    const report = await github.sync({ mayContinue: () => false });

    expect(report.state).toBe('aborted');
    expect(github.source.pagesRead).toEqual([]);
    expect(await tenant.events()).toEqual(before);
  });
});

describe('a run that has to stop', () => {
  it('stops before its next page, and keeps what it wrote', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES, PULL_REQUESTS);
    github.source.set('repository', [repository('api')], [repository('web')]);
    github.source.set('pull-request', [pullRequest('pr-1', null)]);

    const report = await github.sync({
      mayContinue: () => github.source.pagesRead.length === 0,
    });

    expect(report.state).toBe('aborted');
    expect(github.source.pagesRead).toEqual([{ kind: 'repository', read: 1, page: 1 }]);
    expect(await tenant.identifiers('service')).toEqual(['api']);
    expect(await tenant.identifiers('pull_request')).toEqual([]);
  });

  it('deletes nothing when it may not continue after its last page', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', [repository('api'), repository('web')]);
    await github.sync();
    github.source.set('repository', [repository('api')]);

    const report = await github.sync({
      mayContinue: () => github.source.timesRead('repository') < 2,
    });

    expect(report.state).toBe('aborted');
    expect(await tenant.identifiers('service')).toEqual(['api', 'web']);
  });

  it('reads and writes nothing when its signal is already aborted', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', [repository('api')]);

    const report = await github.sync({ signal: AbortSignal.abort() });

    expect(report.state).toBe('aborted');
    expect(github.source.pagesRead).toEqual([]);
    expect(await tenant.identifiers('service')).toEqual([]);
  });

  it('an abort while it reads is not a failed read, and deletes nothing', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES, PULL_REQUESTS);
    github.source.set('repository', [repository('api'), repository('old')]);
    await github.sync();
    const controller = new AbortController();
    github.source.set('repository', [repository('api'), repository('web')], [repository('late')]);
    github.source.onPage = ({ page }) => {
      if (page === 2) controller.abort();
    };

    const report = await github.sync({ signal: controller.signal });

    expect(report.state).toBe('aborted');
    expect(github.source.timesRead('pull-request')).toBe(0);
    expect(await tenant.identifiers('service')).toEqual(['api', 'old', 'web']);
  });
});

describe('a run that has to wait, or that takes too long (design D7, Q15)', () => {
  const RETRY_AT = Date.now() + 50 * 60_000;

  /** A second run: `old` is gone, `late` is in the last page. */
  async function secondRun() {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES, PULL_REQUESTS);
    github.source.set('repository', [repository('old')]);
    await github.sync();
    github.source.set('repository', [repository('api')], [repository('web')], [repository('late')]);
    return { tenant, github };
  }

  it.each([
    { kind: 'pull-request', read: 1, page: 1 },
    // Before it deletes.
    { kind: 'repository', read: 2, page: 1 },
  ])('rejects with the time of the source, and deletes nothing: %o', async (at) => {
    const { tenant, github } = await secondRun();
    github.source.failAt(at, new SourceError('source_rate_limited', RETRY_AT));

    const error: unknown = await github.sync({ mayWait: true }).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(SourceError);
    expect(error).toMatchObject({ code: 'source_rate_limited', retryAt: RETRY_AT });
    expect(await tenant.identifiers('service')).toEqual(['api', 'late', 'old', 'web']);
  });

  it.each([
    { mayWait: false, retryAt: RETRY_AT },
    { mayWait: true, retryAt: undefined },
  ])('the resource fails as with any other error: %o', async ({ mayWait, retryAt }) => {
    const { tenant, github } = await secondRun();
    github.source.failAt(
      { kind: 'pull-request', read: 1, page: 1 },
      new SourceError('source_rate_limited', retryAt),
    );

    const report = await github.sync({ mayWait });

    expect(report).toMatchObject({ state: 'with_problems', reason: 'source_rate_limited' });
    expect(report.problems).toMatchObject([{ kind: 'pull-request', code: 'source_rate_limited' }]);
    expect(await tenant.identifiers('service')).toEqual(['api', 'late', 'old', 'web']);
  });

  it('stops when its time is over, and what it wrote stays', async () => {
    const { tenant, github } = await secondRun();

    const report = await github.sync({ deadline: () => github.source.pagesRead.length >= 2 });

    expect(report).toMatchObject({ state: 'failed', reason: 'sync_too_long' });
    expect(github.source.pagesRead).toHaveLength(2);
    const names = await tenant.identifiers('service');
    expect(names).toEqual(expect.arrayContaining(['api', 'old']));
    expect(names).not.toContain('late');
  });

  it.each([1, 2])('deletes nothing when its time is over in its read %i', async (read) => {
    const { tenant, github } = await secondRun();

    const report = await github.sync({
      acceptDeletions: true,
      deadline: () => github.source.timesRead('repository') >= read,
    });

    expect(report).toMatchObject({ state: 'failed', reason: 'sync_too_long' });
    expect(await tenant.identifiers('service')).toContain('old');
  });

  it('says that it took too long, also when a resource failed before', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(PULL_REQUESTS, REPOSITORIES);
    github.source.set('repository', [repository('api')]);
    github.source.failAt(
      { kind: 'pull-request', read: 1, page: 1 },
      new SourceError('source_unavailable'),
    );

    const report = await github.sync({
      deadline: () => github.source.timesRead('repository') > 0,
    });

    expect(report).toMatchObject({ state: 'failed', reason: 'sync_too_long' });
  });
});

describe('the problems and counts of a run (task 6.6)', () => {
  it('A run with problems: the kind, the object, the field and a reason of each', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', [
      repository('no-number', { stars: MARKER }),
      repository('bad-tag', { tags: ['core', { text: MARKER }] }),
      repository('good', { title: MARKER }),
    ]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'with_problems', problemCount: 2 });
    expect(report.problems).toEqual([
      {
        kind: 'repository',
        code: 'expression_failed',
        blueprint: 'service',
        entity: 'no-number',
        field: 'properties.stars',
      },
      // The catalog refused it. Its field is the one of the mapping, not a place inside the value.
      {
        kind: 'repository',
        code: 'entity_invalid',
        blueprint: 'service',
        entity: 'bad-tag',
        field: 'properties.tags',
      },
    ]);
    expect(countsOf(report, 'repository')).toEqual(counts({ created: 1, failed: 2 }));
    expect(await tenant.identifiers('service')).toEqual(['good']);
    expect(JSON.stringify(report)).not.toContain(MARKER);
  });

  it('A locked entity stays as it was, and is a problem of the run', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', [repository('api')]);
    await github.sync();
    await tenant.edit('service', 'api', { properties: { locked: true } });
    const before = await tenant.find('service', 'api');
    github.source.set('repository', [repository('api', { stars: 8 }), repository('web')]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'with_problems', problemCount: 1 });
    expect(report.problems).toEqual([
      { kind: 'repository', code: 'entity_locked', blueprint: 'service', entity: 'api' },
    ]);
    expect(countsOf(report, 'repository')).toEqual(counts({ created: 1, failed: 1 }));
    expect(await tenant.find('service', 'api')).toEqual(before);
  });

  it('keeps 100 problems and counts them all', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    const broken = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) =>
        repository(`broken-${String(from + index)}`, { stars: 'many' }),
      );
    github.source.set('repository', broken(0, 60), broken(60, 45));

    const report = await github.sync();

    expect(report.state).toBe('with_problems');
    expect(report.problems).toHaveLength(100);
    expect(report.problemCount).toBe(105);
    expect(countsOf(report, 'repository')).toEqual(counts({ failed: 105 }));
  });

  it('a blueprint that does not exist is one problem of its resource', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect({ blueprint: '"ghost"', title: '.name' }, PULL_REQUESTS);
    github.source.set('repository', [repository('api'), repository('web')]);
    github.source.set('pull-request', [pullRequest('pr-1', null)]);

    const report = await github.sync();

    expect(report).toMatchObject({
      state: 'with_problems',
      reason: 'blueprint_not_found',
      problemCount: 1,
    });
    expect(report.problems).toEqual([
      { kind: 'repository', code: 'blueprint_not_found', blueprint: 'ghost' },
    ]);
    expect(await tenant.identifiers('pull_request')).toEqual(['pr-1']);
  });

  it('fails when no resource could be read', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES, PULL_REQUESTS);
    for (const kind of ['repository', 'pull-request']) {
      github.source.failAt({ kind, read: 1, page: 1 }, new SourceError('source_unauthorized'));
    }

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'failed', reason: 'source_unauthorized' });
  });

  it('has problems, and goes on, when only one resource could not be read', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(PULL_REQUESTS, REPOSITORIES);
    github.source.failAt(
      { kind: 'pull-request', read: 1, page: 1 },
      new SourceError('source_unavailable'),
    );
    github.source.set('repository', [repository('api')]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'with_problems', reason: 'source_unavailable' });
    expect(await tenant.identifiers('service')).toEqual(['api']);
  });
});
