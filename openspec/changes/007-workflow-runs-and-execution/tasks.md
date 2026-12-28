# Tasks: 007-workflow-runs-and-execution

Each task is one red, green, refactor cycle, except the ones marked _(setup)_.

### 1. Approval

- [x] 1.1 _(setup)_ Checkpoint 1. Verify: the approval is a Resolved decision.

### 2. The base

- [x] 2.1 The migration `0026` and its way down (D8). Verify: the isolation, the roles, the cascade, the rule of the old
      runs, a cancelled run on the way down with `FORCE`, what `tayzu_workflows` cannot read, and an organization that is
      deleted.
- [x] 2.2 The actions `cancel` and `retry` (D7), by the `policy-writer`. Verify: `pnpm policy:compile`, each role, an
      agent, the workers, and another tenant.
- [x] 2.3 _(setup)_ Checkpoint 3: the migration and the policy. Verify: the approval is a Resolved decision.

### 3. Cancelling

- [ ] 3.1 The operation (D1). Verify: each state, twice, one that ended, each role, and another tenant.
- [ ] 3.2 The worker obeys. Verify: during a step, before a wait, a worker that dies once and twice, one that ends well or
      fails in the meantime, and a report, an answer and a worker at the same time as the request.
- [ ] 3.3 What follows it. Verify: the runs that it called over two levels, the one that called it, and the triggers with
      `CANCELLED`, `FAILED` and none.

### 4. Trying again

- [ ] 4.1 The operation (D2). Verify: each refusal, two at once, the limits, the current version, who may launch it now,
      an end that was not concluded, a called run that goes on, and the causes: none, an agent, and unknown.
- [ ] 4.2 The new try. Verify: only the failed and the open steps, two branches, `onFailure`, an approval that was
      decided, one that was open with an answer, one that ran out of time, and a called run.
- [ ] 4.3 The `webhook-id` and `attempt`. Verify: each reason of a request, the token of the earlier try with the same id
      and with another, and an expression that reads it.

### 5. What a job says

- [ ] 5.1 The definition: `links` and `verbose` (D4). Verify: Port's example, a secret in a link, and the limits.
- [ ] 5.2 The route of the lines. Verify: Port's body, each limit, the token, after the end, and the limits first.
- [ ] 5.3 Hiding the secrets. Verify: no operation gives a line before, a key of several lines, a token, a secret that is
      gone or changed, also in a report, two workers at once, and one organization that fails.
- [ ] 5.4 The links, and the lines of Tayzu. Verify: each address that is refused, and `verbose` with no path or header.
- [ ] 5.5 Reading them. Verify: the order, the pages while more arrive, who may, and another tenant.

### 6. Finding them

- [ ] 6.1 The filters (D5). Verify: each one and all together, the pages, a member, and the plan of the query with 100,000
      runs.
- [ ] 6.2 The runs of an entity, and the entity of a step (D6). Verify: the link only for who may, a system blueprint, an
      entity that is deleted, and more than 1,000 changes.

### 7. The API and the web

- [ ] 7.1 The routes and the contract, and the telemetry. Verify: the contract check, the smoke check, and a session, an
      agent and another tenant over HTTP.
- [ ] 7.2 The page of a run: cancel, try again and run again (D9). Verify: each state, the two questions, the values that
      do not fit, a conflict, and the focus.
- [ ] 7.3 The lines, the links and the tries. Verify: the search, more lines while it goes on, and an address that is not
      `https`.
- [ ] 7.4 The filters, and the tab of an entity. Verify: the address, the empty lists, and accessibility.
- [ ] 7.5 E2E. Verify: a job sends lines and fails, the launcher tries again and it ends well; and one that waits is
      cancelled.

### 8. Close

- [ ] 8.1 The documents: an ADR on trying again, the guide of the operations, the webhooks with the lines and
      `webhook-id`, the attack surfaces and the diagram. Verify: markdownlint.
- [ ] 8.2 _(setup)_ `pnpm ci:local`, the `observability-auditor` and a security review. Verify: zero blocking findings.
- [ ] 8.3 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
