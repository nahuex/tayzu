# Design: 013-scorecards-integrations-and-groups

## Context

`012` calculates a level when somebody reads it (ADR-0044) and stores nothing, so nothing knows when a result changes. `006`
starts a workflow from the changes of the catalog: rows of `catalog_change_event`, read in order, each one once.

## Goals / Non-Goals

**Goals:** a workflow that starts within a minute of a change that breaks a rule, and within two hours when it is time that
broke it. No cost for an organization without such a trigger.

**Non-Goals:** history, deadlines, and an event for each change between two readings.

## Decisions

### D1. The trigger, with Port's JSON

```json
{
  "type": "EVENT_TRIGGER",
  "event": { "type": "ENTITY_UPDATED", "blueprintIdentifier": "_rule_result" },
  "condition": {
    "type": "JQ",
    "expressions": [
      ".diff.before.properties.result == \"Passed\"",
      ".diff.after.properties.result == \"Not passed\"",
      ".impactedEntity.properties.tier == \"critical\""
    ],
    "combinator": "and"
  }
}
```

- `_rule_result` is a name that only this trigger knows. There is no such blueprint, and the catalog does not show one.
- `properties` has `result` (`Passed` or `Not passed`), `result_last_change`, `blueprint`, `entity`, `scorecard`, `rule`,
  `level` (of the rule), and `scorecard_level`: the level of the entity, or `null`. Port has no `scorecard_level`. "It fell
  from Gold" is a condition on it.
- `impactedEntity` is the entity, as in `diff.after` of a change of an entity, when the trigger is read. It is `null` when
  it does not exist any more.
- The type can be `ENTITY_UPDATED` or `ANY_ENTITY_CHANGE`. The other two are refused with their reason (T1).
- Each rule that changes is one event. The limits of `006` for conditions, runs and chains are the same.

### D2. The last result is stored, only for who has such a trigger

A loop of its own in the worker, apart from the one that reads the changes, so a slow or broken evaluation never stops the
triggers of today. Publishing the first trigger on `_rule_result` gives the organization a place in it. In each turn:

1. In one snapshot and without locks, it reads the last change of the catalog, takes the entities that changed since its
   place, and evaluates their scorecards with the SQL of `ofEntity`, as they are now.
2. In a second and short transaction, it moves its place, only if nobody else moved it, and writes the results that are
   different and one row in `catalog_change_event` for each rule that changed. An entity that was deleted meanwhile is left
   out.
3. Every hour it does the same with every entity, only for the scorecards with a condition about dates.

- A scorecard that changes, or a last trigger that goes, is seen within a minute, because neither is a change of an entity.
- **The first time nothing starts.** Publishing the first trigger stores how everything is. The same when the filter, the
  rules or the levels of a scorecard change, when its blueprint changes, when an entity is new, and when it enters or leaves
  the filter: it is stored, and it is not an event. Without this, correcting a rule or removing a property could start
  10,000 workflows, with the name of somebody who did nothing. A new title is not a new start.
- **Two changes between two readings are one.** An entity that broke a rule and was repaired in those seconds starts
  nothing.
- **System blueprints are never evaluated here**, as `006` D5 refuses their events: the identifier of a `_user` is an email,
  and a webhook would send it out.
- **What is stored**, for each scorecard and entity: which rules it does not pass, since when, its level, and the versions
  of the scorecard and of the blueprint. A page never reads it: it still calculates.
- **Limits**: 200 entities and 1,000 events in each step, 5 seconds in each turn, a time for each statement, and one step at
  a time for each organization. It waits while 1,000 of its events are still unread, so that they do not fill the queue of
  the other triggers. The first time, with 100,000 entities, takes less than a minute with 3 scorecards of 10 rules, and 11
  minutes with 10 scorecards at the limits: a step took 1.9 seconds at most.
- When the last trigger is unpublished, the loop deletes the results and the place. The events stay, as every change of the
  catalog, until the organization is deleted.
- It asks Cerbos nothing: it is not an answer to anybody. Only an administrator publishes a trigger and sees its runs.

_Rejected:_ **comparing the entity before and after each change, with nothing stored** (what `012` D2 suggested). It has no
table and knows exactly who caused each result, but it never sees that time passed, and that is what most rules about
deploys, scans and certificates say. _Rejected:_ **storing always**, as Port does: up to a million rows for each blueprint,
for organizations that would not use them.

### D3. Who caused it

The row names the last change of everybody who changed the entity since the last evaluation, up to 50 authors. Who caused
the run is everybody who caused one of them, and its place in a chain is the highest of theirs. So the chain of `006`
stops two workflows that break and repair the same rule, and nobody can hide behind the edit of another person to approve
what they caused (`055`). With more than 50 authors, nobody knows who it was, and `055` already says what that means. When
it was only time, the cause is `system`, and whoever the step names can answer. As with every event, the workflow does not
see who it was.

### D4. A group

Port's JSON, with one of these two shapes:

```json
{
  "identifier": "readiness",
  "title": "Readiness",
  "levels": [],
  "blueprints": ["service", "library"],
  "rules": [],
  "filters": {}
}
```

```json
{
  "identifier": "readiness",
  "title": "Readiness",
  "levels": [],
  "scorecards": { "service": { "rules": [], "filter": {} } }
}
```

- **Each blueprint gets a real scorecard**, `<blueprint>_<group>`, so its tab, its columns, its filters and its events are
  the ones of `012`. All of them have the levels and the title of the group.
- Saving a group writes its scorecards in one transaction: it creates, changes and deletes them until they match. A rule
  that does not fit one blueprint refuses all, and says which one.
- **A scorecard of a group is changed and deleted only through the group.** To have one apart, one is written by hand.
- **It never takes one that somebody wrote by hand.** If `service_readiness` exists already, or `service` has 10, all is
  refused, with its name.
- Deleting a group deletes its scorecards, and the page says how many. The blueprints of a group are the ones of its
  scorecards, so deleting a blueprint takes it out.
- Only the scorecards that are different are written, each one with its entry in the audit log.
- The locks go always in the same order: the group, its blueprints by their id, and their scorecards.
- System blueprints are refused.
- Limits: 20 blueprints in a group, 50 groups in an organization, and 35 characters in its identifier. The scorecards count
  in the 10 of each blueprint.
- Refused, with their reason: `groupProperties`, `scorecardProperties` and their relations, as in `012` D1.
- Port's other routes are not here: making a group from a scorecard, and adding or taking out one (T2).

### D5. The operations of a group

| Operation | Route | Who |
| --- | --- | --- |
| `scorecardGroups.list` | `GET /v1/scorecard-groups` | `list` |
| `scorecardGroups.get` | `GET /v1/scorecard-groups/{group}` | `view` |
| `scorecardGroups.create` | `POST /v1/scorecard-groups` | `create` |
| `scorecardGroups.update` | `PUT /v1/scorecard-groups/{group}`, with `expectedVersion` | `update` |
| `scorecardGroups.delete` | `DELETE /v1/scorecard-groups/{group}` | `delete` |

There is no operation for the numbers. The page asks for the `summary` of each scorecard, two at a time, and adds them. So
each one has its three seconds, the places of a search are respected, and one that is too large does not hide the others.

### D6. Cerbos: the kind `scorecard_group`

Administrators do everything. Members read. **Moderators do not write them**: a group writes in several blueprints, and they
moderate some. They still write their own scorecards. An agent has what its roles give; the workers, nothing.

### D7. The tables

Migration `0025`, with the isolation, the grants and the purge of `0024`:

- `catalog_scorecard_group`: the identifier, the definition without its blueprints, the version and the authors.
- `catalog_scorecard.group_id`, which can be null, with a foreign key inside the organization that deletes in cascade.
- `catalog_rule_result`: the scorecard, the entity, the rules not passed with their dates, the level, and the basis: a hash of
  the filter, the levels, the rules, and the types of the properties that they use. Another basis is a new start. It goes
  with its scorecard and its entity.
- `catalog_rule_result_walk`: for each scorecard, its basis, how far a pass over every entity is, and when the next one for
  dates is. Without it, a change of a scorecard, which is not a change of the catalog, would never be seen.
- `catalog_rule_result_cursor`: up to which change an organization is up to date, and when its next turn is.
- `catalog_change_event` accepts the kind `rule_result`. Its row has the results before and after and the numbers of the
  changes that caused them, because there is no earlier row to look at. Its actor is always `system`. The way down leaves the
  rows of this kind where they are, since the table only grows, and nobody else reads them.

The worker writes with `tayzu_app`, inside the organization. To know whose turn it is, `tayzu_workflows` gets `SELECT` on the
last table, which has only `tenant_id`, `last_seq` and `next_at`. It reads no result.

### D8. Deadlines go to `057-scorecard-deadlines`

The roadmap has them here. In Port they are a recipe over timer properties, which are `011`, and that is later. This change
leaves what they need: since when each rule is not passed. `057` depends on `011` and `013`.

### D9. The app

- _Scorecards_ has two tabs, _Scorecards_ and _Groups_. "New group" is for administrators.
- The page of a group: the total of each level, a table with a row for each blueprint, and the JSON for administrators. The
  total says when a blueprint is missing from it.
- A scorecard of a group says which one, with a link, and has no editor.
- The page of the workflow and its editor do not change.

## Observability contract

- Spans: `catalog.scorecard_group.{list,get,create,update,delete}`, through the pipeline, and `catalog.rule_result.refresh`,
  with `tayzu.catalog.rule_result.entities`, `.changed` and `.reason` (`change`, `time` or `first`).
- Metrics: `tayzu.catalog.rule_result.changes`, with `tayzu.catalog.rule_result` (`passed` or `not_passed`); and
  `tayzu.catalog.rule_result.lag`, in seconds.
- Logs: `catalog.rule_result.first_done`, with the number of entities, and `catalog.rule_result.failed`, with its code.
- Audit: the kind `scorecard_group`. No title, value or identifier of an entity in any of them.

## Risks

- **T1.** A new entity that does not pass a rule starts nothing. `ENTITY_CREATED` on its own blueprint can.
- **T2.** Port's routes to convert and move scorecards between groups.
- **T3.** One change can break up to 300 rules, and each one is an event, as in Port. The wait of D2 protects the other
  triggers, and the queue of each organization holds back the runs.
- **T4.** Nothing deletes old rows of `catalog_change_event`, and this adds more. Its retention is for `015`.
- **T5.** The delay is a metric, and its alert is for the first deployment (`049`).

## Resolved decisions

| Id | Question | Decision |
| --- | --- | --- |
| Q1 | The security review of the design, before Checkpoint 1 | Six blocking findings, all of them in D2, D3 and D7 now: emails of system blueprints, who caused a run, a blueprint that changes, a loop of its own, the rights of the worker, and short transactions |
| Q2 | Checkpoint 1 | Approved by the human on 2026-12-28: results are stored only for the organizations with the trigger; the first time and a rule that changes start nothing; one event for each rule; only administrators write groups; and the deadlines go to `057` |
| Q3 | Details that the code decided, after Checkpoint 1 | A scorecard that changes gives no event of the catalog, so each one has its own pass over the entities (D7). The table of events refuses deletes, so the way down keeps its rows |
| Q4 | Checkpoint 3 | The migration `0025` and, apart, the policy `scorecard_group`: both approved by the human on 2026-12-28 |
| Q5 | The security review of the code, before Checkpoint 2 | One blocking finding and four that are not, all corrected: a limit on the filters of a group before anything else, a step that gives way to the change of a person, one order for the locks, the last change of each author as a cause (D3), and recipes that escape what people write |
| Q6 | Checkpoint 2 | Approved by the human on 2026-12-28, with the pull request and its merge when everything passes |
