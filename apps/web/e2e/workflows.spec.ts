/**
 * 006 task 12.1 (design D5, D9 to D11 and D14; specs workflows and catalog-ui-core): the workflows
 * end to end, against the stack of `scripts/ci/e2e.sh`, through the shared fixture (every test also
 * fails on a CSP violation, a console error, an undeclared error answer or a request to another
 * origin). The API and the worker are the real ones, and a webhook reaches a receiver of the stack.
 *
 * The accessibility of the pages is in `a11y.spec.ts`. Here the administrator has just signed in
 * with a code, which is the verification that a secret, the signing key and a definition need.
 */
import { randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';

import { entityPath } from './fixtures/app-tour.js';
import { apiGet } from './fixtures/browser-api.js';
import { continueAs, continueAsJustVerified } from './fixtures/customization.js';
import { RECEIVER_HOST, receivedAt, sendReport } from './fixtures/receiver-control.js';
import { expect, test } from './fixtures/test.js';
import {
  NEW_WORKFLOW_PATH,
  RUN_TIMEOUT_MS,
  SECRETS_PATH,
  WORKFLOWS_PATH,
  addSecret,
  createBlueprint,
  createEntity,
  createSigningKey,
  createWorkflow,
  definitionArea,
  definitionText,
  expectRunState,
  inOrder,
  isSignedWith,
  launch,
  openDetails,
  stepOf,
  submitDefinition,
  uniqueName,
  workflowPath,
} from './fixtures/workflows.js';

test.use({ locale: 'en-US' });

async function expectEntity(
  page: Page,
  blueprint: string,
  identifier: string,
  title: string,
): Promise<void> {
  await page.goto(entityPath({ blueprint, identifier }));
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
}

test.describe('a member and an administrator', () => {
  test.use({ signInBudget: 2 });

  test('Launch and follow: a webhook with a secret, its report and the entity', async ({
    page,
    seed,
  }) => {
    test.setTimeout(240_000);
    const { admin, member } = seed.tenants.customization.users;

    // GIVEN a secret, a signing key and a workflow that members can run
    await continueAsJustVerified(page, admin);
    const blueprint = await createBlueprint(page, 'built');
    const secret = await addSecret(page);
    const key = await createSigningKey(page);
    const jobPath = `/jobs/${randomUUID()}`;
    const definition = inOrder(uniqueName('build'), uniqueName('Build a service'), [
      {
        identifier: 'form',
        title: 'New service',
        config: {
          type: 'SELF_SERVE_TRIGGER',
          published: true,
          userInputs: {
            properties: {
              name: { type: 'string', title: 'Service name' },
              tier: { type: 'string', title: 'Service tier', enum: ['gold', 'silver'] },
            },
            required: ['name'],
            order: ['name', 'tier'],
          },
          permissions: { roles: ['member'] },
        },
      },
      {
        identifier: 'build',
        title: 'Build it',
        config: {
          type: 'WEBHOOK',
          url: `https://${RECEIVER_HOST}${jobPath}`,
          headers: { 'x-build-token': `{{ .secrets.${secret.name} }}` },
          body: {
            name: '{{ .outputs.trigger.name }}',
            callbackUrl: '{{ .workflowNodeRun.callbackUrl }}',
            callbackToken: '{{ .workflowNodeRun.callbackToken }}',
          },
          synchronized: false,
          timeoutMinutes: 10,
        },
      },
      {
        identifier: 'record',
        title: 'Record it',
        config: {
          type: 'UPSERT_ENTITY',
          blueprintIdentifier: blueprint,
          mapping: {
            identifier: '{{ .outputs.trigger.name }}',
            title: 'Service {{ .outputs.trigger.name }}',
            properties: {
              tier: '{{ .outputs.trigger.tier }}',
              address: '{{ .outputs.build.report.address }}',
            },
          },
        },
      },
    ]);
    await createWorkflow(page, definition);

    // WHEN a member opens it, fills in the form and launches it
    await continueAs(page, member);
    await page.goto(WORKFLOWS_PATH);
    await page.getByRole('link', { name: definition.title, exact: true }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'New service' })).toBeVisible();
    const name = uniqueName('svc');
    await page.getByLabel('Service name (required)', { exact: true }).fill(name);
    await page.getByLabel('Service tier', { exact: true }).selectOption('gold');
    const runPath = await launch(page);
    await page.evaluate('window.__sameDocument = true');

    // THEN they see the run and each node as it advances
    await expectRunState(page, 'Waiting for a report');
    await expect(page.getByText(`Started by ${member.name}`, { exact: true })).toBeVisible();
    await expect(stepOf(page, 'Build it')).toContainText('Waiting for a report');
    await expect(stepOf(page, 'Record it')).toHaveCount(0);

    // The receiver got it once, with the secret and a signature that covers each byte.
    const requests = await receivedAt(jobPath);
    expect(requests).toHaveLength(1);
    const [request] = requests;
    if (request === undefined) throw new Error('The receiver got nothing.');
    expect(request.method).toBe('POST');
    expect(request.headers['x-build-token'] === secret.value, 'the value of the secret').toBe(true);
    expect(isSignedWith(key, request), 'the signature').toBe(true);
    expect(isSignedWith(key, { ...request, body: `${request.body} ` })).toBe(false);
    const job = JSON.parse(request.body) as Record<string, unknown>;
    expect(job['name']).toBe(name);
    const { callbackUrl, callbackToken } = job as { callbackUrl: string; callbackToken: string };
    expect(typeof callbackToken === 'string' && callbackToken !== '', 'a token').toBe(true);

    // It reports a success, and sends the secret back.
    const address = `pier-${randomUUID().slice(0, 8)}`;
    const report = { status: 'SUCCESS', output: { address, echo: `token ${secret.value}` } };
    expect(await sendReport({ url: callbackUrl, token: callbackToken, report })).toBe(202);

    // The same page says that it ended.
    await expectRunState(page, 'Succeeded');
    expect(await page.evaluate('window.__sameDocument')).toBe(true);
    await expect(stepOf(page, 'Build it')).toContainText(`POST ${RECEIVER_HOST}, status 202`);
    await expect(stepOf(page, 'Record it')).toContainText('Succeeded');

    // Neither the secret nor the token are anywhere: not in the page, nor in what the API gives.
    await openDetails(page);
    await expect(stepOf(page, 'Build it')).toContainText('token ***');
    const shown = await page.content();
    const answer = await apiGet(page, `/v1${runPath}`);
    expect(answer.status).toBe(200);
    for (const text of [shown, JSON.stringify(answer.body)]) {
      expect(text).toContain(address);
      expect(text.includes(secret.value), 'the secret is there').toBe(false);
      expect(text.includes(callbackToken), 'the token is there').toBe(false);
    }

    // The entity has the input and the report.
    await expectEntity(page, blueprint, name, `Service ${name}`);
    await expect(page.getByRole('main').getByText(address, { exact: true })).toBeVisible();
    await expect(page.getByRole('main').getByText('gold', { exact: true })).toBeVisible();
  });
});

test('A workflow that starts when an entity changes', async ({ page, seed }) => {
  test.setTimeout(180_000);
  await continueAsJustVerified(page, seed.tenants.customization.users.admin);
  // Two blueprints: what the workflow writes does not start it again.
  const watched = await createBlueprint(page, 'watched');
  const written = await createBlueprint(page, 'written');
  const definition = inOrder(uniqueName('follow'), uniqueName('Follow the arrivals'), [
    {
      identifier: 'arrival',
      config: {
        type: 'EVENT_TRIGGER',
        published: true,
        event: { type: 'ENTITY_CREATED', blueprintIdentifier: watched },
      },
    },
    {
      identifier: 'record',
      title: 'Record the arrival',
      config: {
        type: 'UPSERT_ENTITY',
        blueprintIdentifier: written,
        mapping: {
          identifier: 'copy-of-{{ .outputs.trigger.event.identifier }}',
          title: 'Copy of {{ .outputs.trigger.diff.after.title }}',
        },
      },
    },
  ]);
  await createWorkflow(page, definition);
  await expect(page.getByText('It starts by itself.', { exact: true })).toBeVisible();
  await expect(page.getByText('Nothing has run yet.', { exact: true })).toBeVisible();

  await createEntity(page, watched, { identifier: 'boat', title: 'The blue boat' });

  // The list of runs does not ask again.
  const runs = page.getByRole('list', { name: 'Runs', exact: true });
  await expect(async () => {
    await page.goto(workflowPath(definition));
    await expect(runs).toBeVisible();
  }).toPass({ timeout: RUN_TIMEOUT_MS });
  await expect(runs.getByRole('listitem')).toHaveCount(1);
  await expect(runs).toContainText('Started by a change in the catalog');
  await runs.getByRole('link').click();
  await expectRunState(page, 'Succeeded');
  await expect(page.getByText('Started by a change in the catalog', { exact: true })).toBeVisible();
  await expectEntity(page, written, 'copy-of-boat', 'Copy of The blue boat');
});

test('A definition with an error', async ({ page, seed, guard }) => {
  test.setTimeout(90_000);
  await continueAsJustVerified(page, seed.tenants.customization.users.admin);
  const text = definitionText(
    inOrder(uniqueName('broken'), 'Broken', [
      { identifier: 'form', config: { type: 'SELF_SERVE_TRIGGER', published: true } },
      // Port has this one, and Tayzu does not.
      { identifier: 'job', config: { type: 'KAFKA' } },
    ]),
  );
  const line = text.split('\n').findIndex((one) => one.includes('"KAFKA"')) + 1;
  await page.goto(NEW_WORKFLOW_PATH);

  // What is not JSON is not sent.
  const unreadable = text.replace('"KAFKA"', 'KAFKA');
  await submitDefinition(page, unreadable);
  const alert = page.getByRole('main').getByRole('alert');
  await expect(alert).toHaveText(`Line ${String(line)}: this is not valid JSON.`);
  await expect(definitionArea(page)).toHaveValue(unreadable);

  guard.expectApiError(400, '/v1/workflows');
  await submitDefinition(page, text);
  await expect(alert).toHaveText(`Line ${String(line)}: this is not accepted.`);
  await expect(definitionArea(page)).toHaveValue(text);
  await expect(page).toHaveURL((url) => url.pathname === NEW_WORKFLOW_PATH);
});

test('A member opens the pages of administrators', async ({ page, seed }) => {
  await continueAs(page, seed.tenants.customization.users.member);
  for (const path of [NEW_WORKFLOW_PATH, SECRETS_PATH]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  }
  await page
    .getByRole('navigation', { name: 'Automation', exact: true })
    .getByRole('link', { name: 'Workflows', exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Workflows' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Recent runs' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'New workflow', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'User menu', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Sign out', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Workflow secrets', exact: true })).toHaveCount(
    0,
  );
});
