# @tayzu/workflows

Workflows: the definition, the engine that runs it, the triggers, the nodes and
the secrets. Global rules are in the root `CLAUDE.md`. The design is
`openspec/changes/archive/2026-12-26-006-workflow-engine-core/design.md` (D1 to D14) and the
behavior is `specs/workflows/spec.md` in the same change. `055` added the approvals, the
workflows that call others and the policies over data. When code and design disagree, stop
and ask.

## Layout

- `src/definition/`: parsing, limits and every check of a definition.
- `src/engine/`: which nodes come next, and `conclusions.ts`: what the end of a run starts.
- `src/nodes/`: one file for each type of node, with one interface.
- `src/triggers/`: events of the catalog and schedules.
- `src/queue/`: runs as rows of PostgreSQL. Only this folder knows how it works.
- `src/secrets/`: locking in the API, opening in the worker.
- `src/service/`: the operations of the API.

## Boundaries

- This package depends on `@tayzu/catalog`, never the other way, and writes
  entities only through its entity service, with the workflow as the actor.
- The API never runs a node, never evaluates an expression over data, and cannot
  open a secret.
- A definition, an input, an answer and a report are untrusted: limits come
  before any work, and jq runs only through `@tayzu/expressions`.
- An outgoing request goes only through `src/nodes/`, which checks its address.
  Its host is written in the definition, never calculated.
- A webhook is sent at most once: its node is saved as started before the request.
- Who caused a run is stored in it and passes to every run that it starts. It never leaves
  the API: it can be a person that an event hides.
- A report, an answer and the end of a called run are stored by one function, with the run
  locked: `persistence/node-reports.ts`. Always lock in this order: the workflows of the
  organization, the run that ended, its caller.
- Two database roles: `tayzu_workflows` takes work across tenants, and everything
  else runs as `tayzu_app` inside one tenant.
- Expressions, inputs, outputs, addresses, titles and names of secrets never
  reach the telemetry of this package.
