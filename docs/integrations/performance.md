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

[ADR-0042](../adr/0042-rust-only-where-a-measurement-asks-for-it.md) says why these numbers
are lower with batches and not with another language.
