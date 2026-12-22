/**
 * `049` task 4.3 (design D8; gate `G-LOAD-I5`). Spec `platform-deployment`, requirement
 * "A deployed environment is verified from outside":
 *
 * > #### Scenario: The timing probe refuses production
 * > - **WHEN** the timing probe is started with production as its environment
 * > - **THEN** it exits with an error before sending any request
 *
 * ## Contract (`scripts/rehearsal/reset-timing-probe.ts` does not exist yet)
 *
 * ```ts
 * export interface ResetTimingConfig {
 *   targetUrl: string; knownEmail: string; unknownEmail: string;
 *   samples: number; // per address
 * }
 * // Throws, naming the variable and never its value.
 * export function readResetTimingConfig(env: NodeJS.ProcessEnv): ResetTimingConfig;
 * // Nearest rank: the ceil(p / 100 * n)-th smallest value.
 * export function percentile(values: readonly number[], p: number): number;
 * export interface TimingSummary { p50: number; p95: number; p99: number } // milliseconds
 * export type ResetTimingResult =
 *   | { outcome: 'completed'; known: TimingSummary; unknown: TimingSummary;
 *       difference: TimingSummary } // known minus unknown
 *   | { outcome: 'rate_limited' | 'failed' };
 * export interface ResetTimingDeps {
 *   fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void>;
 *   write?: (line: string) => void;
 * }
 * export function runResetTimingProbe(
 *   config: ResetTimingConfig, deps?: ResetTimingDeps,
 * ): Promise<ResetTimingResult>;
 * // Writes a `known`, an `unknown` and a `difference` line, and the sample count per address
 * // (`samples: 5` or `5 samples`); returns the exit code.
 * export function resetTimingMain(env: NodeJS.ProcessEnv, deps?: ResetTimingDeps): Promise<number>;
 * ```
 *
 * Environment: `RESET_TIMING_ENVIRONMENT` (only `sandbox`), `RESET_TIMING_TARGET_URL`,
 * `RESET_TIMING_KNOWN_EMAIL`, `RESET_TIMING_UNKNOWN_EMAIL`, `RESET_TIMING_SAMPLES` (1 to 5,
 * default 5: the hourly recipient cap `PASSWORD_RESET_RECIPIENT`, past which a known address
 * silently takes the cheaper suppressed path; design Q23). The bound is the environment
 * reader's: the longer series below call `runResetTimingProbe` with a config object.
 *
 * The route's limit is 10 requests in 60 seconds per client address, and its bucket only
 * resets after 60 seconds without an admitted request (`consumeRateLimitBucket`), so an even
 * spacing of 6 seconds is refused at the eleventh request. The fake server counts the same way.
 */
import { describe, expect, it } from 'vitest';

import {
  percentile,
  readResetTimingConfig,
  resetTimingMain,
  runResetTimingProbe,
  type ResetTimingConfig,
  type ResetTimingDeps,
} from '../../../scripts/rehearsal/reset-timing-probe.js';

const TARGET = 'https://sandbox.tayzu.test';
const KNOWN = 'known-canary@example.test';
const UNKNOWN = 'unknown-canary@example.test';
const ROUTE = '/v1/auth/password-reset/request';
const ROUTE_MAX = 10;
const ROUTE_WINDOW_MS = 60_000;

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    RESET_TIMING_ENVIRONMENT: 'sandbox',
    RESET_TIMING_TARGET_URL: TARGET,
    RESET_TIMING_KNOWN_EMAIL: KNOWN,
    RESET_TIMING_UNKNOWN_EMAIL: UNKNOWN,
    ...overrides,
  };
}

/** A config past the environment reader's bound, for series long enough to tell the ranks apart. */
function configOf(samples: number): ResetTimingConfig {
  return { targetUrl: TARGET, knownEmail: KNOWN, unknownEmail: UNKNOWN, samples };
}

/** 10, 20, ... in an order that is not sorted. */
function series(length: number, step: number): number[] {
  return Array.from({ length }, (_unused, index) => (((index * 7) % length) + 1) * step);
}

interface FakeOptions {
  readonly known?: readonly number[];
  readonly unknown?: readonly number[];
  /** The 1-based request that gets `status` whatever the bucket holds. */
  readonly override?: { readonly at: number; readonly status: number };
  readonly reject?: boolean;
}

/** The reset request route on a virtual clock. */
function fake(options: FakeOptions = {}) {
  let clock = 1_000_000;
  let count = 0;
  let lastAdmitted = -Infinity;
  const requests: { email: string; redirect: string | undefined }[] = [];
  const statuses: number[] = [];
  const lines: string[] = [];
  const left = { known: [...(options.known ?? [])], unknown: [...(options.unknown ?? [])] };

  const answer = (status: number): Response => {
    statuses.push(status);
    return new Response(JSON.stringify({ accepted: status === 200 }), {
      status,
      headers: status === 302 ? { location: 'https://elsewhere.example/' } : {},
    });
  };
  const deps: ResetTimingDeps = {
    now: () => clock,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    write: (line) => {
      lines.push(line);
    },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const { email } = (await request.json()) as { email: string };
      requests.push({ email, redirect: init?.redirect });
      if (options.reject) throw new TypeError(`fetch failed for ${email}`);
      expect(request.method).toBe('POST');
      expect(request.url).toBe(`${TARGET}${ROUTE}`);
      expect(request.headers.get('content-type')).toMatch(/^application\/json/);
      expect(request.headers.get('x-csrf-token')).toBe('orpc');
      expect(request.headers.get('origin')).toBe(TARGET);
      if (options.override?.at === requests.length) return answer(options.override.status);
      if (clock - lastAdmitted >= ROUTE_WINDOW_MS) count = 0;
      if (count >= ROUTE_MAX) return answer(429);
      count += 1;
      lastAdmitted = clock;
      clock += (email === KNOWN ? left.known.shift() : left.unknown.shift()) ?? 25;
      return answer(200);
    },
  };
  return { deps, requests, statuses, lines };
}

describe('The timing probe refuses production (049 task 4.3)', () => {
  it.each(['production', 'Production', 'prod', 'staging', 'sandbox-production', '', undefined])(
    'RESET_TIMING_ENVIRONMENT %j exits with an error before any request',
    async (environment) => {
      const { deps, requests, lines } = fake();

      const code = await resetTimingMain(env({ RESET_TIMING_ENVIRONMENT: environment }), deps);

      expect(code).not.toBe(0);
      expect(requests).toEqual([]);
      expect(lines.join('\n')).toContain('RESET_TIMING_ENVIRONMENT');
    },
  );

  it.each([
    ['RESET_TIMING_TARGET_URL', undefined],
    ['RESET_TIMING_TARGET_URL', 'http://sandbox.tayzu.test'],
    ['RESET_TIMING_TARGET_URL', 'https://user:pass@sandbox.tayzu.test'],
    ['RESET_TIMING_TARGET_URL', 'https://sandbox.tayzu.test/path'],
    ['RESET_TIMING_KNOWN_EMAIL', undefined],
    ['RESET_TIMING_UNKNOWN_EMAIL', undefined],
    ['RESET_TIMING_SAMPLES', '0'],
    ['RESET_TIMING_SAMPLES', '-1'],
    ['RESET_TIMING_SAMPLES', '1.5'],
    ['RESET_TIMING_SAMPLES', 'many'],
    ['RESET_TIMING_SAMPLES', '6'],
    ['RESET_TIMING_SAMPLES', '100'],
  ])('%s=%s is refused before any request', async (name, value) => {
    const { deps, requests, lines } = fake();

    expect(await resetTimingMain(env({ [name]: value }), deps)).not.toBe(0);
    expect(requests).toEqual([]);
    expect(lines.join('\n')).toContain(name);
  });

  it('takes 5 samples per address by default, and 1 to 5 when set (Q23)', () => {
    expect(readResetTimingConfig(env()).samples).toBe(5);
    expect(readResetTimingConfig(env({ RESET_TIMING_SAMPLES: '1' })).samples).toBe(1);
    expect(readResetTimingConfig(env({ RESET_TIMING_SAMPLES: '5' })).samples).toBe(5);
  });
});

describe('The timing probe measures (049 task 4.3, design D8)', () => {
  it('percentiles are nearest rank, over unsorted values, which stay as they were', () => {
    const values = series(100, 1);
    const before = [...values];

    expect([50, 95, 99].map((p) => percentile(values, p))).toEqual([50, 95, 99]);
    expect(values).toEqual(before);
    expect(percentile([7], 99)).toBe(7);
    // Numeric order, not text order.
    expect(percentile([9, 10, 100], 50)).toBe(10);
  });

  it('reports p50, p95 and p99 of each address and their difference', async () => {
    const { deps, requests } = fake({ known: series(20, 10), unknown: series(20, 4) });

    const result = await runResetTimingProbe(configOf(20), deps);

    expect(result).toEqual({
      outcome: 'completed',
      known: { p50: 100, p95: 190, p99: 200 },
      unknown: { p50: 40, p95: 76, p99: 80 },
      difference: { p50: 60, p95: 114, p99: 120 },
    });
    expect(requests.filter(({ email }) => email === KNOWN)).toHaveLength(20);
    expect(requests.filter(({ email }) => email === UNKNOWN)).toHaveLength(20);
  });

  it("stays under the route's limit, whose bucket resets only after an idle minute", async () => {
    const { deps, statuses } = fake();

    const result = await runResetTimingProbe(configOf(30), deps);

    expect(result.outcome).toBe('completed');
    expect(statuses).toHaveLength(60);
    expect(statuses.filter((status) => status !== 200)).toEqual([]);
  });

  it('prints the three lines and the sample count, and never an address', async () => {
    const { deps, lines, requests } = fake({ known: series(5, 10), unknown: series(5, 4) });

    expect(await resetTimingMain(env(), deps)).toBe(0);

    const line = (label: string): string => lines.find((entry) => entry.startsWith(label)) ?? '';
    expect(requests).toHaveLength(10);
    expect(line('known')).toMatch(/p50\D*30(?!\d).*p95\D*50(?!\d).*p99\D*50(?!\d)/);
    expect(line('unknown')).toMatch(/p50\D*12(?!\d).*p95\D*20(?!\d).*p99\D*20(?!\d)/);
    expect(line('difference')).toMatch(/p50\D*18(?!\d).*p95\D*30(?!\d).*p99\D*30(?!\d)/);
    expect(lines.join('\n')).not.toMatch(/@|canary/);
  });

  it.each([3, 5])('states the sample count per address (%i)', async (samples) => {
    const { deps, lines } = fake();

    expect(await resetTimingMain(env({ RESET_TIMING_SAMPLES: String(samples) }), deps)).toBe(0);
    expect(lines.join('\n')).toMatch(
      new RegExp(
        `\\bsamples\\b\\D*${String(samples)}(?!\\d)|(?<!\\d)${String(samples)} samples\\b`,
      ),
    );
  });
});

describe('The timing probe stops (049 task 4.3, design D8)', () => {
  it.each([1, 4])('at the first 429 (request %i), with an error', async (at) => {
    const { deps, requests, lines } = fake({ override: { at, status: 429 } });

    expect(await resetTimingMain(env(), deps)).not.toBe(0);
    expect(requests).toHaveLength(at);
    expect(lines.join('\n')).toContain('429');
    expect(lines.join('\n')).not.toMatch(/@|canary/);
  });

  it.each([302, 403, 404, 500])(
    'at an answer that is not the 200 it times (%i)',
    async (status) => {
      const { deps, requests } = fake({ override: { at: 2, status } });

      expect(await resetTimingMain(env(), deps)).not.toBe(0);
      expect(requests).toHaveLength(2);
      expect(requests.map(({ redirect }) => redirect)).not.toContain('follow');
      expect(requests.map(({ redirect }) => redirect)).not.toContain(undefined);
    },
  );

  it('at a network error, whose text is not printed', async () => {
    const { deps, requests, lines } = fake({ reject: true });

    expect(await resetTimingMain(env(), deps)).not.toBe(0);
    expect(requests).toHaveLength(1);
    expect(lines.join('\n')).not.toMatch(/@|canary/);
  });
});
