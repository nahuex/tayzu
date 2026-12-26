# Writing an adapter

An adapter reads one external service. The mapping, the sync, the deletions, the
queue and the history are the same for all of them. The interface is
`SourceAdapter`, in `packages/integrations/src/adapters/types.ts`, and the example
is `packages/integrations/src/adapters/github`.

## What it has

| Part          | What it does                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------- |
| `kind`        | The name of the service                                                                                 |
| `objectKinds` | What it can read. They are the `kind` of a resource of the mapping                                      |
| `defaults`    | The blueprints and the mapping of a new integration. The blueprint that a relation points at goes first |
| `readAll`     | Gives every object of a kind, page by page                                                              |
| `readOne`     | Reads one object again, after an event. It gives `gone` when the service says that it is not there      |
| `fromEvent`   | Says what a stored event asks for: to read an object, a full sync, another state, or nothing            |

## The rules

- **It never touches the database.** It gives objects, and the sync writes them.
- **`readAll` ends only when everything was read.** Any failure is thrown. A list that
  ends early looks like a smaller source, and the sync deletes what is missing.
- **`gone` is not a failure to read.** Give it only when the service answers that the
  object does not exist. An access that was removed is `source_unauthorized`.
- **It throws `SourceError`, with only a code.** The text of the service never goes in
  an error, because an error can reach a log. The codes are in
  [Operations](operations.md#reasons-of-a-sync).
- **An event gives ids, never data.** Read the object again. An event can be old, or
  come twice.
- **Its hosts are fixed in the code.** An address never comes from the mapping, from an
  event or from an answer. If a service has a host for each customer, that needs a
  design of its own.
- **It has limits.** A time and a size for each answer, a number of pages, and a stop
  before the limit of requests of the service.
- **It never waits long.** Other organizations wait for the same worker. Past a
  minute it throws `source_rate_limited` with `retryAt`, the time when the service
  answers again, and the worker gives the work back to the queue until then.
- **It obeys `signal`.** The worker uses it to stop.
- **It asks only to read**, and for the fewest permissions.

## What else changes

The framework has one service today, and some places name it:

| Where                            | What to add                                                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `packages/db`                    | A migration, because `integration` accepts only the kind `github`. It is a Checkpoint 3                             |
| `adapters/types.ts`              | The objects that an event can name, in `ObjectRef`                                                                  |
| `src/api/contract-definition.ts` | The kind, and the routes to connect. How a person proves that they control the account is different in each service |
| `src/service`                    | How to connect it, and the source in the list                                                                       |
| `apps/api/src`                   | The adapter in `integrations-worker-host.ts`, its variables in `integrations-host.ts`, and a route for its events   |
| `infra`                          | Its secrets, and the switch of the environment                                                                      |
| `apps/web/src/settings`          | The button to connect, and the texts of the kinds and the reasons                                                   |

Update the [system diagram](../architecture/system-diagram.md), the
[attack surfaces](../security/attack-surfaces.md) and the
[cryptographic inventory](../security/crypto-inventory.md) in the same change.

## How to test it

- Write a copy of the service that answers from memory, as
  `packages/integrations/src/__fixtures__/github-stub.ts` does. No test calls the real
  one.
- Test that a page that fails in the middle is thrown and never looks like the end.
- Test the default mapping with real answers of the service, and check each entity with
  the parser of the catalog.
- Test that no text of the service reaches an error, a log or a span.
