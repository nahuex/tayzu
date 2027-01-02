/**
 * Search params (design D12, D13, D15 and Q67).
 *
 * The router parses the query string with `parseSearch` below, never with TanStack
 * Router's default parser, which `JSON.parse`s values and turns digits into numbers
 * before any route validates them. Here every value stays the raw decoded text, so a
 * length check comes before any further work and `q=2024` stays `'2024'`.
 *
 * Each route's schema validates its fields one by one: an invalid field falls back to
 * its default (absent, for the table) on its own, validation never throws, and every
 * output key is present (`undefined` when absent), so a raw value the schema refused never
 * shows through the router's merge of the location search with the validated one.
 */
// First: a page that is loaded later also has this file, so it can run before `main.tsx` (D10).
import '../lib/zod-config.js';

import type { SearchMiddleware } from '@tanstack/react-router';
import { z } from 'zod';

import { safeReturnPath } from '../lib/return-path.js';

/** A query string longer than this is ignored whole, before it is decoded. */
const MAX_SEARCH_LENGTH = 8192;

/** Keys that could reach an object prototype; they are dropped while parsing. */
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Parses a query string into a null-prototype object of raw strings. A repeated key
 * becomes an array of its values, which no schema accepts, so it falls back.
 */
export function parseSearch(searchStr: string): Record<string, unknown> {
  const search: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  const query = searchStr.startsWith('?') ? searchStr.slice(1) : searchStr;
  if (query.length > MAX_SEARCH_LENGTH) return search;

  for (const [key, value] of new URLSearchParams(query)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const previous = search[key];
    if (previous === undefined) search[key] = value;
    else if (Array.isArray(previous)) previous.push(value);
    else search[key] = [previous, value];
  }
  return search;
}

/** Serializes the primitive values of a search object; `undefined` and objects are left out. */
export function stringifySearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      params.set(key, String(value));
    }
  }
  const query = params.toString();
  return query === '' ? '' : `?${query}`;
}

export const SORT_FIELDS = ['identifier', 'title', 'updatedAt'] as const;
export const SORT_ORDERS = ['asc', 'desc'] as const;
export const PAGE_SIZES = [25, 50, 100] as const;
export const ENTITY_TABS = ['details', 'related', 'scorecards', 'runs', 'history'] as const;
/** The tab of a property that is a page (060 design D4), of the spec or of the status. */
export type PageTab = `page:${string}` | `status-page:${string}`;
const PAGE_TAB = /^(?:status-)?page:[^:]{1,64}$/;
export const RUN_STATES = [
  'queued',
  'running',
  'waiting',
  'succeeded',
  'failed',
  'cancelled',
] as const;
export const TRIGGER_TYPES = ['manual', 'event', 'schedule', 'workflow', 'run'] as const;

/** `CatalogLimits`: the longest cursor and search query the API accepts. */
export const MAX_CURSOR_LENGTH = 512;
export const MAX_QUERY_LENGTH = 100;

/** The longest identifier that a search of the audit log accepts. */
export const MAX_AUDIT_TEXT_LENGTH = 256;
const AUDIT_AUTHOR = /^(?:user|agent|integration|system|workflow):[^]{1,256}$/;

/** As the API has them (`audit-kinds.ts`), in the order of the list to choose from. */
export const AUDIT_KINDS = [
  'blueprint',
  'entity',
  'person',
  'team',
  'blueprint_permissions',
  'layout',
  'saved_view',
  'appearance',
  'scorecard',
  'scorecard_group',
  'rule_exception',
  'workflow',
  'workflow_secret',
  'workflow_signing_key',
  'integration',
  'invitation',
  'credential',
  'sso_account',
  'second_factor',
  'organization',
] as const;
export const AUDIT_ACTIONS = ['created', 'updated', 'deleted'] as const;

export type SortField = (typeof SORT_FIELDS)[number];
export type SortOrder = (typeof SORT_ORDERS)[number];
export type PageSize = (typeof PAGE_SIZES)[number];

/**
 * What the table uses when neither the URL, the view nor the layout says otherwise (047
 * D8). They are not put in place of an absent URL value: absent means "from the view or
 * the layout", and a value the user chose stays in the URL even when it equals one.
 */
export const TABLE_SEARCH_DEFAULTS = {
  sort: 'identifier',
  order: 'asc',
  pageSize: 50,
} as const satisfies { sort: SortField; order: SortOrder; pageSize: PageSize };

/** The `view` of a URL whose value is not the id of a view: it names none that exists. */
export const INVALID_VIEW = 'invalid';

/**
 * The defaults of the entity search. The router strips them from the URL, so a canonical
 * URL holds only what the user chose and a `returnTo` path keeps its own query (D12,
 * task 5.8).
 */
export const ENTITY_SEARCH_DEFAULTS = {
  tab: 'details',
} as const satisfies { tab: (typeof ENTITY_TABS)[number] };

/** One of `values`, else `fallback`; optional on input so a link may omit it. */
function oneOf<const T extends readonly [string, ...string[]]>(values: T, fallback: T[number]) {
  return z.enum(values).default(fallback).catch(fallback);
}

/** A string of at most `max` characters, else absent. `max` is the only check made. */
function boundedText(max: number) {
  return z.string().max(max).optional().catch(undefined);
}

/** A page size, as a number (a link) or as its text (the URL), else absent. */
const pageSize = z
  .union([z.literal(PAGE_SIZES), z.enum(['25', '50', '100'])])
  .optional()
  .catch(undefined)
  .transform((value) => (value === undefined ? undefined : (Number(value) as PageSize)));

/**
 * `/catalog/$blueprint`: the saved view, and what the user chose over it. A malformed view
 * is `INVALID_VIEW`, not absent, so the page can say that it does not exist.
 */
export const tableSearchSchema = z
  .object({
    view: z.uuid().optional().catch(INVALID_VIEW),
    sort: z.enum(SORT_FIELDS).optional().catch(undefined),
    order: z.enum(SORT_ORDERS).optional().catch(undefined),
    pageSize,
    cursor: boundedText(MAX_CURSOR_LENGTH),
  })
  .transform(({ view, sort, order, pageSize: size, cursor }) => ({
    view,
    sort,
    order,
    pageSize: size,
    cursor,
  }));

/** `/catalog/$blueprint/$entity`: the open tab. Only the page knows whether it has the one of a page. */
export const entitySearchSchema = z
  .object({
    tab: z
      .union([
        z.enum(ENTITY_TABS),
        z.custom<PageTab>((value) => typeof value === 'string' && PAGE_TAB.test(value)),
      ])
      .default(ENTITY_SEARCH_DEFAULTS.tab)
      .catch(ENTITY_SEARCH_DEFAULTS.tab),
  })
  .transform(({ tab }) => ({ tab }));

const day = z.iso.date().optional().catch(undefined);

const runsFilter = {
  state: z.enum(RUN_STATES).optional().catch(undefined),
  trigger: z.enum(TRIGGER_TYPES).optional().catch(undefined),
  /** Only `true` says something. */
  mine: z
    .union([z.literal(true), z.literal('true')])
    .transform(() => true as const)
    .optional()
    .catch(undefined),
  from: day,
  /** Included. */
  to: day,
};

/** `/workflows`: which runs are listed. */
export const runsSearchSchema = z
  .object(runsFilter)
  .transform(({ state, trigger, mine, from, to }) => ({ state, trigger, mine, from, to }));

/** `/workflows/$workflow`: the same, and the run whose values its form starts with. */
export const workflowSearchSchema = z
  .object({ ...runsFilter, again: boundedText(MAX_QUERY_LENGTH) })
  .transform(({ state, trigger, mine, from, to, again }) => ({
    state,
    trigger,
    mine,
    from,
    to,
    again,
  }));

/** A text that the API takes in the audit log. An empty one says nothing. */
const auditText = z.string().min(1).max(MAX_AUDIT_TEXT_LENGTH).optional().catch(undefined);

/** `/settings/audit-log`: which changes are listed (015 design D6). */
export const auditLogSearchSchema = z
  .object({
    kind: z.enum(AUDIT_KINDS).optional().catch(undefined),
    action: z.enum(AUDIT_ACTIONS).optional().catch(undefined),
    blueprint: auditText,
    resource: auditText,
    from: day,
    /** Included. */
    to: day,
    /** Who did it, or on behalf of whom: `user:` and an id. */
    author: z.string().regex(AUDIT_AUTHOR).optional().catch(undefined),
  })
  .transform(({ kind, action, blueprint, resource, from, to, author }) => ({
    kind,
    action,
    blueprint,
    resource,
    from,
    to,
    author,
  }));

/** `/scorecards`: the open tab. */
export const SCORECARDS_SEARCH_DEFAULTS = { tab: 'scorecards' } as const;
export const scorecardsSearchSchema = z
  .object({ tab: oneOf(['scorecards', 'groups'], SCORECARDS_SEARCH_DEFAULTS.tab) })
  .transform(({ tab }) => ({ tab }));

/** `/new-scorecard`: the blueprint of the new one. */
export const newScorecardSearchSchema = z
  .object({ blueprint: boundedText(MAX_QUERY_LENGTH) })
  .transform(({ blueprint }) => ({ blueprint }));

/** `/search`: the query, kept as text. */
export const searchPageSearchSchema = z
  .object({ q: boundedText(MAX_QUERY_LENGTH) })
  .transform(({ q }) => ({ q }));

/**
 * The `error` of the Visma Connect return (Q72): `sso` when the raw value is exactly
 * `sso`, or a list whose first value is `sso`, because Better Auth appends its own code
 * to `errorCallbackURL`. Anything else is absent; the appended code is never kept.
 */
const ssoError = z
  .unknown()
  .transform((value): 'sso' | undefined => {
    const first: unknown = Array.isArray(value) ? (value as unknown[])[0] : value;
    return first === 'sso' ? 'sso' : undefined;
  })
  .optional();

/** A raw `returnTo`, later passed through `safeReturnPath`; anything but text is absent. */
const rawReturnTo = z.string().optional().catch(undefined);

/**
 * `/sign-in`: where to go after signing in, always through `safeReturnPath`, and whether
 * the page is the Visma Connect error return.
 */
export const signInSearchSchema = z
  .object({ returnTo: rawReturnTo, error: ssoError })
  .transform(({ returnTo, error }) => ({ returnTo: safeReturnPath(returnTo), error }));

/**
 * The gate pages, `/change-password` and `/mfa/enrol`: where to go once the temporary
 * password is changed (Q73) or the factor is enrolled (Q74), always through
 * `safeReturnPath`.
 */
export const gatePageSearchSchema = z
  .object({ returnTo: rawReturnTo })
  .transform(({ returnTo }) => ({ returnTo: safeReturnPath(returnTo) }));

export const STEP_UP_RESULTS = ['failed', 'rate_limited'] as const;

/**
 * `/step-up/complete`: the re-authorization callback's `result` (D11, Q76), `failed` or
 * `rate_limited`; anything else, and no value, is absent (a completed re-authorization).
 */
export const stepUpCompleteSearchSchema = z
  .object({ result: z.enum(STEP_UP_RESULTS).optional().catch(undefined) })
  .transform(({ result }) => ({ result }));

/** Far more than GitHub or the API send: a longer value is as good as none. */
const MAX_CONNECTION_VALUE_LENGTH = 2048;

/**
 * `/settings/integrations/github/connected`: what GitHub adds to the address (004 D2, D12). The
 * page takes it out of the address before anything else.
 */
export const connectionReturnSearchSchema = z
  .object({
    state: boundedText(MAX_CONNECTION_VALUE_LENGTH),
    code: boundedText(MAX_CONNECTION_VALUE_LENGTH),
    installation_id: boundedText(MAX_CONNECTION_VALUE_LENGTH),
    setup_action: boundedText(MAX_CONNECTION_VALUE_LENGTH),
  })
  .transform(({ state, code, installation_id, setup_action }) => ({
    state,
    code,
    installation_id,
    setup_action,
  }));

/** The search middleware `next` with its metadata, as the router's own middlewares call it. */
type NextWithMeta = (
  search: SignInSearch,
  collectMeta: true,
) => { search: SignInSearch; meta: { explicit?: unknown } };

/**
 * Leaves the default `returnTo` of `/sign-in` out of its URL, unless the navigation gave
 * it explicitly. The router writes the validated search back on load, so without this a
 * plain `/sign-in` became `/sign-in?returnTo=%2F` (task 6.2); the session gate's redirect
 * passes `returnTo: '/'` explicitly and keeps it (Q65).
 */
export const omitDefaultReturnTo: SearchMiddleware<SignInSearch> = ({ search, next }) => {
  const { search: result, meta } = (next as unknown as NextWithMeta)(search, true);
  const { explicit } = meta;
  const explicitReturnTo =
    typeof explicit === 'object' && explicit !== null && Object.hasOwn(explicit, 'returnTo');
  if (result.returnTo !== '/' || explicitReturnTo) return result;
  const withoutReturnTo: Partial<SignInSearch> = { ...result };
  delete withoutReturnTo.returnTo;
  return withoutReturnTo as SignInSearch;
};

export type TableSearch = z.output<typeof tableSearchSchema>;
export type EntitySearch = z.output<typeof entitySearchSchema>;
export type RunsSearch = z.output<typeof runsSearchSchema>;
export type AuditLogSearch = z.output<typeof auditLogSearchSchema>;
export type SearchPageSearch = z.output<typeof searchPageSearchSchema>;
export type SignInSearch = z.output<typeof signInSearchSchema>;
export type GatePageSearch = z.output<typeof gatePageSearchSchema>;
export type ConnectionReturnSearch = z.output<typeof connectionReturnSearchSchema>;
export type StepUpCompleteSearch = z.output<typeof stepUpCompleteSearchSchema>;
