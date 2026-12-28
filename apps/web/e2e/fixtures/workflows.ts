/** What the specs of the workflows pages share (006 task 12.1, 055 task 7.5), and the tour of `a11y.spec.ts`. */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';

import type { Checkpoint } from './app-tour.js';
import { apiPost } from './browser-api.js';
import { continueAsJustVerified } from './customization.js';
import { checkBothWidths } from './filter.js';
import { RECEIVER_HOST, type ReceivedRequest } from './receiver-control.js';
import { expect, type E2eSeed } from './test.js';

export const WORKFLOWS_PATH = '/workflows';
export const NEW_WORKFLOW_PATH = '/new-workflow';
export const SECRETS_PATH = '/settings/workflow-secrets';

const RUN_PATH = /^\/workflow-runs\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

/** Over the time that the worker takes to see a run, and the page to ask again (5 seconds). */
export const RUN_TIMEOUT_MS = 60_000;

/** An identifier that no other test has, because the stack keeps what a test leaves. */
export function uniqueName(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

/**
 * A blueprint of this test only, so that no entity of a workflow is in the table of another spec.
 * The page is one of the app, of an administrator.
 */
export async function createBlueprint(page: Page, prefix: string): Promise<string> {
  const identifier = uniqueName(prefix);
  const { status } = await apiPost(page, '/v1/blueprints', {
    identifier,
    title: { en: identifier },
    schema: {
      properties: {
        address: { type: 'string', title: { en: 'Address' } },
        tier: { type: 'string', title: { en: 'Tier' }, enum: ['gold', 'silver'] },
      },
    },
  });
  expect(status, 'the blueprint is created').toBeLessThan(300);
  return identifier;
}

export async function createEntity(
  page: Page,
  blueprint: string,
  entity: { readonly identifier: string; readonly title: string },
): Promise<void> {
  const { status } = await apiPost(page, `/v1/blueprints/${blueprint}/entities`, entity);
  expect(status, 'the entity is created').toBeLessThan(300);
}

// ---------------------------------------------------------------------------
// The secrets
// ---------------------------------------------------------------------------

export interface NewSecret {
  readonly name: string;
  readonly value: string;
}

/** Opens the dialog of "Add a secret". */
async function openSecretDialog(page: Page): Promise<Locator> {
  await page.goto(SECRETS_PATH);
  await page.getByRole('button', { name: 'Add a secret', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a secret', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Fills the open dialog of a new secret and saves it: its value is not in the page any more. */
async function saveSecret(page: Page, dialog: Locator): Promise<NewSecret> {
  const secret = {
    name: `E2E_${randomBytes(4).toString('hex')}`,
    value: randomBytes(24).toString('hex'),
  };
  await dialog.getByLabel('Name', { exact: true }).fill(secret.name);
  await dialog.getByLabel('Value', { exact: true }).fill(secret.value);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const main = page.getByRole('main');
  await expect(main.getByRole('status')).toHaveText(`${secret.name} was saved.`);
  await expect(
    main.getByRole('button', { name: `Replace ${secret.name}`, exact: true }),
  ).toBeVisible();
  await expect(
    main.getByRole('button', { name: `Delete ${secret.name}`, exact: true }),
  ).toBeVisible();
  expect(await page.content()).not.toContain(secret.value);
  return secret;
}

export async function addSecret(page: Page): Promise<NewSecret> {
  return saveSecret(page, await openSecretDialog(page));
}

/**
 * Makes the key that signs the requests, in the open page of the secrets, and gives the dialog that
 * shows it. The organization can have one of another test, which this one replaces.
 */
async function openNewKey(page: Page): Promise<Locator> {
  const section = page.getByRole('region', { name: 'Signature', exact: true });
  const create = section.getByRole('button', { name: 'Create the key', exact: true });
  const replace = section.getByRole('button', { name: 'Replace the key', exact: true });
  await expect(create.or(replace)).toBeVisible();
  if (await replace.isVisible()) {
    await replace.click();
    await page
      .getByRole('dialog', { name: 'Replace the key?', exact: true })
      .getByRole('button', { name: 'Replace the key', exact: true })
      .click();
  } else {
    await create.click();
  }
  const dialog = page.getByRole('dialog', {
    name: 'Copy this key now. It is not shown again.',
    exact: true,
  });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Reads the key from its dialog and closes it: the key is not in the page any more. */
async function takeNewKey(page: Page, dialog: Locator): Promise<string> {
  const key = (await dialog.getByRole('code').textContent())?.trim() ?? '';
  expect(key.startsWith('whsec_'), 'the format of Standard Webhooks').toBe(true);
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect((await page.content()).includes(key), 'the key is in the page').toBe(false);
  return key;
}

export async function createSigningKey(page: Page): Promise<string> {
  await page.goto(SECRETS_PATH);
  return takeNewKey(page, await openNewKey(page));
}

/** As `docs/workflows/webhooks.md` tells a receiver to check it. */
export function isSignedWith(
  key: string,
  { headers, body }: Pick<ReceivedRequest, 'headers' | 'body'>,
): boolean {
  const id = headers['webhook-id'] ?? '';
  const timestamp = headers['webhook-timestamp'] ?? '';
  if (id === '' || !(Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300)) return false;
  const secret = Buffer.from(key.replace('whsec_', ''), 'base64');
  const expected = createHmac('sha256', secret).update(`${id}.${timestamp}.${body}`);
  return (headers['webhook-signature'] ?? '')
    .split(' ')
    .includes(`v1,${expected.digest('base64')}`);
}

// ---------------------------------------------------------------------------
// A workflow and its runs
// ---------------------------------------------------------------------------

export interface Definition {
  readonly identifier: string;
  readonly title: string;
  readonly nodes: readonly unknown[];
  readonly connections: readonly unknown[];
}

/** `nodes` in a line, each one after the one before. */
export function inOrder(
  identifier: string,
  title: string,
  nodes: readonly { readonly identifier: string; readonly [field: string]: unknown }[],
): Definition {
  const connections = nodes.slice(1).map((node, index) => ({
    sourceIdentifier: nodes[index]?.identifier,
    targetIdentifier: node.identifier,
  }));
  return { identifier, title, nodes, connections };
}

export function definitionText(definition: Definition): string {
  return JSON.stringify(definition, null, 2);
}

export function definitionArea(page: Page): Locator {
  return page.getByRole('textbox', { name: 'Definition (JSON)', exact: true });
}

/** Shows the definition of a workflow as JSON: the page begins with its steps (008 design D1). */
export async function openJson(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'JSON', exact: true }).click();
  await expect(definitionArea(page)).toBeVisible();
}

/** Writes `text` in the open area and presses "Create". */
export async function submitDefinition(page: Page, text: string): Promise<void> {
  await definitionArea(page).fill(text);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
}

export function workflowPath({ identifier }: Definition): string {
  return `${WORKFLOWS_PATH}/${identifier}`;
}

async function expectWorkflowPage(page: Page, definition: Definition): Promise<void> {
  await expect(page).toHaveURL((url) => url.pathname === workflowPath(definition));
  await expect(
    page.getByRole('heading', { level: 1, name: definition.title, exact: true }),
  ).toBeVisible();
}

/** Creates the workflow in `/new-workflow`, which goes to its page. */
export async function createWorkflow(page: Page, definition: Definition): Promise<void> {
  await page.goto(NEW_WORKFLOW_PATH);
  await openJson(page);
  await submitDefinition(page, definitionText(definition));
  await expectWorkflowPage(page, definition);
}

// ---------------------------------------------------------------------------
// The steps of a definition (008 task 6.1)
// ---------------------------------------------------------------------------

/** What the drawing has. It is not in the accessibility tree: the list beside it says the same. */
export function drawnSteps(page: Page): Locator {
  return page.locator('.react-flow__node');
}

/** The drawing is a chunk of its own, and it is not there at the width of a phone. */
export async function expectDrawn(page: Page, count: number): Promise<void> {
  await expect(drawnSteps(page)).toHaveCount(count);
}

/** The button of a step in the list of the editor. */
export function stepButton(page: Page, title: string): Locator {
  return page
    .getByRole('list', { name: 'Steps of the workflow', exact: true })
    .getByRole('button', { name: title, exact: true });
}

export function stepPanel(page: Page, title: string): Locator {
  return page.getByRole('region', { name: title, exact: true });
}

export async function openStep(page: Page, title: string): Promise<Locator> {
  await stepButton(page, title).click();
  const panel = stepPanel(page, title);
  await expect(panel).toBeVisible();
  return panel;
}

/** Presses "Run", and gives the path of the page of the run that starts. */
export async function launch(page: Page): Promise<string> {
  await page.getByRole('main').getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page).toHaveURL((url) => RUN_PATH.test(url.pathname));
  return new URL(page.url()).pathname;
}

/** The state of the run, now or soon: its page asks again by itself. */
export async function expectRunState(
  page: Page,
  state: 'Waiting' | 'Succeeded' | 'Failed' | 'Cancelled',
): Promise<void> {
  await expect(page.getByRole('main').getByRole('status')).toHaveText(state, {
    timeout: RUN_TIMEOUT_MS,
  });
}

/** A step of the run, by its title. */
export function stepOf(page: Page, title: string): Locator {
  return page
    .getByRole('list', { name: 'Steps', exact: true })
    .getByRole('listitem')
    .filter({ has: page.getByText(title, { exact: true }) });
}

/** Opens each output and the inputs of a run that ended. */
export async function openDetails(page: Page): Promise<void> {
  const details = page.getByRole('main').locator('details');
  for (const one of await details.all()) {
    await one.locator('summary').click();
    await expect(one).toHaveAttribute('open');
  }
}

// ---------------------------------------------------------------------------
// What waits for a person
// ---------------------------------------------------------------------------

/** The buttons of `approvalNode`, which are its outlets too. */
export const APPROVE = 'approve';
export const REJECT = 'reject';

/** An `INPUT` that asks for a comment, with "Approve" and a dangerous "Reject". */
export function approvalNode(
  title: string,
  options: {
    readonly description: string;
    /** The email of who can answer. */
    readonly responder: string;
    readonly allowLauncher?: boolean;
  },
) {
  return {
    identifier: 'approval',
    title,
    config: {
      type: 'INPUT',
      description: options.description,
      userInputs: {
        properties: { comment: { type: 'string', title: 'Comment' } },
        required: ['comment'],
        buttons: [
          { identifier: APPROVE, label: 'Approve', variant: 'primary' },
          { identifier: REJECT, label: 'Reject', variant: 'danger' },
        ],
      },
      outlets: [APPROVE, REJECT].map((identifier) => ({
        evaluationMethod: 'button',
        identifier,
        numOfResponders: 1,
      })),
      responders: { users: [options.responder] },
      timeoutMinutes: 60,
      onTimeout: 'fail',
      ...(options.allowLauncher === true && { allowLauncher: true }),
    },
  };
}

export function waitingSection(page: Page): Locator {
  return page.getByRole('region', { name: 'Waiting for you', exact: true });
}

/** The link of the navigation when `count` steps wait for the person. */
export function workflowsLink(page: Page, count: number): Locator {
  const name = count === 0 ? 'Workflows' : `Workflows ${String(count)} waiting for you`;
  return page
    .getByRole('navigation', { name: 'Automation', exact: true })
    .getByRole('link', { name, exact: true });
}

/** Presses "Reject" in `request` and gives the dialog that asks for a confirmation. */
export async function openRejection(page: Page, request: Locator, title: string): Promise<Locator> {
  await request.getByRole('button', { name: 'Reject', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Reject: ${title}?`, exact: true });
  await expect(dialog.getByText('Your answer cannot be changed.', { exact: true })).toBeVisible();
  return dialog;
}

export async function expectAnswerSaved(page: Page): Promise<void> {
  const saved = page
    .getByRole('main')
    .getByRole('status')
    .filter({ hasText: /^Your answer was saved\.$/ });
  await expect(saved).toBeFocused();
}

// ---------------------------------------------------------------------------
// The tour
// ---------------------------------------------------------------------------

/** A definition with an input of each type, and a run that goes through every kind of end. */
function tourDefinition(blueprint: string, entities: string): Definition {
  const form = {
    identifier: 'form',
    title: 'A new harbor',
    config: {
      type: 'SELF_SERVE_TRIGGER',
      published: true,
      userInputs: {
        properties: {
          name: { type: 'string', title: 'Name', description: 'How people call it' },
          contact: { type: 'string', title: 'Contact', format: 'email' },
          site: { type: 'string', title: 'Site', format: 'url' },
          notes: { type: 'string', title: 'Notes', format: 'markdown' },
          opening: { type: 'string', title: 'Opening', format: 'date-time' },
          size: { type: 'string', title: 'Size', enum: ['small', 'large'] },
          piers: { type: 'number', title: 'Piers' },
          isPublic: { type: 'boolean', title: 'Is it public?' },
          boats: { type: 'array', title: 'Boats', items: { type: 'string' } },
          options: { type: 'object', title: 'Options' },
          library: { type: 'string', title: 'Library', format: 'entity', blueprint: entities },
          owner: { type: 'string', title: 'Owner', format: 'user' },
          team: { type: 'string', title: 'Team', format: 'team' },
          shelves: {
            type: 'array',
            title: 'Shelves',
            items: { type: 'string', format: 'entity', blueprint: entities },
          },
        },
        required: ['name'],
        order: ['name', 'library', 'shelves'],
      },
    },
  };
  const check = {
    identifier: 'check',
    title: 'Check the name',
    config: {
      type: 'CONDITION',
      outlets: [{ identifier: 'named', expression: '.outputs.trigger.name != ""' }],
    },
  };
  const upsert = (identifier: string, title: string, properties: object) => ({
    identifier,
    title,
    config: {
      type: 'UPSERT_ENTITY',
      blueprintIdentifier: blueprint,
      mapping: {
        identifier: '{{ .workflowRun.id }}',
        title: '{{ .outputs.trigger.name }}',
        properties,
      },
    },
  });
  const notify = {
    identifier: 'notify',
    title: 'Tell the harbor',
    config: {
      type: 'WEBHOOK',
      url: `https://${RECEIVER_HOST}/tour`,
      links: [`https://${RECEIVER_HOST}/dashboard`],
      verbose: true,
    },
  };
  return {
    identifier: uniqueName('tour'),
    title: uniqueName('Open a harbor'),
    nodes: [
      form,
      check,
      upsert('record', 'Record the harbor', { address: 'Pier 4' }),
      notify,
      // The name is not one of the tiers, which only the run knows.
      upsert('grade', 'Grade the harbor', { tier: '{{ .outputs.trigger.name }}' }),
    ],
    connections: [
      { sourceIdentifier: 'form', targetIdentifier: 'check' },
      { sourceIdentifier: 'check', targetIdentifier: 'record', sourceOutletIdentifier: 'named' },
      { sourceIdentifier: 'record', targetIdentifier: 'notify' },
      { sourceIdentifier: 'notify', targetIdentifier: 'grade' },
    ],
  };
}

const TOUR_APPROVAL = 'Approve the harbor';

/** One that waits for who launched it. */
function tourApproval(responder: string): Definition {
  return inOrder(uniqueName('tour-approval'), uniqueName('Approve a harbor'), [
    { identifier: 'form', config: { type: 'SELF_SERVE_TRIGGER', published: true } },
    approvalNode(TOUR_APPROVAL, {
      description: 'The harbor of the north opens.\nIt has 4 piers.',
      responder,
      allowLauncher: true,
    }),
  ]);
}

/** What waits, its confirmation, and the run while it waits and with its answer. */
async function tourWaiting(
  page: Page,
  definition: Definition,
  checkPage: (label: string, shown?: Locator) => Promise<void>,
): Promise<void> {
  await page.goto(workflowPath(definition));
  await page.getByRole('main').getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Run', exact: true }).click();
  await expectRunState(page, 'Waiting');
  const runPath = new URL(page.url()).pathname;
  await expect(stepOf(page, TOUR_APPROVAL)).toContainText('Waiting for an answer');
  await checkPage('workflow run, waiting for an answer');

  await page.goto(WORKFLOWS_PATH);
  const request = waitingSection(page).getByRole('form', { name: TOUR_APPROVAL, exact: true });
  await expect(request).toBeVisible();
  await expect(workflowsLink(page, 1)).toBeVisible();
  await request.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(request.getByText('This is required.', { exact: true })).toBeVisible();
  await checkPage('workflows, one that waits');
  await request.getByLabel('Comment (required)', { exact: true }).fill('Not in winter');
  const dialog = await openRejection(page, request, TOUR_APPROVAL);
  await checkPage('confirmation of an answer', dialog);
  await dialog.getByRole('button', { name: 'Reject', exact: true }).click();
  await expectAnswerSaved(page);
  await checkPage('workflows, an answer that was saved');

  await page.goto(runPath);
  await expect(page.getByRole('list', { name: 'Answers', exact: true })).toBeVisible();
  await openDetails(page);
  await checkPage('workflow run, with an answer');
}

/** Opens the dialog of a reference, by the title of its input. */
async function openReference(page: Page, title: string): Promise<Locator> {
  await page.getByRole('button', { name: `${title} Choose…`, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await expect(dialog.getByRole('option').first()).toBeVisible();
  return dialog;
}

/**
 * The pages of the workflows and their dialogs, also at the width of a phone, as the customization
 * tenant's admin (one sign-in). The workflows that it leaves only start by hand, and nothing waits.
 */
export async function tourWorkflows(page: Page, seed: E2eSeed, check: Checkpoint): Promise<void> {
  const { users, catalog } = seed.tenants.customization;
  const main = page.getByRole('main');
  const checkPage = (label: string, shown = main) => checkBothWidths(page, label, check, shown);
  await continueAsJustVerified(page, users.admin);
  const definition = tourDefinition(
    await createBlueprint(page, 'harbor'),
    catalog.flows.accessibility.identifier,
  );

  // The secrets first: they need the verification of the sign-in, which lasts five minutes.
  const adding = await openSecretDialog(page);
  await adding.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(adding.getByText(/^Start with a letter/)).toBeVisible();
  await checkPage('add a secret dialog', adding);
  await saveSecret(page, adding);
  const newKey = await openNewKey(page);
  await checkPage('new signing key dialog', newKey);
  await takeNewKey(page, newKey);
  await checkPage('workflow secrets');

  await page.goto(NEW_WORKFLOW_PATH);
  await openStep(page, 'Form');
  await expectDrawn(page, 1);
  await checkPage('new workflow, a step');
  await openJson(page);
  await submitDefinition(page, '{\n  "identifier": oops\n}');
  await expect(main.getByRole('alert')).toHaveText('Line 2: this is not valid JSON.');
  await checkPage('new workflow, an error');
  await submitDefinition(page, definitionText(definition));
  await expectWorkflowPage(page, definition);
  // Now, for the same reason as the secrets.
  const approval = tourApproval(users.admin.email);
  await createWorkflow(page, approval);
  await page.goto(workflowPath(definition));

  const choosing = await openReference(page, 'Library');
  await checkPage('reference dialog', choosing);
  await choosing.getByRole('option').first().click();
  await expect(choosing).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Clear Library', exact: true })).toBeVisible();
  const choosingShelf = await openReference(page, 'Shelves');
  await choosingShelf.getByRole('option').first().click();
  await expect(page.getByRole('list', { name: 'Shelves', exact: true })).toBeVisible();
  await expect(stepButton(page, 'Record the harbor')).toBeVisible();
  await checkPage('workflow, every type of input');
  await openStep(page, 'Check the name');
  await checkPage('workflow, a step with ways');

  await main.getByLabel('Name (required)', { exact: true }).fill('Harbor of the north');
  await launch(page);
  await expectRunState(page, 'Failed');
  await expect(main.getByRole('alert')).toHaveText(
    'It failed at Grade the harbor: The entity does not fit its blueprint.',
  );
  await openDetails(page);
  const log = stepOf(page, 'Tell the harbor').getByRole('list', { name: 'Log', exact: true });
  await expect(log.getByRole('listitem').first()).toBeVisible();
  await checkPage('workflow run, ended');
  await main.getByRole('button', { name: 'Try again', exact: true }).click();
  const asking = page.getByRole('dialog');
  await expect(asking.getByText('These steps are repeated:', { exact: true })).toBeVisible();
  await checkPage('question to try a run again', asking);
  await asking.getByRole('button', { name: 'Close', exact: true }).click();

  await stepOf(page, 'Record the harbor').getByRole('link').click();
  await main.getByRole('tab', { name: 'Runs', exact: true }).click();
  // Its name also has when the run changed the entity.
  const changes = main.getByRole('list', { name: 'Runs that changed this entity', exact: true });
  await expect(
    changes.getByRole('link').filter({ hasText: definition.title }).getByRole('time'),
  ).toBeVisible();
  await checkPage('entity, its runs');

  await page.goto(WORKFLOWS_PATH);
  await expect(main.getByRole('link', { name: definition.title, exact: true })).toBeVisible();
  await expect(main.getByRole('list', { name: 'Recent runs', exact: true })).toBeVisible();
  await checkPage('workflows');

  await tourWaiting(page, approval, checkPage);
}
