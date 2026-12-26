/** What is a report and what is not (006 task 8.2, design D10): a receiver writes JSON in its own way. */
import { describe, expect, it } from 'vitest';

import { readReport } from './store-report.js';

const escaped = (...units: number[]): string =>
  units.map((unit) => `\\u${unit.toString(16).toUpperCase().padStart(4, '0')}`).join('');
const report = (output: string): string => `{"status":"SUCCESS","output":"${output}"}`;

describe('the text of a report', () => {
  it.each([escaped(0xd83d, 0xde80), escaped(0xd83d, 0xde80).toLowerCase()])(
    'accepts a pair of escaped halves, as many libraries write an emoji: %s',
    (pair) => {
      expect(readReport(report(pair))).toEqual({
        status: 'SUCCESS',
        output: '🚀',
      });
    },
  );

  it.each([
    { name: 'the first half of a pair', units: [0xd83d] },
    { name: 'the second half of a pair', units: [0xde80] },
    { name: 'a null character', units: [0] },
  ])('refuses $name, which the database does not store', ({ units }) => {
    expect(readReport(report(escaped(...units)))).toBeUndefined();
  });
});
