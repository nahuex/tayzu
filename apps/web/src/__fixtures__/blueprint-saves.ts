/**
 * The fake API of `catalog-app.tsx` with blueprints that can be written, for the tests of 061 tasks
 * 4.1 to 4.4 (design D4 to D6 and D8), and what those tests do on the page of a blueprint.
 *
 * It keeps the versions as the API does. A blueprint that it answers goes through the contract, so
 * it cannot drift.
 */
import { catalogContract } from '@tayzu/catalog/contract';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { expect } from 'vitest';

import { blueprintFixture, createCatalogServer, renderCatalogApp } from './catalog-app.js';
import { button, main } from './integrations-ui.js';
import {
  answer,
  failed,
  scorecardFixture,
  type Failure,
  type Json,
  type ScorecardFixture,
} from './scorecards-server.js';
import { VALID_CODE } from './teams-server.js';

type Blueprint = Readonly<Record<string, unknown>> & ReturnType<typeof blueprintFixture>;

export const EDITOR_PATH = '/settings/blueprints/service';
export const LIST_PATH = '/settings/blueprints';
export const NEW_PATH = '/new-blueprint';
export const TITLE = 'Title in English';

export const ROUTES = {
  create: 'POST /v1/blueprints',
  update: 'PUT /v1/blueprints/service',
  delete: 'DELETE /v1/blueprints/service',
  scorecards: 'GET /v1/scorecards',
  scorecard: 'GET /v1/blueprints/service/scorecards/production-readiness',
} as const;

/** What `service` is, and what an update of it sends. */
export const SERVICE = {
  title: { en: 'Service' },
  schema: {
    properties: {
      tier: { type: 'string', title: { en: 'Tier' } },
      docs: { type: 'string', title: { en: 'Docs' } },
    },
    required: [],
  },
  relations: {
    owner: { title: { en: 'Owner' }, target: '_team', required: false, many: false },
  },
  calculationProperties: {
    cost: { title: { en: 'Cost' }, type: 'number', calculation: '1 + 1' },
  },
};

/** It points at `service`, and counts its entities. */
const LIBRARY = {
  ...blueprintFixture('library', 'Library'),
  relations: {
    usedIn: { title: { en: 'Used in' }, target: 'service', required: false, many: true },
  },
  aggregationProperties: {
    openCount: {
      title: { en: 'Open count' },
      target: 'service',
      calculation: { func: 'count', calculationBy: 'entities' },
    },
  },
};

export const STEP_UP: Failure = { status: 403, code: 'AUTH_STEP_UP_REQUIRED' };

export const usedByLibrary: Failure = {
  status: 422,
  code: 'CATALOG_REFERENCE_VIOLATION',
  data: { details: { usedBy: [{ blueprint: 'library', property: 'openCount' }] } },
};

const outputOf = (blueprint: object): unknown => {
  const schema = catalogContract.blueprints.get['~orpc'].outputSchema;
  if (schema === undefined) throw new Error('The contract has no output for a blueprint');
  return schema.parse(blueprint);
};

export function createBlueprintsServer(
  options: {
    readonly scorecards?: readonly ScorecardFixture[];
    readonly signInMethod?: 'password' | 'visma-connect';
    readonly version?: number;
    /** What `service` has besides `SERVICE`, or in its place. */
    readonly service?: object;
    /** Answers before the API of the blueprints does. `undefined` leaves the call to it. */
    readonly respond?: (call: string, body: Json, url: URL) => Response | undefined;
  } = {},
) {
  const signInMethod = options.signInMethod ?? 'password';
  const scorecards = options.scorecards ?? [];
  let blueprints: readonly Blueprint[] = [
    blueprintFixture('_team', 'Team'),
    LIBRARY,
    {
      ...blueprintFixture('service', 'Service'),
      ...SERVICE,
      ...options.service,
      version: options.version ?? 1,
    },
  ];
  const calls: { readonly call: string; readonly url: URL; readonly body: Json | undefined }[] = [];
  const failures = new Map<string, Failure>();

  const me = {
    user: { id: 'u_1', name: 'Mia Moreno', email: 'mia@example.com' },
    organization: { id: 'org_1', name: 'Acme' },
    role: 'admin',
    signInMethod,
    mfa: { enrolled: signInMethod === 'password' },
    gate: 'none',
  };

  function create(body: Json): Response {
    const identifier = String(body['identifier']);
    if (blueprints.some((item) => item.identifier === identifier)) {
      return failed({ status: 409, code: 'CATALOG_ALREADY_EXISTS' });
    }
    const created = { ...blueprintFixture(identifier, ''), ...body };
    blueprints = [...blueprints, created];
    return answer(200, outputOf(created));
  }

  function update(stored: Blueprint, { expectedVersion, ...definition }: Json): Response {
    if (expectedVersion !== stored.version) {
      return failed({ status: 409, code: 'CATALOG_VERSION_CONFLICT' });
    }
    const { identifier, createdAt, createdBy, updatedAt, updatedBy } = stored;
    const next = {
      ...blueprintFixture(identifier, ''),
      ...definition,
      ...{ createdAt, createdBy, updatedAt, updatedBy },
      version: stored.version + 1,
    };
    blueprints = blueprints.map((item) => (item === stored ? next : item));
    return answer(200, outputOf(next));
  }

  function respond(call: string, body: Json): Response | undefined {
    if (call === 'GET /v1/me') return answer(200, me);
    if (call === 'POST /api/auth/two-factor/verify-totp') {
      if (body['code'] !== VALID_CODE) return failed({ status: 401, code: 'INVALID_CODE' });
      failures.clear();
      return answer(200, { token: 'session-token', user: me.user });
    }
    if (call === ROUTES.create) return create(body);
    if (call === ROUTES.scorecards) {
      const items = scorecards.map((item) => ({ ...item, ruleCount: item.rules.length }));
      return answer(200, { items, canCreate: true });
    }
    const scorecard = scorecards.find(
      ({ identifier }) => call === `GET /v1/blueprints/service/scorecards/${identifier}`,
    );
    if (scorecard !== undefined) return answer(200, { ...scorecard, canUpdate: true });
    const [method, path] = call.split(' ');
    const stored = blueprints.find(({ identifier }) => path === `/v1/blueprints/${identifier}`);
    if (stored === undefined || method === 'GET') return undefined;
    if (method === 'PUT') return update(stored, body);
    blueprints = blueprints.filter((item) => item !== stored);
    return new Response(null, { status: 204 });
  }

  const fetch = async (input: Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const call = `${request.method} ${url.pathname}`;
    const text = request.method === 'GET' ? '' : await request.clone().text();
    const body = text === '' ? undefined : (JSON.parse(text) as Json);
    calls.push({ call, url, body });
    const failure = failures.get(call);
    if (failure !== undefined) return failed(failure);
    return (
      options.respond?.(call, body ?? {}, url) ??
      respond(call, body ?? {}) ??
      createCatalogServer({ blueprints, entities: [] }).fetch(request)
    );
  };

  return {
    fetch,
    callsTo: (call: string) => calls.filter((item) => item.call === call),
    /** What was sent to `call`, refused or not. */
    sentTo: (call: string) => calls.filter((item) => item.call === call).map(({ body }) => body),
    /** Every write of the catalog. */
    writes: () =>
      calls.filter(({ call }) => !call.startsWith('GET ') && !call.startsWith('POST /api/auth/')),
    /** From now on `call` fails, or answers again. A verification ends every failure. */
    fail(call: string, failure: Failure | undefined): void {
      if (failure === undefined) failures.delete(call);
      else failures.set(call, failure);
    },
    /** Somebody else saves `service`. */
    saveElsewhere(title: string): void {
      blueprints = blueprints.map((item) =>
        item.identifier === 'service'
          ? { ...item, title: { en: title }, version: item.version + 1 }
          : item,
      );
    },
  };
}

export type BlueprintsServer = ReturnType<typeof createBlueprintsServer>;

/** A scorecard of `service` with a rule about `property`. */
export const scorecardAbout = (
  identifier: string,
  title: string,
  property: string,
): ScorecardFixture =>
  scorecardFixture({
    identifier,
    title,
    rules: [
      {
        identifier: 'one',
        title: 'One',
        level: 'Bronze',
        query: { combinator: 'and', conditions: [{ property, operator: 'isNotEmpty' }] },
      },
    ],
  });

/** Of the blueprint: the panel of a property has one too, below it. Also under a dialog. */
export function titleField(): HTMLElement {
  const [field] = screen.getAllByRole('textbox', { name: TITLE, hidden: true });
  if (field === undefined) throw new Error('The page has no title');
  return field;
}

/** Waits for the shell, and for the definition in it. */
export const findEditor = (): Promise<HTMLElement> =>
  screen.findByRole('textbox', { name: TITLE }, { timeout: 5000 });

/** Opens the page of `service`, and waits for its definition. */
export async function openEditor(
  server: BlueprintsServer,
  options?: Parameters<typeof renderCatalogApp>[2],
) {
  const app = await renderCatalogApp(EDITOR_PATH, server, options);
  await findEditor();
  return app;
}

export const openTab = (user: UserEvent, name: string): Promise<void> =>
  user.click(main().getByRole('tab', { name }));

/** Changes the definition in the tab "JSON", which stays open. */
export async function changeJson(
  user: UserEvent,
  change: (definition: typeof SERVICE) => object,
): Promise<void> {
  await openTab(user, 'JSON');
  const area = await main().findByRole<HTMLTextAreaElement>('textbox', { name: 'Definition' });
  const next = change(JSON.parse(area.value) as typeof SERVICE);
  fireEvent.change(area, { target: { value: JSON.stringify(next, null, 2) } });
}

export async function changeTitle(user: UserEvent, title: string): Promise<void> {
  await user.clear(titleField());
  await user.type(titleField(), title);
}

export const save = (user: UserEvent): Promise<void> => user.click(button('Save'));

/** The alert with `text`. */
export async function findAlert(text: string | RegExp): Promise<HTMLElement> {
  return waitFor(() => {
    const found = screen
      .getAllByRole('alert')
      .find(({ textContent }) =>
        typeof text === 'string' ? textContent.includes(text) : text.test(textContent),
      );
    if (found === undefined) throw new Error(`No alert says ${String(text)}`);
    return found;
  });
}

export async function expectSaved(): Promise<void> {
  await waitFor(() => {
    expect(
      main()
        .getAllByRole('status')
        .map(({ textContent }) => textContent),
    ).toContain('Saved.');
  });
}

export const itemsOf = (scope: HTMLElement, name: string): HTMLElement[] =>
  within(within(scope).getByRole('list', { name })).getAllByRole('listitem');
