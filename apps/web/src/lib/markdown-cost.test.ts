/**
 * Which Markdown is too costly to parse (task 4.2, 060 design D4).
 *
 * D4: "The parser takes quadratic time with some texts, so one of 100,000 characters could stop the
 * page for a minute. One that is too costly is shown as its text, and says so: more than 1,000 marks
 * of emphasis or links in one paragraph, more than 32 quotes and lists opened in one line, or more
 * than 5,000 lines."
 */
import { describe, expect, it } from 'vitest';

import { isTooCostly } from './markdown-cost.js';

const MAX_LENGTH = 100_000;

/** 600 marks: one of these fits in a paragraph, and two do not. */
const MARKS_600 = '*a_'.repeat(300);

function lines(count: number, end = '\n'): string {
  return Array.from({ length: count }, () => 'x').join(end);
}

describe('The marks of emphasis and links in one paragraph', () => {
  it.each([
    ['emphasis', '*a_'.repeat(500), '*a_'.repeat(501)],
    ['*', '*'.repeat(1000), '*'.repeat(1001)],
    ['_', '_'.repeat(1000), '_'.repeat(1001)],
    ['[', '['.repeat(1000), '['.repeat(1001)],
    [']', ']'.repeat(1000), ']'.repeat(1001)],
  ])('are fine up to 1,000 and too costly above: %s', (_name, most, tooMany) => {
    expect(isTooCostly(most)).toBe(false);
    expect(isTooCostly(tooMany)).toBe(true);
  });

  it('are counted over all the lines of the paragraph', () => {
    expect(isTooCostly(`${MARKS_600}\n${MARKS_600}`)).toBe(true);
  });

  it('are found in a paragraph that is not the first', () => {
    expect(isTooCostly(`# Title\n\nSome text.\n\n${'*a_'.repeat(501)}\n\nThe end.`)).toBe(true);
  });

  it.each([
    ['a blank line', `${MARKS_600}\n\n${MARKS_600}`],
    ['a blank line, with \\r\\n', `${MARKS_600}\r\n\r\n${MARKS_600}`],
    ['a blank line, with \\r', `${MARKS_600}\r\r${MARKS_600}`],
    ['a bullet', `${MARKS_600}\n- ${MARKS_600}`],
    ['a heading', `${MARKS_600}\n## ${MARKS_600}`],
  ])('start again after %s', (_name, source) => {
    expect(isTooCostly(source)).toBe(false);
  });

  it('do not start again at a numbered line, which can be more of the same paragraph', () => {
    expect(isTooCostly(`${MARKS_600}\n7. ${MARKS_600}`)).toBe(true);
  });

  it('are fine in a list of 3,000 lines with a link each', () => {
    const list = Array.from(
      { length: 3000 },
      (_, index) => `- [Page ${String(index)}](https://example.com/${String(index)})`,
    );

    expect(isTooCostly(list.join('\n'))).toBe(false);
  });
});

describe('The quotes and lists opened in one line', () => {
  it.each(['>', '> ', '- ', '* ', '+ ', '1. ', '1) '])(
    'are fine up to 32 and too costly above: "%s"',
    (opening) => {
      expect(isTooCostly(`${opening.repeat(32)}x`)).toBe(false);
      expect(isTooCostly(`${opening.repeat(33)}x`)).toBe(true);
    },
  );

  it('are counted together when they are mixed', () => {
    const thirty = '> - 1. '.repeat(10);

    expect(isTooCostly(`${thirty}> - x`)).toBe(false);
    expect(isTooCostly(`${thirty}> - 1. x`)).toBe(true);
  });

  it('are found in a line that is not the first', () => {
    expect(isTooCostly(`Some text.\n\n${'> '.repeat(33)}x\n\nThe end.`)).toBe(true);
  });

  it('are counted in each line, not in all of them', () => {
    expect(isTooCostly(Array.from({ length: 100 }, () => '> - x').join('\n'))).toBe(false);
  });

  it.each([
    ['---', '---'],
    ['- - -', '- - -'],
    ['* * *', '* * *'],
    ['500 dashes with no space', '-'.repeat(500)],
  ])('are not a thematic break or a line of dashes: %s', (_name, line) => {
    expect(isTooCostly(`Before\n\n${line}\n\nAfter`)).toBe(false);
  });
});

describe('The lines', () => {
  it.each([
    ['\\n', '\n'],
    ['\\r\\n', '\r\n'],
    ['\\r', '\r'],
  ])('are fine up to 5,000 and too costly above, with %s', (_name, end) => {
    expect(isTooCostly(lines(5000, end))).toBe(false);
    expect(isTooCostly(lines(5001, end))).toBe(true);
  });
});

describe('An ordinary text', () => {
  it.each(['', 'Hello', '# Title\n\nSome **bold** text with a [link](https://example.com).'])(
    'is fine: %j',
    (source) => {
      expect(isTooCostly(source)).toBe(false);
    },
  );

  it('is fine with 100,000 characters of headings, links, bold, lists and code', () => {
    const section = [
      '## How to start the service',
      '',
      'Read the **whole** guide first, and then the [runbook](https://example.com/runbook) of the',
      'team. It says _when_ to call and **whom**, with `one[0]` example of each.',
      '',
      '- **First**: install it',
      '- Then open [the page](https://example.com/page)',
      '  - and look at the _state_',
      '',
      '1. Stop it',
      '2. Start it again',
      '',
      '> A note that somebody left.',
      '',
      '```ts',
      'const first = list[0] * other_list[1];',
      '```',
      '',
      '---',
      '',
    ].join('\n');
    const source = section.repeat(Math.ceil(MAX_LENGTH / section.length)).slice(0, MAX_LENGTH);

    expect(source).toHaveLength(MAX_LENGTH);
    expect(isTooCostly(source)).toBe(false);
  });
});

describe('To know it', () => {
  it.each(['>', '- ', '*a_', ' ', '1. ', '[', '\n', '> \n'])(
    'is itself fast with 100,000 characters of %j',
    (piece) => {
      const source = piece.repeat(Math.ceil(MAX_LENGTH / piece.length)).slice(0, MAX_LENGTH);
      const start = performance.now();
      isTooCostly(source);

      expect(performance.now() - start).toBeLessThan(1000);
    },
  );
});
