# Tasks: 055-workflow-approvals-and-composition

**How to execute these tasks.** Every task, except the ones marked _(setup)_, is one red-green-refactor cycle: the
`test-writer` writes only the test named in _Verify_ and shows it fails for the expected reason; the `implementer`
makes it pass without touching the test; then the package's tests, `pnpm lint` and `pnpm typecheck` are green; the
orchestrator ticks the box and commits with the task number.

Scenario names in quotes refer to `specs/<capability>/spec.md` of this change. **2.1 and 2.2 need Checkpoint 3.**

### 1. Before

- [x] 1.1 _(setup)_ The `vcdm-ssa-validator` in Mode A over these artifacts. Verify: zero open blocking gaps.

### 2. The base

- [x] 2.1 The migration `0023` and its way down (D6). Verify: each check, the isolation of `workflow_response`, what each role
      can and cannot do, and an organization that is deleted with answers in it.
- [x] 2.2 The policies (D2, D5), by the `policy-writer`. Verify: `pnpm policy:compile`, with each list, an administrator that
      is not named, who caused the run, a missing attribute, and another tenant.

### 3. The definition

- [x] 3.1 `INPUT` (D1). Verify: its limits, a button with no outlet, an outlet with no button, no responders, `usersQuery`,
      and a connection of each outlet and of the fallback.
- [x] 3.2 `EXECUTE_WORKFLOW`, `WORKFLOW_TRIGGER` and `WORKFLOW_RUN_CONCLUDED_TRIGGER` (D3, D4). Verify: every field that is
      refused with its place, itself, "A name that does not exist", and "Deleting one that is called".
- [x] 3.3 `permissions.policy` (D5). Verify: each operator with each type, a missing value, "Rules with no list", and an input
      that does not exist.

### 4. Waiting for people

- [x] 4.1 The cause of a run (D1). Verify: a launch, one on behalf of somebody, a change of a person, a change of another run,
      a call, a run that starts at the end of another, and a schedule.
- [x] 4.2 The node waits and goes on (D1). Verify: "Nobody answers" both ways, the outlet, the output, a worker that dies
      before and after it waits, and a later version that changes the responders.
- [x] 4.3 `workflowInputs.respond` (D2). Verify: "Two approvals", "Somebody rejects", "Their own request", "Their own change",
      "Somebody that the node does not name", "Twice", "Two at once", inputs that are wrong, `allowLauncher`,
      an agent, an answer that waits for the row past the deadline, a run that ended, and another tenant.
- [x] 4.4 `workflowInputs.list` (D2). Verify: only what they may answer and did not, the order, many requests
      for others before theirs, and nothing of the inputs of the run.

### 5. Calling and following

- [x] 5.1 A run is concluded (D4). Verify: "Only the failures", "A worker that dies at the end", "Two that start
      each other", a
      full queue, and a run that ended before the migration.
- [x] 5.2 The node calls (D3). Verify: the scenarios of "A workflow calls another", with `wait` and without it, the time that
      ends, and who can see the called run.

### 6. Permissions over data

- [x] 6.1 The launch with a policy (D5). Verify: "The owner of the service", "A service with no team", a rule over two
      contexts, and that no value reaches Cerbos.

### 7. The API and the web

- [x] 7.1 The two operations in the API, and the contract. Verify: the contract check, the codes of D2 and D5, and a
      session, an agent and another tenant over HTTP.
- [x] 7.2 The telemetry. Verify: the smoke check.
- [x] 7.3 "Waiting for you" (D8). Verify: the scenarios of `catalog-ui-core`, and the accessibility checks.
- [x] 7.4 The page of a run and the labels of the new types (D8). Verify: "The answers of a run".
- [x] 7.5 E2E: launch, approve as another person, and a called workflow. Verify: it passes in Chromium.

### 8. Close

- [x] 8.1 _(setup)_ The documents: an ADR on who can answer, the guide of the workflows, the runbook, the diagram and the
      `CLAUDE.md` of the package. Verify: markdownlint.
- [x] 8.2 _(setup)_ `pnpm ci:local`, the `observability-auditor` and a security review. Verify: zero blocking findings.
- [x] 8.3 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
