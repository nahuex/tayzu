/**
 * Enum labels (047 task 10.3, design D3; spec "Icons and enum colors are drawn from fixed
 * sets").
 *
 * Spec: "An enum value with a color MUST be shown as a label in that color, with its text
 * always present". D3: `enumColors` is "an object from an enum value, written as a string,
 * to one of ten names". The contrast of the ten colors is in
 * `src/build-check/enum-contrast.test.ts`.
 *
 * Assumed API of `./enum-label.js`:
 *
 * ```ts
 * // `value` is the text shown. With no color, or one the app does not know, plain text.
 * export function EnumLabel(props: {
 *   readonly value: string;
 *   readonly color: string | undefined;
 * }): React.JSX.Element;
 * ```
 *
 * Decisions this test pins:
 *
 * - The label refers to both theme tokens of its color, and of no other color, in its
 *   `class` (or `style`): `enum-<color>-bg` and `enum-<color>-fg`.
 * - A number or integer enum looks its color up by `String(value)` and shows the text of
 *   `formatNumber`, as an uncolored one does.
 * - In an array, each item has the color of its own value. The separator between labels is
 *   left open; the cell still caps the array at 5 items with its "+N" count.
 * - Colors and values are looked up as own properties only.
 * - A long value is truncated in a cell and whole on the Details tab, as any enum value.
 */
import { render, screen, within } from '@testing-library/react';
import { Suspense } from 'react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TooltipProvider } from '@/components/ui/tooltip';

import {
  blueprintFixture,
  createCatalogServer,
  entityFixture,
  renderCatalogApp,
  stubBrowser,
} from '../__fixtures__/catalog-app.js';
import { enumTokensAround, enumTokensIn, labelTokens } from '../__fixtures__/enum-colors.js';
import { createI18n, type Locale } from '../i18n/i18n.js';

import { PropertyValue } from './cells.js';
import type { PropertyDefinition } from './columns.js';
import { EnumLabel } from './enum-label.js';

const COLORS = [
  'blue',
  'teal',
  'green',
  'yellow',
  'orange',
  'red',
  'pink',
  'purple',
  'brown',
  'gray',
] as const;

const TITLE = { en: 'Property' };

const PRIORITY: PropertyDefinition = {
  type: 'string',
  title: TITLE,
  enum: ['high', 'low', 'constructor'],
  enumColors: { high: 'red' },
};

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderLabel(value: string, color: string | undefined): HTMLElement {
  return render(<EnumLabel value={value} color={color} />).container;
}

async function renderValue(
  value: unknown,
  schema: PropertyDefinition,
  options: { full?: boolean; locale?: Locale } = {},
): Promise<HTMLElement> {
  const { full = false, locale = 'en' } = options;
  if (locale === 'es') window.localStorage.setItem('tayzu.locale', 'es');
  const i18n = await createI18n();
  await i18n.loadNamespaces('catalog');
  return render(
    <I18nextProvider i18n={i18n}>
      <TooltipProvider>
        <Suspense fallback={null}>
          <PropertyValue value={value} schema={schema} locale={locale} full={full} />
        </Suspense>
      </TooltipProvider>
    </I18nextProvider>,
  ).container;
}

describe('EnumLabel', () => {
  it.each(COLORS)('shows its text in a %s label', (color) => {
    const container = renderLabel('high', color);
    expect(container.textContent).toBe('high');
    expect(enumTokensAround(screen.getByText('high'))).toEqual(labelTokens(color));
    expect(enumTokensIn(container)).toEqual(labelTokens(color));
  });

  it.each([undefined, 'magenta', '', 'Red', 'constructor', '__proto__', 'toString'])(
    'shows plain text for the color %s',
    (color) => {
      const container = renderLabel('high', color);
      expect(container.textContent).toBe('high');
      expect(enumTokensIn(container)).toEqual([]);
      if (color !== undefined && color !== '') {
        expect(container.querySelector(`[class*="${color}"], [style*="${color}"]`)).toBeNull();
      }
    },
  );

  it('shows the value as text, never as markup', () => {
    const container = renderLabel('<b>high</b>', 'red');
    expect(container.textContent).toBe('<b>high</b>');
    expect(container.querySelector('b')).toBeNull();
  });
});

describe.each([
  ['a table cell', false],
  ['the entity details', true],
])('enum values in %s', (_place, full) => {
  it('shows a string enum value in its color', async () => {
    const container = await renderValue('high', PRIORITY, { full });
    expect(container.textContent).toBe('high');
    expect(enumTokensAround(screen.getByText('high'))).toEqual(labelTokens('red'));
  });

  it.each(['low', 'constructor'])('shows %s, which has no color, as plain text', async (value) => {
    const container = await renderValue(value, PRIORITY, { full });
    expect(container.textContent).toBe(value);
    expect(enumTokensIn(container)).toEqual([]);
  });

  it('shows a value with a color the app does not know as plain text', async () => {
    const schema = { ...PRIORITY, enumColors: { high: 'magenta' } } as unknown;
    const container = await renderValue('high', schema as PropertyDefinition, { full });
    expect(container.textContent).toBe('high');
    expect(enumTokensIn(container)).toEqual([]);
  });

  it.each([
    ['en', 'number', 1234.5, '1,234.5'],
    ['es', 'number', 12345.5, '12.345,5'],
    ['en', 'integer', 2000, '2,000'],
  ] as const)('shows a %s %s enum value in its color', async (locale, type, value, text) => {
    const container = await renderValue(
      value,
      { type, title: TITLE, enum: [value, 7], enumColors: { [String(value)]: 'green' } },
      { full, locale },
    );
    expect(container.textContent).toBe(text);
    expect(enumTokensAround(screen.getByText(text))).toEqual(labelTokens('green'));
  });

  it('shows each item of an array in the color of its value', async () => {
    const container = await renderValue(
      ['pci', 'internal', 'gdpr'],
      {
        type: 'array',
        title: TITLE,
        items: {
          type: 'string',
          enum: ['pci', 'gdpr', 'internal'],
          enumColors: { pci: 'purple', gdpr: 'blue' },
        },
      },
      { full },
    );
    expect(enumTokensAround(screen.getByText('pci'))).toEqual(labelTokens('purple'));
    expect(enumTokensAround(screen.getByText('gdpr'))).toEqual(labelTokens('blue'));
    expect(container.textContent).toMatch(/pci.*internal.*gdpr/);
    // Only the two colored items have a label.
    expect(enumTokensIn(container)).toEqual([...labelTokens('purple'), ...labelTokens('blue')]);
  });

  it('shows the items of an integer array in their colors', async () => {
    await renderValue(
      [1, 2],
      {
        type: 'array',
        title: TITLE,
        items: { type: 'integer', enum: [1, 2], enumColors: { '1': 'teal', '2': 'brown' } },
      },
      { full },
    );
    expect(enumTokensAround(screen.getByText('1'))).toEqual(labelTokens('teal'));
    expect(enumTokensAround(screen.getByText('2'))).toEqual(labelTokens('brown'));
  });
});

describe('limits of a cell', () => {
  it('caps an array of labels at 5 items with its count', async () => {
    const values = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6', 'g7'];
    const container = await renderValue(values, {
      type: 'array',
      title: TITLE,
      items: {
        type: 'string',
        enum: values,
        enumColors: Object.fromEntries(values.map((value) => [value, 'gray' as const])),
      },
    });
    expect(enumTokensAround(screen.getByText('e5'))).toEqual(labelTokens('gray'));
    expect(screen.getByText('+2')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/f6|g7/);
  });

  it('truncates a long value inside its label, and the details show it whole', async () => {
    const long = 'abcdefghij'.repeat(12);
    const schema: PropertyDefinition = {
      type: 'string',
      title: TITLE,
      enum: [long],
      enumColors: { [long]: 'orange' },
    };
    await renderValue(long, schema);
    expect(enumTokensAround(screen.getByText(`${long.slice(0, 100)}…`))).toEqual(
      labelTokens('orange'),
    );
    await renderValue(long, schema, { full: true });
    expect(enumTokensAround(screen.getByText(long))).toEqual(labelTokens('orange'));
  });
});

describe('A colored enum value', () => {
  // GIVEN a property with `enumColors` `{ "high": "red" }`
  const CATALOG = {
    blueprints: [
      blueprintFixture('service', 'Service', {
        properties: { priority: { ...PRIORITY, title: { en: 'Priority' } } },
        statusProperties: {
          health: {
            type: 'string',
            title: { en: 'Health' },
            enum: ['degraded'],
            enumColors: { degraded: 'orange' },
          },
        },
      }),
    ],
    entities: [
      entityFixture('service', 'api', 'Payments API', {
        properties: { priority: 'high' },
        statusProperties: { health: 'degraded' },
      }),
      entityFixture('service', 'worker', 'Worker', { properties: { priority: 'low' } }),
    ],
  };

  it('is a red label with its text in the table', async () => {
    await renderCatalogApp('/catalog/service', createCatalogServer(CATALOG));
    const cell = await screen.findByRole('cell', { name: 'high' });
    expect(enumTokensAround(within(cell).getByText('high'))).toEqual(labelTokens('red'));
    expect(enumTokensIn(screen.getByRole('cell', { name: 'low' }))).toEqual([]);
  });

  it('is a red label with its text on the entity page, also for the status', async () => {
    await renderCatalogApp('/catalog/service/api', createCatalogServer(CATALOG));
    const spec = await screen.findByRole('region', { name: 'Spec' });
    expect(enumTokensAround(within(spec).getByText('high'))).toEqual(labelTokens('red'));
    const status = screen.getByRole('region', { name: 'Status' });
    expect(enumTokensAround(within(status).getByText('degraded'))).toEqual(labelTokens('orange'));
  });
});
