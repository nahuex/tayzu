/**
 * Unit tests for task 3.5 of openspec/changes/archive/2026-12-26-006-workflow-engine-core (design D5, "Schedule"):
 * a cron of five fields in UTC, at least 5 minutes apart. The error at the `cron` of a node is in
 * the tests of `./parse.js`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isTooFrequent, nextTime, parseCron } from './cron.js';

function cronOf(text: string) {
  const cron = parseCron(text);
  if (cron === undefined) throw new Error(`the schedule is not valid: ${text}`);
  return cron;
}

/** The next `count` times, each one after the one before. */
function timesOf(text: string, after: string, count: number): string[] {
  const cron = cronOf(text);
  const times: string[] = [];
  let last = new Date(after);
  while (times.length < count) {
    const next = nextTime(cron, last);
    if (next === undefined) break;
    times.push(next.toISOString().replace(':00.000Z', 'Z'));
    last = next;
  }
  return times;
}

/** 128 characters: the most that is accepted. */
const LONGEST = `${Array.from({ length: 43 }, (_, minute) => minute).join(',')} 10 10 * *`;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('parseCron', () => {
  it.each(['* * * * *', '0 0 1 1 0', '59 23 31 12 7', '0-59 0-23 1-31 1-12 0-7', LONGEST])(
    'accepts %s',
    (text) => {
      expect(parseCron(text)).toBeDefined();
    },
  );

  it.each([
    ['nothing', ''],
    ['four fields', '0 0 * *'],
    ['six fields', '0 0 0 * * *'],
    ['a minute out of range', '60 * * * *'],
    ['an hour out of range', '0 24 * * *'],
    ['day 0', '0 0 0 * *'],
    ['day 32', '0 0 32 * *'],
    ['month 0', '0 0 * 0 *'],
    ['month 13', '0 0 * 13 *'],
    ['weekday 8', '0 0 * * 8'],
    ['a range that ends out of range', '0 20-24 * * *'],
    ['a range that goes back', '0 17-9 * * *'],
    ['a range with no end', '0 9- * * *'],
    ['a negative number', '-5 * * * *'],
    ['a step of 0', '*/0 * * * *'],
    ['a step with no number', '*/ * * * *'],
    ['two steps', '*/10/2 * * * *'],
    ['an empty part of a list', '0,,30 * * * *'],
    ['a list that ends in a comma', '0,30, * * * *'],
    ['a decimal', '1.5 * * * *'],
    ['an exponent', '1e1 * * * *'],
    ['a sign', '+5 * * * *'],
    ['hexadecimal', '0x5 * * * *'],
    ['digits of another alphabet', '٣ * * * *'],
    ['the name of a month', '0 0 1 JAN *'],
    ['the name of a day', '0 0 * * MON'],
    ['a macro', '@daily'],
    ['?', '0 0 ? * 1'],
    ['L', '0 0 L * *'],
    ['W', '0 0 15W * *'],
    ['#', '0 0 * * 1#2'],
    ['129 characters', LONGEST.replace('10 * *', '10 10 *')],
  ])('refuses %s', (_name, text) => {
    expect(parseCron(text)).toBeUndefined();
  });
});

describe('nextTime', () => {
  it.each<[name: string, text: string, after: string, expected: string[]]>([
    ['every minute', '* * * * *', '2026-03-10T23:58Z', ['2026-03-10T23:59Z', '2026-03-11T00:00Z']],
    ['a part of a minute', '* * * * *', '2026-03-10T10:15:30.500Z', ['2026-03-10T10:16Z']],
    ['just before', '15 10 * * *', '2026-03-10T10:14:59.999Z', ['2026-03-10T10:15Z']],
    ['strictly after', '15 10 * * *', '2026-03-10T10:15Z', ['2026-03-11T10:15Z']],
    [
      'a list, in any order',
      '40,5 * * * *',
      '2026-03-10T10:00Z',
      ['2026-03-10T10:05Z', '2026-03-10T10:40Z', '2026-03-10T11:05Z'],
    ],
    [
      'a range',
      '0 9-11 * * *',
      '2026-03-10T09:30Z',
      ['2026-03-10T10:00Z', '2026-03-10T11:00Z', '2026-03-11T09:00Z'],
    ],
    [
      'a step, which starts again each hour',
      '*/25 * * * *',
      '2026-03-10T10:00Z',
      ['2026-03-10T10:25Z', '2026-03-10T10:50Z', '2026-03-10T11:00Z'],
    ],
    [
      'a step in a range',
      '10-40/15 * * * *',
      '2026-03-10T10:00Z',
      ['2026-03-10T10:10Z', '2026-03-10T10:25Z', '2026-03-10T10:40Z', '2026-03-10T11:10Z'],
    ],
    [
      'a list of ranges and numbers',
      '0 1-2,20-23/2 * * *',
      '2026-03-10T00:00Z',
      ['2026-03-10T01:00Z', '2026-03-10T02:00Z', '2026-03-10T20:00Z', '2026-03-10T22:00Z'],
    ],
    [
      'a step of days, which starts at 1',
      '0 0 */15 * *',
      '2026-03-10T00:00Z',
      ['2026-03-16T00:00Z', '2026-03-31T00:00Z', '2026-04-01T00:00Z'],
    ],
    ['a month', '0 0 * 6 *', '2026-06-30T00:00Z', ['2027-06-01T00:00Z']],
    ['the end of a year', '0 0 1 1 *', '2026-12-31T23:59Z', ['2027-01-01T00:00Z']],
    // 1 March 2026 is a Sunday.
    ['working days', '0 8 * * 1-5', '2026-03-06T08:00Z', ['2026-03-09T08:00Z']],
    ['Sunday as 0', '0 0 * * 0', '2026-03-02T00:00Z', ['2026-03-08T00:00Z']],
    ['Sunday as 7', '0 0 * * 7', '2026-03-02T00:00Z', ['2026-03-08T00:00Z']],
    [
      'a range that ends on Sunday',
      '0 0 * * 6-7',
      '2026-03-02T00:00Z',
      ['2026-03-07T00:00Z', '2026-03-08T00:00Z', '2026-03-14T00:00Z'],
    ],
    [
      'both day fields: either is enough',
      '0 0 13 * 5',
      '2026-04-04T00:00Z',
      ['2026-04-10T00:00Z', '2026-04-13T00:00Z', '2026-04-17T00:00Z'],
    ],
    [
      'both day fields, with a day that never comes',
      '0 0 31 2 1',
      '2026-02-17T00:00Z',
      ['2026-02-23T00:00Z', '2027-02-01T00:00Z'],
    ],
    [
      'day 31, only in the months that have it',
      '30 23 31 * *',
      '2026-01-31T23:30Z',
      ['2026-03-31T23:30Z', '2026-05-31T23:30Z', '2026-07-31T23:30Z', '2026-08-31T23:30Z'],
    ],
    ['the end of February', '0 0 * * *', '2026-02-28T00:00Z', ['2026-03-01T00:00Z']],
    ['the end of February in a leap year', '0 0 * * *', '2028-02-28T00:00Z', ['2028-02-29T00:00Z']],
    ['29 February', '0 0 29 2 *', '2026-03-01T00:00Z', ['2028-02-29T00:00Z', '2032-02-29T00:00Z']],
  ])('%s: %s', (_name, text, after, expected) => {
    expect(timesOf(text, after, expected.length)).toEqual(expected);
  });

  it.each([
    ['31 February', '0 0 31 2 *', '2026-01-01T00:00Z'],
    ['day 31 of the months of 30', '0 0 31 4,6,9,11 *', '2026-01-01T00:00Z'],
    // 2100 is not a leap year, so the next one is in 2104.
    ['29 February, more than 5 years away', '0 0 29 2 *', '2096-02-29T00:00Z'],
  ])('gives nothing for a time that never comes: %s', (_name, text, after) => {
    expect(nextTime(cronOf(text), new Date(after))).toBeUndefined();
  });

  it('is in UTC, whatever the time zone of the process', () => {
    vi.stubEnv('TZ', 'America/New_York');
    expect(new Date('2026-03-08T12:00Z').getTimezoneOffset()).toBe(240);
    // At 2:00 of that day the clocks of New York go to 3:00.
    expect(timesOf('30 2 * * *', '2026-03-08T00:00Z', 2)).toEqual([
      '2026-03-08T02:30Z',
      '2026-03-09T02:30Z',
    ]);
  });

  it('does not change the date that it receives', () => {
    const after = new Date('2026-03-10T10:15:30.500Z');
    nextTime(cronOf('0 0 1 1 *'), after);
    expect(after.toISOString()).toBe('2026-03-10T10:15:30.500Z');
  });
});

describe('isTooFrequent', () => {
  it.each([
    ['Too often', '* * * * *'],
    ['every 4 minutes', '*/4 * * * *'],
    ['two minutes of one day', '0,4 0 1 1 *'],
    ['across the hour', '58,2 * * * *'],
    ['a step that does not divide the hour', '*/7 * * * *'],
    ['across two hours of a list', '2,58 3,4 * * *'],
    ['across the day', '0,59 0,23 * * *'],
    ['across two weekdays', '0,57 0,23 * * 1,2'],
    ['across Saturday and Sunday', '0,57 0,23 * * 6,7'],
    ['across the month', '0,57 0,23 1,30 * *'],
    ['across the year', '0,57 0,23 1,31 1,12 *'],
  ])('is true %s: %s', (_name, text) => {
    expect(isTooFrequent(cronOf(text))).toBe(true);
  });

  it.each([
    ['every 5 minutes', '*/5 * * * *'],
    ['5 minutes across the hour', '57,2 * * * *'],
    ['5 minutes across the day', '0,55 0,23 * * *'],
    ['once a day, at its end', '59 23 * * *'],
    ['once a day, at its start', '0 0 * * *'],
    ['hours that are not together', '2,58 0,12 * * *'],
    ['the start and the end of a day alone', '0,57 0,23 15 * *'],
    ['the start and the end of a weekday alone', '0,57 0,23 * * 1'],
    ['days that are not together', '0,57 0,23 * * 1,3'],
  ])('is false %s: %s', (_name, text) => {
    expect(isTooFrequent(cronOf(text))).toBe(false);
  });
});

describe('what programs of cron do in different ways', () => {
  it('refuses a step with no range', () => {
    expect(parseCron('5/10 * * * *')).toBeUndefined();
  });

  it('reads a day of the month with a star as Vixie cron does: both days must match', () => {
    const cron = parseCron('0 0 */2 * 1');
    if (cron === undefined) throw new Error('It is not valid');
    // 5 January 2026 is a Monday and an odd day. The 12 is the next Monday, and even.
    expect(nextTime(cron, new Date('2026-01-05T00:00:00Z'))).toEqual(
      new Date('2026-01-19T00:00:00Z'),
    );
  });
});
