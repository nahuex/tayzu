# Who changed what

An administrator sees every change of the configuration, and everybody sees the history of an entity. It is change
[`015-platform-admin-audit-log`](../../openspec/changes/015-platform-admin-audit-log/design.md), and why it is made like this is in
[ADR-0053](../adr/0053-one-log-of-two-tables.md).

## The audit log

It is in the menu of the person, "Audit log", only for administrators. A moderator and a member get a refusal. It has, newest
first, who did it and on behalf of whom, when, and what:

| Kind                                                | What leaves a record                                                       |
| --------------------------------------------------- | -------------------------------------------------------------------------- |
| Blueprint, entity, person, team                     | It is created, changed or deleted. The status of an entity too             |
| Permissions, layout, view, appearance               | The same. A personal view has no record                                    |
| Scorecard, scorecard group, exception               | The same, and each step of an exception                                    |
| Workflow, workflow secret, signing key, integration | The same. A run and a sync have their own pages                            |
| Invitation                                          | It is created, sent again, cancelled or accepted                           |
| Credential                                          | It is created, rotated or revoked                                          |
| Linked account, second factor                       | An account of Visma Connect is linked or not, and a second factor is reset |
| Organization                                        | Somebody asks to delete it                                                 |

"Show what changed" has each field that is different, before and after. With more than 256 KiB, only the names of the fields are kept.

What is deleted with a blueprint has its own records: its permissions, layout, shared views and scorecards.

### What it never has

- **A secret**: of a secret or a credential it has the name, and that it changed.
- **What somebody wrote in a webhook of a workflow**: the address, the headers and the body are hidden, because they can have a
  token. It has the host, the names of the secrets that it uses, and that it changed.
- Who caused the run of a workflow, and the results of the rules, which nobody made.

### To find something

There are filters by kind, action, blueprint, identifier and dates, and "Only what X did" in each record. They are in the address, so a
search can be sent to another administrator. A search looks at 90 days each time, and "Search older changes" goes on.

Somebody who reads the log leaves a log event with the names of the filters, and never with what they say.

## The history of an entity

"History" is the last tab of an entity. Whoever sees the entity sees its changes, since it was created: one that was deleted before with the
same identifier was another entity. Who did it is a name and never an email. The history of a person is only for administrators,
because the identifier is their email.

## With the API

`POST /v1/audit-log/search`:

```json
{
  "kinds": ["credential"],
  "author": { "type": "user", "id": "u_123" },
  "from": "2027-01-01T00:00:00Z",
  "pageSize": 50
}
```

- The answer has `items`, a `cursor` when there is more, and `searchedUntil` when the page is not full because the search stopped there.
- `author` is who did it, or on behalf of whom. `from` is included and `to` is not.
- A page has at most 200 records and 1 MiB of values, and a search at most 3 seconds. With `CATALOG_LIMIT_EXCEEDED`, use more filters.

`GET /v1/blueprints/{blueprint}/entities/{entity}/history` has the same records for one entity.

## When a record is missing

The change of an invitation, a created or rotated credential, a linked account and a second factor is stored by another role, so its
record is written right after. If that fails, the change stays, and there is a log event `catalog.audit.write_failed` and the metric
`tayzu.audit.write_failures`, with the organization and the kind. The log event of the change itself is in the telemetry of the operator.

What an operator does outside the application, such as to reset a second factor with the script, is only in that telemetry.
