# Proposal: 047-catalog-ui-customization

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-22 (`design.md` Q8 to Q10).

## Why

`003-catalog-ui-core` shows every blueprint the same way: all its columns, in the order PostgreSQL
happens to keep them, with plain enum values and no icon. A blueprint with thirty properties gives
a table nobody can read, and the author's own order is lost. Decision D13 of `openspec/project.md`
moved the customization of these pages, with its storage, to this change. Port, the product Tayzu
copies, offers all of it (inventory sections 1, 22, 23 and 28).

## What Changes

- **Authored order.** A blueprint keeps the order in which its properties and relations were
  written, and the API returns them in it.
- **Icons and enum colors.** The app draws the `icon` a blueprint or an entity already stores, from
  a fixed library, and a property may have one too. An enum value may have a named color.
- **Page layout, one per blueprint.** It sets the table's columns, their order and default sort, and
  the order and visibility of the properties on the entity page. Every entity of the blueprint
  inherits it.
- **Saved views.** Anyone keeps personal table views (columns, sort, page size), and views can be
  shared with the whole organization. The active view is in the URL.
- **Organization appearance.** An administrator sets the organization's display name, an icon from
  the library and an announcement banner in English and Spanish.
- **Column menu.** The table gets show, hide and reorder controls that work with the keyboard.

Not in this change:

- **Uploaded images** (a logo, custom icons): a new change, `051-custom-images` (Q8).
- Filters, group-by and full-text search in a view (`005-search-and-query`), export (`024`), the
  Overview tab with widgets, extra tabs, extra pages and sidebar folders (`020`), page permissions and
  locking (`014`).
- A screen to create or edit blueprints. `003` did not build one and no roadmap row names it. Icons,
  colors and order are therefore set through the API here (Ticket T1).

## Capabilities

### New Capabilities

- `catalog-ui-customization`: page layouts, saved views and the organization's appearance.

### Modified Capabilities

- `catalog-core`: a blueprint keeps its authored order; properties accept `icon` and `enumColors`.
- `catalog-ui-core`: the table and the entity page follow the layout and the view, and draw icons
  and colors.
- `org-deletion-and-data-retention`: the purge deletes the new tables.
- `auth-and-rbac`: the Moderator grant also covers how a moderated blueprint is shown (Q9).

## Impact

- **Database (Checkpoint 3)**: two migrations. One nullable column on `catalog_blueprint`, and three
  tenant tables with forced row-level security, grants and purge policies.
- **Cerbos (Checkpoint 3)**: three resource policies (`blueprint_layout`, `saved_view` and
  `organization_appearance`), and the `admin` and `member` role policies, which name each resource.
- **Code**: `@tayzu/catalog` (domain, persistence, service, API and telemetry), `@tayzu/web`, the
  purge job of `@tayzu/api`, and the OpenAPI contract, with additions only.
- **Dependencies**: none added. Icons come from `lucide-react`, already in the bundle.
- **Infrastructure**: none. The new tables are created by the normal migration of a release.
- **References**: the row `003-catalog-ui` of the platform-engineering library applies. It asks to
  keep the UI a thin layer over the API, so everything stored here has an API operation.
