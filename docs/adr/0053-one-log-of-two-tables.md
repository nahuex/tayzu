# ADR-0053: The audit log is two tables with one order

- **Status**: Accepted
- **Date**: 2027-01-02
- **Change**: [`015-platform-admin-audit-log`](../../openspec/changes/015-platform-admin-audit-log/design.md) (design D1 to D5;
  Resolved decisions Q1 to Q17)

## Context

An administrator has to see who changed what. The changes of blueprints and entities are stored since the first change, in
`catalog_change_event`. The rest, such as permissions, workflows, integrations and credentials, only left a log event, which the
operator of Tayzu reads and the organization does not.

## Decision

1. **The changes of the catalog stay where they are**, and the rest goes to a new table, `audit_event`, with the values before and after.
2. **Both take their number from the same counter of the organization**, so they have one order, and a page is a merge by it.
3. **The record is in the transaction of the change.** What the role of the identities writes cannot share it, so its record is
   written right after. If that fails, the change stays, and a log event and a metric say so.
4. **A record never has a secret.** What somebody wrote by hand in a webhook can be one, so it is stored as hidden.
5. **A search goes back 90 days at a time**, by halves over the order, so it needs no index by date.

## Alternatives considered

- **One table with everything.** Rejected: to copy the changes of entities would double the biggest table, and two copies can disagree.
- **Only the log events of today.** Rejected: they are of the operator, they have no values, and they end after their retention.
- **A trigger in each table.** Rejected: a trigger does not know who did it or on behalf of whom, and it would store the secrets.
- **To stop a change of an identity whose record fails.** Rejected: the change is already done in the other role, and to undo
  it could fail too. It is the same as what an administrator sees when the process dies in between.

## Consequences

- The readers of `catalog_change_event` see numbers that are missing, because the other table has them. None of them needs every number.
- A new operation that changes something needs its record, or a written reason to have none. A test reads the three APIs and the one of
  identities, and fails without one of the two.
- The log has personal data: names of things, emails of invitations, and values that somebody deleted from an entity. It is kept until the
  organization is purged ([data retention](../security/data-retention.md)).
- To hide a property (`062-catalog-read-permissions`) has to hide it in the history too.
