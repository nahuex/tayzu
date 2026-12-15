/**
 * A recording fake of `fetch` for the Log Analytics query client of the orphan-marker check
 * (`046-azure-deployment-and-first-release` design D19, Q96; task 10a.3).
 *
 * The client under test (`createLogAnalyticsQueryClient` of `scripts/orphan-marker-check-job.ts`)
 * receives `fetch` as an option, so the HTTP-level cases (a non-2xx answer, a timeout, an invalid
 * body, a network failure) run offline. The fake normalizes each call through `new Request(...)`,
 * so the recorded method, headers and body do not depend on how the client spelled its `init`
 * (a plain object, a `Headers`, a string body).
 */
import { MARKER_SEEN_EVENT, DELETION_REQUESTED_EVENT } from './log-analytics-query.js';

export interface RecordedFetchCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  /** The request body, read as text. */
  readonly body: string;
  /** The signal the client passed, if any (the timeout's abort signal). */
  readonly signal: AbortSignal | undefined;
}

/** Answers one recorded call. */
export type FetchResponder = (call: RecordedFetchCall) => Promise<Response>;

export interface FakeFetch {
  /** Every call so far, in order. */
  readonly calls: RecordedFetchCall[];
  readonly fetch: typeof globalThis.fetch;
}

export function createFakeFetch(respond: FetchResponder): FakeFetch {
  const calls: RecordedFetchCall[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const call: RecordedFetchCall = {
      url: request.url,
      method: request.method,
      headers: request.headers,
      body: await request.text(),
      signal,
    };
    calls.push(call);
    return respond(call);
  };
  return { calls, fetch };
}

/** An answer with `status` and the raw `text` as its body, typed as JSON. */
export function answerText(status: number, text: string): Promise<Response> {
  return Promise.resolve(
    new Response(text, { status, headers: { 'content-type': 'application/json; charset=utf-8' } }),
  );
}

/**
 * A request that never answers on its own. Like the real `fetch`, it rejects once the client's
 * signal aborts, here with `error` (a test puts marker text in it, as a real network error
 * quotes the URL). Without a signal it never settles.
 */
export function hangUntilAborted(call: RecordedFetchCall, error: Error): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    const { signal } = call;
    if (signal === undefined) return;
    if (signal.aborted) {
      reject(error);
      return;
    }
    signal.addEventListener(
      'abort',
      () => {
        reject(error);
      },
      { once: true },
    );
  });
}

/** The `query` field of a recorded call's JSON body, or `undefined`. */
function queryTextOf(call: RecordedFetchCall): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.body);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const query: unknown = (parsed as Readonly<Record<string, unknown>>)['query'];
  return typeof query === 'string' ? query : undefined;
}

/**
 * Routes each call by the event name in its KQL text, as `createFakeQueryClient` does: a text
 * naming `catalog.audit.org_deletion_marker_seen` goes to `markerSeen`, one naming
 * `catalog.audit.org_deletion_requested` to `deletionRequested`. Any other call (no JSON body,
 * no `query`, neither or both names) answers 400 with an empty body, so a malformed request
 * never silently reads either set.
 */
export function routeByQuery(responders: {
  readonly markerSeen: FetchResponder;
  readonly deletionRequested: FetchResponder;
}): FetchResponder {
  return (call) => {
    const query = queryTextOf(call);
    const marker = query?.includes(MARKER_SEEN_EVENT) ?? false;
    const requested = query?.includes(DELETION_REQUESTED_EVENT) ?? false;
    if (marker && !requested) return responders.markerSeen(call);
    if (requested && !marker) return responders.deletionRequested(call);
    return answerText(400, '');
  };
}
