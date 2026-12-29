/**
 * The fake API of `blueprint-saves.ts` with the permissions of `service`, the people, teams and
 * entities that can be chosen, and the workflows that write, for the tests of 014 tasks 5.1 and 5.2
 * (design D1, D2, D4 and D6), and what those tests do in the tab "Permissions".
 *
 * Every answer about permissions and workflows goes through its contract, so it cannot drift. A
 * search applies the filter that it is sent, after the parser of the API has accepted it.
 */
import { catalogContract, type CatalogContractClient } from '@tayzu/catalog/contract';
import { parseFilter } from '@tayzu/catalog/filter';
import { workflowsContract } from '@tayzu/workflows/contract';
import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { expect } from 'vitest';

import { createBlueprintsServer, openEditor, openTab, SERVICE } from './blueprint-saves.js';
import { entityFixture } from './catalog-app.js';
import { button, main } from './integrations-ui.js';
import { answer, failed, type Json } from './scorecards-server.js';
import { passes, TIME, workflowFixture, type WorkflowFixture } from './workflows-server.js';

type Permissions = CatalogContractClient['blueprintPermissions'];
type Stored = Awaited<ReturnType<Permissions['get']>>;
export type PermissionsDocument = NonNullable<Stored['permissions']>;
type PermissionList = NonNullable<PermissionsDocument['entities']['register']>;
export type Explanation = Awaited<ReturnType<Permissions['explain']>>;
export type Reason = Explanation['actions']['register']['reason'];

export const PERMISSION_ROUTES = {
  get: 'GET /v1/blueprints/service/permissions',
  set: 'PUT /v1/blueprints/service/permissions',
  explain: 'POST /v1/blueprints/service/permissions/explain',
  workflows: 'GET /v1/workflows',
  searchPeople: 'POST /v1/blueprints/_user/entities/search',
} as const;

export const ACTIONS = {
  register: 'Register an entity',
  update: 'Change an entity',
  unregister: 'Delete an entity',
} as const;

const person = (email: string, name: string, properties: Json = {}) =>
  entityFixture('_user', email, name, {
    properties: { status: 'Active', accountKind: 'standard', ...properties },
  });

/** Ana, one who is disabled, and a service account. */
const PEOPLE = [
  person('ana@example.com', 'Ana Ruiz'),
  person('leo@example.com', 'Leo Diaz', { status: 'Disabled' }),
  person('deploy-bot', 'Deploy bot', { accountKind: 'service' }),
];
const TEAMS = [
  entityFixture('_team', 'platform', 'Platform team'),
  entityFixture('_team', 'security', 'Security team'),
];
const ENTITIES: Readonly<Record<string, readonly ReturnType<typeof entityFixture>[]>> = {
  _user: PEOPLE,
  _team: TEAMS,
  service: [
    entityFixture('service', 'checkout', 'Checkout API'),
    entityFixture('service', 'billing', 'Billing API'),
  ],
};

const yes = { allowed: true, reason: 'general' } as const;

/** What somebody can do with no list, unless `change` says something else. */
export const explanation = (change: Partial<Explanation> = {}): Explanation => ({
  isActive: true,
  actions: { register: yes, update: yes, unregister: yes },
  properties: [],
  relations: [],
  ...change,
});

function listsOf({ entities }: PermissionsDocument): readonly PermissionList[] {
  const { register, update, unregister, updateProperties = {}, updateRelations = {} } = entities;
  return [
    ...[register, update, unregister].filter((list) => list !== undefined),
    ...Object.values(updateProperties),
    ...Object.values(updateRelations),
  ];
}

/** The names that are not in `known`. */
function without(
  names: readonly (string | undefined)[],
  known: readonly string[],
): readonly string[] {
  const all = names.filter((name) => name !== undefined);
  return [...new Set(all)].filter((name) => !known.includes(name));
}

const identifiers = (entities: readonly { readonly identifier: string }[]): readonly string[] =>
  entities.map(({ identifier }) => identifier);

function unknownIn(document: PermissionsDocument | null): Stored['unknown'] {
  const lists = document === null ? [] : listsOf(document);
  const { updateProperties = {}, updateRelations = {} } = document?.entities ?? {};
  return {
    teams: without(
      lists.flatMap(({ teams = [] }) => teams),
      identifiers(TEAMS),
    ),
    users: without(
      lists.flatMap(({ users = [] }) => users),
      identifiers(PEOPLE),
    ),
    properties: without(Object.keys(updateProperties), Object.keys(SERVICE.schema.properties)),
    relations: without(Object.keys(updateRelations), Object.keys(SERVICE.relations)),
  };
}

interface Output {
  readonly parse: (value: unknown) => unknown;
}

function answerWith(schema: Output | undefined, body: unknown): Response {
  if (schema === undefined) throw new Error('The contract has no output for this answer');
  return answer(200, schema.parse(body));
}

const listed = (workflow: WorkflowFixture): object => {
  const { identifier, title, description, icon, triggers, triggerTypes, writesTo = [] } = workflow;
  const { version, lastProblem, skippedEvents } = workflow;
  return {
    ...{ identifier, title, description, icon, triggers },
    management: {
      ...{ version, lastProblem, skippedEvents, triggerTypes, writesTo },
      ...{ createdAt: TIME, updatedAt: TIME },
    },
  };
};

/** A workflow that writes the entities of `writesTo`. */
export const writer = (
  identifier: string,
  title: string,
  ...writesTo: readonly string[]
): WorkflowFixture => workflowFixture({ identifier, title, writesTo });

export function createPermissionsServer(
  options: {
    /** What is saved. Without it, nothing was ever saved. */
    readonly permissions?: PermissionsDocument;
    readonly version?: number;
    /** Something is saved, with `version`, and nobody can read it. */
    readonly isUnreadable?: boolean;
    readonly workflows?: readonly WorkflowFixture[];
    /** The most workflows of a page. */
    readonly pageCap?: number;
    readonly signInMethod?: 'password' | 'visma-connect';
    readonly service?: object;
  } = {},
) {
  const { pageCap = 25, workflows = [] } = options;
  let permissions = options.permissions ?? null;
  let isUnreadable = options.isUnreadable ?? false;
  let version = permissions === null && !isUnreadable ? null : (options.version ?? 1);
  let explained = explanation();

  const current = (schema: Output | undefined): Response =>
    answerWith(schema, {
      permissions,
      version,
      unknown: unknownIn(permissions),
      ...(isUnreadable && { isUnreadable }),
    });

  function set(body: Json): Response {
    if ((body['expectedVersion'] ?? null) !== version) {
      return failed({ status: 409, code: 'CATALOG_VERSION_CONFLICT' });
    }
    permissions = body['permissions'] as PermissionsDocument;
    version = (version ?? 0) + 1;
    isUnreadable = false;
    return current(catalogContract.blueprintPermissions.set['~orpc'].outputSchema);
  }

  function listWorkflows(url: URL): Response {
    const from = Number(url.searchParams.get('cursor') ?? 0);
    const to = from + pageCap;
    return answerWith(workflowsContract.workflows.list['~orpc'].outputSchema, {
      items: workflows.slice(from, to).map(listed),
      ...(to < workflows.length && { cursor: String(to) }),
    });
  }

  /** The list, and the search with a filter. */
  function entitiesOf(call: string, body: Json): Response | undefined {
    const match = /^(GET|POST) \/v1\/blueprints\/([^/]+)\/entities(\/search)?$/.exec(call);
    const entities = ENTITIES[match?.[2] ?? ''];
    if (match === null || entities === undefined) return undefined;
    if (match[1] === 'GET') return answer(200, { items: entities });
    const filter = parseFilter(body['query']) as unknown as Json;
    return answer(200, { items: entities.filter((entity) => passes(entity, filter)) });
  }

  const server = createBlueprintsServer({
    ...(options.signInMethod !== undefined && { signInMethod: options.signInMethod }),
    ...(options.service !== undefined && { service: options.service }),
    respond: (call, body, url) => {
      if (call === PERMISSION_ROUTES.get) {
        return current(catalogContract.blueprintPermissions.get['~orpc'].outputSchema);
      }
      if (call === PERMISSION_ROUTES.set) return set(body);
      if (call === PERMISSION_ROUTES.explain) {
        const schema = catalogContract.blueprintPermissions.explain['~orpc'].outputSchema;
        return answerWith(schema, explained);
      }
      if (call === PERMISSION_ROUTES.workflows) return listWorkflows(url);
      return entitiesOf(call, body);
    },
  });

  return {
    ...server,
    /** What "Check" answers from now on. */
    explain(change: Partial<Explanation>): void {
      explained = explanation(change);
    },
    /** Somebody else saves other permissions. */
    savePermissionsElsewhere(next: PermissionsDocument): void {
      permissions = next;
      version = (version ?? 0) + 1;
    },
  };
}

export type PermissionsServer = ReturnType<typeof createPermissionsServer>;

export const GENERAL = 'The general rule';
export const LISTED = 'Only who is in this list';

/** What `storage` has, by key. */
export const entriesOf = (storage: Storage): readonly (readonly [string, string])[] =>
  Array.from({ length: storage.length }, (_, index) => {
    const key = storage.key(index) ?? '';
    return [key, storage.getItem(key) ?? ''] as const;
  });

/** An action, or a property or relation with a list, by its title. */
export const group = (name: string): HTMLElement => main().getByRole('group', { name });

/** Opens the page of `service` and its tab "Permissions", and waits for what is saved. */
export async function openPermissions(user: UserEvent, server: PermissionsServer) {
  const app = await openEditor(server);
  await openTab(user, 'Permissions');
  await main().findByRole('group', { name: ACTIONS.register });
  return app;
}

export const chooseRule = (user: UserEvent, action: string, rule: string): Promise<void> =>
  user.click(within(group(action)).getByRole('radio', { name: rule }));

export const savePermissions = (user: UserEvent): Promise<void> =>
  user.click(button('Save permissions'));

export async function expectPermissionsSaved(): Promise<void> {
  await waitFor(() => {
    expect(
      main()
        .getAllByRole('status')
        .map(({ textContent }) => textContent),
    ).toContain('Permissions saved.');
  });
}

/** Presses `opener`, and gives the dialog that it opens. */
export async function openChoice(user: UserEvent, opener: HTMLElement, title: string) {
  await user.click(opener);
  return within(await screen.findByRole('dialog', { name: title }));
}

/** Presses `opener`, and chooses `name` in the dialog that it opens, which closes. */
export async function choose(
  user: UserEvent,
  opener: HTMLElement,
  title: string,
  name: string,
): Promise<void> {
  const dialog = await openChoice(user, opener, title);
  await user.click(await dialog.findByRole('option', { name: new RegExp(name) }));
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
}

const inGroup = (name: string, opener: string): HTMLElement =>
  within(group(name)).getByRole('button', { name: opener });

export const addTeam = (user: UserEvent, to: string, name: string): Promise<void> =>
  choose(user, inGroup(to, 'Add team'), 'Add a team', name);

export const addPerson = (user: UserEvent, to: string, name: string): Promise<void> =>
  choose(user, inGroup(to, 'Add person'), 'Add a person', name);

/** Gives `title`, a property or a relation, a list of its own. */
export async function addField(user: UserEvent, title: string): Promise<void> {
  await user.selectOptions(main().getByRole('combobox', { name: 'Property or relation' }), title);
  await user.click(button('Add list'));
}
