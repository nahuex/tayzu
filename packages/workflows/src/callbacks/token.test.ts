/**
 * Unit tests for task 8.1 of openspec/changes/archive/2026-12-26-006-workflow-engine-core (design D10): "A token that is
 * not good", for each field of it. The format is not fixed here, only that its parts have a `.` between.
 */
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import { createCallbackToken, readCallbackKeys, readCallbackToken } from './token.js';

const OLD_KEY = randomBytes(32).toString('base64');
const NEW_KEY = randomBytes(32).toString('base64');
const onlyOld = readCallbackKeys(OLD_KEY);
const onlyNew = readCallbackKeys(NEW_KEY);
const both = readCallbackKeys(NEW_KEY, OLD_KEY);

const CLAIMS = {
  tenantId: '0198f3a0-0000-7000-8000-00000000000a',
  runId: '0198f3a0-0000-7000-8000-00000000000b',
  nodeRunId: '0198f3a0-0000-7000-8000-00000000000c',
  expiresAt: new Date('2026-08-01T12:00:00Z'),
};
const NOW = new Date('2026-08-01T11:00:00Z');
const TOKEN = createCallbackToken(CLAIMS, onlyNew);
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.';

const read = (token: string, now = NOW) => readCallbackToken(token, onlyNew, now);
const accepted = (tokens: readonly string[]) => tokens.filter((token) => read(token) !== undefined);
const replaced = (at: number, by: string) => TOKEN.slice(0, at) + by + TOKEN.slice(at + 1);

describe('a good token', () => {
  it('gives its claims, and fits in a header', () => {
    expect(read(TOKEN)).toEqual(CLAIMS);
    expect(TOKEN).toMatch(/^[A-Za-z0-9._-]{1,999}$/);
  });

  it('is signed with the current key, and accepted with the previous one', () => {
    expect(readCallbackToken(createCallbackToken(CLAIMS, onlyOld), both, NOW)).toEqual(CLAIMS);
    const current = createCallbackToken(CLAIMS, both);
    expect(readCallbackToken(current, onlyNew, NOW)).toEqual(CLAIMS);
    expect(readCallbackToken(current, onlyOld, NOW)).toBeUndefined();
  });
});

describe('A token that is not good', () => {
  it('of another environment', () => {
    expect(readCallbackToken(TOKEN, onlyOld, NOW)).toBeUndefined();
  });

  it('older than its time', () => {
    const end = CLAIMS.expiresAt.getTime();
    expect(read(TOKEN, new Date(end - 1))).toEqual(CLAIMS);
    expect(read(TOKEN, new Date(end))).toBeUndefined();
    expect(read(TOKEN, new Date(end + 1))).toBeUndefined();
  });

  it('with any character changed', () => {
    const changed = Array.from(TOKEN).map((was, at) => replaced(at, was === 'A' ? 'B' : 'A'));
    expect(accepted(changed)).toEqual([]);
  });

  it('with the last character of a part changed for any other', () => {
    const ends = Array.from(`${TOKEN}.`).flatMap((one, at) => (one === '.' ? [at - 1] : []));
    const changed = ends.flatMap((at) => Array.from(ALPHABET).map((by) => replaced(at, by)));
    expect(accepted(changed.filter((token) => token !== TOKEN))).toEqual([]);
  });

  it.each<[string, Partial<typeof CLAIMS>]>([
    ['tenantId', { tenantId: '0198f3a0-0000-7000-8000-00000000000f' }],
    ['runId', { runId: '0198f3a0-0000-7000-8000-00000000000f' }],
    ['nodeRunId', { nodeRunId: '0198f3a0-0000-7000-8000-00000000000f' }],
    ['expiresAt', { expiresAt: new Date('2027-08-01T12:00:00Z') }],
  ])('with the %s of another one', (_claim, change) => {
    const parts = TOKEN.split('.');
    const others = createCallbackToken({ ...CLAIMS, ...change }, onlyNew).split('.');
    expect(others).toHaveLength(parts.length);
    const mixed = parts.flatMap((part, at) => {
      const other = others[at] ?? '';
      return other === part ? [] : [parts.with(at, other).join('.')];
    });
    // The claims and the signature, at least.
    expect(mixed.length).toBeGreaterThanOrEqual(2);
    expect(accepted(mixed)).toEqual([]);
  });

  it('with parts missing, empty or added', () => {
    const parts = TOKEN.split('.');
    expect(
      accepted([
        '',
        '.',
        ...parts,
        ...parts.map((_part, at) => parts.toSpliced(at, 1).join('.')),
        ...parts.map((_part, at) => parts.with(at, '').join('.')),
        `${TOKEN}.`,
        `.${TOKEN}`,
        `${TOKEN}.A`,
        `${TOKEN}=`,
        `${TOKEN}\n`,
        ` ${TOKEN}`,
        `${TOKEN}${'A'.repeat(1000)}`,
        'A'.repeat(100_000),
      ]),
    ).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['no tenant', { tenantId: undefined }],
    ['a tenant that is not text', { tenantId: 7 }],
    ['no run', { runId: undefined }],
    ['a run that is not text', { runId: ['a'] }],
    ['no node', { nodeRunId: undefined }],
    ['a node that is not text', { nodeRunId: { a: 1 } }],
    ['a time that is not one', { expiresAt: new Date(Number.NaN) }],
    ['more than 1,000 characters', { runId: 'a'.repeat(1000) }],
  ])('with a good signature over %s', (_what, change) => {
    let token: string;
    try {
      token = createCallbackToken({ ...CLAIMS, ...change }, onlyNew);
    } catch {
      return; // It may also refuse to sign them.
    }
    expect(read(token)).toBeUndefined();
  });
});

describe('the keys', () => {
  const short = randomBytes(31).toString('base64');
  const text = 'marker-7f3a, which is long enough but is not base64!';

  it.each<[string, string, () => unknown]>([
    ['a short one', short, () => readCallbackKeys(short)],
    ['one that is not base64', text, () => readCallbackKeys(text)],
    ['a short previous one', short, () => readCallbackKeys(NEW_KEY, short)],
    ['a previous one that is not base64', text, () => readCallbackKeys(NEW_KEY, text)],
  ])('refuses %s, and shows nothing of it', (_what, key, run) => {
    let thrown: unknown;
    try {
      run();
    } catch (error: unknown) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(inspect(thrown)).not.toContain(key);
  });
});
