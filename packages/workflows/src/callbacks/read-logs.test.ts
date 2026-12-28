/**
 * Unit tests for task 5.2 of 007-workflow-runs-and-execution (design D4): which lines and links of a
 * receiver are good, in a request of lines and in a report.
 */
import { describe, expect, it } from 'vitest';

import { readLogs } from './store-logs.js';
import { readReport } from './store-report.js';

const LINK = 'https://ci.example.com/runs/42';
const read = (body: unknown) => readLogs(JSON.stringify(body));
const lines = (count: number, message = 'x') => Array.from({ length: count }, () => ({ message }));
/** A link of exactly `length` characters. */
const long = (length: number) => LINK.padEnd(length, 'a');

describe('the lines of a receiver (5.2)', () => {
  it("reads Port's body, and each level", () => {
    const logs = ['DEBUG', 'INFO', 'WARN', 'ERROR'].map((level) => ({ level, message: 'Cloning' }));
    expect(read({ logs, links: [LINK] })).toEqual({ logs, links: [LINK] });
  });

  it('can have only lines, which are INFO, or only links', () => {
    const logs = [{ level: 'INFO', message: 'Cloning' }];
    expect(read({ logs: [{ message: 'Cloning' }] })).toEqual({ logs, links: [] });
    expect(read({ links: [LINK] })).toEqual({ logs: [], links: [LINK] });
  });

  it('accepts what is at each limit', () => {
    expect(read({ logs: lines(100, 'x'.repeat(4096)) })?.logs).toHaveLength(100);
    expect(read({ links: [LINK, `${LINK}/1`, long(2048)] })?.links).toHaveLength(3);
  });

  it.each<[string, unknown]>([
    ['nothing in it', {}],
    ['101 lines', { logs: lines(101) }],
    ['a line of 4,097 characters', { logs: lines(1, 'x'.repeat(4097)) }],
    ['4 links', { links: [1, 2, 3, 4].map((run) => `${LINK}/${String(run)}`) }],
    ['another level', { logs: [{ level: 'info', message: 'x' }] }],
    ['a line with no message', { logs: [{ level: 'INFO' }] }],
    ['a message that is not a text', { logs: [{ message: 1 }] }],
    ['another field in a line', { logs: [{ message: 'x', at: 1 }] }],
    ['another field', { logs: lines(1), tenantId: 'another' }],
    ['a list', lines(1)],
    ['a character that the database does not store', { logs: lines(1, 'a\0b') }],
  ])('refuses %s', (_name, body) => {
    expect(read(body)).toBeUndefined();
  });

  it.each(['', 'not json', '{"logs":[{"message":"x","__proto__":{"level":"INFO"}}]}'])(
    'refuses the text %j',
    (text) => {
      expect(readLogs(text)).toBeUndefined();
    },
  );
});

describe('A link that is not one (5.2, 5.4)', () => {
  const withUser = (user: string) => ['https://', user, '@ci.example.com/'].join('');

  it.each([
    'javascript:alert(1)',
    'http://ci.example.com/',
    'ci.example.com/runs/42',
    withUser('someone'),
    withUser('someone:word'),
    'https://ci.example.com/a b',
    ` ${LINK}`,
    'https://ci.example.com/a\nb',
    'https://ci.example.com/a\u007Fb',
    long(2049),
  ])('is refused, also in a report (%#)', (link) => {
    expect(read({ links: [LINK, link] })).toBeUndefined();
    expect(readReport(JSON.stringify({ status: 'SUCCESS', links: [link] }))).toBeUndefined();
  });

  it('a report can have up to three good ones', () => {
    const report = { status: 'SUCCESS', output: 1, links: [LINK, `${LINK}/1`, `${LINK}/2`] };
    expect(readReport(JSON.stringify(report))).toEqual(report);
    const four = { ...report, links: [...report.links, `${LINK}/3`] };
    expect(readReport(JSON.stringify(four))).toBeUndefined();
  });
});
