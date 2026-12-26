# Performance of a sync

`pnpm --filter @tayzu/integrations bench` runs two syncs of 1,000 objects, half of them
repositories and half pull requests that point at them: one that creates everything, and one
where nothing changed. It needs `DATABASE_URL` and Cerbos, as the integration tests do. The
source is in memory, so the time of GitHub is not in it.

The time depends on the machine. The counts do not, and a test in CI fails when they grow
(`packages/integrations/src/sync/sync-cost.int.test.ts`).

## Measurements

On a shared machine with 4 processors, the database and Cerbos on it too, the best of two
runs.

| Code         | Sync            | Time  | Transactions | Questions to Cerbos |
| ------------ | --------------- | ----- | ------------ | ------------------- |
| Before `056` | Creates all     | 7.3 s | 4,012        | 2,000               |
| Before `056` | Nothing changed | 8.3 s | 4,012        | 2,000               |
| `056`        | Creates all     | 2.9 s | 4,022        | 2,000               |
| `056`        | Nothing changed | 0.3 s | 22           | 40                  |

## Why

- **A page is compared before it is written.** One transaction reads up to 100 entities, and
  only what is equal goes to Cerbos, in groups. What is different, or may not be written, goes
  through the same write as before, one entity at a time.
- **Four entities of a page are written at once.** A sync and a batch of events together use 8
  of the 10 connections of the pool. If you change the pool, or `WRITES_AT_ONCE` in
  `packages/integrations/src/sync/write-objects.ts`, keep that margin.
- **jq gets 50 objects in each call**, and its next instance is loaded while nobody waits. A
  group that ends jq is evaluated again, one object at a time, in a new thread and with the
  time that is left.

[ADR-0042](../adr/0042-rust-only-where-a-measurement-asks-for-it.md) says why these numbers
are lower with batches and not with another language.
