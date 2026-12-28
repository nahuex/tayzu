/** Unit tests for task 5.4 of 007-workflow-runs-and-execution (design D4): which links are good. */
import { describe, expect, it } from 'vitest';

import { isLink } from './lines.js';

const [REVERSED, INVISIBLE] = [0x202e, 0x200b].map((code) => String.fromCodePoint(code));

describe('a link', () => {
  it('is an address with https', () => {
    expect(isLink('https://ci.example.com/runs/42?tab=logs#l1')).toBe(true);
  });

  it.each([
    ['another scheme', 'http://ci.example.com/'],
    ['a program', 'javascript:alert(1)'],
    ['a user', 'https://github.com@evil.example/'],
    ['a new line', 'https://ci.example.com/\n1'],
    [
      'a text that is shown the other way round',
      `https://evil.example/${REVERSED ?? ''}moc.buhtig`,
    ],
    ['a character that nobody sees', `https://ci.example.com/${INVISIBLE ?? ''}`],
  ])('is not one with %s', (_what, value) => {
    expect(isLink(value)).toBe(false);
  });
});
