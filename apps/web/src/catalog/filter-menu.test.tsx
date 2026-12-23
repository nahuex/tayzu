/**
 * The filter editor (005 tasks 9.3 to 9.5, design D1, D2, D4 and D7; spec "The catalog table
 * can be filtered").
 *
 * Assumed API of `./filter-menu.js`:
 *
 * ```tsx
 * export function FilterMenu(props: {
 *   readonly open: boolean;
 *   readonly onOpenChange: (open: boolean) => void;
 *   readonly triggerRef: RefObject<HTMLButtonElement | null>;
 *   readonly blueprint: BlueprintDefinition;   // as `blueprints.get` returns it
 *   readonly filter: unknown;                  // as written; undefined for none
 *   readonly onApply: (filter: Filter | undefined) => void;
 * }): React.JSX.Element;
 * ```
 *
 * Decisions this test pins:
 *
 * - The panel is a `dialog` named "Filter". Each top-level rule is a `group` named
 *   "Condition n", in the order of the filter, with a button "Remove condition n".
 * - "Property", "Operator", "Period" and a value picked from a few are native `<select>`s. The
 *   properties are in four `<optgroup>`s. The operator always has a value, so it has no
 *   placeholder; which one is first chosen is left open.
 * - "One of" and "contains any of" take one value per line, because a value can hold a comma.
 *   Blank lines are ignored. With an enum, or true and false, they are checkboxes in a `group`
 *   named "Value".
 * - "Me" and "My teams" are a checkbox in the condition, in place of a typed identifier.
 * - The number on the button is that of the applied filter, not of the draft.
 * - A condition nobody touched is written back exactly as it was.
 * - Apply closes the panel when it is accepted. With no condition left it applies `undefined`,
 *   because the language refuses an empty group. Whether "Clear" closes is left open.
 * - A filter that is not even a group shows no condition, and "Clear" removes it.
 */
import {
  parseFilter,
  resolveFilter,
  type Filter,
  type ResolvedGroup,
  type ResolvedRule,
} from '@tayzu/catalog/filter';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Suspense, useRef, useState, type ComponentProps } from 'react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TooltipProvider } from '@/components/ui/tooltip';

import { blueprintFixture, stubBrowser } from '../__fixtures__/catalog-app.js';
import { enumTokensAround, labelTokens } from '../__fixtures__/enum-colors.js';
import { createI18n, type Locale } from '../i18n/i18n.js';

import { FilterMenu } from './filter-menu.js';

type Blueprint = ComponentProps<typeof FilterMenu>['blueprint'];
type User = ReturnType<typeof userEvent.setup>;

/** The English texts, by key of the `catalog` namespace. */
const TEXT = {
  'table.filter.open': 'Filter',
  'table.filter.openWithCount': 'Filter ({{count}})',
  'table.filter.match.label': 'Match',
  'table.filter.match.and': 'All of these conditions',
  'table.filter.match.or': 'Any of these conditions',
  'table.filter.condition': 'Condition {{number}}',
  'table.filter.add': 'Add condition',
  'table.filter.remove': 'Remove condition {{number}}',
  'table.filter.apply': 'Apply',
  'table.filter.clear': 'Clear',
  'table.filter.property': 'Property',
  'table.filter.operator.label': 'Operator',
  'table.filter.group.spec': 'Properties',
  'table.filter.group.status': 'Status',
  'table.filter.group.relations': 'Relations',
  'table.filter.group.meta': 'Entity',
  'table.filter.meta.identifier': 'Identifier',
  'table.filter.meta.title': 'Title',
  'table.filter.meta.createdAt': 'Created',
  'table.filter.meta.updatedAt': 'Updated',
  'table.filter.meta.createdBy': 'Created by',
  'table.filter.meta.updatedBy': 'Updated by',
  'table.filter.meta.team': 'Team',
  'table.filter.operator.is': 'is',
  'table.filter.operator.isNot': 'is not',
  'table.filter.operator.in': 'is one of',
  'table.filter.operator.notIn': 'is not one of',
  'table.filter.operator.contains': 'contains',
  'table.filter.operator.doesNotContain': 'does not contain',
  'table.filter.operator.beginsWith': 'starts with',
  'table.filter.operator.doesNotBeginWith': 'does not start with',
  'table.filter.operator.endsWith': 'ends with',
  'table.filter.operator.doesNotEndWith': 'does not end with',
  'table.filter.operator.containsAny': 'contains any of',
  'table.filter.operator.greater': 'is greater than',
  'table.filter.operator.greaterOrEqual': 'is greater than or equal to',
  'table.filter.operator.less': 'is less than',
  'table.filter.operator.lessOrEqual': 'is less than or equal to',
  'table.filter.operator.after': 'is after',
  'table.filter.operator.atOrAfter': 'is at or after',
  'table.filter.operator.before': 'is before',
  'table.filter.operator.atOrBefore': 'is at or before',
  'table.filter.operator.between': 'is within',
  'table.filter.operator.notBetween': 'is not within',
  'table.filter.operator.isEmpty': 'is empty',
  'table.filter.operator.isNotEmpty': 'is not empty',
  'table.filter.value': 'Value',
  'table.filter.values': 'Values, one per line',
  'table.filter.me': 'Me',
  'table.filter.myTeams': 'My teams',
  'table.filter.period': 'Period',
  'table.filter.from': 'From',
  'table.filter.to': 'To',
  'table.filter.preset.yesterday': 'Yesterday',
  'table.filter.preset.today': 'Today',
  'table.filter.preset.tomorrow': 'Tomorrow',
  'table.filter.preset.lastDay': 'The past 24 hours',
  'table.filter.preset.lastWeek': 'The past 7 days',
  'table.filter.preset.last2Weeks': 'The past 14 days',
  'table.filter.preset.lastMonth': 'The past month',
  'table.filter.preset.last3Months': 'The past 3 months',
  'table.filter.preset.last6Months': 'The past 6 months',
  'table.filter.preset.last12Months': 'The past 12 months',
  'table.filter.preset.last2Years': 'The past 2 years',
  'table.filter.preset.last3Years': 'The past 3 years',
  'table.filter.preset.nextDay': 'The next 24 hours',
  'table.filter.preset.nextWeek': 'The next 7 days',
  'table.filter.preset.next2Weeks': 'The next 14 days',
  'table.filter.preset.nextMonth': 'The next month',
  'table.filter.preset.next3Months': 'The next 3 months',
  'table.filter.preset.next6Months': 'The next 6 months',
  'table.filter.preset.next12Months': 'The next 12 months',
  'table.filter.preset.custom': 'Custom range',
  'table.filter.advanced': 'Advanced condition',
  'table.filter.problem.missing': '"{{name}}" no longer exists.',
  'table.filter.problem.invalid': 'The condition on "{{name}}" is not valid.',
  'table.filter.error.property': 'Choose a property.',
  'table.filter.error.choice': 'Choose a value.',
  'table.filter.error.text': 'Enter a value.',
  'table.filter.error.number': 'Enter a number.',
  'table.filter.error.numbers': 'Enter one number per line.',
  'table.filter.error.date': 'Enter a date and time.',
  'table.filter.error.range': 'The end must not be before the start.',
} as const;

const PRESETS = Object.entries(TEXT).flatMap(([key, text]) => {
  const name = /^table\.filter\.preset\.(.+)$/.exec(key)?.[1];
  return name === undefined || name === 'custom' ? [] : [[name, text] as const];
});

const LOCALES: Record<string, unknown> = import.meta.glob('../i18n/locales/*/catalog.json', {
  eager: true,
  import: 'default',
});

function localeText(locale: string, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      LOCALES[`../i18n/locales/${locale}/catalog.json`],
    );
}

const relation = (title: string, target: string) => ({
  title: { en: title },
  target,
  required: false,
  many: false,
});
const list = (title: string, items: object) => ({ type: 'array', title: { en: title }, items });

const BLUEPRINT = {
  ...blueprintFixture('service', 'Service', {
    properties: {
      tier: {
        type: 'string',
        title: { en: 'Tier', es: 'Nivel' },
        enum: ['critical', 'high', 'low'],
        enumColors: { critical: 'red' },
      },
      summary: { type: 'string', title: { en: 'Summary' } },
      replicas: { type: 'integer', title: { en: 'Replicas' } },
      level: { type: 'integer', title: { en: 'Level' }, enum: [1, 2] },
      public: { type: 'boolean', title: { en: 'Public' } },
      reviewedAt: { type: 'string', format: 'date-time', title: { en: 'Reviewed' } },
      tags: list('Tags', { type: 'string' }),
      zones: list('Zones', { type: 'string', enum: ['north', 'south'] }),
      ports: list('Ports', { type: 'integer' }),
      checks: list('Checks', { type: 'boolean' }),
      config: { type: 'object', title: { en: 'Config' } },
    },
    statusProperties: {
      tier: { type: 'string', title: { en: 'Tier' } },
      ready: { type: 'boolean', title: { en: 'Ready' } },
    },
  }),
  relations: {
    system: relation('System', 'system'),
    owner: relation('Owner', '_user'),
    squad: relation('Squad', '_team'),
  },
} as unknown as Blueprint;

const ME = { context: 'user', property: '$identifier' };
const MY_TEAMS = { context: 'userTeams', property: '$identifier' };
const TIER = { property: 'tier', operator: 'in', value: ['critical'] };
const REPLICAS = { property: 'replicas', operator: '>', value: 2 };
const NOW = new Date('2026-12-15T12:00:00Z');
/** Three hours behind UTC all year. */
const TIME_ZONE = 'America/Argentina/Buenos_Aires';

const and = (...rules: unknown[]) => ({ combinator: 'and', rules });
const or = (...rules: unknown[]) => ({ combinator: 'or', rules });

const processEnv = (
  globalThis as unknown as { process: { env: Record<string, string | undefined> } }
).process.env;
let originalTimeZone: string | undefined;

beforeEach(() => {
  originalTimeZone = processEnv['TZ'];
  processEnv['TZ'] = TIME_ZONE;
  stubBrowser();
});

afterEach(() => {
  if (originalTimeZone === undefined) delete processEnv['TZ'];
  else processEnv['TZ'] = originalTimeZone;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The part of the page that holds the menu: whether it is open, and the applied filter. */
function Host(props: {
  readonly initial: unknown;
  readonly onApply: (filter: Filter | undefined) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState(props.initial);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <FilterMenu
        open={open}
        onOpenChange={setOpen}
        triggerRef={triggerRef}
        blueprint={BLUEPRINT}
        filter={filter}
        onApply={(next) => {
          props.onApply(next);
          setFilter(next);
        }}
      />
      <button
        type="button"
        onClick={() => {
          setFilter((current: unknown) => structuredClone(current));
        }}
      >
        Refresh
      </button>
      <button type="button" onClick={() => triggerRef.current?.focus()}>
        Focus the menu
      </button>
    </>
  );
}

async function renderMenu(filter?: unknown, locale: Locale = 'en') {
  if (locale === 'es') window.localStorage.setItem('tayzu.locale', 'es');
  const i18n = await createI18n();
  await i18n.loadNamespaces('catalog');
  const onApply = vi.fn<(filter: Filter | undefined) => void>();
  render(
    <I18nextProvider i18n={i18n}>
      <TooltipProvider>
        <Suspense fallback={null}>
          <Host initial={filter} onApply={onApply} />
        </Suspense>
      </TooltipProvider>
    </I18nextProvider>,
  );
  return { user: userEvent.setup(), onApply };
}

const trigger = () => screen.getByRole('button', { name: /^Filter/ });
const panel = () => screen.getByRole('dialog', { name: 'Filter' });
const button = (name: string) => within(panel()).getByRole('button', { name });
const condition = (number: number) =>
  within(panel()).getByRole('group', { name: `Condition ${String(number)}` });
const conditions = () => within(panel()).queryAllByRole('group', { name: /^Condition \d+$/ });
const control = (role: string, name: string, number = 1) =>
  within(condition(number)).getByRole(role, { name });
const field = (label: string) => within(condition(1)).getByLabelText<HTMLInputElement>(label);
const optionTexts = (root: HTMLElement) =>
  within(root)
    .getAllByRole('option')
    .map((option) => option.textContent);

async function openMenu(filter?: unknown) {
  const menu = await renderMenu(filter);
  await menu.user.click(trigger());
  await screen.findByRole('dialog', { name: 'Filter' });
  return menu;
}

/** A property is named by its group and its text, because two groups can have the same one. */
async function chooseProperty(user: User, path: string, number = 1): Promise<void> {
  const [group = '', name = ''] = path.split('/');
  const select = control('combobox', 'Property', number);
  const option = within(within(select).getByRole('group', { name: group })).getByRole('option', {
    name,
  });
  await user.selectOptions(select, option);
}

async function chooseOperator(user: User, operator: string, number = 1): Promise<void> {
  await user.selectOptions(control('combobox', 'Operator', number), operator);
}

/** An open panel with one new condition on `path`. */
async function startCondition(path: string, operator: string) {
  const menu = await openMenu();
  await menu.user.click(button('Add condition'));
  await chooseProperty(menu.user, path);
  await chooseOperator(menu.user, operator);
  return menu;
}

/** What the catalog reads in `filter`. Throws when it would refuse it. */
function resolved(filter: unknown): ResolvedGroup {
  return resolveFilter(parseFilter(filter), {
    blueprint: BLUEPRINT,
    blueprints: () => undefined,
    now: NOW,
    timeZone: TIME_ZONE,
  });
}

type Applied = Awaited<ReturnType<typeof renderMenu>>;

/** Applies, and returns what was given, once. */
async function apply({ user, onApply }: Applied): Promise<Filter | undefined> {
  await user.click(button('Apply'));
  expect(onApply).toHaveBeenCalledTimes(1);
  return onApply.mock.calls[0]?.[0];
}

/** Applies one new condition, which the catalog must accept. */
async function applyRule(menu: Applied): Promise<{ written: unknown; read: ResolvedRule }> {
  const filter = await apply(menu);
  const [read] = resolved(filter).rules;
  if (filter === undefined || read === undefined) throw new Error('no condition was applied');
  expect(filter.combinator).toBe('and');
  expect(filter.rules).toHaveLength(1);
  return { written: filter.rules[0], read };
}

describe('the texts of the filter editor', () => {
  it.each(Object.entries(TEXT))('has %s in both languages', (key, english) => {
    expect(localeText('en', key)).toBe(english);
    const spanish = localeText('es', key);
    expect(spanish).toEqual(expect.stringMatching(/\S/));
    expect(spanish).not.toBe(english);
  });

  it('is in Spanish for a user who reads Spanish', async () => {
    const { user } = await renderMenu(and(TIER, REPLICAS), 'es');
    await user.click(screen.getByRole('button', { name: 'Filtrar (2)' }));

    const dialog = await screen.findByRole('dialog', { name: 'Filtrar' });
    const first = within(dialog).getByRole('group', { name: 'Condición 1' });
    expect(within(first).getByRole('combobox', { name: 'Propiedad' })).toHaveDisplayValue('Nivel');
    expect(within(first).getByRole('combobox', { name: 'Operador' })).toHaveDisplayValue(
      'es uno de',
    );
    for (const name of ['Agregar condición', 'Quitar condición 1', 'Aplicar', 'Limpiar']) {
      expect(within(dialog).getByRole('button', { name })).toBeVisible();
    }
  });
});

describe('the button and the panel (9.3)', () => {
  it.each([
    ['no filter', undefined, 'Filter'],
    ['two conditions', and(TIER, REPLICAS), 'Filter (2)'],
    ['a nested group, which counts as one', and(TIER, or(REPLICAS, TIER)), 'Filter (2)'],
    ['a filter that is not a group', 'nonsense', 'Filter'],
  ])('says how many conditions there are, with %s', async (_case, filter, name) => {
    await renderMenu(filter);
    expect(trigger()).toHaveAccessibleName(name);
    const count = /\d+/.exec(name)?.[0];
    if (count === undefined) expect(trigger()).not.toHaveTextContent(/\d/);
    else expect(trigger()).toHaveTextContent(count);
  });

  it('gives the button to its owner through the ref', async () => {
    const { user } = await renderMenu();
    await user.click(screen.getByRole('button', { name: 'Focus the menu' }));
    expect(trigger()).toHaveFocus();
  });

  it('works with the keyboard alone, and Escape returns the focus', async () => {
    const { user, onApply } = await renderMenu();
    async function tabTo(find: () => HTMLElement): Promise<void> {
      for (let presses = 0; presses < 40 && document.activeElement !== find(); presses += 1) {
        await user.tab();
      }
      expect(find()).toHaveFocus();
    }
    /** What the arrow keys do in a browser; jsdom does not move a select by itself. */
    async function pick(name: string, text: string): Promise<void> {
      const select = () => control('combobox', name);
      await tabTo(select);
      const option = within(select()).getAllByRole<HTMLOptionElement>('option', { name: text })[0];
      fireEvent.change(select(), { target: { value: option?.value } });
    }

    await tabTo(trigger);
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog', { name: 'Filter' });
    await tabTo(() => button('Add condition'));
    await user.keyboard('{Enter}');
    await pick('Property', 'Tier');
    await pick('Operator', 'is one of');
    await tabTo(() => control('checkbox', 'critical'));
    await user.keyboard(' ');
    await tabTo(() => button('Apply'));
    await user.keyboard('{Enter}');
    expect(onApply.mock.calls).toEqual([[and(TIER)]]);

    trigger().focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog', { name: 'Filter' });
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(trigger()).toHaveFocus();
  });
});

describe('the draft (9.3)', () => {
  it('reaches nobody before Apply, and is forgotten when the panel closes', async () => {
    const { user, onApply } = await openMenu(and(TIER));
    await user.click(control('checkbox', 'high'));
    await user.click(button('Add condition'));
    expect(conditions()).toHaveLength(2);
    expect(onApply).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(trigger()).toHaveAccessibleName('Filter (1)');
    await user.click(trigger());

    expect(conditions()).toHaveLength(1);
    expect(control('checkbox', 'critical')).toBeChecked();
    expect(control('checkbox', 'high')).not.toBeChecked();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('survives a new copy of the same filter', async () => {
    const { user } = await openMenu(and(TIER));
    await user.click(control('checkbox', 'high'));
    fireEvent.click(screen.getByText('Refresh'));
    expect(control('checkbox', 'high')).toBeChecked();
  });

  it('closes the panel when it is applied', async () => {
    const menu = await openMenu(and(TIER));
    await menu.user.click(control('checkbox', 'high'));
    expect(await apply(menu)).toEqual(and({ ...TIER, value: ['critical', 'high'] }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it.each([
    ['a filter', and(TIER, REPLICAS)],
    ['a filter that is not a group', 'nonsense'],
  ])('Clear applies no filter, with %s', async (_case, filter) => {
    const { user, onApply } = await openMenu(filter);
    await user.click(button('Clear'));
    expect(onApply.mock.calls).toEqual([[undefined]]);
    if (screen.queryByRole('dialog') === null) await user.click(trigger());
    expect(conditions()).toEqual([]);
  });

  it('removes one condition, and keeps the focus on a control of the panel', async () => {
    const menu = await openMenu(and(TIER, REPLICAS));
    for (const left of [1, 0]) {
      await menu.user.click(button('Remove condition 1'));
      expect(conditions()).toHaveLength(left);
      expect(panel()).toContainElement(document.activeElement as HTMLElement);
      expect(panel()).not.toHaveFocus();
      if (left === 1) {
        expect(control('combobox', 'Property')).toHaveDisplayValue('Replicas');
      }
    }
    // The language refuses an empty group, so no condition is no filter.
    expect(await apply(menu)).toBeUndefined();
  });

  it('puts the focus on the property of a new condition', async () => {
    const { user } = await openMenu(and(TIER));
    await user.click(button('Add condition'));
    expect(control('combobox', 'Property', 2)).toHaveFocus();
  });

  it('joins the conditions by all or any', async () => {
    const menu = await openMenu(and(TIER, REPLICAS));
    const match = within(panel()).getByRole('combobox', { name: 'Match' });
    expect(optionTexts(match)).toEqual(['All of these conditions', 'Any of these conditions']);
    expect(match).toHaveDisplayValue('All of these conditions');
    await menu.user.selectOptions(match, 'Any of these conditions');
    expect(await apply(menu)).toEqual(or(TIER, REPLICAS));
  });

  it('keeps "any" while there is one condition', async () => {
    const menu = await openMenu(or(TIER, REPLICAS));
    await menu.user.click(button('Remove condition 2'));
    expect(await apply(menu)).toEqual(or(TIER));
  });
});

describe('the property and the operator (9.3)', () => {
  it('offers every property, relation and field of the entity, in groups', async () => {
    const { user } = await openMenu();
    await user.click(button('Add condition'));
    const select = control('combobox', 'Property');
    const groups = within(select)
      .getAllByRole('group')
      .map((group) => [group.getAttribute('label'), optionTexts(group)]);
    expect(groups).toEqual([
      [
        'Properties',
        [
          'Tier',
          'Summary',
          'Replicas',
          'Level',
          'Public',
          'Reviewed',
          'Tags',
          'Zones',
          'Ports',
          'Checks',
          'Config',
        ],
      ],
      ['Status', ['Tier', 'Ready']],
      ['Relations', ['System', 'Owner', 'Squad']],
      ['Entity', ['Identifier', 'Title', 'Created', 'Updated', 'Created by', 'Updated by', 'Team']],
    ]);
  });

  const EXACT = ['is', 'is not', 'is one of', 'is not one of'];
  const EMPTY = ['is empty', 'is not empty'];
  const SEARCH = [
    'contains',
    'does not contain',
    'starts with',
    'does not start with',
    'ends with',
    'does not end with',
  ];
  const DATE = [
    'is',
    'is not',
    'is after',
    'is at or after',
    'is before',
    'is at or before',
    'is within',
    'is not within',
  ];
  const NUMBER = [
    'is',
    'is not',
    'is greater than',
    'is greater than or equal to',
    'is less than',
    'is less than or equal to',
    'is one of',
    'is not one of',
  ];

  it.each([
    ['Properties/Tier', [...EXACT, ...SEARCH, ...EMPTY]],
    ['Properties/Replicas', [...NUMBER, ...EMPTY]],
    ['Properties/Public', ['is', 'is not', ...EMPTY]],
    ['Properties/Reviewed', [...DATE, ...EMPTY]],
    ['Properties/Tags', ['contains', 'does not contain', 'contains any of', ...EMPTY]],
    ['Properties/Config', EMPTY],
    ['Status/Ready', ['is', 'is not', ...EMPTY]],
    ['Relations/System', [...EXACT, ...EMPTY]],
    ['Entity/Identifier', [...EXACT, ...SEARCH]],
    ['Entity/Created', DATE],
    ['Entity/Created by', EXACT],
    ['Entity/Team', [...EXACT, ...EMPTY]],
  ])('offers only the operators of %s', async (path, operators) => {
    const { user } = await openMenu();
    await user.click(button('Add condition'));
    await chooseProperty(user, path);
    expect(optionTexts(control('combobox', 'Operator'))).toEqual(operators);
  });

  it('drops an operator and a value that the new property does not take', async () => {
    const { user, onApply } = await startCondition('Properties/Summary', 'contains');
    await user.type(control('textbox', 'Value'), 'pay');
    await chooseProperty(user, 'Properties/Replicas');
    expect(control('combobox', 'Operator')).not.toHaveDisplayValue('contains');
    await chooseOperator(user, 'is');
    expect(control('spinbutton', 'Value')).toHaveDisplayValue('');
    await user.click(button('Apply'));
    expect(onApply).not.toHaveBeenCalled();
  });

  it('drops "Me" when the new relation does not take it', async () => {
    const { user, onApply } = await startCondition('Relations/Owner', 'is');
    await user.click(control('checkbox', 'Me'));
    await chooseProperty(user, 'Relations/System');
    await chooseOperator(user, 'is');
    expect(control('textbox', 'Value')).toHaveDisplayValue('');
    await user.click(button('Apply'));
    expect(onApply).not.toHaveBeenCalled();
  });
});

describe('the value (9.3)', () => {
  it('Filter by an enum', async () => {
    // GIVEN a blueprint with an enum `tier`
    const menu = await startCondition('Properties/Tier', 'is one of');
    const values = control('group', 'Value');
    expect(within(values).getAllByRole('checkbox')).toHaveLength(3);
    for (const name of ['critical', 'high', 'low']) {
      expect(within(values).getByRole('checkbox', { name })).not.toBeChecked();
    }
    expect(enumTokensAround(within(values).getByText('critical'))).toEqual(labelTokens('red'));

    // WHEN a user adds the condition `tier` is one of `critical`
    await menu.user.click(control('checkbox', 'critical'));

    // THEN that is the filter
    expect((await applyRule(menu)).written).toEqual(TIER);
  });

  it.each([
    ['Properties/Tier', 'is', 'high', { property: 'tier', operator: '=', value: 'high' }],
    ['Properties/Level', 'is not', '2', { property: 'level', operator: '!=', value: 2 }],
    ['Properties/Public', 'is', 'No', { property: 'public', operator: '=', value: false }],
    ['Status/Ready', 'is', 'Yes', { property: 'status:ready', operator: '=', value: true }],
    [
      'Properties/Zones',
      'contains',
      'south',
      { property: 'zones', operator: 'contains', value: 'south' },
    ],
  ])('picks one value: %s %s %s', async (path, operator, value, written) => {
    const menu = await startCondition(path, operator);
    await menu.user.selectOptions(control('combobox', 'Value'), value);
    expect((await applyRule(menu)).written).toEqual(written);
  });

  it.each([
    ['Properties/Level', 'is one of', '2', { property: 'level', operator: 'in', value: [2] }],
    [
      'Properties/Zones',
      'contains any of',
      'north',
      { property: 'zones', operator: 'containsAny', value: ['north'] },
    ],
    [
      'Properties/Checks',
      'contains any of',
      'No',
      { property: 'checks', operator: 'containsAny', value: [false] },
    ],
  ])('picks several values: %s %s %s', async (path, operator, value, written) => {
    const menu = await startCondition(path, operator);
    await menu.user.click(within(control('group', 'Value')).getByRole('checkbox', { name: value }));
    expect((await applyRule(menu)).written).toEqual(written);
  });

  it.each([
    [
      'Properties/Tier',
      'contains',
      'crit',
      { property: 'tier', operator: 'contains', value: 'crit' },
    ],
    [
      'Status/Tier',
      'does not start with',
      'a, b',
      { property: 'status:tier', operator: 'doesNotBeginsWith', value: 'a, b' },
    ],
    ['Entity/Title', 'is', 'Pay', { property: '$title', operator: '=', value: 'Pay' }],
    ['Relations/System', 'is', 'pay', { relation: 'system', operator: '=', value: 'pay' }],
  ])('types a text: %s %s %s', async (path, operator, text, written) => {
    const menu = await startCondition(path, operator);
    await menu.user.type(control('textbox', 'Value'), text);
    expect((await applyRule(menu)).written).toEqual(written);
  });

  it('types a number', async () => {
    const menu = await startCondition('Properties/Replicas', 'is less than or equal to');
    await menu.user.type(control('spinbutton', 'Value'), '-3');
    expect((await applyRule(menu)).written).toEqual({
      property: 'replicas',
      operator: '<=',
      value: -3,
    });
  });

  it.each([
    [
      'Properties/Summary',
      'is one of',
      'a, b{Enter}{Enter}c',
      { property: 'summary', operator: 'in', value: ['a, b', 'c'] },
    ],
    [
      'Properties/Ports',
      'contains any of',
      '80{Enter}443',
      { property: 'ports', operator: 'containsAny', value: [80, 443] },
    ],
    [
      'Relations/System',
      'is not one of',
      'pay{Enter}bill',
      { relation: 'system', operator: 'notIn', value: ['pay', 'bill'] },
    ],
  ])('types one value per line: %s %s', async (path, operator, text, written) => {
    const menu = await startCondition(path, operator);
    await menu.user.type(control('textbox', 'Values, one per line'), text);
    expect((await applyRule(menu)).written).toEqual(written);
  });

  it.each(['Properties/Config', 'Properties/Summary', 'Relations/System'])(
    'asks for no value when %s is empty',
    async (path) => {
      const menu = await startCondition(path, 'is empty');
      for (const role of ['textbox', 'spinbutton', 'checkbox']) {
        expect(within(condition(1)).queryByRole(role)).toBeNull();
      }
      const { written } = await applyRule(menu);
      expect(written).toMatchObject({ operator: 'isEmpty' });
      expect(written).not.toHaveProperty('value');
    },
  );

  it('sends a date and time of the browser as an instant', async () => {
    const menu = await startCondition('Properties/Reviewed', 'is after');
    fireEvent.change(field('Value'), { target: { value: '2026-12-01T22:30' } });
    const { read } = await applyRule(menu);
    expect(read).toMatchObject({ operator: '>', value: new Date('2026-12-02T01:30:00Z') });
  });

  it('shows a stored instant in the time zone of the browser', async () => {
    await openMenu(and({ property: '$createdAt', operator: '<', value: '2026-12-02T01:30:00Z' }));
    expect(field('Value').value).toMatch(/^2026-12-01T22:30/);
  });

  it('offers every period, and a custom range', async () => {
    await startCondition('Entity/Updated', 'is within');
    expect(optionTexts(control('combobox', 'Period')).toSorted()).toEqual(
      [...PRESETS.map(([, text]) => text), 'Custom range'].toSorted(),
    );
  });

  it.each(PRESETS)('sends the period %s', async (preset, text) => {
    const menu = await startCondition('Entity/Updated', 'is within');
    await menu.user.selectOptions(control('combobox', 'Period'), text);
    expect((await applyRule(menu)).written).toEqual({
      property: '$updatedAt',
      operator: 'between',
      value: { preset },
    });
  });

  it('sends a custom range as two instants', async () => {
    const menu = await startCondition('Properties/Reviewed', 'is not within');
    await menu.user.selectOptions(control('combobox', 'Period'), 'Custom range');
    fireEvent.change(field('From'), { target: { value: '2026-12-01T00:00' } });
    fireEvent.change(field('To'), { target: { value: '2026-12-02T00:00' } });
    const { read } = await applyRule(menu);
    expect(read).toMatchObject({
      operator: 'notBetween',
      value: { from: new Date('2026-12-01T03:00:00Z'), to: new Date('2026-12-02T03:00:00Z') },
    });
  });
});

describe('a condition that is not complete (9.3)', () => {
  /** The message belongs to `wrong`, which has the focus, and nothing was applied. */
  async function expectRefused(
    { user, onApply }: Applied,
    wrong: () => HTMLElement,
    message: string,
  ): Promise<void> {
    await user.click(button('Apply'));
    expect(onApply).not.toHaveBeenCalled();
    expect(wrong()).toHaveAccessibleDescription(expect.stringContaining(message));
    // For several checkboxes the message is on their group, and the focus on one of them.
    expect(wrong()).toContainElement(document.activeElement as HTMLElement);
  }

  it('is refused with no property', async () => {
    const menu = await openMenu();
    await menu.user.click(button('Add condition'));
    await expectRefused(menu, () => control('combobox', 'Property'), 'Choose a property.');
    expect(control('combobox', 'Property')).toBeInvalid();
  });

  it.each([
    ['Properties/Tier', 'is', 'combobox', 'Value', 'Choose a value.'],
    ['Properties/Public', 'is', 'combobox', 'Value', 'Choose a value.'],
    ['Properties/Tier', 'is one of', 'group', 'Value', 'Choose a value.'],
    ['Properties/Summary', 'contains', 'textbox', 'Value', 'Enter a value.'],
    ['Properties/Summary', 'is one of', 'textbox', 'Values, one per line', 'Enter a value.'],
    ['Relations/Owner', 'is', 'textbox', 'Value', 'Enter a value.'],
    ['Properties/Replicas', 'is', 'spinbutton', 'Value', 'Enter a number.'],
  ])('is refused with no value: %s %s', async (path, operator, role, name, message) => {
    const menu = await startCondition(path, operator);
    await expectRefused(menu, () => control(role, name), message);
  });

  it('is refused with a number that is too large to be one', async () => {
    const menu = await startCondition('Properties/Replicas', 'is');
    fireEvent.change(control('spinbutton', 'Value'), { target: { value: '1e999' } });
    await expectRefused(menu, () => control('spinbutton', 'Value'), 'Enter a number.');
  });

  it('is refused with a line that is not a number', async () => {
    const menu = await startCondition('Properties/Replicas', 'is one of');
    const values = () => control('textbox', 'Values, one per line');
    await menu.user.type(values(), '1{Enter}two');
    await expectRefused(menu, values, 'Enter one number per line.');
  });

  it.each(['', '12026-01-01T00:00'])('is refused with the date "%s"', async (value) => {
    const menu = await startCondition('Properties/Reviewed', 'is');
    fireEvent.change(field('Value'), { target: { value } });
    await expectRefused(menu, () => field('Value'), 'Enter a date and time.');
  });

  it.each([
    ['no end', '2026-12-02T00:00', '', 'Enter a date and time.'],
    [
      'an end before its start',
      '2026-12-02T00:00',
      '2026-12-01T00:00',
      'The end must not be before the start.',
    ],
  ])('is refused with a range with %s', async (_case, from, to, message) => {
    const menu = await startCondition('Properties/Reviewed', 'is within');
    await menu.user.selectOptions(control('combobox', 'Period'), 'Custom range');
    fireEvent.change(field('From'), { target: { value: from } });
    fireEvent.change(field('To'), { target: { value: to } });
    await expectRefused(menu, () => field('To'), message);
  });

  it('puts the focus on the first wrong condition, and is accepted once corrected', async () => {
    const menu = await openMenu(and(TIER));
    await menu.user.click(button('Add condition'));
    await chooseProperty(menu.user, 'Properties/Replicas', 2);
    await chooseOperator(menu.user, 'is greater than', 2);
    await menu.user.click(button('Add condition'));
    const value = () => control('spinbutton', 'Value', 2);
    await expectRefused(menu, value, 'Enter a number.');
    expect(value()).toBeInvalid();

    await menu.user.type(value(), '2');
    await menu.user.click(button('Remove condition 3'));
    expect(await apply(menu)).toEqual(and(TIER, REPLICAS));
  });
});

describe('"Me" and "My teams" (9.4)', () => {
  it.each([
    ['Relations/Owner', ['Me']],
    ['Entity/Created by', ['Me']],
    ['Entity/Updated by', ['Me']],
    ['Relations/Squad', ['My teams']],
    ['Entity/Team', ['My teams']],
    ['Relations/System', []],
    ['Properties/Summary', []],
    ['Entity/Identifier', []],
  ])('are offered on %s only where they apply', async (path, offered) => {
    await startCondition(path, 'is');
    const boxes = within(condition(1)).queryAllByRole('checkbox');
    expect(boxes).toHaveLength(offered.length);
    for (const name of offered) expect(control('checkbox', name)).not.toBeChecked();
  });

  it.each([
    ['Relations/Owner', 'is', 'Me', { relation: 'owner', operator: '=', value: ME }],
    ['Entity/Created by', 'is not', 'Me', { property: '$createdBy', operator: '!=', value: ME }],
    [
      'Relations/Squad',
      'is one of',
      'My teams',
      { relation: 'squad', operator: 'in', value: MY_TEAMS },
    ],
    [
      'Entity/Team',
      'is one of',
      'My teams',
      { property: '$team', operator: 'in', value: MY_TEAMS },
    ],
  ])('are written as the caller: %s %s %s', async (path, operator, name, written) => {
    const menu = await startCondition(path, operator);
    await menu.user.click(control('checkbox', name));
    expect((await applyRule(menu)).written).toEqual(written);
  });

  it.each([
    ['Me', { relation: 'owner', operator: '=', value: ME }],
    ['My teams', { property: '$team', operator: 'in', value: MY_TEAMS }],
    ['My teams', { property: '$team', operator: 'in', value: ['My Teams'] }],
  ])('are read back as "%s"', async (name, rule) => {
    await openMenu(and(rule));
    expect(control('checkbox', name)).toBeChecked();
  });

  it('give way to an identifier', async () => {
    const menu = await openMenu(and({ relation: 'owner', operator: '=', value: ME }));
    await menu.user.click(control('checkbox', 'Me'));
    await menu.user.type(control('textbox', 'Value'), 'ana@example.com');
    expect((await applyRule(menu)).written).toEqual({
      relation: 'owner',
      operator: '=',
      value: 'ana@example.com',
    });
  });
});

describe('what the editor cannot draw (9.5)', () => {
  const NESTED = or(REPLICAS, { property: 'tier', operator: '=', value: 'low' });
  const RELATED = { operator: 'relatedTo', blueprint: 'system', value: 'pay', required: true };
  const PATH = {
    property: { path: ['system', { relation: 'parent', maxHops: 3 }] },
    operator: 'matchAny',
    value: ['pay'],
  };
  const ADVANCED: [string, unknown, string][] = [
    ['a nested group', NESTED, 'Advanced condition'],
    ['a relatedTo', RELATED, 'Advanced condition'],
    ['a path', PATH, 'Advanced condition'],
  ];
  const missing = (name: string) => `"${name}" no longer exists.`;
  const PROBLEMS: [string, unknown, string][] = [
    ['a property', { property: 'ghost', operator: '=', value: 'x' }, missing('ghost')],
    [
      'an inherited name',
      { property: 'constructor', operator: '=', value: 'x' },
      missing('constructor'),
    ],
    ['a status property', { property: 'status:gone', operator: 'isEmpty' }, missing('status:gone')],
    ['a relation', { relation: 'parent', operator: '=', value: 'x' }, missing('parent')],
    [
      'an operator the property does not take',
      { property: 'tier', operator: '>', value: 'x' },
      'The condition on "Tier" is not valid.',
    ],
    [
      'an operator nobody knows',
      { property: 'replicas', operator: 'near', value: 1 },
      'The condition on "Replicas" is not valid.',
    ],
    [
      'a value of another type',
      { property: 'replicas', operator: '=', value: 'many' },
      'The condition on "Replicas" is not valid.',
    ],
  ];

  it('An advanced condition', async () => {
    // GIVEN a filter with a nested group, created with the API
    const menu = await openMenu(and(NESTED, TIER));

    // WHEN a user adds another condition
    await menu.user.click(button('Add condition'));
    await chooseProperty(menu.user, 'Properties/Public', 3);
    await chooseOperator(menu.user, 'is', 3);
    await menu.user.selectOptions(control('combobox', 'Value', 3), 'Yes');

    // THEN the nested group is still part of the filter, in its place
    const filter = await apply(menu);
    expect(filter).toEqual(and(NESTED, TIER, { property: 'public', operator: '=', value: true }));
    expect(() => resolved(filter)).not.toThrow();
  });

  it.each([...ADVANCED, ...PROBLEMS])(
    'names %s, does not edit it, and writes it back in its place',
    async (_case, rule, text) => {
      const menu = await openMenu(and(TIER, rule, REPLICAS));
      expect(condition(2)).toHaveTextContent(text);
      for (const role of ['combobox', 'textbox', 'spinbutton', 'checkbox']) {
        expect(within(condition(2)).queryByRole(role)).toBeNull();
      }
      await menu.user.click(control('checkbox', 'high'));
      expect(await apply(menu)).toEqual(
        and({ ...TIER, value: ['critical', 'high'] }, rule, REPLICAS),
      );
    },
  );

  it.each([ADVANCED[0], PROBLEMS[0]].flatMap((row) => (row === undefined ? [] : [row])))(
    'removes %s',
    async (_case, rule) => {
      const menu = await openMenu(and(TIER, rule));
      await menu.user.click(button('Remove condition 2'));
      expect(await apply(menu)).toEqual(and(TIER));
    },
  );

  it.each([
    ['a value the enum lost', { property: 'tier', operator: 'in', value: ['critical', 'gone'] }],
    [
      'an instant to the millisecond',
      { property: 'reviewedAt', operator: '=', value: '2026-12-01T10:00:00.123+05:00' },
    ],
    ['the teams as Port writes them', { property: '$team', operator: 'in', value: ['My Teams'] }],
  ])('writes back %s when another condition changes', async (_case, rule) => {
    const menu = await openMenu(and(rule, REPLICAS));
    await menu.user.click(button('Remove condition 2'));
    expect(await apply(menu)).toEqual(and(rule));
  });
});
