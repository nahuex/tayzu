/**
 * The fake API of `catalog-app.tsx` with a stored layout (of one blueprint) and a stored
 * appearance that can be written, for the tests of 047 tasks 11.5, 11.6 and 13.1 to 13.3.
 *
 * It keeps the versions as the API does: a write whose `expectedVersion` is not the stored
 * one (absent when nothing is stored) fails with `CATALOG_VERSION_CONFLICT`.
 */
import type { CatalogContractClient } from '@tayzu/catalog/contract';

import { createCatalogServer, type CatalogFixture } from './catalog-app.js';

export type LayoutAnswer = Awaited<ReturnType<CatalogContractClient['layouts']['get']>>;
export type AppearanceAnswer = Awaited<ReturnType<CatalogContractClient['appearance']['get']>>;

/** The message of every failure. The app must never show it. */
export const SERVER_TEXT = 'Internal detail: relation "catalog_x" on 10.0.0.7';

export const APPEARANCE_PATH = '/v1/appearance';

export interface Write {
  readonly path: string;
  readonly body: Readonly<Record<string, unknown>>;
}

interface Failure {
  readonly status: number;
  readonly code: string;
  readonly data?: unknown;
}

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const failed = ({ status, code, data }: Failure): Response =>
  answer(status, { defined: false, code, status, message: SERVER_TEXT, data });

const CONFLICT: Failure = { status: 409, code: 'CATALOG_VERSION_CONFLICT' };

export function createCustomizationServer(options: {
  readonly catalog: CatalogFixture;
  /** The blueprint that `layout` belongs to. */
  readonly blueprint?: string;
  readonly layout?: LayoutAnswer;
  readonly appearance?: AppearanceAnswer;
}) {
  const base = createCatalogServer(options.catalog);
  const layoutPath = `/v1/blueprints/${options.blueprint ?? 'service'}/layout`;
  let layout: LayoutAnswer = options.layout ?? { layout: null, version: null, canUpdate: false };
  let appearance: AppearanceAnswer = options.appearance ?? { version: null, canUpdate: false };
  const calls: string[] = [];
  const writes: Write[] = [];
  const failures = new Map<string, Failure>();

  const write = (path: string, body: Record<string, unknown>): Response => {
    writes.push({ path, body });
    const { expectedVersion, ...document } = body;
    const stored = path === layoutPath ? layout.version : appearance.version;
    if (expectedVersion !== (stored ?? undefined)) return failed(CONFLICT);
    const next = { version: (stored ?? 0) + 1, canUpdate: true };
    if (path === APPEARANCE_PATH) {
      appearance = { ...(document as Partial<AppearanceAnswer>), ...next };
      return answer(200, appearance);
    }
    const sent = document['layout'] as Partial<NonNullable<LayoutAnswer['layout']>>;
    layout = {
      layout: {
        table: { columns: [], ...sent.table },
        details: { properties: [], hideEmpty: false, ...sent.details },
      },
      ...next,
    };
    return answer(200, layout);
  };

  const fetch = async (input: Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    const call = `${request.method} ${pathname}`;
    calls.push(call);
    const failure = failures.get(call);
    const body =
      request.method === 'PUT' ? ((await request.json()) as Record<string, unknown>) : undefined;
    if (failure !== undefined) {
      if (body !== undefined) writes.push({ path: pathname, body });
      return failed(failure);
    }
    if (pathname === layoutPath || pathname === APPEARANCE_PATH) {
      if (body !== undefined) return write(pathname, body);
      return answer(200, pathname === layoutPath ? layout : appearance);
    }
    if (call === 'POST /api/auth/sign-out') return answer(200, { success: true });
    return base.fetch(input, init);
  };

  return {
    fetch,
    urls: base.urls,
    layoutPath,
    /** Every request, as `METHOD /path`. */
    calls: (): readonly string[] => calls,
    /** Every `PUT`, refused ones included. */
    writes: (): readonly Write[] => writes,
    /** From now on `call` (`METHOD /path`) fails. */
    fail(call: string, failure: Failure): void {
      failures.set(call, failure);
    },
    /** Someone else's write. */
    setLayout(next: LayoutAnswer): void {
      layout = next;
    },
    setAppearance(next: AppearanceAnswer): void {
      appearance = next;
    },
  };
}

const LOCALE_FILES: Record<string, unknown> = import.meta.glob('../i18n/locales/*/*.json', {
  eager: true,
  import: 'default',
});

/** The text of a dotted `key`, with its `{{name}}` values filled in. A missing key throws. */
export function localeText(
  locale: 'en' | 'es',
  namespace: 'auth' | 'blueprints' | 'catalog' | 'common',
  key: string,
  values: Readonly<Record<string, string>> = {},
): string {
  const found = key
    .split('.')
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      LOCALE_FILES[`../i18n/locales/${locale}/${namespace}.json`],
    );
  if (typeof found !== 'string') {
    throw new Error(`Missing text: ${locale}/${namespace}.json ${key}`);
  }
  return found.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) => values[name] ?? match);
}
