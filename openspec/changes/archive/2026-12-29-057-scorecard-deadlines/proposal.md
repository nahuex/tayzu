# Proposal: 057-scorecard-deadlines

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-29 (`design.md` Q1).

## Why

A scorecard says that a service has no owner, and nothing says by when it has to have one. Nobody is told, what is late looks
the same as what broke today, and a team with a good reason not to repair something has no place to say it.

## What Changes

- **A rule can have a deadline**: how many days there are to repair it from when it breaks, and when to remind.
- **What is late is seen**: in the page of the entity, and in the page of the scorecard with the first to end at the top.
- **A workflow can start** with a reminder, and when the time is over: to write in a chat, or to open an issue.
- **Exceptions**: whoever can edit an entity asks for more time for one rule, with a reason and an end, and another person
  approves it.

Not in this change (`design.md` D7):

- Messages that Tayzu sends by itself (`034`), and a campaign with one date for many entities.

## Capabilities

### Modified Capabilities

- `scorecards`: the deadline of a rule, what is late, and the exceptions.
- `workflows`: a trigger for a reminder and for the end of a deadline.

## Impact

- **One migration, `0029`** (Checkpoint 3): four tables, and what `tayzu_workflows` can read of two of them.
- **One Cerbos policy**, `scorecard_exception` (Checkpoint 3).
- `packages/catalog`, `packages/authz`, `packages/workflows` and `apps/web`.
- An organization with no deadline pays nothing, as today. No new dependency.
