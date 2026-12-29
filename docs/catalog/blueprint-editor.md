# The editor of blueprints

Administrators change what the catalog is made of in the app, without writing JSON. It is change
[`061-blueprint-editor`](../../openspec/changes/archive/2026-12-29-061-blueprint-editor/design.md). The API is the one of
[Catalog core](catalog-core.md): the editor asks for nothing that it did not have.

| Page                              | What it has                                                           |
| --------------------------------- | --------------------------------------------------------------------- |
| `/settings/blueprints`            | Every blueprint, and "New blueprint". From the menu of the person     |
| `/settings/blueprints/$blueprint` | The editor. Also from "Edit blueprint", in the table of its entities  |
| `/new-blueprint`                  | The same editor with nothing in it, and the identifier of the new one |

Anybody else gets the not-found page, and the server refuses the write whatever the page shows. The
blueprints of Tayzu (`_team`) are in the list, and cannot be changed or deleted.

## One draft, two ways to write it

The tabs "Properties", "Relations", "Worked out by Tayzu" and "Status" are forms, and "JSON" is the
definition that they write. They are over the same draft, so a change in one is there in the other. What the forms do
not know, such as a keyword of a schema, is kept, and it is in "JSON". While the JSON cannot be read, the forms wait.

- [Timers, pages, links with a text and Proto](timers-and-pages.md) are types as the others. An
  OpenAPI is written as YAML; one in an `object` or a `url` is for the JSON.
- The order of the list is the order of the columns of the table.
- The identifier of something new comes from its title, and can be changed until it is saved. A saved
  one cannot: another identifier is another property, without the values of the first.
- [What Tayzu works out](computed-properties.md) is chosen from what the related blueprints have.
  Only the expression of a calculation is written.

## Saving

"Save" sends the whole definition with the version that it comes from. Somebody else's change is never
overwritten: the page says that there is another version, and offers to load it.

1. **It asks first** when something that is saved goes away or changes its type or its target. It
   lists what, and the scorecards of the blueprint that use it. It also says when they could not be read.
2. **It asks for a verification**, as every sensitive change does
   ([step-up](auth-and-rbac.md#step-up-in-the-web-app-change-003)). A new blueprint does not.
3. **What the server refuses** goes to its field, and opens it. Entities that would not be valid are
   named with a link, up to the ones that the person can see, and with the count of the rest.

The tab "Permissions" has [who writes its entities](entity-permissions.md), and is saved apart with its own button.

Entities are not migrated. A property that has values cannot be deleted before they are gone.

"Delete" asks for the identifier. A blueprint with entities, or that another one points at or uses, is
not deleted, and the page says which.

## The draft

It is in the memory of the page, and leaving with changes asks. The only exception is the trip to Visma
Connect to be verified, which loads the page again: the draft is kept then in `sessionStorage`, for that tab,
that person and that blueprint, up to 256 KiB and 15 minutes. It is deleted when an
editor opens, and on sign-out, and nothing uses it after that time. See
[the inventory](catalog-ui.md#browser-storage-inventory).
