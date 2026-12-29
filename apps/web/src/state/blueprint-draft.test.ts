/**
 * The draft of a blueprint during the trip to Visma Connect (061 task 4.3, design D6): in
 * `sessionStorage`, for its person, organization and blueprint, and for 15 minutes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearBlueprintDraft, keepBlueprintDraft, readBlueprintDraft } from './blueprint-draft.js';
import { resetSessionStores } from './session-stores.js';

const KEY = 'tayzu.blueprintDraft';
const OWNER = { organization: 'org_1', person: 'u_1', blueprint: 'service' };
const DRAFT = { ...OWNER, version: 3, text: '{"title":{"en":"Services"}}' };
const NOW = new Date('2026-12-29T10:00:00.000Z').getTime();
const MINUTE = 60_000;

const stored = (): string | null => window.sessionStorage.getItem(KEY);

beforeEach(() => {
  window.sessionStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the draft of a blueprint', () => {
  it('is kept with whose it is, and stays until it is cleared', () => {
    expect(keepBlueprintDraft(DRAFT)).toBe(true);
    const kept = JSON.parse(stored() ?? '') as Record<string, unknown>;
    expect(kept).toMatchObject(DRAFT);
    expect(Object.keys(kept).toSorted()).toEqual([...Object.keys(DRAFT), 'at'].toSorted());

    // React can read it more than once before it is on the page.
    expect(readBlueprintDraft(OWNER)).toEqual({ version: 3, text: DRAFT.text });
    expect(readBlueprintDraft(OWNER)).toEqual({ version: 3, text: DRAFT.text });
    clearBlueprintDraft();
    expect(stored()).toBeNull();
    expect(readBlueprintDraft(OWNER)).toBeUndefined();
  });

  it.each([
    ['person', { ...OWNER, person: 'u_2' }],
    ['organization', { ...OWNER, organization: 'org_2' }],
    ['blueprint', { ...OWNER, blueprint: 'library' }],
  ])('of another %s is not given', (_name, reader) => {
    keepBlueprintDraft(DRAFT);
    expect(readBlueprintDraft(reader)).toBeUndefined();
  });

  it('is given for 15 minutes', () => {
    keepBlueprintDraft(DRAFT);
    vi.setSystemTime(NOW + 15 * MINUTE - 1000);
    expect(readBlueprintDraft(OWNER)).toBeDefined();

    vi.setSystemTime(NOW);
    keepBlueprintDraft(DRAFT);
    vi.setSystemTime(NOW + 15 * MINUTE + 1000);
    expect(readBlueprintDraft(OWNER)).toBeUndefined();
  });

  it('is kept up to 256 KiB, in bytes', () => {
    expect(keepBlueprintDraft({ ...DRAFT, text: 'a'.repeat(250 * 1024) })).toBe(true);
    window.sessionStorage.clear();
    for (const text of ['a'.repeat(256 * 1024 + 1), 'é'.repeat(128 * 1024 + 1)]) {
      expect(keepBlueprintDraft({ ...DRAFT, text })).toBe(false);
      expect(stored()).toBeNull();
    }
  });

  it.each(['{', 'null', '[]', '{"text":1}'])('is not given when it is %s', (text) => {
    window.sessionStorage.setItem(KEY, text);
    expect(readBlueprintDraft(OWNER)).toBeUndefined();
  });

  it('is not kept in a storage that throws', () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('disabled', 'SecurityError');
    });
    expect(keepBlueprintDraft(DRAFT)).toBe(false);
    expect(readBlueprintDraft(OWNER)).toBeUndefined();
    expect(clearBlueprintDraft).not.toThrow();
  });

  it('ends with the session', () => {
    keepBlueprintDraft(DRAFT);
    resetSessionStores();
    expect(stored()).toBeNull();
  });
});
