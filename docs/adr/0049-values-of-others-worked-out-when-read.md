# ADR-0049: Values that come from other entities are worked out when read, and only jq is stored

- **Status**: Accepted
- **Date**: 2026-12-29
- **Change**: [`011-catalog-advanced-properties`](../../openspec/changes/archive/2026-12-29-011-catalog-advanced-properties/design.md)
  (design D3, D4, D5, D7)

## Context

A blueprint can have three kinds of properties that nobody writes: a **mirror** shows a value of a
related entity, an **aggregation** counts or adds entities, and a **calculation** is a jq
expression over the entity. They have to be shown, filtered and used by a scorecard.

Port stores the aggregations and repeats them every 15 minutes. In Tayzu not everybody sees every
entity, so one stored number is not right for everybody.

## Decision

1. **A mirror and an aggregation are SQL, worked out when they are read**, apart from the page. It
   is what [ADR-0044](0044-scorecard-level-calculated-when-read.md) does with a level.
2. **Each entity on the way counts only if the caller can list it**, the ones in the middle too. So
   two people can see two numbers.
3. **A calculation is stored**, because jq cannot run inside of a query. The workflows worker follows
   the changes and stores the value some seconds later, with the version of its entity and the
   definition that it comes from. A value of another definition is never shown.
4. **A calculation that reads a mirror or an aggregation is restricted**: it was worked out with
   everything, so only who can list everything gets it.
5. **They are not a change.** A new value makes no version, no event and starts no workflow.
6. **A rule of a scorecard waits for the calculations** that it uses, so that a value that arrives
   late is not told as a rule that changed.

## Alternatives considered

- **To store the aggregations, as Port.** Rejected: a value that is up to 15 minutes old, a pass over
  everything four times an hour, and no way to show each person only what they can see.
- **To evaluate jq inside of the write.** Rejected: a sync of 10,000 entities would wait for it, and
  the pass over everything, when a definition changes, would be needed anyway.
- **To store a value for each group of permissions.** Rejected: the groups change with each team and
  role, and each change would be a pass over everything.

## Consequences

- A mirror and an aggregation are never old, and there is nothing to repair.
- A calculation says when it is not ready or is from before the last change, and the page asks again.
- A calculation that uses `now`, a mirror or an aggregation can be up to an hour old.
- **A filter by an aggregation over many entities can take too long.** Over 100,000 entities and
  500,000 related ones it took from 0.7 to 1.9 seconds for who sees everything, and from 2.5 to 3.4
  for who sees a part. The limit is 3 seconds, and then the search says that it takes too long.
- The worker works out some 2,000 entities in a second, with 20 calculations each.
