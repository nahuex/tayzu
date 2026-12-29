/**
 * A timer in the table and in "Details" (060 task 4.1, design D1 and D2; spec catalog-ui-core,
 * "A timer says how much is left").
 *
 * Left open: what one says in the first minute after its end, apart from that it ended.
 */
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubBrowser } from '../__fixtures__/catalog-app.js';
import { pass } from '../__fixtures__/computed-server.js';
import {
  ENTITY_PATH,
  TABLE_PATH,
  cellOf,
  findDetail,
  openAt,
} from '../__fixtures__/entity-values.js';
import { formatDate } from '../lib/format.js';

const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const properties = {
  expiresAt: { type: 'string', format: 'timer', title: { en: 'Access', es: 'Acceso' } },
  renewAt: { type: 'string', format: 'timer', title: { en: 'Renewal', es: 'Renovación' } },
};
const at = (offset: number): string => new Date(NOW + offset).toISOString();

/** The value in one of the two places. */
async function shownIn(place: string, value: string, title = 'Access'): Promise<HTMLElement> {
  const given = { properties, values: { expiresAt: value } };
  if (place === 'the table') {
    await openAt(TABLE_PATH, given);
    return cellOf(title);
  }
  await openAt(ENTITY_PATH, given);
  return findDetail(title);
}

beforeEach(() => {
  stubBrowser();
  vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(['the table', 'Details'])('a timer in %s', (place) => {
  // Each one is far from where its number changes.
  it.each([
    [3 * DAY + HOUR, 'Ends in 3 days', 'Termina dentro de 3 días'],
    [DAY + HOUR, 'Ends in 1 day', 'Termina dentro de 1 día'],
    [5 * HOUR + 10 * MINUTE, 'Ends in 5 hours', 'Termina dentro de 5 horas'],
    [20 * MINUTE + 20 * SECOND, 'Ends in 20 minutes', 'Termina dentro de 20 minutos'],
    [40 * SECOND, 'Ends in less than a minute', 'Termina en menos de un minuto'],
    // "A timer that ended": it says that it ended, and when.
    [-DAY - HOUR, 'Ended 1 day ago', 'Terminó hace 1 día'],
    [-2 * DAY - HOUR, 'Ended 2 days ago', 'Terminó hace 2 días'],
  ])('says its date and how much is left: %i ms', async (offset, en, es) => {
    const value = at(offset);
    const english = await shownIn(place, value);
    expect(english).toHaveTextContent(formatDate(value, 'en'));
    expect(english).toHaveTextContent(en);
    cleanup();

    window.localStorage.setItem('tayzu.locale', 'es');
    const spanish = await shownIn(place, value, 'Acceso');
    expect(spanish).toHaveTextContent(formatDate(value, 'es'));
    expect(spanish).toHaveTextContent(es);
  });

  it('changes by itself as the time passes', async () => {
    const value = await shownIn(place, at(MINUTE + 25 * SECOND));
    expect(value).toHaveTextContent('Ends in 1 minute');

    await pass(MINUTE);
    expect(value).toHaveTextContent('Ends in less than a minute');

    await pass(MINUTE);
    expect(value).toHaveTextContent('Ended');
    expect(value).not.toHaveTextContent('Ends');
  });

  it('shows what is not a date as its text', async () => {
    const value = await shownIn(place, 'next week');
    expect(value.textContent).toBe('next week');
  });
});

describe('a timer that was too old when it was written', () => {
  const EN =
    'Nothing was started: this date was already more than 24 hours old when it was written.';
  const ES = 'No se inició nada: esta fecha ya tenía más de 24 horas cuando se escribió.';
  const given = {
    properties,
    values: { expiresAt: at(-2 * DAY - HOUR), renewAt: at(-2 * DAY - HOUR) },
    entity: { ignoredTimers: ['expiresAt'] },
  };

  it.each([
    ['en', 'Access', 'Renewal', 'Ended 2 days ago', EN],
    ['es', 'Acceso', 'Renovación', 'Terminó hace 2 días', ES],
  ])('says that nothing was started, and only for that one: %s', async (locale, ...texts) => {
    const [ignored, other, ended, note] = texts;
    window.localStorage.setItem('tayzu.locale', locale);
    await openAt(ENTITY_PATH, given);

    expect(await findDetail(ignored)).toHaveTextContent(ended);
    expect(await findDetail(ignored)).toHaveTextContent(note);
    expect(await findDetail(other)).toHaveTextContent(ended);
    expect(await findDetail(other)).not.toHaveTextContent(note);
  });
});
