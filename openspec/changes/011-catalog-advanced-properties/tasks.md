# Tasks: 011-catalog-advanced-properties

Each task is one red, green, refactor cycle, except the ones marked _(setup)_.

### 1. Approval

- [x] 1.1 _(setup)_ Checkpoint 1, and a security review of the design. Verify: the approval is a Resolved decision, zero
      blocking findings, and the roadmap has `060`.

### 2. The definition

- [x] 2.1 The three lists (D2, D4). Verify: each kind, its limits, a name that is used twice, each thing of Port that is
      refused with its reason, and an expression with `env`, with `input` and with a parenthesis too many.
- [x] 2.2 What they point at (D2). Verify: a path that does not exist, one through `_user`, a mirror of a mirror, and an
      aggregation of a text.
- [ ] 2.3 _(setup)_ Migration `0027` (D8). Verify: up, down and up again, the isolation, and **Checkpoint 3**.
- [x] 2.4 Save and read a blueprint with them. Verify: the version, another tenant, and who may not write it.
- [x] 2.5 A property or a relation that one of them uses is not taken out (D2). Verify: from its blueprint and from
      another one, and deleting the blueprint.

### 3. Mirrors and aggregations

- [x] 3.1 The value of a mirror (D2, D3). Verify: 1 and 5 relations, many, none, and each `$` property.
- [x] 3.2 The value of an aggregation (D2, D3). Verify: each function, a filter, both directions, a path, none, and the
      periods.
- [x] 3.3 `entities.computed` (D3, D6). Verify: only the ones that were asked for, 101 entities, one that the caller cannot
      see, no place, one that takes too long, one that is too large, and a write that has one.
- [x] 3.4 In a filter (D3). Verify: each type, and the measurement of T1.
- [x] 3.5 Who sees them (D5). Verify: a viewer of a team, a moderator who is not a member, a machine and another
      tenant, at each step of a path, in a read and in a filter.

### 4. Calculations

- [x] 4.1 Evaluate a group of entities (D4). Verify: each type and format, an error, one that never ends, a large one, an unsafe
      key, `javascript:`, and what the expression sees: no mirror that it does not name, and no `_user`.
- [x] 4.2 The turn of the changes (D4). Verify: two versions out of order, two workers, an entity that is deleted, and the
      place.
- [x] 4.3 The pass over a blueprint (D4). Verify: definitions that change, no value of before, one that stops and goes on,
      and the hour.
- [x] 4.4 In a read and in a filter (D4, D5). Verify: not ready, failed, and a restricted one, and a mirror of it, for who
      cannot list everything, also with `!=` and `isEmpty`.
- [x] 4.5 In the worker, with its telemetry. Verify: the contract, three slow organizations while a workflow starts,
      and none that has them.

### 5. Scorecards

- [x] 5.1 A rule over each kind (D6). Verify: the level, the summary, and a property that is taken out.
- [x] 5.2 The trigger of a rule (D6). Verify: a rule that breaks because of a related entity, within the hour.

### 6. The web

- [x] 6.1 The columns and the filters (D6). Verify: hidden at first, each type, a saved view, and one that could not be
      worked out.
- [x] 6.2 The page of an entity (D6). Verify: the mark, not ready, failed, and one that they cannot see.

### 7. Close

- [x] 7.1 E2E. Verify: an aggregation, a mirror and a calculation in the table, the page and a filter. Accessibility in both
      themes and both widths.
- [x] 7.2 The documents: an ADR on what is stored and what is not, the guide, and the system diagram. Verify: markdownlint.
- [ ] 7.3 _(setup)_ `pnpm ci:local`, the `observability-auditor` and a security review. Verify: zero blocking findings.
- [ ] 7.4 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
