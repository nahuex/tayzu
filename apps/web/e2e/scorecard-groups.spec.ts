/**
 * 013 task 6.4 (design D1 to D4 and D9): a group of scorecards for two blueprints, and a workflow
 * that starts when an entity of one of them breaks its rule. Against the stack of
 * `scripts/ci/e2e.sh`, through the shared fixture (every test also fails on a CSP violation, a
 * console error, an undeclared error answer or a request to another origin). The worker and the
 * receiver of the webhook are the real ones. The accessibility of the pages is in `a11y.spec.ts`.
 */
import { randomUUID } from 'node:crypto';

import { continueAs, continueAsJustVerified } from './fixtures/customization.js';
import { RECEIVER_HOST, receivedAt } from './fixtures/receiver-control.js';
import {
  RULE,
  SCORECARDS_PATH,
  breakRule,
  createCatalog,
  createGroup,
  groupPath,
  memberName,
  newGroup,
  openEntityScorecard,
  repair,
} from './fixtures/scorecards.js';
import { expect, test } from './fixtures/test.js';
import { createWorkflow, definitionArea, inOrder, uniqueName } from './fixtures/workflows.js';

test.use({ locale: 'en-US', signInBudget: 2 });

test('An administrator writes a standard for two blueprints, and a webhook says when an entity breaks it', async ({
  page,
  seed,
}) => {
  test.setTimeout(240_000);
  const { admin, member } = seed.tenants.customization.users;
  const main = page.getByRole('main');

  // GIVEN two blueprints, each with an entity that has an address and one that does not
  await continueAsJustVerified(page, admin);
  const first = await createCatalog(page);
  const second = await createCatalog(page);

  // WHEN an administrator writes the same rule for both
  const group = newGroup([first.blueprint, second.blueprint]);
  await createGroup(page, group);

  // THEN its page has the numbers of both together, and of each one
  const levels = main.getByRole('region', { name: 'Levels', exact: true });
  await expect(
    levels.getByText('4 entities, of the ones that you can see', { exact: true }),
  ).toBeVisible();
  await expect(levels.getByRole('listitem')).toHaveText([
    /^Basic\s*2 \(50%\)$/,
    /^Gold\s*2 \(50%\)$/,
  ]);
  for (const { blueprint } of [first, second]) {
    const row = main.getByRole('row').filter({ hasText: blueprint.title });
    await expect(row.getByRole('cell')).toHaveText(['2', '1', '1']);
  }

  // AND an entity of either has its level, in a scorecard that is changed only with the group
  const own = await openEntityScorecard(page, second.complete, group);
  await expect(own.getByRole('group', { name: 'Gold', exact: true })).toContainText(RULE);
  const scorecard = memberName(first.blueprint, group);
  await page.goto(`${SCORECARDS_PATH}/${first.blueprint.identifier}/${scorecard}`);
  await expect(main.getByRole('link', { name: group.title, exact: true })).toHaveAttribute(
    'href',
    groupPath(group),
  );
  await expect(definitionArea(page)).toHaveCount(0);

  // GIVEN a workflow for the entities that stop passing a rule of the first blueprint
  const path = `/broken/${randomUUID()}`;
  const definition = inOrder(uniqueName('broken'), uniqueName('Tell that a rule is broken'), [
    {
      identifier: 'broken',
      title: 'A rule is broken',
      config: {
        type: 'EVENT_TRIGGER',
        published: true,
        event: { type: 'ENTITY_UPDATED', blueprintIdentifier: '_rule_result' },
        condition: {
          type: 'JQ',
          expressions: [
            `.diff.after.properties.scorecard == "${scorecard}"`,
            '.diff.before.properties.result == "Passed"',
            '.diff.after.properties.result == "Not passed"',
          ],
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
          level: '{{ .outputs.trigger.diff.after.properties.scorecard_level }}',
        },
      },
    },
  ]);
  await createWorkflow(page, definition);

  // WHEN an entity of it breaks the rule THEN the webhook receives it. What is broken before the
  // first pass over the entities starts nothing, so it is repaired and broken until that has ended.
  await expect(async () => {
    await repair(page, first.complete);
    await page.waitForTimeout(7_000);
    await breakRule(page, first.complete);
    await expect.poll(() => receivedAt(path), { timeout: 20_000 }).not.toHaveLength(0);
  }).toPass({ timeout: 150_000 });
  const [request] = await receivedAt(path);
  expect(JSON.parse(request?.body ?? '{}')).toEqual({
    rule: RULE,
    entity: first.complete.title,
    level: 'Basic',
  });

  // AND a member sees the group, and cannot change it
  await continueAs(page, member);
  await page.goto(`${SCORECARDS_PATH}?tab=groups`);
  await expect(main.getByRole('link', { name: 'New group', exact: true })).toHaveCount(0);
  await main.getByRole('link', { name: group.title, exact: true }).click();
  await expect(levels.getByRole('listitem')).toHaveText([
    /^Basic\s*3 \(75%\)$/,
    /^Gold\s*1 \(25%\)$/,
  ]);
  await expect(definitionArea(page)).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
});
