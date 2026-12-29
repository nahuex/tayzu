# Design: 057-scorecard-deadlines

## Context

`012` calculates the level of an entity when it is read. `013` stores since when each rule is not passed, only while a workflow
has a trigger on the results (ADR-0045). `060` has the turn of the worker that ends a timer once.

In Port the deadline of a rule is a recipe: a timer property on `_rule_result`, and automations over it. Cortex has a date for a
whole scorecard with reminders 7 days and 1 day before, and exemptions of a rule: anybody asks, with an end or without one, and
whoever has a permission approves or takes them back. OpsLevel has campaigns, with a date for a group of checks.

## Goals / Non-Goals

- **Goals**: who has to repair what and by when, notices that a workflow can send, and an exception that somebody else approves.
- **Non-Goals**: messages of Tayzu itself (`034`), dashboards (`020`) and the history of a level.

## Decisions

### D1. The deadline of a rule

```json
{ "identifier": "has-owner", "level": "Bronze", "query": {}, "deadline": { "days": 30, "remindDays": [7, 1] } }
```

- `days` is a whole number from 1 to 365. `remindDays` is optional: up to 3 whole numbers, each one less than `days`. A rule
  without `deadline` is as today. The rules of a group (`013`) have it too.
- **It counts from when the entity stopped passing the rule.** The date is that moment and `days` more, in UTC.
- **What was already broken when the deadline is added gets all its days**, from then. Nobody is late on the first day for a
  rule that did not exist yesterday. The same for a new entity and for one that enters the filter.
- Another number of days moves the dates that exist. Another `query` starts that rule again, and only that one: a change of
  another rule, of a title or of a level moves nothing.
- A rule that is passed again has no date. If it breaks later, it starts again.
- A rule that cannot be checked has no date: it is of the scorecard, and not of whoever has the entity.

### D2. What is stored

- `catalog_rule_deadline` has a row for each entity and each rule with a deadline that is not passed: since when, its date, the
  next notice, and the changes that broke it.
- **The loop of `013` writes it.** It runs also for an organization that has a deadline and no workflow, and then only for those
  scorecards and with no event. It is an amendment to ADR-0045. The pages still calculate if a rule is passed: they take
  only the date from the table, and never show one of a rule that is passed.
- The date appears some seconds after the change, or within an hour when it is only time that breaks the rule.

### D3. The notices

- `EVENT_TRIGGER` with `TIMER_PROPERTY_EXPIRED` on `_rule_result`, the names of Port, and `propertyIdentifier`:
  `reminder_date` or `due_date`. Without it, both. `.diff.after` has the result with `result_last_change`, `due_date` and
  `days_left`, and `.impactedEntity` the entity, as in `013`.
- **Each one happens once**, with the turn of `060`: also with two workers and after a stop. Reminders that passed
  together are one. A rule with less time left than a reminder has does not get that one.
- A rule that is repaired before does not send anything, except in the seconds between both.
- **Whoever broke the rule is the cause of the run**, as in `013`, so they cannot approve what it asks. With no change, as when
  a deadline is added, nobody is.
- Up to 25 in each step, and thousands of them wait as any event.

### D4. An exception

Somebody asks for it for one rule of one entity: why (up to 1,000 characters), and until when, up to 365 days. Only for a rule
with a deadline that is not passed.

- **It gives more time.** The date of the rule becomes the later of its own and the end of the exception. Until then it is
  not late and nobody is told, and the reminders are of the new date. When it ends, the rule is late if nobody repaired it.
- **The level does not change.** The rule is still not passed, and it says "With an exception until …" next to it. A level
  says how the service is, and a permission does not repair it. The filters, the columns and the numbers stay as they are.
- It always has an end. After it, somebody can ask again.
- It is waiting, approved, refused, taken back or ended. The ones that are over stay, for an audit, and go with the entity.
- One waiting or approved at a time for each rule and entity. Up to 1,000 waiting in an organization.

### D5. Who can do what

A new resource of Cerbos, `scorecard_exception`:

| Action | Who |
| --- | --- |
| See those of an entity | Who can see the entity |
| Ask | Who can edit the entity: an administrator, a moderator of the blueprint, or the team that owns it |
| Take back one that waits | Who asked for it |
| Approve, refuse, and take back an approved one | An administrator or a moderator of the blueprint, that is a person and **not who asked** |

- An agent can ask, for somebody or on its own, and never decides, as in `055`. Then neither the agent nor that person decides it.
- An organization with only one administrator and no moderator cannot approve what they ask for themselves. The page says it.
- Each action is in the audit log, without the reason.

### D6. The screens

- **The page of an entity**, tab _Scorecards_: next to each rule that is not passed, how much is left or since when it is late,
  its exception, and _Ask for an exception_.
- **The page of a scorecard**: _Deadlines_, with the entities that the person can see, the first to end at the top, with a filter for
  what is late and for their teams. And _Exceptions_, first the ones that wait.
- **The list of scorecards** says how many exceptions wait for the person.
- The editor is JSON, as in `012`, with an example of `deadline`.

### D7. What is not here

- **Messages of Tayzu itself**: `034`. The guide has the workflow for a chat and the one for an issue.
- **A date for everybody, as a campaign**: it needs its own list of who is in it. It can come later over this table.
- **An exception with no end, or for a whole scorecard or a blueprint.** For a group of entities there is the `filter`.
- **An exception that approves itself.**

### D8. The tables

Migration `0029`, with the isolation, the grants and the purge of `0028`:

- `catalog_rule_deadline`: `tenant_id`, `scorecard_id`, `entity_id` and `rule` (its key), `basis` (a hash of its `query` and of
  what gives its result), `since`, `due_at`, `notice_at` (null when there are no more) and `causes`. Indexes by `scorecard_id`
  and `due_at`, and by `notice_at`. It goes with its entity and with its scorecard.
- `catalog_rule_exception`: what D4 says, with who asked, who decided and when. One index does not let two be open for the
  same rule and entity.

`tayzu_workflows` gets `SELECT` on `tenant_id` and `notice_at` of the first one, to know whose turn it is.

## Observability contract

- Span `catalog.rule_deadlines.turn`, with the organization, `tayzu.catalog.rule_deadlines.count` and `error.type`.
- Counter `tayzu.catalog.rule_deadlines`, with `tayzu.catalog.rule_deadlines.notice`: `reminder` or `due`.
- Histogram `tayzu.catalog.rule_deadlines.lag`, in seconds, from the time of a notice to its event.
- Counter `tayzu.catalog.rule_exceptions`, with `tayzu.catalog.rule_exceptions.outcome`: `requested`, `approved`, `rejected`,
  `withdrawn` or `revoked`.
- The operations have the span, the metric and the audit of any other.

Never a reason, the name of a rule or the one of an entity.

## Risks

| Id | Risk | Answer |
| --- | --- | --- |
| T1 | A deadline in 10 rules of a blueprint of 100,000 entities is up to a million rows | It is measured before the web: the first pass and the page of the scorecard. If the page takes over a second, the limit is how many rules can have a deadline |
| T2 | Somebody breaks and repairs a rule to start its days again | They can, and it is in the log of changes. To stop it, the days would have to go on for something that is already repaired |
| T3 | Somebody approves their own exception with an agent | Neither the agent nor who it acts for can decide it (D5) |
| T4 | A change of a rule makes everything late at once | Another `query` starts it again, and less days are told as any other end: once, and in turns |

## Resolved decisions

| Id | Question | Decision |
| --- | --- | --- |
| Q1 | Checkpoint 1 | **Approved by the human in chat** (2026-12-29), with the pull request to `master` and its merge when CI is green: an exception gives time and does not change the level (D4), an administrator or a moderator decides and never who asked (D5), what was already broken gets all its days (D1), and the notices are of the workflows (D3). Checkpoint 3 of the migration and of the policy are apart |
