# catalog-core Specification

## Purpose
The catalog core is Tayzu's tenant-scoped, schema-driven software catalog.
Tenants define **blueprints** (types with typed **properties** and **relations**),
and humans, AI agents, and integrations create **entities** of those types. Each
entity keeps its desired state (`spec`) separate from its observed state
(`status`). It is the context-assembly layer every later capability builds on.

## Conventions

- Key words: MUST, MUST NOT, SHALL, SHOULD, SHOULD NOT and MAY are to be
  interpreted as described in RFC 2119. Each requirement's normative core is
  stated with MUST or SHALL. SHOULD and MAY clauses inside a requirement qualify
  it. They are recommendations or permitted latitude, and tests MUST NOT assert
  against behavior a MAY clause permits.
- **Catalog context**: every operation runs with a catalog context
  `{ tenantId, actor: { type, id, onBehalfOf? } }`.
  - `tenantId` matches `^[A-Za-z0-9_-]{1,64}$`.
  - `actor.type` is one of `user`, `agent`, `integration`, `system`.
  - `actor.id` is an opaque identifier matching `^[A-Za-z0-9_.:-]{1,128}$`.
    It is never an email or display name.
  - The optional `actor.onBehalfOf` `{ type, id }` follows the same rules and
    names the principal an `agent` or `integration` acts for.
  - The context MUST be supplied only by the trusted host, meaning an
    in-process caller or, from 002, the authentication middleware. No
    procedure input, path, query or body MAY carry `tenantId` or `actor`.
    The `system` actor type MUST NOT be derivable from any external
    credential.
- **Unsafe keys**: the keys `__proto__`, `constructor` and `prototype` are
  rejected with `CATALOG_VALIDATION_FAILED` in every key position of catalog
  input. This includes identifiers, property and relation keys, locale keys,
  and keys nested inside `object`-typed values.
- **Error codes**: operations fail with one of the stable codes
  `CATALOG_CONTEXT_REQUIRED`, `CATALOG_VALIDATION_FAILED`, `CATALOG_NOT_FOUND`,
  `CATALOG_ALREADY_EXISTS`, `CATALOG_VERSION_CONFLICT`,
  `CATALOG_REFERENCE_VIOLATION`, `CATALOG_SCHEMA_INCOMPATIBLE`,
  `CATALOG_RESERVED_IDENTIFIER`, `CATALOG_LIMIT_EXCEEDED`. Validation errors carry
  a list of `{ path, message }` issues, where `path` is a JSON Pointer.
- **Default limits** (configurable per deployment):

  | Limit | Default |
  |---|---|
  | Property and relation identifier | `^[A-Za-z][A-Za-z0-9_-]{0,63}$` |
  | Blueprint identifier | `^_?[A-Za-z][A-Za-z0-9_-]{0,63}$` (a leading `_` marks a reserved system blueprint) |
  | Entity identifier | `^[A-Za-z0-9@_.:/=-]{1,256}$`, with no `.` or `..` path segment and no leading, trailing or repeated `/` |
  | Localized text, per locale | 256 characters (titles), 4096 (descriptions) |
  | Properties per blueprint (spec + status) | 200 |
  | Relation definitions per blueprint | 50 |
  | Targets per `many` relation on one entity | 1000 |
  | Serialized `spec` or `status` of one entity | 256 KiB |
  | `pattern` keyword length | 512 characters |
  | List page size | default 50, max 500 |
| Serialized blueprint definition | 256 KiB |
| `enum` entries per property | 500 |
| Nesting depth of `object` values | 16 |
| Blueprint and entity `icon` | 64 characters |
| String values with a `format` | 2048 characters |
| Status `source` label | property and relation identifier pattern |
| Referrers detached by one delete | 1000 |
| Pagination cursor | 512 characters |

## Requirements

### Requirement: Tenant context is mandatory and fails closed
Every catalog operation MUST require a catalog context that satisfies the
Conventions rules (`tenantId` pattern, allowed actor type, opaque actor ID, and
the same rules for an optional `onBehalfOf`). An operation invoked without a valid
context MUST fail with `CATALOG_CONTEXT_REQUIRED`. It MUST NOT read or write any
data and MUST NOT fall back to a default tenant.

#### Scenario: Operation without tenant context is rejected
- **GIVEN** a catalog containing blueprints for tenant `t1`
- **WHEN** any catalog operation is invoked with no `tenantId`
- **THEN** it fails with `CATALOG_CONTEXT_REQUIRED`
- **AND** no data is read or written

#### Scenario: Unknown actor type is rejected
- **WHEN** an operation is invoked with actor `{ type: "robot", id: "x" }`
- **THEN** it fails with `CATALOG_CONTEXT_REQUIRED`

#### Scenario: Malformed tenant or actor ID is rejected
- **WHEN** an operation is invoked with `tenantId` `x'; --` or with actor ID `alice@example.com`
- **THEN** it fails with `CATALOG_CONTEXT_REQUIRED`

### Requirement: Tenant data isolation
All catalog data MUST be owned by exactly one tenant. An operation MUST only
read, write, or reference data owned by the context's tenant. Data owned by
another tenant MUST be indistinguishable from data that does not exist. Such
operations fail with `CATALOG_NOT_FOUND` (or `CATALOG_REFERENCE_VIOLATION` for
relation targets), never with an authorization-style error that would reveal
that the resource exists. Identifiers MUST be unique per tenant, not globally.

#### Scenario: Same identifiers coexist across tenants
- **GIVEN** tenant `t1` has a blueprint `service`
- **WHEN** tenant `t2` creates a blueprint `service`
- **THEN** the creation succeeds
- **AND** each tenant sees only its own `service` blueprint

#### Scenario: Cross-tenant read looks like not found
- **GIVEN** tenant `t1` has entity `payments` of blueprint `service`
- **WHEN** tenant `t2` gets entity `payments` of blueprint `service`
- **THEN** it fails with `CATALOG_NOT_FOUND`

#### Scenario: Cross-tenant relation target is rejected
- **GIVEN** tenant `t1` has entity `team-a` of blueprint `team`
- **AND** tenant `t2` has blueprint `service` with relation `owner` targeting its own blueprint `team`
- **WHEN** tenant `t2` creates a `service` entity with relation `owner` = `team-a`
- **THEN** it fails with `CATALOG_REFERENCE_VIOLATION`

#### Scenario: Listing never leaks other tenants' data
- **GIVEN** tenants `t1` and `t2` each have 3 entities of blueprint `service`
- **WHEN** tenant `t1` lists entities of `service`
- **THEN** exactly its own 3 entities are returned

### Requirement: Blueprint definition
The system MUST allow a tenant to create a blueprint with the following fields.
- `identifier`: required, matching the blueprint identifier pattern, and
  immutable after creation.
- `title`: a required localized text.
- `description`: an optional localized text.
- `icon`: an optional string of at most 64 characters.
- `schema`: the spec property schema, `{ properties, required }`.
- `statusSchema`: an optional status property schema with the same shape.
- `relations`: relation definitions keyed by relation identifier.

A localized text MUST be an object keyed by supported locale (`en`, `es`) with
`en` required. Unknown locale keys MUST be rejected with
`CATALOG_VALIDATION_FAILED`. Creating a blueprint whose identifier already exists
in the tenant MUST fail with `CATALOG_ALREADY_EXISTS`. A created blueprint MUST
report `version` = 1 and UTC `createdAt`/`updatedAt` timestamps (ISO 8601 with
`Z`), plus `createdBy`/`updatedBy` actors. The system MAY accept additional
supported locales once they are configured, but it MUST NOT make any locale
other than `en` required.

#### Scenario: Create a blueprint with localized title
- **WHEN** tenant `t1` creates blueprint `service` with title `{ "en": "Service", "es": "Servicio" }` and a property `language` of type string
- **THEN** the blueprint is returned with `version` 1, the given title, and `createdBy` equal to the context actor

#### Scenario: Missing English title is rejected
- **WHEN** a blueprint is created with title `{ "es": "Servicio" }`
- **THEN** it fails with `CATALOG_VALIDATION_FAILED` with an issue at path `/title/en`

#### Scenario: Unsupported locale is rejected
- **WHEN** a blueprint is created with title `{ "en": "Service", "xx": "?" }`
- **THEN** it fails with `CATALOG_VALIDATION_FAILED` with an issue at path `/title/xx`

#### Scenario: Duplicate blueprint identifier
- **GIVEN** tenant `t1` has blueprint `service`
- **WHEN** tenant `t1` creates blueprint `service` again
- **THEN** it fails with `CATALOG_ALREADY_EXISTS`

#### Scenario: Invalid identifier
- **WHEN** a blueprint is created with identifier `1service` or `service name`
- **THEN** it fails with `CATALOG_VALIDATION_FAILED` with an issue at path `/identifier`

### Requirement: Reserved system identifiers
Blueprint identifiers starting with `_` are reserved for platform-defined
blueprints, such as the future `_workflow`. Create, update, and delete requests
from any actor other than `system` for a blueprint whose identifier starts with
`_` MUST fail with `CATALOG_RESERVED_IDENTIFIER`. Entity create, upsert, status
write and delete on such a blueprint MUST also fail with
`CATALOG_RESERVED_IDENTIFIER` for non-`system` actors, until the change that
owns that blueprint defines its write path. Reading reserved blueprints
and their entities MUST follow the same rules as any other blueprint.

#### Scenario: Tenant cannot create a reserved blueprint
- **WHEN** an actor of type `user` creates blueprint `_workflow`
- **THEN** it fails with `CATALOG_RESERVED_IDENTIFIER`

#### Scenario: Tenant cannot write entities of a reserved blueprint
- **GIVEN** a `system` actor created blueprint `_workflow` for tenant `t1`
- **WHEN** an actor of type `agent` upserts an entity of `_workflow`
- **THEN** it fails with `CATALOG_RESERVED_IDENTIFIER`

#### Scenario: System actor can create a reserved blueprint
- **WHEN** an actor of type `system` creates blueprint `_workflow` for tenant `t1`
- **THEN** the creation succeeds

### Requirement: Property types
A blueprint property definition MUST be a restricted JSON Schema fragment with a
required `title` (localized text) and one of the following types.
- `string`, optionally with a `format` of `date-time`, `url`, `email`,
  `markdown`, or `yaml`, and the keywords `minLength`, `maxLength`, `pattern`,
  `enum`, `default`.
- `number` or `integer`, with `minimum`, `maximum`, `enum`, `default`.
- `boolean`, with `default`.
- `array`, whose `items` is a string, number, integer, or boolean definition,
  with `minItems`, `maxItems`, `uniqueItems`.
- `object`, a free-form JSON object. Its keys and values are not validated
  beyond the size limit.

Values of format `url` MUST be absolute URLs with the `http` or `https`
scheme. Definitions using any other type, format, or keyword MUST be rejected with
`CATALOG_VALIDATION_FAILED`. This explicitly includes `$ref`, `$id`, `$defs`,
`if`/`then`/`else`, and nested object schemas. A `pattern` MUST be validated at
definition time as a linear-time (RE2-compatible) regular expression of at most
512 characters. Patterns using backreferences or lookaround MUST be rejected. A
`default` MUST itself be valid against its property definition. Every name in
`required` MUST be a declared property. Property identifiers MUST be unique
across `schema` and `statusSchema` of the same blueprint.

#### Scenario: Unsafe keys are rejected
- **WHEN** a blueprint title uses locale key `__proto__`, or an entity is written with `spec.properties` containing `constructor`, or an `object` value contains a nested `__proto__` key
- **THEN** each write fails with `CATALOG_VALIDATION_FAILED`

#### Scenario: Supported property types are accepted
- **WHEN** a blueprint declares properties of type string (format `url`), integer (minimum 0), boolean, array of strings, and object
- **THEN** the blueprint is created

#### Scenario: Remote reference is rejected
- **WHEN** a property definition contains `"$ref": "https://example.com/schema.json"`
- **THEN** the blueprint is rejected with `CATALOG_VALIDATION_FAILED`
- **AND** no network request is made

#### Scenario: Catastrophic-backtracking pattern is rejected
- **WHEN** a string property declares `"pattern": "(a+)+\\1"`
- **THEN** the blueprint is rejected with `CATALOG_VALIDATION_FAILED` with an issue at that property's `/pattern`

#### Scenario: Non-HTTP URL value is rejected
- **GIVEN** property `docs` of type string with format `url`
- **WHEN** an entity is written with `docs` = `"javascript:alert(1)"`
- **THEN** it fails with `CATALOG_VALIDATION_FAILED` with an issue at `/spec/properties/docs`

#### Scenario: Invalid default is rejected
- **WHEN** an integer property declares `"minimum": 1, "default": 0`
- **THEN** the blueprint is rejected with `CATALOG_VALIDATION_FAILED`

#### Scenario: Required names an undeclared property
- **WHEN** a blueprint declares `required: ["owner"]` but no property `owner`
- **THEN** the blueprint is rejected with `CATALOG_VALIDATION_FAILED` with an issue at `/schema/required/0`

### Requirement: Relation definitions
A relation definition MUST have the following fields.
- A localized `title`.
- A `target`, which is the identifier of a blueprint of the same tenant. It MAY
  be the source blueprint itself.
- `many` (boolean, default `false`).
- `required` (boolean, default `false`).

A definition with both `many: true` and `required: true` MUST be rejected with
`CATALOG_VALIDATION_FAILED`. A definition whose target does not exist in the tenant MUST be rejected with
`CATALOG_REFERENCE_VIOLATION`. Relation identifiers MUST be unique within the
source blueprint and MUST NOT collide with its property identifiers.

#### Scenario: Relation to an existing blueprint
- **GIVEN** tenant `t1` has blueprint `team`
- **WHEN** tenant `t1` creates blueprint `service` with relation `owner` targeting `team`, `many: false`, `required: true`
- **THEN** the blueprint is created with that relation

#### Scenario: Self relation
- **WHEN** tenant `t1` creates blueprint `service` with relation `dependsOn` targeting `service` and `many: true`
- **THEN** the blueprint is created

#### Scenario: Required many relation is rejected
- **WHEN** a blueprint declares a relation with `many: true` and `required: true`
- **THEN** it fails with `CATALOG_VALIDATION_FAILED`

#### Scenario: Relation to a missing blueprint
- **WHEN** a blueprint declares a relation targeting blueprint `nonexistent`
- **THEN** it fails with `CATALOG_REFERENCE_VIOLATION`

### Requirement: Blueprint read and list
The system MUST return a blueprint by identifier, or fail with
`CATALOG_NOT_FOUND`. It MUST list the tenant's blueprints ordered by identifier
ascending, with cursor-based pagination that honors the page-size limits.

#### Scenario: List blueprints with pagination
- **GIVEN** tenant `t1` has 3 blueprints `a`, `b`, `c`
- **WHEN** it lists blueprints with page size 2
- **THEN** the first page contains `a`, `b` and a cursor
- **AND** requesting the next page with that cursor returns `c` and no cursor

### Requirement: Safe blueprint schema evolution
A blueprint update MUST replace its mutable fields (`title`, `description`,
`icon`, `schema`, `statusSchema`, `relations`) and increment `version` by 1.
Before committing, the system MUST validate every existing entity of the
blueprint against the proposed definition. This covers spec properties, status
properties, spec and status relations, and relation cardinality and
requiredness (requiredness applies to spec relations only). If any entity would
become invalid, the update MUST fail with `CATALOG_SCHEMA_INCOMPATIBLE`, list up
to 10 offending entity identifiers with their issues, and leave the blueprint
unchanged. An offending entity the caller cannot read (per the
auth-and-rbac capability's authorization check) MUST be redacted from that
list and counted instead, as "+N not visible". Changing an existing relation's
`target` MUST be rejected with
`CATALOG_SCHEMA_INCOMPATIBLE` while any entity has a spec or status value for that relation.
Clients SHOULD send `expectedVersion`. When provided and different from the
current version, the update MUST fail with `CATALOG_VERSION_CONFLICT`.

#### Scenario: Adding an optional property is compatible
- **GIVEN** blueprint `service` (version 1) has 5 entities
- **WHEN** an optional property `tier` is added
- **THEN** the update succeeds with `version` 2
- **AND** the existing entities are unchanged

#### Scenario: Adding a required property without values is incompatible
- **GIVEN** blueprint `service` has entities that have no `tier` value
- **WHEN** `tier` is added and listed in `required`
- **THEN** it fails with `CATALOG_SCHEMA_INCOMPATIBLE` listing those entities
- **AND** the blueprint stays at its previous version

#### Scenario: Removing a property that has values is incompatible
- **GIVEN** entity `payments` has spec property `language` = `"go"`
- **WHEN** property `language` is removed from blueprint `service`
- **THEN** it fails with `CATALOG_SCHEMA_INCOMPATIBLE` listing `payments`

#### Scenario: Stale expected version
- **GIVEN** blueprint `service` is at version 3
- **WHEN** it is updated with `expectedVersion` 2
- **THEN** it fails with `CATALOG_VERSION_CONFLICT`

#### Scenario: Incompatible entities the caller cannot read are redacted
- **GIVEN** blueprint `service` has 2 incompatible entities the caller can read and 3 incompatible entities owned by a team the caller cannot read
- **WHEN** the caller updates blueprint `service` with an incompatible schema change
- **THEN** it fails with `CATALOG_SCHEMA_INCOMPATIBLE`, naming the 2 readable entities and reporting "+3 not visible"

### Requirement: Blueprint deletion
Deleting a blueprint MUST fail with `CATALOG_REFERENCE_VIOLATION` if the
blueprint still has entities, or if another blueprint of the tenant declares a
relation targeting it. Otherwise it MUST remove the blueprint and its relation
definitions.

#### Scenario: Blueprint with entities cannot be deleted
- **GIVEN** blueprint `service` has 1 entity
- **WHEN** blueprint `service` is deleted
- **THEN** it fails with `CATALOG_REFERENCE_VIOLATION`

#### Scenario: Relation target blueprint cannot be deleted
- **GIVEN** blueprint `service` has relation `owner` targeting `team`, and `team` has no entities
- **WHEN** blueprint `team` is deleted
- **THEN** it fails with `CATALOG_REFERENCE_VIOLATION`

#### Scenario: Unused blueprint is deleted
- **GIVEN** blueprint `sandbox` has no entities and is not a relation target
- **WHEN** it is deleted
- **THEN** getting blueprint `sandbox` fails with `CATALOG_NOT_FOUND`

### Requirement: Entity shape with spec and status
An entity MUST have the following fields.
- `blueprint`: an identifier.
- `identifier`: unique per tenant and blueprint, matching the entity identifier
  pattern, and immutable.
- `title`: a plain string of 1-256 characters. Entity titles are user data and
  are not localized.
- `icon`: optional.
- `spec`: `{ properties, relations }`, the desired state.
- `status`: `{ properties, relations, observedGeneration, observedAt, source }` or `null`,
  the observed state.
- `generation`: an integer that starts at 1 and increments only when `spec`
  changes.
- `version`: an integer that increments on any change.
- `createdAt`/`createdBy`/`updatedAt`/`updatedBy`.

`spec.properties` MUST be valid against the blueprint's `schema`. When a
property is omitted and its definition has a `default`, the default MUST be
applied on write. Undeclared properties MUST be rejected. An entity that has
never had its status reported MUST have `status` = `null`.

#### Scenario: Create an entity
- **GIVEN** blueprint `service` with required string property `language`
- **WHEN** entity `payments` is created with title `Payments`, `spec.properties` `{ "language": "go" }`
- **THEN** it is returned with `generation` 1, `version` 1, `status` null, and `createdBy` equal to the context actor

#### Scenario: Spec violating the schema is rejected
- **WHEN** entity `payments` is created with `spec.properties` `{ "language": 42 }`
- **THEN** it fails with `CATALOG_VALIDATION_FAILED` with an issue at `/spec/properties/language`

#### Scenario: Undeclared property is rejected
- **WHEN** an entity is created with `spec.properties` `{ "language": "go", "colour": "red" }` and `colour` is not declared
- **THEN** it fails with `CATALOG_VALIDATION_FAILED` with an issue at `/spec/properties/colour`

#### Scenario: Default is applied
- **GIVEN** property `tier` has `"default": "bronze"`
- **WHEN** an entity is created without `tier`
- **THEN** the stored and returned `spec.properties.tier` is `"bronze"`

#### Scenario: Entity of a missing blueprint
- **WHEN** an entity is created for blueprint `nonexistent`
- **THEN** it fails with `CATALOG_NOT_FOUND`

### Requirement: Entity create and upsert semantics
The system MUST provide these write operations.
- **create**: fails with `CATALOG_ALREADY_EXISTS` if the identifier exists.
- **upsert in `replace` mode**: creates the entity, or replaces its whole
  `title`, `icon`, and `spec`.
- **upsert in `merge` mode**: creates the entity, or shallow-merges the given
  `spec.properties` and `spec.relations` keys into the existing spec. A key
  explicitly set to `null` removes that property or relation value.

The upsert result MUST report `outcome` as `created`, `updated` or `unchanged`.
A write that produces an identical title, icon, and spec MUST be `unchanged`. It
MUST NOT increment `generation` or `version`, and MUST NOT append a change event.
Clients SHOULD send `expectedVersion` on updates. When provided and different
from the current version, the write MUST fail with `CATALOG_VERSION_CONFLICT`.
Upsert MUST never modify `status`.

#### Scenario: Upsert creates then replaces
- **WHEN** entity `payments` is upserted in `replace` mode with `{ "language": "go", "tier": "gold" }`
- **AND** it is upserted again in `replace` mode with `{ "language": "rust" }`
- **THEN** the second outcome is `updated`, `generation` is 2, and `spec.properties` is `{ "language": "rust" }` plus any defaults

#### Scenario: Merge keeps unspecified keys
- **GIVEN** entity `payments` with `{ "language": "go", "tier": "gold" }`
- **WHEN** it is upserted in `merge` mode with `{ "tier": "silver" }`
- **THEN** `spec.properties` is `{ "language": "go", "tier": "silver" }`

#### Scenario: Merge with null removes a value
- **GIVEN** entity `payments` with optional property `tier` = `"gold"`
- **WHEN** it is upserted in `merge` mode with `{ "tier": null }`
- **THEN** `spec.properties` no longer contains `tier`

#### Scenario: Idempotent upsert is unchanged
- **GIVEN** entity `payments` at `version` 2
- **WHEN** it is upserted with exactly its current title and spec
- **THEN** the outcome is `unchanged`, `version` stays 2, and no change event is appended

#### Scenario: Create on existing identifier
- **GIVEN** entity `payments` exists
- **WHEN** entity `payments` is created with the create operation
- **THEN** it fails with `CATALOG_ALREADY_EXISTS`

### Requirement: Status is written only through the status operation
The system MUST provide a status operation that writes `status.properties` and
`status.relations`, and it MUST be the only way to change `status`. Each status
write replaces the whole observed snapshot: properties and relations that are
not given are cleared. The following rules apply.
- `status.properties` MUST be validated against the blueprint's
  `statusSchema`. A blueprint without a `statusSchema` rejects any non-empty
    status properties with `CATALOG_VALIDATION_FAILED`.
- `status.relations` MUST use the relation definitions of the blueprint, with
  the same shape, cardinality, limit and referential-integrity rules as
  `spec.relations`, except that `required` does not apply (an observation may
  lack a relation).
- The operation MUST set `observedAt` to the server's current UTC time.
- It MUST set `source` to the caller-supplied source label, which MUST match
  the property and relation identifier pattern (for example `github`).
- It MUST set `observedGeneration` to the caller-supplied generation the
  observation corresponds to. That value MUST be ≤ the entity's current
  `generation`, otherwise the operation fails with `CATALOG_VALIDATION_FAILED`.
- A status write MUST NOT change `spec` or `generation`. It MUST increment
  `version`.

The operation is a separate operation (not a flag on upsert) so that 002 can
authorize it separately.

#### Scenario: Integration reports status
- **GIVEN** blueprint `service` has `statusSchema` with property `lastDeployAt` (string, `date-time`), and entity `payments` at `generation` 2
- **WHEN** an `integration` actor writes status `{ "lastDeployAt": "2026-09-01T10:00:00Z" }` with `observedGeneration` 2 and source `github`
- **THEN** `status.properties.lastDeployAt` is stored, `status.source` is `github`, and `spec` and `generation` are unchanged

#### Scenario: Integration reports observed relations
- **GIVEN** blueprint `service` has relation `dependsOn` (`many: true`) targeting `service`, and entities `ledger` and `auth` exist
- **WHEN** an `integration` actor writes status with `relations` `{ "dependsOn": ["ledger"] }`
- **THEN** `status.relations.dependsOn` is `["ledger"]` and `spec.relations` is unchanged

#### Scenario: Observed relation to a missing target is rejected
- **WHEN** status is written with `relations` `{ "dependsOn": ["ghost"] }`
- **THEN** it fails with `CATALOG_REFERENCE_VIOLATION`

#### Scenario: Status write replaces the snapshot
- **GIVEN** entity `payments` with status relations `{ "dependsOn": ["ledger"] }`
- **WHEN** status is written with properties only and no `relations`
- **THEN** `status.relations` is empty

#### Scenario: Observed generation from the future is rejected
- **GIVEN** entity `payments` at `generation` 2
- **WHEN** status is written with `observedGeneration` 3
- **THEN** it fails with `CATALOG_VALIDATION_FAILED`

#### Scenario: Spec changes do not touch status
- **GIVEN** entity `payments` with a reported status
- **WHEN** it is upserted with a new spec
- **THEN** its `status` is identical to before and `generation` increments

### Requirement: Entity relations and referential integrity
`spec.relations` (and, per the status requirement, `status.relations`) MUST map relation identifiers to a single target entity
identifier (for `many: false`) or an array of unique identifiers (for
`many: true`, at most 1000). Every target MUST be an existing entity of the
relation's target blueprint in the same tenant. Otherwise the write fails with
`CATALOG_REFERENCE_VIOLATION`, naming the relation and the missing identifiers.
A `required` relation (always single-valued) MUST have a value.
The order of a `many` relation's targets MUST be preserved as written.
Undeclared relation keys MUST be rejected with `CATALOG_VALIDATION_FAILED`.

#### Scenario: Valid single relation
- **GIVEN** blueprint `service` has relation `owner` targeting `team`, and entity `team-a` of `team` exists
- **WHEN** entity `payments` is created with `spec.relations` `{ "owner": "team-a" }`
- **THEN** the entity is created with that relation

#### Scenario: Missing relation target
- **WHEN** entity `payments` is created with `{ "owner": "ghost-team" }`
- **THEN** it fails with `CATALOG_REFERENCE_VIOLATION` naming relation `owner` and `ghost-team`

#### Scenario: Missing required relation
- **GIVEN** relation `owner` is `required: true`
- **WHEN** entity `payments` is created without `owner`
- **THEN** it fails with `CATALOG_VALIDATION_FAILED` with an issue at `/spec/relations/owner`

#### Scenario: Many relation keeps order
- **WHEN** entity `payments` is created with `{ "dependsOn": ["ledger", "auth"] }` and both exist
- **THEN** getting `payments` returns `dependsOn` as `["ledger", "auth"]`

#### Scenario: Wrong cardinality
- **GIVEN** relation `owner` has `many: false`
- **WHEN** an entity is written with `{ "owner": ["team-a", "team-b"] }`
- **THEN** it fails with `CATALOG_VALIDATION_FAILED`

### Requirement: Related entities traversal
The system MUST list, for a given entity, its directly related entities in
both directions.
- **Forward**: the entities it targets, grouped by relation.
- **Backward**: the entities whose relations target it, grouped by source
  blueprint and relation.

Every result item MUST state its `scope`, `spec` (desired) or `status`
(observed). The operation MUST accept an optional `scope` filter (`spec`,
`status` or both, defaulting to both).

Both lists are limited to depth 1 and use cursor pagination. Traversal MUST
never cross tenants.

#### Scenario: Forward and backward relations
- **GIVEN** `payments` and `billing` both have `owner` = `team-a`
- **WHEN** related entities of `team-a` are listed in the backward direction
- **THEN** the result contains `payments` and `billing` under source blueprint `service`, relation `owner`
- **AND** listing `payments` in the forward direction returns `team-a` under relation `owner` with scope `spec`

#### Scenario: Traversal distinguishes desired and observed
- **GIVEN** `payments` has `spec.relations.dependsOn` = `["ledger"]` and `status.relations.dependsOn` = `["auth"]`
- **WHEN** related entities of `payments` are listed forward with `scope` = `status`
- **THEN** only `auth` is returned, with scope `status`

### Requirement: Entity read, list and delete

The system MUST get an entity by blueprint and identifier, or fail with
`CATALOG_NOT_FOUND`. It MUST list the entities of a blueprint ordered by
identifier ascending by default, with cursor pagination. The list operation MUST
also accept a sort key, `identifier`, `title` or `updatedAt`, and an order, `asc` or
`desc`; rows with an equal sort key MUST be ordered by identifier in the same
direction, so that paging returns every row exactly once. The cursor MUST be bound
to the sort key and order it was issued for and MUST NOT exceed the cursor length
limit for any sort; it MUST carry no tenant and no sort value, only the position of
the last row, whose sort key the server reads inside the caller's tenant under the
same authorization as the list. A cursor used with another sort key or order, a
malformed cursor, or one whose row is gone, is in another blueprint or tenant, or is
not readable by the caller, or one in the
format issued before sorting existed, MUST fail with `CATALOG_VALIDATION_FAILED`. Sorting
MUST NOT change which entities the caller may see. The list operation MAY accept
additional filters in later changes, but it MUST NOT return entities of other
blueprints or tenants.

Deleting an entity that is the target of any **spec** relation MUST fail with
`CATALOG_REFERENCE_VIOLATION`, listing up to 10 referring entities, unless the
request sets `detachReferences: true` (at most 1000 referrers; more fails with
`CATALOG_LIMIT_EXCEEDED`). A referring entity the caller cannot read (per the
auth-and-rbac capability's authorization check) MUST be redacted from that
list and counted instead, as "+N not visible", in both the blocking-error case
and the `detachReferences` case. In that case, the entity is removed from
every optional relation that references it, in the same transaction, and each
modified referrer gets a new `version` and `generation`. The delete MUST still
fail if any referrer holds it in a `required` relation. Observed (**status**)
relations never block a delete. They are always removed in the same
transaction, and each affected referrer gets a new `version` (not
`generation`) and a `status_updated` change event.

#### Scenario: Delete an unreferenced entity

- **GIVEN** entity `sandbox-svc` is not the target of any relation
- **WHEN** it is deleted
- **THEN** getting it fails with `CATALOG_NOT_FOUND`

#### Scenario: Delete a referenced entity is rejected by default

- **GIVEN** `payments.owner` = `team-a`
- **WHEN** `team-a` is deleted without `detachReferences`
- **THEN** it fails with `CATALOG_REFERENCE_VIOLATION` listing `payments`

#### Scenario: Detach optional references on delete

- **GIVEN** optional relation `dependsOn` on `payments` = `["ledger", "auth"]`
- **WHEN** `ledger` is deleted with `detachReferences: true`
- **THEN** `ledger` is deleted and `payments.spec.relations.dependsOn` becomes `["auth"]`

#### Scenario: Observed references never block delete

- **GIVEN** only `status.relations.dependsOn` of `payments` references `ledger`
- **WHEN** `ledger` is deleted without `detachReferences`
- **THEN** `ledger` is deleted and `payments.status.relations.dependsOn` no longer contains it

#### Scenario: Required references block detach

- **GIVEN** required relation `owner` on `payments` = `team-a`
- **WHEN** `team-a` is deleted with `detachReferences: true`
- **THEN** it fails with `CATALOG_REFERENCE_VIOLATION` and nothing is changed

#### Scenario: Delete-blocking referrers the caller cannot read are redacted to a count

- **GIVEN** entity `team-a` is referenced by 1 entity the caller can read and 4 entities owned by a team the caller cannot read
- **WHEN** `team-a` is deleted without `detachReferences`
- **THEN** it fails with `CATALOG_REFERENCE_VIOLATION`, naming the 1 readable referrer and reporting "+4 not visible"

#### Scenario: List sorted by title descending pages without gaps

- **GIVEN** blueprint `service` has entities titled `Alpha`, `Beta`, `Beta` and `Gamma`
- **WHEN** they are listed sorted by `title` in `desc` order with a page size of 2, and the next page is requested with the returned cursor
- **THEN** the first page holds `Gamma` and one `Beta`, the second page holds the other `Beta` and `Alpha`, and the two `Beta` rows are ordered by identifier

#### Scenario: Sort by update time

- **GIVEN** entity `a` was updated after entity `b`
- **WHEN** the entities are listed sorted by `updatedAt` in `desc` order
- **THEN** `a` comes before `b`

#### Scenario: A cursor of another sort is rejected

- **GIVEN** a cursor returned by a list sorted by `title`
- **WHEN** it is sent with a list sorted by `identifier`
- **THEN** the list fails with `CATALOG_VALIDATION_FAILED` on `/cursor`

#### Scenario: Long titles and identifiers still page

- **GIVEN** entities with 256-character titles and 256-character identifiers
- **WHEN** they are listed sorted by `title` and the next page is requested
- **THEN** every returned cursor is at most 512 characters and the second page continues the order

#### Scenario: A cursor anchored on an unreadable entity is rejected

- **GIVEN** a cursor crafted to point at an entity the caller cannot read
- **WHEN** it is sent with a list sorted by `title`
- **THEN** the list fails with `CATALOG_VALIDATION_FAILED` on `/cursor` and reveals nothing about that entity

#### Scenario: Sorting does not widen visibility

- **GIVEN** a member who can read 3 of the 5 entities of a blueprint
- **WHEN** the member lists them sorted by `updatedAt`
- **THEN** exactly those 3 are returned

#### Scenario: A cursor from before sorting existed is rejected

- **WHEN** a list with the default sort gets a cursor in the old format
- **THEN** it fails with `CATALOG_VALIDATION_FAILED` on `/cursor`

### Requirement: Actor attribution and change events
Every successful mutation MUST do the following.
- Record the context actor, including `onBehalfOf` when present, as
  `updatedBy`, and as `createdBy` on creation.
  This applies to blueprint create, update, and delete, and to entity create,
  upsert (except `unchanged`), status write, and delete (including referrers
  detached by a delete).
- Append exactly one change event per affected resource, in the same
  transaction. The event contains a monotonically increasing sequence per
  tenant, `tenantId`, `occurredAt` (UTC), the actor, the action (`created`,
  `updated`, `status_updated`, `deleted`), the resource kind (`blueprint` or
  `entity`), the blueprint identifier, the resource identifier, the resulting
  `version`, the list of changed top-level fields, the `onBehalfOf` principal
  when present, the current trace ID when one exists, and a **snapshot** of the
  resource's resulting state. For an entity, the snapshot holds `title`, `icon`,
  `spec` and `status`. For a blueprint, it holds the full definition. For a
  delete, it holds the last state before deletion.

Change-event snapshots contain tenant data. They MUST NOT be copied into
telemetry or error responses, and they are stored only in the tenant-scoped
change-event log.

The same code path MUST be used for every actor type. There MUST NOT be any
operation variant that skips validation, attribution, or event recording for a
particular actor type. Change events MUST be append-only. No catalog operation
updates or deletes them, and the database MUST reject `UPDATE`, `DELETE` and
`TRUNCATE` on the change-event log. A mutation that fails MUST NOT
append any event.

#### Scenario: Agent and human writes are attributed identically
- **WHEN** a `user` actor `u1` upserts entity `a`, and an `agent` actor `ag1` upserts entity `b`, with identical payload shapes
- **THEN** both entities pass the same validation, `a.updatedBy` is `{ user, u1 }`, `b.updatedBy` is `{ agent, ag1 }`
- **AND** each write appended one change event naming its actor

#### Scenario: Every mutation behaves the same for every actor type
- **WHEN** each mutation (blueprint create, update and delete; entity create, upsert, status write and delete) is executed once successfully and once with a validation error, by each of the actor types `user`, `agent` and `integration`
- **THEN** the outcomes, error codes, attribution fields and change events differ only in the recorded actor

#### Scenario: Delegated agent write records the principal
- **WHEN** actor `{ type: "agent", id: "ag1", onBehalfOf: { type: "user", id: "u1" } }` upserts an entity
- **THEN** `updatedBy` and the change event both record `ag1` acting on behalf of `u1`

#### Scenario: Change events cannot be altered
- **WHEN** a direct SQL `UPDATE` or `DELETE` is issued against the change-event log
- **THEN** the database rejects it

#### Scenario: Change events record resulting values
- **GIVEN** entity `payments` with `spec.properties.tier` = `"gold"`
- **WHEN** it is upserted in `merge` mode with `{ "tier": "silver" }`, then deleted
- **THEN** the `updated` event's snapshot has `spec.properties.tier` = `"silver"`
- **AND** the `deleted` event's snapshot holds the last state, with `tier` = `"silver"`
- **AND** the state of `payments` at any past `version` can be read from its events

#### Scenario: Failed mutation appends nothing
- **WHEN** an entity write fails with `CATALOG_VALIDATION_FAILED`
- **THEN** the tenant's change-event sequence is unchanged

#### Scenario: Detach on delete records every affected entity
- **WHEN** `ledger` is deleted with `detachReferences: true` and `payments` referenced it
- **THEN** change events `deleted` (for `ledger`) and `updated` (for `payments`) are appended in the same transaction

### Requirement: Limits protect the catalog
The system MUST enforce the default limits in the Conventions table, or the
deployment's configured overrides. Exceeding a size or count limit MUST fail
with `CATALOG_LIMIT_EXCEEDED` and name the limit. Violating an identifier or
text-length constraint MUST fail with `CATALOG_VALIDATION_FAILED`. Limits MUST
be checked before any expensive work (schema compilation or database writes).

#### Scenario: Oversized spec is rejected
- **WHEN** an entity is written whose serialized `spec` exceeds 256 KiB
- **THEN** it fails with `CATALOG_LIMIT_EXCEEDED` naming `entity.spec.maxBytes`

#### Scenario: Too many relation targets
- **WHEN** a `many` relation is written with 1001 targets
- **THEN** it fails with `CATALOG_LIMIT_EXCEEDED`

### Requirement: Timestamps are UTC
All timestamps that the catalog stores or returns MUST be UTC instants. API
responses MUST serialize them as ISO 8601 strings with a `Z` suffix. The catalog
MUST NOT apply or store any time-zone conversion.

#### Scenario: Timestamps are returned in UTC
- **WHEN** an entity is created from a client in any time zone
- **THEN** `createdAt` ends with `Z` and equals the server's UTC time of the write

### Requirement: Published API contract
The catalog operations MUST be described by a machine-readable OpenAPI 3.1
document that is committed to the repository. CI MUST fail when the
implementation's generated document differs from the committed one. Error
responses MUST expose the stable error code and validation issues, and MUST NOT expose stack traces, SQL, or other internal details. Internal
errors MUST be recorded only as their error type, SQLSTATE and constraint name.
The error message, database `detail` and `where` fields, and bind parameters
MUST be dropped, because database messages embed row values. No procedure input
MAY declare a `tenantId` or `actor` field. The contract check MUST fail if the
document contains one. A blueprint's read output, without its server-managed
fields, MUST be valid input to blueprint create and update, so definitions
can be exported from one instance and applied to another.

Once the catalog is served over HTTP, every stable error code MUST map to the
same fixed HTTP status code the committed document declares, for every
procedure, not only in-process callers. A non-`GET` procedure whose document
declares a field as `in: query` (for example `entities.delete`'s
`detachReferences`) MUST read that field from the request's query string at
runtime, matching the document, not from the request body.

#### Scenario: Blueprint definitions round-trip
- **GIVEN** a non-reserved blueprint read with the get operation
- **WHEN** its output, without the server-managed fields (`version`, `createdAt`, `createdBy`, `updatedAt`, `updatedBy`), is sent to the create operation in another tenant and to the update operation in the same tenant
- **THEN** both are accepted unchanged, and a new get returns an equal definition

#### Scenario: Contract drift fails CI
- **GIVEN** the committed OpenAPI document
- **WHEN** a procedure's input schema changes without regenerating the document
- **THEN** the contract-check step fails

#### Scenario: Contract cannot carry the tenant
- **WHEN** a procedure input declares a field named `tenantId`
- **THEN** the contract-check step fails

#### Scenario: Internal errors are not leaked
- **WHEN** an unexpected database error occurs during an operation
- **THEN** the caller receives a generic internal error with no SQL text or stack trace
- **AND** the operation's span records the error type and SQLSTATE, but not the database message

#### Scenario: HTTP error status matches the declared code
- **WHEN** a catalog operation fails with `CATALOG_NOT_FOUND` and is called over HTTP
- **THEN** the HTTP response status is 404 and the body's `code` is `CATALOG_NOT_FOUND`

#### Scenario: Query-string input on a non-GET route is read from the query string
- **WHEN** `DELETE .../entities/{entity}?detachReferences=true` is called over HTTP
- **THEN** the operation runs with `detachReferences` true, without reading the request body for it

### Requirement: Telemetry contract
Every catalog operation MUST emit the spans, metrics, and security log events
declared in the change's observability contract, using the declared names and
attributes. Telemetry MUST NOT contain property values, entity titles,
descriptions, or any other tenant-supplied free text. Identifiers and
enumerated values are permitted.

#### Scenario: Declared telemetry is emitted
- **WHEN** each catalog operation is executed once, successfully and with an error, under an in-memory telemetry exporter
- **THEN** every span and metric declared in the contract is observed with its required attributes

#### Scenario: Property values never reach telemetry
- **WHEN** an entity is created with a property value `"secret-marker-123"` and title `"Title-marker-456"`
- **THEN** neither marker appears in any exported span, metric, or log attribute
- **AND** the same holds when a later write of that entity fails with a forced database constraint error

### Requirement: Cross-blueprint entity search

The system MUST offer a search operation that returns, across every blueprint of the
caller's tenant, the entities whose identifier or title starts with the query,
case-insensitively, or whose title is similar to it by trigram similarity. The query
MUST be between 2 and 100 characters after trimming and normalization, with no control
character, and the result limit MUST default to 20 and be at most 50; these limits MUST
be checked before any database work, failing with `CATALOG_VALIDATION_FAILED` for the
query and `CATALOG_LIMIT_EXCEEDED` for the limit. The characters `%`, `_` and `\` in the
query MUST match literally. Results MUST be ranked exact identifier match first, then
identifier prefix, then title prefix, then similarity, and ties MUST be ordered by
blueprint and then entity identifier. Each result MUST carry the blueprint identifier,
the entity identifier, the title and whether the identifier or the title matched. The
search MUST be narrowed by the same authorization plan as the list operation, MUST
return no result rather than an error when that plan denies, and MUST NOT return an
entity of another tenant. The query text MUST NOT reach any telemetry signal; the
operation's span MUST carry only the query length, the limit and the result count, and
the list operation's span MUST carry the sort key and order.

#### Scenario: Identifier prefix across blueprints

- **GIVEN** entity `payments-api` of blueprint `service` and entity `payments-db` of blueprint `database`
- **WHEN** the caller searches for `paym`
- **THEN** both are returned with `match` `identifier`, ordered by blueprint identifier

#### Scenario: Title similarity finds a typo

- **GIVEN** an entity titled `Payments Gateway`
- **WHEN** the caller searches for `Paymnets Gateway`
- **THEN** it is returned with `match` `title`

#### Scenario: Wildcards match literally

- **GIVEN** entities `a_b` titled `First` and `axb` titled `Second`
- **WHEN** the caller searches for `a_`
- **THEN** `a_b` is returned and `axb` is not

#### Scenario: Search shows only what the caller may list

- **GIVEN** a member who may read only the entities owned by their team
- **WHEN** the member searches for a prefix that matches entities of several teams
- **THEN** only their team's entities are returned

#### Scenario: Another tenant's entity is never found

- **GIVEN** entity `secret-svc` exists only in tenant `t1`
- **WHEN** a caller of tenant `t2` searches for `secret`
- **THEN** the result is empty

#### Scenario: Limits are checked before the database

- **WHEN** the caller searches for a 101-character query, or with a limit of 51
- **THEN** the search fails with `CATALOG_VALIDATION_FAILED` or `CATALOG_LIMIT_EXCEEDED` and no database query is made

#### Scenario: The query text never reaches telemetry

- **GIVEN** a query that contains a unique marker string
- **WHEN** the search runs and its telemetry is exported
- **THEN** no span, metric or log carries the marker, and the span carries the query length

### Requirement: A blueprint keeps its authored order

The system MUST store the order in which a create or an update lists the spec properties, the status
properties and the relations, and MUST return them in that order from every blueprint operation. A
change of order alone MUST count as an update of the blueprint. A blueprint written before this
requirement MUST keep the order it had until its next update.

#### Scenario: The order survives a write and a read

- **WHEN** a blueprint is created with the properties `tier`, `language` and `url`, in that order
- **THEN** reading and listing it returns `tier`, `language` and `url`, in that order

#### Scenario: Only the order changes

- **WHEN** an update sends the same definition with two properties swapped
- **THEN** the version increases and the new order is returned

#### Scenario: A blueprint without a stored order

- **GIVEN** a blueprint created before the order was stored
- **WHEN** it is read
- **THEN** it is returned with every property and relation, in the order it had before

### Requirement: Properties accept an icon and enum colors

A property definition MUST accept an optional `icon`, a string with the same limit as the
blueprint's. A `string`, `number` or `integer` definition with an `enum`, and an array item
definition of those types, MUST accept an optional `enumColors`, an object from an enum value to one
of the named colors of the palette. A key that is not a value of the `enum`, a color outside the
palette, or `enumColors` without an `enum` MUST be rejected with `CATALOG_VALIDATION_FAILED`. Neither
keyword MUST affect the validation of an entity.

#### Scenario: Colors on an enum

- **WHEN** a property with `enum` `["low", "high"]` sets `enumColors` `{ "high": "red" }`
- **THEN** the definition is accepted and returned as it was sent

#### Scenario: A color for a value that is not in the enum

- **WHEN** `enumColors` names the value `medium`, which the `enum` does not have
- **THEN** it fails with `CATALOG_VALIDATION_FAILED`, and the error does not repeat the value

#### Scenario: An unsafe key in the colors

- **WHEN** `enumColors` holds the key `__proto__`
- **THEN** it fails with `CATALOG_VALIDATION_FAILED`

#### Scenario: Colors never change what an entity may hold

- **WHEN** an update only adds `enumColors` to a property of a blueprint with entities
- **THEN** it succeeds, and the same entity values stay valid

### Requirement: A request names its target once

A field that the address of a request names MUST NOT be accepted in its body or in its query, not even with
the same value. The catalog MUST refuse such a request before it authorizes it, so that the address, the
access log and the target of the operation are always the same.

#### Scenario: The body names another target

- **GIVEN** the teams `payments` and `ledger`
- **WHEN** an administrator sends a deletion to the address of `payments` with `ledger` in the body
- **THEN** it is refused with a validation error, and both teams are still there

#### Scenario: The query names another target

- **WHEN** a caller reads a blueprint with the identifier of another one in the query
- **THEN** it is refused with a validation error

### Requirement: A workflow is a type of actor

The catalog MUST accept `workflow` as a type of actor, with the workflow and the run in its id, and MUST let it act on behalf
of the principal who launched it. No external credential MUST give that type.

#### Scenario: A workflow in the history

- **WHEN** a workflow writes an entity
- **THEN** the entity and its change event have the actor `workflow` with `<workflow>:<run>`, and who launched it if somebody did

#### Scenario: A credential that asks for it

- **WHEN** a credential is created or used with the type `workflow`
- **THEN** it is refused

#### Scenario: A reserved blueprint

- **WHEN** the actor `workflow` writes an entity of a blueprint that starts with `_`
- **THEN** it fails with `CATALOG_RESERVED_IDENTIFIER`

### Requirement: Comparing entities follows the rules of writing them

The system MUST answer that an entity did not change only when the caller may see and update it and writing it would
change nothing. In any other case it MUST answer nothing about the entity.

#### Scenario: The same answer as writing

- **WHEN** a list of entities is compared and then each one is written
- **THEN** each one that the comparison called unchanged is unchanged for the write too

#### Scenario: An entity that the caller may not write

- **GIVEN** an entity of the same organization that the caller may not update, or that is locked
- **WHEN** the caller compares it with the same values that it has
- **THEN** the answer is the same as for an entity that does not exist

### Requirement: Properties that Tayzu works out

A blueprint MAY have mirror, calculation and aggregation properties. The system MUST work out their values, MUST refuse to
let anybody write them, and MUST give them apart from what was written.

#### Scenario: A value of a related entity

- **GIVEN** a service of the system "Payments", which is of the domain "Money", and a mirror of `system.domain.$title`
- **WHEN** somebody reads the service
- **THEN** its value is "Money", and after the domain gets another title it is the new one

#### Scenario: How many are related

- **GIVEN** a service with three incidents, two of them open, and an aggregation that counts the open ones
- **WHEN** somebody reads the service
- **THEN** its value is 2, and it is 0 for a service with no incident

#### Scenario: A value from an expression

- **GIVEN** a calculation that makes a link with the identifier of the entity
- **WHEN** somebody creates an entity
- **THEN** in some seconds the entity has its link, and until then the answer says that it is not ready

#### Scenario: An expression that fails

- **WHEN** a calculation gives an error, does not end, or gives another type
- **THEN** that value is empty and says so, the other ones are there, and no answer has the expression or the error

#### Scenario: Somebody writes one

- **WHEN** a write has a value for one of these properties
- **THEN** it is refused at its place

#### Scenario: A slow organization

- **WHEN** every calculation of an organization uses all of its time
- **THEN** the workflows of the others start as before, and their calculations go on

### Requirement: What a worked out property uses stays there

The system MUST refuse a change that takes out a property or a relation that a mirror, a calculation or an aggregation uses,
and MUST say which ones use it.

#### Scenario: A property that another blueprint shows

- **GIVEN** a mirror of `service` that shows the property `tier` of `system`
- **WHEN** an administrator takes `tier` out of `system`
- **THEN** it is refused, and the answer names the mirror of `service`

### Requirement: A worked out value shows only what its reader can see

A mirror and an aggregation MUST only use entities that the caller can list, also the ones in the middle of a path. A value
that was worked out with everything MUST only be given to who can list every entity. The same MUST be true in a filter.

#### Scenario: A mirror of an entity of another team

- **GIVEN** a viewer of the team "Web" who can list nothing, and a service of "Web" in a system of "Payments"
- **WHEN** they read the service
- **THEN** the mirror of the system has no value, and an aggregation counts 0

#### Scenario: A path through what they cannot list

- **GIVEN** a moderator of `service` who is not a member, and a mirror of `system.domain.$title`
- **WHEN** they read a service
- **THEN** the mirror has no value

#### Scenario: A calculation that uses a mirror

- **WHEN** that moderator reads it, or a mirror of it, whether it has a value, failed or is not ready
- **THEN** the answer is always that they cannot see it

#### Scenario: A filter that asks for it

- **WHEN** they look for the services whose mirror has a value of an entity that they cannot list
- **THEN** the service is not there, as if there were none

### Requirement: They can be filtered and scored

The system MUST accept these properties in a filter and in the rules of a scorecard, as any property of their type.

#### Scenario: The services with open incidents

- **WHEN** somebody looks for the services where the number of open incidents is more than 0
- **THEN** they get those services, as they are now

#### Scenario: One that takes too long

- **WHEN** working out the values of a page takes more than 3 seconds
- **THEN** the page has its entities, and those values say that they could not be worked out

### Requirement: A timer ends once

A blueprint MAY have properties that are a timer. When the date of one comes, the system MUST write one change of the entity
that says which timer ended, MUST write it once, and MUST NOT lose it after a stop.

#### Scenario: The date comes

- **GIVEN** an entity with a timer that ends in one minute
- **WHEN** the minute passes
- **THEN** in some seconds there is one change that says that the timer ended, and its version is the same

#### Scenario: Tayzu was stopped

- **GIVEN** a timer that ended while Tayzu was stopped for 30 hours
- **WHEN** it starts again
- **THEN** the change is written, once, and the workflows that wait for it start

#### Scenario: The date changes

- **GIVEN** a timer that ends today
- **WHEN** somebody changes it to tomorrow
- **THEN** nothing happens today

#### Scenario: A date in the past

- **WHEN** somebody writes a timer with a date of an hour ago, and another one of two days ago
- **THEN** the first one ends at once, and the second one never does

### Requirement: Properties that are a page or a link with a text

A property MAY say that its value is a page of another site or the description of an API, and a link MAY have a text. The
system MUST refuse a combination that it cannot show, and an address that is not `http` or `https`.

#### Scenario: A link with a text

- **WHEN** somebody writes a link with the text "Dashboard" and an address that starts with `javascript:`
- **THEN** it is refused at its place

#### Scenario: A page that asks for a sign-in of its own

- **WHEN** somebody saves a blueprint with `specAuthentication`
- **THEN** it is refused, and the answer says why
