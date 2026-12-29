# Proposal: 011-catalog-advanced-properties

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-29 (`design.md` Q1).

## Why

Every property of an entity is written by somebody. The number of open incidents of a service, the owner of the system that
it belongs to, or a link made with its name have to be copied by hand or by an integration, and they get old. Port has
properties that nobody writes, and most of its examples of scorecards and dashboards use them.

## What Changes

A blueprint can have three kinds of property that Tayzu works out, with the JSON of Port:

- **Mirror**: a value of an entity that it is related to, some relations away.
- **Calculation**: what a jq expression gives over the entity.
- **Aggregation**: how many related entities there are, or the sum, average, minimum, maximum or median of a property of
  theirs, with a filter.

They are in the table, in the page of an entity, in the filters, and in the rules of a scorecard. Nobody can write them.

Not in this change:

- **The timer and the properties that are a page** (Markdown, Swagger and embedded pages in their own tab, links with a
  text, and Proto): a new change, `060-catalog-timer-and-page-properties` (`design.md` D1). They share no code with
  these three, and showing the pages of others needs its own security review.
- A screen to write blueprints. There is none today: these properties are written through the API, as the others.
- Starting a workflow because one of these values changed (`design.md` D7).

## Capabilities

### Modified Capabilities

- `catalog-core`: the three kinds of property, and who sees their values.
- `catalog-ui-core`: where they are shown.

## Impact

- `packages/catalog`: the definition of a blueprint, the reads, the filter language, and a loop for the calculations.
- `apps/api`: the worker of the workflows runs that loop, because it has jq already.
- `apps/web`: the table, the page of an entity, and the filters.
- **One migration** (`0027`): the definitions in the blueprint, and two tables for the calculations. It has its own
  Checkpoint 3. **No Cerbos policy.**
- No new dependency.
