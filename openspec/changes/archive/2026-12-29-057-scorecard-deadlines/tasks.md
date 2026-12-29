# Tasks: 057-scorecard-deadlines

Each task is one red, green, refactor cycle, except the ones marked _(setup)_.

### 1. Approval

- [x] 1.1 _(setup)_ Checkpoint 1, and a security review of the design. Verify: the approval is a Resolved decision, and zero
      blocking findings.

### 2. The definition and what is stored

- [x] 2.1 `deadline` in a rule, and in the rules of a group (D1). Verify: each limit, a reminder that is not less than `days`, an
      unknown key, and a scorecard without it.
- [x] 2.2 _(setup)_ Migration `0029` (D8). Verify: up, down and up again, the isolation, the purge, and **Checkpoint 3**.
- [x] 2.3 The loop keeps the dates (D1, D2). Verify: breaks, is repaired, breaks again, is new, enters and leaves the filter,
      other days, another `query`, a change of another rule, one that cannot be checked, and two workers.
- [x] 2.4 It opens and closes (D2). Verify: with a deadline and no trigger there are dates and no event, it stops when the last
      deadline is taken out, and a scorecard that is saved at that moment.
- [x] 2.5 _(setup)_ The measurement of T1. Verify: it is in Resolved decisions.

### 3. The notices

- [x] 3.1 The turn, with its telemetry (D3). Verify: once with two workers, after a stop of 3 days with two reminders, one
      that is repaired in between, another organization, and one that is being deleted.
- [x] 3.2 The trigger (D3). Verify: each `propertyIdentifier` and none, what the output has, and `ANY_ENTITY_CHANGE`.
- [x] 3.3 The cause (D3). Verify: who broke the rule cannot approve the run, more than 50 of them, and after a deadline is added nobody is the cause.

### 4. The exceptions

- [x] 4.1 _(setup)_ The policy `scorecard_exception` (D5). Verify: `pnpm policy:compile`, and **Checkpoint 3**.
- [x] 4.2 Ask and take back (D4, D5). Verify: a rule that is passed, one with no deadline, a second one, a date in the past, a locked
      entity, another organization, and an agent.
- [x] 4.3 Decide (D4, D5). Verify: who asked, the person of an agent that asked, an agent, a moderator of another blueprint, and two
      people at the same time, and one that was taken back and asked again.
- [x] 4.4 What it does to the date (D4). Verify: before and after it is late, one that ends, one that is taken back, and that no
      level, filter or number changes.
- [x] 4.5 To list them, and what is late (D6). Verify: the order, the pages, what the person cannot see, their teams, and the plans
      of the queries.

### 5. The web

- [x] 5.1 The page of an entity (D6). Verify: left, late, with an exception, passed with an old date, to ask, and the two languages.
- [x] 5.2 The page of a scorecard: _Deadlines_ and _Exceptions_ (D6). Verify: the filters, to decide, and one that asked for it.
- [x] 5.3 The list of scorecards, and the editor of workflows with the new trigger. Verify: how many wait, and no JSON.

### 6. Close

- [x] 6.1 E2E. Verify: a rule that breaks, its date, an exception that another person approves, and a workflow that starts when it is
      late. Accessibility in both themes and both widths.
- [x] 6.2 The documents: an ADR on what an exception does, the amendment to ADR-0045, the guides, and the system diagram. Verify:
      markdownlint.
- [x] 6.3 _(setup)_ `pnpm ci:local`, the `observability-auditor` and a security review. Verify: zero blocking findings.
- [x] 6.4 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
