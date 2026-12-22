/**
 * The password-reset timing probe of change 049 (design D8, Q23), for `G-LOAD-I5`: how long the
 * request route takes for a known and for an unknown synthetic address. It runs against the
 * sandbox only, stops at the first answer that is not `200`, and prints durations and counts,
 * never an address, a body or an error's text.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { readHttpsOrigin } from './https-origin.js';

export interface ResetTimingConfig {
  targetUrl: string;
  knownEmail: string;
  unknownEmail: string;
  /** Per address. */
  samples: number;
}

/** Milliseconds. */
export interface TimingSummary {
  p50: number;
  p95: number;
  p99: number;
}

export type ResetTimingResult =
  | {
      outcome: 'completed';
      known: TimingSummary;
      unknown: TimingSummary;
      /** Known minus unknown. */
      difference: TimingSummary;
    }
  | { outcome: 'rate_limited' | 'failed' };

export interface ResetTimingDeps {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  write?: (line: string) => void;
}

const ROUTE = '/v1/auth/password-reset/request';
/** The only CSRF header value the production routes accept (`x-csrf-token: orpc`). */
const CSRF_VALUE = 'orpc';
/**
 * The hourly recipient cap (Q23): past it a known address silently takes the cheaper suppressed
 * path, so more samples would measure a value that is too low.
 */
const MAX_SAMPLES = 5;
/** The route admits 10 requests per client address, and forgets them after 60 idle seconds. */
const ROUTE_LIMIT = 10;
const ROUTE_IDLE_MS = 65_000;
/** Lets the work one request leaves behind finish before the next is timed. */
const SPACING_MS = 1_000;
const REQUEST_TIMEOUT_MS = 30_000;

function readRequired(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

/** Throws, naming the variable and never its value. */
export function readResetTimingConfig(env: NodeJS.ProcessEnv): ResetTimingConfig {
  if (env['RESET_TIMING_ENVIRONMENT'] !== 'sandbox') {
    throw new Error('RESET_TIMING_ENVIRONMENT must be "sandbox": no other environment is probed');
  }
  const samples = Number(env['RESET_TIMING_SAMPLES'] ?? MAX_SAMPLES);
  if (!Number.isInteger(samples) || samples < 1 || samples > MAX_SAMPLES) {
    throw new Error(`RESET_TIMING_SAMPLES must be an integer from 1 to ${String(MAX_SAMPLES)}`);
  }
  return {
    targetUrl: readHttpsOrigin(env, 'RESET_TIMING_TARGET_URL'),
    knownEmail: readRequired(env, 'RESET_TIMING_KNOWN_EMAIL'),
    unknownEmail: readRequired(env, 'RESET_TIMING_UNKNOWN_EMAIL'),
    samples,
  };
}

/** Nearest rank: the `ceil(p / 100 * n)`-th smallest value. */
export function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil((p * sorted.length) / 100) - 1] ?? Number.NaN;
}

function summarize(values: readonly number[]): TimingSummary {
  return {
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    p99: percentile(values, 99),
  };
}

export async function runResetTimingProbe(
  config: ResetTimingConfig,
  deps: ResetTimingDeps = {},
): Promise<ResetTimingResult> {
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? (() => performance.now());
  const sleep = deps.sleep ?? ((ms: number) => delay(ms));
  const known: number[] = [];
  const unknown: number[] = [];

  /** One timed request: its duration, or why the run stops. */
  async function time(email: string): Promise<number | 'rate_limited' | 'failed'> {
    try {
      const start = now();
      const response = await doFetch(`${config.targetUrl}${ROUTE}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-csrf-token': CSRF_VALUE,
          origin: config.targetUrl,
        },
        body: JSON.stringify({ email }),
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const duration = now() - start;
      // Read to the end, so that the next request reuses the connection.
      await response.arrayBuffer();
      if (response.status === 429) return 'rate_limited';
      return response.status === 200 ? duration : 'failed';
    } catch {
      return 'failed';
    }
  }

  // Each pair swaps its order. The known address goes first, so the cost of opening the
  // connection can only widen the difference, never hide it.
  const order = Array.from({ length: config.samples }, (_unused, index) =>
    index % 2 === 0 ? [known, unknown] : [unknown, known],
  ).flat();
  for (const [index, durations] of order.entries()) {
    if (index > 0) await sleep(index % ROUTE_LIMIT === 0 ? ROUTE_IDLE_MS : SPACING_MS);
    const result = await time(durations === known ? config.knownEmail : config.unknownEmail);
    if (typeof result === 'string') return { outcome: result };
    durations.push(result);
  }

  const [ofKnown, ofUnknown] = [summarize(known), summarize(unknown)];
  return {
    outcome: 'completed',
    known: ofKnown,
    unknown: ofUnknown,
    difference: {
      p50: ofKnown.p50 - ofUnknown.p50,
      p95: ofKnown.p95 - ofUnknown.p95,
      p99: ofKnown.p99 - ofUnknown.p99,
    },
  };
}

function summaryLine(label: string, { p50, p95, p99 }: TimingSummary): string {
  const ms = (value: number): string => `${String(Math.round(value * 10) / 10)} ms`;
  return `${label}: p50 ${ms(p50)}, p95 ${ms(p95)}, p99 ${ms(p99)}`;
}

/** Writes the summary and returns the exit code: 0, 1 when the run stopped, 2 on bad input. */
export async function resetTimingMain(
  env: NodeJS.ProcessEnv,
  deps: ResetTimingDeps = {},
): Promise<number> {
  const write = deps.write ?? console.log;
  let config: ResetTimingConfig;
  try {
    config = readResetTimingConfig(env);
  } catch (error) {
    write(`reset timing: ${error instanceof Error ? error.message : 'invalid configuration'}`);
    return 2;
  }
  const result = await runResetTimingProbe(config, deps);
  if (result.outcome !== 'completed') {
    write(
      result.outcome === 'rate_limited'
        ? 'reset timing: stopped at a 429, no result'
        : 'reset timing: stopped at an answer that is not 200, or at none; no result',
    );
    return 1;
  }
  write(summaryLine('known', result.known));
  write(summaryLine('unknown', result.unknown));
  write(summaryLine('difference', result.difference));
  write(`samples: ${String(config.samples)} per address`);
  return 0;
}

const isDirectlyExecuted =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectlyExecuted) {
  process.exitCode = await resetTimingMain(process.env);
}
