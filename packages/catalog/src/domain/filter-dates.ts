/**
 * Dates of a filter: ISO texts, `from` and `to`, and Port's presets (005
 * design D2). The clock and the time zone are given, never read.
 */
import { allowKeys, invalid, isRecord, ownValue } from './filter-checks.js';
import type { DateRange } from './filter-types.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface Clock {
  now: Date;
  /** The local time of an instant, written as if it were UTC. */
  toLocal: (instant: number) => number;
}

/** A clock in `timeZone`, UTC without one. */
export function createClock(now: Date, timeZone = 'UTC'): Clock {
  const format = dateTimeFormat(timeZone);
  return {
    now,
    toLocal: (instant) => {
      const parts = Object.fromEntries(
        format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]),
      );
      const { year = NaN, month = NaN, day, hour, minute, second } = parts;
      return Date.UTC(year, month - 1, day, hour, minute, second) + modulo(instant, 1000);
    },
  };
}

function dateTimeFormat(timeZone: string): Intl.DateTimeFormat {
  // `Intl` also takes offsets such as "+02:00", which are no IANA names.
  if (/^[A-Za-z]/.test(timeZone)) {
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone,
        calendar: 'gregory',
        numberingSystem: 'latn',
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
    } catch {
      // The error repeats the name, so it is dropped.
    }
  }
  return invalid('/timeZone', 'Must be an IANA time zone');
}

function modulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

/**
 * The instant of a local time. The offsets of a day before and a day after
 * cover any clock change between them. A local time that happens twice is the
 * first one; one that a clock change skips moves forward by what was skipped.
 */
function toInstant(local: number, { toLocal }: Clock): number {
  const candidates = [local - DAY, local + DAY].map((near) => local - (toLocal(near) - near));
  const exact = candidates.filter((instant) => toLocal(instant) === local);
  return exact.length > 0 ? Math.min(...exact) : Math.max(...candidates);
}

type Preset = { day: number } | { hours: number } | { months: number };

const PRESETS: Readonly<Record<string, Preset>> = {
  yesterday: { day: -1 },
  today: { day: 0 },
  tomorrow: { day: 1 },
  lastDay: { hours: -24 },
  lastWeek: { hours: -7 * 24 },
  last2Weeks: { hours: -14 * 24 },
  lastMonth: { months: -1 },
  last3Months: { months: -3 },
  last6Months: { months: -6 },
  last12Months: { months: -12 },
  last2Years: { months: -24 },
  last3Years: { months: -36 },
  nextDay: { hours: 24 },
  nextWeek: { hours: 7 * 24 },
  next2Weeks: { hours: 14 * 24 },
  nextMonth: { months: 1 },
  next3Months: { months: 3 },
  next6Months: { months: 6 },
  next12Months: { months: 12 },
};

/** The name of every preset, for the editor. */
export const FILTER_PRESETS: readonly string[] = Object.keys(PRESETS);

/** Moves a local time by whole months, to the last day of a shorter month. */
function addMonths(local: number, months: number): number {
  const date = new Date(local);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay)) + modulo(local, DAY);
}

function presetRange(preset: Preset, clock: Clock): DateRange {
  const now = clock.now.getTime();
  if ('day' in preset) {
    const local = clock.toLocal(now);
    const start = local - modulo(local, DAY) + preset.day * DAY;
    return {
      from: new Date(toInstant(start, clock)),
      to: new Date(toInstant(start + DAY, clock)),
      toInclusive: false,
    };
  }
  const other =
    'hours' in preset
      ? now + preset.hours * HOUR
      : toInstant(addMonths(clock.toLocal(now), preset.months), clock);
  return {
    from: new Date(Math.min(now, other)),
    to: new Date(Math.max(now, other)),
    toInclusive: true,
  };
}

// More than milliseconds would be lost in a `Date`, and `=` would then lie.
const ISO_DATE =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,3}0*)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

export function readDate(value: unknown, path: string): Date {
  const local = typeof value === 'string' ? ISO_DATE.exec(value)?.[1] : undefined;
  if (typeof value === 'string' && local !== undefined) {
    // `Date` moves 30 February to March, so the local part must survive a round trip.
    const asUtc = new Date(`${local}Z`);
    const date = new Date(value);
    const year = date.getUTCFullYear();
    // PostgreSQL has no year 0, and an ISO text has four digits for the year.
    if (
      !Number.isNaN(asUtc.getTime()) &&
      asUtc.toISOString().startsWith(local) &&
      year >= 1 &&
      year <= 9999
    ) {
      return date;
    }
  }
  return invalid(path, 'Must be an ISO date and time with an offset, to the millisecond');
}

export function readDateRange(value: unknown, path: string, clock: Clock): DateRange {
  if (!isRecord(value)) invalid(path, 'Must be an object with "from" and "to", or a "preset"');
  if ('preset' in value) {
    allowKeys(value, ['preset'], path);
    const name = value['preset'];
    const preset = typeof name === 'string' ? ownValue(PRESETS, name) : undefined;
    if (preset === undefined) invalid(`${path}/preset`, 'Unknown preset');
    return presetRange(preset, clock);
  }
  allowKeys(value, ['from', 'to'], path);
  const from = readDate(value['from'], `${path}/from`);
  const to = readDate(value['to'], `${path}/to`);
  if (from > to) invalid(path, '"from" must not be after "to"');
  return { from, to, toInclusive: true };
}
