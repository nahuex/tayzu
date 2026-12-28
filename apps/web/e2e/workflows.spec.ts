/**
 * 006 task 12.1 (design D5, D9 to D11 and D14; specs workflows and catalog-ui-core): the workflows
 * end to end, against the stack of `scripts/ci/e2e.sh`, through the shared fixture (every test also
 * fails on a CSP violation, a console error, an undeclared error answer or a request to another
 * origin). The API and the worker are the real ones, and a webhook reaches a receiver of the stack.
 *
 * 055 task 7.5 (design D8) adds what waits for a person, and a workflow that calls another one, and
 * 007 task 7.5 (design D1 to D4 and D9) what is done with a run, and what a job says.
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
  APPROVE,
  NEW_WORKFLOW_PATH,
  RUN_TIMEOUT_MS,
  SECRETS_PATH,
  WORKFLOWS_PATH,
  addSecret,
  approvalNode,
  createBlueprint,
  createEntity,
  createSigningKey,
  createWorkflow,
  definitionArea,
  definitionText,
  expectAnswerSaved,
  expectRunState,
  inOrder,
  isSignedWith,
  launch,
  openDetails,
  openJson,
  openRejection,
  stepOf,
  submitDefinition,
  uniqueName,
  waitingSection,
  workflowPath,
  workflowsLink,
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
    await expectRunState(page, 'Waiting');
    await expect(page.getByText(`Started by ${member.name}`, { exact: true })).toBeVisible();
    await expect(stepOf(page, 'Build it')).toContainText('Waiting for a report');
    await expect(stepOf(page, 'Record it')).toContainText('Not started');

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

/** Asks `label`, and answers yes. */
async function confirm(page: Page, label: string): Promise<void> {
  await page.getByRole('main').getByRole('button', { name: label, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: label, exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

test.describe('a member who manages a run', () => {
  test.use({ signInBudget: 2 });

  test('A job says what it does and fails, its launcher tries again, and cancels another run', async ({
    page,
    seed,
  }) => {
    test.setTimeout(240_000);
    const { admin, member } = seed.tenants.customization.users;

    // GIVEN a workflow with a job, which has a secret
    await continueAsJustVerified(page, admin);
    const secret = await addSecret(page);
    const jobPath = `/jobs/${randomUUID()}`;
    const definition = inOrder(uniqueName('job'), uniqueName('Run a job'), [
      {
        identifier: 'form',
        title: 'New job',
        config: {
          type: 'SELF_SERVE_TRIGGER',
          published: true,
          userInputs: { properties: { name: { type: 'string', title: 'Job name' } } },
          permissions: { roles: ['member'] },
        },
      },
      {
        identifier: 'job',
        title: 'Do the job',
        config: {
          type: 'WEBHOOK',
          url: `https://${RECEIVER_HOST}${jobPath}`,
          headers: { 'x-job-token': `{{ .secrets.${secret.name} }}` },
          body: {
            callbackUrl: '{{ .workflowNodeRun.callbackUrl }}',
            callbackToken: '{{ .workflowNodeRun.callbackToken }}',
          },
          synchronized: false,
          timeoutMinutes: 10,
          links: [`https://${RECEIVER_HOST}/dashboard`],
          verbose: true,
        },
      },
    ]);
    await createWorkflow(page, definition);
    await continueAs(page, member);

    const start = async (name: string): Promise<string> => {
      await page.goto(workflowPath(definition));
      await page.getByLabel('Job name', { exact: true }).fill(name);
      const path = await launch(page);
      await expectRunState(page, 'Waiting');
      return path;
    };
    /** Where the last request says that its report goes. */
    const lastJob = async (count: number) => {
      const requests = await receivedAt(jobPath);
      expect(requests).toHaveLength(count);
      const request = requests.at(-1);
      if (request === undefined) throw new Error('The receiver got nothing.');
      const { callbackUrl, callbackToken } = JSON.parse(request.body) as Record<string, string>;
      if (callbackUrl === undefined || callbackToken === undefined) throw new Error('No token.');
      return { url: callbackUrl, token: callbackToken, id: request.headers['webhook-id'] };
    };

    // WHEN the job says something, with its secret in it, and fails
    const failedRun = await start('first');
    const first = await lastJob(1);
    const address = `https://${RECEIVER_HOST}/runs/${randomUUID()}`;
    const logs = [
      { level: 'INFO', message: 'Cloning the template' },
      { level: 'ERROR', message: `Denied for ${secret.value}` },
    ];
    const said = { url: `${first.url}/logs`, token: first.token };
    expect(await sendReport({ ...said, report: { logs, links: [address] } })).toBe(202);
    expect(await sendReport({ ...first, report: { status: 'FAILED' } })).toBe(202);
    await expectRunState(page, 'Failed');

    // THEN the page has the links and the lines, and the secret is nowhere
    const step = stepOf(page, 'Do the job');
    for (const link of [`https://${RECEIVER_HOST}/dashboard`, address]) {
      // The worker hides the secrets some seconds later.
      await expect(async () => {
        await page.reload();
        await expect(step.getByRole('link', { name: link, exact: true })).toHaveAttribute(
          'href',
          link,
        );
      }).toPass({ timeout: RUN_TIMEOUT_MS });
    }
    await step.locator('summary').filter({ hasText: 'Log' }).click();
    const lines = step.getByRole('list', { name: 'Log', exact: true }).getByRole('listitem');
    await expect(lines.filter({ hasText: 'Cloning the template' })).toHaveCount(1);
    await expect(lines.filter({ hasText: `POST to ${RECEIVER_HOST}` })).toHaveCount(1);
    await step.getByRole('searchbox', { name: 'Search in the log' }).fill('denied');
    await expect(lines).toHaveCount(1);
    await expect(lines).toContainText('Denied for ***');
    const answer = await apiGet(page, `/v1${failedRun}/logs`);
    expect(answer.status).toBe(200);
    for (const text of [await page.content(), JSON.stringify(answer.body)]) {
      expect(text.includes(secret.value), 'the secret is there').toBe(false);
    }

    // WHEN its launcher tries again, and the job ends well
    await page.reload();
    await confirm(page, 'Try again');
    await expectRunState(page, 'Waiting');
    const second = await lastJob(2);
    expect(second.id).not.toBe(first.id);
    expect(await sendReport({ ...first, report: { status: 'SUCCESS' } })).toBe(409);
    expect(await sendReport({ ...second, report: { status: 'SUCCESS' } })).toBe(202);

    // THEN it is the same run, with both tries
    await expectRunState(page, 'Succeeded');
    expect(new URL(page.url()).pathname).toBe(failedRun);
    await expect(page.getByText('Tried again once', { exact: true })).toBeVisible();
    await step.locator('summary').filter({ hasText: '1 earlier try' }).click();
    await expect(step).toContainText('The receiver reported that it failed.');

    // WHEN they run it again, and cancel that one
    await page.getByRole('main').getByRole('link', { name: 'Run again', exact: true }).click();
    await expect(page.getByLabel('Job name', { exact: true })).toHaveValue('first');
    await launch(page);
    await expectRunState(page, 'Waiting');
    const third = await lastJob(3);
    await confirm(page, 'Cancel the run');

    // THEN nothing goes on with it
    await expectRunState(page, 'Cancelled');
    await expect(page.getByText(`Cancelled by ${member.name}`, { exact: true })).toBeVisible();
    expect(await sendReport({ ...third, report: { status: 'SUCCESS' } })).toBe(409);

    // And it is found by its state.
    await page.goto(workflowPath(definition));
    const runs = page.getByRole('list', { name: 'Runs', exact: true }).getByRole('listitem');
    await expect(runs).toHaveCount(2);
    await page.getByLabel('State', { exact: true }).selectOption({ label: 'Cancelled' });
    await expect(runs).toHaveCount(1);
    await expect(page).toHaveURL((url) => url.searchParams.get('state') === 'cancelled');
  });
});

test.describe('two members and an administrator', () => {
  test.use({ signInBudget: 3 });

  test('Somebody approves, and the run calls another workflow', async ({ page, seed }) => {
    test.setTimeout(240_000);
    const { admin, member, otherMember } = seed.tenants.customization.users;

    // GIVEN a workflow that asks `otherMember`, and then calls another one that writes an entity
    await continueAsJustVerified(page, admin);
    const blueprint = await createBlueprint(page, 'released');
    const called = inOrder(uniqueName('publish'), uniqueName('Publish a release'), [
      {
        identifier: 'called',
        config: {
          type: 'WORKFLOW_TRIGGER',
          userInputs: { properties: { name: { type: 'string' } }, required: ['name'] },
          output: { written: 'written-{{ .outputs.record.identifier }}' },
        },
      },
      {
        identifier: 'record',
        title: 'Record the release',
        config: {
          type: 'UPSERT_ENTITY',
          blueprintIdentifier: blueprint,
          mapping: {
            identifier: '{{ .outputs.trigger.name }}',
            title: 'Release {{ .outputs.trigger.name }}',
          },
        },
      },
    ]);
    await createWorkflow(page, called);
    const question = 'Approve the release';
    const definition = {
      identifier: uniqueName('release'),
      title: uniqueName('Release a service'),
      nodes: [
        {
          identifier: 'form',
          title: 'New release',
          config: {
            type: 'SELF_SERVE_TRIGGER',
            published: true,
            userInputs: {
              properties: { name: { type: 'string', title: 'Release name' } },
              required: ['name'],
            },
            permissions: { roles: ['member'] },
          },
        },
        approvalNode(question, {
          description: 'Publish {{ .outputs.trigger.name }}?',
          responder: otherMember.email,
        }),
        {
          identifier: 'publish',
          title: 'Publish it',
          config: {
            type: 'EXECUTE_WORKFLOW',
            workflowIdentifier: called.identifier,
            triggerIdentifier: 'called',
            input: { name: '{{ .outputs.trigger.name }}' },
          },
        },
      ],
      connections: [
        { sourceIdentifier: 'form', targetIdentifier: 'approval' },
        {
          sourceIdentifier: 'approval',
          targetIdentifier: 'publish',
          sourceOutletIdentifier: APPROVE,
        },
      ],
    };
    await createWorkflow(page, definition);

    // WHEN a member launches it twice
    await continueAs(page, member);
    const launchOne = async (name: string): Promise<string> => {
      await page.goto(workflowPath(definition));
      await page.getByLabel('Release name (required)', { exact: true }).fill(name);
      const path = await launch(page);
      await expectRunState(page, 'Waiting');
      await expect(stepOf(page, question)).toContainText('Waiting for an answer');
      await expect(stepOf(page, question)).toContainText(otherMember.email);
      return path;
    };
    const [good, bad] = [uniqueName('good'), uniqueName('bad')];
    const goodRun = await launchOne(good);
    const badRun = await launchOne(bad);

    // THEN nothing waits for who launched it
    const read = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/v1/workflow-inputs',
    );
    await page.goto(WORKFLOWS_PATH);
    expect((await read).status()).toBe(200);
    await expect(page.getByRole('heading', { level: 2, name: 'Recent runs' })).toBeVisible();
    await expect(workflowsLink(page, 0)).toBeVisible();
    await expect(waitingSection(page)).toHaveCount(0);

    // The other person sees how many wait, approves one and rejects the other.
    await continueAs(page, otherMember);
    await page.goto('/');
    await workflowsLink(page, 2).click();
    const requestOf = (name: string) =>
      waitingSection(page)
        .getByRole('form', { name: question, exact: true })
        .filter({ hasText: `Publish ${name}?` });
    const commentOf = (name: string) =>
      requestOf(name).getByLabel('Comment (required)', { exact: true });
    await expect(requestOf(good)).toContainText(`${definition.title}. Started by ${member.name}`);
    await commentOf(good).fill('Tested on Monday');
    await requestOf(good).getByRole('button', { name: 'Approve', exact: true }).click();
    await expectAnswerSaved(page);
    await expect(requestOf(good)).toHaveCount(0);
    await expect(workflowsLink(page, 1)).toBeVisible();

    await commentOf(bad).fill('Not tested');
    const dialog = await openRejection(page, requestOf(bad), question);
    await dialog.getByRole('button', { name: 'Reject', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expectAnswerSaved(page);
    await expect(waitingSection(page)).toHaveCount(0);
    await expect(workflowsLink(page, 0)).toBeVisible();

    // THEN the member sees who answered and what
    await continueAs(page, member);
    const answers = page.getByRole('list', { name: 'Answers', exact: true });
    await page.goto(badRun);
    await expectRunState(page, 'Succeeded');
    await expect(answers).toContainText(`${otherMember.name} chose Reject`);
    await expect(stepOf(page, 'Publish it')).toContainText('Not done');

    await page.goto(goodRun);
    await expectRunState(page, 'Succeeded');
    await expect(answers.getByRole('listitem')).toHaveCount(1);
    await expect(answers).toContainText(`${otherMember.name} chose Approve`);
    await openDetails(page);
    await expect(answers).toContainText('Tested on Monday');
    await expect(stepOf(page, 'Publish it')).toContainText(`written-${good}`);

    // and the run that it called, with its entity
    await page.getByRole('link', { name: 'The run that it started', exact: true }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: called.title, exact: true }),
    ).toBeVisible();
    await expectRunState(page, 'Succeeded');
    await expect(page.getByText('Started by another workflow', { exact: true })).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'The run that called it', exact: true }),
    ).toHaveAttribute('href', goodRun);
    await expectEntity(page, blueprint, good, `Release ${good}`);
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
  await openJson(page);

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
