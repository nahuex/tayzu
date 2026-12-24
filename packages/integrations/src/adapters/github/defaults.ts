/** What a new integration of GitHub starts with (004 design D1, D3). An administrator can change it. */
import type { ObjectRef, SourceDefaults } from '../types.js';

export const GITHUB_OBJECT_KINDS = [
  'repository',
  'pull-request',
  'team',
] as const satisfies readonly ObjectRef['kind'][];

const text = (title: string) => ({ type: 'string', title: { en: title } });
const integer = (title: string) => ({ type: 'integer', title: { en: title }, minimum: 0 });
const address = { ...text('URL'), format: 'url' };

/** Every object of the kind becomes one entity. */
const resource = (kind: string, mappings: Record<string, unknown>) => ({
  kind,
  selector: { query: 'true' },
  port: { entity: { mappings } },
});

export const GITHUB_DEFAULTS: SourceDefaults = {
  blueprints: [
    {
      identifier: 'githubRepository',
      title: { en: 'GitHub repository' },
      schema: {
        properties: {
          description: text('Description'),
          language: text('Language'),
          visibility: text('Visibility'),
          url: address,
          defaultBranch: text('Default branch'),
        },
      },
    },
    {
      identifier: 'githubPullRequest',
      title: { en: 'GitHub pull request' },
      schema: {
        properties: {
          number: integer('Number'),
          state: text('State'),
          author: text('Author'),
          url: address,
        },
      },
      relations: {
        repository: {
          title: { en: 'Repository' },
          target: 'githubRepository',
          many: false,
          required: false,
        },
      },
    },
    {
      identifier: 'githubTeam',
      title: { en: 'GitHub team' },
      schema: {
        properties: {
          description: text('Description'),
          membersCount: integer('Members'),
          url: address,
        },
      },
    },
  ],
  // An identifier has `:` where GitHub has `/`, because the web cannot open one with `/` (Q12). No name
  // of GitHub has a `:`.
  mapping: {
    resources: [
      resource('repository', {
        // With the owner: a name alone can be one that the catalog refuses, such as `constructor`.
        identifier: '.full_name | split("/") | join(":")',
        title: '.name',
        blueprint: '"githubRepository"',
        properties: {
          description: '.description',
          language: '.language',
          visibility: '.visibility',
          url: '.html_url',
          defaultBranch: '.default_branch',
        },
      }),
      resource('pull-request', {
        identifier: '"\\(.repository.full_name | split("/") | join(":")):pull:\\(.number)"',
        title: '.title',
        blueprint: '"githubPullRequest"',
        properties: {
          number: '.number',
          state: '.state',
          author: '.user.login',
          url: '.html_url',
        },
        relations: { repository: '.repository.full_name | split("/") | join(":")' },
      }),
      resource('team', {
        // A slug can have letters that an identifier of the catalog cannot.
        identifier: '.id | tostring',
        title: '.name',
        blueprint: '"githubTeam"',
        properties: {
          description: '.description',
          membersCount: '.members_count',
          url: '.html_url',
        },
      }),
    ],
  },
};
