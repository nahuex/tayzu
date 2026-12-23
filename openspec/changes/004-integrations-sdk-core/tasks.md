# Tasks: 004-integrations-sdk-core

**How to execute these tasks.** Every task, except the ones marked _(setup)_, is one red-green-refactor cycle: the
`test-writer` writes only the test named in _Verify_ and shows it fails for the expected reason; the `implementer`
makes it pass without touching the test; then the package's tests, `pnpm lint` and `pnpm typecheck` are green; the
orchestrator ticks the box and commits with the task number.

**Tasks 2.1 and 2.4 stop at Checkpoint 3**: the migration and the policy are approved by the human, each on its own,
before they are written.

Scenario names in quotes refer to `specs/<capability>/spec.md` of this change.

### 1. Pre-assessment

- [x] 1.1 _(setup)_ Run the `vcdm-ssa-validator` in Mode A over these artifacts, with a drift check of the design's
      Context against `master`. Verify: zero open blocking gaps.
- [x] 1.2 _(setup)_ `openspec/project.md` §2 and §7 say what Q4 decided. Verify: read.
- [x] 1.3 _(setup)_ The package `@tayzu/integrations` with its `CLAUDE.md`, `jq-wasm` and `yaml` pinned, and their rows
      in `docs/security/dependencies.md`. Verify: `pnpm lint`, `pnpm typecheck` and `pnpm audit`.

### 2. Data and permissions (D8, D9, D10)

- [x] 2.1 **Checkpoint 3.** The migration: four tables, their row-level security, and the grants of each role,
      `tayzu_integrations` included, with the way down. Verify: the migration tests, and the isolation of each table.
- [x] 2.2 What the worker's role can and cannot do. Verify: "What its database role can reach".
- [x] 2.3 The purge covers the new tables. Verify: "The purge of an organization", and the coverage test.
- [x] 2.4 **Checkpoint 3.** The policy of the kind `integration`, its entry in the role policy of the administrator, and the
      role `integration` in the suites of the entities. Verify: `pnpm policy:compile`, with an administrator, a
      member, a moderator, a machine and another tenant.
- [x] 2.5 The principal of an integration, with the blueprints of its mapping. Verify: against real Cerbos, an entity with
      an owner team, a locked one, and "A blueprint outside its mapping".
- [x] 2.6 The pipeline of the catalog, exported and with the name of the span. Verify: its tests pass unchanged, and a
      span `integrations.*`.

### 3. The mapping (D3, D4)

- [x] 3.1 Parsing and limits. Verify: "Something not supported", "A mapping that gives access", unsafe keys, each limit.
- [x] 3.2 jq in a thread: time, output and the functions that are not allowed. Verify: the scenarios of "Expressions of a
      tenant are contained", except the last.
- [x] 3.3 Compiling each expression and the final program. Verify: "An expression that does not compile", an expression
      that tries to close the one around it, one that ends in a comment or in a backslash, and the turn of the API.
- [x] 3.4 From objects to entities. Verify: "Objects that the selector leaves out", "One object, many entities", and an
      expression that fails for one object of a page.

### 4. The queue (D7)

- [x] 4.1 Taking, renewing and finishing a run. Verify: two workers never take the same one, and a lost lease continues.
- [x] 4.2 One run at a time, and the oldest first. Verify: "Two at once", and two integrations at the same time.
- [x] 4.3 A run that ends the worker. Verify: "A run that ends the worker".
- [x] 4.4 The hourly runs and the cleaning. Verify: with a fixed clock, and "An old event".

### 5. GitHub (D2, D11)

- [x] 5.1 _(setup)_ A stub of GitHub for the tests: installations, tokens, repositories, pull requests, teams, pages, rate
      limit and failures. Verify: its own tests.
- [x] 5.2 The client: the App's signature, the installation's token, the hosts, the limits of time and size. Verify: a
      redirect to the same host and to another, a slow answer and a large one.
- [x] 5.3 The rate limit and the retries. Verify: "The limits of GitHub", and a `502` once and always.
- [x] 5.4 Reading repositories, pull requests and teams, page by page. Verify: 250 repositories, and the limits of the
      pull requests.
- [x] 5.5 The default blueprints and mapping. Verify: "The default mapping", for the three kinds.
- [x] 5.6 The configuration. Verify: none, all, and a part of the variables.

### 6. The full sync (D5, D8)

- [x] 6.1 Creating and updating. Verify: "Who changed it", "Nothing changed", "What people add stays".
- [x] 6.2 Targets that arrive later. Verify: "A target that arrives later", and one that never does.
- [x] 6.3 Reconciliation. Verify: "A repository that was deleted", "A page that moves", "A blueprint that
      leaves the mapping", "An entity that a person created", "A person created
      it again", "A locked entity that is no longer in the source", "An object that the
      mapping cannot read any more", and an entity that another one needs.
- [x] 6.4 When it deletes nothing. Verify: "A read that fails", "Too many deletions", and the sync that accepts it.
- [x] 6.5 The isolation. Verify: "Two organizations with the same names", "An organization that is being deleted".
- [x] 6.6 The problems and counts of a run. Verify: "A run with problems", "A locked entity", and more than 100 problems.

### 7. The operations (D2, D9)

- [x] 7.1 Starting a connection and its `state`. Verify: "A state that is not theirs", each case.
- [x] 7.2 Finishing it. Verify: "A first connection", "An installation of somebody else", "A member who is not
      an owner", "An installation already
      connected", "Blueprints that exist", and that no token is stored or logged.
- [x] 7.3 List, get and runs. Verify: "A member opens the integrations", "An integration of another organization".
- [x] 7.4 Changing the mapping. Verify: "Two administrators at once", and that it starts a sync.
- [x] 7.5 Sync now and its limit. Verify: "A stopped worker".
- [x] 7.6 Disconnecting. Verify: "Disconnecting".
- [x] 7.7 The routes in `apps/api`, the contract and the parity of actors. Verify: over HTTP, "An old session",
      `contract:check`, the actor-parity matrix and the DAST exclusions.

### 8. Live events (D6)

- [x] 8.1 The webhook: signature, size, limit and storage. Verify: "A signature that is not valid", "The same delivery
      twice", "A session on the webhook", "An installation that nobody connected", "Too many events of one
      installation", "What an event keeps".
- [x] 8.2 Processing them. Verify: "A new pull request", "Events out of order", an object that no longer exists.
- [x] 8.3 Retries. Verify: an event that fails five times, and one that works at the third.
- [x] 8.4 The state of the installation. Verify: "The App is removed in GitHub", suspended and active again.
- [x] 8.5 An event during a full sync. Verify: the entity is not deleted by that sync.

### 9. The worker

- [ ] 9.1 The entry point: start, stop without losing work, health. Verify: a stop in the middle of a run, a mapping that
      changed during a run, and that an idle evaluator lets the process end.
- [ ] 9.2 The telemetry contract. Verify: `otel-smoke-check`, and that no value of a tenant reaches it.
- [ ] 9.3 Container App, identity, role, secrets and alert of the age of the queue, in OpenTofu. Verify: "What the worker
      can reach", `infra` tests and Checkov with no new exception.

### 10. The page (D12)

- [ ] 10.1 The list and connecting. Verify: "Connect and see the first data", GitHub not available, and a requested App.
- [ ] 10.2 The detail with its runs. Verify: a run that waits, one with problems, and `needs_attention`.
- [ ] 10.3 The mapping. Verify: "A mapping with an error", the conflict of versions, and leaving with changes.
- [ ] 10.4 Sync now and disconnect. Verify: "Disconnect", with the step-up.
- [ ] 10.5 Both languages, both themes, keyboard and accessibility. Verify: "A member opens the address", and axe.

### 11. Finish

- [ ] 11.1 End-to-end, with the stub of GitHub: connect, see the repositories, change the mapping, receive an event,
      disconnect. Verify: `scripts/ci/e2e.sh`.
- [ ] 11.2 _(setup)_ Documentation: the ADRs of D2, D4 and D7, `docs/integrations/`, how to register the GitHub App, the
      system diagram, attack surfaces, secrets, crypto inventory, retention, and how to write an adapter.
- [ ] 11.3 _(setup)_ `pnpm ci:local`, the `observability-auditor`, Mode A again and a security review. Verify: zero blocking
      findings.
- [ ] 11.4 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
