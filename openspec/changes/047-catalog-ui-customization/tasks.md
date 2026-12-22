# Tasks: 047-catalog-ui-customization

**How to execute these tasks.** Every task, except the ones marked _(setup)_, is one
red-green-refactor cycle: the `test-writer` writes only the test named in _Verify_ and shows it fails
for the expected reason; the `implementer` makes it pass without touching the test; then the package's
tests, `pnpm lint` and `pnpm typecheck` are green; the orchestrator ticks the box and commits with
the task number. The `policy-writer` writes the policies.

**Two groups stop at Checkpoint 3**: 4 (migrations) and 5 (Cerbos). Their content is shown in chat
and nothing is written before the human approves it.

Scenario names in quotes refer to `specs/<capability>/spec.md` of this change.

### 1. Pre-assessment

- [x] 1.1 _(setup)_ Run the `vcdm-ssa-validator` in Mode A over these artifacts, with a drift check of
      the design's Context against `master`. Verify: zero open blocking gaps.
- [x] 1.2 _(setup)_ Amend `openspec/project.md`: `051-custom-images` as Q8 decides, and the missing
      blueprint screen (T1). Verify: the amendment is dated and names the decision.

### 2. Icons and colors in the definition (D2, D3)

- [x] 2.1 `icon` on a property definition. Verify: `property-schema.test.ts`, length and type.
- [x] 2.2 `enumColors` on string and number definitions and on array items. Verify: "Colors on an
      enum", "A color for a value that is not in the enum", "An unsafe key in the colors".
- [x] 2.3 Neither keyword reaches the JSON Schema compiler. Verify: `entity-validator.test.ts` and
      "Colors never change what an entity may hold".
- [x] 2.4 The contract and the generated OpenAPI carry both. Verify: `contract:check` and a round trip
      over the router.

### 3. The authored order, domain (D1)

- [x] 3.1 A pure function reads the order from a parsed definition, and another applies a stored order
      to the three objects, with unknown keys last. Verify: unit tests, a missing order included.

### 4. Storage (Checkpoint 3)

- [x] 4.1 _(setup)_ **Checkpoint 3**: show both migrations and their `down` files in chat. Verify: the
      approval is a Resolved decision.
- [ ] 4.2 `0019_blueprint_display_order.sql`. Verify: "The order survives a write and a read", "Only the
      order changes" and "A blueprint without a stored order" against PostgreSQL.
- [ ] 4.3 `0020_catalog_customization.sql`: tables, checks and foreign keys. Verify: a schema test, and
      deleting a blueprint deletes its layout and views.
- [ ] 4.4 Row-level security and grants. Verify: for each table, `tayzu_app` without a tenant sees
      nothing and cannot write another tenant's row.
- [ ] 4.5 The purge. Verify: "Nothing is left after a purge", "Another tenant is untouched", and
      `purge-coverage.int.test.ts` with the three tables.

### 5. Policies (Checkpoint 3)

- [x] 5.1 _(setup)_ **Checkpoint 3**: show the policies and their matrix in chat. Verify: the approval
      is a Resolved decision. Both role policies are part of what is shown.
- [ ] 5.2 `blueprint_layout`, with its lines in both role policies. Verify: `pnpm policy:compile` with the matrix of D7.
- [ ] 5.3 `saved_view`, personal and shared. Verify: the same, with an administrator and a moderator on
      another person's view, and a moderator of another blueprint.
- [ ] 5.4 `organization_appearance`. Verify: the same.

- [ ] 5.5 The resource kinds, the attribute keys and the identifier guard of the three resources (D7).
      Verify: the existing tests of the guard and of the closed key list, extended.
- [ ] 5.6 The audit event for resources with no change event or no blueprint (D9). Verify: the
      pipeline's tests, and `docs/catalog/catalog-core.md` describes it.

### 6. Layout operations (D4)

- [ ] 6.1 The layout document's parser and limits. Verify: unit tests, unsafe keys and unknown ids
      included.
- [ ] 6.2 The pure resolution of a stored layout against a blueprint. Verify: "A property removed from
      the blueprint".
- [ ] 6.3 `layouts.get`. Verify: with and without a layout, and whether the
      caller may change it, which logs no denial.
- [ ] 6.4 `layouts.set`. Verify: "A moderator sets the layout", "A member cannot set the layout", "Two writes from the same version", and two first
      writes at the same time. The layout of `_user` follows the same rule (Q12).
- [ ] 6.5 `layouts.reset`. Verify: the next read has no layout; the audit event is emitted.

### 7. Saved view operations (D5)

- [ ] 7.1 The view's parser: id, name, `config` and `formatVersion`. Verify: unit tests, with unsafe
      keys, the limits of D4 and an id that is not a UUID.
- [ ] 7.2 `views.create`, personal and shared. Verify: "A member cannot share a view", and the owner
      never comes from the input.
- [ ] 7.3 The limits. Verify: "The limit of views", with two requests at the same time.
- [ ] 7.4 `views.list` and `views.get`. Verify: "A list never shows another person's view", and "A
      personal view of another user is not found" with a missing id, another person's and another
      tenant's, as a member, a moderator and an administrator.
- [ ] 7.5 `views.update` and `views.delete`. Verify: versions, the same not-found answer for
      another person's view, "A moderator of another blueprint" and "A disabled user".

### 8. Appearance operations (D6)

- [ ] 8.1 The parser: display name, icon and banner. Verify: unit tests, with unsafe keys and the
      size limit.
- [ ] 8.2 `appearance.get`. Verify: a tenant with none gets an empty one; a member can read it.
- [ ] 8.3 `appearance.set`. Verify: "A member cannot change the appearance", versions and the audit
      event.

### 9. Shared guarantees

- [ ] 9.1 The contract, the router and the HTTP errors of the ten operations. Verify: `contract:check`
      and HTTP tests.
- [ ] 9.2 Isolation and actor parity. Verify: "Another tenant's customization is not found", and the
      parity matrix covers the ten operations.
- [ ] 9.3 Telemetry. Verify: "Free text never reaches telemetry" and `otel-smoke-check`.

### 10. Icons and colors in the app

- [ ] 10.1 The icon map and its component, in its own chunk. Verify: "An unknown icon name", and the
      bundle check's limit.
- [ ] 10.2 Icons in the sidebar, the table, the entity header and the search. Verify: component tests.
- [ ] 10.3 The enum label and its ten colors. Verify: "A colored enum value", and a contrast test of
      every color in both themes.

### 11. Layout in the app (D8)

- [ ] 11.1 The function that resolves view, layout and blueprint into columns. Verify: unit tests of
      the precedence and of stale ids.
- [ ] 11.2 The table follows the layout. Verify: "A layout hides a column".
- [ ] 11.3 The column menu. Verify: "Reorder with the keyboard".
- [ ] 11.4 Saving and resetting the table's layout, for who may. Verify: the control is absent for a
      member; a version conflict is explained.
- [ ] 11.5 The entity page: order, hidden and empty properties, and "show all". Verify: component
      tests.
- [ ] 11.6 Editing the entity page's layout. Verify: component tests, keyboard only.

### 12. Saved views in the app

- [ ] 12.1 `view` in the URL, and an absent sort that differs from a chosen default. Verify: "A link with a view", "A link with someone else's personal view",
      and the cursor resets.
- [ ] 12.2 The view selector. Verify: personal and shared views apart, and the active one announced.
- [ ] 12.3 Save as a new view, update, rename and delete. Verify: component tests, the limit's error
      included.
- [ ] 12.4 Share a copy. Verify: only for who may.

### 13. Appearance in the app

- [ ] 13.1 The display name and icon in the header, next to "Tayzu". Verify: component tests; the
      sign-in page shows neither.
- [ ] 13.2 The banner. Verify: "An administrator publishes a banner", "A banner past its end time", "A
      banner with an address or markup", and dismissal.
- [ ] 13.3 `/settings/appearance`. Verify: the form, both locales and a member's not-found page.

### 14. Close

- [ ] 14.1 End-to-end tests: a layout, a shared view opened by a second user, and a banner, with the
      accessibility check in both themes. Verify: `pnpm e2e`.
- [ ] 14.2 _(setup)_ Documentation: an ADR for the storage of customization, `docs/catalog/` (icon and
      color names, layouts are not access control), `attack-surfaces.md` and the parity matrix.
      Verify: markdownlint, and the documentation tests.
- [ ] 14.3 _(setup)_ `pnpm ci:local`, the `observability-auditor`, Mode A again and
      `/security-review`. Verify: the results are in the pull request's description.
- [ ] 14.4 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
