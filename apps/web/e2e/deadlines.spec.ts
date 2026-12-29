/**
 * 057 task 6.1 (design D1 to D6): a rule with a deadline, an exception that another person approves,
 * and a workflow that starts when the rule is late. Against the stack of `scripts/ci/e2e.sh`, through
 * the shared fixture (every test also fails on a CSP violation, a console error, an undeclared error
 * answer or a request to another origin). The worker is the real one: only the days are moved. The
 * accessibility is here too, in both themes and at both widths.
 */
import { randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';

import { expectAccessible } from './fixtures/accessible.js';
import { apiGet } from './fixtures/browser-api.js';
import { continueAs, continueAsJustVerified } from './fixtures/customization.js';
import { letDaysPass, RECEIVER_HOST, receivedAt } from './fixtures/receiver-control.js';
import {
  RULE,
  SCORECARDS_PATH,
  createCatalog,
  expectScorecardPage,
  newScorecard,
  openEntityScorecard,
  scorecardPath,
  scorecardText,
} from './fixtures/scorecards.js';
import { expect, test } from './fixtures/test.js';
import { createWorkflow, inOrder, submitDefinition, uniqueName } from './fixtures/workflows.js';

test.use({ locale: 'en-US', signInBudget: 2 });

const REASON = 'The provider gives the address next week.';

async function tenantOf(page: Page): Promise<string> {
  const { body } = await apiGet(page, '/v1/me');
  return (body as { readonly organization: { readonly id: string } }).organization.id;
}

/** `days` from now, as a `datetime-local` input takes it. */
function inDays(days: number): string {
  const date = new Date(Date.now() + days * 86_400_000);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

test('A member asks for more time, an administrator gives it, and a workflow starts when the rule is late', async ({
  page,
  seed,
}) => {
  test.setTimeout(300_000);
  const { admin, member } = seed.tenants.customization.users;
  const main = page.getByRole('main');

  // GIVEN a rule with a deadline, and an entity that does not pass it
  await continueAsJustVerified(page, admin);
  const { blueprint, incomplete } = await createCatalog(page);
  const tenantId = await tenantOf(page);
  const { rules, ...plain } = newScorecard();
  const scorecard = {
    ...plain,
    rules: rules.map((rule) => ({ ...(rule as object), deadline: { days: 2, remindDays: [1] } })),
  };
  await page.goto(`/new-scorecard?blueprint=${blueprint.identifier}`);
  await submitDefinition(page, scorecardText(scorecard));
  await expectScorecardPage(page, blueprint, scorecard);

  // AND a workflow for what is late
  const path = `/late/${randomUUID()}`;
  await createWorkflow(
    page,
    inOrder(uniqueName('late'), uniqueName('Tell what is late'), [
      {
        identifier: 'late',
        title: 'A rule is late',
        config: {
          type: 'EVENT_TRIGGER',
          published: true,
          event: {
            type: 'TIMER_PROPERTY_EXPIRED',
            blueprintIdentifier: '_rule_result',
            propertyIdentifier: 'due_date',
          },
          condition: {
            type: 'JQ',
            expressions: [`.diff.after.properties.scorecard == "${scorecard.identifier}"`],
            combinator: 'and',
          },
        },
      },
      {
        identifier: 'tell',
        title: 'Tell it',
        config: {
          type: 'WEBHOOK',
          url: `https://${RECEIVER_HOST}${path}`,
          body: {
            rule: '{{ .outputs.trigger.diff.after.title }}',
            entity: '{{ .outputs.trigger.impactedEntity.title }}',
            left: '{{ .outputs.trigger.diff.after.properties.days_left }}',
          },
        },
      },
    ]),
  );

  // WHEN a member opens the entity THEN the rule says how much is left
  await continueAs(page, member);
  await expect(async () => {
    const own = await openEntityScorecard(page, incomplete, scorecard);
    await expect(own.getByText(/^Due in 1 day$/)).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });

  // WHEN they ask for more time
  const own = await openEntityScorecard(page, incomplete, scorecard);
  await own.getByRole('button', { name: `Ask for an exception: ${RULE}`, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Exception for ${RULE}`, exact: true });
  await dialog.getByRole('textbox', { name: 'Why', exact: true }).fill(REASON);
  await dialog.getByLabel('Until when', { exact: true }).fill(inDays(1));
  await dialog.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(dialog.getByText('Choose a date after the one', { exact: false })).toBeVisible();
  await expectAccessible(page, 'ask for an exception, with an error', dialog);
  await dialog.getByLabel('Until when', { exact: true }).fill(inDays(5));
  await dialog.getByRole('button', { name: 'Ask', exact: true }).click();

  // THEN it waits, and they cannot decide it
  await expect(dialog).toHaveCount(0);
  await expect(own.getByText(/^An exception waits for an answer, until /)).toBeVisible();
  await expect(own.getByText(REASON, { exact: true })).toBeVisible();
  await expect(own.getByRole('button', { name: 'Withdraw', exact: true })).toBeVisible();
  await expect(own.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  await expectAccessible(page, 'entity, an exception that waits', own);

  // WHEN an administrator opens the scorecards THEN one waits for them
  await continueAs(page, admin);
  await page.goto(SCORECARDS_PATH);
  const item = main.getByRole('listitem').filter({ hasText: scorecard.title });
  await expect(item.getByText('1 exception waits for you', { exact: true })).toBeVisible();
  await item.getByRole('link', { name: scorecard.title, exact: true }).click();

  // AND they approve it
  const exceptions = main.getByRole('region', { name: 'Exceptions', exact: true });
  await expect(exceptions.getByText(REASON, { exact: true })).toBeVisible();
  await expectAccessible(page, 'scorecard, its deadlines and exceptions', main);
  await exceptions.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(exceptions.getByText(/^With an exception until /)).toBeFocused();

  // THEN the date moves and the level does not
  await continueAs(page, member);
  const later = await openEntityScorecard(page, incomplete, scorecard);
  await expect(later.getByText(/^Due in 4 days$/)).toBeVisible();
  await expect(later.getByText(/^With an exception until /)).toBeVisible();
  await expect(later.getByText('Basic', { exact: true })).toBeVisible();
  await expect(later.getByText('Not passed', { exact: true })).toBeVisible();
  expect(await receivedAt(path)).toHaveLength(0);

  // WHEN the administrator takes it back, and the days pass
  await continueAs(page, admin);
  await page.goto(scorecardPath(blueprint, scorecard));
  await exceptions.getByRole('button', { name: 'Take back', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Take back this exception?', exact: true })
    .getByRole('button', { name: 'Take back', exact: true })
    .click();
  await expect(exceptions.getByText(/^The exception was taken back\. /)).toBeFocused();
  expect(await letDaysPass({ tenantId, entity: incomplete.identifier, days: 3 })).toBe(1);

  // THEN the workflow says it once
  await expect.poll(() => receivedAt(path), { timeout: 90_000 }).toHaveLength(1);
  const [request] = await receivedAt(path);
  expect(JSON.parse(request?.body ?? '{}')).toEqual({
    rule: RULE,
    entity: incomplete.title,
    left: 0,
  });

  // AND it is in the list of what is late
  await page.reload();
  const deadlines = main.getByRole('region', { name: 'Deadlines', exact: true });
  await deadlines.getByRole('checkbox', { name: 'What is late', exact: true }).check();
  const late = deadlines.getByRole('listitem');
  await expect(late).toHaveCount(1);
  await expect(late.getByText(/^Late: it was due .* ago$/)).toBeVisible();
  await late.getByRole('link', { name: incomplete.title, exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('tab') === 'scorecards');
  await expectAccessible(page, 'entity, a rule that is late', main);
});
