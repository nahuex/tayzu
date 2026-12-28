# ADR-0044: The level of a scorecard is calculated when it is read

- **Status**: Accepted
- **Date**: 2026-12-28. [ADR-0045](0045-results-stored-only-for-a-trigger.md) adds what a workflow needs
- **Change**: [`012-scorecards-core`](../../openspec/changes/archive/2026-12-28-012-scorecards-core/design.md) (design D2, D3 and D6; Resolved decisions Q1 to Q5)

## Context

A scorecard gives each entity of a blueprint a level, from rules about the entity. A blueprint
can have many thousands of entities, and any change of an entity, of a rule or of the
date ("changed in the last 30 days") can change a level.

Port stores the result of every rule for every entity, up to five million, and calculates
them in the background.

## Decision

1. **Nothing about a result is stored.** The rules of a scorecard are filters of
   [ADR-0034](0034-catalog-filter-language.md), and the level is one SQL expression that is
   read with the entity.
2. **One entity and a page are read by lookups, a whole blueprint by sets.** The document of
   an entity is read once for all the rules.
3. **The numbers of a scorecard are a search**: the same time limit and the same number at
   once.
4. **A rule that cannot be checked is not passed**, and says so. Nobody gets a better level by
   deleting a property.
5. **A level is not an access control.** Policies do not read it. Administrators and the
   moderators of a blueprint write its scorecards, and every member can read them.

## Alternatives considered

- **Store each result, as Port does.** Rejected: a level can be old, a rule about dates has
  to be calculated again every day, and a change of one rule writes as many rows as there are
  entities. It needs one more worker and its queue.
- **Store only the level of each entity.** Rejected for now, for the same reasons. An event
  when a level changes (`013`) can compare the entity before and after its change.
- **Calculate in the application.** Rejected: the numbers of a scorecard would read every
  entity of the blueprint out of the database.

## Consequences

- A level is never old, and there is nothing to repair or to wait for.
- There is no history, and no event when a level changes.
- The numbers of a blueprint cost more with its size. Over 100,000 entities of about 3 KB, they take
  1.7 s with 20 rules about properties, and 10 s with a scorecard at all its limits, which is over the
  three seconds of a search. Then the page says that there are too many. Stored totals
  are for when somebody has that.
- A list of entities is never slower for it: the levels are asked for after the rows.
