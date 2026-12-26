# Tasks: 056-integration-and-expression-throughput

**How to execute these tasks.** Every task, except the ones marked _(setup)_, is one red-green-refactor cycle: the
`test-writer` writes only the test named in _Verify_ and shows it fails for the expected reason; the `implementer`
makes it pass without touching the test; then the package's tests, `pnpm lint` and `pnpm typecheck` are green; the
orchestrator ticks the box and commits with the task number.

Scenario names in quotes refer to `specs/<capability>/spec.md` of this change. No task needs Checkpoint 3.

### 1. Before

- [x] 1.1 _(setup)_ The `vcdm-ssa-validator` in Mode A over these artifacts. Verify: zero open blocking gaps.
- [x] 1.2 _(setup)_ The measurement of D5 with 1,000 objects, over the code of today. Verify: the numbers are in
      `docs/integrations/performance.md`.

### 2. jq (D3, D4)

- [x] 2.1 Objects in groups. Verify: "A bad object in a group", one that is too large, a group that
      crashes and is evaluated again in a new thread, a second crash that fails the page, and the same
      results as one by one over the cases of the evaluator.
- [x] 2.2 The time of a page. Verify: an expression that does not end takes the limit once.
- [x] 2.3 The instance loaded ahead. Verify: "Nothing passes from one evaluation to another", and a second evaluation that
      does not wait for a load.

### 3. Comparing (D1)

- [x] 3.1 `entity.compare`: the read and the comparison. Verify: "The same answer as writing", for a property, a title, an
      icon, a relation, a `null`, a locked entity, one that does not exist, one with an
      owner team, one of the system, one that is twice in the list, and a schema that changed.
- [x] 3.2 Its permissions. Verify: "An entity that the caller may not write", and another tenant.
- [x] 3.3 Its span. Verify: the smoke check of the telemetry.

### 4. The sync (D1, D2)

- [x] 4.1 A page is compared first. Verify: "Nothing changed, at a bounded cost", "The same entity twice in a page", a page
      with more than 100 entities, and every test of the sync as it is.
- [x] 4.2 Four writes at once. Verify: never more than four, two with the same identifier in order, the report in the
      order of the page, a stop and an error in the middle, a deadlock that is tried again, and a page
      whose entities point at each other.
- [x] 4.3 The count of CI. Verify: the table of D5.

### 5. Close

- [x] 5.1 _(setup)_ The measurement again, and the documents: `docs/integrations/performance.md`, `operations.md` and the
      `CLAUDE.md` of the packages. Verify: the goals.
- [ ] 5.2 _(setup)_ `pnpm ci:local`, the `observability-auditor`, Mode A again and a security review. Verify: zero blocking
      findings.
- [x] 5.3 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
