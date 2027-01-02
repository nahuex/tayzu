/**
 * The pages of an entity in their own tabs (060 task 4.2, design D4; spec catalog-ui-core, "Pages
 * inside of an entity"). The page of another site is in `embedded-page.test.tsx`; here the one of
 * `open-api` only has its tab.
 *
 * Left open: the URL that a `tab` that names nothing leaves behind.
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubBrowser } from '../__fixtures__/catalog-app.js';
import {
  ENTITY_PATH,
  TABLE_PATH,
  WAIT,
  cellOf,
  findDetail,
  findPanel,
  openAt,
  tabNames,
  tabPath,
  targetOf,
} from '../__fixtures__/entity-values.js';

const markdown = (en: string, es: string) => ({
  type: 'string',
  format: 'markdown',
  title: { en, es },
});

const PROPERTIES = {
  guide: {
    type: 'string',
    format: 'url',
    spec: 'embedded-url',
    title: { en: 'Guide', es: 'Guía' },
  },
  tier: { type: 'string', title: { en: 'Tier', es: 'Nivel' } },
  runbook: markdown('Runbook', 'Manual'),
  empty: markdown('Notes', 'Notas'),
  blank: markdown('Blank', 'En blanco'),
  api: { type: 'object', spec: 'open-api', title: { en: 'API', es: 'API' } },
  events: { type: 'object', spec: 'async-api', title: { en: 'Events', es: 'Eventos' } },
};
const STATUS_PROPERTIES = {
  health: { type: 'string', title: { en: 'Health', es: 'Salud' } },
  // The name of one of the spec.
  runbook: markdown('Last report', 'Último informe'),
};

const EVENTS = { asyncapi: '3.0.0', info: { title: 'Payments' } };
const VALUES = {
  // Not in the order of the schema.
  events: EVENTS,
  api: { openapi: '3.1.0', info: { title: 'Payments', version: '1' }, paths: {} },
  runbook: 'How to **restart** it\n\nThe second part of the runbook.',
  guide: 'https://docs.example/guide',
  tier: 'gold',
  blank: '',
};
const STATUS_VALUES = { health: 'ok', runbook: 'All is well\n\nThe second part of the report.' };

const GIVEN = {
  properties: PROPERTIES,
  values: VALUES,
  statusProperties: STATUS_PROPERTIES,
  statusValues: STATUS_VALUES,
};
const TODAY = ['Details', 'Related', 'Scorecards', 'Runs'];
/** Always the last one (015 design D6, Q16). */
const HISTORY = 'History';

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the tabs of the pages', () => {
  it('are after the ones of today, only with a value, in the order of the schema', async () => {
    await openAt(ENTITY_PATH, GIVEN);
    await findPanel('Details');

    expect(tabNames()).toEqual([
      ...TODAY,
      'Guide',
      'Runbook',
      'API',
      'Events',
      'Last report',
      HISTORY,
    ]);
  });

  it('have their title in Spanish', async () => {
    window.localStorage.setItem('tayzu.locale', 'es');
    await openAt(ENTITY_PATH, GIVEN);
    await findPanel('Detalles');

    expect(tabNames().slice(TODAY.length)).toEqual([
      'Guía',
      'Manual',
      'API',
      'Eventos',
      'Último informe',
      'Historial',
    ]);
  });

  it('are none without a value', async () => {
    await openAt(ENTITY_PATH, { ...GIVEN, values: { tier: 'gold' }, statusValues: {} });
    await findPanel('Details');

    expect(tabNames()).toEqual([...TODAY, HISTORY]);
    expect(await findDetail('Runbook')).toHaveTextContent('No value');
    expect(within(await findDetail('Runbook')).queryByRole('link')).toBeNull();
  });

  it('show only what the open one has', async () => {
    const user = userEvent.setup();
    const { history } = await openAt(ENTITY_PATH, GIVEN);
    await findPanel('Details');
    expect(screen.queryByText('The second part of the runbook.')).toBeNull();

    await user.click(screen.getByRole('tab', { name: 'Runbook' }));
    const panel = await findPanel('Runbook');
    expect(within(panel).getByText('The second part of the runbook.')).toBeVisible();
    expect(new URLSearchParams(history.location.search).get('tab')).toBe('page:runbook');
    expect(screen.queryByText('The second part of the report.')).toBeNull();
    expect(screen.getByRole('main')).not.toHaveTextContent('asyncapi');
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);

    await user.click(screen.getByRole('tab', { name: 'Last report' }));
    await findPanel('Last report');
    expect(new URLSearchParams(history.location.search).get('tab')).toBe('status-page:runbook');
    expect(screen.getByText('The second part of the report.')).toBeVisible();
    expect(screen.queryByText('The second part of the runbook.')).toBeNull();
  });

  it.each([
    ['page:runbook', 'Runbook', 'The second part of the runbook.'],
    ['status-page:runbook', 'Last report', 'The second part of the report.'],
  ])('open with the address %s', async (tab, name, text) => {
    await openAt(tabPath(tab), GIVEN);

    expect(within(await findPanel(name)).getByText(text)).toBeVisible();
  });

  it.each([
    ['is not there', 'page:gone'],
    ['is not a page', 'page:tier'],
    ['has no value', 'page:empty'],
    ['is not a page of the status', 'status-page:guide'],
    ['has no name', 'page:'],
    ['is of every object', 'page:constructor'],
  ])('are "Details" with the address of one that %s', async (_what, tab) => {
    await openAt(tabPath(tab), GIVEN);

    await findPanel('Details');
    expect(await findDetail('Tier')).toHaveTextContent('gold');
  });
});

describe('what a tab has', () => {
  it('A runbook', async () => {
    // GIVEN a service with a Markdown of 50,000 characters
    const parts = Array.from({ length: 500 }, (_, index) =>
      `Step ${String(index + 1)}: ${'check the queue '.repeat(5)}`.trim().padEnd(95, '.'),
    );
    const unsafe = [
      '<script>window.x = 1</script>',
      '<iframe src="https://evil.example/"></iframe>',
      '![pixel](https://tracker.example/pixel.png)',
      '[bad](javascript:alert(1))',
    ];
    const runbook = [...unsafe, ...parts, '**The end**'].join('\n\n').padEnd(50_000, '!');
    expect(runbook).toHaveLength(50_000);
    await openAt(ENTITY_PATH, { ...GIVEN, values: { runbook } });

    // WHEN somebody opens its tab
    await userEvent.setup().click(await screen.findByRole('tab', { name: 'Runbook' }));
    const panel = await findPanel('Runbook');

    // THEN they read all of it, with no HTML and no image from others
    for (const part of parts) expect(panel.textContent).toContain(part);
    expect(within(panel).getByText('The end').tagName).toBe('STRONG');
    expect(panel.querySelector('script, iframe, img')).toBeNull();
    expect(panel.textContent).not.toContain('<script');
    expect(panel.innerHTML).not.toContain('tracker.example');
    expect(within(panel).queryByRole('link')).toBeNull();
  }, 20_000);

  it.each([
    ['a text', { type: 'string', format: 'yaml' }, 'asyncapi: 3.0.0\ninfo:\n  title: Payments'],
    ['an object', { type: 'object' }, EVENTS],
  ])('is the text of an AsyncAPI, as code: %s', async (_what, type, value) => {
    const properties = { events: { ...PROPERTIES.events, ...type } };
    await openAt(tabPath('page:events'), { properties, values: { events: value } });

    const code = (await findPanel('Events')).querySelector('pre, code');
    expect(code?.textContent).toBe(
      typeof value === 'string' ? value : JSON.stringify(value, null, 2),
    );
  });
});

describe('the address of a description', () => {
  it.each(['open-api', 'async-api'])(
    'is a link with the reason, and is not asked for: %s',
    async (spec) => {
      const properties = { api: { type: 'string', format: 'url', spec, title: { en: 'API' } } };
      const address = 'https://docs.example/api.yaml';
      await openAt(tabPath('page:api'), { properties, values: { api: address } });

      const panel = await findPanel('API');
      const link = within(panel).getByRole('link', { name: /docs\.example/ });
      expect(link).toHaveAttribute('href', address);
      expect(panel).toHaveTextContent('does not read the one of an address');
      expect(panel.querySelector('iframe')).toBeNull();
    },
  );
});

describe('the link to a tab', () => {
  const LINKS = [
    ['Guide', 'Open Guide', 'page:guide'],
    ['Runbook', 'How to **restart** it', 'page:runbook'],
    ['API', 'Open API', 'page:api'],
    ['Events', 'Open Events', 'page:events'],
  ] as const;

  it('is in "Details" in place of the value', async () => {
    const { history } = await openAt(ENTITY_PATH, GIVEN);
    for (const [title, text, tab] of [
      ...LINKS,
      ['Last report', 'All is well', 'status-page:runbook'],
    ] as const) {
      const value = await findDetail(title);
      const link = within(value).getByRole('link', { name: text });
      expect(value).toHaveTextContent(text);
      expect(value.textContent).toBe(link.textContent);
      expect(targetOf(link)).toEqual({ path: ENTITY_PATH, tab });
    }

    await userEvent.setup().click(screen.getByRole('link', { name: 'Open Events' }));
    await findPanel('Events');
    expect(new URLSearchParams(history.location.search).get('tab')).toBe('page:events');
  });

  it('is in the table, to the page of the entity', async () => {
    await openAt(TABLE_PATH, GIVEN);
    for (const [title, text, tab] of LINKS) {
      const link = within(cellOf(title)).getByRole('link', { name: text });
      expect(targetOf(link)).toEqual({ path: ENTITY_PATH, tab });
    }
    for (const title of ['Notes', 'Blank']) {
      expect(within(cellOf(title)).queryByRole('link')).toBeNull();
    }

    await userEvent.setup().click(screen.getByRole('link', { name: 'How to **restart** it' }));
    await findPanel('Runbook');
  });

  it('has the start of a first line that is long, in the table', async () => {
    const line = 'word '.repeat(40).trim();
    await openAt(TABLE_PATH, { ...GIVEN, values: { runbook: `\n${line}\n\nmore` } });

    const cell = cellOf('Runbook');
    const link = within(cell).getByRole('link');
    expect(link.textContent).toBe(`${line.slice(0, 100)}…`);
    expect(targetOf(link)).toEqual({ path: ENTITY_PATH, tab: 'page:runbook' });
  });

  it('is said in Spanish', async () => {
    window.localStorage.setItem('tayzu.locale', 'es');
    await openAt(ENTITY_PATH, GIVEN);

    const link = within(await findDetail('Guía')).getByRole('link', { name: 'Abrir Guía' });
    expect(targetOf(link)).toEqual({ path: ENTITY_PATH, tab: 'page:guide' });
  });
});

describe('Markdown that has no tab', () => {
  it('is whole in "Details" when it is in a list', async () => {
    const notes = {
      type: 'array',
      items: { type: 'string', format: 'markdown' },
      title: { en: 'Notes' },
    };
    await openAt(ENTITY_PATH, {
      properties: { notes },
      values: { notes: ['One\n\n**whole** text'] },
    });

    expect(within(await findDetail('Notes')).getByText('whole').tagName).toBe('STRONG');
    expect(tabNames()).toEqual([...TODAY, HISTORY]);
  });

  it('is whole in "Details" when Tayzu works it out', async () => {
    const property = { type: 'string', format: 'markdown' };
    await openAt(ENTITY_PATH, {
      properties: {},
      values: {},
      blueprint: {
        calculationProperties: { summary: { title: { en: 'Summary' }, calculation: '"x"' } },
        computed: { summary: { kind: 'calculation', property, restricted: false } },
      },
      computed: { summary: { value: 'One\n\n**whole** text' } },
    });

    expect((await screen.findByText('whole', {}, WAIT)).tagName).toBe('STRONG');
    expect(tabNames()).toEqual([...TODAY, HISTORY]);
  });
});
