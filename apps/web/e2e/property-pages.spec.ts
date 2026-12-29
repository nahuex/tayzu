/**
 * 060 task 5.1 (design D2 to D7): the timers and the properties that are pages, end to end, against
 * the stack of `scripts/ci/e2e.sh`, through the shared fixture (every test also fails on a CSP
 * violation, a console error, an undeclared error answer or a request to another origin). The worker
 * that ends the timers is the real one. The accessibility is here too, in both themes and at both
 * widths.
 *
 * The app has no form to edit an entity, so it is written with the request that the page can send.
 */
import type { Locator, Page } from '@playwright/test';

import { expectAccessible } from './fixtures/accessible.js';
import { entityPath } from './fixtures/app-tour.js';
import { apiPost } from './fixtures/browser-api.js';
import { continueAsJustVerified } from './fixtures/customization.js';
import { EMBEDDED_ORIGIN, expect, test, type E2eSeed } from './fixtures/test.js';
import {
  RUN_TIMEOUT_MS,
  createBlueprint,
  createWorkflow,
  expectRunState,
  inOrder,
  uniqueName,
  workflowPath,
} from './fixtures/workflows.js';

test.use({ locale: 'en-US' });

/** A blueprint and one entity of it, as an administrator, and the path of the page of the entity. */
async function createEntityWith(
  page: Page,
  seed: E2eSeed,
  properties: Record<string, object>,
  values: Record<string, unknown>,
): Promise<{ blueprint: string; path: string }> {
  await continueAsJustVerified(page, seed.tenants.customization.users.admin);
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Catalog', exact: true })).toBeVisible();
  const blueprint = uniqueName('pages');
  const created = await apiPost(page, '/v1/blueprints', {
    identifier: blueprint,
    title: { en: blueprint },
    schema: { properties },
  });
  expect(created.status, 'the blueprint is created').toBeLessThan(300);
  await write(page, blueprint, 'one', values);
  return { blueprint, path: entityPath({ blueprint, identifier: 'one' }) };
}

async function write(
  page: Page,
  blueprint: string,
  identifier: string,
  properties: Record<string, unknown>,
): Promise<void> {
  const entity = { identifier, title: `Entity ${identifier}`, spec: { properties } };
  const { status } = await apiPost(page, `/v1/blueprints/${blueprint}/entities`, entity);
  expect(status, 'the entity is created').toBeLessThan(300);
}

const tab = (page: Page, name: string): Locator => page.getByRole('tab', { name, exact: true });
const panel = (page: Page, name: string): Locator =>
  page.getByRole('tabpanel', { name, exact: true });

test('A timer that ends starts the workflow that waits for it, once', async ({ page, seed }) => {
  test.setTimeout(240_000);
  const timer = { type: 'string', format: 'timer', title: { en: 'Access' } };
  const { blueprint } = await createEntityWith(page, seed, { access: timer, trial: timer }, {});
  const written = await createBlueprint(page, 'ended');

  // GIVEN a workflow for the end of one of the two timers
  const definition = inOrder(uniqueName('ends'), uniqueName('Take the access out'), [
    {
      identifier: 'end',
      config: {
        type: 'EVENT_TRIGGER',
        published: true,
        event: {
          type: 'TIMER_PROPERTY_EXPIRED',
          blueprintIdentifier: blueprint,
          propertyIdentifier: 'access',
        },
      },
    },
    {
      identifier: 'record',
      title: 'Record it',
      config: {
        type: 'UPSERT_ENTITY',
        blueprintIdentifier: written,
        mapping: {
          identifier: 'end-of-{{ .outputs.trigger.event.identifier }}',
          title: 'The {{ .outputs.trigger.event.property }} ended',
        },
      },
    },
  ]);
  await createWorkflow(page, definition);

  // WHEN both dates come
  const soon = new Date(Date.now() + 5_000).toISOString();
  await write(page, blueprint, 'guest', { access: soon, trial: soon });

  // THEN there is one run, of that timer
  const runs = page.getByRole('list', { name: 'Runs', exact: true });
  await expect(async () => {
    await page.goto(workflowPath(definition));
    await expect(runs).toBeVisible();
  }).toPass({ timeout: RUN_TIMEOUT_MS });
  await expect(runs.getByRole('listitem')).toHaveCount(1);
  await runs.getByRole('link').click();
  await expectRunState(page, 'Succeeded');
  await page.goto(entityPath({ blueprint: written, identifier: 'end-of-guest' }));
  await expect(
    page.getByRole('heading', { level: 1, name: 'The access ended', exact: true }),
  ).toBeVisible();

  // AND the page of the entity says that it ended
  await page.goto(entityPath({ blueprint, identifier: 'guest' }));
  const spec = page.getByRole('region', { name: 'Spec', exact: true });
  await expect(spec.getByText(/· Ended /)).toHaveCount(2);
  await expectAccessible(page, 'entity, two timers that ended', spec);
});

test.describe('the page of another site', () => {
  test.use({ allowEmbeddedOrigin: true });

  test('is inside of Tayzu only when the installation names its site', async ({
    page,
    seed,
    guard,
  }) => {
    test.setTimeout(180_000);
    const embedded = (title: string) => ({
      type: 'string',
      format: 'url',
      spec: 'embedded-url',
      title: { en: title },
    });
    // It answers as a site that lets others show it, and says what it knows of who shows it.
    await page.route(`${EMBEDDED_ORIGIN}/**`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="en"><title>Board</title><h1>The board</h1>
          <p id="from"></p>
          <script>document.getElementById('from').textContent = 'from:' + document.referrer;</script>`,
      }),
    );
    const { path } = await createEntityWith(
      page,
      seed,
      { board: embedded('Board'), other: embedded('Other') },
      { board: `${EMBEDDED_ORIGIN}/team`, other: 'https://board.example@bad.example/' },
    );

    // GIVEN a site of the list
    await page.goto(path);
    await tab(page, 'Board').click();
    const frame = page.frameLocator('iframe[title="Board"]');
    await expect(frame.getByRole('heading', { name: 'The board', exact: true })).toBeVisible();
    // Its scripts run, and it is not told where it is.
    await expect(frame.locator('#from')).toHaveText('from:');
    await expect(panel(page, 'Board').getByRole('link')).toHaveText('Open it in board.example');
    await expectAccessible(page, 'the page of another site', panel(page, 'Board'));

    // AND one that is not
    await tab(page, 'Other').click();
    const other = panel(page, 'Other');
    await expect(other.getByRole('link')).toHaveText('Open it in bad.example');
    await expect(other.getByText('Only https addresses', { exact: false })).toBeVisible();
    await expect(page.locator('iframe')).toHaveCount(0);
    expect(guard.cspViolations).toEqual([]);

    // THEN the browser refuses it too, whatever the app does
    await page.evaluate(`(() => {
      const frame = document.createElement('iframe');
      frame.src = 'https://bad.example/';
      document.body.append(frame);
    })()`);
    await expect
      .poll(() => guard.cspViolations.map(({ directive }) => directive))
      .toEqual(['frame-src']);
    // These are what this test looks for.
    guard.cspViolations.length = 0;
    await expect.poll(() => guard.consoleErrors.length).toBeGreaterThan(0);
    expect(guard.consoleErrors.every((line) => line.includes('frame-src'))).toBe(true);
    guard.consoleErrors.length = 0;
  });
});

const DESCRIPTION = `openapi: 3.1.0
info: { title: Payments, version: 2.1.0, description: How to **charge** a card. }
servers: [{ url: https://payments.example.com }]
paths:
  /charges/{id}:
    get:
      tags: [Charges]
      summary: One charge
      parameters:
        - { name: id, in: path, required: true, schema: { type: string } }
      responses:
        "200":
          description: The charge
          content: { application/json: { schema: { $ref: "#/components/schemas/Charge" } } }
components:
  schemas:
    Charge: { type: object, properties: { amount: { type: integer }, parent: { $ref: "#/components/schemas/Charge" } } }
`;

test('A runbook and the description of an API, in their tabs', async ({ page, seed }) => {
  test.setTimeout(240_000);
  const { path } = await createEntityWith(
    page,
    seed,
    {
      runbook: { type: 'string', format: 'markdown', title: { en: 'Runbook' } },
      api: { type: 'string', format: 'yaml', spec: 'open-api', title: { en: 'API' } },
      docs: { type: 'object', format: 'labeled-url', title: { en: 'Docs' } },
    },
    {
      runbook: 'How to restart it\n\n## First\n\nLook at the **queue**.',
      api: DESCRIPTION,
      docs: { url: 'https://wiki.example.com/pay', displayText: 'board.example' },
    },
  );

  await page.goto(path);
  await expect(page.getByRole('link', { name: 'board.example (wiki.example.com)' })).toBeVisible();
  await page.getByRole('link', { name: 'How to restart it', exact: true }).click();
  const runbook = panel(page, 'Runbook');
  await expect(runbook.getByRole('heading', { name: 'First', exact: true })).toBeVisible();
  await expectAccessible(page, 'a runbook', runbook);

  await tab(page, 'API').click();
  const api = panel(page, 'API');
  await expect(api.getByText('Payments', { exact: true })).toBeVisible();
  await api.getByRole('button').filter({ hasText: '/charges/{id}' }).click();
  await expect(api.getByText('amount', { exact: true })).toBeVisible();
  await expect(api.getByText('It contains itself, so it stops here.')).toBeVisible();
  await expectAccessible(page, 'the description of an API', api);

  // The address of a tab opens it.
  await page.reload();
  await expect(panel(page, 'API').getByText('Payments', { exact: true })).toBeVisible();
});
