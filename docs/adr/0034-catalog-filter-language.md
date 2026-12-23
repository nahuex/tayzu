# ADR-0034: The filter language of the catalog

- **Status**: Accepted
- **Date**: 2026-12-23
- **Change**: [`005-search-and-query`](../../openspec/changes/archive/2026-12-23-005-search-and-query/design.md) (design D1 to D6; Resolved decisions Q1 to Q9)

## Context

People and agents need to ask the catalog for "the critical services of my team that
depend on `payments`". Scorecards, self-service actions, policies and automations need
the same question later, each with its own rules around it.

A filter is input of the caller. It can cost a lot of database time, and it can reveal
data that the caller may not see: a rule on a relation reads an entity that is not in
the result.

## Decision

1. **One language, Port's JSON**, for every feature that selects entities. Roadmap
   decision D8 asks for configurations written for Port to work here. Later changes add
   rule types to it and do not add a second language.
2. **Strict.** An unknown property, relation, operator, preset or key is refused, with
   the path of the rule. Every rule is true or false, never unknown.
3. **A pure module and a compiler.** `packages/catalog/src/domain/filter.ts` parses and
   checks a filter. It imports no package, so the web app uses it too
   (`@tayzu/catalog/filter`). `persistence/filter-sql.ts` turns the checked filter into
   one SQL condition. Every name and value is a bind parameter.
4. **The Cerbos plan applies to every entity a filter reads**, not only to the result.
   A relation counts only when the caller may list the entity that declares it. An entity
   of another tenant is the same as one that does not exist.
5. **"Me" and "my teams" come from the host's context.** A stored or shared filter keeps
   the words, not the person, so each reader gets their own answer.
6. **PostgreSQL answers, within limits.** The filter has a maximum size, depth, number of
   rules and hops. A search has a time limit of three seconds, and a caller and a tenant
   have a maximum number of searches at once.

## Alternatives considered

- **A query string** such as `tier:critical`. Rejected: easier to type, but a second
  syntax to parse, and Port's configurations would need a translation.
- **GraphQL or OData.** Rejected: each needs a parser and a cost model of its own, and
  neither has the paths of relations that Port has.
- **Filtering in the application.** Rejected: it reads the whole blueprint for each page.
- **A search engine beside PostgreSQL.** Rejected for now: a copy of the data needs its
  own tenant isolation and its own plan. `052-full-text-search` looks at text search.
- **A row per property value, or an index per property.** Rejected: a migration, slower
  writes, and the measurements do not ask for it (design D6).

## Consequences

- A filter that matches nothing reads every entity of the blueprint: under one second for
  100,000 entities, except a search inside long texts.
- The compiled condition is safe only in a query that also applies the caller's plan to
  the result.
- The limits on searches at once are per replica, so the real limit grows with the
  replicas.
- Port does not state every rule. What we chose is listed in
  [Search and query](../catalog/search-and-query.md).
