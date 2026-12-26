# ADR-0039: The workflow engine is a queue in PostgreSQL

- **Status**: Accepted
- **Date**: 2026-12-26
- **Change**: [`006-workflow-engine-core`](../../openspec/changes/archive/2026-12-26-006-workflow-engine-core/design.md) (design D1 to D5 and D7; Resolved decisions Q2 and Q7)

## Context

A workflow writes in the catalog, sends requests, and can wait days for another system.
It has to survive a restart, and never do twice what cannot be undone, such as a
deployment. A change in the catalog can start it, exactly once.

[ADR-0038](0038-integration-queue-in-postgresql.md) already chose PostgreSQL for the queue
of the integrations.

## Decision

1. **A run is a row**, with a lease of 2 minutes. A worker takes it, saves each node before
   the next one, and gives it back when it stops. A run that waits holds no worker.
2. **A webhook is sent at most once.** Its node is saved as started before the request goes
   out. If the worker dies in between, the node ends with `interrupted` and is not sent
   again. An entity can be written again, because that changes nothing.
3. **An event starts a workflow once.** The worker keeps the number of the last event that
   it read for each organization, and moves it in the same transaction that creates the
   runs. Writing in the catalog costs nothing more.
4. **Versions never change.** A run ends with the version that it started with.
5. **No cycles in a definition**, and a chain of workflows that start one another ends at
   the sixth.
6. **A workflow writes with an identity of its own**, limited to the blueprints that its
   definition names, on behalf of who launched it.
7. **It is another process than the worker of the integrations.** That one has the key that
   reads GitHub for every customer. This one sends requests to addresses that customers
   write.
8. **The definition has the structure of Port.** What is not supported is refused at its
   place.

## Alternatives considered

- **A workflow service (Temporal, Azure Durable Functions).** Rejected: another system
  with its own data to protect, to back up and to purge for each tenant, for graphs of 50
  nodes.
- **To send a webhook again after a failure.** Rejected: nobody knows if the first one
  arrived, and it could deploy twice. `007` lets a person decide it.
- **To start the runs in the transaction that changes the entity.** Rejected: each write in
  the catalog would evaluate the expressions of every workflow.
- **The permissions of who launches it.** Rejected: then self-service can do only what the
  person can already do by hand.
- **One worker for everything.** Rejected: see 7.

## Consequences

- PostgreSQL is the only state. A backup has the runs too.
- An event takes some seconds to start a workflow.
- The parallel paths of a run take turns. They wait at the same time.
- **A member can create through a workflow what they could not create by hand.** The
  administrator decides it when they write it.
- With the worker stopped nothing is lost, except events that wait for more than 24 hours.
- A person has to look at the other system after an `interrupted`.
