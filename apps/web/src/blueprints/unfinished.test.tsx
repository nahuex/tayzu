/**
 * What the form does with a definition that is not finished (061 design D2 and D4): a JSON that can
 * be read never takes the page away, and a condition that cannot be used is never lost in silence.
 */
import { screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubBrowser } from '../__fixtures__/catalog-app.js';
import { button, main } from '../__fixtures__/integrations-ui.js';

import {
  blueprint,
  definitionField,
  edit,
  fill,
  openEditor,
  panel,
  property,
  relation,
  schemaOf,
  shown,
  tab,
  type Json,
} from './__fixtures__/blueprints-app.js';

const aggregation = (title: string): Json => ({
  title: { en: title },
  target: 'service',
  calculationSpec: { calculationBy: 'entities', func: 'count' },
});

const SERVICE = blueprint('service', 'Service', {
  ...schemaOf({ tier: property('Tier') }),
  relations: { parent: relation('Parent', 'service') },
  aggregationProperties: { total: aggregation('Total'), other: aggregation('Other') },
});

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('A JSON that can be read, with a part that is not good', () => {
  it.each<[string, Json, 'properties' | 'computed', string]>([
    [
      'a value that is an object',
      schemaOf({ tier: property('Tier', { enum: [{}] }) }),
      'properties',
      'Tier',
    ],
    [
      'a list without its items',
      schemaOf({ tags: property('Tags', { type: 'array' }) }),
      'computed',
      'Total',
    ],
    [
      'a status property without a title',
      { statusSchema: { properties: { health: { type: 'string' } }, required: [] } },
      'computed',
      'Total',
    ],
  ])('keeps the editor with %s', async (_name, part, at, title) => {
    const { user } = await openEditor([SERVICE]);
    const written = { ...(await shown(user)), ...part };
    fill(definitionField(), JSON.stringify(written));
    await user.click(tab(at));
    await user.click(button(`Edit ${title}`));

    // The page of an error would be there instead.
    expect(await screen.findByRole('button', { name: 'Save' })).toBeVisible();
    expect(await shown(user)).toEqual(written);
  });
});

describe('A condition without its property', () => {
  const ways: [string, (user: UserEvent) => Promise<void>, () => void][] = [
    [
      'closing its panel',
      (user) => user.click(button('Edit Total')),
      () => {
        expect(main().queryByRole('group', { name: 'Total' })).not.toBeInTheDocument();
      },
    ],
    [
      'opening another one',
      (user) => user.click(button('Edit Other')),
      () => {
        expect(main().getByRole('group', { name: 'Other' })).toBeVisible();
      },
    ],
    [
      'going to another tab',
      (user) => user.click(tab('relations')),
      () => {
        expect(tab('relations')).toHaveAttribute('aria-selected', 'true');
      },
    ],
  ];

  it.each(ways)('stops %s, until it is removed', async (_name, leave, expectLeft) => {
    const { user } = await openEditor([SERVICE], 'computed');
    const item = await edit(user, 'Total');
    await user.click(item.getByRole('button', { name: 'Add condition' }));
    await leave(user);

    expect(
      await main().findByText(
        'Something that is written cannot be used. Look at the field in red.',
      ),
    ).toBeVisible();
    expect(panel('Total').getByRole('group', { name: 'Condition 1' })).toBeVisible();

    await user.click(panel('Total').getByRole('button', { name: 'Remove condition 1' }));
    await leave(user);
    await waitFor(expectLeft);
  });
});
