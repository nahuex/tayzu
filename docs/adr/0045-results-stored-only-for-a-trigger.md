# ADR-0045: The results of the rules are stored only for who has a trigger on them

- **Status**: Accepted
- **Date**: 2026-12-28
- **Change**: [`013-scorecards-integrations-and-groups`](../../openspec/changes/archive/2026-12-28-013-scorecards-integrations-and-groups/design.md) (design D1 to D3 and D7; Resolved decisions Q1 to Q4)

## Context

A workflow has to start when an entity stops passing a rule of a scorecard. The level is
calculated when it is read ([ADR-0044](0044-scorecard-level-calculated-when-read.md)), so nobody notices when it changes, and a rule
such as "deployed in the last 30 days" breaks with no change of anything.

## Decision

1. **The last result of each rule is stored, only while the organization has a published workflow with the
   trigger `_rule_result`.** The pages never read it: they still calculate.
2. **A loop of its own in the worker of the workflows** reads the changes of the catalog, evaluates those entities with
   the same SQL as the pages, and writes one event for each rule that is different. Every hour it evaluates again
   the rules about dates.
3. **What is new starts nothing**: the first time, a scorecard, a rule or a blueprint that changes, an entity that
   is new, or one that enters or leaves the filter. It is stored and is not an event.
4. **Everybody who changed the entity since the last evaluation is stored as a cause**, up to 50 people,
   agents and machines with the last change of each one, so that nobody can approve what they caused ([ADR-0043](0043-who-can-answer-an-approval.md)), and two workflows cannot start each
   other for ever.

## Alternatives considered

- **Compare the entity before and after each change, with nothing stored.** This is what ADR-0044 suggested. It has no table
  and knows exactly who caused each result. Rejected: it never sees that time passed, and that is
  what most rules about deploys, scans and certificates say.
- **Store the results always, as Port does.** Rejected: up to a million rows for a blueprint, for
  organizations that would not use them.
- **Evaluate inside the write of the entity.** Rejected: every write would wait for up to 300 rules.

## Consequences

- An organization without the trigger pays nothing.
- A notice arrives some seconds after the change, or within an hour when it is only the time.
- Two changes between two readings are one, so a rule that breaks and is repaired in those seconds starts nothing.
- The first time, with 100,000 entities, takes less than a minute with 3 scorecards of 10 rules, and 11 minutes with 10
  scorecards at their limits.
- `catalog_change_event` grows with one row for each result that changes. Its retention is for `015`.

## Addendum, 2026-12-29: the dates of the rules

[`057-scorecard-deadlines`](../../openspec/changes/archive/2026-12-29-057-scorecard-deadlines/design.md) (design D2, D3) stores something else
about the rules: until when an entity has to pass each one that has a `deadline`.

- **They are stored while a scorecard has a deadline**, with or without a trigger, only for the rules with one that are not
  passed. The page of an entity needs the date, and it cannot be calculated: it says since when the rule is broken.
- **They have tables and a loop of their own.** The two open, start again and wait for different reasons, so an organization
  with a trigger and a deadline evaluates twice. The evaluation is the same code.
- The pages still calculate if a rule is passed. They read only the date, and never show one of a rule that is passed.
- The dates give notices of `_rule_result` too, with `TIMER_PROPERTY_EXPIRED`. Point 4 is the same for them.
- An organization without a deadline still pays nothing for this.
