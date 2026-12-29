/**
 * 010 task 7.1 (design D1 to D9; specs workflows and catalog-ui-core): an administrator writes a form
 * with two pages, a filter and a hidden field without its JSON, a member launches it from the page of
 * an entity, and a link fills it in. The API, the worker and the receiver are the real ones of
 * `scripts/ci/e2e.sh`.
 *
 * The accessibility of the editor, the preview and the form is here, in both themes and both widths.
 */
import { randomUUID } from 'node:crypto';

import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';

import { THEMES, entityPath, expectTheme } from './fixtures/app-tour.js';
import { apiGet, apiPost } from './fixtures/browser-api.js';
import { continueAs, continueAsJustVerified } from './fixtures/customization.js';
import { checkBothWidths } from './fixtures/filter.js';
import { RECEIVER_HOST, receivedAt } from './fixtures/receiver-control.js';
import { expect, test } from './fixtures/test.js';
import {
  NEW_WORKFLOW_PATH,
  WORKFLOWS_PATH,
  createBlueprint,
  createEntity,
  expectRunState,
  launch,
  openStep,
  stepButton,
  stepPanel,
  uniqueName,
} from './fixtures/workflows.js';

test.use({ locale: 'en-US', signInBudget: 2, actionTimeout: 15_000 });

const WCAG_22_A_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const RULE = 'Say why it goes to production.';
const NOTHING_YET = 'Nothing can be chosen yet. Fill in the fields above first.';

/** What is on screen, in both themes and both widths. `shown` has to fit on a phone. */
async function checkAccessibility(page: Page, label: string, shown: Locator): Promise<void> {
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await expectTheme(page, theme);
    const check = async (stop: string): Promise<void> => {
      // The colors of the theme before can still be on their way.
      await expect
        .poll(() =>
          page.evaluate<boolean>(
            `document.getAnimations().every((one) => one.playState !== 'running' ||
              one.effect?.getComputedTiming().iterations === Infinity)`,
          ),
        )
        .toBe(true);
      const { violations } = await new AxeBuilder({ page }).withTags(WCAG_22_A_AA).analyze();
      const found = violations.map(({ id, nodes }) => ({
        rule: id,
        nodes: nodes.map(({ target }) => target.map(String).join(' ')),
      }));
      expect.soft(found, `no WCAG 2.2 A or AA violation: ${stop}, ${theme} theme`).toEqual([]);
    };
    await checkBothWidths(page, label, check, shown);
  }
}

/** Opens the list of a field that names an entity and has none yet. */
async function openChoices(scope: Page | Locator, page: Page, title: string): Promise<Locator> {
  await scope.getByRole('button', { name: `${title} (required) Choose…`, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

function chosen(scope: Page | Locator, title: string, entity: string): Locator {
  return scope.getByRole('button', { name: `${title} (required) ${entity}`, exact: true });
}

/** How many runs of the workflow the person of the page can see. */
async function countRuns(page: Page, workflow: string): Promise<number> {
  const { status, body } = await apiGet(page, `/v1/workflow-runs?workflow=${workflow}`);
  expect(status).toBe(200);
  return (body as { items: unknown[] }).items.length;
}

/** The inputs that the run of the page has. */
async function runValues(page: Page): Promise<unknown> {
  const values = page
    .getByRole('main')
    .locator('details')
    .filter({ has: page.getByText('Values', { exact: true }) });
  await values.locator('summary').click();
  return JSON.parse((await values.locator('pre').textContent()) ?? '') as unknown;
}

test('A form with pages, a filter and a hidden field: written, launched from an entity, and in a link', async ({
  page,
  context,
  seed,
}) => {
  test.setTimeout(300_000);
  const { admin, member } = seed.tenants.customization.users;
  const main = page.getByRole('main');
  const workflow = uniqueName('release');
  const title = uniqueName('Release a service');
  /** Of the form, which is how "Actions" calls it. */
  const action = 'Release it';
  const address = `/release/${randomUUID()}`;
  const why = `The customers wait for it ${randomUUID()}`;

  // GIVEN two services, and the environments of each one
  await continueAsJustVerified(page, admin);
  const services = await createBlueprint(page, 'service');
  await createEntity(page, services, { identifier: 'api', title: 'The API' });
  await createEntity(page, services, { identifier: 'site', title: 'The site' });
  const environments = uniqueName('environment');
  const created = await apiPost(page, '/v1/blueprints', {
    identifier: environments,
    title: { en: environments },
    schema: { properties: {} },
    relations: { service: { title: { en: 'Service' }, target: services } },
  });
  expect(created.status, 'the blueprint is created').toBeLessThan(300);
  for (const [identifier, name, service] of [
    ['api-north', 'North of the API', 'api'],
    ['api-south', 'South of the API', 'api'],
    ['site-north', 'North of the site', 'site'],
  ] as const) {
    const { status } = await apiPost(page, `/v1/blueprints/${environments}/entities`, {
      identifier,
      title: name,
      spec: { properties: {}, relations: { service } },
    });
    expect(status, 'the environment is created').toBeLessThan(300);
  }

  await test.step('An administrator writes the form with its controls', async () => {
    await page.goto(NEW_WORKFLOW_PATH);
    await page.getByLabel('Title of the workflow', { exact: true }).fill(title);
    await page.getByLabel('Identifier of the workflow', { exact: true }).fill(workflow);
    const start = await openStep(page, 'Form');
    await start.getByLabel('Title', { exact: true }).fill(action);
    const panel = stepPanel(page, action);

    /** Adds a field at the end of the last page. It opens. */
    const addField = async (name: string, inForm: string): Promise<Locator> => {
      await panel.getByLabel('Title of a new field', { exact: true }).fill(name);
      await panel.getByRole('button', { name: 'Add a field', exact: true }).click();
      const field = panel.getByRole('group', { name: `Field: ${name}`, exact: true });
      await expect(
        field.getByText(`In the expressions: .form.${inForm}`, { exact: true }),
      ).toBeVisible();
      await field.getByLabel('Required', { exact: true }).check();
      return field;
    };

    const service = await addField('Service', 'service');
    await service.getByLabel('Type', { exact: true }).selectOption({ label: 'An entity' });
    await service.getByLabel('Blueprint', { exact: true }).fill(services);

    const environment = await addField('Environment', 'environment');
    await environment.getByLabel('Type', { exact: true }).selectOption({ label: 'An entity' });
    await environment.getByLabel('Blueprint', { exact: true }).fill(environments);
    await environment.getByLabel('Which entities (JSON)', { exact: true }).fill(
      JSON.stringify({
        combinator: 'and',
        rules: [{ relation: 'service', operator: '=', value: { jqQuery: '.form.service' } }],
      }),
    );

    // What is added after the second page is there goes to it.
    await panel.getByRole('button', { name: 'Add a page', exact: true }).click();
    const [first, second] = ['Page 1', 'Page 2'].map((name) =>
      panel.getByRole('group', { name, exact: true }),
    ) as [Locator, Locator];
    await first.getByLabel('Title of the page', { exact: true }).fill('Where');
    await second.getByLabel('Title of the page', { exact: true }).fill('What for');

    const stage = await addField('Stage', 'stage');
    await stage.getByLabel('Choices (JSON)', { exact: true }).fill('["test", "production"]');
    const reason = await addField('Reason', 'reason');
    await reason
      .getByLabel('Visible when (jq)', { exact: true })
      .fill('.form.stage == "production"');
    const fieldsOf = (group: Locator): Locator =>
      group.getByRole('list', { name: 'Fields of the form', exact: true }).getByRole('listitem');
    await expect(fieldsOf(first)).toHaveCount(2);
    await expect(fieldsOf(second)).toHaveCount(2);

    await second.getByRole('button', { name: 'Add a rule', exact: true }).click();
    const rule = second.getByRole('group', { name: 'Rule 1', exact: true });
    await rule
      .getByLabel('It must be true (jq)', { exact: true })
      .fill('.form.stage != "production" or (.form.reason | length) > 10');
    await rule.getByLabel('What it says when it is not', { exact: true }).fill(RULE);

    await panel.getByRole('button', { name: 'Add a place', exact: true }).click();
    const place = panel.getByRole('group', { name: 'Place 1', exact: true });
    await place
      .getByLabel('Place', { exact: true })
      .selectOption({ label: 'On the page of an entity' });
    await place
      .getByLabel('Which field is the entity', { exact: true })
      .selectOption({ label: 'Service' });
    await panel.getByLabel('Who can start it (JSON)', { exact: true }).fill('{"roles":["member"]}');

    // "Reason" is still open.
    await expect(reason).toBeVisible();
    await checkAccessibility(page, 'editor of a form, a field open', main);

    // What it runs, which follows the form
    await page.getByRole('button', { name: 'Add a step', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Send a request', exact: true }).click();
    const request = stepPanel(page, 'Send a request');
    await request.getByLabel('Address', { exact: true }).fill(`https://${RECEIVER_HOST}${address}`);
    await request
      .getByLabel('Body (JSON)', { exact: true })
      .fill('{"environment":"{{ .outputs.trigger.environment }}"}');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
  });

  await test.step('"Preview" shows it and launches nothing', async () => {
    // The form to launch it has the same title, and is on the page too.
    await stepButton(page, action).click();
    await main.getByRole('button', { name: 'Preview', exact: true }).click();
    const preview = page.getByRole('dialog', { name: 'Preview', exact: true });
    await expect(
      preview.getByRole('heading', { name: 'Page 1 of 2: Where', exact: true }),
    ).toBeVisible();

    // Without a service there is nothing to choose.
    const nothing = await openChoices(preview, page, 'Environment');
    await expect(nothing.getByText(NOTHING_YET, { exact: true })).toBeVisible();
    await expect(nothing.getByRole('option')).toHaveCount(0);
    await nothing.getByRole('button', { name: 'Cancel', exact: true }).click();

    await (
      await openChoices(preview, page, 'Service')
    )
      .getByRole('option')
      .filter({ hasText: 'The site' })
      .click();
    await expect(chosen(preview, 'Service', 'The site')).toBeVisible();
    await (
      await openChoices(preview, page, 'Environment')
    )
      .getByRole('option')
      .filter({ hasText: 'North of the site' })
      .click();
    await checkAccessibility(page, 'preview of a form', preview);

    await preview.getByRole('button', { name: 'Next', exact: true }).click();
    await preview.getByLabel('Stage (required)', { exact: true }).selectOption('test');
    await preview.getByRole('button', { name: 'Check', exact: true }).click();
    await expect(
      preview.getByText('It can be run with these values. Nothing was run.', { exact: true }),
    ).toBeVisible();
    await preview.getByRole('button', { name: 'Close', exact: true }).click();
    expect(await countRuns(page, workflow)).toBe(0);
  });

  await test.step('A member launches it from the page of a service', async () => {
    await continueAs(page, member);
    await page.goto(entityPath({ blueprint: services, identifier: 'api' }));
    await main.getByRole('button', { name: 'Actions', exact: true }).click();
    const menu = page.getByRole('menu');
    const item = menu.getByRole('menuitem', { name: action, exact: true });
    await expect(item).toBeVisible();
    await checkAccessibility(page, 'actions of an entity', menu);
    await item.click();

    // THEN the form opens with that service, and offers only its environments
    const form = page.getByRole('dialog', { name: action, exact: true });
    await expect(chosen(form, 'Service', 'The API')).toBeVisible();
    const choices = await openChoices(form, page, 'Environment');
    await expect(choices.getByRole('option')).toHaveText([/North of the API/, /South of the API/]);
    await choices.getByRole('option').filter({ hasText: 'South of the API' }).click();
    await expect(chosen(form, 'Environment', 'South of the API')).toBeVisible();
    await form.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(
      form.getByRole('heading', { name: 'Page 2 of 2: What for', exact: true }),
    ).toBeFocused();

    // WHEN they choose production, "Reason" appears after it and the focus stays
    const stage = form.getByLabel('Stage (required)', { exact: true });
    const reason = form.getByLabel('Reason (required)', { exact: true });
    await expect(stage).toBeVisible();
    await expect(reason).toHaveCount(0);
    await stage.focus();
    await stage.selectOption('production');
    await expect(reason).toBeVisible();
    await expect(stage).toBeFocused();
    await expect(
      form.getByRole('status').filter({ hasText: /^New field: Reason$/ }),
    ).toBeAttached();
    await page.keyboard.press('Tab');
    await expect(reason).toBeFocused();

    // A rule that is not met says its message, and nothing is launched
    const run = form.getByRole('button', { name: 'Run', exact: true });
    await run.click();
    await expect(form.getByText('This is required.', { exact: true })).toBeVisible();
    await reason.fill('Because');
    await run.click();
    await expect(form.getByRole('alert')).toHaveText(RULE);
    await checkAccessibility(page, 'form of an entity, a rule that is not met', form);
    expect(await countRuns(page, workflow)).toBe(0);

    await reason.fill(why);
    await run.click();
    await expectRunState(page, 'Succeeded');
    expect(await runValues(page)).toEqual({
      service: 'api',
      environment: 'api-south',
      stage: 'production',
      reason: why,
    });
    const [request, ...others] = await receivedAt(address);
    expect(others).toHaveLength(0);
    expect(JSON.parse(request?.body ?? '')).toEqual({ environment: 'api-south' });
  });

  await test.step('A link fills it in only when somebody uses it', async () => {
    // GIVEN the link of a form that is filled in
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto(`${WORKFLOWS_PATH}/${workflow}`);
    await (
      await openChoices(main, page, 'Service')
    )
      .getByRole('option')
      .filter({ hasText: 'The API' })
      .click();
    await expect(chosen(main, 'Service', 'The API')).toBeVisible();
    await (
      await openChoices(main, page, 'Environment')
    )
      .getByRole('option')
      .filter({ hasText: 'North of the API' })
      .click();
    await main.getByRole('button', { name: 'Next', exact: true }).click();
    const stage = main.getByLabel('Stage (required)', { exact: true });
    const reason = main.getByLabel('Reason (required)', { exact: true });
    await stage.selectOption('production');
    await reason.fill(why);
    await main.getByRole('button', { name: 'Copy the link', exact: true }).click();
    await expect(main.getByText('Link copied.', { exact: true })).toBeVisible();
    const link = await page.evaluate<string>('navigator.clipboard.readText()');

    // WHEN somebody opens it
    await page.goto('about:blank');
    const sent: string[] = [];
    page.on('request', (request) => {
      sent.push(`${request.url()} ${request.postData() ?? ''}`);
    });
    await page.goto(link);

    // THEN the page shows the values and asks, and no server has them
    const notice = main.getByRole('region', { name: 'A link brings these values', exact: true });
    await expect(notice.getByText(why, { exact: true })).toBeVisible();
    await expect(notice.getByText('production', { exact: true })).toBeVisible();
    await expect(chosen(main, 'Service', 'Choose…')).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Next', exact: true })).toHaveCount(0);
    expect(await countRuns(page, workflow)).toBe(1);
    expect(sent.length).toBeGreaterThan(0);
    // Without what is after the `#`, which a browser does not send.
    const servers = sent.map((request) => request.replace(/#\S*/, ''));
    expect(servers.filter((request) => decodeURIComponent(request).includes(why))).toEqual([]);

    // "Use these values" fills it in, and launches nothing
    await notice.getByRole('button', { name: 'Use these values', exact: true }).click();
    await expect(notice).toHaveCount(0);
    await main.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(stage).toHaveValue('production');
    await expect(reason).toHaveValue(why);
    expect(await countRuns(page, workflow)).toBe(1);

    // A reason that was written and is hidden again is not in the run
    await stage.selectOption('test');
    await expect(reason).toHaveCount(0);
    await launch(page);
    await expectRunState(page, 'Succeeded');
    expect(await runValues(page)).toEqual({
      service: 'api',
      environment: 'api-north',
      stage: 'test',
    });
  });
});
