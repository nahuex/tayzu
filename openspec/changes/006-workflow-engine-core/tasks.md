# Tasks: 006-workflow-engine-core

**How to execute these tasks.** Every task, except the ones marked _(setup)_, is one red-green-refactor cycle: the
`test-writer` writes only the test named in _Verify_ and shows it fails for the expected reason; the `implementer`
makes it pass without touching the test; then the package's tests, `pnpm lint` and `pnpm typecheck` are green; the
orchestrator ticks the box and commits with the task number.

**Tasks 2.1 and 2.4 stop at Checkpoint 3**: the migration and the policies are approved by the human, each on its own,
before they are written.

Scenario names in quotes refer to `specs/<capability>/spec.md` of this change.

### 1. Pre-assessment

- [x] 1.1 _(setup)_ Run the `vcdm-ssa-validator` in Mode A over these artifacts, with a drift check of the design's
      Context against `master`. Verify: zero open blocking gaps.
- [x] 1.2 _(setup)_ `@tayzu/expressions` with the evaluator of `004` and its tests. Verify: the tests of
      `@tayzu/integrations` pass with only their imports changed.
- [x] 1.3 _(setup)_ The package `@tayzu/workflows` with its `CLAUDE.md`. Verify: `pnpm lint` and `pnpm typecheck`.

### 2. Data and permissions (D7, D12, D13)

- [x] 2.1 **Checkpoint 3.** The migration: seven tables, their row-level security, the role `tayzu_workflows`, the grants,
      and `workflow` as a type of actor, with the way down. Verify: the migration tests, and the isolation of each table.
- [x] 2.2 What the worker's role can and cannot do. Verify: "What its database role can reach".
- [x] 2.3 The purge. Verify: "The purge of an organization", and the coverage test.
- [x] 2.4 **Checkpoint 3.** The policies of `workflow`, `workflow_run` and `workflow_secret`, their entries in the role
      policies, `namedUser` and the lists of roles and teams, and the role `workflow` in the suites of the entities.
      Verify: `pnpm policy:compile`, with an administrator, a member with each kind of permission and without, a machine,
      an agent and another tenant.
- [x] 2.5 The actor `workflow` in the catalog (its context, contract, OpenAPI document, table definitions and the web's labels)
      and its principal. Verify: "A credential that asks for it", "A locked entity", and a blueprint that the version
      does not name, against real Cerbos.
- [x] 2.6 The pipeline: attributes with lists, and the write of a reserved entity inside an open transaction. Verify: its
      tests and those of the entities pass unchanged, and a rollback leaves neither.

### 3. The definition (D2, D8)

- [x] 3.1 Parsing and limits. Verify: "A node that is not supported", "Over a limit", unsafe keys, each limit.
- [x] 3.2 The graph. Verify: "A cycle", "A node that nothing reaches", a connection into a trigger, two fallbacks.
- [x] 3.3 Templates and expressions. Verify: "The type of a value", text around an expression, and an expression that does not compile.
- [x] 3.4 The names. Verify: "A name that does not exist", "Inside an expression", "A host from the data", "A
      host that data makes longer", "A reserved blueprint", "Events of people".
- [x] 3.5 The schedule. Verify: "Too often", each operator, the end of a month, a leap year, and a time that never comes.

### 4. The operations (D6, D12)

- [x] 4.1 Create and read, with the entity of `_workflow`. Verify: "A first workflow", and both or none when one fails.
- [x] 4.2 Update and versions. Verify: "Two administrators at once", and the versions that are deleted.
- [x] 4.3 Delete. Verify: with a run that has not ended, and without.
- [x] 4.4 The inputs of a trigger. Verify: "An input that is wrong", each type, and the defaults.
- [x] 4.5 Launch. Verify: "A member launches it", "Somebody else", "Without permissions", "Not published", "An agent
      launches it", "Too many runs waiting".
- [x] 4.6 The lists and a run. Verify: "What a member sees of a workflow", "Another member", "A run that nobody launched".
- [x] 4.7 The contract, the routes, the verification and the errors. Verify: "Without a recent verification", "Another
      organization", and the document of the contract.

### 5. The engine (D3, D4)

- [x] 5.1 The next nodes of a graph. Verify: the scenarios of "The graph decides what runs", without a database.
- [x] 5.2 Taking, renewing and finishing a run. Verify: two workers never take the same one, and a lost lease continues.
- [x] 5.3 Executing a run, node by node. Verify: "A worker that dies between two nodes", "A change during a run".
- [x] 5.4 Turns and places. Verify: "One organization with many runs", and 2 at once for a tenant.
- [x] 5.5 A run that ends the worker, and one of an organization that is being deleted. Verify: their two scenarios.
- [x] 5.6 The limits of outputs and time. Verify: "One that never ends", "An output that is too large".

### 6. The nodes (D7, D8, D9)

- [x] 6.1 The condition. Verify: "No outlet matches", the first of two that are true, and one that fails.
- [x] 6.2 Writing an entity. Verify: "Who changed it", "What the member could not do", "A worker that dies while it writes
      an entity".
- [x] 6.3 The addresses. Verify: "A private address" for each range, "A name that changes its address", "A redirect".
- [x] 6.4 The synchronous webhook. Verify: "Too slow or too large", each class of status, `onFailure`, and "A worker that
      dies during a webhook".
- [x] 6.5 The signature. Verify: "The signature", with the example of the specification.

### 7. Secrets (D11)

- [x] 7.1 Locking and opening. Verify: "A row that was moved", the signing key in the place of a secret, "Another key of the environment", and that the public key does
      not open.
- [x] 7.2 The operations. Verify: "Delete one that is in use", the limits, and that no answer has a value.
- [x] 7.3 In a webhook. Verify: "Use a secret", "The receiver sends it back".

### 8. Reports (D10)

- [x] 8.1 The token. Verify: "A token that is not good", for each field of it.
- [x] 8.2 The route and its context. Verify: an organization that is being deleted, "Without a token", "Too many requests", and the list of public routes.
- [x] 8.3 The asynchronous webhook. Verify: "It reports a success", "It never reports", "It reports twice", "A report sends it
      back", and one that arrives before the node waits.

### 9. The other triggers (D5)

- [x] 9.1 Reading the events once. Verify: "A worker that dies while it reads events", and a trigger that sees nothing from before.
- [x] 9.2 Matching. Verify: "An entity changes", "The condition is not met", "A condition that fails", each kind of change.
- [x] 9.3 Chains and a full queue. Verify: "A workflow that starts itself", "A full queue".
- [x] 9.4 The schedule. Verify: "The time comes", "After a stop".

### 10. The worker

- [ ] 10.1 The entry point: start, stop without losing work, health, and what each process receives. Verify: a stop in the
      middle of a run, and "What each process receives".
- [ ] 10.2 Cleaning. Verify: "An old run", with a fixed clock.
- [ ] 10.3 The telemetry contract. Verify: `otel-smoke-check`, one trace for a run, and that no value of a tenant reaches it,
      with a secret in the path of a webhook.
- [ ] 10.4 Container App, identity, role, secrets and alert, in OpenTofu. Verify: "It does not advance", the `infra` tests
      and Checkov with no new exception.

### 11. The pages (D14)

- [ ] 11.1 The list and the form. Verify: "Nothing to launch", "An input with an error", and each type of input.
- [ ] 11.2 A run. Verify: "Launch and follow", "A run that failed".
- [ ] 11.3 The definition. Verify: "A definition with an error", the conflict of versions, leaving with changes, delete.
- [ ] 11.4 The secrets and the signing key. Verify: "A secret", with the verification.
- [ ] 11.5 Both languages, both themes, keyboard and accessibility. Verify: axe on each page.

### 12. Finish

- [ ] 12.1 End-to-end, with a receiver: write a workflow, launch it as a member, receive the webhook, report, see the entity,
      and one that an event starts. Verify: `scripts/ci/e2e.sh`.
- [ ] 12.2 _(setup)_ Documentation: the ADRs of the engine, the secrets and the outbound requests, `docs/workflows/`, how to
      check a signature, the system diagram, attack surfaces, secrets, crypto inventory, retention, how to write a node.
- [ ] 12.3 _(setup)_ `pnpm ci:local`, the `observability-auditor`, Mode A again and a security review. Verify: zero blocking
      findings.
- [ ] 12.4 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
