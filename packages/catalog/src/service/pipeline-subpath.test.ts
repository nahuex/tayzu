/**
 * Unit test for task 2.6 of 004-integrations-sdk-core (design D9): the pipeline "is exported as
 * `@tayzu/catalog/pipeline` [...]. There is no second pipeline."
 */
import * as subpath from '@tayzu/catalog/pipeline';
import { expect, it } from 'vitest';

import { defineCatalogOperation } from './pipeline.js';
import { createRuleDeadlines } from './rule-deadlines.js';
import { createRuleNotices } from './rule-notices.js';

it('@tayzu/catalog/pipeline gives the one defineCatalogOperation', () => {
  expect(subpath.defineCatalogOperation).toBeTypeOf('function');
  expect(subpath.defineCatalogOperation).toBe(defineCatalogOperation);
});

it('it gives the turns of the deadlines of the rules (057 task 3.1)', () => {
  expect(subpath).toMatchObject({ createRuleDeadlines, createRuleNotices });
});
