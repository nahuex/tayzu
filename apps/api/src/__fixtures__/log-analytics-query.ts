/**
 * An in-process fake of the Log Analytics query client of the orphan-marker check
 * (`046-azure-deployment-and-first-release` design D19, Q96; tasks 10a.2, 10a.3 and 10a.6).
 *
 * The job sends two fixed KQL texts to the Log Analytics query API
 * (`https://api.loganalytics.azure.com/v1/workspaces/<id>/query`, timespan `P16D`): one lists the
 * tenant ids of `catalog.audit.org_deletion_marker_seen`, the other those of
 * `catalog.audit.org_deletion_requested`. The real client (task 10a.4) answers the API's JSON
 * body, as `await response.json()` gives it; this fake answers the same shape:
 *
 * ```json
 * { "tables": [{ "name": "PrimaryResult",
 *                "columns": [{ "name": "tenantId", "type": "string" }],
 *                "rows": [["<tenant id>"], ...] }] }
 * ```
 *
 * The fake tells the two queries apart by the event name in the text only (one text must carry
 * exactly one of the two names), so the job's own query texts decide which rows it gets. It
 * records every call, text and timespan, so a test can pin the texts.
 */

export const MARKER_SEEN_EVENT = 'catalog.audit.org_deletion_marker_seen';
export const DELETION_REQUESTED_EVENT = 'catalog.audit.org_deletion_requested';

/** The column the queries project the tenant id into. */
export const TENANT_COLUMN = 'tenantId';

export interface LogAnalyticsQueryCall {
  readonly kql: string;
  readonly timespan: string;
}

/** The rows each query answers, one tenant id per row, in order, duplicates kept. */
export interface FakeLogAnalyticsData {
  readonly markerSeen: readonly string[];
  readonly deletionRequested: readonly string[];
}

export interface FakeLogAnalyticsQueryClient {
  /** Every call so far, in order. */
  readonly calls: LogAnalyticsQueryCall[];
  query(kql: string, timespan: string): Promise<unknown>;
}

/** A well-formed query API body with one `tenantId` row per id. */
export function logAnalyticsBody(tenantIds: readonly string[]): unknown {
  const body = {
    tables: [
      {
        name: 'PrimaryResult',
        columns: [{ name: TENANT_COLUMN, type: 'string' }],
        rows: tenantIds.map((tenantId) => [tenantId]),
      },
    ],
  };
  // What `response.json()` yields: plain parsed JSON, no shared references.
  return JSON.parse(JSON.stringify(body)) as unknown;
}

/**
 * A query client answering `data`: the marker rows for a text that names
 * `catalog.audit.org_deletion_marker_seen`, the request rows for one that names
 * `catalog.audit.org_deletion_requested`. A text naming both, or neither, is rejected, so a
 * query the job got wrong never silently reads the other set.
 */
export function createFakeQueryClient(data: FakeLogAnalyticsData): FakeLogAnalyticsQueryClient {
  const calls: LogAnalyticsQueryCall[] = [];
  return {
    calls,
    query(kql: string, timespan: string): Promise<unknown> {
      calls.push({ kql, timespan });
      const marker = kql.includes(MARKER_SEEN_EVENT);
      const requested = kql.includes(DELETION_REQUESTED_EVENT);
      if (marker && !requested) return Promise.resolve(logAnalyticsBody(data.markerSeen));
      if (requested && !marker) return Promise.resolve(logAnalyticsBody(data.deletionRequested));
      return Promise.reject(new Error('fake query client: the text names neither or both events'));
    },
  };
}
