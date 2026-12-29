# Tasks: 014-governance-and-policy-simulation

Each task is one red, green, refactor cycle, except the ones marked _(setup)_.

### 1. Approval

- [x] 1.1 _(setup)_ Checkpoint 1, and a security review of the design. Verify: the approval is a Resolved decision, and zero
      blocking findings.

### 2. What is stored

- [x] 2.1 The permissions (D1). Verify: each limit, an unknown key, `admin` in `roles`, a team, a person and a property that do not
      exist, one that is calculated, and a system blueprint.
- [x] 2.2 _(setup)_ Migration `0030` (D8). Verify: up, down and up again, the isolation, the purge, and **Checkpoint 3**.
- [x] 2.3 To read and to save them (D5). Verify: a member, a moderator, another organization, two at the same time, no recent second
      factor, the audit, and that saving the definition keeps them.

### 3. The decision

- [x] 3.1 _(setup)_ The policy `catalog_entity` with the lists, `set_value` and its outputs, the ceiling of `member`, and the repair of `blueprint_layout` and
      `saved_view` (D3, D4). Verify: `pnpm policy:compile`, and **Checkpoint 3**.
- [x] 3.2 The lists of the actions (D1, D3). Verify: each kind of list in each action, none, an empty one, a locked entity, another
      owner (D1), permissions that cannot be read, who asks for an exception of a rule, an integration, a workflow, and a person, a service account and an agent with the same answer.
- [x] 3.3 The lists of the properties (D2). Verify: protected, only that one, with the same value, taken out, when it is registered, a
      default, a relation in `spec` and in `status`, nothing that changes, more than 50 lists, and one that is refused with others that are not.
- [x] 3.4 To delete and take out of others (D2). Verify: two relations of the same entity, one with a list.
- [x] 3.5 What changes in between (D3). Verify: the permissions (also the first ones), the owner, the title and a value with a list, between the decision and the write, in
      each of the four writes.
- [x] 3.6 _(setup)_ The measurement of T3. Verify: it is in Resolved decisions.

### 4. The reason

- [x] 4.1 `explain` (D4). Verify: each reason, with no entity, permissions that are not saved, somebody disabled, a service account,
      a member that asks, and another organization.
- [x] 4.2 The same answer as the real one. Verify: for every combination of role, team, owner and list, `explain` and the write agree.

### 5. The web

- [x] 5.1 The tab _Permissions_ (D6). Verify: the general rule, each list, a property, a name that does not exist any more, a
      conflict, and the two languages.
- [x] 5.2 _Check a person_ (D6). Verify: each reason, before saving, and somebody disabled.

### 6. Close

- [x] 6.1 E2E. Verify: an administrator protects a property, checks a person before saving, and that person is refused and then allowed.
      Accessibility in both themes and both widths.
- [x] 6.2 The documents: an ADR on the lists as data of one policy, the guides, the attack surfaces and the system diagram. Verify:
      markdownlint.
- [ ] 6.3 _(setup)_ `pnpm ci:local`, the `observability-auditor` and a security review. Verify: zero blocking findings.
- [x] 6.4 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
