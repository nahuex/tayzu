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

- `days` is a whole number from 1 to 365. `remindDays` is optional: up to 3 different whole numbers from 1, each one less than
  `days`. A rule without `deadline` is as today. The rules of a group (`013`) have it too.
- **It counts from when the entity stopped passing the rule.** The date is that moment and `days` more, in UTC.
- **What was already broken when the deadline is added gets all its days**, from then. Nobody is late on the first day for a
  rule that did not exist yesterday. The same for a new entity and for one that enters the filter.
- Another number of days moves the dates that exist. Another `query` starts that rule again, and only that one: a change of
  another rule, of a title or of a level moves nothing.
- A rule that is passed again has no date. If it breaks later, it starts again.
- A rule that cannot be checked has no date: it is of the scorecard, and not of whoever has the entity.
- A scorecard of a system blueprint, whose entities are people and teams, cannot have deadlines: a notice would have a person in
  it, and an exception would be about one.

### D2. What is stored

- `catalog_rule_deadline` has a row for each entity and each rule with a deadline that is not passed: since when, its date, the
  next notice, and the changes that broke it.
- **A loop of its own in the worker writes it**, with the reading of the changes and the evaluation of `013`, and nothing of its
  tables. The results of `013` are for a trigger and are deleted without one; these are for a deadline. To share the loop
  would mix when each one opens, starts again and waits.
- It opens in the transaction that saves the first scorecard with a deadline, and closes in its own turn when there is none,
  after it holds its place and looks again. It goes over every entity when the deadlines of a scorecard, or a rule with
  one, change, and each hour when a rule is about dates or about something that Tayzu works out.
- Who wrote a new entity, or put it in the filter, broke its rules. A rule that loses its deadline ends its exceptions.
- `basis` is of one rule: its `query`, and what decides its result. The same one keeps `since`.
- The pages still calculate if a rule is passed: they take only the date from the table, and never show one of a rule that is
  passed. The date appears some seconds after the change, or within an hour when it is only time that breaks the rule.

### D3. The notices

- `EVENT_TRIGGER` with `TIMER_PROPERTY_EXPIRED` on `_rule_result`, the names of Port, and `propertyIdentifier`:
  `reminder_date` or `due_date`. Without it, both. `.diff.after` has the result with `result_last_change`, `due_date` and
  `days_left`, and `.impactedEntity` the entity, as in `013`. An exception and its reason are not in it.
- **Once for each date.** `notice_at` is the first moment after now among the reminders and the end, and only the turn or
  another date changes it. `told_due_at` is the last end that was told, so a date that goes and comes back is not told twice.
  Reminders that passed together are one. A date that is already in the past is told at once.
- The turn takes 25, and leaves out a rule that has no deadline any more or another `basis`: the loop is on its way to it.
- **They wait in the table and not in the queue.** With 1,000 results or notices that no workflow read, the turn stops, as the
  one of `013`. Its event has the time of the turn, so nothing gets old while it waits.
- Without a workflow for them, the turn moves on and writes no event. The first one that is published gets nothing of before.
- A rule that is repaired before does not send anything, except in the seconds between both.
- **Whoever broke the rule is the cause of the run**, as in `013`, also when they are more than 50, so they cannot approve what it
  asks. With no change, as when a deadline is added, nobody is.

### D4. An exception

Somebody asks for it for one rule of one entity: why (up to 1,000 characters), and until when, a moment up to 365 days from now
and after the date that the rule has. Only for a rule that has a date in the table.

- **It gives more time.** The date of the rule becomes the later of its own and the end of the exception. Until then it is
  not late, and the reminders are of the new date. When it ends, the rule is late if nobody repaired it.
- **The level does not change.** The rule is still not passed, and it says "With an exception until …" next to it. A level
  says how the service is, and a permission does not repair it. The filters, the columns and the numbers stay as they are.
- **What is approved is what was seen.** A request does not change: another end or another reason is another request, with its own
  id, and an approval names that id. It is of the rule as it was: with another `basis` it ends.
- An approved one stays until its end, also when the rule is passed and breaks again: somebody approved that date. One that
  waits ends when the rule is passed.
- It always has an end. After it, somebody can ask again.
- It is waiting, approved, refused, withdrawn, taken back or ended. One whose end passed is ended for everybody who reads it, and
  is written so when somebody asks again. The ones that somebody decided stay, and go with the entity or the scorecard. Of the
  ones that nobody decided only the last one stays, so that one person alone cannot fill the table (Q8). The audit log has the
  ids, the end, who asked and who decided.
- One waiting or approved at a time for each rule and entity. Up to 100 waiting for each person or machine, and 1,000 in an
  organization, counted under a lock.

### D5. Who can do what

| Action | Who |
| --- | --- |
| See those of an entity | Who can see the entity |
| See those of a scorecard | An administrator or a moderator of the blueprint, and only of the entities that they can see |
| Ask | Who can edit that entity (`catalog_entity`, `update`) |
| Take back one that waits | Who asked for it, and the person for whom an agent says that it asked |
| Approve, refuse, and take back an approved one | An administrator or a moderator of the blueprint, that is a person and **not who asked** |

- The last three rows and the list are a new resource of Cerbos, `scorecard_exception`. It is asked when somebody decides, so a role
  that somebody lost does not count.
- An agent or an integration can ask, and never decides, as in `055`. If it says for whom, that person does not decide it either.
  **If it does not say it, nobody knows who is behind**: the page says so, and it is the limit that ADR-0043 accepts (T3).
- An id of another organization, or of an entity that the person cannot see, is one that does not exist.
- The pages show names, and never an email. Who was deleted is "somebody that is not here any more".
- An organization with only one administrator and no moderator cannot approve what they ask for themselves. The page says it.
- Each action is in the audit log. The reason is not there, nor in an error, an event, a workflow or the telemetry.

### D6. The screens

- **The page of an entity**, tab _Scorecards_: next to each rule that is not passed, how much is left or since when it is late,
  its exception, and _Ask for an exception_.
- **The page of a scorecard**: _Deadlines_, with the entities that the person can see, the first to end at the top, with a filter for
  what is late and for their teams. And _Exceptions_, first the ones that wait.
- **The list of scorecards** says how many exceptions wait for the person.
- The editor is JSON, as in `012`, with an example of `deadline`.

The operations, in the API of the catalog. They are apart from the ones of the scorecards, whose answers stay as they are:

| Operation | Route |
| --- | --- |
| `ruleDeadlines.ofEntity` | `GET /v1/blueprints/{blueprint}/entities/{entity}/deadlines` |
| `ruleDeadlines.list` | `GET /v1/blueprints/{blueprint}/scorecards/{scorecard}/deadlines` |
| `ruleExceptions.ask` | `POST /v1/blueprints/{blueprint}/entities/{entity}/exceptions` |
| `ruleExceptions.list` | `GET /v1/blueprints/{blueprint}/scorecards/{scorecard}/exceptions` |
| `ruleExceptions.waiting` | `GET /v1/exceptions/waiting` |
| `ruleExceptions.withdraw`, `approve`, `reject`, `revoke` | `POST /v1/exceptions/{exception}/…` |

One that is over when somebody decides it, or that somebody else decided, is a `409` with `RULE_EXCEPTION_CLOSED`.

### D7. What is not here

- **Messages of Tayzu itself**: `034`. The guide has the workflow for a chat and the one for an issue.
- **A date for everybody, as a campaign**: it needs its own list of who is in it. It can come later over this table.
- **An exception with no end, or for a whole scorecard or a blueprint.** For a group of entities there is the `filter`.
- **An exception that approves itself.**

### D8. The tables

Migration `0029`, with the isolation, the grants and the purge of `0028`:

- `catalog_rule_deadline`: `tenant_id`, `scorecard_id`, `entity_id` and `rule` (its key), `basis`, `since`, `due_at`, `notice_at`
  (null when there are no more), `told_due_at`, `causes` and `more_causes`. Indexes by `scorecard_id` and `due_at`, and by
  `notice_at` and `tenant_id`. It goes with its entity and with its scorecard.
- `catalog_rule_deadline_cursor` and `catalog_rule_deadline_walk`: the place of an organization, and of each scorecard.
- `catalog_rule_exception`: what D4 says, with its `basis`, who asked and for whom, who decided, and when. One index does not
  let two be open for the same rule and entity. It goes with its entity and with its scorecard.

`tayzu_workflows` gets `SELECT` on `tenant_id`, `last_seq` and `next_at` of the cursor, and on `tenant_id` and `notice_at` of the
first one, to know whose turn it is.

**The order of the locks**: the row of the cursor, the scorecard, the entity, the deadline, the exception, and last the sequence of
the changes. The loop, the notices, and who asks or decides take the cursor first, so there is only one of them at a time in
an organization, and each one reads the exceptions after it. The loop and the notices give way after 500 ms.

## Observability contract

- Span `catalog.rule_deadlines.refresh`, a step of the loop, with the organization, `tayzu.catalog.rule_deadlines.count` (the
  entities) and `error.type`. Log event `catalog.rule_deadlines.failed`, with the organization and `error.type`, for both spans.
- Span `catalog.rule_deadlines.turn`, with the organization, `tayzu.catalog.rule_deadlines.count` and `error.type`.
- Counter `tayzu.catalog.rule_deadlines`, with `tayzu.catalog.rule_deadlines.notice`: `reminder` or `due`.
- Histogram `tayzu.catalog.rule_deadlines.lag`, in seconds, from the time of a notice to its event.
- Counter `tayzu.catalog.rule_exceptions`, with `tayzu.catalog.rule_exceptions.outcome`: `requested`, `approved`, `rejected`,
  `withdrawn` or `revoked`.
- The operations have the span, the metric and the audit of any other.

- The event `catalog.audit.mutation` of an exception has `tayzu.catalog.rule_exception.state`, `.until`, `.entity.id`,
  `.scorecard.id`, `.asked_by.type` and `.asked_by.id`. The ids are internal.

Never a reason, the name of a rule or the one of an entity.

## Risks

| Id | Risk | Answer |
| --- | --- | --- |
| T1 | A deadline in 10 rules of a blueprint of 100,000 entities is up to a million rows | It is measured before the web: the first pass and the page of the scorecard. If the page takes over a second, the limit is how many rules can have a deadline |
| T2 | Somebody breaks and repairs a rule to start its days again | They can, and it is in the log of changes. To stop it, the days would have to go on for something that is already repaired |
| T3 | Somebody asks with an agent, and approves it themselves | Accepted, as in ADR-0043: the token of an agent does not say who holds it. The page says that nobody knows who is behind, and the audit log has both |
| T4 | A change of a rule makes everything late at once | Another `query` starts it again, and less days are told as any other end: once, and in turns |

## Resolved decisions

| Id | Question | Decision |
| --- | --- | --- |
| Q1 | Checkpoint 1 | **Approved by the human in chat** (2026-12-29), with the pull request to `master` and its merge when CI is green: an exception gives time and does not change the level (D4), an administrator or a moderator decides and never who asked (D5), what was already broken gets all its days (D1), and the notices are of the workflows (D3). Checkpoint 3 of the migration and of the policy are apart |
| Q2 | The security review of the design: 8 blocking findings and 8 more | All of them are in the text (D1 to D5, D8, T3). The deadlines have a loop of their own, and not the one of `013`, so half of them are gone. **Orchestrator choice.** |
| Q3 | An exception that an agent asks for, when nobody knows for whom | It can ask, and the page says it (T3). **Orchestrator choice**, the option that the review recommended: it is what ADR-0043 already accepts |
| Q4 | A rule that is passed and breaks again before the end of an exception | An approved one still counts until its end, and one that waits ends. **Orchestrator choice**, the option that the review recommended |
| Q5 | Checkpoint 3: the migration `0029` | **Approved by the human on 2026-12-29**: the four tables, and what `tayzu_workflows` can read |
| Q6 | Checkpoint 3: the policy `scorecard_exception`, also in the roles `admin` and `member` | **Approved by the human on 2026-12-29** |
| Q7 | T1, measured with 10 rules with a deadline and 100,000 entities that pass none of them: a million dates | The first pass takes about a minute. A page of the deadlines takes 10 ms, one of the teams of the caller 50 to 130 ms, one of 100,000 exceptions 100 to 150 ms, and the count of those that wait 30 ms. 1,000 notices take 13 s. There is no other limit of rules. **Orchestrator choice** |
| Q8 | The security review: one person alone could ask and take back for ever, and each request stays | When somebody asks again, the ones of that rule and entity that nobody decided are deleted, but for the last one. What somebody decided always stays. The other choices were a limit for each day, which only slows it, and to accept it. The recommended option, under the standing approval of the human |
| Q9 | The checks of 6.3 | `ci:local` was replaced by the same steps run apart; two parts were left to CI, green on `fd98e5c`: the rest of `apps/api`, and the E2E with the last fixes. One hook of `db` failed once on its own (a scratch database that could not be dropped) and passed alone |
| Q10 | Checkpoint 2 | **Approved by the human in chat** (2026-12-29), with the merge when CI is green |
