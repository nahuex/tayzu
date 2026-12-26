/** Cron of 5 fields in UTC (006 design D5). UTC has no daylight saving, so a day is 24 hours. */

const DAY_MS = 86_400_000;
const MAX_LENGTH = 128;
const MIN_MINUTES = 5;
/** Enough for a 29 February. */
const HORIZON_DAYS = 5 * 366;

export interface Cron {
  /** In order. */
  readonly minutes: readonly number[];
  readonly hours: readonly number[];
  readonly days: ReadonlySet<number>;
  readonly months: ReadonlySet<number>;
  /** 0 is Sunday. */
  readonly weekdays: ReadonlySet<number>;
  /** Neither the day of the month nor the weekday starts with `*`: one that matches is enough. */
  readonly eitherDay: boolean;
}

/** A field as a set of numbers, or undefined when it is not valid. */
function parseField(field: string, min: number, max: number): Set<number> | undefined {
  const values = new Set<number>();
  for (const part of field.split(',')) {
    const match = /^(?:\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/.exec(part);
    if (match === null) return undefined;
    const [, first, last, every] = match;
    // A step needs a range: `5/10` means different things in different programs.
    if (every !== undefined && first !== undefined && last === undefined) return undefined;
    const from = first === undefined ? min : Number(first);
    const to = first === undefined ? max : Number(last ?? first);
    const step = Number(every ?? 1);
    if (from < min || to > max || from > to || step === 0) return undefined;
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
}

const inOrder = (values: ReadonlySet<number>) => [...values].sort((a, b) => a - b);

/** Undefined when the text is not valid. */
export function parseCron(text: string): Cron | undefined {
  if (text.length > MAX_LENGTH) return undefined;
  const fields = text.trim().split(/[ \t]+/);
  const [minute, hour, day, month, weekday] = fields;
  if (
    fields.length !== 5 ||
    minute === undefined ||
    hour === undefined ||
    day === undefined ||
    month === undefined ||
    weekday === undefined
  ) {
    return undefined;
  }
  const minutes = parseField(minute, 0, 59);
  const hours = parseField(hour, 0, 23);
  const days = parseField(day, 1, 31);
  const months = parseField(month, 1, 12);
  const weekdays = parseField(weekday, 0, 7);
  if (!minutes || !hours || !days || !months || !weekdays) return undefined;
  return {
    minutes: inOrder(minutes),
    hours: inOrder(hours),
    days,
    months,
    weekdays: new Set([...weekdays].map((value) => value % 7)),
    eitherDay: !day.startsWith('*') && !weekday.startsWith('*'),
  };
}

function hasDay({ days, months, weekdays, eitherDay }: Cron, date: Date): boolean {
  if (!months.has(date.getUTCMonth() + 1)) return false;
  const day = days.has(date.getUTCDate());
  const weekday = weekdays.has(date.getUTCDay());
  return eitherDay ? day || weekday : day && weekday;
}

/** The first time after `after`, or undefined when there is none in 5 years. */
export function nextTime(cron: Cron, after: Date): Date | undefined {
  const today = Math.floor(after.getTime() / DAY_MS) * DAY_MS;
  for (let count = 0; count <= HORIZON_DAYS; count += 1) {
    const day = today + count * DAY_MS;
    if (!hasDay(cron, new Date(day))) continue;
    for (const hour of cron.hours) {
      for (const minute of cron.minutes) {
        const time = day + (hour * 60 + minute) * 60_000;
        if (time > after.getTime()) return new Date(time);
      }
    }
  }
  return undefined;
}

/** Some day of the cron comes right after another one. */
function hasTwoDaysInARow(cron: Cron): boolean {
  let previous = false;
  for (let count = 0; count <= HORIZON_DAYS; count += 1) {
    const current = hasDay(cron, new Date(Date.UTC(2024, 0, 1) + count * DAY_MS));
    if (previous && current) return true;
    previous = current;
  }
  return false;
}

/** Two times are less than 5 minutes apart. */
export function isTooFrequent(cron: Cron): boolean {
  const { minutes, hours } = cron;
  const isClose = (minute: number, next: number | undefined) =>
    next !== undefined && next - minute < MIN_MINUTES;
  if (minutes.some((minute, index) => isClose(minute, minutes[index + 1]))) return true;

  const [first = 0] = minutes;
  if (!isClose(minutes.at(-1) ?? 0, first + 60)) return false;
  if (hours.some((hour, index) => hours[index + 1] === hour + 1)) return true;
  return hours[0] === 0 && hours.at(-1) === 23 && hasTwoDaysInARow(cron);
}
