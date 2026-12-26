# @tayzu/integrations

Integrations with external sources: the adapters, the jq mapping, the syncs and
their queue. Global rules are in the root `CLAUDE.md`. The design is
`openspec/changes/archive/2026-12-26-004-integrations-sdk-core/design.md` (D1 to D11) and the
behavior is `specs/integrations/spec.md` in the same change. When code and
design disagree, stop and ask.

## Layout

- `src/mapping/`: parsing, limits, and what the results of jq mean. The thread is
  in `@tayzu/expressions`.
- `src/sync/`: the full sync, its reconciliation, and the live events.
- `src/queue/`: runs and events as rows of PostgreSQL. Only this folder knows how
  the queue works.
- `src/adapters/<kind>/`: one folder for each source, with one interface.
- `src/service/`: the operations of the API.

## Boundaries

- This package depends on `@tayzu/catalog`, never the other way, and writes
  entities only through its entity service, with the integration as the actor.
- A page is compared with the catalog first, and only what differs is written, four at
  a time. `sync-cost.int.test.ts` fails when a sync asks more of PostgreSQL or Cerbos.
- An adapter reads its source and never touches the database.
- The API checks a mapping when it is saved, and never runs one over data.
- A mapping, an answer of a source and a webhook are untrusted: limits come before
  any work, and jq runs only through `src/mapping/`.
- The hosts of a source are written in the code. An address never comes from a
  tenant.
- Two database roles: `tayzu_integrations` takes work across tenants, and
  everything else runs as `tayzu_app` inside one tenant.
- Expressions, values, names of repositories or accounts, and installation ids
  never reach the telemetry of this package.
