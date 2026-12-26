# Writing a node

A node does one thing in a run. The engine decides when it executes, saves how it ended
and goes on. The interface is `NodeExecutor`, in
`packages/workflows/src/engine/node-executor.ts`, and the shortest example is
`packages/workflows/src/nodes/condition.ts`.

## What it has

| Part         | What it does                                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `repeatable` | Whether it can execute again when its worker died in the middle. With `false`, it ends with `interrupted`                    |
| `start`      | Does the work. It gives `succeeded` or `failed` with an output, or `waiting` with a `deadline`                               |
| `resume`     | Only when it can wait. The engine calls it when a report arrived or the time ended, perhaps in another worker and days later |

`NodeContext` has the run, the id of this node's run, `evaluate` for its expressions, and
`signal`.

## The rules

- **`repeatable` is `true` only when a second time changes nothing.** `UPSERT_ENTITY` is,
  because the identifier that it makes comes from `nodeRunId`. A request is not.
- **It gives a reason, never a text.** A failure that a person can understand is a
  `NodeFailure` with a code. The text of another system never goes in an error, because an
  error can reach a log. Any other error becomes `internal_error`.
- **`request` is what a person sees of what went out.** Never a path, a header or a body.
- **It evaluates only with `evaluate`**, which has the limits and the clock of the node.
- **A secret is used after the expressions**, and what comes back passes by `maskSecrets`.
- **It writes in the catalog only as the workflow**, with `workflowPrincipal`, and only in a
  blueprint that is written in the definition.
- **A request to an address of a tenant goes only through `send-request.ts`.**
- **It never waits inside `start`.** What takes more than some seconds is `waiting`.
- **It obeys `signal`.** It ends when another worker took the run.

## What else changes

| Where                               | What to add                                                                                                        |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `src/definition/nodes.ts`           | Its options, their checks, and its expressions in `templatesOf`. An expression that is not there is never compiled |
| `src/nodes/`                        | Its executor, and its entry in `NodeExecutors`                                                                     |
| `src/worker/create.ts`              | The executor, with what it needs                                                                                   |
| `apps/web/src/workflows`            | Its name, and the texts of its reasons, in both languages                                                          |
| [Definition](definition.md#nodes)   | Its options                                                                                                        |
| [Operations](operations.md#reasons) | Its reasons                                                                                                        |

If it reaches another system, update the
[system diagram](../architecture/system-diagram.md) and the
[attack surfaces](../security/attack-surfaces.md) in the same change.

## How to test it

- The executor alone, with an engine of the tests: `src/engine/__fixtures__/engine-world.ts`
  has the database, and `src/nodes/__fixtures__/receiver.ts` a receiver.
- That the worker dies between the start and the end.
- That no text of the tenant or of the other system reaches an error, a log or a span.
