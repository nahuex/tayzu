# Proposal: 005-search-and-query

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-23 (`design.md` Q7 and Q8).

## Why

The catalog table shows every entity of a blueprint and can only sort them. Nobody can ask for "the
critical services of my teams", and no later change can either: workflow conditions (`006`), form
datasets (`010`), aggregations (`011`), scorecard rules (`012`), page permissions (`014`) and
dashboards (`020`) all filter entities. Port answers all of them with one filter language, its search
and query DSL. Tayzu has none (parity rows 8.1, 8.2 and the filters of 22.3).

## What Changes

- **One filter language**, with Port's JSON shape and operator names: groups joined by `and` or `or`,
  and rules on properties, dates, the owner team and who created the entity.
- **Relation rules**: entities related to another one, directly or along a path of relations, with a
  depth limit on a relation from a blueprint to itself.
- **"Me" and "my teams"** as values, resolved by the server for whoever asks.
- **A new operation**, `POST /v1/blueprints/{blueprint}/entities/search`, that returns the filtered
  entities with the sort and the paging of the list.
- **A filter editor in the table.** The filter is in the URL and can be kept in a saved view, personal
  or shared.
- **The old cursor goes.** The list no longer accepts the cursor format from before `003`.

Not in this change:

- **Full-text search** over properties, search across blueprints with this language, and the choice of
  indexed blueprints: a new change, `052-full-text-search` (Q7). The search
  box of `003` stays as it is.
- Sorting by a property, group-by, a filter on the Related tab, a default filter for a whole blueprint
  and a JSON editor (T1 to T3 in the design).
- Rules about scorecards (`012`) and the user's own properties in permission policies (`014`).

## Capabilities

### New Capabilities

- `catalog-query`: the filter language, its limits, its meaning and the operation that runs it.

### Modified Capabilities

- `catalog-core`: the list accepts only the current cursor.
- `catalog-ui-core`: the table has a filter.
- `catalog-ui-customization`: a saved view may hold a filter.
- `auth-and-rbac`: the host says which `_user` entity the caller is.

## Impact

- **Database**: no migration. A measurement on 100,000 entities answers in 0.08 to 0.19 seconds without
  a new index (design D6). If the final measurement misses its target, an index is proposed at
  Checkpoint 3.
- **Cerbos**: no policy change. The search uses the existing `list` action.
- **Code**: `@tayzu/catalog` (a parser, a compiler to SQL, one operation), `@tayzu/auth` (one field of
  the context) and `@tayzu/web`. The OpenAPI contract gets one operation and one optional field.
- **Dependencies** and **infrastructure**: none.
- **References**: the platform-engineering library has no row for search (its table predates the
  current roadmap). The row `003-catalog-ui` applies: the UI stays a thin layer over the API.
