/**
 * Unit tests for the masking of task 7.3 of openspec/changes/archive/2026-12-26-006-workflow-engine-core (design D11):
 * "The receiver sends it back" and the forms of "A report sends it back".
 */
import { describe, expect, it } from 'vitest';

import { maskSecrets } from './mask.js';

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
