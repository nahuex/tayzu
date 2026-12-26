# @tayzu/expressions

The jq of tenants (ADR-0012), for the mappings of the integrations and the
expressions of the workflows. Global rules are in the root `CLAUDE.md`.

## Layout

- `src/jq-source.ts`: reads the tokens of an expression, to refuse the ones that
  reach outside their input or change what is around them.
- `src/jq-worker.ts`: the thread that runs jq. It imports no other file of the
  repository.
- `src/jq-runner.ts`: one thread, its turns, and its limits. It gives jq the objects
  in groups, and one by one in a new thread when a group ends jq (056 design D3).

## Boundaries

- An expression and its input are untrusted. Nothing runs jq outside the thread.
- Whoever stores an expression calls `readJqSource` first, and refuses it when it
  is not `contained` or uses a forbidden name.
- What jq says about an error has values of the tenant: only a stable code leaves
  the thread.
- This package knows nothing of mappings, workflows or the database, and has no
  telemetry.
