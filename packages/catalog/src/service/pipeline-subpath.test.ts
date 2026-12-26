/**
 * Unit test for task 2.6 of 004-integrations-sdk-core (design D9): the pipeline "is exported as
 * `@tayzu/catalog/pipeline` [...]. There is no second pipeline."
 */
import { defineCatalogOperation as exported } from '@tayzu/catalog/pipeline';
import { expect, it } from 'vitest';

import { defineCatalogOperation } from './pipeline.js';

it('@tayzu/catalog/pipeline gives the one defineCatalogOperation', () => {
  expect(exported).toBeTypeOf('function');
  expect(exported).toBe(defineCatalogOperation);
});
