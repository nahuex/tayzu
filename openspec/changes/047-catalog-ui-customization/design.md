# Design: 047-catalog-ui-customization

## Context

- `catalog_blueprint.icon` and `catalog_entity.icon` exist since `001` (free text, at most 64
  characters). The app never draws them.
- The blueprint's `schema` is `jsonb`, which reorders keys (`003` Q82), so the authored order is lost
  when it is stored, not when it is read. Relations are rows of `catalog_relation_definition`.
- The table builds its columns in `apps/web/src/catalog/columns.ts` with stable ids: `identifier`,
  `title`, `property:<key>`, `relation:<key>` and `updatedAt`.
- Every tenant table has forced row-level security (`0007`), explicit grants to `tayzu_app` (`0006`)
  and purge policies for `tayzu_purge` (`0013`). The purge job names each table.
- `catalog_change_event` accepts only the kinds `blueprint` and `entity`, and always needs a
  blueprint identifier.
- The Moderator grant covers entity-level actions only (`auth-and-rbac`).
- A person can be disabled and enabled, and no operation deletes one; the purge deletes the users
  left with no organization. A service account can be deleted, and rotating its key changes its actor id.
  `userSync.deleteUser` only undoes a failed
  invitation acceptance.
- The router strips the default sort, order and page size from the URL (`003` Q68), so today a URL
  cannot tell "nothing chosen" from "the default chosen".
- There is no screen to create or edit a blueprint.
- **References** (`openspec/project.md` section 22): row `003-catalog-ui`. Applied: the UI stays a
  thin layer over the API. Not applied: deployment dashboards and rollout views belong to `020`.
- **Port**: `ui-parity-matrix.md` rows 1.2, 1.3, 22.3, 23.1, 23.2 and 28.1. Their "observed" column is
  empty, so details not in the public documentation are Tayzu's own choice.

## Goals / Non-Goals

**Goals:**

- A readable default table and entity page for each blueprint, set once and seen by everyone.
- Personal and shared table views, with a URL that can be sent to a colleague.
- Icons, colors and an organization name and banner, with no uploaded file and no new dependency.

**Non-Goals:**

- Images, filters, widgets, extra tabs or pages, folders, page permissions, blueprint editing.
- Any change to who may read an entity or a property. Hiding is presentation, not access control.

## Decisions

### D1. The authored order

`catalog_blueprint` gains a nullable `display_order jsonb`:
`{ "schema": [...], "statusSchema": [...], "relations": [...] }`, written by every create and update
from the key order of the parsed input. Reads rebuild the three objects in that order, so the contract
does not change. A key the order does not know comes last; a row with no order behaves as today (`jsonb` order for properties, identifier order for relations).
The snapshots of change events keep the `jsonb` order.
The parser already refuses keys that look like integers, which JavaScript would move to the front.

_Alternatives_: a `position` keyword on each property (rejected: every author would have to number
them); a `json` column (rejected: it needs a rewrite of the table and of every query on it).

### D2. Icons

A fixed list of about 150 names, chosen from `lucide-react`, lives in the web app as a static map, in
its own chunk. The API keeps accepting any name within the length limit, because existing rows and
integrations hold free text; the app draws a default icon for a name it does not have. The list is in
the documentation. A property definition accepts `icon` too.

_Alternative_: the server refuses unknown names (rejected: it would break stored data and tie an API
version to an icon set).

### D3. Enum colors

`enumColors` is a property keyword: an object from an enum value, written as a string, to one of ten
names: `blue`, `teal`, `green`, `yellow`, `orange`, `red`, `pink`, `purple`, `brown`, `gray`. It lives
inside the stored schema, so it needs no storage. The JSON Schema compiler never sees it, nor `icon`.
Each name is a pair of tokens per theme, checked for contrast by a test. The text is always shown,
so color is never the only signal.

### D4. Page layouts

`catalog_blueprint_layout`: `tenant_id`, `blueprint_id` (together the primary key, with a composite
foreign key that cascades), `layout jsonb`, `version`, and who changed it and when. The document:

```json
{
  "table": {
    "columns": [{ "id": "property:tier", "hidden": false }],
    "sort": { "field": "title", "order": "asc" }
  },
  "details": {
    "properties": [{ "id": "property:tier", "hidden": false }],
    "hideEmpty": true
  }
}
```

- Operations: `layouts.get`, `layouts.set` (with the expected version, absent for the first one) and
  `layouts.reset`. `get` also says whether the caller may change it, so the UI hides the control;
  the server decides again on the write.
- Unknown ids are refused on write. On read, ids the blueprint no longer has are left out and new ones
  go last, shown. A blueprint update therefore never fails or rewrites a layout.
- Column ids are `identifier`, `title`, `property:<name>`, `relation:<identifier>` and `updatedAt`.
  Details ids are `property:<name>` and `status:<name>`. A status property is not a column, as in
  `003`. The sort fields are `identifier`, `title` and `updatedAt`. **Orchestrator choice, open to
  Checkpoint 2.**
- `identifier` cannot be hidden, because it is the link to the entity.
- `details` covers the spec and the status properties, whose keys are unique across both; each region
  keeps its own.
- Whether the caller may change the layout is asked with a check that records no denial, like
  `redactUnreadable`. An enforced check would log `catalog.security.authz_denied` for every member who
  opens a table and fire its alert.
- Two first writes at the same time: the unique violation becomes `CATALOG_VERSION_CONFLICT`. The same
  holds for the appearance.
- Limits: 256 columns and 64 KiB, with unsafe keys refused, through `parseSafeInput` and
  `validateInput`: inside the span, before authorization and the database.

### D5. Saved views

`catalog_saved_view`: `id`, `tenant_id`, `blueprint_id` (cascades), `owner_type` and `owner_id` (both
null for a shared view), `name`, `config jsonb`, `version`, and who changed it and when. `config` is
the `table` part of D4 plus `pageSize`, with a `formatVersion`, so `005` can add filters.

- Operations: `views.list` (the caller's own and the shared ones of a blueprint), `get`, `create`,
  `update`, `delete`. The visibility cannot be changed by `update`: sharing creates a copy, so a
  personal name or view never becomes public by accident.
- The owner is the actor of the trusted context, never an input.
- **Isolation between users is in the query and in the policy.** The query filters by tenant and by
  "shared or mine", so another person's view is `CATALOG_NOT_FOUND` for everyone, administrators
  included. Cerbos repeats the rule. The pipeline's loader filters by tenant and by
  "shared or mine", comparing both `owner_type` and `owner_id` in SQL, and **throws
  `CATALOG_NOT_FOUND` itself** when there is no row; the check under the lock does the same. Returning
  nothing, as the entity loaders do, would answer `AUTH_FORBIDDEN` and reveal which views exist.
- The blueprint, the visibility and the owner sent to Cerbos come from the stored row, never from the
  input, so a moderator of one blueprint cannot name it to change a view of another.
- A view id is a UUID, checked in `validateInput`.
- A name is unique for its owner and blueprint (`NULLS NOT DISTINCT`, for the shared ones), and has 1
  to 80 characters. A duplicate is `CATALOG_ALREADY_EXISTS`. A check keeps both owner columns null or
  both set.
- `config` has the size, column and unsafe-key limits of D4, checked at the same point.
- Limits: 50 personal views per owner and blueprint, 50 shared ones per blueprint, counted under
  an advisory transaction lock so that two requests cannot pass together. A lock on the blueprint row
  would block entity writes.
- A disabled user's personal views are kept, because enabling the user gives everything back. They go
  with the organization's purge. A future change that deletes a person must also delete them (T4).
- A machine's personal views belong to its API key. They are out of reach after a rotation, and stay
  until the purge (T4).

### D6. The organization's appearance

`catalog_organization_appearance`: `tenant_id` (primary key), `display_name` (1 to 64 characters),
`icon`, `banner jsonb` (`text` as a localized text of at most 280 characters, `level` of `info`,
`warning` or `critical`, optional `endsAt`), `version`, and who changed it and when. Operations:
`appearance.get` and `appearance.set`.

- Input is limited to 8 KiB, with unsafe keys refused, checked at the same point as in D4.
- The header shows "Tayzu" next to the display name, never instead of it, and the sign-in page never
  shows either: before sign-in the tenant is not known.
- The banner is React text in a live region. It has no link, so it cannot carry a phishing address
  that a person can click (SEC11). `info` and `warning` can be dismissed for the session, by version.
- Every banner starts with a fixed, translated label, "Message from your organization", so it never
  reads as a message from Tayzu. **Orchestrator choice after the SSA pre-assessment, open to
  Checkpoint 2.**
- Names, the banner and the icons of the appearance and of a property refuse characters that hide or turn text: the bidirectional
  embeddings, overrides and isolates (U+202A to U+202E, U+2066 to U+2069) and the invisible U+200B,
  U+2060 and U+FEFF. A name or a banner needs one visible character. The zero-width joiners stay,
  because emoji and some scripts need them.
- A `critical` banner stays.
- A dismissal survives a reload and ends at sign-out, so a banner of another organization with the
  same version is never hidden by it. **Orchestrator choice, open to Checkpoint 2.**

### D7. Authorization

| Resource | Read | Write |
| --- | --- | --- |
| `blueprint_layout` | `admin`, `member` | `admin`; a moderator of the blueprint (Q9) |
| `saved_view`, shared | `admin`, `member` | `admin`; a moderator of the blueprint (Q9) |
| `saved_view`, personal | its owner | its owner |
| `organization_appearance` | `admin`, `member` | `admin` |

Each policy denies another tenant first, like the existing ones. The usual `'*'` rule for `admin` and
for the moderator is limited to shared views in `saved_view`.

- **Role policies.** `role_policies/admin.yaml` and `member.yaml` are ceilings that name each resource,
  so both change. The `member` one allows the writes of `blueprint_layout` and `saved_view`, because a
  moderator is a member, and only `view` of `organization_appearance`.
- **Closed lists.** `@tayzu/authz` gains the three resource kinds and the attribute keys `visibility`
  and `viewOwnerId`. The principal has no actor type in Cerbos, so the owner's type is compared in SQL. The guard that keeps raw caller text out of the Cerbos decision
  log covers each new kind: a blueprint identifier for a layout, a UUID for a view, a literal for the
  appearance.
- **Reserved blueprints** (`_user`, `_team`): the same rule as any other blueprint (Q12). The
  reserved-blueprint guard protects their definition and does not apply here.

None needs step-up: nothing here
gives access or destroys catalog data. The policies and the matrix stop at Checkpoint 3.

### D8. The app

- **One pure function** resolves view, layout and blueprint into the list of columns. The table and
  the column menu use it, and it is where stale ids are handled in the browser.
- **Precedence**: the URL's sort and page size, then the view, then the layout, then the defaults of
  `003`. The URL gains `view=<id>`; the paging cursor resets when it changes. An absent sort, order or
  page size now means "from the view or the layout", and one the user chose stays in the URL even when
  it equals a default. This amends `003` Q68 for this page; existing links keep their meaning while
  the blueprint has no layout. A URL with a sort and no order means ascending, because the
  order of a view or a layout belongs to its own sort. **Orchestrator choice, open to Checkpoint 2.**
- **Column menu**: checkboxes and "move up" and "move down" buttons, with an announcement. No
  drag-and-drop, which would need a dependency and a keyboard alternative anyway.
- Changes in the menu stay in memory until they are saved, as a view or, for who may, as the layout.
- **Unsaved changes** keep the document and the version they started from, so a save after someone
  else's gets the version conflict and never overwrites their work. With a view active, the layout's
  save and reset are not offered. "Share a copy" saves what is shown under a name the user can edit.
  **Orchestrator choice, open to Checkpoint 2.**
- **Entity page**: "Show all properties" is one toggle for the spec and the status. Empty means
  absent, `null` or an empty list; `false` and `0` are values. **Orchestrator choice, open to
  Checkpoint 2.**
- **Narrow screens**: below the `md` breakpoint the sidebar is above the content, so that the table
  and its panel fit. **Orchestrator choice, open to Checkpoint 2.**
- **Pages**: `/settings/appearance` for administrators. The layout is edited on the table and on the
  entity page themselves.
- Hidden columns are still in the API's answer. This is stated in the documentation, so nobody uses
  a layout to protect a value.

### D9. History

Layouts, views and the appearance do not write to `catalog_change_event`: it records catalog data,
needs a blueprint, and its consumers (`006`, `015`) would react to a change of columns. They emit the
audit log event `catalog.audit.mutation`, kept as long as the others, whose type must grow: today it
always carries a blueprint and a change-event sequence.

- `tayzu.catalog.change_event.seq` is present only for `blueprint` and `entity`.
- `tayzu.catalog.blueprint.identifier` is absent for `appearance`.
- `tayzu.catalog.view.visibility` is present only for `saved_view`, so a change to a shared view can be
  told from one to a personal view.
- A reset of a layout is a `deleted`.
- The resource identifier is the blueprint's for a layout, the UUID for a view and the literal
  `appearance` for the appearance.

A history on screen is Ticket T2.

## Observability contract

All in `packages/catalog/src/telemetry/contract.ts`. Names, texts and icon names never appear.

| Signal | Name | Attributes |
| --- | --- | --- |
| Spans | `catalog.layout.get`, `catalog.layout.set`, `catalog.layout.reset` | `tayzu.catalog.blueprint.identifier` |
| Spans | `catalog.view.list`, `catalog.view.get`, `catalog.view.create`, `catalog.view.update`, `catalog.view.delete` | `tayzu.catalog.blueprint.identifier`; `tayzu.catalog.view.visibility` (`personal` or `shared`) where one view is known |
| Spans | `catalog.appearance.get`, `catalog.appearance.set` | — |
| Metric | `tayzu.catalog.operation.duration` | Existing; `tayzu.catalog.operation` gains the ten values above |
| Metric | `tayzu.catalog.validation.failures` | Existing, unchanged |
| Log event | `catalog.audit.mutation` | Existing; the resource kind gains `layout`, `saved_view` and `appearance`, with the attributes of D9 |

No browser telemetry (`003`).

## Security considerations (SSA SEC01-SEC16 mapping)

| Section | Applies | How |
| --- | --- | --- |
| SEC01 Diagram | No | No new component, actor or interaction |
| SEC02 Attack surfaces | Yes | Ten new authenticated operations; `attack-surfaces.md` updated |
| SEC03 Access control | Yes | D7; personal views isolated between users; tenant isolation tests for each table |
| SEC04, SEC05 | N/A | Unchanged |
| SEC06 Misuse | Yes | Limits before any work, view count under a lock, the shared rate limit |
| SEC07 Dependencies | N/A | None added |
| SEC08 File upload | N/A here | No upload; `051` (Q8) |
| SEC09, SEC10 Secrets | N/A | None |
| SEC11 Phishing | Yes | The banner is plain text with no link; "Tayzu" always stays in the header; nothing before sign-in |
| SEC12 Testing | Yes | Isolation, parity and policy tests; DAST reaches the new routes with a seeded layout, view and appearance |
| SEC13, SEC15 | No | No infrastructure or pipeline change |
| SEC14 Permissions | Yes | `tayzu_app` gets only what its operations use (no `DELETE` on the appearance); `tayzu_purge` gets `SELECT` and `DELETE` with the due-tenant policies on the three tables |
| SEC16 Logging | Yes | Every write emits the audit event; free text never does |

Personal data: a personal view holds a user id and a name the person wrote. It is deleted by
its owner or with the organization; Tayzu does not delete single users yet (T4).

## Risks / Trade-offs

- **[A layout is taken for access control]** → Stated in the app's documentation and in the spec.
  Real property permissions are `014`.
- **[A banner used to mislead]** → Only administrators, plain text, always inside the signed-in app,
  audited.
- **[The bundle grows with the icons]** → A separate chunk with named imports; the existing bundle
  check gets a limit for it.
- **[A forgotten table in the purge]** → `apps/api/src/purge-coverage.int.test.ts` already compares the
  tables that have `tenant_id` with the ones the purge names; this change extends its list.
- **[A rollback orphans the appearance]** → An older purge job does not name the new tables. Layouts
  and views go with their blueprint, the appearance does not, and it is out of reach once the marker
  is `purged`. After a rollback, the purge job stays on the new image or is paused.
- **[Size: 54 tasks]** → Inside the budget because uploads leave (Q8). If it grows past 80,
  the appearance (groups 8 and 13) is the part that can leave.

## Migration Plan

1. `0019_blueprint_display_order.sql`: the nullable column. No rewrite and no backfill.
2. `0020_catalog_customization.sql`: the three tables with checks, foreign keys, forced row-level
   security, grants and purge policies.

Both are additive and have a `down` file, so the image of the previous release runs against the new
database. Each stops at Checkpoint 3, with its SQL shown in chat before it is written to the
repository.

## Tickets (not built in this change)

| Ticket | Reason |
| --- | --- |
| T1: a screen to create and edit blueprints, with icon and color pickers | No roadmap row owns it (parity row 1.1) |
| T2: the history of layouts, shared views and the appearance on screen | Belongs with `015-platform-admin-audit-log` |
| T3: `051-custom-images`: a logo and custom icons | Q8 |
| T5: a deadline for the calls to Cerbos, and the check of `canUpdate` outside the database transaction | An older pattern (`entities.list`) that this change uses more often: a slow Cerbos would hold pool connections |
| T4: delete the personal views of a person who is deleted, and of a machine whose key is rotated, revoked or deleted | No operation deletes a person today; for machines they are only unused rows |

## Resolved decisions

| # | Question | Decision |
| --- | --- | --- |
| Q1 | Scope and order | From decision D13 and `049` Q13: page layouts, saved views, branding, banner, icons, enum colors and the authored order, after Part A of `049`. |
| Q2 | Where the order is stored | One nullable column, no contract change (D1). **Orchestrator choice, approved at Checkpoint 1.** |
| Q3 | Unknown icon names | Accepted by the API, drawn as a default (D2). **Orchestrator choice, approved at Checkpoint 1.** |
| Q4 | Sharing a personal view | It creates a copy (D5). **Orchestrator choice, approved at Checkpoint 1.** |
| Q5 | An administrator and other people's personal views | Not visible to them (D5). **Orchestrator choice, approved at Checkpoint 1.** |
| Q6 | History | The audit log event only (D9). **Orchestrator choice, approved at Checkpoint 1.** |
| Q7 | The Overview tab with widgets | Stays with `020`; the layout covers the Details tab. **Orchestrator choice, approved at Checkpoint 1.** |
| Q8 | OQ1, uploaded images | Not here: `051-custom-images`, a new change for the logo and the custom icons, with its own storage, content checks and security review. **The human, 2026-12-22.** |
| Q9 | OQ2, who changes a layout and the shared views | Administrators, and moderators for the blueprints they moderate. It widens the Moderator grant. **The human, 2026-12-22.** |
| Q10 | OQ3, Checkpoint 1 | Approved with Q2 to Q7. Migrations and policies still stop at Checkpoint 3. **The human, 2026-12-22.** |

| Q11 | Task 1.1, the pre-assessment of 2026-12-22 | Five blocking gaps, closed in D4 to D9: the not-found answer of a view, the role policies, the guard of the Cerbos decision log, the type of the audit event, and the limits of views and of the appearance. Its non-blocking findings are in D1 to D9, the risks and T4. |
| Q12 | OQ4, layouts and shared views of `_user` and `_team` | The same people as for any other blueprint: administrators, and a moderator of that blueprint. A layout is presentation, not the definition, which only the system writes. **The human, 2026-12-22.** |
| Q13 | Checkpoint 3, migrations `0019` and `0020` | Approved as shown in chat, with their `down` files. The SQL is committed as shown; any difference goes back to the human. **The human, 2026-12-22.** |
| Q14 | Checkpoint 3, Cerbos: `blueprint_layout`, `saved_view`, `organization_appearance`, and the `admin` and `member` role policies | Approved separately, as shown in chat. **The human, 2026-12-22.** |
| Q15 | Task 14.3, the pre-assessment of 2026-12-23 (SSA Mode A) | No blocking finding; the five gaps of Q11 are closed in the code. Fixed here: the author of the banner, invisible characters, the visibility in the audit event, the icon of a property, and the DAST seed. T5 is the rest. The telemetry audit passed. `/security-review` found nothing high or medium; its low finding, a save answered after sign-out, is fixed too. |
| Q16 | Checkpoint 2 | The pull request, nahuex/tayzu#80, with the orchestrator choices of D4, D6 and D8. **The human, 2026-12-23.** |

## Open Questions

None. OQ1 to OQ4 were answered in chat on 2026-12-22 (Q8 to Q10, Q12).
