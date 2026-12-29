/**
 * Task 4.2 of 057-scorecard-deadlines (design D4): what a request for more time can say, how much time
 * it can give, and when it is over.
 */
import { describe, expect, it } from 'vitest';

import { isCatalogError } from './errors.js';
import { defaultCatalogLimits } from './limits.js';
import { assertGivesTime, parseExceptionRequest, stateAt } from './rule-exception.js';

const DAY = 86_400_000;
const NOW = new Date('2026-03-10T12:00:00.000Z');
const after = (days: number, milliseconds = 0): Date =>
  new Date(NOW.getTime() + days * DAY + milliseconds);

const REQUEST = {
  blueprint: 'service',
  entity: 'platform/api',
  scorecard: 'production',
  rule: 'has-owner',
  reason: 'We move to another team',
  until: '2026-05-01T00:00:00.000Z',
};

/** The code and the places of a refusal. */
function refused(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (!isCatalogError(error)) throw error;
    return { code: error.code, paths: (error.issues ?? []).map(({ path }) => path) };
  }
  return 'accepted';
}
const invalidAt = (...paths: string[]) => ({ code: 'CATALOG_VALIDATION_FAILED', paths });

describe('What a request says (4.2)', () => {
  it('a rule of an entity, a reason and an end', () => {
    expect(parseExceptionRequest(REQUEST)).toEqual({ ...REQUEST, until: new Date(REQUEST.until) });
  });

  it.each([
    ['2026-05-01T10:00:00Z', '2026-05-01T10:00:00.000Z'],
    ['2026-05-01T10:00:00+02:00', '2026-05-01T08:00:00.000Z'],
    ['2026-05-01T10:00:00.250-03:00', '2026-05-01T13:00:00.250Z'],
  ])('the end %s is the moment %s', (until, moment) => {
    expect(parseExceptionRequest({ ...REQUEST, until }).until.toISOString()).toBe(moment);
  });

  it.each([
    ['no zone', '2026-05-01T10:00:00'],
    ['only a day', '2026-05-01'],
    ['a month that does not exist', '2026-13-01T10:00:00Z'],
    ['a day that does not exist', '2027-02-30T10:00:00Z'],
    ['a text', 'tomorrow'],
    ['nothing', ''],
    ['a number', 1_777_000_000_000],
    ['null', null],
    ['absent', undefined],
  ])('an end with %s is refused', (_what, until) => {
    expect(refused(() => parseExceptionRequest({ ...REQUEST, until }))).toEqual(
      invalidAt('/until'),
    );
  });

  it.each([
    ['one character', 'x'],
    ['1,000 characters', 'x'.repeat(1000)],
    ['1,000 characters that are not ASCII', 'ñ'.repeat(1000)],
  ])('a reason with %s', (_what, reason) => {
    expect(parseExceptionRequest({ ...REQUEST, reason }).reason).toBe(reason);
  });

  it.each([
    ['no text', ''],
    ['only spaces', '   '],
    ['1,001 characters', 'x'.repeat(1001)],
    ['a NUL', 'We\u0000move'],
    ['an escape of a terminal', 'We \u001b[2J move'],
    ['a control of a terminal', 'We\u009bmove'],
    ['a hidden character', 'We\u200bmove'],
    ['a character that turns the text around', 'We \u202emove'],
    ['a number', 7],
    ['nothing', undefined],
  ])('a reason with %s is refused', (_what, reason) => {
    expect(refused(() => parseExceptionRequest({ ...REQUEST, reason }))).toEqual(
      invalidAt('/reason'),
    );
  });
});

describe('How much time it can give (4.2)', () => {
  const answer = (until: Date, dueAt: Date) => refused(() => assertGivesTime(until, dueAt, NOW));

  it.each([
    ['one moment after the date of the rule', after(5, 1), after(5)],
    ['365 days', after(365), after(5)],
    ['one moment from now, for a rule that is late', after(0, 1), after(-5)],
  ])('%s', (_what, until, dueAt) => {
    expect(answer(until, dueAt)).toBe('accepted');
  });

  it.each([
    ['the date that the rule has', after(5), after(5)],
    ['before the date that the rule has', after(4), after(5)],
    ['more than 365 days', after(365, 1), after(5)],
    ['now, for a rule that is late', after(0), after(-5)],
    ['the past, after the date of a rule that is late', after(-1), after(-5)],
  ])('%s is refused', (_what, until, dueAt) => {
    expect(answer(until, dueAt)).toEqual(invalidAt('/until'));
  });

  it('the days are of the limits', () => {
    const limits = {
      ...defaultCatalogLimits,
      ruleException: { ...defaultCatalogLimits.ruleException, maxDays: 10 },
    };

    expect(refused(() => assertGivesTime(after(10), after(5), NOW, limits))).toBe('accepted');
    expect(refused(() => assertGivesTime(after(10, 1), after(5), NOW, limits))).toEqual(
      invalidAt('/until'),
    );
  });
});

describe('When it is over (4.2)', () => {
  it.each(['waiting', 'approved'] as const)('one that is %s ends at its end', (state) => {
    expect(stateAt(state, after(0, 1), NOW)).toBe(state);
    expect(stateAt(state, after(0), NOW)).toBe('ended');
    expect(stateAt(state, after(-1), NOW)).toBe('ended');
  });

  it.each(['rejected', 'withdrawn', 'revoked', 'ended'] as const)(
    'one that is %s stays as it is',
    (state) => {
      for (const until of [after(1), after(-1)]) expect(stateAt(state, until, NOW)).toBe(state);
    },
  );
});
