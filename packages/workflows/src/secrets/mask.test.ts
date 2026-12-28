/**
 * Unit tests for the masking of task 7.3 of openspec/changes/archive/2026-12-26-006-workflow-engine-core (design D11):
 * "The receiver sends it back" and the forms of "A report sends it back".
 */
import { describe, expect, it } from 'vitest';

import { maskLines, maskSecrets, unmasked } from './mask.js';

/** Each form of it is another text: quotes, a line, a space, and `+`, `/` and `=` in its base64. */
const SECRET = 'k"y\\ ñ+/?>~? \n9 a&b';
const PLAIN = 'plain-secret';

const url = encodeURIComponent(SECRET);
const lower = (text: string) => text.replace(/%../g, (code) => code.toLowerCase());
const base64 = Buffer.from(SECRET).toString('base64');
const base64url = Buffer.from(SECRET).toString('base64url');

const FORMS: readonly [form: string, text: string][] = [
  ['as it is', SECRET],
  ['as JSON writes it', JSON.stringify(SECRET).slice(1, -1)],
  ['in a URL', url],
  ['in a URL, in lower case', lower(url)],
  ['in a form', url.replaceAll('%20', '+')],
  ['in a form, in lower case', lower(url.replaceAll('%20', '+'))],
  ['in base64', base64],
  ['in base64 without padding', base64.replace(/=+$/, '')],
  ['in base64url', base64url],
  ['in base64url with padding', `${base64url}=`],
];

describe('The receiver sends it back', () => {
  it('has a form of each kind to look for', () => {
    expect(new Set(FORMS.map(([, text]) => text)).size).toBe(FORMS.length);
  });

  it.each(FORMS)('%s', (_form, text) => {
    expect(maskSecrets(text, [SECRET])).toBe('***');
    expect(maskSecrets(`<${text}> and <${text}>`, [SECRET])).toBe('<***> and <***>');
    expect(maskSecrets({ list: [{ [`x-${text}`]: [text] }] }, [SECRET])).toEqual({
      list: [{ 'x-***': ['***'] }],
    });
  });

  it('inside a text that is JSON', () => {
    const body = JSON.stringify({ token: SECRET, ok: true });
    expect(maskSecrets({ body }, [SECRET])).toEqual({ body: '{"token":"***","ok":true}' });
  });

  it('hides every secret of the node', () => {
    expect(maskSecrets(`${PLAIN} ${SECRET}`, [SECRET, PLAIN])).toBe('*** ***');
  });

  it.each([
    ['first', ['abcdefgh', 'abcdefghijkl']],
    ['last', ['abcdefghijkl', 'abcdefgh']],
  ])('leaves no rest of one that has another inside (the short one %s)', (_order, secrets) => {
    expect(maskSecrets('abcdefghijkl, abcdefgh', secrets)).toBe('***, ***');
  });

  it('reads a secret as text and not as a pattern', () => {
    const secret = 'a.c$&(d)+[e]*';
    expect(maskSecrets(`${secret} abc$&(d)+[e]*`, [secret])).toBe('*** abc$&(d)+[e]*');
  });
});

describe('what is not a secret', () => {
  const value = () => ({ text: 'plain', list: [1, 2.5, true, false, null, '', []], more: {} });

  it.each([
    ['with secrets', [SECRET, PLAIN]],
    ['without them', []],
  ])('does not change, %s', (_what, secrets) => {
    expect(maskSecrets(value(), secrets)).toEqual(value());
  });

  it.each([null, true, 7, 'text'])('accepts %j alone', (one) => {
    expect(maskSecrets(one, [PLAIN])).toBe(one);
  });

  it('gives a copy, and does not change what it received', () => {
    const input = { list: [PLAIN], more: { [PLAIN]: 1 } };
    const before = structuredClone(input);
    expect(maskSecrets(input, [PLAIN])).toEqual({ list: ['***'], more: { '***': 1 } });
    expect(input).toEqual(before);
  });

  it('keeps `__proto__` as the name of a field, and no more', () => {
    const input: unknown = JSON.parse(`{"__proto__":{"stolen":"${PLAIN}"},"a":1}`);
    const masked = maskSecrets(input, [PLAIN]) as Record<string, unknown>;
    expect(JSON.stringify(masked)).toBe('{"__proto__":{"stolen":"***"},"a":1}');
    expect(masked['stolen']).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('stolen');
  });
});

describe('a secret of only digits', () => {
  it('is hidden when it comes back as a number, alone or inside another', () => {
    expect(maskSecrets({ pin: 12_345_678, long: 9_123_456_789, other: 7 }, ['12345678'])).toEqual({
      pin: '***',
      long: '***',
      other: 7,
    });
  });
});

describe('the lines of a receiver (007 task 5.3, design D4)', () => {
  const KEY_LINES = ['first', 'second', 'third'].map((name) => `${name}-${'k4'.repeat(12)}`);
  const KEY = [...KEY_LINES, 'abc', ''].join('\n');
  const TOKEN = ['wcb1', 'e30'.repeat(20), 'Aa0_-'.repeat(9).slice(0, 43)].join('.');

  it('hides each line of a secret of several lines, from 4 characters, and the tokens', () => {
    const texts = [...KEY_LINES.map((line) => `> ${line}`), 'abc', `TOKEN=${TOKEN};`];
    const masked = [...KEY_LINES.map(() => '> ***'), 'abc', 'TOKEN=***;'];
    expect(maskSecrets(texts, [KEY])).toEqual(masked);
    expect(maskSecrets({ [TOKEN]: `Bearer ${TOKEN}` }, [])).toEqual({ '***': 'Bearer ***' });
    expect(maskLines([`Bearer ${TOKEN}`], [])).toEqual(['Bearer ***']);
  });

  it('does not hide what only looks like the beginning of a token', () => {
    const texts = ['wcb1', 'wcb1.e30', 'wcb1.e30.short'];
    expect(maskSecrets(texts, [])).toEqual(texts);
    expect(maskLines(texts, [])).toEqual(texts);
  });

  it.each(FORMS)('hides the secret %s', (_form, text) => {
    const [masked = '', ...others] = maskLines([`<${text}>`, 'other'], [SECRET]);
    expect(masked).toMatch(/^<\*\*\*.*>$/);
    expect(masked).not.toContain(text);
    expect(others).toEqual(['other']);
  });

  it.each([
    ['cut in two texts', ['begins cut-in', '-pieces ends']],
    ['cut in three', ['begins cut', '-in-', 'pieces ends']],
    ['with spaces between', ['begins c u t - i n - p i e c e s ends']],
    ['cut, with spaces', ['begins cut -in', '  -pie ces ends']],
  ])('hides one of 8 characters or more %s', (_how, texts) => {
    const masked = maskLines(texts, ['cut-in-pieces']);
    expect(masked).toHaveLength(texts.length);
    expect(masked[0]).toMatch(/^begins /);
    expect(masked.at(-1)).toMatch(/ ends$/);
    const left = masked.join('').replace(/begins|ends|\*|\s/g, '');
    expect(left).toBe('');
  });

  it('does not look for the pieces of a short one', () => {
    expect(maskLines(['a pin', 'k is', 'pink'], ['pink'])).toEqual(['a pin', 'k is', '***']);
  });
});

describe('a secret of many lines (007 design D4)', () => {
  const lines = (count: number) =>
    Array.from({ length: count }, (_, index) => `q${index.toString(36).padStart(3, '0')}`);

  it('does not stop the worker with an answer of many values', () => {
    const values = Array.from({ length: 125_000 }, () => 1);
    const startedAt = performance.now();
    expect(maskSecrets([...values, 'q007'], [lines(450).join('\n')])).toEqual([...values, '***']);
    expect(performance.now() - startedAt).toBeLessThan(1_500);
  });

  it('with more than 500 lines hides everything', () => {
    const secret = lines(501).join('\n');
    expect(maskSecrets({ a: [1, 'text'] }, [secret])).toBe('***');
    expect(maskLines(['one', 'two'], [secret])).toEqual(['***', '***']);
    expect(unmasked(['https://ci.example.com/'], [secret])).toEqual([]);
    expect(maskLines(['one'], [lines(500).join('\n')])).toEqual(['one']);
  });
});
