/**
 * Unit tests for task 7.1 of 004-integrations-sdk-core (design D2): the `state` "is signed with a key
 * derived from the session secret, lasts 10 minutes, and names the tenant, the person and the
 * session". What it looks like is open, but it goes in an address.
 */
import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { deriveStateKey, signState, verifyState } from './state.js';

const secret = randomBytes(32).toString('hex');
const key = deriveStateKey(secret);

const OWNER = { tenantId: 'tenant-1', personId: 'person-1', sessionId: 'session-1' };
const NOW = new Date('2026-12-23T10:00:00Z');
const later = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1000);

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** `state` with another character at `index`. Half the alphabet away, so its bits do change. */
function altered(state: string, index: number): string {
  const at = ALPHABET.indexOf(state.charAt(index));
  const other = at === -1 ? 'A' : ALPHABET.charAt((at + 32) % 64);
  return `${state.slice(0, index)}${other}${state.slice(index + 1)}`;
}

describe('the state of a connection (task 7.1)', () => {
  it('is accepted from its owner for 10 minutes, and fits in an address', () => {
    const state = signState(key, OWNER, NOW);
    expect(state).toMatch(/^[A-Za-z0-9_.~-]+$/);
    expect(verifyState(key, state, OWNER, NOW)).toBe(true);
    expect(verifyState(key, state, OWNER, later(599))).toBe(true);
    expect(verifyState(key, state, OWNER, later(601))).toBe(false);
  });

  it('is new each time', () => {
    expect(signState(key, OWNER, NOW)).not.toBe(signState(key, OWNER, NOW));
  });

  it.each([
    ['another organization', { tenantId: 'tenant-2' }],
    ['another person', { personId: 'person-2' }],
    ['another session', { sessionId: 'session-2' }],
    ['the same text divided in another way', { tenantId: 'tenant-1p', personId: 'erson-1' }],
  ])('is refused from %s', (_name, other) => {
    const state = signState(key, OWNER, NOW);
    expect(verifyState(key, state, { ...OWNER, ...other }, NOW)).toBe(false);
  });

  it('is refused with any character altered', () => {
    const state = signState(key, OWNER, NOW);
    for (let index = 0; index < state.length; index += 1) {
      expect(verifyState(key, altered(state, index), OWNER, NOW), `at ${String(index)}`).toBe(
        false,
      );
    }
  });

  it('is refused, and never fails, when it is not a state', () => {
    const state = signState(key, OWNER, NOW);
    const wrong = [
      '',
      '.',
      '..',
      'null',
      'e30',
      state.slice(0, -1),
      `${state}A`,
      `${state}.A`,
      'é',
    ];
    for (const value of [...wrong, 'A'.repeat(100_000)]) {
      expect(verifyState(key, value, OWNER, NOW)).toBe(false);
    }
  });

  it('needs the key of the same secret, which is not the secret itself', () => {
    const state = signState(deriveStateKey(secret), OWNER, NOW);
    expect(verifyState(key, state, OWNER, NOW)).toBe(true);
    const other = deriveStateKey(randomBytes(32).toString('hex'));
    expect(verifyState(other, state, OWNER, NOW)).toBe(false);
    for (const raw of [Buffer.from(secret), Buffer.from(secret, 'hex')]) {
      expect(verifyState(key, signState(raw, OWNER, NOW), OWNER, NOW)).toBe(false);
    }
  });
});
