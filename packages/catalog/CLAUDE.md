# @tayzu/catalog

The tenant-scoped software catalog: blueprints, properties, entities (with
`spec` and `status`) and relations. Global rules are in the root `CLAUDE.md`.
The behavior is specified in
`openspec/specs/catalog-core/spec.md`, and the design
is `design.md` next to it. When code and design disagree, stop and ask.

## Layers (`src/`)

- `domain/`: pure and I/O-free. Types, errors, context, identifiers, the
  meta-schema, entity validation, merge, compatibility and limits. No
  database, network, filesystem or telemetry calls; report through return
  values or callbacks. Most tests live here.
- `persistence/`: Drizzle table definitions (`schema.ts`) and repositories.
- `service/`: the operation pipeline (`pipeline.ts`) and the use cases.
- `api/`: the oRPC contract, the router and the error mapping.
- `telemetry/`: `contract.ts` (every span, metric, attribute and log event
  name) and the instruments.

Imports flow `api` → `service` → `persistence` and `domain`. `domain` never
imports from another layer.

## Operations

- Every service operation is declared with `defineCatalogOperation(options)`
  in `service/pipeline.ts`. There is no second entry point. It takes one
  options object (`DefineCatalogOperationOptions<Input, Output>`) and returns
  `(rawContext, input) => Promise<Output>`:

  ```ts
  const search = defineCatalogOperation<SearchEntitiesInput, SearchEntitiesOutput>({
    name: 'entity.search', // span `catalog.entity.search`
    pool,
    authz,
    authorization: PLAN_AUTHORIZED, // or ({ ctx, input }) => ({ kind, action, resourceId, ... })
    validateInput: (input) => parseSearchQuery(input, limits), // optional, pure
    handler: async ({ ctx, client, input }) => ({ output: { items } }),
  });
  ```

  - Required: `name`, `pool`, `authz`, `handler` and `authorization`, either a
    function returning one `AuthorizationDeclaration` or `PLAN_AUTHORIZED` for
    a list that folds a Cerbos plan into its query.
  - `compose` replaces `handler` in an operation made of other operations: it gets no connection (`053` D2).
  - Optional: `validateInput` (`003` D5, Q53: a pure check of the untrusted
    input that throws a `CatalogError`; it runs inside the operation span,
    after the context is parsed and before authorization and the tenant
    transaction, so a rejected input opens no connection), `loadAttributes`
    and `authorizationWhenMissing` (the entity attributes the check sends),
    `additionalAuthorization` (a second check when the entity exists),
    `statementTimeoutMs` and `takePlace` (`005` D5: a cap on the calls in
    progress, checked after `validateInput` and before any connection).

- `compileFilter` (`005` D6) is only safe on a query that also applies the
  caller's `list` plan to `catalog_entity`.
  - The handler receives `{ ctx, client, input, authorizedAttributes }`, with
    `app.tenant_id` already set on `client`, and returns `{ output, audit? }`.
    `audit`, for a successful mutation, is emitted after commit and never
    returned.

- The `CatalogContext` (`tenantId`, `actor`, optional `actor.onBehalfOf`) is
  host-supplied and never part of a procedure's input schema.
  `contract:check` rejects any `tenantId` or `actor` field in the OpenAPI
  document.
- `actor.type` is data only (attribution and the reserved-identifier rule).
  Only `domain/reserved.ts` and `service/pipeline.ts` may compare it.
- Writes to reserved `_`-prefixed blueprints, and to their entities, are
  reserved to the `system` actor.
- Throw `CatalogError` with a stable `CATALOG_*` code, `issues` (JSON Pointer
  paths) and `details`. Unknown errors become `INTERNAL`, recorded only in
  sanitized form (type, SQLSTATE, constraint, and the stack without its
  message line).
- Cross-tenant access returns `CATALOG_NOT_FOUND`, exactly like a missing
  resource.

## Validation and data

- Blueprint definitions are meta-validated by strict Zod schemas (`.strict()`
  everywhere). No `$ref`, `$id`, `$defs`, `if`/`then`/`else` or nested object
  schemas.
- Entities are validated by Ajv on a schema _derived_ from the validated
  definition. Patterns go through the RE2 adapter (`re2js`, at most 512
  characters). `ajv-formats` runs in `fast` mode behind a 2048-character cap.
  `url` values allow only `http` and `https`.
- Parse untrusted input into null-prototype objects and reject `__proto__`,
  `constructor` and `prototype` at every depth. Check `CatalogLimits` (size,
  then counts) before validation or compilation.
- Relations are stored only as edges (`catalog_entity_relation`, `scope` is
  `spec` or `status`), never inside the `spec` or `status` JSON.
- Timestamps are UTC. Row IDs are UUIDv7 generated in the application.

## Telemetry

- Tracer and meter name: `@tayzu/catalog`. Depend on `@opentelemetry/api` and
  `@opentelemetry/api-logs` only. The SDK appears in tests only, through
  `@tayzu/observability`.
- Use only the names in `telemetry/contract.ts`, which mirrors the design's
  Observability contract. A new signal needs a design update first.
- Metrics carry only the allowed attribute keys. Entity identifiers and actor
  IDs are never metric attributes.

## API

- oRPC procedures with Zod input and output schemas. Tests call them
  in-process through `createRouterClient(router, { context })`. Never mount
  the router on an HTTP server before 002.
- `openapi/catalog.openapi.json` is generated by `pnpm contract:generate` and
  verified by `pnpm contract:check`. Never edit it by hand.

## Tests

- Unit tests (`*.test.ts`) sit next to the code. Integration tests
  (`*.int.test.ts`) cover `persistence`, `service` and `api` against a real
  PostgreSQL 18.
- Name tests after the spec scenarios that `tasks.md` quotes.
- Integration tests use a fresh random `tenantId` per test, and assert
  telemetry through the harness from `@tayzu/observability`.
