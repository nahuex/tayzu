/**
 * The audit log of the organization (015 task 4.1, design D4 to D6, Q15 to Q17; spec audit-log,
 * "Administrators read the log of the organization"). The days are those of the browser: Madrid, on
 * the day of 25 hours.
 *
 * Left open: what a cell says when there was no value, as long as it is no value of the record, and
 * how the place in a list is written (`links.1.url` or `links[1].url`).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ANA,
  AUDIT_LOG_PATH,
  BO,
  DEPLOY,
  GONE,
  LIST,
  createAuditLogServer,
  recordFixture,
  type AuditRecord,
} from '../__fixtures__/audit-log-server.js';
import { blueprintFixture, renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, findButton, main } from '../__fixtures__/integrations-ui.js';

const WAIT = { timeout: 4000 };
const DAY = '2026-10-25';
const FROM = Date.parse('2026-10-24T22:00:00.000Z');
const TO = Date.parse('2026-10-25T23:00:00.000Z');
const EMPTY = 'There are no changes yet.';
const NO_MATCH = 'No change matches these filters.';

const KINDS = [
  ...['Blueprint', 'Entity', 'Person', 'Team', 'Permissions', 'Layout', 'View', 'Appearance'],
  ...['Scorecard', 'Scorecard group', 'Exception', 'Workflow', 'Workflow secret', 'Signing key'],
  ...['Integration', 'Invitation', 'Credential', 'Linked account', 'Second factor'],
  'Organization',
];

const CATALOG = {
  blueprints: [
    { ...blueprintFixture('service', 'Service'), title: { en: 'Service', es: 'Servicio' } },
    blueprintFixture('domain', 'Domain'),
  ],
  entities: [],
};

const named = (name: string, given: Partial<AuditRecord> = {}): AuditRecord =>
  recordFixture({ resource: { id: name.toLowerCase(), name }, ...given });

const BLUEPRINT = recordFixture({
  ...{ kind: 'blueprint', actor: BO, occurredAt: '2026-12-11T08:00:00.000Z' },
  resource: { id: 'service', name: { en: 'Service', es: 'Servicio' } },
});
const TIER = recordFixture();

const processEnv = (
  globalThis as unknown as { process: { env: Record<string, string | undefined> } }
).process.env;
let originalTimeZone: string | undefined;
let server: ReturnType<typeof createAuditLogServer>;

async function open(query = '', options: Parameters<typeof createAuditLogServer>[0] = {}) {
  server = createAuditLogServer({ catalog: CATALOG, records: [BLUEPRINT, TIER], ...options });
  const app = await renderCatalogApp(`${AUDIT_LOG_PATH}${query}`, server);
  await screen.findByRole(
    'heading',
    { level: 1, name: /^(?:Audit log|Registro de auditoría)$/ },
    WAIT,
  );
  return app;
}

const filters = async () => within(await main().findByRole('group', { name: 'Filters' }));

function items(): readonly HTMLElement[] {
  const list = main().queryByRole('list', { name: 'Changes' });
  return list === null ? [] : ([...list.children] as HTMLElement[]);
}

/** The records of the page, by a text of each one. */
const shows = (...texts: readonly string[]) =>
  waitFor(() => {
    expect(items()).toHaveLength(texts.length);
    for (const [index, text] of texts.entries()) expect(items()[index]).toHaveTextContent(text);
  }, WAIT);

const asked = () => server.sentTo(LIST);

/** The filters of the last request, with its dates as instants. The size of a page is left open. */
function lastAsked(): Readonly<Record<string, unknown>> {
  const given = Object.entries(asked().at(-1) ?? {}).filter(([name]) => name !== 'pageSize');
  return Object.fromEntries(
    given.map(([name, value]) => [
      name,
      name === 'from' || name === 'to' ? Date.parse(value as string) : value,
    ]),
  );
}

const asksFor = (expected: Readonly<Record<string, unknown>>) =>
  waitFor(() => {
    expect(lastAsked()).toEqual(expected);
  }, WAIT);

const addressOf = (history: { location: { search: string } }) =>
  Object.fromEntries(new URLSearchParams(history.location.search));

const optionsOf = (select: HTMLElement): readonly string[] =>
  within(select)
    .getAllByRole('option')
    .map(({ textContent }) => textContent);

/** Opens the comparison of the only record, and gives its item. */
async function compare(record: AuditRecord): Promise<HTMLElement> {
  await open('', { records: [record] });
  await userEvent.click(await findButton('Show what changed'));
  const [item] = items();
  if (item === undefined) throw new Error('There is no record');
  return item;
}

const textsOf = (row: HTMLElement): readonly string[] =>
  [...row.children].map(({ textContent }) => textContent);

/** The rows of the comparison, by field. A cell with no value is `null`. */
function rowsOf(item: HTMLElement) {
  const [header, ...rows] = within(within(item).getByRole('table')).getAllByRole('row');
  expect(header && textsOf(header)).toEqual(['Field', 'Before', 'After']);
  return Object.fromEntries(
    rows.map((row) => {
      const [field = '', ...values] = textsOf(row);
      return [
        field.replaceAll(/\[(\d+)\]/g, '.$1'),
        values.map((value) => (/^(?:[-–—]|No value)?$/.test(value) ? null : value)),
      ];
    }),
  );
}

beforeEach(() => {
  originalTimeZone = processEnv['TZ'];
  processEnv['TZ'] = 'Europe/Madrid';
  stubBrowser();
});

afterEach(() => {
  if (originalTimeZone === undefined) delete processEnv['TZ'];
  else processEnv['TZ'] = originalTimeZone;
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the user menu', () => {
  it('has the log for an administrator', async () => {
    const user = userEvent.setup();
    await renderCatalogApp('/', createAuditLogServer());
    await user.click(await screen.findByRole('button', { name: 'User menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Audit log' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
  });

  it('A member: it does not have it', async () => {
    const user = userEvent.setup();
    await renderCatalogApp('/', createAuditLogServer({ role: 'member' }));
    await user.click(await screen.findByRole('button', { name: 'User menu' }));

    await screen.findByRole('menuitem', { name: 'Sign out' });
    expect(screen.queryByRole('menuitem', { name: 'Audit log' })).not.toBeInTheDocument();
  });
});

describe('the filters', () => {
  it('have every choice, and go to the address and to the server', async () => {
    const user = userEvent.setup();
    const { history } = await open();
    await shows('Service', 'Checkout API');
    expect(lastAsked()).toEqual({});
    const group = await filters();
    const kind = group.getByRole('combobox', { name: 'Kind' });
    const action = group.getByRole('combobox', { name: 'Action' });
    const blueprint = group.getByRole('combobox', { name: 'Blueprint' });
    expect(optionsOf(kind)).toEqual(['Any', ...KINDS]);
    expect(optionsOf(action)).toEqual(['Any', 'Created', 'Changed', 'Deleted']);
    await waitFor(() => {
      expect([...optionsOf(blueprint)].sort()).toEqual(['Any', 'Domain', 'Service']);
    });
    expect(main().queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();

    await user.selectOptions(kind, 'Permissions');
    await asksFor({ kinds: ['blueprint_permissions'] });
    await user.selectOptions(action, 'Changed');
    await user.selectOptions(blueprint, 'Service');
    fireEvent.change(group.getByLabelText('From'), { target: { value: DAY } });
    fireEvent.change(group.getByLabelText('To'), { target: { value: DAY } });

    await asksFor({
      ...{ kinds: ['blueprint_permissions'], actions: ['updated'], blueprint: 'service' },
      ...{ from: FROM, to: TO },
    });
    expect(addressOf(history)).toEqual({
      ...{ kind: 'blueprint_permissions', action: 'updated', blueprint: 'service' },
      ...{ from: DAY, to: DAY },
    });

    await user.click(button('Clear filters'));
    await shows('Service', 'Checkout API');
    expect(addressOf(history)).toEqual({});
    expect(kind).toHaveDisplayValue('Any');
    expect(group.getByLabelText('From')).toHaveValue('');
    expect(main().queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
  });

  it('do not ask for each key of the identifier', async () => {
    const user = userEvent.setup();
    const { history } = await open();
    await shows('Service', 'Checkout API');
    const field = (await filters()).getByRole('textbox', { name: 'Identifier' });
    const before = asked().length;

    await user.type(field, 'checkout{Enter}');
    await user.tab();

    await asksFor({ resource: 'checkout' });
    await shows('Checkout API');
    expect(asked().length - before).toBeLessThan(3);
    expect(addressOf(history)).toEqual({ resource: 'checkout' });
  });

  it('What somebody did in a week: an address asks for exactly what it says', async () => {
    await open(
      '?kind=entity&action=updated&blueprint=service&resource=checkout&author=user:u_ana' +
        '&from=2026-12-07&to=2026-12-13',
    );

    await shows('Checkout API');
    expect(asked()).toHaveLength(1);
    expect(lastAsked()).toEqual({
      ...{ kinds: ['entity'], actions: ['updated'], blueprint: 'service', resource: 'checkout' },
      author: { type: 'user', id: 'u_ana' },
      from: Date.parse('2026-12-06T23:00:00.000Z'),
      to: Date.parse('2026-12-13T23:00:00.000Z'),
    });
    const group = await filters();
    expect(group.getByRole('combobox', { name: 'Kind' })).toHaveDisplayValue('Entity');
    expect(group.getByRole('combobox', { name: 'Action' })).toHaveDisplayValue('Changed');
    await waitFor(() => {
      expect(group.getByRole('combobox', { name: 'Blueprint' })).toHaveDisplayValue('Service');
    });
    expect(group.getByRole('textbox', { name: 'Identifier' })).toHaveValue('checkout');
    expect(group.getByLabelText('From')).toHaveValue('2026-12-07');
    expect(group.getByLabelText('To')).toHaveValue('2026-12-13');
  });

  it('ignore what is not valid in the address', async () => {
    await open('?kind=bogus&action=Changed&from=2026-02-30&to=tomorrow&author=u_ana&resource=');

    await shows('Service', 'Checkout API');
    expect(asked()).toHaveLength(1);
    expect(lastAsked()).toEqual({});
    expect(main().queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
    expect(main().queryByText(/^Done by/)).not.toBeInTheDocument();
  });

  it('never show the answer of the filters before', async () => {
    const user = userEvent.setup();
    await open('', { records: [BLUEPRINT, TIER, named('Payments', { kind: 'team' })] });
    await shows('Service', 'Checkout API', 'Payments');
    const kind = (await filters()).getByRole('combobox', { name: 'Kind' });

    const release = server.holdNext(LIST);
    await user.selectOptions(kind, 'Entity');
    await asksFor({ kinds: ['entity'] });
    await shows();
    expect(main().queryByText(NO_MATCH)).not.toBeInTheDocument();

    await user.selectOptions(kind, 'Team');
    await shows('Payments');
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await shows('Payments');
  });
});

describe('the changes', () => {
  it('say what, who and when, as the server orders them', async () => {
    await open('', {
      records: [
        BLUEPRINT,
        named('Old', { action: 'deleted', actor: GONE, kind: 'saved_view' }),
        named('Ready', { action: 'created', actor: DEPLOY, onBehalfOf: ANA, kind: 'scorecard' }),
        recordFixture({
          ...{ kind: 'workflow_secret', blueprint: null },
          resource: { id: 'GITHUB_TOKEN', name: null },
        }),
      ],
    });

    await shows('Service', 'Old', 'Ready', 'GITHUB_TOKEN');
    const [blueprint, view, scorecard, secret] = items() as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    for (const text of ['Blueprint', 'Changed', 'Service', 'service', 'Bo Byte']) {
      expect(blueprint).toHaveTextContent(text);
    }
    expect(blueprint).not.toHaveTextContent('Servicio');
    expect(blueprint).not.toHaveTextContent('on behalf of');
    expect(blueprint.querySelector('time')).toHaveAttribute('datetime', BLUEPRINT.occurredAt);
    for (const text of ['View', 'Deleted', 'Old', 'old', 'Person u_gone']) {
      expect(view).toHaveTextContent(text);
    }
    for (const text of ['Scorecard', 'Created', 'Ready', 'ready']) {
      expect(scorecard).toHaveTextContent(text);
    }
    expect(scorecard).toHaveTextContent(/Workflow deploy\s?, on behalf of Ana Admin/);
    expect(secret).toHaveTextContent('Workflow secret');
    expect(secret).toHaveTextContent('Ana Admin');
  });

  it('show only what somebody did, and everybody again', async () => {
    const user = userEvent.setup();
    const { history } = await open('?blueprint=service', {
      records: [BLUEPRINT, TIER, named('Cron', { actor: DEPLOY })],
    });
    await shows('Service', 'Checkout API', 'Cron');
    expect(
      within(items()[2] as HTMLElement).queryByRole('button', { name: /^Only what/ }),
    ).not.toBeInTheDocument();

    await user.click(
      within(items()[1] as HTMLElement).getByRole('button', { name: 'Only what Ana Admin did' }),
    );

    await shows('Checkout API');
    const author = { type: 'user', id: 'u_ana' };
    expect(lastAsked()).toEqual({ blueprint: 'service', author });
    expect(addressOf(history)).toEqual({ blueprint: 'service', author: 'user:u_ana' });
    expect(main().getByText(/^Done by Ana Admin/)).toBeVisible();

    await user.click(button('Show everybody'));
    await shows('Service', 'Checkout API', 'Cron');
    expect(addressOf(history)).toEqual({ blueprint: 'service' });
    expect(main().queryByText(/^Done by/)).not.toBeInTheDocument();
  });

  it('say the id of somebody with no name', async () => {
    await open('?author=user:u_gone');

    expect(await main().findByText(/^Done by .*u_gone/)).toBeVisible();
    expect(await main().findByText(NO_MATCH)).toBeVisible();
    expect(button('Show everybody')).toBeVisible();
  });
});

describe('the pages', () => {
  const THREE = [named('One'), named('Two'), named('Three')];

  it('go one under the other, with the same filters', async () => {
    const user = userEvent.setup();
    await open('?kind=entity', { records: THREE, pageCap: 2 });
    await shows('One', 'Two');

    await user.click(button('Load more'));

    await shows('One', 'Two', 'Three');
    expect(lastAsked()).toEqual({ kinds: ['entity'], cursor: '2' });
    expect(main().queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('say until when it was searched, and that there is none only at the end', async () => {
    const user = userEvent.setup();
    const searchedUntil = '2026-10-01T10:00:00.000Z';
    await open('?kind=team', { pages: [{ items: [], searchedUntil }, { items: [] }] });

    const older = await findButton('Search older changes');
    expect(main().getByText(/^No more changes since .*Oct 1, 2026.*\.$/)).toBeVisible();
    expect(main().queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
    expect(main().queryByText(NO_MATCH)).not.toBeInTheDocument();

    await user.click(older);

    expect(await main().findByText(NO_MATCH)).toBeVisible();
    expect(lastAsked()).toEqual({ kinds: ['team'], cursor: '1' });
    expect(main().queryByText(/^No more changes since/)).not.toBeInTheDocument();
    expect(main().queryByRole('button', { name: 'Search older changes' })).not.toBeInTheDocument();
  });

  it('stay when the next one fails, and it can be asked for again', async () => {
    const user = userEvent.setup();
    await open('', { records: THREE, pageCap: 2 });
    await shows('One', 'Two');
    server.fail(LIST);

    await user.click(button('Load more'));

    expect(await main().findByRole('alert', {}, WAIT)).not.toBeEmptyDOMElement();
    await shows('One', 'Two');
    server.fail(LIST, false);
    await user.click(await findButton('Load more'));
    await shows('One', 'Two', 'Three');
    expect(main().queryByRole('alert')).not.toBeInTheDocument();
  });

  it('are none yet', async () => {
    await open('', { records: [] });

    expect(await main().findByText(EMPTY)).toBeVisible();
    expect(main().queryByText(NO_MATCH)).not.toBeInTheDocument();
    expect(main().queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('say that they could not be loaded', async () => {
    server = createAuditLogServer();
    server.fail(LIST);
    await renderCatalogApp(AUDIT_LOG_PATH, server);
    await screen.findByRole('heading', { level: 1, name: 'Audit log' }, WAIT);

    expect(await main().findByRole('alert', {}, WAIT)).not.toBeEmptyDOMElement();
    expect(main().queryByText(EMPTY)).not.toBeInTheDocument();
  });
});

describe('what changed', () => {
  it('opens and closes', async () => {
    const user = userEvent.setup();
    await open('', { records: [TIER] });
    const toggle = await findButton('Show what changed');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(main().queryByRole('table')).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(main().getByRole('table')).toBeVisible();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(main().queryByRole('table')).not.toBeInTheDocument();
  });

  const snapshot = { title: 'Checkout API', properties: { tier: 'gold' } };
  const layout = (pageSize: number, second: string) => ({
    table: { columns: [{ property: 'tier' }, { property: second }], pageSize },
  });

  it.each<readonly [string, Partial<AuditRecord>, Readonly<Record<string, unknown>>]>([
    [
      'what was created',
      { action: 'created', before: null, after: snapshot },
      { title: [null, 'Checkout API'], 'properties.tier': [null, 'gold'] },
    ],
    [
      'what was deleted',
      { action: 'deleted', before: snapshot, after: null },
      { title: ['Checkout API', null], 'properties.tier': ['gold', null] },
    ],
    [
      'Who changed the tier: only the field that is another',
      {},
      { 'properties.tier': ['silver', 'gold'] },
    ],
    [
      'the lists, and the fields that appear or go',
      {
        before: { icon: 'box', properties: { links: [{ url: 'a' }, { url: 'b' }] } },
        after: { properties: { links: [{ url: 'a' }, { url: 'c' }, { url: 'd' }], replicas: 3 } },
      },
      {
        icon: ['box', null],
        'properties.links.1.url': ['b', 'c'],
        'properties.links.2.url': [null, 'd'],
        'properties.replicas': [null, '3'],
      },
    ],
    [
      'a layout',
      {
        ...{ kind: 'layout', changedFields: ['table'] },
        ...{ before: layout(25, 'owner'), after: layout(50, 'language') },
      },
      { 'table.columns.1.property': ['owner', 'language'], 'table.pageSize': ['25', '50'] },
    ],
    [
      'an invitation',
      {
        ...{ kind: 'invitation', changedFields: ['state'] },
        ...{ before: { state: 'pending', role: 'member' } },
        after: { state: 'accepted', role: 'member' },
      },
      { state: ['pending', 'accepted'] },
    ],
    [
      'a credential',
      {
        ...{ kind: 'credential', action: 'created', changedFields: ['state'] },
        ...{ before: null, after: { state: 'active' } },
      },
      { state: [null, 'active'] },
    ],
  ])('shows %s', async (_what, given, expected) => {
    expect(rowsOf(await compare(recordFixture(given)))).toEqual(expected);
  });

  it('A token in a webhook: it is hidden, and it says so', async () => {
    const webhook = (url: object, token: object, title: string) => ({
      nodes: [
        {
          identifier: 'notify',
          title,
          config: {
            ...{ type: 'WEBHOOK', url },
            headers: { authorization: token, accept: { hidden: true } },
          },
        },
      ],
    });
    const item = await compare(
      recordFixture({
        ...{ kind: 'workflow', changedFields: ['nodes'] },
        before: webhook({ hidden: true, host: 'old.example' }, { hidden: true }, 'Notify'),
        after: webhook(
          { hidden: true, host: 'new.example', changed: true },
          { hidden: true, secrets: ['API_TOKEN', 'API_USER'], changed: true },
          'Tell',
        ),
      }),
    );

    const rows = rowsOf(item);
    expect(Object.keys(rows).sort()).toEqual([
      'nodes.0.config.headers.authorization',
      'nodes.0.config.url',
      'nodes.0.title',
    ]);
    expect(rows['nodes.0.title']).toEqual(['Notify', 'Tell']);
    const [oldUrl, newUrl] = rows['nodes.0.config.url'] ?? [];
    expect(oldUrl).toMatch(/^Hidden\b(?!, and it changed).*old\.example/);
    expect(newUrl).toMatch(/^Hidden, and it changed.*new\.example/);
    const [oldToken, newToken] = rows['nodes.0.config.headers.authorization'] ?? [];
    expect(oldToken).toBe('Hidden');
    expect(newToken).toMatch(/^Hidden, and it changed.*API_TOKEN.*API_USER/);
    expect(item).not.toHaveTextContent(/[{}]|"hidden"|true/);
  });

  it('says that nothing changed', async () => {
    const same = { title: 'Checkout API' };
    const item = await compare(recordFixture({ changedFields: [], before: same, after: same }));

    expect(item).toHaveTextContent('It was saved with no changes.');
    expect(within(item).queryByRole('table')).not.toBeInTheDocument();
  });

  it('says which fields changed when the values were not kept', async () => {
    const changedFields = ['properties', 'relations'];
    const item = await compare(recordFixture({ changedFields, before: null, after: null }));

    expect(item).toHaveTextContent('The values were too large to keep.');
    expect(item).toHaveTextContent(/properties.*relations/);
    expect(item).not.toHaveTextContent('It was saved with no changes.');
  });

  it('has at most 200 rows, and 2,000 characters in a value', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 203 }, (_, index) => [`field${String(index)}`, 'x']),
    );
    // The first ones in the order of the record, and in that of the names.
    const after = { a1: 'e'.repeat(2000), a2: 'l'.repeat(2001), ...many };
    const item = await compare(recordFixture({ action: 'created', before: null, after }));

    const rows = rowsOf(item);
    expect(Object.keys(rows)).toHaveLength(200);
    expect(rows['a1']).toEqual([null, 'e'.repeat(2000)]);
    expect(rows['a2']).toEqual([null, `${'l'.repeat(2000)}…`]);
    expect(within(item).getByText('and 5 more')).toBeVisible();
  });

  it('shows markup as text', async () => {
    const markup = '<img src="x" alt="a"><b>bold</b>';
    const item = await compare(
      named(markup, {
        ...{ action: 'created', before: null, after: { [markup]: markup } },
        actor: { ...ANA, name: markup },
      }),
    );

    expect(rowsOf(item)).toEqual({ [markup]: [null, markup] });
    expect(item.querySelector('img, b')).toBeNull();
  });
});

describe('in Spanish', () => {
  beforeEach(() => {
    window.localStorage.setItem('tayzu.locale', 'es');
  });

  it('has the filters, the changes and the comparison', async () => {
    const user = userEvent.setup();
    await open('?kind=blueprint');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Registro de auditoría');
    await waitFor(() => {
      expect(main().getAllByRole('listitem')).toHaveLength(1);
    });
    const group = within(main().getByRole('group'));
    expect(group.getAllByRole('combobox')).toHaveLength(3);
    for (const label of ['Kind', 'Action', 'Identifier', 'From', 'To']) {
      expect(group.queryByLabelText(label)).not.toBeInTheDocument();
    }
    for (const text of ['Any', 'Changed', 'Permissions', 'Clear filters']) {
      expect(main().queryByText(text)).not.toBeInTheDocument();
    }
    const item = main().getByRole('listitem');
    expect(item).toHaveTextContent('Servicio');
    expect(item).toHaveTextContent('Bo Byte');
    expect(item).not.toHaveTextContent(/Changed|Only what|Show what/);

    const toggle = within(item)
      .getAllByRole('button')
      .find((one) => one.hasAttribute('aria-expanded'));
    await user.click(toggle as HTMLElement);

    const headers = within(item).getAllByRole('columnheader');
    expect(headers).toHaveLength(3);
    for (const header of headers) expect(header).not.toHaveTextContent(/Field|Before|After/);
  });

  it('says that it could not be loaded', async () => {
    server = createAuditLogServer();
    server.fail(LIST);
    await renderCatalogApp(AUDIT_LOG_PATH, server);
    await screen.findByRole('heading', { level: 1, name: 'Registro de auditoría' }, WAIT);

    expect(await main().findByRole('alert', {}, WAIT)).toHaveTextContent(
      /Inténtalo de nuevo|Vuelve a intentarlo/,
    );
  });
});
