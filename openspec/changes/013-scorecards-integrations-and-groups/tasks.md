# Tasks: 013-scorecards-integrations-and-groups

Each task is one red, green, refactor cycle, except the ones marked _(setup)_.

### 1. Approval

- [x] 1.1 _(setup)_ Checkpoint 1. Verify: the approval is a Resolved decision, and the roadmap has `057`.

### 2. The definitions

- [x] 2.1 The parser of a group (D4). Verify: the two shapes, both at once, the limits first, each refusal, the identifiers
      of its scorecards, a system blueprint, and the unsafe keys.
- [x] 2.2 The trigger on `_rule_result` (D1). Verify: Port's example, the two types that are refused, and another name with
      `_`.

### 3. The base

- [x] 3.1 The migration `0025` and its way down (D7). Verify: the isolation, the roles, each cascade, the kinds of an event,
      and an organization that is deleted.
- [x] 3.2 The policy `scorecard_group` (D6), by the `policy-writer`. Verify: `pnpm policy:compile`, each role, a moderator,
      an agent, the workers, and another tenant.
- [x] 3.3 _(setup)_ Checkpoint 3: the migration and the policy. Verify: the approval is a Resolved decision.

### 4. The groups

- [ ] 4.1 `create`, `get` and `list` (D5). Verify: each blueprint has its scorecard, one rule that does not fit refuses all,
      the limits, one written by hand with the same name, each role, and another tenant.
- [ ] 4.2 `update` and `delete`. Verify: a blueprint more and one less, two people at once, and a blueprint that is deleted.
- [ ] 4.3 A scorecard of a group (D4). Verify: it is not changed or deleted on its own, and it says its group.

### 5. The results

- [x] 5.1 The first time, and an entity that changes (D2). Verify: it breaks and repairs, nothing the first time, a new
      entity, one that leaves the filter, a definition and a blueprint that change, a system blueprint, a write between the
      two transactions, and two workers at once.
- [x] 5.2 Who caused it (D3). Verify: two people, a sync after a workflow, more than 50, and time.
- [x] 5.3 Time (D2). Verify: a rule of the last 30 days with nobody changing anything, and only the scorecards with dates.
- [x] 5.4 The loop (D2). Verify: with no trigger nothing is stored, the last one that is unpublished deletes it, a quiet
      organization, each limit, the wait, one organization that fails, and the other triggers that go on.
- [x] 5.5 The run (D1). Verify: Port's example starts one, `impactedEntity`, one that does not exist, and a circle of two
      workflows that stops.
- [x] 5.6 _(setup)_ The time with 100,000 entities, measured. Verify: the first time in under 15 minutes, a change in under
      a minute, and the numbers in D2.

### 6. The API and the web

- [ ] 6.1 The routes and the contract (D5). Verify: the contract check, and a session, an agent and another tenant over
      HTTP.
- [ ] 6.2 The telemetry. Verify: the smoke check.
- [ ] 6.3 The pages of the groups (D9). Verify: the totals, one that is too large, the errors of the JSON, who does not see
      the editor, and accessibility.
- [ ] 6.4 E2E. Verify: an administrator writes a group for two blueprints and a workflow, an entity breaks a rule, and the
      webhook receives it.

### 7. Close

- [ ] 7.1 The documents: an ADR on the stored result, the guide of scorecards with recipes for a chat and an issue, the
      workflows, the diagram and the attack surfaces. Verify: markdownlint.
- [ ] 7.2 _(setup)_ `pnpm ci:local`, the `observability-auditor` and a security review. Verify: zero blocking findings.
- [ ] 7.3 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
