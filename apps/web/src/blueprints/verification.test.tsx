/**
 * The recent verification that a save of a blueprint asks for (061 task 4.3, design D6; delta spec
 * catalog-ui-core, "A verification with Visma Connect").
 */
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  EDITOR_PATH,
  ROUTES,
  SERVICE,
  STEP_UP,
  changeTitle,
  createBlueprintsServer,
  expectSaved,
  findAlert,
  openEditor,
  save,
  titleField,
  type BlueprintsServer,
} from '../__fixtures__/blueprint-saves.js';
import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { cancelVerification, main, verify } from '../__fixtures__/integrations-ui.js';
import { BROKEN } from '../__fixtures__/scorecards-server.js';
import { navigateToExternal } from '../lib/navigate-away.js';
import { keepBlueprintDraft } from '../state/blueprint-draft.js';
import { resetSessionStores } from '../state/session-stores.js';

vi.mock('../lib/navigate-away.js', () => ({ navigateToExternal: vi.fn() }));

const KEY = 'tayzu.blueprintDraft';
const RETURNED = 'This is what you had written. It is not saved yet: press “Save”.';
const REAUTHORIZATION_URL = 'https://connect.visma.com/connect/authorize?client_id=tayzu&state=s1';
const WRITTEN = { ...SERVICE, title: { en: 'Written before' } };
const DRAFT = {
  organization: 'org_1',
  person: 'u_1',
  blueprint: 'service',
  version: 1,
  text: JSON.stringify(WRITTEN),
};

let server: BlueprintsServer;
let user: UserEvent;

const stored = (): string | null => window.sessionStorage.getItem(KEY);

const entriesOf = (storage: Storage): readonly (readonly [string, string])[] =>
  Array.from({ length: storage.length }, (_, index) => {
    const key = storage.key(index) ?? '';
    return [key, storage.getItem(key) ?? ''] as const;
  });

/** Everything that the browser keeps. */
const everythingStored = (): string =>
  [window.localStorage, window.sessionStorage].flatMap(entriesOf).flat().join('\n');

/** Lets what is pending happen, before counting. */
const settle = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

/** With Visma Connect: changes the title and presses "Save". Gives the button that leaves. */
async function saveWithVismaConnect(): Promise<HTMLElement> {
  server = createBlueprintsServer({ signInMethod: 'visma-connect' });
  server.fail(ROUTES.update, {
    ...STEP_UP,
    data: { reauthorizationUrl: REAUTHORIZATION_URL },
  });
  await openEditor(server);
  await changeTitle(user, 'Written before');
  await save(user);
  const dialog = await screen.findByRole('dialog', { name: 'Verify your identity' });
  return within(dialog).findByRole('button', { name: 'Continue with Visma Connect' });
}

beforeEach(() => {
  stubBrowser();
  window.sessionStorage.clear();
  vi.mocked(navigateToExternal).mockReset();
  user = userEvent.setup();
  server = createBlueprintsServer();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetSessionStores();
});

describe('A verification with a password and a code', () => {
  it('is asked over the page, and then the save is sent once more', async () => {
    server.fail(ROUTES.update, STEP_UP);
    await openEditor(server);
    await changeTitle(user, 'Services');
    await save(user);
    await verify(user);

    await expectSaved();
    const sent = { ...SERVICE, title: { en: 'Services' }, expectedVersion: 1 };
    expect(server.sentTo(ROUTES.update)).toEqual([sent, sent]);
  });

  it('keeps the draft on the page, and in no storage, when it is cancelled or the save fails', async () => {
    server.fail(ROUTES.update, STEP_UP);
    await openEditor(server);
    await changeTitle(user, 'Unrepeatable');
    await save(user);
    await cancelVerification(user);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(titleField()).toHaveValue('Unrepeatable');
    expect(everythingStored()).not.toContain('Unrepeatable');

    server.fail(ROUTES.update, BROKEN);
    await save(user);
    await findAlert('The blueprint could not be saved. Try again later.');
    expect(everythingStored()).not.toContain('Unrepeatable');
  });
});

describe('A verification with Visma Connect', () => {
  it('keeps the draft only when they leave, and shows it when they come back', async () => {
    const leave = await saveWithVismaConnect();
    expect(everythingStored()).not.toContain('Written before');

    const kept: (string | null)[] = [];
    vi.mocked(navigateToExternal).mockImplementation(() => {
      kept.push(stored());
    });
    await user.click(leave);
    expect(navigateToExternal).toHaveBeenCalledExactlyOnceWith(REAUTHORIZATION_URL);
    const { text, ...whose } = JSON.parse(kept[0] ?? '{}') as Record<string, unknown>;
    expect(whose).toEqual({
      organization: 'org_1',
      person: 'u_1',
      blueprint: 'service',
      version: 1,
      at: expect.anything() as unknown,
    });
    expect(JSON.parse(String(text))).toEqual(WRITTEN);

    // The browser loads the app again: only its storage is left.
    const left = entriesOf(window.sessionStorage);
    cleanup();
    resetSessionStores();
    for (const [key, value] of left) window.sessionStorage.setItem(key, value);
    server = createBlueprintsServer({ signInMethod: 'visma-connect' });
    const { history } = await renderCatalogApp('/step-up/complete', server);

    expect(await screen.findByText(RETURNED)).toBeVisible();
    expect(history.location.pathname).toBe(EDITOR_PATH);
    expect(titleField()).toHaveValue('Written before');
    expect(stored()).toBeNull();
    await settle();
    expect(server.writes()).toEqual([]);

    await save(user);
    await expectSaved();
    expect(server.sentTo(ROUTES.update)).toEqual([{ ...WRITTEN, expectedVersion: 1 }]);
  });

  it('keeps nothing when they do not leave', async () => {
    await saveWithVismaConnect();
    await cancelVerification(user);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(everythingStored()).not.toContain('Written before');
    expect(titleField()).toHaveValue('Written before');
    expect(navigateToExternal).not.toHaveBeenCalled();
  });

  it('keeps what was typed after "Save" too', async () => {
    server = createBlueprintsServer({ signInMethod: 'visma-connect' });
    server.fail(ROUTES.update, { ...STEP_UP, data: { reauthorizationUrl: REAUTHORIZATION_URL } });
    let release = (): void => undefined;
    const answered = new Promise<void>((resolve) => {
      release = resolve;
    });
    await openEditor({
      ...server,
      fetch: async (input, init) => {
        if (input.method === 'PUT') await answered;
        return server.fetch(input, init);
      },
    });
    await changeTitle(user, 'Written before');
    await save(user);
    await changeTitle(user, 'Typed later');
    release();
    await user.click(await screen.findByRole('button', { name: 'Continue with Visma Connect' }));

    const { text } = JSON.parse(stored() ?? '{}') as Record<string, unknown>;
    expect(JSON.parse(String(text))).toEqual({ ...SERVICE, title: { en: 'Typed later' } });
  });

  it('asks again before the page is left when they did not go', async () => {
    await user.click(await saveWithVismaConnect());
    await cancelVerification(user);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await user.click(main().getByRole('link', { name: 'Blueprints' }));

    expect(await screen.findByRole('dialog', { name: 'Leave without saving?' })).toBeVisible();
    expect(titleField()).toHaveValue('Written before');
  });

  it('leaves without a draft when the storage throws', async () => {
    const leave = await saveWithVismaConnect();
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('disabled', 'SecurityError');
    });
    await user.click(leave);

    expect(navigateToExternal).toHaveBeenCalledExactlyOnceWith(REAUTHORIZATION_URL);
    expect(titleField()).toHaveValue('Written before');
  });
});

describe('A draft that was kept', () => {
  it('is saved with the version that it comes from, also in strict mode', async () => {
    server = createBlueprintsServer({ version: 2 });
    keepBlueprintDraft(DRAFT);
    await openEditor(server, { strict: true });

    expect(await main().findByText(RETURNED)).toBeVisible();
    expect(titleField()).toHaveValue('Written before');
    expect(stored()).toBeNull();
    await save(user);

    await findAlert('Somebody else saved another version. Nothing was overwritten.');
    expect(server.sentTo(ROUTES.update)).toEqual([{ ...WRITTEN, expectedVersion: 1 }]);
  });

  it.each([
    ['another person', { person: 'u_2' }],
    ['another organization', { organization: 'org_2' }],
    ['another blueprint', { blueprint: 'library' }],
  ])('of %s is not shown, and is deleted', async (_name, whose) => {
    keepBlueprintDraft({ ...DRAFT, ...whose });
    await openEditor(server);
    await settle();

    expect(titleField()).toHaveValue('Service');
    expect(screen.queryByText(RETURNED)).not.toBeInTheDocument();
    expect(stored()).toBeNull();
  });
});
