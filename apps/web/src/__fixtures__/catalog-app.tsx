/**
 * The whole app (session gate, shell and real pages) over a fake `fetch` that plays the
 * API for a signed-in member, for the tests of the 047 catalog customization.
 */
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import type { RouterHistory } from '@tanstack/react-router';
import { render } from '@testing-library/react';
import { StrictMode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { vi } from 'vitest';

import { AuthClientProvider } from '../api/auth-client-context.js';
import { createAuthClient } from '../api/auth-client.js';
import { createApiClient } from '../api/client.js';
import { createQueryClient } from '../api/query-client.js';
import { createAppRouter } from '../app/router.js';
import { createI18n } from '../i18n/i18n.js';
import { createThemeStore } from '../state/theme.js';

const ACTOR = { type: 'user', id: 'u_1' } as const;
const TIME = '2026-11-01T10:00:00.000Z';

const ME = {
  user: { id: 'u_1', name: 'Mia Moreno', email: 'mia@example.com' },
  organization: { id: 'org_1', name: 'Acme' },
  role: 'member',
  signInMethod: 'password',
  mfa: { enrolled: false },
  gate: 'none',
} as const;

export function blueprintFixture(
  identifier: string,
  title: string,
  extra: {
    icon?: string;
    properties?: Record<string, unknown>;
    statusProperties?: Record<string, unknown>;
  } = {},
) {
  return {
    identifier,
    title: { en: title },
    ...(extra.icon === undefined ? {} : { icon: extra.icon }),
    schema: { properties: extra.properties ?? {}, required: [] },
    ...(extra.statusProperties === undefined
      ? {}
      : { statusSchema: { properties: extra.statusProperties, required: [] } }),
    relations: {},
    version: 1,
    createdAt: TIME,
    createdBy: ACTOR,
    updatedAt: TIME,
    updatedBy: ACTOR,
  };
}

export function entityFixture(
  blueprint: string,
  identifier: string,
  title: string,
  extra: {
    icon?: string;
    properties?: Record<string, unknown>;
    statusProperties?: Record<string, unknown>;
  } = {},
) {
  return {
    blueprint,
    identifier,
    title,
    ...(extra.icon === undefined ? {} : { icon: extra.icon }),
    spec: { properties: extra.properties ?? {}, relations: {} },
    status:
      extra.statusProperties === undefined
        ? null
        : {
            properties: extra.statusProperties,
            relations: {},
            observedGeneration: 1,
            observedAt: TIME,
            source: 'github-actions',
          },
    generation: 1,
    version: 1,
    createdAt: TIME,
    createdBy: ACTOR,
    updatedAt: TIME,
    updatedBy: ACTOR,
  };
}

export interface CatalogFixture {
  readonly blueprints: readonly ReturnType<typeof blueprintFixture>[];
  readonly entities: readonly ReturnType<typeof entityFixture>[];
  /** The answer to every `search.entities` call. */
  readonly searchItems?: readonly {
    blueprint: string;
    identifier: string;
    title: string;
    match: 'identifier' | 'title';
  }[];
  /** The sites whose pages can be shown, in `GET /v1/me`. With none, it does not say it. */
  readonly embedHosts?: readonly string[];
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** The fake `fetch`, and the URL of every request it was sent. */
export function createCatalogServer(catalog: CatalogFixture) {
  const urls: string[] = [];

  const answer = (pathname: string): unknown => {
    if (pathname === '/v1/me') {
      return catalog.embedHosts === undefined ? ME : { ...ME, embedHosts: catalog.embedHosts };
    }
    if (pathname === '/v1/blueprints') return { items: catalog.blueprints };
    // The navigation asks for it on every page.
    if (pathname === '/v1/workflow-inputs') return { items: [] };
    // The table asks for it: there are none.
    if (pathname === '/v1/scorecards') return { items: [], canCreate: false };
    if (pathname === '/v1/search/entities') return { items: catalog.searchItems ?? [] };
    // Nothing is customized: `appearance.get`, `layouts.get` and `views.list`.
    if (pathname === '/v1/appearance') return { version: null, canUpdate: false };
    const customized = /^\/v1\/blueprints\/([^/]+)\/(layout|views)$/.exec(pathname);
    if (catalog.blueprints.some((item) => item.identifier === customized?.[1])) {
      return customized?.[2] === 'views'
        ? { items: [] }
        : { layout: null, version: null, canUpdate: false };
    }
    const match = /^\/v1\/blueprints\/([^/]+)(?:\/entities(?:\/([^/]+))?)?$/.exec(pathname);
    const blueprint = catalog.blueprints.find((item) => item.identifier === match?.[1]);
    if (match === null || blueprint === undefined) return undefined;
    if (!pathname.includes('/entities')) return blueprint;
    const items = catalog.entities.filter((item) => item.blueprint === blueprint.identifier);
    return match[2] === undefined ? { items } : items.find((item) => item.identifier === match[2]);
  };

  const fetch = async (input: Request, init?: RequestInit): Promise<Response> => {
    await Promise.resolve();
    const request = new Request(input, init);
    urls.push(request.url);
    const body = request.method === 'GET' ? answer(new URL(request.url).pathname) : undefined;
    return body === undefined
      ? jsonResponse(404, {
          defined: false,
          code: 'CATALOG_NOT_FOUND',
          status: 404,
          message: 'Not found',
        })
      : jsonResponse(200, body);
  };

  return { fetch, urls: (): readonly string[] => urls };
}

/** Renders the app at `path`, with every page in its default slot. */
export async function renderCatalogApp(
  path: string,
  server: Pick<ReturnType<typeof createCatalogServer>, 'fetch'>,
  /** `strict`: in React's strict mode, which runs every effect twice, as `main.tsx` does. */
  { strict = false }: { readonly strict?: boolean } = {},
): Promise<{ history: RouterHistory; queryClient: QueryClient }> {
  const queryClient = createQueryClient();
  const authClient = createAuthClient({ fetch: server.fetch });
  const apiClient = createApiClient({ fetch: server.fetch });
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter({
    history,
    session: { authClient, queryClient },
    shell: { apiClient, authClient, themeStore: createThemeStore() },
  });
  const i18n = await createI18n();
  const app = (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <AuthClientProvider client={authClient}>
          <RouterProvider router={router} />
        </AuthClientProvider>
      </QueryClientProvider>
    </I18nextProvider>
  );
  render(strict ? <StrictMode>{app}</StrictMode> : app);
  return { history, queryClient };
}

const nothing = (): void => undefined;

/**
 * Fills the jsdom gaps the app needs, for one test. The caller restores them with
 * `vi.unstubAllGlobals()` and `vi.restoreAllMocks()`; `scrollIntoView` stays defined.
 */
export function stubBrowser(): void {
  window.localStorage.clear();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = nothing;
      unobserve = nothing;
      disconnect = nothing;
    },
  );
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: nothing,
  });
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-US');
  vi.spyOn(window, 'scrollTo').mockImplementation(nothing);
}
