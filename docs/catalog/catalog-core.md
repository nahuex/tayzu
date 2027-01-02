# Catalog core

The catalog core (`@tayzu/catalog`, OpenSpec change
[`001-catalog-core`](../../openspec/changes/archive/2026-09-28-001-catalog-core/)) is Tayzu's
tenant-scoped software catalog. Tenants define **blueprints**: types with
typed properties and relations. Humans, AI agents and integrations then
create **entities** of those blueprints. Each entity keeps its desired
state (`spec`) separate from its observed state (`status`).

## Concepts

| Concept         | What it is                                                                                                                                                                                                                                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Blueprint       | A tenant-defined type. It has an identifier, a localized `title` and `description` (`en` required, `es` optional), a `schema` for spec properties, an optional `statusSchema`, and relation definitions. Identifiers starting with `_` are reserved for platform blueprints; only the `system` actor may write them. |
| Property        | A typed field in a restricted JSON Schema subset: `string` (formats `date-time`, `url`, `email`, `markdown`, `yaml`, `proto`, `timer`), `number`, `integer`, `boolean`, `array` of primitives, and free-form `object`. See [ADR-0008](../adr/0008-catalog-property-schema-subset.md).                                |
| Entity          | An instance of a blueprint. `spec` holds desired `properties` and `relations`. `status` holds observed `properties` and `relations`, plus `observedGeneration`, `observedAt` and `source`, or is `null`. `generation` increments only when `spec` changes; `version` increments on every change.                     |
| Relation        | A typed, directed link declared on the source blueprint (`many`, `required`), stored as edges with a `spec` or `status` scope. See [ADR-0009](../adr/0009-relations-as-edges.md).                                                                                                                                    |
| Catalog context | `{ tenantId, actor: { type, id, onBehalfOf? } }`. The trusted host always supplies it; it is never part of a request. Actor types are `user`, `agent`, `integration` and `system`, and every type takes the same code path.                                                                                          |
| Change event    | An append-only record of every mutation, with the actor, action, changed fields, a snapshot of the resulting state and the trace ID.                                                                                                                                                                                 |

A blueprint can also have properties that nobody writes: see
[Properties that Tayzu works out](computed-properties.md). A property can also be a date
that starts something, or a page: see [Timers and pages in an entity](timers-and-pages.md).

Schema changes on a blueprint that already has entities are accepted only if
every entity stays valid. See [ADR-0010](../adr/0010-safe-schema-evolution.md).

A blueprint keeps the order in which its properties and relations were written,
and every read returns them in that order. An update that changes only the order
is a new version. The order is for display: it never affects validation. A
blueprint saved before the order was stored returns its properties in the
database's order and its relations by identifier, until its next update.

## API

The API is an oRPC router described by the OpenAPI 3.1 document
[`openapi/catalog.openapi.json`](../../openapi/catalog.openapi.json).
CI checks that document for drift (`pnpm contract:check`). In 001 the API
is called in-process only; it is not served over the network until 002
([ADR-0011](../adr/0011-api-not-exposed-before-auth.md)).

| Procedure              | Route                                                                                          | Risk |
| ---------------------- | ---------------------------------------------------------------------------------------------- | ---- |
| `blueprints.create`    | `POST /v1/blueprints`                                                                          |      |
| `blueprints.list`      | `GET /v1/blueprints?pageSize=&cursor=`                                                         |      |
| `blueprints.get`       | `GET /v1/blueprints/{blueprint}`                                                               |      |
| `blueprints.update`    | `PUT /v1/blueprints/{blueprint}`                                                               | high |
| `blueprints.delete`    | `DELETE /v1/blueprints/{blueprint}`                                                            | high |
| `entities.create`      | `POST /v1/blueprints/{blueprint}/entities`                                                     |      |
| `entities.list`        | `GET /v1/blueprints/{blueprint}/entities?pageSize=&cursor=`                                    |      |
| `entities.query`       | `POST /v1/blueprints/{blueprint}/entities/search`                                              |      |
| `entities.get`         | `GET /v1/blueprints/{blueprint}/entities/{entity}`                                             |      |
| `entities.computed`    | `POST /v1/blueprints/{blueprint}/entities/computed`                                            |      |
| `entities.upsert`      | `PUT /v1/blueprints/{blueprint}/entities/{entity}`                                             |      |
| `entities.delete`      | `DELETE /v1/blueprints/{blueprint}/entities/{entity}?detachReferences=`                        | high |
| `entities.writeStatus` | `PUT /v1/blueprints/{blueprint}/entities/{entity}/status`                                      |      |
| `entities.listRelated` | `GET /v1/blueprints/{blueprint}/entities/{entity}/related?direction=&scope=&pageSize=&cursor=` |      |
| `search.entities`      | `GET /v1/search/entities?q=&limit=`                                                            |      |
| `layouts.get`          | `GET /v1/blueprints/{blueprint}/layout`                                                        |      |
| `layouts.set`          | `PUT /v1/blueprints/{blueprint}/layout`                                                        |      |
| `layouts.reset`        | `DELETE /v1/blueprints/{blueprint}/layout`                                                     |      |
| `views.list`           | `GET /v1/blueprints/{blueprint}/views`                                                         |      |
| `views.create`         | `POST /v1/blueprints/{blueprint}/views`                                                        |      |
| `views.get`            | `GET /v1/views/{view}`                                                                         |      |
| `views.update`         | `PUT /v1/views/{view}`                                                                         |      |
| `views.delete`         | `DELETE /v1/views/{view}`                                                                      |      |
| `appearance.get`       | `GET /v1/appearance`                                                                           |      |
| `appearance.set`       | `PUT /v1/appearance`                                                                           |      |
| `teams.create`         | `POST /v1/teams`                                                                               |      |
| `teams.update`         | `PUT /v1/teams/{team}`                                                                         |      |
| `teams.delete`         | `DELETE /v1/teams/{team}`                                                                      | high |
| `teams.addMember`      | `POST /v1/teams/{team}/members`                                                                | high |
| `teams.removeMember`   | `POST /v1/teams/{team}/members/remove`                                                         | high |

- A field that the address of a request names, such as `{blueprint}`, is refused
  in its body and in its query with `CATALOG_VALIDATION_FAILED`, even with the
  same value.
- The operations on teams are described in [Teams](teams.md).
- A layout, a saved view and the appearance change how the catalog looks, never
  who can read it. Their writes refuse an unknown field with
  `CATALOG_VALIDATION_FAILED`. A write that changes one takes its
  `expectedVersion`.
- A saved view is `personal` or `shared`. Another person's personal view is
  `CATALOG_NOT_FOUND`, also for an administrator. No answer names the owner.
- The `config` of a saved view may have a `filter`, in the language of
  `entities.query`. Every save checks it against the blueprint, and a read
  returns it as stored, even when the blueprint has changed since.
- The name of a saved view, the texts and the icon of the appearance, and the
  `icon` of a property need one visible character. They refuse the characters
  that hide or turn text, U+202A to U+202E, U+2066 to U+2069, U+200B, U+2060 and
  U+FEFF, with `CATALOG_VALIDATION_FAILED`. The joiners U+200C and U+200D are
  accepted.
- Entity identifiers may contain `/`. In a path, they are percent-encoded
  as a single segment.
- Operations marked `high` carry `x-tayzu-risk: high` in the OpenAPI
  document. Authorization (002) and human-in-the-loop for agents (014)
  use that marker.
- List operations use keyset pagination. The `cursor` is opaque, the
  default page size is 50 and the maximum is 500.

### Errors

Errors have the shape `{ code, message, issues?, details? }`. `issues` is a
list of `{ path, message }`, where `path` is a JSON Pointer into the
request.

| Code                          | HTTP | When                                                                                             |
| ----------------------------- | ---- | ------------------------------------------------------------------------------------------------ |
| `CATALOG_CONTEXT_REQUIRED`    | 401  | The host supplied no valid catalog context.                                                      |
| `CATALOG_RESERVED_IDENTIFIER` | 403  | A non-`system` actor writes a reserved `_` blueprint or its entities.                            |
| `CATALOG_NOT_FOUND`           | 404  | The resource does not exist in the caller's tenant. Other tenants' data looks exactly like this. |
| `CATALOG_ALREADY_EXISTS`      | 409  | The identifier already exists in the tenant.                                                     |
| `CATALOG_VERSION_CONFLICT`    | 409  | `expectedVersion` does not match the current version.                                            |
| `CATALOG_SCHEMA_INCOMPATIBLE` | 409  | A blueprint update would make existing entities invalid. The first 10 offenders are listed.      |
| `CATALOG_VALIDATION_FAILED`   | 400  | The input violates the schema, an identifier rule or a text limit.                               |
| `CATALOG_REFERENCE_VIOLATION` | 422  | A relation target is missing, or a delete would break references.                                |
| `CATALOG_LIMIT_EXCEEDED`      | 422  | A size or count limit was exceeded. The limit is named in `details`.                             |
| any other error               | 500  | Returned as a generic `INTERNAL` error, with no SQL, stack or database message.                  |

### Examples

Create a blueprint:

```json
{
  "identifier": "service",
  "title": { "en": "Service", "es": "Servicio" },
  "schema": {
    "properties": {
      "language": { "type": "string", "title": { "en": "Language" } },
      "tier": {
        "type": "string",
        "enum": ["gold", "silver", "bronze"],
        "default": "bronze",
        "title": { "en": "Tier" }
      }
    },
    "required": ["language"]
  },
  "relations": {
    "owner": { "title": { "en": "Owner" }, "target": "team", "required": true }
  }
}
```

Upsert an entity in `merge` mode. Keys not given are kept, and `null`
removes a value:

```json
{
  "mode": "merge",
  "title": "Payments",
  "spec": { "properties": { "tier": "silver" }, "relations": { "owner": "team-a" } },
  "expectedVersion": 2
}
```

The result reports `outcome`: `created`, `updated` or `unchanged`. An
`unchanged` write appends no change event and does not bump `version`.

## Telemetry

The catalog emits OpenTelemetry signals under the instrumentation scope
`@tayzu/catalog`. The library depends on the OTel API only, so the host app
configures the SDK and exporters. The executable mirror of this contract is
`packages/catalog/src/telemetry/contract.ts`. `pnpm otel-smoke-check`
verifies that every signal below is emitted with its attributes, that
metrics carry no undeclared attribute, and that no tenant data reaches
telemetry.

Telemetry never contains property values, the search query text, entity or
blueprint titles and descriptions, validation messages, SQL text or bind values. Internal errors
are recorded with their type, SQLSTATE and constraint name only.

### Spans

Every operation span carries these common attributes: `tayzu.tenant.id`, `tayzu.actor.type`, `tayzu.actor.id`, `tayzu.catalog.operation`. Failed
operations set the span status to `ERROR`, with `error.type` set to the
catalog error code, or to `internal` for unexpected errors.

| Span                                    | Kind      | Required attributes                                                                                                                                                                               | Conditional attributes                                                                                                      |
| --------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `catalog.blueprint.create`              | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | —                                                                                                                           |
| `catalog.blueprint.get`                 | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | —                                                                                                                           |
| `catalog.blueprint.list`                | operation | `tayzu.catalog.page.size`                                                                                                                                                                         | `tayzu.catalog.result.count`                                                                                                |
| `catalog.blueprint.update`              | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | `tayzu.catalog.compatibility.violation.count`                                                                               |
| `catalog.blueprint.delete`              | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | —                                                                                                                           |
| `catalog.entity.create`                 | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.entity.identifier`                                                                                                                           | `tayzu.catalog.relation.target.count`                                                                                       |
| `catalog.entity.upsert`                 | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.entity.identifier`, `tayzu.catalog.upsert.mode`                                                                                              | `tayzu.catalog.mutation`                                                                                                    |
| `catalog.entity.get`                    | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.entity.identifier`                                                                                                                           | —                                                                                                                           |
| `catalog.entity.list`                   | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.page.size`, `tayzu.catalog.sort.field`, `tayzu.catalog.sort.order`                                                                           | `tayzu.catalog.result.count`                                                                                                |
| `catalog.entity.search`                 | operation | `tayzu.catalog.search.query_length`, `tayzu.catalog.page.size`                                                                                                                                    | `tayzu.catalog.result.count`                                                                                                |
| `catalog.entity.computed`               | operation |                                                                                                                                                                                                   | `tayzu.catalog.computed.count`, `tayzu.catalog.computed.outcome`                                                            |
| `catalog.entity.compare`                | operation | `tayzu.catalog.compare.count`                                                                                                                                                                     | `tayzu.catalog.compare.unchanged`                                                                                           |
| `catalog.entity.query`                  | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.page.size`, `tayzu.catalog.sort.field`, `tayzu.catalog.sort.order`, `tayzu.catalog.filter.rule.count`, `tayzu.catalog.filter.relation.count` | `tayzu.catalog.result.count`                                                                                                |
| `catalog.entity.delete`                 | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.entity.identifier`, `tayzu.catalog.detach_references`                                                                                        | `tayzu.catalog.detached.count`                                                                                              |
| `catalog.entity.status.write`           | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.entity.identifier`, `tayzu.catalog.status.source`                                                                                            | `tayzu.catalog.relation.target.count`                                                                                       |
| `catalog.entity.related.list`           | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.entity.identifier`, `tayzu.catalog.related.direction`, `tayzu.catalog.related.scope`                                                         | `tayzu.catalog.result.count`                                                                                                |
| `catalog.scorecard.list`                | operation | —                                                                                                                                                                                                 | `tayzu.catalog.blueprint.identifier`                                                                                        |
| `catalog.scorecard.get`                 | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.scorecard.identifier`                                                                                                                        | —                                                                                                                           |
| `catalog.scorecard.create`              | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.scorecard.identifier`                                                                                                                        | —                                                                                                                           |
| `catalog.scorecard.update`              | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.scorecard.identifier`                                                                                                                        | —                                                                                                                           |
| `catalog.scorecard.delete`              | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.scorecard.identifier`                                                                                                                        | —                                                                                                                           |
| `catalog.scorecard.summary`             | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.scorecard.identifier`                                                                                                                        | `tayzu.catalog.scorecard.rule.count`                                                                                        |
| `catalog.scorecard.ofEntity`            | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | `tayzu.catalog.scorecard.rule.count`                                                                                        |
| `catalog.scorecard.levels`              | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | `tayzu.catalog.scorecard.rule.count`, `tayzu.catalog.result.count`                                                          |
| `catalog.scorecard_group.list`          | operation | —                                                                                                                                                                                                 | —                                                                                                                           |
| `catalog.scorecard_group.get`           | operation | —                                                                                                                                                                                                 | —                                                                                                                           |
| `catalog.scorecard_group.create`        | operation | —                                                                                                                                                                                                 | —                                                                                                                           |
| `catalog.scorecard_group.update`        | operation | —                                                                                                                                                                                                 | —                                                                                                                           |
| `catalog.scorecard_group.delete`        | operation | —                                                                                                                                                                                                 | —                                                                                                                           |
| `catalog.rule_deadline.ofEntity`        | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | —                                                                                                                           |
| `catalog.rule_deadline.list`            | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.scorecard.identifier`                                                                                                                        | —                                                                                                                           |
| `catalog.rule_exception.ask`            | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.scorecard.identifier`                                                                                                                        | —                                                                                                                           |
| `catalog.rule_exception.list`           | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.scorecard.identifier`                                                                                                                        | —                                                                                                                           |
| `catalog.rule_exception.withdraw`       | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.scorecard.identifier`                                                                                                                        | —                                                                                                                           |
| `catalog.rule_exception.approve`        | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.scorecard.identifier`                                                                                                                        | —                                                                                                                           |
| `catalog.rule_exception.reject`         | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.scorecard.identifier`                                                                                                                        | —                                                                                                                           |
| `catalog.rule_exception.revoke`         | operation | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.scorecard.identifier`                                                                                                                        | —                                                                                                                           |
| `catalog.rule_exception.waiting`        | operation | —                                                                                                                                                                                                 | —                                                                                                                           |
| `catalog.blueprint.permissions.get`     | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | `tayzu.catalog.permissions.listed`                                                                                          |
| `catalog.blueprint.permissions.set`     | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | `tayzu.catalog.permissions.listed`                                                                                          |
| `catalog.blueprint.permissions.explain` | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | `tayzu.catalog.permissions.listed`                                                                                          |
| `catalog.audit_log.list`                | operation | —                                                                                                                                                                                                 | `tayzu.catalog.result.count`, `tayzu.catalog.audit_log.filters`                                                             |
| `catalog.audit_log.of_entity`           | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | `tayzu.catalog.result.count`                                                                                                |
| `catalog.layout.get`                    | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | —                                                                                                                           |
| `catalog.layout.set`                    | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | —                                                                                                                           |
| `catalog.layout.reset`                  | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | —                                                                                                                           |
| `catalog.view.list`                     | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | —                                                                                                                           |
| `catalog.view.get`                      | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | `tayzu.catalog.view.visibility`                                                                                             |
| `catalog.view.create`                   | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | `tayzu.catalog.view.visibility`                                                                                             |
| `catalog.view.update`                   | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | `tayzu.catalog.view.visibility`                                                                                             |
| `catalog.view.delete`                   | operation | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | `tayzu.catalog.view.visibility`                                                                                             |
| `catalog.appearance.get`                | operation | —                                                                                                                                                                                                 | —                                                                                                                           |
| `catalog.appearance.set`                | operation | —                                                                                                                                                                                                 | —                                                                                                                           |
| `catalog.team.create`                   | operation | `tayzu.catalog.team.identifier`                                                                                                                                                                   | —                                                                                                                           |
| `catalog.team.update`                   | operation | `tayzu.catalog.team.identifier`                                                                                                                                                                   | —                                                                                                                           |
| `catalog.team.delete`                   | operation | `tayzu.catalog.team.identifier`                                                                                                                                                                   | —                                                                                                                           |
| `catalog.team.member.add`               | operation | `tayzu.catalog.team.identifier`                                                                                                                                                                   | —                                                                                                                           |
| `catalog.team.member.remove`            | operation | `tayzu.catalog.team.identifier`                                                                                                                                                                   | —                                                                                                                           |
| `catalog.schema.compile`                | child     | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.blueprint.version`                                                                                                                           | —                                                                                                                           |
| `catalog.blueprint.compatibility_check` | child     | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.compatibility.entities_checked`                                                                                                              | `tayzu.catalog.compatibility.violation.count`                                                                               |
| `catalog.entity.validate`               | child     | `tayzu.catalog.blueprint.identifier`                                                                                                                                                              | `tayzu.catalog.validation.issue.count`                                                                                      |
| `catalog.relations.resolve`             | child     | `tayzu.catalog.relation.target.count`                                                                                                                                                             | `tayzu.catalog.relation.missing.count`                                                                                      |
| `catalog.rule_result.refresh`           | child     | `tayzu.tenant.id`                                                                                                                                                                                 | `tayzu.catalog.rule_result.entities`, `tayzu.catalog.rule_result.changed`, `tayzu.catalog.rule_result.reason`, `error.type` |
| `catalog.calculations.turn`             | child     | `tayzu.tenant.id`                                                                                                                                                                                 | `tayzu.catalog.calculations.outcome`, `tayzu.catalog.calculations.entities`, `error.type`                                   |
| `catalog.timers.turn`                   | child     | `tayzu.tenant.id`                                                                                                                                                                                 | `tayzu.catalog.timers.count`, `error.type`                                                                                  |
| `catalog.rule_deadlines.refresh`        | child     | `tayzu.tenant.id`                                                                                                                                                                                 | `tayzu.catalog.rule_deadlines.count`, `error.type`                                                                          |
| `catalog.rule_deadlines.turn`           | child     | `tayzu.tenant.id`                                                                                                                                                                                 | `tayzu.catalog.rule_deadlines.count`, `error.type`                                                                          |

`catalog.entity.list` records its sort as `tayzu.catalog.sort.field`
(`identifier`, `title` or `updated_at`) and `tayzu.catalog.sort.order` (`asc` or
`desc`), the default sort included. `catalog.entity.search` records the query
length after trimming and NFC normalization (an integer) as
`tayzu.catalog.search.query_length`, the requested limit (or the default of 20)
as `tayzu.catalog.page.size`, and the number of results as
`tayzu.catalog.result.count`, which is 0 when the authorization plan denies
everything. A rejected search records the first two too. The query text and the
titles of the results never reach any signal.

`catalog.rule_result.refresh` is of the worker of the workflows, and no operation has it: one step
of [the notices of the scorecards](scorecards.md#a-workflow-when-a-rule-breaks). `tayzu.catalog.rule_result.reason` says
why it read those entities: `change`, `time` or `first`. A step that failed has only its code in `error.type`.

`catalog.calculations.turn` is of the worker of the workflows too: one step over the calculations of an organization.
`catalog.timers.turn` is one step of the same worker over the timers of an organization that ended. A `count` of 0 with no error is a step that found them being written, and they wait for the next one.
`catalog.rule_deadlines.refresh` and `.turn` are of that worker too: one step over the [dates of the rules](scorecards.md#a-deadline-for-a-rule),
and one over the notices that came. The reason of an exception, a rule and an entity never reach any signal.
`tayzu.catalog.calculations.outcome` says how it ended: `moved`, `idle`, `lost` when another worker was first, or `late`
when its time was over before the first group of entities was done.

`catalog.entity.computed` reads the values that Tayzu works out (011). It says how many were asked for,
and whether they were ready in time (`ok` or `timeout`), and never of which properties.

`catalog.entity.compare` is of the syncs, and no route has it. It says how many entities
it compared and how many a write would leave as they are, never which ones. An entity
that it calls unchanged has no span of its own.

`catalog.entity.query` records its sort as the list does, and the size of its
filter: the number of rules, groups included, as
`tayzu.catalog.filter.rule.count`, and how many of them follow a relation as
`tayzu.catalog.filter.relation.count`. Both are 0 without a filter, and absent
when the filter could not be read. Property names, values and identifiers of a
filter never reach any signal.

The spans of one saved view record its visibility (`personal` or `shared`) as
`tayzu.catalog.view.visibility` once the view is known, so a view that is not
found has neither it nor the blueprint. The name of a view never reaches any
signal.

The spans of the operations on teams record the team as
`tayzu.catalog.team.identifier`, or `_` when what the caller sent is not an
identifier. The person of a membership is in none of them.

Database spans (`pg.*`) come from `@opentelemetry/instrumentation-pg`, with
`enhancedDatabaseReporting: false`, so bind values are never recorded.

The HTTP server span of the catalog `_user` routes exports the route template as its
path, never the request path, because the `{entity}` segment is an email address. The
templates are `/v1/blueprints/_user/entities/{entity}`,
`/v1/blueprints/_user/entities/{entity}/status`,
`/v1/blueprints/_user/entities/{entity}/related`,
`/v1/blueprints/_user/entities/{entity}/scorecards`,
`/v1/blueprints/_user/entities/{entity}/deadlines`,
`/v1/blueprints/_user/entities/{entity}/exceptions` and
`/v1/blueprints/_user/entities/{entity}/history`. The routes of every other blueprint
keep their paths and identifiers.

### Metrics

Each metric carries only the attributes listed here. Entity identifiers and
actor IDs are never metric attributes. The value of `tayzu.catalog.operation` is
the operation name without the `catalog.` prefix, such as `entity.list`,
`entity.query` or `entity.search`.

`tayzu.catalog.query.refusals` counts the filtered searches, and the counts of a scorecard
(`scorecard.summary`), that were refused to protect the database. `tayzu.catalog.query.refusal.reason` is `duration` (over
its time limit) or `concurrency` (too many at once for the caller or the tenant).

| Metric                                  | Instrument | Unit            | Allowed attributes                                                                                      |
| --------------------------------------- | ---------- | --------------- | ------------------------------------------------------------------------------------------------------- |
| `tayzu.catalog.operation.duration`      | histogram  | `s`             | `tayzu.catalog.operation`, `tayzu.catalog.outcome`, `error.type`, `tayzu.tenant.id`, `tayzu.actor.type` |
| `tayzu.catalog.entity.mutations`        | counter    | `{mutation}`    | `tayzu.tenant.id`, `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.mutation`, `tayzu.actor.type`   |
| `tayzu.catalog.blueprint.mutations`     | counter    | `{mutation}`    | `tayzu.tenant.id`, `tayzu.catalog.mutation`, `tayzu.actor.type`                                         |
| `tayzu.catalog.validation.failures`     | counter    | `{failure}`     | `tayzu.tenant.id`, `tayzu.catalog.operation`, `error.type`                                              |
| `tayzu.catalog.query.refusals`          | counter    | `{query}`       | `tayzu.catalog.query.refusal.reason`                                                                    |
| `tayzu.catalog.rule_result.changes`     | counter    | `{change}`      | `tayzu.catalog.rule_result` (`passed` or `not_passed`)                                                  |
| `tayzu.catalog.rule_result.lag`         | histogram  | `s`             | —                                                                                                       |
| `tayzu.catalog.calculations`            | counter    | `{calculation}` | `tayzu.catalog.calculations.outcome` (`stored`, `failed`, `too_large` or `timeout`)                     |
| `tayzu.catalog.calculations.lag`        | histogram  | `s`             | —                                                                                                       |
| `tayzu.catalog.timers`                  | counter    | `{timer}`       | `tayzu.catalog.timers.outcome` (`ended`, `too_old`)                                                     |
| `tayzu.catalog.timers.lag`              | histogram  | `s`             | —                                                                                                       |
| `tayzu.catalog.rule_deadlines`          | counter    | `{notice}`      | `tayzu.catalog.rule_deadlines.notice` (`reminder` or `due`)                                             |
| `tayzu.catalog.rule_deadlines.lag`      | histogram  | `s`             | —                                                                                                       |
| `tayzu.catalog.rule_exceptions`         | counter    | `{exception}`   | `tayzu.catalog.rule_exceptions.outcome` (`requested`, `approved`, `rejected`, `withdrawn` or `revoked`) |
| `tayzu.catalog.context.rejections`      | counter    | `{rejection}`   | `tayzu.catalog.operation`, `tayzu.catalog.context.reason`                                               |
| `tayzu.catalog.schema.cache.lookups`    | counter    | `{lookup}`      | `tayzu.cache.result`                                                                                    |
| `tayzu.catalog.schema.compile.duration` | histogram  | `s`             | —                                                                                                       |

`tayzu.catalog.rule_result.lag` goes from the change of an entity to the evaluation of its rules.

`tayzu.catalog.calculations` counts values, and `timeout` counts the calculations that did not end for a group of up to 50
entities, whose values are counted as `failed` too. `tayzu.catalog.calculations.lag` goes from the change of an entity
to its evaluation.

An operation on a team runs entity operations inside, as the system. A failure
of one is counted for both, each with its own `tayzu.catalog.operation`.

SLIs, derived from `tayzu.catalog.operation.duration` per operation and
tenant:

- **Availability**: the share of operations whose `tayzu.catalog.outcome` is
  not `server_error`.
- **Latency**: p99 of `tayzu.catalog.operation.duration` for successful
  operations.

### Log events

| Event                                         | Severity | Attributes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalog.audit.mutation`                      | INFO     | `tayzu.tenant.id`, `tayzu.actor.type`, `tayzu.actor.id`, `tayzu.actor.on_behalf_of.type`, `tayzu.actor.on_behalf_of.id`, `tayzu.catalog.mutation`, `tayzu.catalog.resource.kind`, `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.resource.identifier`, `tayzu.catalog.version`, `tayzu.catalog.change_event.seq`, `tayzu.catalog.view.visibility`, and of an exception `tayzu.catalog.rule_exception.state`, `tayzu.catalog.rule_exception.until`, `tayzu.catalog.rule_exception.entity.id`, `tayzu.catalog.rule_exception.scorecard.id`, `tayzu.catalog.rule_exception.asked_by.type` and `tayzu.catalog.rule_exception.asked_by.id`, and of the [permissions of a blueprint](entity-permissions.md) `tayzu.catalog.permissions.changed`, `tayzu.catalog.permissions.added` and `tayzu.catalog.permissions.removed` |
| `catalog.audit.permissions_explained`         | INFO     | `tayzu.tenant.id`, `tayzu.actor.type`, `tayzu.actor.id`, `tayzu.actor.on_behalf_of.type`, `tayzu.actor.on_behalf_of.id`, `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.permissions.person.id` . Which administrator asked what somebody can do: the internal id, never the email                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `catalog.audit.log_read`                      | INFO     | `tayzu.tenant.id`, `tayzu.actor.type`, `tayzu.actor.id`, `tayzu.catalog.audit_log.filters`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `catalog.security.context_rejected`           | WARN     | `tayzu.catalog.operation`, `tayzu.catalog.context.reason`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `catalog.security.reserved_identifier_denied` | WARN     | `tayzu.tenant.id`, `tayzu.actor.type`, `tayzu.actor.id`, `tayzu.catalog.blueprint.identifier`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `catalog.security.team_membership_changed`    | WARN     | `tayzu.tenant.id`, `tayzu.actor.type`, `tayzu.actor.id`, `tayzu.catalog.team.identifier`, `tayzu.catalog.team.change`, `tayzu.catalog.entity.id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `catalog.security.team_deleted`               | WARN     | `tayzu.tenant.id`, `tayzu.actor.type`, `tayzu.actor.id`, `tayzu.catalog.team.identifier`, `tayzu.catalog.team.members_removed`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `catalog.rule_result.first_done`              | INFO     | `tayzu.tenant.id`, `tayzu.catalog.rule_result.entities`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `catalog.rule_result.failed`                  | ERROR    | `tayzu.tenant.id`, `error.type`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `catalog.rule_deadlines.failed`               | ERROR    | `tayzu.tenant.id`, `error.type`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `catalog.calculations_failed`                 | WARN     | `tayzu.tenant.id`, `tayzu.catalog.calculations.count`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `catalog.internal_error`                      | ERROR    | `tayzu.catalog.operation`, `exception.type`, `db.response.status_code`, `tayzu.db.constraint`, `exception.stacktrace`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

Every log record carries the active trace and span IDs. `catalog_change_event`
rows store the same `trace_id`, so an audit entry, its trace and its database
event can be joined. The durable audit record is in the append-only tables
`catalog_change_event` and `audit_event` ([the audit log](audit-log.md));
`catalog.audit.mutation` is a best-effort copy for centralized logging.

`tayzu.catalog.resource.kind` is `blueprint`, `entity`, `layout`, `saved_view`,
`appearance`, `scorecard`, `scorecard_group` or `rule_exception`. Layouts, saved views, the appearance, scorecards and their groups write their
row in `audit_event`, so for them `catalog.audit.mutation`
has no `tayzu.catalog.change_event.seq`. The appearance and a
group belong to no blueprint, so they have no `tayzu.catalog.blueprint.identifier` either. A group has one record more
for each scorecard that it writes or deletes. The
resource identifier is the blueprint's for a layout, the UUID for a saved view
and `appearance` for the appearance. A layout that is reset is a `deleted`.
Only a saved view has `tayzu.catalog.view.visibility` (`personal` or `shared`),
so a change to a view that everyone sees can be told from one to a personal view.

The two events of teams are emitted after the commit, and only when something
changed. Their actor is who asked for the change, while the
`catalog.audit.mutation` of the same change has the `system` actor on behalf of
them. `tayzu.catalog.team.change` is `added` or `removed`,
`tayzu.catalog.entity.id` is the internal id of the person's `_user` entity,
never the email, and `tayzu.catalog.team.members_removed` is a count.

A `_user` identifier is the member's email, so for an entity of the reserved
`_user` blueprint the placeholder `_user_redacted`
(`USER_ENTITY_IDENTIFIER_PLACEHOLDER`) replaces the identifier in
`tayzu.catalog.entity.identifier` on the six entity spans, in
`tayzu.catalog.resource.identifier` of `catalog.audit.mutation`, and in the
`resource.id` of the Cerbos `catalog_entity` checks (so it never reaches
Cerbos's decision log). The attributes stay declared and required; every other
blueprint keeps its identifier, and the `catalog_change_event` row keeps the
real identifier (find it by `tayzu.tenant.id` and
`tayzu.catalog.change_event.seq`). The redaction batch sends each candidate's
position as its `resource.id` for every blueprint.

These signals must never be sampled or dropped by a downstream pipeline:
`catalog.audit.mutation`, `catalog.audit.permissions_explained`, `catalog.audit.log_read`, `catalog.security.context_rejected`, `catalog.security.reserved_identifier_denied`, `catalog.security.team_membership_changed`, `catalog.security.team_deleted`, `tayzu.catalog.context.rejections`, `tayzu.catalog.validation.failures`.

### Example queries (Application Insights, KQL)

With the Azure Monitor OpenTelemetry exporter, operation spans (`INTERNAL`
kind) land in the `dependencies` table, metrics in `customMetrics` and log
records in `traces`. Attributes appear under `customDimensions`.

Error rate per operation over the last hour:

```kusto
customMetrics
| where timestamp > ago(1h) and name == "tayzu.catalog.operation.duration"
| extend operation = tostring(customDimensions["tayzu.catalog.operation"]),
         outcome = tostring(customDimensions["tayzu.catalog.outcome"])
| summarize calls = sum(valueCount),
            serverErrors = sumif(valueCount, outcome == "server_error") by operation
| extend errorRate = todouble(serverErrors) / calls
```

Callers without a valid catalog context (security signal):

```kusto
traces
| where timestamp > ago(24h) and message == "catalog.security.context_rejected"
| summarize count() by tostring(customDimensions["tayzu.catalog.operation"]),
                     tostring(customDimensions["tayzu.catalog.context.reason"])
```

Everything an agent changed in a tenant, with its trace:

```kusto
traces
| where message == "catalog.audit.mutation"
| where customDimensions["tayzu.tenant.id"] == "<tenant>"
    and customDimensions["tayzu.actor.type"] == "agent"
| project timestamp, operation_Id,
          actor = tostring(customDimensions["tayzu.actor.id"]),
          onBehalfOf = tostring(customDimensions["tayzu.actor.on_behalf_of.id"]),
          mutation = tostring(customDimensions["tayzu.catalog.mutation"]),
          resource = tostring(customDimensions["tayzu.catalog.resource.identifier"])
```
