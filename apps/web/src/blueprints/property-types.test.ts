/** The types of a property that the form names (060 task 4.7, design D1, D4 and D7). */
import { describe, expect, it } from 'vitest';

import { setType, typeOf } from './property-types.js';

const NEW_TYPES = [
  ['timer', { type: 'string', format: 'timer' }],
  ['proto', { type: 'string', format: 'proto' }],
  ['labeledUrl', { type: 'object', format: 'labeled-url' }],
  ['embeddedPage', { type: 'string', format: 'url', spec: 'embedded-url' }],
  ['openApi', { type: 'string', format: 'yaml', spec: 'open-api' }],
  ['asyncApi', { type: 'string', format: 'yaml', spec: 'async-api' }],
] as const;

describe('the types of 060', () => {
  it.each(NEW_TYPES)('"%s" is written and read', (type, written) => {
    const title = { en: 'Title' };
    const changed = setType({ type: 'string', title, default: 'a' }, type);

    expect(changed).toEqual({ ...written, title });
    expect(typeOf(changed)).toBe(type);
  });

  it('are other ones without `spec`, which goes with its type', () => {
    expect(typeOf({ type: 'string', format: 'url' })).toBe('url');
    expect(typeOf({ type: 'string', format: 'yaml' })).toBe('yaml');
    expect(setType({ type: 'string', format: 'url', spec: 'embedded-url' }, 'url')).toEqual({
      type: 'string',
      format: 'url',
    });
  });

  it.each([
    { type: 'object', spec: 'open-api' },
    { type: 'object', spec: 'async-api' },
    { type: 'string', format: 'url', spec: 'open-api' },
    { type: 'string', format: 'yaml', spec: 'later' },
  ])('leaves %o for the JSON', (schema) => {
    expect(typeOf(schema)).toBeUndefined();
  });
});
