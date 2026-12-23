/**
 * Integration tests of tasks 6.1 and 6.2 of 004-integrations-sdk-core (design D5, D8): what a full
 * sync creates and updates, and the targets that arrive later. The scenarios are of
 * `specs/integrations/spec.md`.
 */
import type { EntityService } from '@tayzu/catalog';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  counts,
  countsOf,
  openSyncWorld,
  pullRequest,
  PULL_REQUESTS,
  REPOSITORIES,
  repository,
  TEAM,
} from './__fixtures__/sync-world.js';

const world = openSyncWorld();

beforeAll(() => world.prepare());
afterAll(() => world.close());

/** The entity service, with something that happens just before the first write. */
function beforeFirstWrite(act: () => Promise<unknown>): EntityService {
  const { entities } = world;
  let acted = false;
  const actOnce = async () => {
    if (acted) return;
    acted = true;
    await act();
  };
  return {
    ...entities,
    create: async (...args) => {
      await actOnce();
      return entities.create(...args);
    },
    upsert: async (...args) => {
      await actOnce();
      return entities.upsert(...args);
    },
  };
}

describe('creating and updating (task 6.1)', () => {
  it('Who changed it: the history has the integration as the author', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', [repository('api', { stars: 7 })], [repository('web')]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'succeeded', problems: [], problemCount: 0 });
    expect(report.reason).toBeUndefined();
    expect(countsOf(report, 'repository')).toEqual(counts({ created: 2 }));
    expect(await tenant.find('service', 'api')).toMatchObject({
      title: 'api',
      spec: { properties: { stars: 7, language: 'go', tags: ['core'] }, relations: {} },
      createdBy: github.actor,
      updatedBy: github.actor,
    });
    expect((await tenant.events()).slice(-2)).toEqual(
      ['api', 'web'].map((name) => ({
        action: 'created',
        actor_type: 'integration',
        actor_id: github.id,
        resource_identifier: name,
      })),
    );
    expect(await github.saysItCreated('service', 'api')).toBe(true);
  });

  it('Nothing changed: no entity has a new version and no event is recorded', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES, PULL_REQUESTS);
    github.source.set('repository', [repository('api'), repository('web', { language: null })]);
    github.source.set('pull-request', [pullRequest('pr-1', 'api')]);
    await github.sync();
    await tenant.edit('service', 'api', { icon: 'rocket', relations: { ownerTeam: TEAM } });
    const read = () =>
      Promise.all([
        tenant.find('service', 'api'),
        tenant.find('service', 'web'),
        tenant.find('pull_request', 'pr-1'),
        tenant.events(),
      ]);
    const before = await read();

    const report = await github.sync();

    expect(await read()).toEqual(before);
    expect(report.state).toBe('succeeded');
    expect(countsOf(report, 'repository')).toEqual(counts({ unchanged: 2 }));
    expect(countsOf(report, 'pull-request')).toEqual(counts({ unchanged: 1 }));
  });

  it('What people add stays, and the mapped values are those of the source', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', [repository('api')]);
    await github.sync();
    await tenant.edit('service', 'api', {
      title: 'Renamed by a person',
      icon: 'rocket',
      properties: { notes: 'Ask Ana', stars: 1000 },
      relations: { ownerTeam: TEAM },
    });
    github.source.set('repository', [repository('api', { title: 'The API', stars: 8 })]);

    const report = await github.sync();

    expect(countsOf(report, 'repository')).toEqual(counts({ updated: 1 }));
    const after = await tenant.find('service', 'api');
    expect(after).toMatchObject({ title: 'The API', icon: 'rocket', updatedBy: github.actor });
    expect(after?.spec).toEqual({
      properties: { stars: 8, language: 'go', tags: ['core'], notes: 'Ask Ana' },
      relations: { ownerTeam: TEAM },
    });
  });

  it('a mapped value that is null is removed from the entity', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES, PULL_REQUESTS);
    github.source.set('repository', [repository('api')]);
    github.source.set('pull-request', [pullRequest('pr-1', 'api')]);
    await github.sync();
    github.source.set('repository', [repository('api', { language: null })]);
    github.source.set('pull-request', [pullRequest('pr-1', null)]);

    await github.sync();

    expect((await tenant.find('service', 'api'))?.spec.properties).toEqual({
      stars: 1,
      tags: ['core'],
    });
    expect((await tenant.find('pull_request', 'pr-1'))?.spec.relations).toEqual({});
  });

  it('an entity that somebody else created is updated, and never counts as created', async () => {
    const tenant = await world.newTenant();
    await tenant.edit('service', 'api', { icon: 'rocket', properties: { notes: 'Ask Ana' } });
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', [repository('api', { stars: 8 })]);

    const report = await github.sync();

    expect(countsOf(report, 'repository')).toEqual(counts({ updated: 1 }));
    expect(await tenant.find('service', 'api')).toMatchObject({
      icon: 'rocket',
      spec: { properties: { notes: 'Ask Ana', stars: 8 } },
      createdBy: tenant.person,
      updatedBy: github.actor,
    });
    expect(await github.saysItCreated('service', 'api')).toBe(false);
  });

  it('an edit of a person at the same time is not lost', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', [repository('api')]);
    await github.sync();
    github.source.set('repository', [repository('api', { stars: 8 })]);

    const report = await github.sync({
      entities: beforeFirstWrite(() =>
        tenant.edit('service', 'api', { icon: 'rocket', properties: { notes: 'Ask Ana' } }),
      ),
    });

    expect(report).toMatchObject({ state: 'succeeded', problemCount: 0 });
    expect(await tenant.find('service', 'api')).toMatchObject({
      icon: 'rocket',
      spec: { properties: { notes: 'Ask Ana', stars: 8 } },
    });
  });

  it('an entity that a person creates at the same time keeps what they wrote', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', [repository('api', { stars: 8 })]);

    const report = await github.sync({
      entities: beforeFirstWrite(() =>
        tenant.edit('service', 'api', { icon: 'rocket', properties: { notes: 'Ask Ana' } }),
      ),
    });

    expect(report).toMatchObject({ state: 'succeeded', problemCount: 0 });
    expect(await tenant.find('service', 'api')).toMatchObject({
      icon: 'rocket',
      spec: { properties: { notes: 'Ask Ana', stars: 8 } },
      createdBy: tenant.person,
    });
    expect(await github.saysItCreated('service', 'api')).toBe(false);
  });
});

describe('targets that arrive later (task 6.2)', () => {
  it('A target that arrives later: both exist and are related', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(PULL_REQUESTS, REPOSITORIES);
    github.source.set('pull-request', [pullRequest('pr-1', 'api')]);
    github.source.set('repository', [repository('api')]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'succeeded', problems: [], problemCount: 0 });
    expect(countsOf(report, 'pull-request')).toEqual(counts({ created: 1 }));
    expect(countsOf(report, 'repository')).toEqual(counts({ created: 1 }));
    expect((await tenant.find('pull_request', 'pr-1'))?.spec.relations).toEqual({ service: 'api' });
  });

  it('a target that never arrives is a problem, and nothing of its entity is written', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(PULL_REQUESTS, REPOSITORIES);
    github.source.set('pull-request', [pullRequest('pr-1', 'api')]);
    github.source.set('repository', [repository('api')]);
    await github.sync();
    const before = await tenant.find('pull_request', 'pr-1');
    github.source.set('pull-request', [
      { ...pullRequest('pr-1', 'nowhere'), title: 'Moved' },
      pullRequest('pr-2', 'nowhere'),
      pullRequest('pr-3', 'api'),
    ]);

    const report = await github.sync();

    expect(report.state).toBe('with_problems');
    expect(report.problems).toEqual(
      ['pr-1', 'pr-2'].map((entity) => ({
        kind: 'pull-request',
        code: 'target_not_found',
        blueprint: 'pull_request',
        entity,
        field: 'relations.service',
      })),
    );
    expect(countsOf(report, 'pull-request')).toEqual(counts({ created: 1, failed: 2 }));
    expect(await tenant.find('pull_request', 'pr-1')).toEqual(before);
    expect(await tenant.identifiers('pull_request')).toEqual(['pr-1', 'pr-3']);
  });

  it('two new entities that point at each other exist and are related', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect({
      ...REPOSITORIES,
      relations: { dependsOn: '.dependsOn' },
    });
    github.source.set('repository', [
      repository('api', { dependsOn: 'web' }),
      repository('web', { dependsOn: 'api' }),
    ]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'succeeded', problems: [], problemCount: 0 });
    expect(countsOf(report, 'repository')).toEqual(counts({ created: 2 }));
    expect((await tenant.find('service', 'api'))?.spec.relations).toEqual({ dependsOn: 'web' });
    expect((await tenant.find('service', 'web'))?.spec.relations).toEqual({ dependsOn: 'api' });
  });

  it('two that need each other from the start are problems, as the catalog allows neither', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect({
      blueprint: '"half"',
      title: '.name',
      relations: { other: '.other' },
    });
    github.source.set('repository', [
      { name: 'left', other: 'right' },
      { name: 'right', other: 'left' },
    ]);

    const report = await github.sync();

    expect(report).toMatchObject({ state: 'with_problems', problemCount: 2 });
    for (const entity of ['left', 'right']) {
      expect(report.problems).toContainEqual({
        kind: 'repository',
        code: 'target_not_found',
        blueprint: 'half',
        entity,
        field: 'relations.other',
      });
    }
    expect(await tenant.identifiers('half')).toEqual([]);
  });
});
