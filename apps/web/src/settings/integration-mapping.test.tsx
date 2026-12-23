/**
 * The mapping of an integration, on its page (004 task 10.3, design D3, D9 and D12; delta spec
 * catalog-ui-core, "A mapping with an error"; spec integrations, "Two administrators at once").
 *
 * Decisions this test pins:
 *
 * - It is a text area with YAML. It is sent as JSON, with the version that the text started from,
 *   also when a later read brings a newer one.
 * - An error is tied to the text area and is in an alert. It says the line of the key (`selector:`)
 *   or of the list item that the API refused; of the nearest part above for one that is missing;
 *   and no line for the whole mapping. The message of the server is never shown.
 * - A conflict is an alert that offers to load the saved mapping. Nothing removes what was typed
 *   but that button, and leaving after a confirmation.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import {
  DETAIL_PATH,
  LIST_PATH,
  MAPPING,
  ROUTES,
  createIntegrationsServer,
  integrationFixture,
  queuedRun,
  refusalAt,
} from '../__fixtures__/integrations-server.js';
import {
  button,
  cancelVerification,
  en,
  es,
  eventually,
  main,
  pass,
  stopTime,
  verify,
} from '../__fixtures__/integrations-ui.js';

const TEXT = `# Ours
resources:
  - kind: repository
    selector:
      query: 'true'
    port:
      entity:
        mappings:
          identifier: .full_name
          blueprint: '"githubRepository"'
          properties:
            url: .html_url
            a/b: .name

  - kind: team
    selector:
      query: 'true'
    port:
      entity:
        mappings:
          blueprint: '"githubTeam"'
`;

const OTHER_MAPPING = { resources: [{ kind: 'team' }] };

let server: ReturnType<typeof createIntegrationsServer>;

const textArea = (): HTMLTextAreaElement =>
  main().getByRole('textbox', { name: en('mapping.label') });

async function open(options: Parameters<typeof createIntegrationsServer>[0] = {}) {
  server = createIntegrationsServer({ verified: true, ...options });
  const app = await renderCatalogApp(DETAIL_PATH, server);
  await screen.findByRole('main');
  await main().findByRole('textbox', { name: en('mapping.label') });
  return app;
}

async function write(user: UserEvent, text: string): Promise<void> {
  await user.clear(textArea());
  await user.paste(text);
  expect(textArea()).toHaveValue(text);
}

const save = (user: UserEvent): Promise<void> => user.click(button(en('mapping.save')));

async function expectError(text: string): Promise<void> {
  await waitFor(() => {
    expect(textArea()).toBeInvalid();
  });
  expect(textArea()).toHaveAccessibleDescription(expect.stringContaining(text));
  expect(main().getByRole('alert')).toHaveTextContent(text);
}

async function expectSaved(): Promise<void> {
  await waitFor(() => {
    const texts = main()
      .getAllByRole('status')
      .map((status) => status.textContent);
    expect(texts).toContainEqual(expect.stringContaining(en('mapping.saved')));
  });
}

const sent = () => server.callsTo(ROUTES.updateMapping).map(({ body }) => body);

beforeEach(() => {
  stubBrowser();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the mapping', () => {
  it('is the saved one, as YAML', async () => {
    await open();

    expect(parse(textArea().value)).toEqual(MAPPING);
    expect(textArea().value).toMatch(/^ *- kind: repository$/m);
  });

  it('is sent as JSON with its version, and starts a sync', async () => {
    const user = userEvent.setup();
    await open();
    await write(user, TEXT);
    await save(user);

    await expectSaved();
    expect(sent()).toEqual([{ mapping: parse(TEXT) as unknown, expectedVersion: 3 }]);
    const runs = await main().findByRole('list', { name: en('runs.title') });
    await waitFor(() => {
      expect(runs).toHaveTextContent(en('run.state.queued'));
    });

    await write(user, 'resources: []');
    await save(user);
    await waitFor(() => {
      expect(sent()[1]).toEqual({ mapping: { resources: [] }, expectedVersion: 4 });
    });
  });

  it('keeps the text while the person verifies who they are, or cancels it', async () => {
    const user = userEvent.setup();
    await open({ verified: false });
    await write(user, TEXT);

    await save(user);
    await cancelVerification(user);
    await waitFor(() => {
      expect(button(en('mapping.save'))).toBeEnabled();
    });
    expect(textArea()).toHaveValue(TEXT);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await save(user);
    await verify(user);
    await expectSaved();
    expect(sent().at(-1)).toEqual({ mapping: parse(TEXT) as unknown, expectedVersion: 3 });
  });

  it('is described by a hint, and the hint stays with an error', async () => {
    const user = userEvent.setup();
    await open();
    expect(textArea()).toHaveAccessibleDescription(expect.stringContaining(en('mapping.hint')));

    await write(user, 'resources:\n  - kind: @repository\n');
    await save(user);

    await expectError(en('mapping.error.yaml', { line: '2' }));
    expect(textArea()).toHaveAccessibleDescription(expect.stringContaining(en('mapping.hint')));
  });

  it.each([
    ['error.forbidden', { status: 403, code: 'AUTH_FORBIDDEN' }],
    ['error.notFound', { status: 404, code: 'CATALOG_NOT_FOUND' }],
    ['error.rateLimited', { status: 429, code: 'AUTH_RATE_LIMITED' }],
    ['mapping.error.save', { status: 500, code: 'INTERNAL_SERVER_ERROR' }],
    [
      'mapping.error.save',
      {
        status: 422,
        code: 'CATALOG_LIMIT_EXCEEDED',
        data: { details: { limit: 'integrations.mappingChecks' } },
      },
    ],
  ])('says %s and keeps the text', async (key, failure) => {
    const user = userEvent.setup();
    await open();
    server.fail(ROUTES.updateMapping, failure);
    await write(user, TEXT);
    await save(user);

    expect(await main().findByRole('alert')).toHaveTextContent(en(key));
    expect(textArea()).toHaveValue(TEXT);
  });
});

describe('A mapping with an error', () => {
  it.each([
    ['a character that starts no value', 'resources:\n  - kind: @repository\n', '2'],
    ['a key written twice', 'resources:\n  - kind: team\n    kind: repository\n', '3'],
  ])('says the line of %s, and sends nothing', async (_what, text, line) => {
    const user = userEvent.setup();
    await open();
    await write(user, text);
    await save(user);

    await expectError(en('mapping.error.yaml', { line }));
    expect(textArea()).toHaveValue(text);
    expect(sent()).toEqual([]);
  });

  it.each([
    ['/mapping/resources', '2'],
    ['/mapping/resources/0/selector', '4'],
    ['/mapping/resources/0/port/entity/mappings/properties/a~1b', '13'],
    ['/mapping/resources/1', '15'],
    ['/mapping/resources/1/selector/query', '17'],
    // It is missing: the line of `mappings`.
    ['/mapping/resources/1/port/entity/mappings/identifier', '20'],
  ])('says the line of what the API refuses at %s', async (path, line) => {
    const user = userEvent.setup();
    await open();
    server.fail(ROUTES.updateMapping, refusalAt(path));
    await write(user, TEXT);
    await save(user);

    await expectError(en('mapping.error.refused', { line }));
    expect(textArea()).toHaveValue(TEXT);
  });

  it('says no line when the API refuses the whole mapping', async () => {
    const user = userEvent.setup();
    await open();
    await user.clear(textArea());
    await save(user);

    await expectError(en('mapping.error.whole'));
  });

  it('refuses aliases that grow without end, and sends the others in full', async () => {
    const user = userEvent.setup();
    await open();
    const levels = Array.from({ length: 9 }, (_item, level) => {
      const item = level === 0 ? 'x' : `*a${String(level - 1)}`;
      return `a${String(level)}: &a${String(level)} [${Array(9).fill(item).join(', ')}]`;
    });
    const bomb = `${levels.join('\n')}\nresources: *a8\n`;
    await write(user, bomb);
    await save(user);

    await waitFor(() => {
      expect(textArea()).toBeInvalid();
    });
    expect(textArea()).toHaveValue(bomb);
    expect(sent()).toEqual([]);

    await write(user, 'resources:\n  - &one { kind: team }\n  - *one\n');
    await save(user);
    await expectSaved();
    expect(sent()).toEqual([
      { mapping: { resources: [{ kind: 'team' }, { kind: 'team' }] }, expectedVersion: 3 },
    ]);
  });

  it('refuses a `__proto__` key, here or in the API, and never drops it in silence', async () => {
    const user = userEvent.setup();
    await open();
    const text = 'resources:\n  - kind: team\n    __proto__:\n      polluted: true\n';
    await write(user, text);
    await save(user);

    // The fake API refuses it as the real one does, if it gets there.
    await waitFor(() => {
      expect(textArea()).toBeInvalid();
    });
    expect(textArea()).toHaveValue(text);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(server.callsTo(ROUTES.get).length).toBeGreaterThan(0);
  });
});

describe('Two administrators at once', () => {
  it('keeps the text and offers to load the saved mapping', async () => {
    const user = userEvent.setup();
    await open();
    await write(user, TEXT);
    server.changeMapping(OTHER_MAPPING);
    await save(user);

    expect(await main().findByRole('alert')).toHaveTextContent(en('mapping.conflict'));
    expect(textArea()).toHaveValue(TEXT);

    await user.click(button(en('mapping.loadSaved')));
    await waitFor(() => {
      expect(parse(textArea().value)).toEqual(OTHER_MAPPING);
    });
    expect(main().queryByRole('alert')).not.toBeInTheDocument();

    await write(user, TEXT);
    await save(user);
    await waitFor(() => {
      expect(sent()[1]).toEqual({ mapping: parse(TEXT) as unknown, expectedVersion: 4 });
    });
  });

  it('a read that brings a newer version changes neither the text nor its version', async () => {
    server = createIntegrationsServer({
      verified: true,
      integrations: [integrationFixture({ runs: [queuedRun()] })],
    });
    await renderCatalogApp(DETAIL_PATH, server);
    stopTime();
    await eventually(textArea);
    fireEvent.change(textArea(), { target: { value: TEXT } });
    server.changeMapping(OTHER_MAPPING);
    server.setRun({ state: 'succeeded' });
    await pass(6);
    expect(textArea()).toHaveValue(TEXT);

    fireEvent.click(button(en('mapping.save')));

    await eventually(() => {
      expect(main().getByRole('alert')).toHaveTextContent(en('mapping.conflict'));
    });
    expect(sent()).toEqual([{ mapping: parse(TEXT) as unknown, expectedVersion: 3 }]);
    expect(textArea()).toHaveValue(TEXT);
  });
});

describe('leaving with changes', () => {
  const goToList = (user: UserEvent): Promise<void> =>
    user.click(main().getByRole('link', { name: en('title') }));
  const choose = async (user: UserEvent, name: string): Promise<void> => {
    const dialog = await screen.findByRole('dialog', { name: en('leave.title') });
    await user.click(within(dialog).getByRole('button', { name: en(`leave.${name}`) }));
  };

  it('asks first, and keeps the text of who stays', async () => {
    const user = userEvent.setup();
    const { history } = await open();
    await write(user, TEXT);

    await goToList(user);
    await choose(user, 'stay');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(history.location.pathname).toBe(DETAIL_PATH);
    expect(textArea()).toHaveValue(TEXT);

    await goToList(user);
    await choose(user, 'confirm');
    await waitFor(() => {
      expect(history.location.pathname).toBe(LIST_PATH);
    });
    expect(sent()).toEqual([]);
  });

  it.each([
    ['nothing was changed', false],
    ['the changes are saved', true],
  ])('does not ask when %s', async (_what, changes) => {
    const user = userEvent.setup();
    const { history } = await open();
    if (changes) {
      await write(user, TEXT);
      await save(user);
      await expectSaved();
    }

    await goToList(user);

    await waitFor(() => {
      expect(history.location.pathname).toBe(LIST_PATH);
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

it('is in Spanish for a Spanish user', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  const user = userEvent.setup();
  server = createIntegrationsServer({ verified: true });
  await renderCatalogApp(DETAIL_PATH, server);
  await screen.findByRole('main');
  const area = await main().findByRole('textbox', { name: es('mapping.label') });
  expect(area).toHaveAccessibleDescription(es('mapping.hint'));

  await user.clear(area);
  await user.paste('resources:\n  - kind: @repository\n');
  await user.click(button(es('mapping.save')));
  expect(await main().findByRole('alert')).toHaveTextContent(
    es('mapping.error.yaml', { line: '2' }),
  );

  await user.click(main().getByRole('link', { name: 'Integraciones' }));
  const dialog = await screen.findByRole('dialog', { name: es('leave.title') });
  for (const name of ['stay', 'confirm']) {
    expect(within(dialog).getByRole('button', { name: es(`leave.${name}`) })).toBeVisible();
  }
});
