/**
 * The daily orphan-marker check (`046-azure-deployment-and-first-release` design D19, Resolved
 * decision Q96): it asks the Log Analytics workspace for the tenants whose deletion marker the
 * warning job saw in the last 26 hours and for the tenants with a deletion request in the last 15
 * days, and emits one `catalog.security.org_deletion_orphan_marker` per tenant in the first set
 * and not in the second. It has no database access and opens no listener.
 */
import { emitIdentityEvent, recordIdentityMetric, withIdentitySpan } from '@tayzu/auth';

import type { Telemetry } from '../src/telemetry.js';
import { runScript } from './run-script.js';

const ORPHAN_MARKER_EVENT = 'catalog.security.org_deletion_orphan_marker';
const CHECK_SPAN = 'identity.organization.orphan_marker_check';
const CHECKS_METRIC = 'tayzu.identity.orphan_marker_checks';
const CHECK_OUTCOME = 'tayzu.identity.orphan_marker_check.outcome';

/** The query API's timespan (D19): it covers the 15-day query with a day to spare. */
const QUERY_TIMESPAN = 'P16D';

/** The column both queries project the tenant id into. */
const TENANT_COLUMN = 'tenantId';

/**
 * The tenants of `catalog.audit.org_deletion_marker_seen` in the last 26 hours (a daily run plus
 * overlap), read by `Properties["event.name"]` (Q95). A fixed text: nothing is interpolated.
 */
const MARKER_SEEN_KQL = `AppTraces
| where TimeGenerated > ago(26h)
| where tostring(Properties["event.name"]) == "catalog.audit.org_deletion_marker_seen"
| project tenantId = tostring(Properties["tayzu.tenant.id"])
| distinct tenantId`;

/**
 * The tenants of `catalog.audit.org_deletion_requested` in the last 15 days (the longest
 * legitimate gap of 13 days plus the overlap). A fixed text: nothing is interpolated.
 */
const DELETION_REQUESTED_KQL = `AppTraces
| where TimeGenerated > ago(15d)
| where tostring(Properties["event.name"]) == "catalog.audit.org_deletion_requested"
| project tenantId = tostring(Properties["tayzu.tenant.id"])
| distinct tenantId`;

export interface OrphanMarkerQueryClient {
  /**
   * Sends one KQL text to the workspace's query API with `timespan` (ISO 8601 duration) and
   * resolves to the API's JSON body, as `response.json()` gives it (untrusted).
   */
  query(kql: string, timespan: string): Promise<unknown>;
}

export interface RunOrphanMarkerCheckOptions {
  readonly queryClient: OrphanMarkerQueryClient;
  /** Forwarded to `runScript` (its final flush). */
  readonly telemetry?: Telemetry;
}

export interface LogAnalyticsQueryClientOptions {
  /** The workspace's customer id (`ORPHAN_CHECK_WORKSPACE_ID`). Never reaches a signal or error. */
  readonly workspaceId: string;
  /** A bearer token for `https://api.loganalytics.azure.com/.default`. */
  readonly getToken: () => Promise<string>;
  readonly fetch: typeof globalThis.fetch;
  /** Aborts the request, body included, after this many milliseconds. */
  readonly timeoutMs: number;
}

/** Refused as an own key at every depth of an answer (root `CLAUDE.md`, untrusted input). */
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** The most rows one answer may carry (D19). */
const MAX_ROWS = 10_000;

/** The platform's tenant-id format. */
const TENANT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The only rejection of the query client and of the run: a fixed text, no `cause`, so no response
 * text, URL, workspace id or token reaches an error.
 */
const QUERY_FAILED_MESSAGE = 'orphan-marker-check-job: the workspace query failed';

function queryFailed(): Error {
  return new Error(QUERY_FAILED_MESSAGE);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An own property of `record`, never an inherited one. */
function ownValue(record: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * `JSON.parse` reviver: refuses the forbidden keys and rebuilds every object as a null-prototype
 * object, keys in order. Revivers run bottom-up, so every depth is covered.
 */
function nullPrototypeReviver(key: string, value: unknown): unknown {
  if (FORBIDDEN_KEYS.has(key)) throw queryFailed();
  if (!isRecord(value)) return value;
  const copy = Object.create(null) as Record<string, unknown>;
  for (const ownKey of Object.keys(value)) copy[ownKey] = value[ownKey];
  return copy;
}

/**
 * The Log Analytics query API client (D19): POSTs `{ query, timespan }` with a bearer token,
 * aborts after `timeoutMs`, refuses any non-2xx answer and parses the body into null-prototype
 * objects with the forbidden keys refused. Every failure rejects with the same fixed `Error`.
 */
export function createLogAnalyticsQueryClient(
  options: LogAnalyticsQueryClientOptions,
): OrphanMarkerQueryClient {
  const url = `https://api.loganalytics.azure.com/v1/workspaces/${encodeURIComponent(options.workspaceId)}/query`;
  return {
    async query(kql: string, timespan: string): Promise<unknown> {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, options.timeoutMs);
      try {
        const token = await options.getToken();
        const response = await options.fetch(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: kql, timespan }),
          signal: controller.signal,
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          throw queryFailed();
        }
        return JSON.parse(await response.text(), nullPrototypeReviver) as unknown;
      } catch {
        // Deliberately drops the original error: it may quote the URL, the body or the token.
        throw queryFailed();
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Throws when `value` carries a forbidden own key at any depth (an explicit stack, no recursion). */
function assertNoForbiddenKeys(value: unknown): void {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (Array.isArray(current)) {
      for (const item of current as unknown[]) pending.push(item);
    } else if (isRecord(current)) {
      for (const key of Object.keys(current)) {
        if (FORBIDDEN_KEYS.has(key)) throw queryFailed();
        pending.push(current[key]);
      }
    }
  }
}

/**
 * The validated `tenantId` values of an answer's first table, found by column name. The answer is
 * untrusted (`OrphanMarkerQueryClient.query` resolves to `unknown`): the shape and the row cap
 * (before the walk), the forbidden keys at every depth and every tenant id's format are checked,
 * and any refusal throws the fixed error.
 */
function tenantIdsOf(body: unknown): Set<string> {
  const tables = isRecord(body) ? ownValue(body, 'tables') : undefined;
  const table: unknown = Array.isArray(tables) ? tables[0] : undefined;
  const columns = isRecord(table) ? ownValue(table, 'columns') : undefined;
  const rows = isRecord(table) ? ownValue(table, 'rows') : undefined;
  const index = Array.isArray(columns)
    ? columns.findIndex((column) => isRecord(column) && ownValue(column, 'name') === TENANT_COLUMN)
    : -1;
  if (!Array.isArray(rows) || index < 0 || rows.length > MAX_ROWS) throw queryFailed();
  assertNoForbiddenKeys(body);
  const tenantIds = new Set<string>();
  for (const row of rows as unknown[]) {
    const value: unknown = Array.isArray(row) ? row[index] : undefined;
    if (typeof value !== 'string' || !TENANT_ID_PATTERN.test(value)) throw queryFailed();
    tenantIds.add(value);
  }
  return tenantIds;
}

/**
 * Both answers, validated in full before the caller emits anything. Both queries settle before
 * this does, so no request outlives the run's span.
 */
async function queryBothSets(
  client: OrphanMarkerQueryClient,
): Promise<{ readonly markers: Set<string>; readonly requests: Set<string> }> {
  const [markerAnswer, requestAnswer] = await Promise.allSettled([
    client.query(MARKER_SEEN_KQL, QUERY_TIMESPAN),
    client.query(DELETION_REQUESTED_KQL, QUERY_TIMESPAN),
  ]);
  if (markerAnswer.status === 'rejected' || requestAnswer.status === 'rejected') {
    throw queryFailed();
  }
  return { markers: tenantIdsOf(markerAnswer.value), requests: tenantIdsOf(requestAnswer.value) };
}

/**
 * One check run inside `runScript('orphan-marker-check-job', ...)`, whose final flush exports the
 * signals before this settles. In one `identity.organization.orphan_marker_check` span: the two
 * queries, the marker set minus the request set, one orphan event (ERROR, the tenant id alone)
 * per remaining tenant, then the run counter with the outcome `completed`.
 *
 * Any failure (a query, a refused answer) fails the span with `error.type` `query_failed`,
 * records the outcome `failed`, emits no orphan event, and rejects the run with a fixed `Error`
 * once the span has ended (the entry point turns that into a non-zero exit).
 */
export async function runOrphanMarkerCheck(options: RunOrphanMarkerCheckOptions): Promise<void> {
  const { queryClient } = options;
  const completed = await runScript(
    'orphan-marker-check-job',
    () =>
      withIdentitySpan(CHECK_SPAN, {}, async (span) => {
        let sets: Awaited<ReturnType<typeof queryBothSets>>;
        try {
          sets = await queryBothSets(queryClient);
        } catch {
          // Contained, not rethrown: a throw here would record `error.type` `internal`.
          span.fail('query_failed');
          recordIdentityMetric(CHECKS_METRIC, 1, { [CHECK_OUTCOME]: 'failed' });
          return false;
        }
        for (const tenantId of sets.markers) {
          if (sets.requests.has(tenantId)) continue;
          emitIdentityEvent({
            name: ORPHAN_MARKER_EVENT,
            severity: 'ERROR',
            attributes: { 'tayzu.tenant.id': tenantId },
          });
        }
        recordIdentityMetric(CHECKS_METRIC, 1, { [CHECK_OUTCOME]: 'completed' });
        return true;
      }),
    { telemetry: options.telemetry },
  );
  if (!completed) throw queryFailed();
}
