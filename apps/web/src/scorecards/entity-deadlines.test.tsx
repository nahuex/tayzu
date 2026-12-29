/**
 * The deadlines of the rules and their exceptions, in the tab "Scorecards" of an entity (057 task
 * 5.1, design D4 to D6; delta spec scorecards, "A rule has a deadline" and "An exception gives more
 * time").
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { main } from '../__fixtures__/integrations-ui.js';
import {
  ANA,
  BROKEN,
  ENTITY_PATH,
  FORBIDDEN,
  ROUTES,
  TAKEN,
  createScorecardsServer,
  decidedBy,
  decisionRoute,
  entityDeadline,
  entityScorecardFixture,
  exceptionFixture,
  inDays,
  limited,
  refusedAt,
  type EntityDeadline,
  type RuleException,
  type ScorecardsServer,
} from '../__fixtures__/scorecards-server.js';
import { formatDate } from '../lib/format.js';

const SECOND = 1000;
const HAS_OWNER = {
  identifier: 'has-owner',
  title: 'Has an owner',
  level: 'Bronze',
  result: 'notPassed',
} as const;
const HAS_DOCS = {
  identifier: 'has-docs',
  title: 'Has docs',
  level: 'Bronze',
  result: 'passed',
} as const;

const ASK = 'Ask for an exception: Has an owner';
const ASK_ANY = /^Ask for an exception/;
const DIALOG = 'Exception for Has an owner';
const NO_REASON = 'Say why, in up to 1,000 characters.';
const NO_DATE = 'Choose a date after the one that the rule has, at most 365 days from now.';

let server: ScorecardsServer;

const inSeconds = (seconds: number): string =>
  new Date(Date.now() + seconds * SECOND).toISOString();
/** As a page says it, with one space where the format has another kind of space. */
const said = (moment: string, locale: 'en' | 'es' = 'en'): string =>
  formatDate(moment, locale).replaceAll(/\s+/g, ' ');

function prepare(
  deadlines: readonly EntityDeadline[],
  canAsk = false,
  rules: Parameters<typeof entityScorecardFixture>[0] = { rules: [HAS_OWNER, HAS_DOCS] },
): void {
  server = createScorecardsServer({
    ofEntity: [entityScorecardFixture(rules)],
    entityDeadlines: deadlines,
    canAsk,
  });
}

async function show(): Promise<void> {
  await renderCatalogApp(`${ENTITY_PATH}?tab=scorecards`, server);
  await screen.findByRole('heading', { level: 1, name: 'Payments' });
  await main().findByRole('region', { name: 'Production readiness' });
}

async function open(...given: Parameters<typeof prepare>): Promise<void> {
  prepare(...given);
  await show();
}

/** The item of the rule `title`, with all that is said about it. */
function ruleItem(title = 'Has an owner'): HTMLElement {
  const region = main().getByRole('region', { name: 'Production readiness' });
  const item = within(region).getByText(title).closest('li');
  if (item === null) throw new Error(`${title} is in no list`);
  return item;
}

/** Waits until the rule says `text`. */
async function expectSaid(text: string | RegExp, title?: string): Promise<void> {
  await waitFor(() => {
    expect(ruleItem(title)).toHaveTextContent(text);
  });
}

const withException = (change: Partial<RuleException>): EntityDeadline =>
  entityDeadline({ exception: exceptionFixture(change) });

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the date of a rule', () => {
  it.each([
    ['A rule breaks: how much is left', inDays(5), 'Due in 5 days'],
    ['less than a minute is left', inSeconds(45), 'Due in less than a minute'],
    ['it is late', inDays(-3), 'Late: it was due 2 days ago'],
    ['it is late since a moment ago', inSeconds(-20), 'Late: it was due just now'],
  ])('%s', async (_name, dueAt, text) => {
    await open([entityDeadline({ dueAt })]);

    await expectSaid(text);
    expect(ruleItem()).toHaveTextContent(said(dueAt));
    expect(within(ruleItem()).getByText('Not passed')).toBeVisible();
    // Only the rule that has it says it.
    expect(ruleItem('Has docs')).not.toHaveTextContent(/Due|Late/);
  });

  it('It is repaired: a rule with no date says nothing', async () => {
    await open([]);
    await waitFor(() => {
      expect(server.callsTo(ROUTES.entityDeadlines)).not.toEqual([]);
    });

    expect(ruleItem()).not.toHaveTextContent(/Due|Late|xception/);
  });

  it('is of its own scorecard, and not of another with the same rule', async () => {
    await open(
      [entityDeadline({ scorecard: 'security' }), entityDeadline({ rule: 'has-docs' })],
      false,
      {
        rules: [HAS_OWNER, { ...HAS_DOCS, result: 'notPassed' }],
      },
    );

    await expectSaid('Due in 5 days', 'Has docs');
    expect(ruleItem()).not.toHaveTextContent('Due');
  });

  it.each([BROKEN, FORBIDDEN])(
    'does not hide the scorecards when it cannot be loaded: $code',
    async (failure) => {
      prepare([entityDeadline()], true);
      server.fail(ROUTES.entityDeadlines, failure);
      await show();
      await waitFor(() => {
        expect(server.callsTo(ROUTES.entityDeadlines)).not.toEqual([]);
      });

      expect(within(ruleItem()).getByText('Not passed')).toBeVisible();
      expect(within(ruleItem('Has docs')).getByText('Passed')).toBeVisible();
      expect(main().queryByRole('button', { name: ASK_ANY })).not.toBeInTheDocument();
    },
  );

  it('does not hold up the scorecards while it arrives', async () => {
    prepare([entityDeadline()]);
    const release = server.hold(ROUTES.entityDeadlines);
    await show();
    expect(within(ruleItem()).getByText('Not passed')).toBeVisible();

    release();
    await expectSaid('Due in 5 days');
  });
});

describe('the exception of a rule', () => {
  it.each([
    ['waiting', 'An exception waits for an answer, until'],
    ['approved', 'With an exception until'],
    ['rejected', 'The exception was refused. It was until'],
    ['withdrawn', 'The exception was withdrawn. It was until'],
    ['revoked', 'The exception was taken back. It was until'],
    ['ended', 'The exception is over. It was until'],
  ] as const)('says that it is %s, and its end', async (state, text) => {
    const until = inDays(60);
    await open([withException({ state, until })]);

    await expectSaid(`${text} ${said(until)}`);
    // The level does not change: the rule is still not passed.
    expect(within(ruleItem()).getByText('Not passed')).toBeVisible();
  });

  it('is said of a rule that is passed and has no date', async () => {
    const until = inDays(60);
    const exception = exceptionFixture({ rule: 'has-docs', state: 'approved', until });
    await open([{ scorecard: 'production-readiness', rule: 'has-docs', exception }], true);

    await expectSaid(`With an exception until ${said(until)}`, 'Has docs');
    expect(within(ruleItem('Has docs')).getByText('Passed')).toBeVisible();
    expect(ruleItem('Has docs')).not.toHaveTextContent(/Due|Late/);
    expect(main().queryByRole('button', { name: ASK_ANY })).not.toBeInTheDocument();
  });

  it('has the reason with its lines', async () => {
    await open([withException({ reason: 'No team yet.\nThere is one in May.' })]);

    const reason = await within(ruleItem()).findByText(/No team yet\./);
    expect(reason.textContent).toContain('No team yet.\nThere is one in May.');
    expect(reason).toHaveClass(/whitespace-pre-(wrap|line)/);
  });

  const PROGRAM = { type: 'agent', id: 'agent_77', name: null } as const;
  const GONE = { type: 'user', id: 'u_77', name: null } as const;

  it.each<readonly [string, Partial<RuleException>, string]>([
    ['who asked', { askedBy: ANA }, 'Asked by Ana Ruiz'],
    ['for whom', { askedBy: PROGRAM, askedFor: ANA }, 'Asked by a program for Ana Ruiz'],
    [
      'that who asked is not here any more',
      { askedBy: GONE },
      'Asked by somebody who is not here any more',
    ],
    [
      'that the person of a program is not here any more',
      { askedBy: PROGRAM, askedFor: GONE },
      'Asked by a program for somebody who is not here any more',
    ],
    [
      'that nobody knows who is behind a program',
      { askedBy: PROGRAM, isPersonKnown: false },
      'A program asked for it. Tayzu does not know who is behind.',
    ],
    [
      'my own name, also when the API does not have it',
      { askedBy: { type: 'user', id: 'u_1', name: null } },
      'Asked by Mia Moreno',
    ],
    ['who decided', { state: 'approved', ...decidedBy(ANA) }, 'Decided by Ana Ruiz'],
    [
      'that who decided is not here any more',
      { state: 'rejected', ...decidedBy(GONE) },
      'Decided by somebody who is not here any more',
    ],
  ])('says %s, and never an id or an email', async (_what, change, text) => {
    await open([withException(change)]);

    await expectSaid(text);
    expect(ruleItem()).not.toHaveTextContent(/u_\d|agent_77|@/);
  });
});

describe('who may ask for an exception', () => {
  const askButton = () => within(ruleItem()).queryByRole('button', { name: ASK });

  it.each(['rejected', 'withdrawn', 'revoked', 'ended'] as const)(
    'can after one that is %s',
    async (state) => {
      await open([withException({ state })], true);

      await expectSaid('It was until');
      expect(askButton()).toBeEnabled();
    },
  );

  it.each<readonly [string, EntityDeadline, boolean]>([
    ['who may not edit the entity', entityDeadline(), false],
    ['one that waits', withException({ state: 'waiting' }), true],
    ['one that is approved', withException({ state: 'approved' }), true],
  ])('is offered nothing with %s', async (_what, deadline, canAsk) => {
    await open([deadline], canAsk);

    await expectSaid('Due in 5 days');
    expect(main().queryByRole('button', { name: ASK_ANY })).not.toBeInTheDocument();
  });

  it('is offered it only for the rule that has a date', async () => {
    await open([entityDeadline()], true, {
      rules: [HAS_OWNER, { ...HAS_DOCS, result: 'notPassed' }],
    });

    await waitFor(() => {
      expect(askButton()).toBeEnabled();
    });
    expect(main().getAllByRole('button', { name: ASK_ANY })).toHaveLength(1);
  });
});

describe('asking for an exception', () => {
  const findDialog = () => screen.findByRole('dialog', { name: DIALOG });
  const reasonField = () => within(screen.getByRole('dialog')).getByLabelText('Why');
  const untilField = () => within(screen.getByRole('dialog')).getByLabelText('Until when');

  /** What a person writes in a control of the browser for a moment that is `days` from now. */
  function localTime(days: number): string {
    const moment = new Date(inDays(days));
    const local = new Date(moment.getTime() - moment.getTimezoneOffset() * 60 * SECOND);
    return local.toISOString().slice(0, 16);
  }

  async function openDialog(user: UserEvent): Promise<void> {
    await user.click(await main().findByRole('button', { name: ASK }));
    await findDialog();
  }

  function fill(reason: string, until: string): void {
    fireEvent.change(reasonField(), { target: { value: reason } });
    fireEvent.change(untilField(), { target: { value: until } });
  }

  const send = (user: UserEvent): Promise<void> =>
    user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Ask' }));

  it('opens a dialog with the focus in the reason, and Esc closes it', async () => {
    const user = userEvent.setup();
    const dueAt = inDays(5);
    await open([entityDeadline({ dueAt })], true);
    await openDialog(user);

    expect(reasonField()).toHaveFocus();
    expect(await findDialog()).toHaveAccessibleDescription(/it cannot be you/);
    expect(untilField()).toHaveAccessibleDescription(expect.stringContaining(said(dueAt)));

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(main().getByRole('button', { name: ASK })).toHaveFocus();
    expect(server.callsTo(ROUTES.ask)).toEqual([]);
  });

  it.each([
    ['an empty reason', '', 60, 'Why', NO_REASON],
    ['a reason of spaces', '  \n ', 60, 'Why', NO_REASON],
    ['no date', 'No team yet', undefined, 'Until when', NO_DATE],
    ['a date before the one of the rule', 'No team yet', 3, 'Until when', NO_DATE],
  ])('does not send %s', async (_what, reason, days, label, text) => {
    const user = userEvent.setup();
    await open([entityDeadline()], true);
    await openDialog(user);
    fill(reason, days === undefined ? '' : localTime(days));
    await send(user);

    const wrong = within(await findDialog()).getByLabelText(label);
    await waitFor(() => {
      expect(wrong).toBeInvalid();
    });
    expect(wrong).toHaveAccessibleDescription(expect.stringContaining(text));
    expect(wrong).toHaveFocus();
    expect(server.callsTo(ROUTES.ask)).toEqual([]);
  });

  it('sends the rule, the reason and the moment, and then says that it waits', async () => {
    const user = userEvent.setup();
    await open([entityDeadline()], true);
    await openDialog(user);
    const until = localTime(60);
    fill('No team yet.\nThere is one in May.', until);
    const asked = server.callsTo(ROUTES.entityDeadlines).length;
    await send(user);

    await expectSaid('An exception waits for an answer, until');
    const moment = new Date(until).toISOString();
    expect(server.sentTo(ROUTES.ask)).toEqual([
      {
        scorecard: 'production-readiness',
        rule: 'has-owner',
        reason: 'No team yet.\nThere is one in May.',
        until: moment,
      },
    ]);
    expect(server.callsTo(ROUTES.entityDeadlines).length).toBeGreaterThan(asked);
    expect(ruleItem()).toHaveTextContent(said(moment));
    expect(ruleItem()).toHaveTextContent('Asked by Mia Moreno');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // The button that opened it is gone, so the focus is on what took its place.
    expect(main().queryByRole('button', { name: ASK })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(ruleItem()).toContainElement(document.activeElement as HTMLElement);
    });
  });

  it('cannot be sent twice or closed while it is sent', async () => {
    const user = userEvent.setup();
    await open([entityDeadline()], true);
    await openDialog(user);
    fill('No team yet', localTime(60));
    const release = server.hold(ROUTES.ask);
    await send(user);

    const dialog = within(await findDialog());
    await waitFor(() => {
      expect(dialog.getByRole('button', { name: 'Ask' })).toBeDisabled();
    });
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeVisible();

    release();
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(server.callsTo(ROUTES.ask)).toHaveLength(1);
  });

  it.each([
    ['/until', 'Until when', NO_DATE],
    ['/reason', 'Why', NO_REASON],
  ])('says it in the field when the API refuses %s', async (path, label, text) => {
    const user = userEvent.setup();
    await open([entityDeadline()], true);
    await openDialog(user);
    fill('No team yet', localTime(60));
    server.fail(ROUTES.ask, refusedAt(path));
    await send(user);

    const wrong = within(await findDialog()).getByLabelText(label);
    await waitFor(() => {
      expect(wrong).toBeInvalid();
    });
    expect(wrong).toHaveAccessibleDescription(expect.stringContaining(text));
    await waitFor(() => {
      expect(wrong).toHaveFocus();
    });
    expect(reasonField()).toHaveValue('No team yet');
  });

  it.each([
    ['somebody asked first', TAKEN, 'Somebody already asked for an exception of this rule.'],
    [
      'too many wait',
      limited('ruleException.maxWaitingPerAsker'),
      'Too many exceptions wait for an answer. Try again when some of them have one.',
    ],
    [
      'the rule has no date any more',
      refusedAt('/rule'),
      'This rule has no date to change now. Reload the page.',
    ],
    ['it is not allowed', FORBIDDEN, 'You do not have permission to do this.'],
    ['the API fails', BROKEN, 'It could not be saved. Try again later.'],
  ])('says that %s, and keeps what was written', async (_what, failure, text) => {
    const user = userEvent.setup();
    await open([entityDeadline()], true);
    await openDialog(user);
    fill('No team yet', localTime(60));
    server.fail(ROUTES.ask, failure);
    await send(user);

    expect(await within(await findDialog()).findByRole('alert')).toHaveTextContent(text);
    expect(reasonField()).toHaveValue('No team yet');
  });
});

describe('withdrawing an exception', () => {
  it('is offered only to who may do it', async () => {
    await open([withException({ canWithdraw: false })]);

    await expectSaid('An exception waits for an answer');
    expect(main().queryByRole('button', { name: /^Withdraw/ })).not.toBeInTheDocument();
  });

  it('says that it was withdrawn, with the focus there, and it can be asked again', async () => {
    const user = userEvent.setup();
    await open([withException({ canWithdraw: true })], true);
    await user.click(await main().findByRole('button', { name: /^Withdraw/ }));

    await expectSaid('The exception was withdrawn.');
    expect(server.callsTo(decisionRoute('withdraw'))).toHaveLength(1);
    await waitFor(() => {
      expect(document.activeElement).toHaveTextContent('The exception was withdrawn.');
    });
    expect(ruleItem()).toContainElement(document.activeElement as HTMLElement);
    expect(main().getByRole('button', { name: ASK })).toBeEnabled();
  });
});

it('says all of it in Spanish', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  const user = userEvent.setup();
  const [dueAt, until] = [inDays(5), inDays(60)];
  const exception = exceptionFixture({
    state: 'rejected',
    until,
    askedBy: { type: 'user', id: 'u_77', name: null },
    ...decidedBy(ANA),
  });
  await open([entityDeadline({ dueAt, exception })], true);

  await expectSaid('Vence dentro de 5 días');
  expect(ruleItem()).toHaveTextContent(said(dueAt, 'es'));
  expect(ruleItem()).toHaveTextContent(
    `La excepción se rechazó. Era hasta el ${said(until, 'es')}`,
  );
  expect(ruleItem()).toHaveTextContent('La pidió alguien que ya no está');
  expect(ruleItem()).toHaveTextContent('Decidió Ana Ruiz');

  await user.click(main().getByRole('button', { name: 'Pedir una excepción: Has an owner' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Excepción para Has an owner' }));
  await user.click(dialog.getByRole('button', { name: 'Pedir' }));
  expect(await dialog.findByText('Di por qué, en hasta 1.000 caracteres.')).toBeVisible();
  expect(dialog.getByLabelText('Hasta cuándo')).toBeVisible();
});
