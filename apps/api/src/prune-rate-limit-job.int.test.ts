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
 * Batches and the cap (10.6), the telemetry guard, the role refusal and the failure path (10.7)
 * are not asserted here.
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
import { randomUUID } from 'node:crypto';

import { api } from '@opentelemetry/sdk-node';
import { RATE_LIMIT_PRUNE_AGE_SECONDS } from '@tayzu/auth';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { getOwnerPool, getRateLimitPruneTestDatabase } from '../../../packages/db/src/harness.js';
import { runPruneRateLimit } from '../scripts/prune-rate-limit-job.js';
import type { Telemetry } from './telemetry.js';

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
