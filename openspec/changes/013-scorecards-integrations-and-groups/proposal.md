# Proposal: 013-scorecards-integrations-and-groups

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-28 (`design.md` Q2).

## Why

With `012`, somebody has to look at a scorecard to know that a service got worse. And an organization that asks the same of
its services, libraries and websites writes the same scorecard three times, and has three numbers instead of one.

## What Changes

- **A workflow can start when an entity stops passing a rule, or passes it again.** It is Port's trigger on `_rule_result`,
  with Port's JSON. With the nodes of today it can call a webhook, ask a person, or write an entity: a message in a chat, an
  issue, or a task.
- **Also when it is only time that passed.** "Deployed in the last 30 days" stops being true with nobody changing anything.
- **A group of scorecards**: the same rules for several blueprints, or rules of each one with the same levels. It is written
  once, and each blueprint has its scorecard.
- **A page for each group**, with the numbers of all of its blueprints together and of each one.

Not in this change:

- **Deadlines**: how many days somebody has to repair a rule, reminders and exceptions. They need the timers of `011`, so
  they go to a change of their own, `057-scorecard-deadlines` (`design.md` D8).
- Jira and GitHub nodes (`021`, `054`), and Slack and email (`034`). A webhook can do them today.
- History over time, and a chart of it (`035`).
- Starting something when an entity is new and does not pass a rule (T1).

## Capabilities

### Modified Capabilities

- `scorecards`: groups.
- `workflows`: the trigger on the result of a rule.
- `catalog-ui-core`: the page of a group.

## Impact

- **Database**: one migration, `0025`: the groups, and the last result of each rule for the organizations with such a
  trigger. **Cerbos**: one new kind, `scorecard_group`. Both need Checkpoint 3.
- **API**: five operations. **Web app**: two pages. **Worker**: one more thing to do before it reads the changes.
- **Dependencies, infrastructure and secrets**: none.
- **References**: `VULN` and `SPE4`, in the row of scorecards of `docs/references/platform-engineering/README.md`. Port's
  pages on groups, on the event trigger and on its automations were read on 2026-12-28.
