/**
 * Unit tests for task 5.5 of openspec/changes/archive/2026-12-26-004-integrations-sdk-core (design D1, D3): the
 * default blueprints and mapping, over the objects that the adapter reads from the stub.
 *
 * Blueprints and entities are checked with the catalog's own validation. The spec names what a
 * `githubRepository` has; the property names of the three blueprints are fixed here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseBlueprintDefinition } from '../../../../catalog/src/domain/blueprint-definition.js';
import { compileEntityValidator } from '../../../../catalog/src/domain/entity-validator.js';
import { parseEntityIdentifier } from '../../../../catalog/src/domain/identifiers.js';
import { createEvaluator, type Evaluator } from '../../mapping/evaluator.js';
import { parseMapping } from '../../mapping/parse.js';
import type { ObjectRef } from '../types.js';
import { installationOf, useGithub } from './__fixtures__/harness.js';
import { createGithubAdapter } from './adapter.js';

const github = useGithub();
const { signal } = new AbortController();

let evaluator: Evaluator;
beforeAll(() => {
  evaluator = createEvaluator({});
});
afterAll(async () => {
  await evaluator.close();
});

const adapter = () => createGithubAdapter({ client: github.client(), now: () => Date.now() });
const account = () => github.organization.account;
const defaultMapping = () =>
  parseMapping(adapter().defaults.mapping, { kinds: adapter().objectKinds });
const blueprints = () =>
  adapter().defaults.blueprints.map((blueprint) => parseBlueprintDefinition(blueprint));

/** The entities of `objects`, all of them valid for the catalog and with no problem. */
async function entitiesOf(kind: string, objects: unknown[]) {
  const entities = [];
  for (const resource of defaultMapping().resources.filter((one) => one.kind === kind)) {
    for (const result of await evaluator.evaluate(resource, objects)) {
      expect(result.problems).toEqual([]);
      entities.push(...result.entities);
    }
  }
  for (const entity of entities) {
    parseEntityIdentifier(entity.identifier, '/identifier');
    const blueprint = blueprints().find(({ identifier }) => identifier === entity.blueprint);
    if (blueprint === undefined) throw new Error('the entity has no default blueprint');
    // `null` removes a property (design D3), so the catalog never sees it.
    const present = Object.entries(entity.properties).filter(([, value]) => value !== null);
    compileEntityValidator(blueprint.schema).validate(Object.fromEntries(present));
  }
  return entities;
}

/** What a full read gives for a kind, through the default mapping. */
async function synced(kind: string, organization = github.organization) {
  const objects: unknown[] = [];
  const pages = adapter().readAll(installationOf(organization), kind, { signal });
  for await (const page of pages) objects.push(...page.objects);
  return await entitiesOf(kind, objects);
}

describe('the default blueprints (5.5)', () => {
  it('are three, valid for the catalog, and each target comes first', () => {
    const seen: string[] = [];
    for (const { identifier, relations } of blueprints()) {
      seen.push(identifier);
      for (const { target } of Object.values(relations)) expect(seen).toContain(target);
    }
    expect(seen.sort()).toEqual(['githubPullRequest', 'githubRepository', 'githubTeam']);
  });

  it('have every property and relation that the mapping writes', () => {
    const defined = new Map(blueprints().map((one) => [one.identifier, one]));
    const { mapping } = adapter().defaults as unknown as {
      mapping: {
        resources: {
          port: {
            entity: {
              mappings: { blueprint: string; properties?: object; relations?: object };
            };
          };
        }[];
      };
    };
    for (const { port } of mapping.resources) {
      const { blueprint, properties = {}, relations = {} } = port.entity.mappings;
      const target = defined.get(JSON.parse(blueprint) as string);
      expect(Object.keys(target?.schema.properties ?? {})).toEqual(
        expect.arrayContaining(Object.keys(properties)),
      );
      expect(Object.keys(target?.relations ?? {})).toEqual(
        expect.arrayContaining(Object.keys(relations)),
      );
    }
  });
});

describe('The default mapping (5.5)', () => {
  it('is a valid mapping of the three kinds, and compiles', async () => {
    const mapping = defaultMapping();
    expect(new Set(mapping.resources.map(({ kind }) => kind))).toEqual(
      new Set(['repository', 'pull-request', 'team']),
    );
    await expect(evaluator.check(mapping)).resolves.not.toThrow();
  });

  it('gives a githubRepository its name, description, language, visibility, address and default branch', async () => {
    github.stub.addRepository(account(), {
      name: 'lighthouse',
      description: 'It shines',
      language: 'Go',
      visibility: 'internal',
      default_branch: 'trunk',
    });
    const [entity, ...rest] = await synced('repository');
    expect(rest).toEqual([]);
    expect(entity).toMatchObject({
      blueprint: 'githubRepository',
      title: 'lighthouse',
      properties: {
        description: 'It shines',
        language: 'Go',
        visibility: 'internal',
        url: `${github.stub.url}/${account().login}/lighthouse`,
        defaultBranch: 'trunk',
      },
    });
    expect(entity?.identifier).toBe(`${account().login}:lighthouse`);
  });

  it('accepts a repository with no description and no language', async () => {
    github.stub.addRepository(account(), { description: null, language: null });
    const [entity] = await synced('repository');
    expect(entity?.properties).toMatchObject({ description: null, language: null });
  });

  it('gives a githubPullRequest its values and its repository', async () => {
    const repository = github.stub.addRepository(account(), { name: 'lighthouse' });
    const pull = github.stub.addPull(repository, {
      title: 'Brighter lamp',
      author: 'dependabot[bot]',
    });
    const repositoryIdentifier = `${account().login}:lighthouse`;
    const [target] = await synced('repository');
    expect(target?.identifier).toBe(repositoryIdentifier);
    const [entity, ...rest] = await synced('pull-request');
    expect(rest).toEqual([]);
    expect(entity).toMatchObject({
      identifier: `${repositoryIdentifier}:pull:${String(pull.number)}`,
      blueprint: 'githubPullRequest',
      title: 'Brighter lamp',
      properties: {
        number: pull.number,
        state: 'open',
        author: 'dependabot[bot]',
        url: `${github.stub.url}/${account().login}/lighthouse/pull/${String(pull.number)}`,
      },
      relations: { repository: repositoryIdentifier },
    });
    const definition = blueprints().find(({ identifier }) => identifier === 'githubPullRequest');
    expect(definition?.relations['repository']).toMatchObject({
      target: 'githubRepository',
      many: false,
    });
  });

  it('tells apart the same number in two repositories', async () => {
    for (const name of ['one', 'two']) {
      github.stub.addPull(github.stub.addRepository(account(), { name }));
    }
    const identifiers = (await synced('pull-request')).map(({ identifier }) => identifier);
    expect(new Set(identifiers).size).toBe(2);
  });

  it('accepts a pull request whose author has no account any more', async () => {
    const pull = {
      id: 1,
      number: 1,
      title: 'Old',
      state: 'open',
      html_url: 'https://example.com/1',
    };
    const { login } = account();
    const full_name = `${login}/lighthouse`;
    const repository = { id: 2, name: 'lighthouse', full_name, owner: { login } };
    const [entity] = await entitiesOf('pull-request', [{ ...pull, user: null, repository }]);
    expect(entity?.properties['author']).toBeNull();
  });

  it('gives a githubTeam its values and the count of its members', async () => {
    github.stub.addTeam(account(), {
      name: 'Night Watch',
      description: 'They stay awake',
      members_count: 7,
    });
    const [entity, ...rest] = await synced('team');
    expect(rest).toEqual([]);
    expect(entity).toMatchObject({
      blueprint: 'githubTeam',
      title: 'Night Watch',
      properties: {
        description: 'They stay awake',
        membersCount: 7,
        url: `${github.stub.url}/orgs/${account().login}/teams/night-watch`,
      },
    });
  });

  it('gives identifiers that the catalog accepts for every name that GitHub allows', async () => {
    // The catalog refuses these three as a whole identifier.
    const names = [
      'constructor',
      'prototype',
      '__proto__',
      '.github',
      '-',
      'a_b.c',
      'x'.repeat(100),
    ];
    for (const name of names) github.stub.addPull(github.stub.addRepository(account(), { name }));
    // A slug may keep letters that the pattern of the catalog does not have.
    const slugs = ['constructor', 'prototype', 'guardia-ñandú', '平台', '数据'];
    for (const slug of slugs) github.stub.addTeam(account(), { slug });

    // `synced` checks each identifier with the catalog's parser.
    for (const [kind, count] of [
      ['repository', names.length],
      ['pull-request', names.length],
      ['team', slugs.length],
    ] as const) {
      const identifiers = (await synced(kind)).map(({ identifier }) => identifier);
      expect(new Set(identifiers).size).toBe(count);
    }
  });

  it('gives identifiers with no `/`, and never the same one to two repositories (Q12)', async () => {
    // Joined with a character that a name can have, some of these would be the same.
    const namesOf = {
      'a-b': ['c', 'c.d', 'c_d', 'c-d'],
      a: ['b-c', 'b-c.d', 'b-c_d', 'b-c-d', 'b.c', 'b_c'],
    };
    const repositories: string[] = [];
    const pullRequests: string[] = [];
    const targets: unknown[] = [];
    for (const [login, names] of Object.entries(namesOf)) {
      const organization = github.stub.addOrganization(login);
      github.stub.addTeam(organization.account);
      for (const name of names) {
        github.stub.addPull(github.stub.addRepository(organization.account, { name }));
      }
      // `synced` checks each identifier with the catalog's parser.
      for (const { identifier } of await synced('repository', organization)) {
        repositories.push(identifier);
      }
      for (const { identifier, relations } of await synced('pull-request', organization)) {
        pullRequests.push(identifier);
        targets.push(relations['repository']);
      }
      const teams = await synced('team', organization);
      expect(teams).toHaveLength(1);
      for (const { identifier } of teams) expect(identifier).not.toContain('/');
    }

    const expected = Object.entries(namesOf).flatMap(([login, names]) =>
      names.map((name) => `${login}:${name}`),
    );
    expect(new Set(expected).size).toBe(10);
    expect(repositories.sort()).toEqual([...expected].sort());
    expect(pullRequests.sort()).toEqual(expected.map((one) => `${one}:pull:1`).sort());
    expect(targets.sort()).toEqual([...expected].sort());
  });

  it('gives the same entity after an event as in a full read', async () => {
    const repository = github.stub.addRepository(account());
    const pull = github.stub.addPull(repository);
    const team = github.stub.addTeam(account(), { members_count: 3 });
    const refs: ObjectRef[] = [
      { kind: 'repository', repository: repository.id },
      { kind: 'pull-request', repository: repository.id, pullRequest: pull.number },
      { kind: 'team', organization: account().id, team: team.id },
    ];
    for (const ref of refs) {
      const read = await adapter().readOne(installationOf(github.organization), ref, { signal });
      if (read === 'gone') throw new Error('the object is there');
      const entities = await entitiesOf(read.kind, read.objects);
      expect(entities).toHaveLength(1);
      expect(entities).toEqual(await synced(ref.kind));
    }
  });
});
