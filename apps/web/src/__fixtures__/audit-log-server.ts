/**
 * The fake API of `catalog-app.tsx` with the audit log and the history of an entity, for the tests of
 * 015 tasks 4.1 and 4.2 (design D4 to D6, Q15 to Q17).
 *
 * It answers as the API does: what is sent and what is answered goes through the contract, a member
 * has no log and no history of a person, and the filters and the cursor are applied.
 */
import { catalogContract, type CatalogContractClient } from '@tayzu/catalog/contract';

import { createCatalogServer, type CatalogFixture } from './catalog-app.js';
import { SERVER_TEXT } from './customization-server.js';
import { MIA } from './teams-server.js';

type Json = Readonly<Record<string, unknown>>;
type AuditLog = CatalogContractClient['auditLog'];
export type AuditPage = Awaited<ReturnType<AuditLog['list']>>;
export type AuditRecord = AuditPage['items'][number];
type Filters = Parameters<AuditLog['list']>[0];

export const AUDIT_LOG_PATH = '/settings/audit-log';
export const LIST = 'POST /v1/audit-log/search';
export const historyOf = (blueprint: string, entity: string): string =>
  `GET /v1/blueprints/${blueprint}/entities/${entity}/history`;

export const ANA = { type: 'user', id: 'u_ana', name: 'Ana Admin' } as const;
export const BO = { type: 'user', id: 'u_bo', name: 'Bo Byte' } as const;
/** Somebody who is not in the organization any more. */
export const GONE = { type: 'user', id: 'u_gone', name: null } as const;
export const DEPLOY = { type: 'workflow', id: 'deploy', name: null } as const;

let lastId = 0;

/** A change of the tier of a service by Ana, unless `given` says otherwise. */
export function recordFixture(given: Partial<AuditRecord> = {}): AuditRecord {
  lastId += 1;
  return {
    id: String(lastId),
    occurredAt: '2026-12-10T09:30:00.000Z',
    actor: ANA,
    action: 'updated',
    kind: 'entity',
    resource: { id: 'checkout', name: 'Checkout API' },
    blueprint: 'service',
    changedFields: ['properties'],
    before: { title: 'Checkout API', properties: { tier: 'silver', language: 'go' } },
    after: { title: 'Checkout API', properties: { tier: 'gold', language: 'go' } },
    ...given,
  };
}

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const failed = (status: number, code: string): Response =>
  answer(status, { defined: false, code, status, message: SERVER_TEXT });

function checked(route: 'list' | 'ofEntity', part: 'inputSchema' | 'outputSchema', value: unknown) {
  const schema = catalogContract.auditLog[route]['~orpc'][part];
  if (schema === undefined) throw new Error(`The contract has no ${part} for ${route}`);
  return schema.safeParse(value);
}

/** An answer that the contract has. */
function answerAs(route: 'list' | 'ofEntity', body: unknown): Response {
  const { success, error } = checked(route, 'outputSchema', body);
  if (!success) throw new Error(`Not an answer of ${route}: ${error.message}`);
  return answer(200, body);
}

function matches(record: AuditRecord, filters: Filters): boolean {
  const { kinds, actions, author, blueprint, resource, from, to } = filters;
  const at = Date.parse(record.occurredAt);
  return (
    (kinds === undefined || kinds.includes(record.kind)) &&
    (actions === undefined || actions.includes(record.action)) &&
    (author === undefined ||
      [record.actor, record.onBehalfOf].some(
        (one) => one?.type === author.type && one.id === author.id,
      )) &&
    (blueprint === undefined || record.blueprint === blueprint) &&
    (resource === undefined || record.resource.id === resource) &&
    (from === undefined || at >= Date.parse(from)) &&
    (to === undefined || at < Date.parse(to))
  );
}

export function createAuditLogServer(
  options: {
    readonly role?: 'owner' | 'admin' | 'member';
    readonly catalog?: CatalogFixture;
    /** Newest first. The history of any entity has them all. */
    readonly records?: readonly AuditRecord[];
    /** The most records of a page, whatever the size that is asked for. */
    readonly pageCap?: number;
    /** These pages, one after the other, in place of `records`. */
    readonly pages?: readonly Omit<AuditPage, 'cursor'>[];
  } = {},
) {
  const { role = 'admin', records = [], pageCap = 50, pages } = options;
  const base = createCatalogServer(options.catalog ?? { blueprints: [], entities: [] });
  const calls: { readonly call: string; readonly input: Json }[] = [];
  const failing = new Set<string>();
  const held = new Map<string, Promise<void>>();

  const me = {
    user: { id: 'u_1', name: MIA.name, email: MIA.email },
    organization: { id: 'org_1', name: 'Acme' },
    role,
    signInMethod: 'password',
    mfa: { enrolled: true },
    gate: 'none',
  };

  function page(found: readonly AuditRecord[], cursor: unknown): AuditPage {
    const from = Number(cursor ?? 0);
    if (pages !== undefined) {
      const given = pages[from] ?? { items: [] };
      return { ...given, ...(from + 1 < pages.length && { cursor: String(from + 1) }) };
    }
    const to = from + pageCap;
    return {
      items: found.slice(from, to),
      ...(to < found.length && { cursor: String(to) }),
    };
  }

  function respond(call: string, input: Json): Response | undefined {
    if (call === 'GET /v1/me') return answer(200, me);
    if (call === LIST) {
      if (role === 'member') return failed(403, 'CATALOG_FORBIDDEN');
      if (!checked('list', 'inputSchema', input).success) {
        return failed(400, 'CATALOG_VALIDATION_FAILED');
      }
      const found = records.filter((record) => matches(record, input));
      return answerAs('list', page(found, input['cursor']));
    }
    const match = /^GET \/v1\/blueprints\/([^/]+)\/entities\/[^/]+\/history$/.exec(call);
    if (match === null) return undefined;
    if (match[1] === '_user' && role === 'member') return failed(403, 'CATALOG_FORBIDDEN');
    return answerAs('ofEntity', page(records, input['cursor']));
  }

  const fetch = async (input: Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const { pathname, searchParams } = new URL(request.url);
    const call = `${request.method} ${pathname}`;
    const text = request.method === 'GET' ? '' : await request.clone().text();
    const sent = text === '' ? Object.fromEntries(searchParams) : (JSON.parse(text) as Json);
    calls.push({ call, input: sent });
    const wait = held.get(call);
    held.delete(call);
    await wait;
    if (failing.has(call)) return failed(500, 'INTERNAL_SERVER_ERROR');
    return respond(call, sent) ?? base.fetch(request);
  };

  return {
    fetch,
    /** What was sent to `call` (`METHOD /path`), refused requests included. */
    sentTo: (call: string): readonly Json[] =>
      calls.filter((item) => item.call === call).map(({ input }) => input),
    /** From now on `call` fails, or answers again. */
    fail(call: string, isFailing = true): void {
      if (isFailing) failing.add(call);
      else failing.delete(call);
    },
    /** The next request to `call`, and only that one, waits until the test calls what this gives. */
    holdNext(call: string): () => void {
      let release = (): void => undefined;
      held.set(
        call,
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      return () => {
        release();
      };
    },
  };
}
