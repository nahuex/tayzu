# ADR-0042: Rust only where a measurement asks for it

- **Status**: Accepted
- **Date**: 2026-12-26
- **Change**: none. It guides `056-integration-and-expression-throughput`
  (decision D22 of [`openspec/project.md`](../../openspec/project.md))

## Context

The question was whether parts of the core or of the integrations should be in Rust, to make
the platform faster. These were measured on 2026-12-26, with made-up data, few repetitions and
a shared machine, so they say the order of magnitude and no more:

| What                                              | Time                                              |
| ------------------------------------------------- | ------------------------------------------------- |
| A sync that creates 1,000 repositories            | 13.0 s, 67 % waiting for PostgreSQL, Cerbos or jq |
| The same sync when nothing changed                | 14.7 s, 71 % waiting                              |
| Of those, the code of Tayzu                       | About 0.5 s                                       |
| jq for 1,000 objects, one call for each, as today | About 1,600 ms                                    |
| The same jq, in groups of 50                      | About 180 ms                                      |
| jq in C, outside of Node                          | About 55 ms                                       |
| jaq, a jq in Rust                                 | About 35 ms                                       |

Rust would make our half a second shorter. It would not shorten the wait. Grouping the calls
to jq gives most of what another jq would give, with no new language.

## Decision

1. **The platform stays in TypeScript.** First, less waiting: batches, skipping early what did
   not change, and jq in groups. That is `056`.
2. **Rust is used for a part only when all of this is true:**
   - A measurement that can be repeated shows that the CPU is the limit of that part.
   - The same work was already grouped or avoided in TypeScript, and it is not enough.
   - The part has a small border: data in, data out, with no tenant context, database or
     authorization inside.
3. **It needs an ADR of its own**, with the measurement before and after.

## Alternatives considered

- **To write the core or the integrations in Rust now.** Rejected: a second language, its
  build and its supply chain, for a gain that the measurements do not show.
- **To replace the jq of WebAssembly with jaq now.** Rejected for now: it is not the same jq,
  so a mapping could give another result. It is the first candidate if `056` is not enough.
- **Never Rust.** Rejected: a part with much CPU may come.

## Consequences

- `056` leaves a fixed measurement in CI. Without it, nobody can ask for rule 2.
- The self-hosted agent (`041`) and the CLI (`033`) are not part of this rule. They run on the
  machines of a customer, and ADR-0003 chose Go for them.
