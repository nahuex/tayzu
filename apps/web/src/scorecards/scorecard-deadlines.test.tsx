/**
 * "Deadlines" and "Exceptions" in the page of a scorecard (057 task 5.2, design D4 to D6; delta spec
 * scorecards, "What is late is seen" and "An exception gives more time").
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { main } from '../__fixtures__/integrations-ui.js';
import {
  ANA,
  BROKEN,
  CLOSED,
  DEFINITION,
  ENTITY_PATH,
  FORBIDDEN,
  PAYMENTS,
  RATE_LIMITED,
  ROUTES,
  SCORECARD_PATH,
  createScorecardsServer,
  decidedBy,
  decisionRoute,
  inDays,
  listedDeadline,
  listedException,
  scorecardFixture,
  type DeadlineOptions,
  type ListedException,
  type ScorecardsServer,
} from '../__fixtures__/scorecards-server.js';
import { formatDate } from '../lib/format.js';

const DATED = scorecardFixture({
  rules: DEFINITION.rules.map((rule) => ({ ...rule, deadline: { days: 30 } })),
});
const BILLING = { identifier: 'billing', title: 'Billing' };
const LATE = listedDeadline({ dueAt: inDays(-3) });
const LATER = listedDeadline({ entity: BILLING, rule: 'has-docs' });

let server: ScorecardsServer;

const said = (moment: string, locale: 'en' | 'es' = 'en'): string =>
  formatDate(moment, locale).replaceAll(/\s+/g, ' ');

function prepare(options: DeadlineOptions & { readonly pageCap?: number } = {}): void {
  server = createScorecardsServer({ scorecards: [DATED], ...options });
}

async function show(): Promise<void> {
  await renderCatalogApp(SCORECARD_PATH, server);
  await screen.findByRole('heading', { level: 1, name: 'Production readiness' });
}

async function open(options?: Parameters<typeof prepare>[0]): Promise<void> {
  prepare(options);
  await show();
}

/** Opens the page with these exceptions, for who may see them. */
const openWith = (...exceptions: readonly ListedException[]): Promise<void> =>
  open({ exceptions, canListExceptions: true });

const findRegion = async (name: string) => within(await main().findByRole('region', { name }));

/** The texts of the items of the region `name`, once it has `count`. */
async function itemsOf(name: string, count: number): Promise<HTMLElement[]> {
  const region = await findRegion(name);
  await waitFor(() => {
    expect(region.queryAllByRole('listitem')).toHaveLength(count);
  });
  return region.getAllByRole('listitem');
}

/** The only exception. */
async function findException(): Promise<HTMLElement> {
  const [item] = await itemsOf('Exceptions', 1);
  return item as HTMLElement;
}

const click = async (user: UserEvent, name: RegExp): Promise<void> => {
  await user.click(within(await findException()).getByRole('button', { name }));
};

/** The exception says `text`, and has the focus there. */
async function expectState(text: string): Promise<void> {
  await waitFor(async () => {
    expect(await findException()).toHaveTextContent(text);
  });
  await waitFor(() => {
    expect(document.activeElement).toHaveTextContent(text);
  });
  expect(await findException()).toContainElement(document.activeElement as HTMLElement);
}

async function expectButtons(names: readonly RegExp[]): Promise<void> {
  const item = within(await findException());
  const all = [/^Approve/, /^Refuse/, /^Take back/, /^Withdraw/];
  for (const name of all) {
    const wanted = names.some((given) => given.source === name.source);
    expect(item.queryAllByRole('button', { name }), name.source).toHaveLength(wanted ? 1 : 0);
  }
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('has neither of them when no rule has a deadline', async () => {
  server = createScorecardsServer({ canListExceptions: true, deadlines: [LATE] });
  await show();

  await findRegion('Levels');
  await findRegion('Rules');
  for (const name of ['Deadlines', 'Exceptions']) {
    expect(main().queryByRole('region', { name })).not.toBeInTheDocument();
  }
});

describe('Deadlines', () => {
  it('has the entities in the order of the API, with their rule and their date', async () => {
    const until = inDays(90);
    const third = listedDeadline({
      entity: { identifier: 'search', title: 'Search' },
      dueAt: until,
      exception: { state: 'approved', until },
    });
    await open({ deadlines: [LATE, LATER, third] });

    const items = await itemsOf('Deadlines', 3);
    const wanted = [
      ['Payments', ENTITY_PATH, 'Has an owner', 'Late: it was due 2 days ago', LATE.dueAt],
      ['Billing', '/catalog/service/billing', 'Has docs', 'Due in 5 days', LATER.dueAt],
      ['Search', '/catalog/service/search', 'Has an owner', 'Due in 90 days', until],
    ] as const;
    for (const [index, [title, path, rule, text, dueAt]] of wanted.entries()) {
      const item = items[index] as HTMLElement;
      const link = within(item).getByRole('link', { name: new RegExp(title) });
      expect(link).toHaveAttribute('href', `${path}?tab=scorecards`);
      for (const part of [rule, text, said(dueAt)]) expect(item).toHaveTextContent(part);
    }
    expect(items[2]).toHaveTextContent(`With an exception until ${said(until)}`);
    expect(items[0]).not.toHaveTextContent('xception');
  });

  const lastAsked = (): readonly (string | null)[] => {
    const search = server.callsTo(ROUTES.deadlines).at(-1)?.search;
    // `false` is the same as nothing.
    return ['late', 'mine'].map((name) => (search?.get(name) === 'true' ? 'true' : null));
  };

  it('has two filters, which the API applies', async () => {
    const user = userEvent.setup();
    await open({ deadlines: [LATE, LATER], mine: ['billing'] });
    await itemsOf('Deadlines', 2);
    expect(lastAsked()).toEqual([null, null]);
    const region = await findRegion('Deadlines');
    const late = region.getByRole('checkbox', { name: 'What is late' });
    const mine = region.getByRole('checkbox', { name: 'The entities of my teams' });

    await user.click(late);
    expect((await itemsOf('Deadlines', 1))[0]).toHaveTextContent('Payments');
    expect(lastAsked()).toEqual(['true', null]);

    await user.click(mine);
    expect(await region.findByText('There is nothing like this.')).toBeVisible();
    expect(lastAsked()).toEqual(['true', 'true']);

    await user.click(late);
    expect((await itemsOf('Deadlines', 1))[0]).toHaveTextContent('Billing');
    expect(lastAsked()).toEqual([null, 'true']);

    await user.click(mine);
    await itemsOf('Deadlines', 2);
  });

  it('says that nothing has a date', async () => {
    await open();

    const region = await findRegion('Deadlines');
    expect(await region.findByText('Nothing has to be repaired before a date.')).toBeVisible();
    expect(region.queryByRole('listitem')).not.toBeInTheDocument();
  });

  it('shows more of them', async () => {
    const user = userEvent.setup();
    await open({ deadlines: [LATE, LATER], pageCap: 1 });
    await itemsOf('Deadlines', 1);
    const region = await findRegion('Deadlines');

    await user.click(region.getByRole('button', { name: 'Show more' }));

    const items = await itemsOf('Deadlines', 2);
    expect(items[0]).toHaveTextContent('Payments');
    expect(items[1]).toHaveTextContent('Billing');
    expect(server.callsTo(ROUTES.deadlines).at(-1)?.search.get('cursor')).toBe('1');
    expect(region.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  it('says that they could not be loaded, and the rest of the page stays', async () => {
    prepare();
    server.fail(ROUTES.deadlines, BROKEN);
    await show();

    const alert = await main().findByRole('alert');
    expect(alert).toHaveTextContent('The deadlines could not be loaded. Try again later.');
    expect(main().queryByText('Nothing has to be repaired before a date.')).toBeNull();
    expect(await main().findByRole('region', { name: 'Levels' })).toBeVisible();
  });
});

describe('Exceptions', () => {
  it('are not there for who may not list them', async () => {
    await open({ deadlines: [LATE], exceptions: [listedException()] });

    await itemsOf('Deadlines', 1);
    expect(main().queryByRole('region', { name: 'Exceptions' })).not.toBeInTheDocument();
    expect(server.callsTo(ROUTES.exceptions)).toEqual([]);
  });

  it('says that nobody asked for one, and who decides', async () => {
    await openWith();

    const region = await findRegion('Exceptions');
    expect(await region.findByText('Nobody asked for one yet.')).toBeVisible();
    expect(
      region.getByText(/An administrator or a moderator decides, and never who asked for it\./),
    ).toBeVisible();
  });

  it('has each one with its entity, its rule, its reason and who asked', async () => {
    const until = inDays(60);
    const over = listedException({
      id: 'ex_2',
      entity: BILLING,
      rule: 'has-docs',
      state: 'rejected',
      ...decidedBy(ANA),
    });
    await openWith(listedException({ until, canDecide: true }), over);

    const [first, second] = await itemsOf('Exceptions', 2);
    const link = within(first as HTMLElement).getByRole('link', { name: /Payments/ });
    expect(link).toHaveAttribute('href', `${ENTITY_PATH}?tab=scorecards`);
    for (const part of [
      'Has an owner',
      `An exception waits for an answer, until ${said(until)}`,
      'The team is being formed',
      'Asked by Ana Ruiz',
    ]) {
      expect(first).toHaveTextContent(part);
    }
    for (const part of [
      'Billing',
      'Has docs',
      'The exception was refused',
      'Decided by Ana Ruiz',
    ]) {
      expect(second).toHaveTextContent(part);
    }
    expect(within(second as HTMLElement).queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows more of them', async () => {
    const user = userEvent.setup();
    await open({
      canListExceptions: true,
      exceptions: [listedException(), listedException({ id: 'ex_2', entity: BILLING })],
      pageCap: 1,
    });
    await itemsOf('Exceptions', 1);

    const region = await findRegion('Exceptions');
    await user.click(region.getByRole('button', { name: 'Show more' }));

    expect((await itemsOf('Exceptions', 2))[1]).toHaveTextContent('Billing');
    expect(server.callsTo(ROUTES.exceptions).at(-1)?.search.get('cursor')).toBe('1');
  });

  it('More time: one that is approved, and the entity is not late any more', async () => {
    const user = userEvent.setup();
    await open({
      canListExceptions: true,
      deadlines: [LATE],
      exceptions: [listedException({ canDecide: true })],
    });
    expect((await itemsOf('Deadlines', 1))[0]).toHaveTextContent('Late');
    await findException();
    await expectButtons([/^Approve/, /^Refuse/]);

    await click(user, /^Approve/);

    await expectState('With an exception until');
    expect(server.callsTo(decisionRoute('approve'))).toHaveLength(1);
    await expectButtons([/^Take back/]);
    await waitFor(async () => {
      expect((await itemsOf('Deadlines', 1))[0]).toHaveTextContent('Due in 60 days');
    });
    expect((await itemsOf('Deadlines', 1))[0]).not.toHaveTextContent('Late');
  });

  it('refuses one', async () => {
    const user = userEvent.setup();
    await openWith(listedException({ canDecide: true }));

    await click(user, /^Refuse/);

    await expectState('The exception was refused.');
    expect(server.callsTo(decisionRoute('reject'))).toHaveLength(1);
    expect(server.callsTo(decisionRoute('approve'))).toEqual([]);
    await expectButtons([]);
  });

  describe('taking back one that is approved', () => {
    const findConfirm = async () =>
      within(await screen.findByRole('dialog', { name: 'Take back this exception?' }));

    it('asks first, and sends nothing when the person cancels', async () => {
      const user = userEvent.setup();
      await openWith(listedException({ state: 'approved', canDecide: true }));
      await expectButtons([/^Take back/]);
      await click(user, /^Take back/);

      const dialog = await findConfirm();
      expect(dialog.getByText(/The rule has its own date again\./)).toBeVisible();
      await user.click(dialog.getByRole('button', { name: 'Cancel' }));

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(server.callsTo(decisionRoute('revoke'))).toEqual([]);
      const item = within(await findException());
      expect(item.getByRole('button', { name: /^Take back/ })).toHaveFocus();
    });

    it('says that it was taken back', async () => {
      const user = userEvent.setup();
      await openWith(listedException({ state: 'approved', canDecide: true }));
      await click(user, /^Take back/);
      await user.click((await findConfirm()).getByRole('button', { name: 'Take back' }));

      await expectState('The exception was taken back.');
      expect(server.callsTo(decisionRoute('revoke'))).toHaveLength(1);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await expectButtons([]);
    });
  });

  it('Their own: who asked cannot approve it, and can withdraw it', async () => {
    const user = userEvent.setup();
    const askedBy = { type: 'user', id: 'u_1', name: 'Mia Moreno' } as const;
    await openWith(listedException({ askedBy, canWithdraw: true }));
    await findException();
    await expectButtons([/^Withdraw/]);

    await click(user, /^Withdraw/);
    await expectState('The exception was withdrawn.');
    expect(server.callsTo(decisionRoute('withdraw'))).toHaveLength(1);
  });

  it('Another request: says that it does not wait any more, and reads them again', async () => {
    const user = userEvent.setup();
    await openWith(listedException({ canDecide: true }));
    await findException();
    const asked = server.callsTo(ROUTES.exceptions).length;
    server.fail(decisionRoute('approve'), CLOSED);
    server.changeException('ex_1', { state: 'withdrawn', canDecide: false });

    await click(user, /^Approve/);

    expect(await main().findByRole('alert')).toHaveTextContent(
      'It does not wait for this any more: somebody decided first, or it ended.',
    );
    await waitFor(async () => {
      expect(await findException()).toHaveTextContent('The exception was withdrawn.');
    });
    expect(server.callsTo(ROUTES.exceptions).length).toBeGreaterThan(asked);
    await expectButtons([]);
    // It is still said after the list arrived.
    expect(main().getByRole('alert')).toHaveTextContent('It does not wait for this any more');
  });

  it.each([
    [BROKEN, 'It could not be saved. Try again later.'],
    [FORBIDDEN, 'You do not have permission to do this.'],
    [RATE_LIMITED, 'Too many requests. Wait a moment and try again.'],
  ])('says that it could not be decided: $code', async (failure, text) => {
    const user = userEvent.setup();
    await openWith(listedException({ canDecide: true }));
    server.fail(decisionRoute('reject'), failure);

    await click(user, /^Refuse/);

    expect(await main().findByRole('alert')).toHaveTextContent(text);
    expect(await findException()).toHaveTextContent('An exception waits for an answer');
    await waitFor(async () => {
      expect(within(await findException()).getByRole('button', { name: /^Refuse/ })).toBeEnabled();
    });
  });

  it('cannot be decided twice while it is sent', async () => {
    const user = userEvent.setup();
    await openWith(listedException({ canDecide: true }));
    const release = server.hold(decisionRoute('approve'));
    await click(user, /^Approve/);

    const item = within(await findException());
    await waitFor(() => {
      expect(item.getByRole('button', { name: /^Approve/ })).toBeDisabled();
    });
    expect(item.getByRole('button', { name: /^Refuse/ })).toBeDisabled();

    release();
    await expectState('With an exception until');
    expect(server.callsTo(decisionRoute('approve'))).toHaveLength(1);
  });

  it('says that they could not be loaded', async () => {
    prepare({ canListExceptions: true, deadlines: [LATE] });
    server.fail(ROUTES.exceptions, BROKEN);
    await show();

    expect(await main().findByRole('alert')).toHaveTextContent(
      'The exceptions could not be loaded. Try again later.',
    );
    await itemsOf('Deadlines', 1);
    expect(main().queryByText('Nobody asked for one yet.')).not.toBeInTheDocument();
  });
});

it('says both in Spanish', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  const until = inDays(60);
  await open({
    canListExceptions: true,
    deadlines: [LATE],
    exceptions: [listedException({ until, canDecide: true, entity: PAYMENTS })],
  });

  expect((await itemsOf('Plazos', 1))[0]).toHaveTextContent('Atrasada: venció hace 2 días');
  const region = await findRegion('Plazos');
  for (const name of ['Lo atrasado', 'Las entidades de mis equipos']) {
    expect(region.getByRole('checkbox', { name })).not.toBeChecked();
  }
  const [item] = await itemsOf('Excepciones', 1);
  expect(item).toHaveTextContent(`Una excepción espera respuesta, hasta el ${said(until, 'es')}`);
  expect(item).toHaveTextContent('La pidió Ana Ruiz');
  for (const name of [/^Aprobar/, /^Rechazar/]) {
    expect(within(item as HTMLElement).getByRole('button', { name })).toBeEnabled();
  }
});
