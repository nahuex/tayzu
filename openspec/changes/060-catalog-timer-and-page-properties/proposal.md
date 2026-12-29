# Proposal: 060-catalog-timer-and-page-properties

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-29 (`design.md` Q2).

## Why

A temporary access, a certificate or an exception has an end, and nothing happens in Tayzu when it comes. And what
explains a service, its runbook, its API or its dashboard, is only a link that takes the reader somewhere else.

## What Changes

- **Timers.** A property with a date that starts a workflow when it comes: to take an access away, or to remind somebody.
- **Pages in a tab of the entity**: Markdown, the description of an API, and a page of another site, such as a dashboard.
- **Links with a text**, and **Proto** as a format of a text.
- **Longer texts**: Markdown and YAML go from 2,048 characters to 100,000. With the limit of today, no page fits.
- **The editor of blueprints** offers all of them, with no JSON.

Not in this change (`design.md` D8):

- Embedded pages that ask for a sign-in of their own (`specAuthentication`).
- "Try it" in the description of an API, and descriptions that are read from an address.

## Capabilities

### Modified Capabilities

- `catalog-core`: the new kinds of properties, and what happens at the end of a timer.
- `workflows`: a trigger for the end of a timer.
- `catalog-ui-core`: the tabs, the links with a text, and which pages of others the browser may show.

## Impact

- **One migration, `0028`** (Checkpoint 3): a table with the timers that have not ended, and one more kind of change.
- **No Cerbos policy**: a timer is written and read as any other property.
- `packages/catalog`, `packages/workflows` and `apps/web`, and the security headers of `apps/api`.
- One optional setting of the installation, `EMBED_HOSTS`. Without it nothing changes in what the browser allows.
- No new dependency.
