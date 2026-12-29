# Proposal: 061-blueprint-editor

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-29 (`design.md` Q1).

## Why

Everything in the catalog starts with a blueprint, and today only the API can write one. An administrator who wants one
property more has to send the whole definition by hand. `011` added three kinds of properties that nobody can create
without it.

## What Changes

- **A list of the blueprints** in the settings, for administrators, with "New blueprint".
- **A page for each one**, with its title, its icon, its properties, its relations and the properties that Tayzu works out.
  Each one is added, changed, ordered and deleted with a form, with no JSON.
- **The JSON of the same definition**, in a tab, for who prefers it or copies it from Port.
- **One "Save" for all of it.** What the server refuses is said next to its field: an entity that would not be valid any more,
  or a property that another one uses.
- **What a change does, before it is saved**: what is deleted, and the scorecards that use it.
- **Deleting a blueprint** that has no entities.

Not in this change (`design.md` D7):

- A graph of all the blueprints.
- Trying a calculation before it is saved.
- Blueprints that are ready to use, which are `016`.

## Capabilities

### Modified Capabilities

- `catalog-ui-core`: the list and the editor of the blueprints.

## Impact

- `apps/web`: two pages in a chunk of their own, and links to them from the table and the start page.
- **No migration, no Cerbos policy and no new operation**: the page uses `blueprints.create`, `update`, `get`, `list` and
  `delete`, which only an administrator can write with today.
- No new dependency.
