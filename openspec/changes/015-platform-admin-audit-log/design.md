# Design: 015-platform-admin-audit-log

## Context

- `catalog_change_event` has one row for each change of a blueprint or an entity (`001`): who, on behalf of whom, the cause, the
  fields and the whole result. It is append-only, it is kept until the organization is purged, and the workflows read it. It also has the
  results of the rules (`013`) and the end of the timers (`060`). People and teams are entities, so their changes are in it too.
- Everything else is a log event (`catalog.audit.*`, `catalog.security.*`) with ids, in the logs of the operator, which an
  administrator of an organization cannot read.
- Invitations and credentials are in the `auth` schema. Better Auth writes them with its own role and its own connection, which could
  write for any organization.

Port has a page for administrators with a tab for each kind, the last 1,000 rows, a comparison before and after, and 90 days. Its
API gives more rows. The history of an entity is for whoever can read it.

## Goals / Non-Goals

- **Goals**: to answer who changed what and when, with the values, for everything that an organization configures.
- **Non-Goals**: to replace the technical logs, and to undo a change.

## Decisions

### D1. Two tables, one order and one log

- Blueprints, entities, people and teams stay in `catalog_change_event`. To copy them would double the biggest table and could
  disagree with it. The results of the rules are not in the log: nobody made them.
- The rest goes to a new table, `audit_event`: when, who, on behalf of whom, the action, the kind, the id and the name of the
  resource, its blueprint if it has one, `before` and `after`, and the trace.
- **Both take their `seq` from `catalog_tenant_sequence`**, as the last write of the transaction. The row of the counter is locked until
  the commit, so `seq` is the order of the commits, and the date is not. The readers of today compare it and do not need it without gaps.
- The mirror entity of a workflow (`_workflow`) is left out, because its row is the one of the workflow.
- `audit_event` is append-only, with forced row security. `tayzu_app` reads and inserts; only the purge deletes.

| Recorded in | What |
|---|---|
| `catalog_change_event`, as today | Blueprints; entities and their status; people and their state; teams and members; service accounts, as people |
| `audit_event`, in the same transaction | Permissions of a blueprint, layout, shared view, appearance, scorecard, group, each step of an exception; workflow, its secrets and its signing key; integration: connected, mapping, deletions accepted, active again, disconnected; a credential that is revoked, and the request to delete the organization |
| `audit_event`, right after | A credential that is created or rotated; an invitation that is created, sent again, cancelled or accepted; an account of Visma Connect that is linked or not; the second factor of somebody that is reset |
| Nothing, on purpose | A personal view; launches, answers and retries of a run, and a sync, which have their own pages; the state that a worker gives to an integration; what an operator does outside the application |

### D2. When a record is written

- **In the same transaction** where the table says so: the change and its record are both there, or neither. Each writer adds its own,
  because many operations have more than one transaction.
- **Right after** for what Better Auth writes. If it fails, the change stays, and a log event and a metric say so (T1).
- **A test has every route that changes something**, and fails for one with no record and no exemption written down.
- A change that is refused leaves no record, and nor does one of `audit_event` that changes nothing. A blueprint that is saved again
  with the same definition has a row today, and the page says that nothing changed.
- What goes with a blueprint that is deleted (its layout, shared views, scorecards and permissions) has a record each, as deleted.
- A group of scorecards has one record with its scorecards in it, and not one for each.

### D3. What a record has, and what it never has

- `before` and `after` are what the API gives of the resource, at most 256 KiB each. Over that, only the names of the fields that changed.
- **Never a secret**: a secret of a workflow, a signing key and a credential have their name or id, and "it changed".
- **What somebody wrote by hand in a webhook of a workflow** (a header, the query of an address, the body) can be a token. It is
  stored as hidden, with "it changed", and only the names of the secrets it uses are there.
  A hidden value is `{ "hidden": true }`, and `"changed": true` is in the one after when it is another. It has the host of the
  address and the names of the secrets. The links of the step and its variables are hidden too: they are written the same way.
- Of an entity, the row before is the previous one of the same kind and the same entity.
- What is answered is a list of known fields, never the row. The cause of a run is not in it, because `060` decided that nobody sees it, nor is the trace.
- Calculated values are not in the history: nobody writes them.

### D4. Who reads it

- **The log of the organization: only administrators**, with a policy of its own, `audit_log`. A moderator and a member get a refusal.
- **The history of an entity: whoever sees the entity** (Q2). Who did it is a name, never an email. A value that names a person stays, as in the entity.
- **The history of a person (`_user`): only administrators**, because the identifier is the email (Q5).
- It starts at the last time that the entity was created: the one before with the same identifier was another entity.
- When `062` hides a property, it has to hide it here too.
- Reading the log leaves a log event with who and the names of the filters, never their values.

### D5. The search

- Newest first by `seq`, 50 in a page and 200 at most. The cursor is a `seq`, so a page repeats and loses nothing while others write.
- Filters: kinds, who, actions, blueprint, resource, and from and to. "Who" is who did it or on behalf of whom. The two tables are
  read with the same limit and merged.
- A search reads 90 days at a time. With fewer rows than a page, the answer has them, says up to when it looked, and has a cursor to go on.
- Two indexes on `catalog_change_event` (Q7): one by person, only for the rows with a person, so that a sync does not pay for it, and
  one of the changes of blueprints. The history of an entity and the filter by blueprint have theirs already.
- **A page has at most 1 MiB of values** and at least one record: two values of 256 KiB in 200 records would be 100 MB.
- The person of the filter is the one who did it, or on behalf of whom. Any other author (a workflow, an integration) is by its type and id.
- A timer that ends, the results of the rules and the entity of a workflow are not in the log: they are no change of somebody.
- Dates need no index: `seq` grows with them, so the two ends of a period are found with a search by halves over the primary key,
  with an hour of margin, and the date of each row is compared again.

### D6. In the app

- "Audit log" in the settings of the organization. A row opens and shows the comparison: the fields that changed, before and after.
- "History" is the last tab of an entity, with the same table without the filters by blueprint and resource.
- The filters are in the address, so a search can be sent to another administrator.

### D7. How long

As the changes of entities today: until the organization is purged (Q3). The purge deletes `audit_event` with the rest, and the
guide of retention says so.

### D8. Not in this change

- **The usage statistics** go to `064-usage-analytics` (Q1): they need a daily count of who uses what, which nobody stores.
- What an AI did comes with `028` and `030`, over the same table. To send the log to other systems, with `023` (decision D1).
- "My runs" exists: a member sees the runs that they launched (`007`).

## Observability contract

| Kind | Name | What |
|---|---|---|
| Span | `catalog.audit_log.list`, `catalog.audit_log.of_entity` | By the pipeline. The second has `tayzu.catalog.blueprint.identifier` |
| Span attribute | `tayzu.catalog.result.count`, `tayzu.catalog.audit_log.filters` | How many rows, and the names of the filters |
| Metric | `tayzu.audit.write_failures` | Counter, `{failure}`, by `tayzu.tenant.id` and `tayzu.audit.kind`: a record of D2 that was not written |
| Log event | `catalog.audit.write_failed` | Error, with the same two attributes: the same record |
| Log event | `catalog.audit.log_read` | Who read, and the names of the filters |

## Risks

- **T1. A credential or an invitation without its record**, if the process dies in between. The log event of today stays, so the operator has it.
- **T2. More indexes on the biggest table.** Measured in the same benchmark as `056`, with a limit of 5 % on a page of a sync.
- **T3. Personal data that stays**: the history keeps a value that somebody deleted from an entity. It is so today, and now it is on
  a screen. The lists of permissions and the invitations have emails, which outlive the person. The guide of retention says so, and the purge deletes it.
- **T4. A very old change needs several searches** (D5), and each has the limit of 3 s of the filters of `005`.

## Resolved decisions

| Id | Question | Answer |
|---|---|---|
| Q1 | The scope | The log and the history. The usage statistics go to `064-usage-analytics` (2026-12-29) |
| Q2 | Who sees the history of an entity | Whoever can see the entity, without emails (2026-12-29) |
| Q3 | How long it is kept | Until the organization is purged, as the changes of entities today (2026-12-29) |
| Q4 | Checkpoint 1, and its PR | Approved, with its PR to `master` and the merge when CI is green (2026-12-29). The migration and the policy wait for Checkpoint 3 |
| Q5 | The history of a person | Only administrators: narrower than Q2, because the identifier of a person is the email (review of 1.1). Told to the human |
| Q6 | Security review of 1.1 | Five high findings, all in this design: the emails of `_user`, literals in a webhook, a cursor by date, the cause of a run, and the operations with more than one transaction. D1 to D5 changed |
| Q7 | The measurement of T2 | Over a million changes, to add one goes from 13 to 15 µs with the two indexes, and an entity takes milliseconds to write. The worst search, an action that nobody did in 260,000 changes, takes 105 ms. A BRIN of the date is not needed (D5) |
| Q8 | The actions of `audit_event` | `created`, `updated` and `deleted`, as in Port. A step of its own (approved, cancelled, rotated) is in the state of `after` |
| Q9 | Checkpoint 3 (2026-12-29) | Approved: migration `0031` (the table `audit_event` and the two indexes of `catalog_change_event`) and the Cerbos policy `audit_log` |
| Q10 | The code of Tayzu that acts as `system` | The policy allows it, because it has the role of an administrator. It asks for nothing here, and no route builds that context |
| Q11 | Exceptions that end on their own | No record when their time passes, or when a new request takes the place of one nobody answered: nobody decided it |
| Q12 | A scorecard of a group, in a blueprint that is deleted | It has its own record then, because the group stays and nothing else would say that it went |
| Q13 | What a person, a credential and the organization have | The state of each step: `pending`, `cancelled`, `accepted`; `active`, `rotated`, `revoked`; `reset`; `deletion_requested`. The name of an invitation, an account and a second factor is the email (T3). The identifier that Visma Connect gives to a person is not there |
| Q14 | What the deletion of the organization takes | One record, of the request. Its credentials and invitations have none, because all of them end. A rotation is one record too, of the old credential with the id of the new one |
| Q15 | The API | `POST /v1/audit-log/search` and `GET /v1/blueprints/{blueprint}/entities/{entity}/history`. People and teams are kinds of their own, and not entities. The fields that changed are compared when it is read, because an upsert stores a fixed list. The filter of who did it is `author`: no input is called `actor`, because the host says who asks |
| Q16 | How a person is chosen in the app | From a record: "Only what X did". No API gives the ids of the members, and this change adds none. Everything else has a field. The "History" of a person is a tab only for an administrator, and a tab of a page cannot hide it: it is always the last one |
| Q17 | What the comparison shows | The innermost fields that differ, at most 200 of them, each value with at most 2,000 characters. A hidden value says so, and if it changed |
| Q18 | What the security review found | No blocking finding, and three that are fixed. A webhook that gets another identifier is compared with the one that it takes the place of. An unlinked account, a new invitation and a credential that a rotation revoked have their record even if the rest of the operation fails. A date of any year is accepted |
