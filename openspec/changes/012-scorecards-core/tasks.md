# Tasks: 012-scorecards-core

Each task is one red, green, refactor cycle, except the ones marked _(setup)_.

### 1. Approval

- [x] 1.1 _(setup)_ Checkpoint 1. Verify: the approval is a Resolved decision.

### 2. The definition

- [x] 2.1 The parser (D1). Verify: the example of D1, each limit before the rest, an unknown key, the levels by default, two
      with the same title, a rule of the first level, a level that does not exist, two rules with the same identifier,
      and the unsafe keys.
- [x] 2.2 The conditions against the blueprint (D1, D3). Verify: each refusal of D1 with its path, and a property that is not
      there any more or has another type.

### 3. The base

- [x] 3.1 The migration `0024` and its way down (D7). Verify: the isolation, the roles, the identifier, and a blueprint
      and an organization that are deleted.
- [x] 3.2 The policy `scorecard` (D6), by the `policy-writer`. Verify: `pnpm policy:compile`, each role, a moderator of
      another blueprint, a missing attribute, and another tenant.
- [x] 3.3 _(setup)_ Checkpoint 3: the migration and the policy. Verify: the approval is a Resolved decision.

### 4. The operations

- [x] 4.1 `create`, `get`, `list`, `update` and `delete` (D4). Verify: "Two people change it", the limit of each blueprint,
      each role, another tenant, and the same with an agent.
- [x] 4.2 The level (D2, D3) and `ofEntity`. Verify: the scenarios of "The level of an entity", each operator once, an
      entity that the caller cannot view, and a caller who may view the entity and not the scorecard.
- [x] 4.3 `summary` and `levels` (D4). Verify: they agree with `ofEntity`, an entity that the caller cannot list, a caller
      with a plan by team and one without `view` on the scorecard, the places
      and the time, and one read of each document.
- [x] 4.4 The filter by level (D5). Verify: the scenarios of `catalog-query`, a view, a scorecard at its
      limits, one that was deleted, and a caller without `view` on it.

### 5. The API and the web

- [x] 5.1 The routes and the contract (D4). Verify: the contract check, and a session, an agent and another tenant over HTTP.
- [x] 5.2 The telemetry. Verify: the smoke check.
- [x] 5.3 The tab of an entity (D8). Verify: its scenario, a rule that cannot be checked, and accessibility.
- [x] 5.4 The columns and the filter panel (D8). Verify: the rows do not wait, a layout and a view that hide one, and a
      failure of the levels.
- [x] 5.5 The page (D8). Verify: the numbers, the links to the table, the errors of the JSON, and who does not see the
      editor.
- [x] 5.6 E2E. Verify: an administrator writes one, a member sees the level, somebody repairs the entity, and the level
      goes up.

### 6. Close

- [x] 6.1 The documents: an ADR on calculating when it is read, the guide of scorecards, search and query, the diagram
      and the attack surfaces. Verify: markdownlint.
- [ ] 6.2 _(setup)_ `pnpm ci:local`, the `observability-auditor` and a security review. Verify: zero blocking findings.
- [ ] 6.3 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
