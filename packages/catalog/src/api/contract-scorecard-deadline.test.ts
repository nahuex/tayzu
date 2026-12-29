/**
 * Task 2.1 of 057-scorecard-deadlines (design D1): the answers of the contract have the `deadline`
 * of a rule. An output schema takes out what it does not declare, so a missing one is silent.
 */
import { describe, expect, it } from 'vitest';

import { catalogContract } from './contract.js';

const { scorecards, scorecardGroups } = catalogContract;

const by = { type: 'user', id: 'caller' };
const rule = {
  identifier: 'has-owner',
  title: 'Has an owner',
  level: 'Bronze',
  query: { combinator: 'and', conditions: [{ property: '$team', operator: 'isNotEmpty' }] },
};
const RULES = [
  { ...rule, deadline: { days: 30, remindDays: [7, 1] } },
  { ...rule, identifier: 'no-reminder', deadline: { days: 90 } },
  { ...rule, identifier: 'no-deadline' },
];
const COMMON = {
  identifier: 'readiness',
  title: 'Readiness',
  levels: [
    { title: 'Basic', color: 'paleBlue' },
    { title: 'Bronze', color: 'bronze' },
  ],
  version: 1,
  createdAt: '2026-12-29T00:00:00.000Z',
  createdBy: by,
  updatedAt: '2026-12-29T00:00:00.000Z',
  updatedBy: by,
  canUpdate: true,
};
const SCORECARD = { ...COMMON, blueprint: 'service', rules: RULES };
const GROUP = { ...COMMON, members: [] };
const SHARED = { ...GROUP, blueprints: ['service'], rules: RULES };
const OWN = { ...GROUP, scorecards: { service: { rules: RULES } } };

describe('the deadline of a rule in the contract', () => {
  it.each([
    { name: 'scorecards.create', procedure: scorecards.create, output: SCORECARD },
    { name: 'scorecards.get', procedure: scorecards.get, output: SCORECARD },
    { name: 'scorecards.update', procedure: scorecards.update, output: SCORECARD },
    { name: 'scorecardGroups.get, shared', procedure: scorecardGroups.get, output: SHARED },
    { name: 'scorecardGroups.get, of each one', procedure: scorecardGroups.get, output: OWN },
  ])('$name gives it back', async ({ procedure, output }) => {
    const schema = procedure['~orpc'].outputSchema;

    expect(await schema?.['~standard'].validate(output)).toEqual({ value: output });
  });
});
