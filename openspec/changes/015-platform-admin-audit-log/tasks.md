# Tasks: 015-platform-admin-audit-log

Each task is one red, green, refactor cycle, except the ones marked _(setup)_.

### 1. Approval

- [x] 1.1 _(setup)_ Checkpoint 1, and a security review of the design. Verify: the approval is a Resolved decision, and zero
      blocking findings.

### 2. What is recorded

- [x] 2.1 _(setup)_ Migration `0031`: `audit_event`, and the indexes of `catalog_change_event` after the measurement of T2. Verify: up, down
      and up again, append-only, the isolation, the purge, the measurement in Resolved decisions, and **Checkpoint 3**.
- [x] 2.2 The records of the catalog (D1, D2, D3). Verify: each kind, one that is refused, one that fails, one that changes nothing, a
      personal view, over 256 KiB, on behalf of somebody, a blueprint with what goes with it, and `seq` in both tables with writes at the same time.
- [x] 2.3 Workflows and integrations. Verify: each kind, a secret and a signing key without their value, a literal in each part of a
      webhook, that `_workflow` is not twice, and that the workflows still see every change.
- [x] 2.4 Invitations, credentials, linked accounts and the second factor (D2). Verify: each one, and a record that cannot be written.
- [x] 2.5 Every route that changes something has a record or an exemption (D2). Verify: the list, over the three contracts and the identity one.

### 3. To read it

- [x] 3.1 _(setup)_ The policy `audit_log`. Verify: `pnpm policy:compile`, and **Checkpoint 3**.
- [x] 3.2 The log (D4, D5). Verify: each filter and all of them, the order over both tables, the cursor with new records and a slow transaction, 90 days with nothing, no cause, a
      member, a moderator, a service account, another organization, and the limit of time.
- [x] 3.3 The history of an entity (D3, D4). Verify: the first record, one deleted and created again, a name that nobody has any more, no email, a
      person, the result of a rule, and an entity that does not exist.

### 4. In the app

- [x] 4.1 "Audit log" (D6). Verify: the filters in the address, the comparison of each kind, none, a failure, and both languages.
- [x] 4.2 "History" of an entity (D6). Verify: a layout that hides tabs, a member, and the pages.

### 5. Close

- [x] 5.1 E2E. Verify: an administrator changes the permissions of a blueprint and finds it in the log, and a member sees the history
      of an entity and not the log. Accessibility in both themes and both widths.
- [ ] 5.2 _(setup)_ Docs: a guide, the attack surfaces, the retention and an ADR for D1.
- [ ] 5.3 _(setup)_ `pnpm ci:local`, the `observability-auditor` and a security review. Verify: zero blocking findings.
- [ ] 5.4 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
