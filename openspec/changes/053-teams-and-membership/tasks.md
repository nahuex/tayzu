# Tasks: 053-teams-and-membership

**How to execute these tasks.** Every task, except the ones marked _(setup)_, is one
red-green-refactor cycle: the `test-writer` writes only the test named in _Verify_ and shows it fails
for the expected reason; the `implementer` makes it pass without touching the test; then the package's
tests, `pnpm lint` and `pnpm typecheck` are green; the orchestrator ticks the box and commits with
the task number.

**No task stops at Checkpoint 3**: there is no migration and no policy change (Q3).

Scenario names in quotes refer to `specs/<capability>/spec.md` of this change.

### 1. Pre-assessment

- [x] 1.1 _(setup)_ Run the `vcdm-ssa-validator` in Mode A over these artifacts, with a drift check of
      the design's Context against `master`. Verify: zero open blocking gaps.

### 2. The system blueprints (D1)

- [x] 2.1 `teams` on `_user`, `description` on `_team`, and the order of creation. Verify: "A new
      organization", and a bootstrap that runs twice.
- [x] 2.2 The backfill compares relations and covers `_team`. Verify: "An organization from before this
      change".
- [x] 2.3 Every other write of `_user` keeps the relation. Verify: "Other writes keep the teams", for
      each caller of `upsertUser`.

### 3. The owner of an entity (D6)

Before any membership exists, so that no version of the code has the gap.

- [x] 3.1 The check of an entity, of a new one and the plan of a list accept only an owner of `_team`.
      Verify: "An owner with the name of a team", in the three, and "A team with the name of the fixed owner".
- [x] 3.2 A blueprint with another `ownerTeam` is refused. Verify: "A new blueprint with another target", a
      many relation, and the update of a stored one.

### 4. Teams, domain and service (D2, D3)

- [x] 4.1 `CatalogLimits.team` and the parsing of the five inputs. Verify: unit tests, unsafe keys and
      unknown keys included.
- [x] 4.2 `teams.create`. Verify: "A new team", "An identifier in use", "A member tries to create a
      team", and the limit of an organization, and an identifier that is not one never
      reaches Cerbos.
- [x] 4.3 `teams.update`. Verify: "Two changes at once" and "A team of another organization".
- [x] 4.4 No connection is held between the authorization and the write. Verify: more calls at once than
      the pool has connections all finish.

### 5. Membership (D3, D4)

- [x] 5.1 `teams.addMember`. Verify: "A member adds themselves", "A service account", "Too many teams",
      a missing and a foreign person, and a repeated call.
- [x] 5.2 `teams.removeMember`. Verify: "A disabled person" and a repeated call.
- [x] 5.3 Retry on a version conflict. Verify: "At the same time as a change of status", and two teams
      added to one person at once, "A person deleted in between", and
      a deadlock.
- [x] 5.4 End to end through the session. Verify: "Access follows the membership" and "My teams".

### 6. Deletion (D5)

- [x] 6.1 The internal option of the entity service. Verify: a reference from another blueprint refuses
      the deletion, and the contract does not have the option.
- [x] 6.2 `teams.delete`. Verify: "A team that owns entities", "The refusal names no person", "A team with
      members only", "An entity
      gets the team while it is deleted".

### 7. The API and its telemetry (D2)

- [x] 7.1 The five routes in the contract, with the high-risk mark on three. Verify: `contract:check`,
      "No recent verification", and the actor-parity matrix.
- [x] 7.2 "Writing the membership through the entity routes". Verify: the test passes for every role.
- [x] 7.3 The spans, the metric names and the two security events. Verify: `otel-smoke-check` and "The
      event of a change".
- [x] 7.4 No free text in any signal, error or address. Verify: marker strings in a name, an email, a
      title and a description, over every operation and refusal.
- [x] 7.5 _(setup)_ `team_test.yaml` covers `updateMembers` for each role. Verify: `pnpm policy:compile`. No
      policy changes; the test file is shown to the human with the pull request.
- [x] 7.6 A field of the address in the body or the query, in every catalog route. Verify: "The body names another
      target" and "The query names another target", over the routes of the contract.

### 8. The app (D7)

- [x] 8.1 The menu entry and the list, with paging. Verify: "A member opens the address".
- [x] 8.2 Create a team, with the proposed identifier. Verify: component tests, "An identifier in use"
      included.
- [x] 8.3 One team: title and description. Verify: "Someone else changed the team".
- [x] 8.4 Members: list, add and remove, with the step-up. Verify: "Add a person" in a component test,
      and a removed step-up dialog that changes nothing.
- [x] 8.5 Delete. Verify: "A team that cannot be deleted".
- [x] 8.6 The caches after a change of the caller's own teams. Verify: a component test.
- [x] 8.7 Both languages, both themes and the accessibility check. Verify: the checks cover both pages.

### 9. Close

- [x] 9.1 End-to-end: an administrator creates a team and adds a person, who then edits an entity of the
      team and filters by "My teams". Verify: the Playwright test. The seed of `005` creates its teams
      through these operations.
- [x] 9.2 _(setup)_ Documentation: an ADR for D1 and D5, `docs/catalog/teams.md`, the backfill in the
      runbook, `attack-surfaces.md`, the diagram (29 routes) and its images, the parity matrix.
- [ ] 9.3 _(setup)_ `pnpm ci:local`, the `observability-auditor`, Mode A again and
      `/security-review`. Verify: zero blocking findings.
- [ ] 9.4 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
