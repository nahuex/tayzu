# ADR-0033: Storage of catalog customization

- **Status**: Accepted
- **Date**: 2026-12-23
- **Change**: [`047-catalog-ui-customization`](../../openspec/changes/archive/2026-12-23-047-catalog-ui-customization/design.md) (design D1, D3 to D7; Resolved decisions Q9, Q12, Q13 and Q14)

## Context

`047` lets an organization decide how its catalog looks: the order of the
properties, the columns of a table, the details of an entity page, saved views, and
a name, icon and announcement for the organization. Each of these is a small
document that people write and the web app reads on most pages.

The documents name properties and relations of a blueprint, and a blueprint
changes over time. They belong to one tenant, and a personal view belongs to one
person. None of them may become a way to read, or to hide, catalog data.

## Decision

1. **One table per resource**, in the catalog schema: `catalog_blueprint_layout`,
   `catalog_saved_view` and `catalog_organization_appearance`. Each has
   `tenant_id`, a `version`, and who changed it and when. Each has the forced
   row-level security, the grants and the purge of the other catalog tables
   ([ADR-0014](0014-postgres-roles-and-forced-rls.md),
   [ADR-0019](0019-org-deletion-two-phase-purge.md)).
2. **The content is one `jsonb` document**, parsed and limited by the domain
   before authorization and the database. It is read and written whole, with the
   version that the caller saw.
3. **Ids are checked on write and resolved on read.** A write refuses an id that
   the blueprint does not have. A read leaves out the ids that are gone and puts the
   new ones last, shown. A blueprint update never fails because of a layout and
   never rewrites one.
4. **The authored order** of properties and relations is a nullable column of
   `catalog_blueprint`, because `jsonb` does not keep the order of keys. **Icons
   and enum colors** are keywords of the property, inside the stored schema. The
   JSON Schema compiler never sees them.
5. **Shared or personal** is the owner of the row: a shared view has none. An
   update cannot change it. Sharing creates a copy.
6. **These documents are not access control.** The API still answers with every
   property that the caller may read. A hidden column is hidden only on the
   screen.

## Alternatives considered

- **Entities of a system blueprint**, as `_user` and `_team` are. Rejected: every
  layout would go through the entity rules, search and ownership, and a personal
  view would need an exception in each of them.
- **One table of settings with a kind and a key.** Rejected: no foreign key to
  the blueprint, and one policy for resources with different owners.
- **A row per column.** Rejected: a save would replace many rows, and no query
  needs one column alone.
- **The browser's storage.** Rejected: it does not follow the person to another
  device, and it cannot be shared.

## Consequences

- A view or a layout can hold ids that no longer exist. Every reader resolves
  them first, through one function per side: the server for `layouts.get`, and
  the browser for the page.
- `005-search-and-query` can add filters to a view: its document has a
  `formatVersion`.
- The personal views of a deleted person or of a rotated API key stay until the
  organization is purged (follow-up T4).
- Uploaded images need a store of their own, and are left to `051`.
