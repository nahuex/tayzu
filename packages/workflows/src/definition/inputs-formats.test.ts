/** Task 2.1 of openspec/changes/060-catalog-timer-and-page-properties: what the input of a form does not have. */
import { describe, it } from 'vitest';

import { expectInvalid, type Json } from './__fixtures__/definition.js';
import { readUserInputs } from './inputs.js';

describe('an input of a form', () => {
  it.each<[string, Json, string]>([
    ['a timer', { type: 'string', format: 'timer' }, 'format'],
    ['a link with a text', { type: 'object', format: 'labeled-url' }, 'format'],
    ['a page', { type: 'string', format: 'url', spec: 'embedded-url' }, 'spec'],
    ['an API in a yaml', { type: 'string', format: 'yaml', spec: 'open-api' }, 'spec'],
    ['an API in an object', { type: 'object', spec: 'async-api' }, 'spec'],
  ])('refuses %s', (_, input, keyword) => {
    expectInvalid(
      () => readUserInputs({ properties: { x: input } }, '/userInputs'),
      `/userInputs/properties/x/${keyword}`,
    );
  });
});
