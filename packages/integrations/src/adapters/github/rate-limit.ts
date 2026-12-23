/** When to wait for the rate limit of GitHub (004 design D11). */
const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** The clocks can differ, and `reset` has no milliseconds. */
const CUSHION = SECOND;
/** GitHub's windows last an hour. A longer wait is a wrong answer, and could overflow a timer. */
const LONGEST_WAIT = 65 * MINUTE;
/** The part of the limit that stays for others, and for live events. */
const RESERVE = 0.1;

export interface RateLimit {
  readonly limit: number;
  readonly remaining: number;
  /** Epoch milliseconds. */
  readonly reset: number;
}

function readNumber(headers: Headers, name: string): number | undefined {
  const value = headers.get(name);
  return value !== null && /^\d+$/.test(value) ? Number(value) : undefined;
}

export function readRateLimit(headers: Headers): RateLimit | undefined {
  const limit = readNumber(headers, 'x-ratelimit-limit');
  const remaining = readNumber(headers, 'x-ratelimit-remaining');
  const reset = readNumber(headers, 'x-ratelimit-reset');
  if (limit === undefined || remaining === undefined || reset === undefined) return undefined;
  return { limit, remaining, reset: reset * SECOND };
}

const untilReset = (reset: number, now: number): number =>
  Math.min(Math.max(reset - now, 0) + CUSHION, LONGEST_WAIT);

/** How long to wait before the next request, or `undefined`. */
export function reserveWait(rate: RateLimit | undefined, now: number): number | undefined {
  if (rate === undefined || rate.reset <= now) return undefined;
  return rate.remaining <= rate.limit * RESERVE ? untilReset(rate.reset, now) : undefined;
}

/**
 * How long to wait after a refusal, or `undefined` when it is not about the limit. `earlier` counts
 * the waits before this one.
 */
export function refusalWait(
  answer: { readonly status: number; readonly headers: Headers; readonly text: string },
  earlier: number,
  now: number,
): number | undefined {
  const { status, headers, text } = answer;
  if (status !== 403 && status !== 429) return undefined;
  const retryAfter = readNumber(headers, 'retry-after');
  if (retryAfter !== undefined) return Math.min(retryAfter * SECOND + CUSHION, LONGEST_WAIT);
  const reset = readNumber(headers, 'x-ratelimit-reset');
  if (reset !== undefined && readNumber(headers, 'x-ratelimit-remaining') === 0) {
    return untilReset(reset * SECOND, now);
  }
  // Without headers, only its text tells a secondary limit from a permission that is missing.
  if (status === 403 && !/rate limit/i.test(text)) return undefined;
  return Math.min(MINUTE * 2 ** earlier, LONGEST_WAIT);
}
