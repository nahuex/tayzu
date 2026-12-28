# Proposal: 012-scorecards-core

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-28 (`design.md` Q1).

## Why

The catalog knows what a service is, and not how good it is. An organization that wants every critical service to have an
owner, a runbook and a recent deploy has to look at each one. Port answers that with scorecards: rules that give each
entity a level, such as Bronze or Gold.

## What Changes

- **A blueprint can have scorecards.** Each one has levels, rules and an optional filter, in Port's JSON. An entity has the
  highest level whose rules, and those of every level before it, it passes.
- **The level is always the current one.** It is calculated when somebody looks, from what the catalog has at that moment.
- **The page of an entity has a tab _Scorecards_**, with its level and each rule, passed or not.
- **The table of a blueprint has a column for each scorecard**, and can be filtered by level and by rule.
- **A page _Scorecards_** shows how many entities each level has, and how many pass each rule.
- **Administrators, and the moderators of the blueprint, write them**, as JSON, on that page.

Not in this change:

- Something that starts when a level changes, history over time, and groups of scorecards (`013`).
- Scorecards in dashboards of one's own (`020`), and as a gate for agents (`028`).
- Port's blueprints `_scorecard`, `_rule` and `_rule_result` (`design.md` D2).
- A form to write one (T1).

## Capabilities

### New Capabilities

- `scorecards`: their definition, the level of an entity, the numbers of a blueprint, and who can do what.

### Modified Capabilities

- `catalog-query`: a rule of a filter can ask for a level, or for a rule of a scorecard.
- `catalog-ui-core`: the tab, the columns, and the page.

## Impact

- **Database**: one migration, `0024`, with one table. **Cerbos**: one new kind, `scorecard`. Both need Checkpoint 3.
- **API**: eight operations. **Web app**: one page, one tab, and columns.
- **Dependencies, infrastructure, secrets and workers**: none.
- **References**: the row of scorecards in `docs/references/platform-engineering/README.md`: levels from thresholds of risk
  (`VULN`), and rules for each entity kept apart from the totals (`K8S`). Port's pages on scorecards were read on 2026-12-28.
