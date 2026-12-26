# Proposal: 004-integrations-sdk-core

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-23 (`design.md` Q4 to Q8).

## Why

Everything in the catalog is typed by hand or sent by a script. A catalog that people keep by hand is out
of date in weeks, and the changes that follow (scorecards, workflows, dashboards) need data that is true.
This change brings the first real source, GitHub, and the framework that every later source reuses.

## What Changes

- **A framework for integrations** (`@tayzu/integrations`): an adapter reads a source, a mapping turns each
  object into an entity, and a sync writes it through the same operations and policies as everyone else.
- **Mapping in jq**, with the structure of Port's configuration, so that its examples work here.
- **GitHub, basic**: an organization connects a Tayzu GitHub App. Repositories, pull requests and teams
  arrive in three blueprints with a default mapping that an administrator can change.
- **Two ways to sync**: a full sync every hour and on request, which also removes what no longer exists,
  and live events from GitHub's webhooks, within seconds.
- **An Integrations page** in the settings: connect, state, the last syncs with their problems, the
  mapping, sync now, disconnect.
- **A worker process** that runs the syncs, apart from the API.

Not in this change:

- `054-integrations-github-depth`: files, README and CODEOWNERS, monorepos, issues, workflows, the lock of a
  service by a status check, several GitHub accounts in one integration, incremental sync, relations by
  search, and the flags that create or delete related entities.
- Other sources (`021`, `022`), generic webhooks and custom integrations (`023`).
- Any write to GitHub. The App asks for read permissions only.
- GitHub Enterprise Server.
- Access from GitHub's teams. They arrive as data; who may edit what stays in Tayzu's teams (`053`).

## Capabilities

### New Capabilities

- `integrations`: connecting a source, mapping its objects, and syncing them into the catalog.

### Modified Capabilities

- `auth-and-rbac`: the kind `integration`, and one public route that only GitHub's signature opens.
- `catalog-ui-core`: the settings have an Integrations page.
- `org-deletion-and-data-retention`: the purge covers the new tables, and stored events expire.
- `platform-deployment`: the worker, its database role and its secrets.

## Impact

- **Database**: one migration, with four tables and one role. **Checkpoint 3.**
- **Cerbos**: one new policy, for the kind `integration`. **Checkpoint 3.** The policies of entities do not
  change.
- **Code**: the new package `@tayzu/integrations`, `apps/api` (routes and the worker's entry point) and
  `@tayzu/web`.
- **Dependencies**: `jq-wasm` (ADR-0012) and `yaml`, both without dependencies of their own.
- **Infrastructure**: one more Container App from the same image, without ingress. Nothing is deployed until
  `049` Part B.
- **What the human provides**: the registration of the GitHub App, before real use. Nothing here waits for it:
  the tests use a stub of GitHub.
- **References**: the row `008-integrations-sdk` of the platform-engineering library, for the framework:
  credentials behind a secret store (`SOV` L659-L661) and telemetry built into the adapter template
  (`OBS` L178-L182). Port's pages on mapping, sync and GitHub were read on 2026-12-23.
