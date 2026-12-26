# Proposal: 056-integration-and-expression-throughput

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-26 (`design.md` Q1).

## Why

A sync of 1,000 repositories takes about 14 seconds, and it takes the same when nothing changed. About 70 % of that
time is waiting: for each object it asks PostgreSQL and Cerbos twice, and it calls jq once. The syncs of every
organization run one after the other, so a long one holds back the rest. Almost all of the hourly syncs change nothing.

## What Changes

- **What did not change is found by the page.** A sync compares up to 100 entities with the catalog in one read and one
  question to Cerbos. Only what differs is written.
- **What changed is written a few at a time**, not one after the other.
- **jq reads a page in groups** of objects, not one by one. If a group fails, its objects are evaluated one by one in a
  new thread, so a bad object has the same effect as today.
- **jq is loaded ahead**, for the integrations and the workflows: a new instance waits for the next evaluation.
- **A fixed measurement in CI** counts the transactions, the questions to Cerbos and the calls to jq of a sync, and
  fails when they grow.

What a sync writes, deletes and reports does not change.

Not in this change:

- Rust, or another jq (ADR-0042).
- Remembering what GitHub sent, to read less from it (`054`, incremental sync).
- More syncs at once, or more memory for the worker.
- Evaluating the conditions of several triggers together (T1).

## Capabilities

### Modified Capabilities

- `integrations`: a sync that changes nothing does a bounded amount of work, and grouping objects does not change a
  result.
- `catalog-core`: comparing many entities at once follows the rules of reading and writing each one.

## Impact

- **Database**: no migration. **Cerbos**: no policy change.
- **Code**: `@tayzu/expressions`, `@tayzu/catalog` (one internal operation, with no route),
  `@tayzu/integrations`, and the host of its worker in `apps/api`.
- **API, web app, dependencies and infrastructure**: none.
- **References**: the platform-engineering library has no row for this. The measurements are in ADR-0042.
