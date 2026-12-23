# Tasks: 005-search-and-query

**How to execute these tasks.** Every task, except the ones marked _(setup)_, is one
red-green-refactor cycle: the `test-writer` writes only the test named in _Verify_ and shows it fails
for the expected reason; the `implementer` makes it pass without touching the test; then the package's
tests, `pnpm lint` and `pnpm typecheck` are green; the orchestrator ticks the box and commits with
the task number.

**No task stops at Checkpoint 3**, unless task 7.4 shows that an index is needed. Its migration is then
shown in chat, and nothing is written before the human approves it.

Scenario names in quotes refer to `specs/<capability>/spec.md` of this change.

### 1. Pre-assessment

- [x] 1.1 _(setup)_ Run the `vcdm-ssa-validator` in Mode A over these artifacts, with a drift check of
      the design's Context against `master`. Verify: zero open blocking gaps.
- [x] 1.2 _(setup)_ Amend `openspec/project.md` as OQ1 decides. Verify: the amendment is dated and
      names the decision.

### 2. The language, domain (D1, D2)

- [x] 2.1 `CatalogLimits.filter`, and the checks of size, unsafe keys, rules and depth. Verify: unit
      tests, "Too many rules" and "An unsafe key" included.
- [x] 2.2 Groups and the shape of a condition. Verify: unit tests, unknown keys and an empty `rules`.
- [x] 2.3 Properties and operators by type, against a blueprint. Verify: the whole table of D1 as a
      matrix, and "An operator that does not fit".
- [x] 2.4 `status:` properties. Verify: "A property of the observed status", in the parser.
- [x] 2.5 Meta-properties. Verify: unit tests for each one with a valid and a refused operator.
- [x] 2.6 Dates: values, `from` and `to`, presets and the time zone, with a fixed clock. Verify: "Today
      in another time zone", a day with a clock change, and an unknown zone.
- [x] 2.7 Relation rules: `relation`, `relatedTo`, `matchAny`, `maxHops`. Verify: unit tests for each
      shape and each limit, the total of hops included.
- [x] 2.8 Contextual values. Verify: unit tests for the two contexts, `My Teams`, and a refused
      property of the user, and a relation that ends in another blueprint.
- [x] 2.9 No message repeats a value or an unknown name, and the module is free of server imports. Verify: a test over
      every refusal, and an import test like the one of the contract.

### 3. The compiler, properties (D6)

- [x] 3.1 Groups, text and enum equality and lists. Verify: "Nested groups" and "An entity without a
      value" against PostgreSQL.
- [x] 3.2 Text searches. Verify: "Letter case" and "A value that looks like SQL".
- [x] 3.3 Numbers and booleans. Verify: integers, decimals, and a stored text in a number property.
- [x] 3.4 Dates and presets. Verify: "Two offsets, one instant" and "A stored value of an older type".
- [x] 3.5 Lists, objects, `isEmpty` and `isNotEmpty`. Verify: whole items, an empty list, an empty text.
- [x] 3.6 Status and meta-properties, `$team` included. Verify: an entity with no status and one with no
      team.

### 4. The compiler, relations (D3)

- [x] 4.1 `relation` rules. Verify: each operator, a relation with many targets, and none.
- [x] 4.2 `relatedTo`, with `direction` and `required`. Verify: both directions and neither.
- [x] 4.3 `matchAny` with a path and with `fromBlueprint`. Verify: "Along a path".
- [x] 4.4 `maxHops`. Verify: "Descendants with a limit and a cycle".
- [x] 4.5 The plan at every step. Verify: "Through a hidden entity" and "Only the declaring entity is
      hidden" for each kind of relation rule, with a stubbed conditional plan (on `createdBy` and on
      `ownerTeam`) where the result may be listed and the declaring entity may not.

### 5. The caller (D4)

- [x] 5.1 `principal.userIdentifier` in the context's parser. Verify: unit tests of `context.ts`, a malformed
      one included.
- [x] 5.2 The host sets it. Verify: "A session", "A value in the request" and "A machine".
- [x] 5.3 It reaches neither Cerbos nor telemetry. Verify: the captured request, spans and logs hold no
      email.
- [x] 5.4 Contextual rules in the compiler. Verify: "The services of my teams", "Created by me" and "A
      machine asks for its own".

### 6. The operation (D5)

- [x] 6.1 `entities.query` on the page of the list. Verify: "Pages of a filtered search", "An unknown
      blueprint", and no filter gives the list.
- [x] 6.2 The cursor. Verify: "The last row stops matching", and an unreadable anchor.
- [x] 6.3 Authorization. Verify: "A filter does not widen what is seen", and a denied plan.
- [x] 6.4 The time limit and the searches at once. Verify: `filter.duration`, "Too many searches at once",
      and a place that is free again after a failure.
- [x] 6.5 The route and the contract. Verify: `contract:check`, a round trip over the router, and an
      entity called `search` that is still readable.
- [x] 6.6 Remove the version-1 cursor of the entity list, which the default sort still issues. Verify: "A
      cursor from before sorting existed is rejected", and the pages of the default sort.
- [x] 6.7 The span, the metric value and the counter of refusals. Verify: `otel-smoke-check`.

### 7. Shared guarantees

- [x] 7.1 Tenant isolation. Verify: "An entity of another tenant" for each kind of rule, through the
      service and with row-level security alone.
- [x] 7.2 Actor parity. Verify: the parity matrix has the operation.
- [x] 7.3 HTTP. Verify: no session, a missing CSRF header, a body over the limit, and the rate limit.
- [x] 7.4 _(setup)_ Measure the real queries with 100,000 entities. Verify: a page in under one second
      for each property operator, and under the timeout for 15 hops; the numbers are in the design.

### 8. Views with a filter

- [x] 8.1 `filter` in the config of a view. Verify: "A filter that is not valid" and "The blueprint
      changes later".
- [x] 8.2 The contract. Verify: `contract:check`, and a view without a filter is unchanged.

### 9. The app (D7)

- [x] 9.1 The filter after the `#`: read, written, limited, and kept through sign-in. Verify: "A malformed
      filter in the URL" and unit tests.
- [x] 9.2 The table calls the search with a filter and the list without one. Verify: component tests, the
      first page after a change included.
- [x] 9.3 The editor: property, operator and value by type. Verify: "Filter by an enum" and one test per
      control, with the keyboard.
- [x] 9.4 Relations, "Me" and "My teams". Verify: they appear only where they apply.
- [x] 9.5 Advanced conditions. Verify: "An advanced condition".
- [x] 9.6 The states: no match, no longer valid, too slow. Verify: "A property that no longer exists".
- [x] 9.7 The filter in views and among the unsaved changes. Verify: save, discard, reopen, and switch
      view.
- [x] 9.8 Both languages, both themes and the accessibility check. Verify: the existing checks cover the
      new parts.

### 10. Close

- [x] 10.1 End-to-end tests: filter, share the link with a user of another team, and save a view.
      Verify: `pnpm e2e`.
- [x] 10.2 _(setup)_ Documentation: an ADR for the language, `docs/catalog/search-and-query.md` with the
      points Port does not state, `attack-surfaces.md`, the parity matrix and the DAST seed. Verify:
      markdownlint, and the documentation tests.
- [x] 10.3 _(setup)_ `pnpm ci:local`, the `observability-auditor`, Mode A again and
      `/security-review`. Verify: the results are in the pull request's description.
- [x] 10.4 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
