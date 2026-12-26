# ADR-0038: The queue of the integrations is in PostgreSQL, with its own worker and role

- **Status**: Accepted
- **Date**: 2026-12-23
- **Change**: [`004-integrations-sdk-core`](../../openspec/changes/archive/2026-12-26-004-integrations-sdk-core/design.md) (design D7, D10 and D11; Resolved decision Q4)

## Context

A full sync takes minutes and an event of GitHub needs an answer in seconds, so
neither can run in a request. `openspec/project.md` planned BullMQ on Redis for
this kind of work. Nothing in Tayzu used Redis yet.

Whoever takes the work also has to look at the queue of every organization. The
role of the API cannot: row-level security shows it one tenant at a time.

## Decision

1. **The runs and the events are rows of PostgreSQL.** A worker takes one with
   `for update skip locked` and a lease of 2 minutes that it renews. When a worker
   dies, its lease ends and the work starts again. A run that dies twice fails.
2. **A row wakes the worker.** It listens with `LISTEN`, and also looks every 15
   seconds, because a notification can be lost.
3. **No tenant fills the queue.** The oldest goes first. An integration has at most
   one run and one batch of events at once.
4. **The worker is another process**, `tayzu-integrations-worker`: the image of the
   API with another command, with its own identity, no ingress and one replica. A
   heavy mapping cannot slow the API. It exists only in an environment with the
   GitHub App.
5. **Two roles, for two moments.** `tayzu_integrations` finds the work of every
   tenant, and reaches the queue and nothing else. The work itself runs as
   `tayzu_app`, inside one tenant. The grants are in
   [ADR-0014](0014-postgres-roles-and-forced-rls.md#addendum-2026-12-23-the-role-of-the-integrations-worker).
6. **The API stores an event and does nothing else with it.** It keeps the type and
   the ids, never the body. The worker reads the object again in GitHub.

## Alternatives considered

- **BullMQ on Azure Cache for Redis.** Rejected for now: one more service with data
  of the tenants to secure, back up and pay, its jobs are not in the transaction of
  the row that they talk about, and nothing here needs its speed.
- **A role that skips row-level security.** Rejected: a mistake in the worker would
  reach the catalog of every tenant.

## Consequences

- No new service. The backup and the network rules of PostgreSQL cover the queue.
- One replica does one full sync at a time. A large organization makes the others
  wait. The age of the queue has an alert, see
  [Operations](../integrations/operations.md#alerts).
- More replicas are safe, because of the leases, and need only a change of
  `infra/modules/containers`.
- The queue is behind one folder, `packages/integrations/src/queue`, so another change
  can replace it.
- `006-workflow-engine-core` decides its own queue, and can use this one.
