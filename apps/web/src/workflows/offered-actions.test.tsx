/**
 * Where a form is offered (010 task 5.4, design D6; delta spec catalog-ui-core, "Launching from
 * where the work is"): on the page of an entity, next to its table, and in the list of workflows.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { entityFixture, renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, findButton, main } from '../__fixtures__/integrations-ui.js';
import {
  REASON,
  findDanger,
  launched,
  launches,
  openerOf,
  pause,
} from '../__fixtures__/workflow-forms.js';
import {
  BROKEN,
  LIST_PATH,
  ROUTES,
  createWorkflowsServer,
  inputFixture,
  triggerFixture,
  workflowFixture,
  type TriggerFixture,
  type WorkflowFixture,
} from '../__fixtures__/workflows-server.js';

const ENTITY_PATH = '/catalog/service/checkout';
const TABLE_PATH = '/catalog/service';

const SERVICE = inputFixture('service', 'The service', {
  reference: { type: 'entity', blueprint: 'service' },
});
const onEntity: TriggerFixture['offers'] = [
  { on: 'entity', blueprint: 'service', input: 'service' },
];
const onCreate: TriggerFixture['offers'] = [{ on: 'create', blueprint: 'service' }];

const offered = (change: Partial<TriggerFixture> = {}): TriggerFixture =>
  triggerFixture({ inputs: [SERVICE, REASON], offers: onEntity, ...change });

let server: ReturnType<typeof createWorkflowsServer>;

async function open(path: string, workflows: readonly WorkflowFixture[]) {
  server = createWorkflowsServer({
    role: 'member',
    workflows,
    entities: [entityFixture('service', 'checkout', 'Checkout API')],
  });
  const app = await renderCatalogApp(path, server);
  await screen.findByRole('main');
  await main().findByRole('heading', { level: 1 });
  return app;
}

const openWith = (path: string, ...triggers: readonly TriggerFixture[]) =>
  open(path, [workflowFixture({ triggers: [...triggers] })]);

/** The blueprints that the workflows were asked for. */
const askedFor = (): readonly (string | null)[] =>
  server
    .callsTo(ROUTES.list)
    .map(({ search }) => search.get('offeredFor'))
    .filter((blueprint) => blueprint !== null);

/** Opens the menu `name`, chooses `item`, and gives the dialog that it opens. */
async function choose(user: UserEvent, name: string, item: string) {
  await user.click(await findButton(name));
  await user.click(await screen.findByRole('menuitem', { name: item }));
  return within(await screen.findByRole('dialog'));
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('"Actions" on the page of an entity', () => {
  it('From a service: the form has that service, and is launched from there', async () => {
    const user = userEvent.setup();
    const { history } = await openWith(ENTITY_PATH, offered());

    const dialog = await choose(user, 'Actions', 'Deploy a service');
    expect(askedFor()).toContain('service');
    expect(openerOf('The service', dialog)).toHaveTextContent('Checkout API');
    await user.type(dialog.getByRole('textbox', { name: 'Reason' }), 'a fix');
    expect(launches(server)).toEqual([]);
    await user.click(dialog.getByRole('button', { name: 'Run' }));

    expect(await launched(server, history)).toEqual({ service: 'checkout', reason: 'a fix' });
  });

  it('has each trigger that is offered, with its text, its title or the one of the workflow', async () => {
    const user = userEvent.setup();
    await open(ENTITY_PATH, [
      workflowFixture({
        triggers: [
          offered({ title: 'Deploy again', openText: 'Ship it' }),
          offered({ identifier: 'second', title: 'Roll back', isListed: false }),
          offered({ identifier: 'third', title: 'Only to create', offers: onCreate }),
          offered({ identifier: 'fourth', title: 'Nowhere', offers: [] }),
        ],
      }),
      workflowFixture({ identifier: 'restart', title: 'Restart it', triggers: [offered()] }),
    ]);
    await user.click(await findButton('Actions'));
    await screen.findByRole('menu');

    const names = screen.getAllByRole('menuitem').map(({ textContent }) => textContent);
    expect(names.toSorted()).toEqual(['Restart it', 'Roll back', 'Ship it']);
  });

  it('gives the focus back when the form is closed', async () => {
    const user = userEvent.setup();
    await openWith(ENTITY_PATH, offered());
    await choose(user, 'Actions', 'Deploy a service');
    await user.keyboard('{Escape}');

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(button('Actions')).toHaveFocus();
    expect(launches(server)).toEqual([]);
  });

  it('asks before something dangerous starts', async () => {
    const user = userEvent.setup();
    const { history } = await openWith(
      ENTITY_PATH,
      offered({ inputs: [SERVICE], variant: 'alert', launchText: 'Destroy it' }),
    );
    const dialog = await choose(user, 'Actions', 'Deploy a service');
    await user.click(dialog.getByRole('button', { name: 'Destroy it' }));
    const danger = await findDanger();
    expect(launches(server)).toEqual([]);
    await user.click(danger.getByRole('button', { name: /^(Destroy it|Run)$/ }));

    expect(await launched(server, history)).toEqual({ service: 'checkout' });
  });

  it('says that they could not be read', async () => {
    server = createWorkflowsServer({
      role: 'member',
      entities: [entityFixture('service', 'checkout', 'Checkout API')],
    });
    server.fail(ROUTES.list, BROKEN);
    await renderCatalogApp(ENTITY_PATH, server);

    expect(await screen.findByText('The actions could not be read.')).toBeVisible();
    expect(main().getByRole('heading', { level: 1, name: 'Checkout API' })).toBeVisible();
  });
});

describe('"Create" on the table of a blueprint', () => {
  it('has the ones that are offered when one is created', async () => {
    const user = userEvent.setup();
    const { history } = await openWith(
      TABLE_PATH,
      offered({ title: 'Of an entity' }),
      triggerFixture({
        identifier: 'new',
        title: 'New service',
        inputs: [REASON],
        offers: onCreate,
      }),
    );
    await user.click(await findButton('Create'));
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: 'Of an entity' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'New service' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByRole('textbox', { name: 'Reason' }), 'a new team');
    await user.click(dialog.getByRole('button', { name: 'Run' }));

    expect(await launched(server, history)).toEqual({ reason: 'a new team' });
    expect(launches(server)[0]).toMatchObject({ trigger: 'new' });
  });
});

describe('a place where nothing is offered', () => {
  it.each([
    ['"Actions" when nothing is', ENTITY_PATH, 'Actions', []],
    ['"Actions" when it is only to create one', ENTITY_PATH, 'Actions', onCreate],
    ['"Create" when nothing is', TABLE_PATH, 'Create', []],
    ['"Create" when it is only on an entity', TABLE_PATH, 'Create', onEntity],
  ])('has no %s', async (_what, path, name, offers) => {
    await openWith(path, offered({ offers }));
    await waitFor(() => {
      expect(askedFor()).toContain('service');
    });
    await pause();

    expect(main().queryByRole('button', { name })).not.toBeInTheDocument();
  });
});

describe('a workflow that is not in the list', () => {
  const workflows = [
    workflowFixture({
      identifier: 'hidden',
      title: 'Not listed',
      triggers: [triggerFixture({ isListed: false })],
    }),
    workflowFixture({
      title: 'Listed once',
      triggers: [
        triggerFixture({ isListed: false }),
        triggerFixture({ identifier: 'second', isListed: true }),
      ],
    }),
  ];

  it.each([
    ['is not shown to who only launches', 'member', false],
    ['is shown to an administrator', 'admin', true],
  ] as const)('%s', async (_what, role, isShown) => {
    server = createWorkflowsServer({ role, workflows });
    await renderCatalogApp(LIST_PATH, server);
    await screen.findByRole('main');

    expect(await main().findByRole('link', { name: 'Listed once' })).toBeVisible();
    expect(main().queryAllByRole('link', { name: 'Not listed' })).toHaveLength(isShown ? 1 : 0);
  });
});
