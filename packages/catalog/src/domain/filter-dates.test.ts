/**
 * Dates of `./filter.js` (005 task 2.6; design D1 and D2). The API is in the
 * header of `filter.test.ts`.
 *
 * `yesterday`, `today` and `tomorrow` are calendar days of the time zone, UTC
 * without one: from the start of the day to the start of the next, excluded.
 * The other presets start or end at `now`. Weeks and days are 7 x 24 h and
 * 24 h. Months and years keep the local time of the zone and move by calendar,
 * clamped to the last day of the month.
 */
import { describe, expect, it } from 'vitest';

import {
  and,
  expectInvalid,
  expectInvalidWithin,
  MARKER,
  NOW,
  resolve,
  resolveRule,
  type ResolveOptions,
} from './__fixtures__/filter-test-helpers.js';
import type { DateRange } from './filter.js';

const between = (value: unknown) => ({ property: '$updatedAt', operator: 'between', value });

function range(value: unknown, options?: ResolveOptions): DateRange {
  const rule = resolveRule(between(value), options);
  if (rule.kind !== 'property') throw new Error('expected a property rule');
  return rule.value as DateRange;
}

/** The start and the end of a preset, as ISO texts in UTC. */
function preset(name: string, now: string, timeZone?: string): [string, string] {
  const { from, to } = range(
    { preset: name },
    { now: new Date(now), ...(timeZone === undefined ? {} : { timeZone }) },
  );
  return [from.toISOString(), to.toISOString()];
}

const iso = (text: string): string => new Date(text).toISOString();

describe('date values', () => {
  it('Two offsets, one instant', () => {
    for (const value of [
      '2026-12-23T10:00:00+02:00',
      '2026-12-23T08:00:00Z',
      '2026-12-23T08:00:00.000Z',
    ]) {
      expect(resolveRule({ property: 'releasedAt', operator: '=', value })).toMatchObject({
        value: new Date('2026-12-23T08:00:00Z'),
      });
    }
  });

  it.each([
    '2026-12-23',
    '2026-12-23T10:00:00',
    '2026-02-30T00:00:00Z',
    '2026-13-01T00:00:00Z',
    'December 23, 2026 10:00:00 UTC',
    'now',
    'infinity',
    'today',
    '',
    MARKER,
    1766484000000,
    true,
    { preset: 'today' },
  ])('refuses %j as a date', (value) => {
    expectInvalidWithin(
      () => resolve(and({ property: 'releasedAt', operator: '>', value })),
      '/rules/0/value',
    );
  });
});

describe('from and to', () => {
  it('includes both ends', () => {
    expect(range({ from: '2026-12-01T00:00:00+01:00', to: '2026-12-02T00:00:00Z' })).toEqual({
      from: new Date('2026-11-30T23:00:00Z'),
      to: new Date('2026-12-02T00:00:00Z'),
      toInclusive: true,
    });
  });

  it('compares the ends as instants', () => {
    const from = '2026-12-01T10:00:00+02:00';
    expect(() => range({ from, to: '2026-12-01T08:00:00Z' })).not.toThrow();
    expectInvalidWithin(() => range({ from, to: '2026-12-01T07:59:59Z' }), '/rules/0/value');
  });

  const from = '2026-12-01T00:00:00Z';
  it.each([
    ['a text', from],
    ['a list', [from, from]],
    ['nothing', {}],
    ['no end', { from }],
    ['no start', { to: from }],
    ['an end that is no date', { from, to: MARKER }],
    ['a start without an offset', { from: '2026-12-01T00:00:00', to: from }],
    ['a preset with a start', { preset: 'today', from }],
    ['an unknown preset', { preset: MARKER }],
    ['an inherited name as preset', { preset: 'toString' }],
    ['a preset that is no text', { preset: 7 }],
  ])('refuses %s', (_name, value) => {
    expectInvalidWithin(() => range(value), '/rules/0/value');
  });

  it('reports an unknown key at the object that holds it', () => {
    expectInvalid(() => range({ from, to: from, [MARKER]: 1 }), '/rules/0/value');
    expectInvalid(() => range({ preset: 'today', [MARKER]: 1 }), '/rules/0/value');
  });
});

describe('presets', () => {
  it.each([
    ['last3Years', '2023-12-23T12:00:00Z'],
    ['last2Years', '2024-12-23T12:00:00Z'],
    ['last12Months', '2025-12-23T12:00:00Z'],
    ['last6Months', '2026-06-23T12:00:00Z'],
    ['last3Months', '2026-09-23T12:00:00Z'],
    ['lastMonth', '2026-11-23T12:00:00Z'],
    ['last2Weeks', '2026-12-09T12:00:00Z'],
    ['lastWeek', '2026-12-16T12:00:00Z'],
    ['lastDay', '2026-12-22T12:00:00Z'],
  ])('%s ends now', (name, from) => {
    expect(preset(name, NOW.toISOString())).toEqual([iso(from), NOW.toISOString()]);
  });

  it.each([
    ['nextDay', '2026-12-24T12:00:00Z'],
    ['nextWeek', '2026-12-30T12:00:00Z'],
    ['next2Weeks', '2027-01-06T12:00:00Z'],
    ['nextMonth', '2027-01-23T12:00:00Z'],
    ['next3Months', '2027-03-23T12:00:00Z'],
    ['next6Months', '2027-06-23T12:00:00Z'],
    ['next12Months', '2027-12-23T12:00:00Z'],
  ])('%s starts now', (name, to) => {
    expect(preset(name, NOW.toISOString())).toEqual([NOW.toISOString(), iso(to)]);
  });

  it.each([
    ['yesterday', '2026-12-22T00:00:00Z', '2026-12-23T00:00:00Z'],
    ['today', '2026-12-23T00:00:00Z', '2026-12-24T00:00:00Z'],
    ['tomorrow', '2026-12-24T00:00:00Z', '2026-12-25T00:00:00Z'],
  ])('%s is a day of UTC without a time zone, its end excluded', (name, from, to) => {
    expect(range({ preset: name })).toEqual({
      from: new Date(from),
      to: new Date(to),
      toInclusive: false,
    });
  });

  it('gives notBetween the same period', () => {
    const value = { preset: 'today' };
    expect(resolveRule({ ...between(value), operator: 'notBetween' })).toMatchObject({
      operator: 'notBetween',
      value: range(value),
    });
  });

  it('Today in another time zone', () => {
    const updatedAt = new Date('2026-12-23T01:00:00Z').getTime();
    const holds = (name: string): boolean => {
      const { from, to } = range({ preset: name }, { timeZone: 'America/Montevideo' });
      return from.getTime() <= updatedAt && updatedAt < to.getTime();
    };
    expect(holds('today')).toBe(false);
    expect(holds('yesterday')).toBe(true);
    expect(preset('today', NOW.toISOString(), 'America/Montevideo')).toEqual([
      iso('2026-12-23T03:00:00Z'),
      iso('2026-12-24T03:00:00Z'),
    ]);
  });

  it.each([
    ['today', '2026-03-29T12:00:00Z'],
    ['yesterday', '2026-03-30T12:00:00Z'],
    ['tomorrow', '2026-03-28T12:00:00Z'],
  ])('%s is a day of 23 hours when the clock goes forward', (name, now) => {
    expect(preset(name, now, 'Europe/Madrid')).toEqual([
      iso('2026-03-28T23:00:00Z'),
      iso('2026-03-29T22:00:00Z'),
    ]);
  });

  it.each([
    ['today', '2026-10-25T12:00:00Z'],
    ['yesterday', '2026-10-26T12:00:00Z'],
    ['tomorrow', '2026-10-24T12:00:00Z'],
  ])('%s is a day of 25 hours when the clock goes back', (name, now) => {
    expect(preset(name, now, 'Europe/Madrid')).toEqual([
      iso('2026-10-24T22:00:00Z'),
      iso('2026-10-25T23:00:00Z'),
    ]);
  });

  it('starts a day that has no midnight at its first instant', () => {
    expect(preset('today', '2026-09-06T15:00:00Z', 'America/Santiago')).toEqual([
      iso('2026-09-06T04:00:00Z'),
      iso('2026-09-07T03:00:00Z'),
    ]);
  });

  it('counts days and weeks in hours, across a clock change', () => {
    const now = '2026-03-30T12:00:00Z';
    expect(preset('lastDay', '2026-03-29T12:00:00Z', 'Europe/Madrid')[0]).toBe(
      iso('2026-03-28T12:00:00Z'),
    );
    expect(preset('lastWeek', now, 'Europe/Madrid')[0]).toBe(iso('2026-03-23T12:00:00Z'));
  });

  it.each([
    ['31 March minus one month', 'lastMonth', '2026-03-31T10:00:00Z', '2026-02-28T10:00:00Z'],
    ['29 February minus a year', 'last12Months', '2028-02-29T10:00:00Z', '2027-02-28T10:00:00Z'],
    ['31 August minus six months', 'last6Months', '2027-08-31T10:00:00Z', '2027-02-28T10:00:00Z'],
  ])('clamps to the last day of the month: %s', (_name, name, now, from) => {
    expect(preset(name, now)[0]).toBe(iso(from));
  });

  it('clamps forward too: 31 January plus one month', () => {
    expect(preset('nextMonth', '2026-01-31T10:00:00Z')[1]).toBe(iso('2026-02-28T10:00:00Z'));
  });

  it('moves months by the calendar of the time zone', () => {
    // 12:00 in Madrid on 15 April and on 15 March, with a clock change between them.
    expect(preset('lastMonth', '2026-04-15T10:00:00Z', 'Europe/Madrid')[0]).toBe(
      iso('2026-03-15T11:00:00Z'),
    );
    // Still 28 February in Montevideo.
    expect(preset('lastMonth', '2026-03-01T01:00:00Z', 'America/Montevideo')[0]).toBe(
      iso('2026-01-29T01:00:00Z'),
    );
  });
});

describe('the time zone', () => {
  it.each(['Europe/Nowhere', MARKER, '', '+02:00'])('refuses %j, not an IANA name', (timeZone) => {
    expectInvalid(() => range({ preset: 'today' }, { timeZone }), '/timeZone');
  });
});
