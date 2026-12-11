/**
 * Task 10.5 of `046-azure-deployment-and-first-release` (design D12, the Job and Prune age
 * bullets; Observability contract): the prune job of `auth.rate_limit` deletes only the records
 * whose last request is older than the prune age, seven days.
 *
 * Spec scenario (`specs/auth-and-rbac/spec.md`, "Expired rate-limit records are pruned", quoted):
 *
 * > #### Scenario: Only records older than the prune age are deleted
 * >
 * > - **GIVEN** rate-limit records whose last request is six days, seven days and one second,
 * >   and thirty days old
 * > - **WHEN** the prune job runs
 * > - **THEN** the two older records are deleted, the six-day record remains, and the run's
 * >   counter records two
 *
 * The requirement adds: "It MUST never delete a record whose last request is within the prune
 * age ... Each run MUST record the number of records deleted and its outcome ... with no key
 * value in any signal." D12: the job repeats `delete from auth.rate_limit where id in (select id
 * from auth.rate_limit where last_request < now() - interval '7 days' limit 5000)` until a
 * statement deletes fewer than 5 000 rows or 200 statements have run, then flushes telemetry;
 * "seven days, fixed in code and exported by `@tayzu/auth`". The Observability contract: the
 * span `auth.rate_limit.prune` (one per run, `INTERNAL`, tracer `@tayzu/auth`, no required
 * attribute, `error.type` only on failure), the counters `tayzu.auth.rate_limit.pruned`
 * (`{record}`, no attribute) and `tayzu.auth.rate_limit.prune_runs` (`{run}`,
 * `tayzu.auth.rate_limit.prune.outcome` = `completed` | `capped` | `failed`), and the event
 * `auth.rate_limit.prune_completed` (INFO, no attribute). Forbidden: any key, count per key,
 * address, client id or SQL text.
 *
 * Batches and the cap (task 10.6), the telemetry guard, the role refusal, the failure path and
 * the final flush (task 10.7) are asserted in the blocks after this one; see their comments.
 *
 * ## Production symbols expected
 *
 * ```ts
 * // packages/auth (exported from `@tayzu/auth`): D12's prune age, in seconds.
 * export const RATE_LIMIT_PRUNE_AGE_SECONDS: 604_800;
 *
 * // apps/api/scripts/prune-rate-limit-job.ts
 * export interface RunPruneRateLimitOptions {
 *   // A `tayzu_rate_limit_prune` pool (RATE_LIMIT_PRUNE_DATABASE_URL in production).
 *   readonly pool: Pool;
 *   // Test seams (10.6), defaults 5 000 and 200; never read from the environment.
 *   readonly batchSize?: number;
 *   readonly statementCap?: number;
 *   // Test seam only, like `RunPurgeWarningOptions.tenantIds`: when given, the delete's
 *   // sub-select also carries `and id = any($1::text[])`, bound, so a run on the shared test
 *   // database only ever sees the listed records. `main` never sets it.
 *   readonly recordIds?: readonly string[];
 *   readonly env?: RunScriptOptions['env'];
 *   // Forwarded to `runScript` (its final flush).
 *   readonly telemetry?: Telemetry;
 * }
 * // One prune pass inside `runScript('prune-rate-limit-job', ...)` (role check
 * // `tayzu_rate_limit_prune`), in one `auth.rate_limit.prune` span.
 * export function runPruneRateLimit(options: RunPruneRateLimitOptions): Promise<unknown>;
 * ```
 *
 * ## Shared database, and why the counter assertion is deterministic
 *
 * `auth.rate_limit` is not tenant-scoped and D12's delete is global. Other files seed expired
 * records in parallel and assert on them (`packages/db/src/rate-limit-prune-grants.int.test.ts`
 * seeds 8- and 30-day-old records and deletes them through its own scoped statement), so an
 * unscoped run from this file would delete their rows under them, and its counter would count
 * them. So every run here passes `recordIds` with this file's own random record ids: the
 * statement then sees only this file's rows, and the number it deletes, hence the counter, is
 * exactly the number of this file's expired rows in the list. One test pins that the seam
 * leaves an expired record outside the list untouched. The telemetry harness is this file's
 * own (Vitest isolates test files), the tests of a file run one after the other, and every test
 * starts with `harness.reset()`, so the counter's points after a run are that run's only (delta
 * temporality, `packages/observability/CLAUDE.md`). Presence and absence are always read by this
 * file's own ids, through the owner pool.
 *
 * ## Why this fails right now
 *
 * `scripts/prune-rate-limit-job.ts` is the task 10.4 scaffold: it exports only `main`, which
 * runs no statement, so `runPruneRateLimit` does not exist, nothing is deleted and no prune
 * signal is emitted; `@tayzu/auth` exports no `RATE_LIMIT_PRUNE_AGE_SECONDS` yet.
 */
// Load-bearing import order (design D1 of `043`): the telemetry harness registers before
// `../scripts/prune-rate-limit-job.js` (and `@tayzu/auth`) obtain their tracer, meter and logger.
import { registration, type TelemetryTestHarness } from './__fixtures__/link-telemetry.js';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { api } from '@opentelemetry/sdk-node';
import { RATE_LIMIT_PRUNE_AGE_SECONDS } from '@tayzu/auth';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getAuthTestDatabase,
  getOwnerPool,
  getPurgeTestDatabase,
  getPurgeWarningTestDatabase,
  getRateLimitPruneTestDatabase,
  getTestDatabase,
} from '../../../packages/db/src/harness.js';
import { main, runPruneRateLimit } from '../scripts/prune-rate-limit-job.js';
import { FixedMessageError } from '../scripts/script-config.js';
import type { Telemetry } from './telemetry.js';

/**
 * `createPool` of `@tayzu/db`, mocked for `main` (task 10.7, the purge-warning job's pattern):
 * the injected env carries a sentinel URL, and a test hands back a pool (or a view of one). No
 * other test of this file builds a pool through it.
 */
const createPoolMock = vi.hoisted(() => vi.fn<(url: string) => Pool>());

vi.mock('@tayzu/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tayzu/db')>()),
  createPool: createPoolMock,
}));

const PRUNE_SPAN = 'auth.rate_limit.prune';
const PRUNED_COUNTER = 'tayzu.auth.rate_limit.pruned';
const RUNS_COUNTER = 'tayzu.auth.rate_limit.prune_runs';
const OUTCOME = 'tayzu.auth.rate_limit.prune.outcome';
const COMPLETED_EVENT = 'auth.rate_limit.prune_completed';
const FAILED_EVENT = 'auth.rate_limit.prune_failed';

const DAY_SECONDS = 86_400;
/** OpenTelemetry `SeverityNumber.INFO`. */
const SEVERITY_INFO = 9;

function registeredHarness(): TelemetryTestHarness {
  if ('error' in registration) {
    throw new Error(`createTelemetryTestHarness() failed: ${String(registration.error)}`, {
      cause: registration.error,
    });
  }
  return registration.harness;
}

/** `runScript`'s final flush: the harness's, so no SDK starts. */
function harnessTelemetry(harness: TelemetryTestHarness): Telemetry {
  return { shutdown: () => harness.forceFlush() };
}

// ---------------------------------------------------------------------------
// Seeding and reads, through the owner pool.

interface SeededRecord {
  readonly id: string;
  /** A random marker: it must reach no signal. */
  readonly key: string;
}

/**
 * One `auth.rate_limit` record whose last request is `ageSeconds` seconds before the seeding
 * statement's `now()`. The prune's own `now()` is later, so the record is at least that old
 * when the job runs.
 */
/** Every id this file seeded, removed in `afterAll` so no other file's run ever counts one. */
const seededIds: string[] = [];

async function seedRecord(owner: Pool, ageSeconds: number): Promise<SeededRecord> {
  const record = { id: `rl-prune-${randomUUID()}`, key: `prune-job-test:${randomUUID()}` };
  seededIds.push(record.id);
  await owner.query(
    `insert into auth.rate_limit (id, key, count, last_request)
     values ($1, $2, 3, now() - make_interval(secs => $3::double precision))`,
    [record.id, record.key, ageSeconds],
  );
  return record;
}

/** The ids, among `ids`, that are still in `auth.rate_limit`. */
async function remainingIds(owner: Pool, ids: readonly string[]): Promise<string[]> {
  const { rows } = await owner.query<{ id: string }>(
    'select id from auth.rate_limit where id = any($1::text[]) order by id',
    [[...ids]],
  );
  return rows.map((row) => row.id);
}

// ---------------------------------------------------------------------------
// Telemetry reads.

interface Point {
  readonly value: number;
  readonly attributes: Readonly<Record<string, unknown>>;
}

/** Every data point of `name` exported so far (a counter's SUM points). */
function points(harness: TelemetryTestHarness, name: string): Point[] {
  const collected: Point[] = [];
  for (const resourceMetrics of harness.metricExporter.getMetrics()) {
    for (const scopeMetrics of resourceMetrics.scopeMetrics) {
      for (const metric of scopeMetrics.metrics) {
        if (metric.descriptor.name !== name) continue;
        for (const point of metric.dataPoints) {
          collected.push({ value: Number(point.value), attributes: point.attributes });
        }
      }
    }
  }
  return collected;
}

function total(list: readonly Point[]): number {
  return list.reduce((sum, point) => sum + point.value, 0);
}

function spansNamed(harness: TelemetryTestHarness, name: string) {
  return harness.spanExporter.getFinishedSpans().filter((span) => span.name === name);
}

function logRecords(harness: TelemetryTestHarness, name: string) {
  return harness.logExporter.getFinishedLogRecords().filter((record) => record.eventName === name);
}

function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  return [];
}

function attributeStrings(attributes: Readonly<Record<string, unknown>>): string[] {
  return Object.entries(attributes).flatMap(([key, value]) => [key, ...stringsIn(value)]);
}

/** The signals (spans, metric points, log records) in which `marker` appears. */
function signalsCarrying(harness: TelemetryTestHarness, marker: string): string[] {
  const hits: string[] = [];
  for (const span of harness.spanExporter.getFinishedSpans()) {
    const strings = [
      span.name,
      span.status.message ?? '',
      ...attributeStrings(span.attributes),
      ...span.events.flatMap((event) => [event.name, ...attributeStrings(event.attributes ?? {})]),
    ];
    if (strings.some((text) => text.includes(marker))) hits.push(`span ${span.name}`);
  }
  for (const resourceMetrics of harness.metricExporter.getMetrics()) {
    for (const scopeMetrics of resourceMetrics.scopeMetrics) {
      for (const metric of scopeMetrics.metrics) {
        for (const point of metric.dataPoints) {
          if (attributeStrings(point.attributes).some((text) => text.includes(marker))) {
            hits.push(`metric ${metric.descriptor.name}`);
          }
        }
      }
    }
  }
  for (const record of harness.logExporter.getFinishedLogRecords()) {
    const strings = [...stringsIn(record.body), ...attributeStrings(record.attributes)];
    if (strings.some((text) => text.includes(marker))) {
      hits.push(`log ${record.eventName ?? '(no event name)'}`);
    }
  }
  return hits;
}

describe('prune-rate-limit-job: Only records older than the prune age are deleted (046 task 10.5)', () => {
  let harness: TelemetryTestHarness;
  let owner: Pool;
  let prunePool: Pool;

  beforeAll(async () => {
    harness = registeredHarness();
    owner = await getOwnerPool();
    prunePool = (await getRateLimitPruneTestDatabase()).pool;
  }, 120_000);

  beforeEach(async () => {
    await harness.reset();
  });

  afterAll(async () => {
    await owner.query('delete from auth.rate_limit where id = any($1::text[])', [[...seededIds]]);
  });

  it('the prune age is seven days, exported by @tayzu/auth (D12)', () => {
    expect(RATE_LIMIT_PRUNE_AGE_SECONDS, 'seven days, in seconds').toBe(7 * DAY_SECONDS);
  });

  it('Only records older than the prune age are deleted: the six-day record remains, the seven-days-and-one-second and thirty-day records are deleted, and the run’s counter records two', async () => {
    // GIVEN rate-limit records whose last request is six days, seven days and one second, and
    // thirty days old.
    const sixDays = await seedRecord(owner, 6 * DAY_SECONDS);
    const sevenDaysAndOneSecond = await seedRecord(owner, 7 * DAY_SECONDS + 1);
    const thirtyDays = await seedRecord(owner, 30 * DAY_SECONDS);
    const seeded = [sixDays, sevenDaysAndOneSecond, thirtyDays];
    const ids = seeded.map((record) => record.id);
    expect(await remainingIds(owner, ids), 'the three records are seeded').toEqual([...ids].sort());

    // WHEN the prune job runs.
    await runPruneRateLimit({
      pool: prunePool,
      recordIds: ids,
      telemetry: harnessTelemetry(harness),
    });

    // THEN the two older records are deleted, and the six-day record remains.
    expect(
      await remainingIds(owner, ids),
      'only the six-day record remains; the seven-days-and-one-second and thirty-day records are deleted',
    ).toEqual([sixDays.id]);

    // AND the run's counter records two. The run's own flush (runScript's `telemetry`) has
    // exported its points; no flush by the test is needed for that, but one more is harmless.
    await harness.forceFlush();
    const pruned = points(harness, PRUNED_COUNTER);
    expect(total(pruned), `${PRUNED_COUNTER} records the two deleted records`).toBe(2);
    for (const point of pruned) {
      expect(point.attributes, `${PRUNED_COUNTER} carries no attribute`).toEqual({});
    }

    // The run's outcome: one `completed` run, and no other outcome.
    const runs = points(harness, RUNS_COUNTER);
    expect(total(runs), `${RUNS_COUNTER} counts one run`).toBe(1);
    for (const point of runs.filter((entry) => entry.value > 0)) {
      expect(point.attributes, `${RUNS_COUNTER} records the completed outcome only`).toEqual({
        [OUTCOME]: 'completed',
      });
    }

    // `auth.rate_limit.prune_completed` is emitted: once, INFO, with no attribute.
    const completed = logRecords(harness, COMPLETED_EVENT);
    expect(completed, `one ${COMPLETED_EVENT}`).toHaveLength(1);
    expect(completed[0]?.severityNumber, `${COMPLETED_EVENT} is INFO`).toBe(SEVERITY_INFO);
    expect(completed[0]?.attributes, `${COMPLETED_EVENT} carries no attribute`).toEqual({});
    expect(logRecords(harness, FAILED_EVENT), `no ${FAILED_EVENT}`).toHaveLength(0);

    // One `auth.rate_limit.prune` span: INTERNAL, tracer `@tayzu/auth`, not an error, and no
    // attribute (`error.type` is only on failure).
    const spans = spansNamed(harness, PRUNE_SPAN);
    expect(spans, `one ${PRUNE_SPAN} span per run`).toHaveLength(1);
    const [span] = spans;
    expect(span?.kind, 'INTERNAL').toBe(api.SpanKind.INTERNAL);
    expect(span?.instrumentationScope.name, 'tracer @tayzu/auth').toBe('@tayzu/auth');
    expect(span?.status.code, 'a completed run is not an error').not.toBe(api.SpanStatusCode.ERROR);
    expect(span?.attributes, 'a completed run carries no attribute').toEqual({});

    // No key value in any signal.
    for (const record of seeded) {
      expect(signalsCarrying(harness, record.key), 'a record key reaches no signal').toEqual([]);
    }
  }, 120_000);

  it('the recordIds seam leaves an expired record outside the list untouched (shared database)', async () => {
    const listed = await seedRecord(owner, 30 * DAY_SECONDS);
    const unlisted = await seedRecord(owner, 30 * DAY_SECONDS);

    await runPruneRateLimit({
      pool: prunePool,
      recordIds: [listed.id],
      telemetry: harnessTelemetry(harness),
    });

    expect(
      await remainingIds(owner, [listed.id, unlisted.id]),
      'the listed expired record is deleted, the unlisted one is untouched',
    ).toEqual([unlisted.id]);
    await harness.forceFlush();
    expect(total(points(harness, PRUNED_COUNTER)), 'the run counts the listed record only').toBe(1);
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Tasks 10.6 and 10.7: shared helpers.

/** OpenTelemetry `SeverityNumber.ERROR`. */
const SEVERITY_ERROR = 17;

type QueryFn = (...args: unknown[]) => Promise<unknown>;

/** The SQL text of a `query(...)` call: its first argument, or a config object's `text`. */
function queryText(args: readonly unknown[]): string {
  const [first] = args;
  if (typeof first === 'string') return first;
  if (typeof first === 'object' && first !== null && 'text' in first) {
    const { text } = first;
    return typeof text === 'string' ? text : '';
  }
  return '';
}

function isDelete(args: readonly unknown[]): boolean {
  return /\bdelete\b/i.test(queryText(args));
}

interface DeleteObserver {
  /** A view of the target pool; its `end` leaves the shared harness pool open. */
  readonly pool: Pool;
  /** Delete statements that reached the view (run or rejected). */
  readonly attempted: () => number;
  /** The rows each delete statement that ran deleted, in order. */
  readonly rowCounts: () => readonly number[];
}

/**
 * A counting view of `target` (the smoke block's Proxy pattern, `otel-smoke-check.int.test.ts`):
 * every delete statement, on the pool or on a client of it, is counted; from the delete
 * statement numbered `rejectFrom` (0-based) on, it rejects with `rejectWith` instead of reaching
 * the database. Every other statement (the role check) is the target's.
 */
function observeDeletes(
  target: Pool,
  options: { readonly rejectFrom?: number; readonly rejectWith?: Error } = {},
): DeleteObserver {
  let attempted = 0;
  const rowCounts: number[] = [];
  const guard =
    (object: object) =>
    async (...args: unknown[]): Promise<unknown> => {
      const query = Reflect.get(object, 'query', object) as QueryFn;
      if (!isDelete(args)) return await query.apply(object, args);
      const index = attempted;
      attempted += 1;
      if (options.rejectFrom !== undefined && index >= options.rejectFrom) {
        throw options.rejectWith ?? new Error('a delete statement reached a fenced pool');
      }
      const result = (await query.apply(object, args)) as { rowCount: number | null };
      rowCounts.push(result.rowCount ?? 0);
      return result;
    };
  const view = <T extends object>(object: T, overrides: Record<string, unknown>): T =>
    new Proxy(object, {
      get(inner, property) {
        if (typeof property === 'string' && property in overrides) return overrides[property];
        const value: unknown = Reflect.get(inner, property, inner);
        return typeof value === 'function'
          ? (value as (...a: unknown[]) => unknown).bind(inner)
          : value;
      },
    });
  const pool = view(target, {
    query: guard(target),
    connect: async (...args: unknown[]): Promise<unknown> => {
      const client = (await (target.connect as unknown as QueryFn).apply(target, args)) as object;
      return view(client, { query: guard(client) });
    },
    end: async (): Promise<void> => undefined,
  });
  return { pool, attempted: () => attempted, rowCounts: () => [...rowCounts] };
}

/** The outcomes `tayzu.auth.rate_limit.prune_runs` recorded with a non-zero value. */
function outcomes(harness: TelemetryTestHarness): unknown[] {
  return points(harness, RUNS_COUNTER)
    .filter((point) => point.value > 0)
    .map((point) => point.attributes[OUTCOME]);
}

async function settle(run: Promise<unknown>): Promise<{ readonly error: unknown }> {
  return await run.then(
    () => ({ error: undefined }),
    (reason: unknown) => ({ error: reason ?? new Error('rejected without a reason') }),
  );
}

/** Every id this block seeded is removed at the end of the file, whatever describe seeded it. */
afterAll(async () => {
  const owner = await getOwnerPool();
  await owner.query('delete from auth.rate_limit where id = any($1::text[])', [[...seededIds]]);
});

// ---------------------------------------------------------------------------
// Task 10.6: batches and the statement cap (design D12, N16).

/**
 * Spec scenario (`specs/auth-and-rbac/spec.md`, quoted):
 *
 * > #### Scenario: A large backlog is pruned in batches
 * >
 * > - **GIVEN** more expired records than one batch holds
 * > - **WHEN** the prune job runs
 * > - **THEN** every expired record is deleted over several bounded statements, records within
 * >   the prune age remain, and a run that reaches its statement cap records the capped outcome
 *
 * D12: the job "repeats `delete ... limit 5000` until a statement deletes fewer than 5 000 rows
 * or 200 statements have run ... A run that stops at the statement cap records the outcome
 * `capped` (N16)". The batch size and the cap are test seams (`batchSize`, `statementCap`), so
 * a test-sized batch stands for 5 000 and a test-sized cap for 200. The statements are counted
 * through a view of the prune pool (`observeDeletes`), and each one's deleted rows are read from
 * its own result, so "several bounded statements" is observed, not inferred.
 */
describe('prune-rate-limit-job: A large backlog is pruned in batches (046 task 10.6)', () => {
  let harness: TelemetryTestHarness;
  let owner: Pool;
  let prunePool: Pool;

  beforeAll(async () => {
    harness = registeredHarness();
    owner = await getOwnerPool();
    prunePool = (await getRateLimitPruneTestDatabase()).pool;
  }, 120_000);

  beforeEach(async () => {
    await harness.reset();
  });

  it('A large backlog is pruned in batches: more expired records than one batch are all deleted over several bounded statements, and the records within the prune age remain', async () => {
    // GIVEN more expired records than one batch holds (seven, with a batch of three), and two
    // records within the prune age.
    const batchSize = 3;
    const expired = [
      await seedRecord(owner, 7 * DAY_SECONDS + 1),
      await seedRecord(owner, 8 * DAY_SECONDS),
      await seedRecord(owner, 8 * DAY_SECONDS),
      await seedRecord(owner, 10 * DAY_SECONDS),
      await seedRecord(owner, 30 * DAY_SECONDS),
      await seedRecord(owner, 30 * DAY_SECONDS),
      await seedRecord(owner, 90 * DAY_SECONDS),
    ];
    const fresh = [await seedRecord(owner, DAY_SECONDS), await seedRecord(owner, 6 * DAY_SECONDS)];
    const seeded = [...expired, ...fresh];
    const ids = seeded.map((record) => record.id);
    expect(expired.length, 'more expired records than one batch holds').toBeGreaterThan(batchSize);
    const observed = observeDeletes(prunePool);

    // WHEN the prune job runs.
    await runPruneRateLimit({
      pool: observed.pool,
      recordIds: ids,
      batchSize,
      telemetry: harnessTelemetry(harness),
    });

    // THEN every expired record is deleted, and the records within the prune age remain.
    expect(
      await remainingIds(owner, ids),
      'every expired record is deleted; the one-day and six-day records remain',
    ).toEqual(fresh.map((record) => record.id).sort());

    // over several bounded statements: more than one delete statement, none deleting more than
    // a batch, and (D12) the run stops at the first statement that deletes fewer than a batch:
    // 3 + 3 + 1.
    const rowCounts = observed.rowCounts();
    expect(observed.attempted(), 'several delete statements').toBeGreaterThan(1);
    for (const count of rowCounts) {
      expect(count, 'each statement is bounded by the batch size').toBeLessThanOrEqual(batchSize);
    }
    expect(
      rowCounts.reduce((sum, count) => sum + count, 0),
      'the statements delete the seven expired records',
    ).toBe(expired.length);
    expect(
      rowCounts,
      'two full batches, then a short one that ends the run (D12: until a statement deletes fewer than a batch)',
    ).toEqual([3, 3, 1]);

    // The run records what it deleted and its outcome: seven records, one completed run.
    await harness.forceFlush();
    expect(total(points(harness, PRUNED_COUNTER)), `${PRUNED_COUNTER} records seven`).toBe(
      expired.length,
    );
    expect(outcomes(harness), 'one completed run').toEqual(['completed']);
    expect(logRecords(harness, FAILED_EVENT), `no ${FAILED_EVENT}`).toHaveLength(0);
    expect(spansNamed(harness, PRUNE_SPAN), `one ${PRUNE_SPAN} span for the run`).toHaveLength(1);
    for (const record of seeded) {
      expect(signalsCarrying(harness, record.key), 'a record key reaches no signal').toEqual([]);
    }
  }, 120_000);

  it('A large backlog is pruned in batches: a run that reaches its statement cap stops there, leaves the rest, and records the capped outcome', async () => {
    // GIVEN more expired records than the statement cap lets one run delete (seven, with a
    // batch of two and a cap of three statements), and one record within the prune age.
    const batchSize = 2;
    const statementCap = 3;
    const expired: SeededRecord[] = [];
    for (let index = 0; index < 7; index += 1) {
      expired.push(await seedRecord(owner, 8 * DAY_SECONDS));
    }
    const fresh = await seedRecord(owner, 6 * DAY_SECONDS);
    const seeded = [...expired, fresh];
    const ids = seeded.map((record) => record.id);
    const observed = observeDeletes(prunePool);

    // WHEN the prune job runs.
    await runPruneRateLimit({
      pool: observed.pool,
      recordIds: ids,
      batchSize,
      statementCap,
      telemetry: harnessTelemetry(harness),
    });

    // THEN the run stops at its statement cap: three full statements, six records deleted.
    expect(observed.attempted(), 'the run stops at its statement cap').toBe(statementCap);
    expect(observed.rowCounts(), 'three full batches').toEqual([2, 2, 2]);
    const remaining = await remainingIds(owner, ids);
    expect(remaining, 'the fresh record remains').toContain(fresh.id);
    expect(
      remaining.filter((id) => id !== fresh.id),
      'one expired record is left for the next run',
    ).toHaveLength(expired.length - batchSize * statementCap);

    // AND the run records the capped outcome, and what it deleted.
    await harness.forceFlush();
    expect(outcomes(harness), 'one run, with the capped outcome only').toEqual(['capped']);
    expect(total(points(harness, PRUNED_COUNTER)), `${PRUNED_COUNTER} records six`).toBe(
      batchSize * statementCap,
    );
    expect(logRecords(harness, FAILED_EVENT), `a capped run emits no ${FAILED_EVENT}`).toHaveLength(
      0,
    );
    const spans = spansNamed(harness, PRUNE_SPAN);
    expect(spans, `one ${PRUNE_SPAN} span for the run`).toHaveLength(1);
    expect(spans[0]?.status.code, 'a capped run is not an error').not.toBe(
      api.SpanStatusCode.ERROR,
    );
    for (const record of seeded) {
      expect(signalsCarrying(harness, record.key), 'a record key reaches no signal').toEqual([]);
    }
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Task 10.7: the job needs telemetry and its own role, fails with its signals, and flushes.

/**
 * Spec scenarios (`specs/auth-and-rbac/spec.md`, quoted):
 *
 * > #### Scenario: The prune job needs telemetry
 * >
 * > - **WHEN** the prune job starts with telemetry disabled or without an OTLP endpoint, under
 * >   any environment
 * > - **THEN** it exits with an error before it opens a database connection
 *
 * > #### Scenario: The prune job refuses another role
 * >
 * > - **WHEN** the prune job is given a connection string for any other database role
 * > - **THEN** it deletes nothing and fails with a fixed message that names no role, user or host
 *
 * The requirement: the job "MUST refuse to run as any other role, MUST refuse to start without
 * telemetry"; "Each run MUST record the number of records deleted and its outcome". D12: "its
 * entry point refuses to start without telemetry (`045` Q178), as the warning job's does (b5),
 * and it refuses a `current_user` other than its role before any statement"; "then flushes
 * telemetry". The Observability contract: on failure the span carries `error.type` (`internal`),
 * the run counts the `failed` outcome, `auth.rate_limit.prune_failed` is ERROR with `error.type`
 * (`internal`); "Forbidden: any key, count per key, address, client id or SQL text".
 *
 * As in `purge-warning-job.int.test.ts` (task 12.8 of `048`): the guard is tested on `main` with
 * an injected environment under every `NODE_ENV`, and "before it opens a database connection" is
 * no `createPool` call (the URL is a sentinel `.invalid` host) and no telemetry started; the real
 * entry point is also started as a child process. The role refusal uses the harness's pools of
 * the other roles, fenced by `observeDeletes`, so no delete can reach the shared database even
 * if the check were missing. The failure is a delete statement rejected by the view with an
 * error whose text carries SQL and a record key, so its absence from every signal is observable.
 */
const TELEMETRY_DISABLED_MESSAGE =
  'prune-rate-limit-job refuses to run with TAYZU_TELEMETRY_DISABLED=true.';
const NO_ENDPOINT_MESSAGE =
  'prune-rate-limit-job requires an OTLP endpoint (OTEL_EXPORTER_OTLP_ENDPOINT).';
const ROLE_MESSAGE = 'script database role is not one of its declared roles';

const PRUNE_URL_SENTINEL =
  'postgres://tayzu_rate_limit_prune@prune.invalid:5432/tayzu?sslmode=verify-full';

/**
 * The job's environment with the one variable it reads and an OTLP endpoint (never dialled:
 * the telemetry is injected), with `changes` applied (`undefined` removes a variable).
 */
function jobEnv(
  changes: Readonly<Record<string, string | undefined>> = {},
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    RATE_LIMIT_PRUNE_DATABASE_URL: PRUNE_URL_SENTINEL,
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
  };
  for (const [name, value] of Object.entries(changes)) {
    if (value === undefined) {
      Reflect.deleteProperty(env, name);
    } else {
      env[name] = value;
    }
  }
  return env;
}

/** `runScript`'s flush, counted: a refused start starts no telemetry, so it flushes none. */
function countedTelemetry(): { readonly telemetry: Telemetry; readonly shutdowns: () => number } {
  let shutdowns = 0;
  return {
    telemetry: {
      async shutdown() {
        shutdowns += 1;
      },
    },
    shutdowns: () => shutdowns,
  };
}

/** A pool whose every use rejects with `sentinel` and is recorded; `end` resolves. */
function sentinelPool(sentinel: Error): { readonly pool: Pool; readonly reached: string[] } {
  const reached: string[] = [];
  const pool = {
    query: (statement: unknown): Promise<never> => {
      reached.push(typeof statement === 'string' ? statement : 'a non-text query');
      return Promise.reject(sentinel);
    },
    connect: (): Promise<never> => {
      reached.push('connect');
      return Promise.reject(sentinel);
    },
    end: (): Promise<void> => Promise.resolve(),
  };
  return { pool: pool as unknown as Pool, reached };
}

function messageOf(error: unknown): string {
  expect(error, 'the job refuses').toBeInstanceOf(Error);
  return (error as Error).message;
}

/**
 * The message names no role, user or host: none of `names`, nor the user name, host or URL of
 * the test database (compared, never printed), nor a URL shape.
 */
function expectNamesNoRoleUserOrHost(message: string, names: readonly string[]): void {
  const databaseUrl = process.env['DATABASE_URL'] ?? '';
  const parsed = databaseUrl === '' ? undefined : new URL(databaseUrl);
  const forbidden = [
    ...names,
    'tayzu_',
    'current_user',
    PRUNE_URL_SENTINEL,
    databaseUrl,
    parsed?.username ?? '',
    parsed?.hostname ?? '',
  ].filter((text) => text !== '');
  for (const text of forbidden) {
    expect(message.includes(text), 'the message names no role, user, host or URL').toBe(false);
  }
  expect(message, 'the message names no host').not.toMatch(/\.invalid|localhost|postgres:\/\//);
}

const OTHER_ROLES = [
  { role: 'tayzu_app', why: 'the request role', pool: async () => (await getTestDatabase()).pool },
  {
    role: 'tayzu_auth',
    why: 'holds DELETE on auth.rate_limit',
    pool: async () => (await getAuthTestDatabase()).pool,
  },
  {
    role: 'tayzu_purge',
    why: 'the purge job’s role',
    pool: async () => (await getPurgeTestDatabase()).pool,
  },
  {
    role: 'tayzu_purge_warning',
    why: 'the warning job’s role',
    pool: async () => (await getPurgeWarningTestDatabase()).pool,
  },
  { role: 'the database owner', why: 'can delete anything', pool: getOwnerPool },
] as const;

describe('prune-rate-limit-job: the job needs telemetry and its own role, fails with its signals, and flushes before it exits (046 task 10.7)', () => {
  let harness: TelemetryTestHarness;
  let owner: Pool;
  let prunePool: Pool;

  beforeAll(async () => {
    harness = registeredHarness();
    owner = await getOwnerPool();
    prunePool = (await getRateLimitPruneTestDatabase()).pool;
  }, 120_000);

  beforeEach(async () => {
    await harness.reset();
  });

  afterEach(() => {
    createPoolMock.mockReset();
  });

  /** Nothing of the job's own names reached the harness: no span, no event, no point. */
  async function expectNoPruneSignal(): Promise<void> {
    await harness.forceFlush();
    expect(spansNamed(harness, PRUNE_SPAN), `no ${PRUNE_SPAN} span`).toEqual([]);
    expect(logRecords(harness, COMPLETED_EVENT), `no ${COMPLETED_EVENT}`).toEqual([]);
    expect(logRecords(harness, FAILED_EVENT), `no ${FAILED_EVENT}`).toEqual([]);
    expect(points(harness, PRUNED_COUNTER), `no ${PRUNED_COUNTER} point`).toEqual([]);
    expect(points(harness, RUNS_COUNTER), `no ${RUNS_COUNTER} point`).toEqual([]);
  }

  describe('Scenario: The prune job needs telemetry', () => {
    describe.each([
      { nodeEnv: 'test' },
      { nodeEnv: 'production' },
      { nodeEnv: 'development' },
      { nodeEnv: undefined },
    ])('under NODE_ENV=$nodeEnv', ({ nodeEnv }) => {
      it.each([
        {
          start: 'TAYZU_TELEMETRY_DISABLED=true, even with an endpoint set',
          changes: { TAYZU_TELEMETRY_DISABLED: 'true' },
          message: TELEMETRY_DISABLED_MESSAGE,
        },
        {
          start: 'no OTLP endpoint variable set',
          changes: { OTEL_EXPORTER_OTLP_ENDPOINT: undefined },
          message: NO_ENDPOINT_MESSAGE,
        },
        {
          start: 'an empty OTLP endpoint value',
          changes: { OTEL_EXPORTER_OTLP_ENDPOINT: '' },
          message: NO_ENDPOINT_MESSAGE,
        },
      ])(
        'The prune job needs telemetry: WHEN the prune job starts with $start, THEN main rejects with the fixed message before it opens a database connection',
        async ({ changes, message }) => {
          const sentinel = new Error('the refused start reached a pool');
          const sentinels: { readonly reached: string[] }[] = [];
          createPoolMock.mockImplementation(() => {
            const built = sentinelPool(sentinel);
            sentinels.push(built);
            return built.pool;
          });
          const { telemetry, shutdowns } = countedTelemetry();

          const { error } = await settle(
            main({ env: jobEnv({ NODE_ENV: nodeEnv, ...changes }), telemetry }),
          );

          // THEN it exits with an error: main rejects, with the fixed message the entry point
          // prints.
          expect(error, 'a refusal of the guard').toBeInstanceOf(FixedMessageError);
          expect(messageOf(error), 'the fixed message').toBe(message);
          // before it opens a database connection
          expect(createPoolMock, 'no pool is built').not.toHaveBeenCalled();
          expect(
            sentinels.flatMap((built) => built.reached),
            'no statement or connection',
          ).toEqual([]);
          expect(shutdowns(), 'no telemetry was started, so none is flushed').toBe(0);
          await expectNoPruneSignal();
        },
      );
    });

    it('accepts a start with only a per-signal endpoint set: it reaches its pool (the guard shares the endpoint list of src/telemetry.ts)', async () => {
      const sentinel = new Error('the accepted start reached the database');
      const built = sentinelPool(sentinel);
      createPoolMock.mockImplementation(() => built.pool);
      const { telemetry, shutdowns } = countedTelemetry();

      const { error } = await settle(
        main({
          env: jobEnv({
            NODE_ENV: 'production',
            OTEL_EXPORTER_OTLP_ENDPOINT: undefined,
            OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'http://127.0.0.1:4318/v1/logs',
          }),
          telemetry,
        }),
      );

      expect(error, 'the guard let the start through to the database').toBe(sentinel);
      expect(createPoolMock, 'the pool is built from the job’s own variable').toHaveBeenCalledWith(
        PRUNE_URL_SENTINEL,
      );
      expect(built.reached.length, 'the pool was used').toBeGreaterThan(0);
      expect(shutdowns(), 'the final flush ran once').toBe(1);
    });

    const here = dirname(fileURLToPath(import.meta.url));
    const scriptPath = resolve(here, '../scripts/prune-rate-limit-job.ts');
    const apiRoot = resolve(here, '..');
    const execFileAsync = promisify(execFile);

    it.each([
      {
        start: 'TAYZU_TELEMETRY_DISABLED=true under NODE_ENV=production',
        changes: { NODE_ENV: 'production', TAYZU_TELEMETRY_DISABLED: 'true' },
        message: TELEMETRY_DISABLED_MESSAGE,
      },
      {
        start: 'no OTLP endpoint under NODE_ENV=test',
        changes: { NODE_ENV: 'test', OTEL_EXPORTER_OTLP_ENDPOINT: undefined },
        message: NO_ENDPOINT_MESSAGE,
      },
    ])(
      'The prune job needs telemetry: WHEN the real entry point starts with $start, THEN it exits non-zero with the fixed message on stderr and nothing on stdout',
      async ({ changes, message }) => {
        // A sentinel database URL (`.invalid` host): the child never reaches a database.
        const childEnv: Record<string, string> = { PATH: process.env['PATH'] ?? '' };
        for (const [name, value] of Object.entries(jobEnv(changes))) {
          if (value !== undefined) childEnv[name] = value;
        }

        const outcome = await execFileAsync(process.execPath, ['--import', 'tsx', scriptPath], {
          cwd: apiRoot,
          env: childEnv,
          timeout: 90_000,
        }).then(
          () => ({ code: 0, stdout: '', stderr: '' }),
          (error: unknown) => {
            const failure = error as { code?: number; stdout?: string; stderr?: string };
            return {
              code: failure.code ?? 1,
              stdout: failure.stdout ?? '',
              stderr: failure.stderr ?? '',
            };
          },
        );

        expect(outcome.code, 'a non-zero exit').not.toBe(0);
        expect(outcome.stderr, 'the fixed message').toContain(message);
        expectNamesNoRoleUserOrHost(outcome.stderr, []);
        expect(outcome.stdout.trim(), 'nothing on stdout').toBe('');
      },
      120_000,
    );
  });

  describe('Scenario: The prune job refuses another role', () => {
    describe.each(OTHER_ROLES)('given a pool of $role ($why)', ({ role, pool }) => {
      it(`The prune job refuses another role: runPruneRateLimit as ${role} deletes nothing and rejects with a fixed message that names no role, user or host`, async () => {
        const target = await pool();
        const { rows } = await target.query<{ current_user: string }>('select current_user');
        const actual = rows[0]?.current_user ?? '';
        expect(actual, 'the pool runs as another role').not.toBe('tayzu_rate_limit_prune');
        const expired = [
          await seedRecord(owner, 8 * DAY_SECONDS),
          await seedRecord(owner, 30 * DAY_SECONDS),
        ];
        const ids = expired.map((record) => record.id);
        const fenced = observeDeletes(target, { rejectFrom: 0 });

        const { error } = await settle(
          runPruneRateLimit({
            pool: fenced.pool,
            recordIds: ids,
            telemetry: harnessTelemetry(harness),
          }),
        );

        // THEN it fails with a fixed message that names no role, user or host.
        expect(messageOf(error), 'the fixed role message').toBe(ROLE_MESSAGE);
        expectNamesNoRoleUserOrHost(messageOf(error), [actual, 'tayzu_rate_limit_prune']);
        // AND it deletes nothing: no delete statement reached the pool, every record remains.
        expect(fenced.attempted(), 'no delete statement reached the pool').toBe(0);
        expect(await remainingIds(owner, ids), 'every expired record remains').toEqual(
          [...ids].sort(),
        );
      }, 120_000);

      it(`The prune job refuses another role: main given a connection string for ${role} deletes nothing and rejects with the fixed message`, async () => {
        const target = await pool();
        const expired = await seedRecord(owner, 30 * DAY_SECONDS);
        // `main` sets no `recordIds`: the view rejects every delete, so a missing check could
        // never reach the shared database.
        const fenced = observeDeletes(target, { rejectFrom: 0 });
        createPoolMock.mockImplementation((url: string) => {
          if (url === PRUNE_URL_SENTINEL) return fenced.pool;
          throw new Error('an unexpected pool URL');
        });
        const { telemetry } = countedTelemetry();

        const { error } = await settle(
          main({ env: jobEnv({ NODE_ENV: 'production' }), telemetry }),
        );

        expect(messageOf(error), 'the fixed role message').toBe(ROLE_MESSAGE);
        expectNamesNoRoleUserOrHost(messageOf(error), ['tayzu_rate_limit_prune']);
        expect(fenced.attempted(), 'no delete statement reached the pool').toBe(0);
        expect(await remainingIds(owner, [expired.id]), 'the expired record remains').toEqual([
          expired.id,
        ]);
      }, 120_000);
    });
  });

  describe('a failed run', () => {
    it('a failure emits auth.rate_limit.prune_failed and the failed outcome, records what it deleted, and carries no SQL text in any signal', async () => {
      // GIVEN three expired records and a batch of one: the first statement deletes one, the
      // second fails with an error whose text carries SQL and a record key.
      const expired = [
        await seedRecord(owner, 8 * DAY_SECONDS),
        await seedRecord(owner, 8 * DAY_SECONDS),
        await seedRecord(owner, 8 * DAY_SECONDS),
      ];
      const ids = expired.map((record) => record.id);
      const sqlMarker = `prune-failure-sql-${randomUUID()}`;
      const failureText = `injected prune failure: delete from auth.rate_limit where key = '${expired[0]?.key ?? ''}' and id = '${sqlMarker}'`;
      const observed = observeDeletes(prunePool, {
        rejectFrom: 1,
        rejectWith: new Error(failureText),
      });

      // WHEN the prune job runs.
      const { error } = await settle(
        runPruneRateLimit({
          pool: observed.pool,
          recordIds: ids,
          batchSize: 1,
          telemetry: harnessTelemetry(harness),
        }),
      );

      // THEN the run fails.
      expect(error, 'the run rejects').toBeInstanceOf(Error);
      expect(observed.rowCounts(), 'the first statement deleted one record').toEqual([1]);
      expect(await remainingIds(owner, ids), 'two expired records remain').toHaveLength(2);

      await harness.forceFlush();
      // AND it records the failed outcome, and the one record it deleted.
      expect(outcomes(harness), 'one run, with the failed outcome only').toEqual(['failed']);
      expect(total(points(harness, PRUNED_COUNTER)), `${PRUNED_COUNTER} records one`).toBe(1);
      for (const point of points(harness, PRUNED_COUNTER)) {
        expect(point.attributes, `${PRUNED_COUNTER} carries no attribute`).toEqual({});
      }

      // AND auth.rate_limit.prune_failed: once, ERROR, `error.type` internal only.
      const failed = logRecords(harness, FAILED_EVENT);
      expect(failed, `one ${FAILED_EVENT}`).toHaveLength(1);
      expect(failed[0]?.severityNumber, `${FAILED_EVENT} is ERROR`).toBe(SEVERITY_ERROR);
      expect(failed[0]?.attributes, `${FAILED_EVENT} carries error.type internal only`).toEqual({
        'error.type': 'internal',
      });
      expect(
        logRecords(harness, COMPLETED_EVENT),
        `a failed run emits no ${COMPLETED_EVENT}`,
      ).toEqual([]);

      // AND the span ends with ERROR and `error.type` internal only.
      const spans = spansNamed(harness, PRUNE_SPAN);
      expect(spans, `one ${PRUNE_SPAN} span for the run`).toHaveLength(1);
      expect(spans[0]?.status.code, 'the failed run’s span is ERROR').toBe(
        api.SpanStatusCode.ERROR,
      );
      expect(spans[0]?.attributes, 'the span carries error.type internal only').toEqual({
        'error.type': 'internal',
      });

      // AND no SQL text, and no key, in any signal.
      for (const marker of [failureText, sqlMarker, 'injected prune failure']) {
        expect(signalsCarrying(harness, marker), 'the failure’s text reaches no signal').toEqual(
          [],
        );
      }
      for (const record of expired) {
        expect(signalsCarrying(harness, record.key), 'a record key reaches no signal').toEqual([]);
      }
      const pruneStrings = [
        ...spans.flatMap((span) => [
          span.status.message ?? '',
          ...attributeStrings(span.attributes),
          ...span.events.flatMap((event) => [
            event.name,
            ...attributeStrings(event.attributes ?? {}),
          ]),
        ]),
        ...[...failed, ...logRecords(harness, COMPLETED_EVENT)].flatMap((record) => [
          ...stringsIn(record.body),
          ...attributeStrings(record.attributes),
        ]),
        ...[...points(harness, RUNS_COUNTER), ...points(harness, PRUNED_COUNTER)].flatMap((point) =>
          attributeStrings(point.attributes),
        ),
      ];
      for (const text of pruneStrings) {
        expect(text, 'no SQL text in the prune signals').not.toMatch(
          /\b(delete|select|insert|update)\b|auth\.rate_limit\b(?!\.)/i,
        );
      }
    }, 120_000);
  });

  describe('telemetry flushed before exit', () => {
    /**
     * `runScript`'s flush, delayed: `shutdown` records what of the run was already finished
     * when it was called, waits a macrotask, flushes the harness, and only then marks itself
     * complete. A run that settles before `complete` did not wait for its flush.
     */
    function delayedFlush(): {
      readonly telemetry: Telemetry;
      readonly state: () => {
        readonly calls: number;
        readonly spansAtShutdown: number;
        readonly eventsAtShutdown: number;
        readonly complete: boolean;
      };
    } {
      let calls = 0;
      let spansAtShutdown = -1;
      let eventsAtShutdown = -1;
      let complete = false;
      return {
        telemetry: {
          async shutdown() {
            calls += 1;
            spansAtShutdown = spansNamed(harness, PRUNE_SPAN).length;
            eventsAtShutdown =
              logRecords(harness, COMPLETED_EVENT).length +
              logRecords(harness, FAILED_EVENT).length;
            await new Promise<void>((resolveDelay) => {
              setTimeout(resolveDelay, 25);
            });
            await harness.forceFlush();
            complete = true;
          },
        },
        state: () => ({ calls, spansAtShutdown, eventsAtShutdown, complete }),
      };
    }

    it('telemetry is flushed before a completed run settles: the flush runs once, after the run’s span and event, and the run’s points are exported without a flush by the test', async () => {
      const expired = await seedRecord(owner, 8 * DAY_SECONDS);
      const { telemetry, state } = delayedFlush();

      const run = runPruneRateLimit({ pool: prunePool, recordIds: [expired.id], telemetry });
      await run;
      const settled = state();

      expect(settled.calls, 'the final flush ran once').toBe(1);
      expect(settled.complete, 'the run settled only after its flush completed').toBe(true);
      expect(settled.spansAtShutdown, `the ${PRUNE_SPAN} span had ended before the flush`).toBe(1);
      expect(settled.eventsAtShutdown, `${COMPLETED_EVENT} was emitted before the flush`).toBe(1);
      // No flush by the test: the run's own flush exported its points.
      expect(outcomes(harness), 'the run’s outcome point is exported').toEqual(['completed']);
      expect(total(points(harness, PRUNED_COUNTER)), 'the deleted count is exported').toBe(1);
    }, 120_000);

    it('telemetry is flushed before a failed run settles: the flush runs once, after the run’s span and auth.rate_limit.prune_failed, and the failed outcome is exported without a flush by the test', async () => {
      const expired = await seedRecord(owner, 8 * DAY_SECONDS);
      const observed = observeDeletes(prunePool, {
        rejectFrom: 0,
        rejectWith: new Error('injected prune failure'),
      });
      const { telemetry, state } = delayedFlush();

      const { error } = await settle(
        runPruneRateLimit({ pool: observed.pool, recordIds: [expired.id], telemetry }),
      );
      const settled = state();

      expect(error, 'the run rejects').toBeInstanceOf(Error);
      expect(settled.calls, 'the final flush ran once').toBe(1);
      expect(settled.complete, 'the run rejected only after its flush completed').toBe(true);
      expect(settled.spansAtShutdown, `the ${PRUNE_SPAN} span had ended before the flush`).toBe(1);
      expect(settled.eventsAtShutdown, `${FAILED_EVENT} was emitted before the flush`).toBe(1);
      expect(outcomes(harness), 'the failed outcome point is exported').toEqual(['failed']);
      expect(await remainingIds(owner, [expired.id]), 'nothing was deleted').toEqual([expired.id]);
    }, 120_000);
  });
});
