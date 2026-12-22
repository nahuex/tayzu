/**
 * What the layout, the saved view and the appearance share (047 design D4): a document that is
 * nested too deeply is refused as invalid. It must not exhaust the stack, which would be answered
 * as an internal error.
 */
import { describe, expect, it } from 'vitest';

import { parseAppearance } from './appearance.js';
import { CatalogError } from './errors.js';
import { parseLayout } from './layout.js';
import { parseSavedViewConfig } from './saved-view.js';

const DEPTH = 100_000;

describe.each([
  ['a layout', parseLayout],
  ['the config of a saved view', parseSavedViewConfig],
  ['an appearance', parseAppearance],
])('%s', (_name, parse) => {
  it('is refused when it is nested too deeply', () => {
    const nested: unknown = JSON.parse('['.repeat(DEPTH) + ']'.repeat(DEPTH));

    expect(() => parse({ table: nested })).toThrow(CatalogError);
  });
});
