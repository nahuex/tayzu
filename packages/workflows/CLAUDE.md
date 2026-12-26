# @tayzu/workflows

Workflows: the definition, the engine that runs it, the triggers, the nodes and
the secrets. Global rules are in the root `CLAUDE.md`. The design is
`openspec/changes/archive/2026-12-26-006-workflow-engine-core/design.md` (D1 to D14) and the
behavior is `specs/workflows/spec.md` in the same change. When code and design
disagree, stop and ask.

## Layout

- `src/definition/`: parsing, limits and every check of a definition.
- `src/engine/`: which nodes come next. It has no input or output.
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
- Two database roles: `tayzu_workflows` takes work across tenants, and everything
  else runs as `tayzu_app` inside one tenant.
- Expressions, inputs, outputs, addresses, titles and names of secrets never
  reach the telemetry of this package.
