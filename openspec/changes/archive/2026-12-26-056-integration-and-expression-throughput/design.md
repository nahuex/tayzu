# Design: 056-integration-and-expression-throughput

## Context

- `writeEntity` (`packages/catalog/src/service/write-entity.ts`) makes `entity.get` and then `entity.upsert` for each
  entity. Each one opens its transactions and asks Cerbos, so an entity that did not change costs two questions and
  four transactions.
- `createObjectWriter` (`packages/integrations/src/sync/write-objects.ts`) writes the entities of a page one after the
  other. A page has up to 100 objects.
- `evaluate` (`packages/expressions/src/jq-worker.ts`) calls jq once for each object, and loads a new instance of the
  module for each request. Loading takes 30 to 60 ms.
- The worker of integrations runs one full sync and one batch of events at once. The pool of the entities has 10
  connections, the default; the leases use another one, of the role `tayzu_integrations`.
- When jq ends or runs out of memory, the whole page fails, and its resource with it.
- `callerMayEach` asks Cerbos for up to 50 resources in one request.
- A mapping cannot use `input`, `halt` or `env`: it is refused when it is saved (`004` D4).

Measured on 2026-12-26 with 1,000 repositories (ADR-0042): 13.0 s when it creates, 14.7 s when nothing changed. jq in
groups of 50 takes 180 ms where one call for each object takes 1,600 ms.

## Goals

- A sync that changes nothing takes less than a quarter of the time of today, and one that creates less than half.
- The result of a sync is the same: what it writes, deletes, reports and records.
- The checks and the policies are the same, for each entity.

## Decisions

### D1. Compare a page before writing

A new internal operation of the catalog, `entity.compare`, takes up to 100 entities as `writeEntity` does, and answers
for each one `unchanged`, with whether the caller is its author, or `unknown`. It is in `@tayzu/catalog/pipeline`, and no
route has it.

- It goes through the same pipeline: context, validation of its input (the limit of 100, unsafe keys) and a span. It
  declares that each entity is checked inside (`compose`), because no single question to Cerbos describes it. A list
  with more than 100 is compared in parts.
- One transaction reads the blueprints, the entities, their relations and what the policies need of them.
- Then it asks Cerbos for `view` and `update` of each entity that is equal, in groups. It holds no connection
  meanwhile.
- `unchanged` needs all of this: the entity exists, both answers are yes, it is not locked, and the merge of the
  entity with what the mapping gave is equal to what is stored, after the same validation as a write.
- **These are always `unknown`**: an entity that is more than once in the list, because the last one wins; one with
  `ownerTeam`, which a write may refuse; and those of the blueprints of the system (`_`).
- **Everything else is `unknown` too**, and goes through `writeEntity` as today. So each refusal, conflict and problem has
  one place that decides it, and a mistake here costs time and not a wrong write.
- Nothing is written, so an entity that changes a moment later is as if the sync had read it a moment earlier.

_Rejected:_ a hash of the last entity of each row. It needs a migration, and it does not see what a person changed in the
catalog, which a sync has to correct. _Rejected:_ writing a page in one transaction. One bad entity would undo the
others, and its locks would last as long as the page.

### D2. Write four at a time

- The entities of a page that are `unknown` are written with up to 4 at once. A sync and a batch of
  events use 8 of the 10 connections at most.
- Two with the same blueprint and identifier are written in their order, never at once.
- **The order of the report does not change**: the results are counted in the order of the page.
- A target that is written at the same time may not exist yet. The entity then waits for the second pass, as today
  with a target of a later page. What waits has the limit of today, 4 MiB; a page writes again, before it goes on, those
  whose targets were in the same page, so that this order does not fill it. An entity that is more than once in the
  page is written again from there on, so the last one still wins.
- The second pass stays one at a time: chains and pairs that point at each other need its order.
- Two writes that point at each other can deadlock in PostgreSQL, which ends one. The service of the integrations
  worker turns on `deadlockIsConflict`, which is off today, so it is a conflict and `writeEntity` tries again.
- When the run has to stop, or a write throws, no new write starts and the ones under way end and are counted. Then the
  first error, in the order of the page, goes on.

### D3. jq in groups

- `evaluate` gives jq an array of up to 50 objects, and the program runs on each one. Its results are a
  list, caught and measured on its own, inside jq.
- **A group that does not answer exactly one result for each object is evaluated again one by one**: when jq ends, when
  it runs out of memory, or when the results do not match. After a crash the thread ends first, and the second attempt
  is in a new one, in the same place of `006` Q13, so two instances never add up. A second crash fails the page, as
  today.
- What a group prints is in memory twice before anybody can count it. So an object whose results have more than 64 KiB is
  evaluated alone, with the limits of today.
- An expression that imitates the labels of jq, `error({__jq: 1})`, can give another result in a group: the position of
  the object in it. It is of its own page, and nobody writes that by accident.
- The time of a page covers both attempts, so an expression that does not end costs the same as today: a page that ran
  out of time is not evaluated again.
- An array of objects of one page is data of one tenant. Two tenants never share an instance.

### D4. An instance loaded ahead

After each answer, the thread loads the next instance. It is still a new one for each request, so nothing passes from one
to another. A thread that keeps too much memory ends, as in `006` Q13, and its spare instance with it.

_Rejected:_ using the same instance again. A mapping could leave something behind for the next one.

### D5. What CI measures

Time depends on the machine, so CI does not fail for it. An integration test runs a sync of 400 objects and counts:

| Sync | Transactions | Questions to Cerbos |
| --- | --- | --- |
| Nothing changed | At most 5 for each 100 entities | 4 for each 100 entities |
| Everything new | At most 6 for each entity | At most 3 for each entity |

What a run does once, whatever its size, is added apart and has its own limit, 20 of each.
The calls to jq are inside its thread, so nothing counts them: the tests of D3 cover the groups.

It also prints the time, for whoever reads the log. `pnpm --filter @tayzu/integrations bench` runs it with 1,000 objects.
The numbers before and after go in `docs/integrations/performance.md`.

### D6. What an attacker could try

- **A mapping that makes every group fail**, so each page is evaluated twice: the limit of time covers both, and jq
  gives a place to one runner of an organization at a time, because the evaluators of a sync and of its events now name
  their tenant.
- **An entity that the integration may not see or write**: `unknown`, and `writeEntity` answers as today. The operation
  tells nobody which of the reasons it was.
- **Names of another organization**: the reads filter by tenant, and it looks like an entity that does not exist.

## Observability contract

| Name | Kind | Attributes |
| --- | --- | --- |
| `catalog.entity.compare` | Span | Those of every operation of the catalog, `tayzu.catalog.compare.count` and `tayzu.catalog.compare.unchanged` (numbers) |

An entity that `entity.compare` calls unchanged has no span of its own any more, and it is not in the metrics of
`entity.get`, `entity.upsert` nor of the decisions of Cerbos. The time of those questions is inside `entity.compare`, in
`operation.duration`, with no `authz.check` span. No metric is added or changes its name. A denial is recorded as today,
by `writeEntity`. A deadlock in the worker of the integrations is now a `CATALOG_VERSION_CONFLICT` that is tried again,
and not an internal error in the log.

## Risks

- An error in the comparison would hide a change. The tests compare it with `writeEntity` over the same cases: for each
  one, `unchanged` only if the write says so too.
- Four writes at once ask more of PostgreSQL in a shorter time. The number is a constant, and `049` Part B measures it.

## Tickets

| Ticket | Why not here |
| --- | --- |
| T1: evaluate the conditions of several triggers together | With D4 each one costs a few milliseconds. Together, one that does not end would take the time of the others |
| T2: a character that PostgreSQL refuses (U+0000) in a property or in a relation ends the sync with an error | It is so since `004`, and it was not seen in what GitHub sends. It should be a problem of that entity |

## Open questions

None.

## Resolved decisions

| ID | Topic | Decision |
| --- | --- | --- |
| Q1 | Checkpoint 1 | The human approved the scope in chat, and asked to go on with the recommended options without a question for each one. **The human, 2026-12-26.** |
| Q2 | Mode A, 2026-12-26: four blocking gaps | Closed here: an entity twice in a page (D1), the declaration of the permissions (D1), the deadlock in the service of the worker (D2), and a crash of jq in a group (D3). |
| Q3 | Two tests of `004` expected one write at a time | They have more than four entities now, and expect that exactly four end and no other one starts (D2). |
| Q4 | Security review, 2026-12-26: two blocking findings | Fixed, with tests: the memory of a group with large results (D3), and an invalid identifier that ended the sync (D1). |
| Q5 | Checkpoint 2 | The human approved in chat opening the pull request and merging it when everything passes. **The human, 2026-12-26.** |
