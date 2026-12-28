# catalog-query Specification

## Purpose

The filter language of the catalog, what it means, its limits, and the search operation that runs it for
people, agents and saved views under the caller's own permissions.

## Requirements

### Requirement: One filter language selects entities

The system MUST accept a filter made of a combinator, `and` or `or`, and a list of rules, where a rule
is a condition or another group. A condition MUST name a property of the blueprint, a relation or a
meta-property, an operator its type accepts and a value of that type. The operator names and the JSON
shape MUST be Port's. Without a stored value, a negative operator MUST match and any other MUST NOT.
Equality MUST be exact, and text searches MUST ignore letter case. A filter that names something
unknown, or whose operator or value does not fit the property, MUST fail with
`CATALOG_VALIDATION_FAILED` and the path of the rule, without repeating the value or the unknown name.

#### Scenario: Nested groups

- **GIVEN** entities with `tier` `critical` or `low`, some with `language` `go`
- **WHEN** a caller filters by `language` `=` `go` and a group `or` of two `tier` conditions
- **THEN** only the `go` entities with one of the two tiers are returned

#### Scenario: An entity without a value

- **GIVEN** an entity with no `tier`
- **WHEN** a caller filters by `tier` `!=` `critical`, and then by `tier` `=` `critical`
- **THEN** the first returns it and the second does not

#### Scenario: Letter case

- **GIVEN** an entity with `owner` `Payments`
- **WHEN** a caller filters by `owner` `contains` `pay`, and then by `owner` `=` `payments`
- **THEN** the first returns it and the second does not

#### Scenario: An operator that does not fit

- **WHEN** a caller filters a number property with `contains`
- **THEN** it fails with `CATALOG_VALIDATION_FAILED` on the path of that rule

#### Scenario: A stored value of an older type

- **GIVEN** a stored text that is not a date, in a property that is now a date
- **WHEN** a caller filters by that property with `>`
- **THEN** the search succeeds and does not return that entity

#### Scenario: A property of the observed status

- **GIVEN** a property `health` in `status` only
- **WHEN** a caller filters by `status:health` and then by `health`
- **THEN** the first works and the second fails with `CATALOG_VALIDATION_FAILED`

### Requirement: Dates compare as instants, and presets follow the caller's time zone

A date condition MUST compare instants, whatever offset the stored value was written with. `between`
and `notBetween` MUST accept a `from` and a `to`, or one of Port's presets. `yesterday`, `today` and
`tomorrow` MUST be calendar days of the time zone in the request, UTC without one. The other presets
MUST be periods that end or start at the time of the request.

#### Scenario: Two offsets, one instant

- **GIVEN** an entity with a date written as `2026-12-23T10:00:00+02:00`
- **WHEN** a caller filters by that property `=` `2026-12-23T08:00:00Z`
- **THEN** the entity is returned

#### Scenario: Today in another time zone

- **GIVEN** an entity updated at `2026-12-23T01:00:00Z`, and a request on the 23rd at 12:00 UTC
- **WHEN** a caller in `America/Montevideo` filters `$updatedAt` `between` the preset `today`
- **THEN** the entity is not returned, and it is with `yesterday`

### Requirement: Relation rules never reveal what the caller cannot list

The system MUST filter by the target of a relation, by a direct relation in one or both directions
(`relatedTo`), and by a path of relations (`matchAny`), with `maxHops` from 1 to 15 for one step on a
relation from a blueprint to itself. A relation MUST count only when the caller may list the entity
that declares it, at every step, and otherwise MUST be treated as absent. A target the caller may not
list MUST be treated only as the identifier that the declaring entity already shows. Naming an entity
of another tenant MUST give the same answer as naming one that does not exist.

#### Scenario: Along a path

- **GIVEN** a deployment of a service of the system `payments`
- **WHEN** a caller filters deployments by the path `service`, `system` that matches `payments`
- **THEN** that deployment is returned

#### Scenario: Through a hidden entity

- **GIVEN** the same path, and a caller who may not list that service
- **WHEN** they run the same filter
- **THEN** the deployment is not returned, exactly as if no such service existed

#### Scenario: Only the declaring entity is hidden

- **GIVEN** a caller who may list a system `payments`, but not the service that points at it
- **WHEN** they filter systems by `relatedTo` that service, and by the same rule with a service that
  does not exist
- **THEN** both return nothing

#### Scenario: An entity of another tenant

- **GIVEN** an entity `payments` in another tenant only
- **WHEN** a caller filters by a relation to `payments`
- **THEN** no entity is returned and no error says why

#### Scenario: Descendants with a limit and a cycle

- **GIVEN** teams `a`, `b`, `c` and `d`, each the parent of the next, and `d` the parent of `a`
- **WHEN** a caller filters by `parent` with `maxHops` 2 that matches `a`
- **THEN** `b` and `c` are returned, and the search ends

### Requirement: A filter can refer to the caller

A value MUST be able to refer to the caller and to the caller's teams, resolved by the server from the
trusted context and never from the request. A caller with no `_user` entity MUST match nothing with
such a rule, whatever its operator. A person and an agent with the same context MUST get the same
answer.

#### Scenario: The services of my teams

- **GIVEN** a user of the team `platform`, and services of `platform` and of `data`
- **WHEN** they filter by `$team` `in` their teams
- **THEN** only the services of `platform` are returned

#### Scenario: Created by me

- **GIVEN** entities created by users `a` and `b`
- **WHEN** `a` filters by `$createdBy` `=` the caller
- **THEN** only the entities of `a` are returned

#### Scenario: A machine asks for its own

- **WHEN** a machine with no `_user` entity filters by `$team` `notIn` its teams
- **THEN** no entity is returned

### Requirement: A search returns one blueprint's entities in pages

`POST /v1/blueprints/{blueprint}/entities/search` MUST return the entities of the blueprint that the
caller may list and the filter matches, with the sort keys, the page limits and the cursor of the list.
Paging MUST return each matching entity once. Without a filter it MUST return what the list returns. It
MUST need no permission of its own and MUST write nothing. Its span MUST carry counts, never the names
or the values of the filter.

#### Scenario: Pages of a filtered search

- **GIVEN** five matching entities among many
- **WHEN** a caller reads them two at a time, sorted by title
- **THEN** three pages return the five, in order and once each

#### Scenario: The last row stops matching

- **GIVEN** a cursor whose entity was changed and no longer matches the filter
- **WHEN** the caller asks for the next page
- **THEN** the page continues from the same position

#### Scenario: A filter does not widen what is seen

- **GIVEN** a caller who may list only the entities of their team
- **WHEN** they use a filter that every entity matches
- **THEN** only the entities of their team are returned

#### Scenario: An unknown blueprint

- **WHEN** a caller searches a blueprint that does not exist, or is of another tenant
- **THEN** it fails with `CATALOG_NOT_FOUND`

### Requirement: A filter is limited before it runs

The system MUST limit a filter's size, rules, depth, relation rules, path steps, list values and text
length, and MUST check them before the database reads any entity, with `CATALOG_LIMIT_EXCEEDED` and the
name of the limit. A search that takes longer than its time limit MUST fail with the same code. The
searches that run at once MUST be limited for each caller and each tenant, and one more MUST fail with
the same code and use no database connection.
Every name and value MUST reach the database as a parameter.

#### Scenario: Too many rules

- **WHEN** a caller sends one rule more than the limit, in nested groups
- **THEN** it fails with `CATALOG_LIMIT_EXCEEDED` and no entity is read

#### Scenario: Too many searches at once

- **GIVEN** a caller with the maximum number of searches running
- **WHEN** they start one more, and another caller of the tenant starts one
- **THEN** the first fails with `CATALOG_LIMIT_EXCEEDED` and the second runs

#### Scenario: A value that looks like SQL

- **WHEN** a value or a relation name holds quotes, `%`, `_`, a backslash or SQL text
- **THEN** a value is compared as plain text, and a name that is not in the blueprint is refused

#### Scenario: An unsafe key

- **WHEN** a filter has a `__proto__`, `constructor` or `prototype` key at any depth
- **THEN** it fails with `CATALOG_VALIDATION_FAILED`

### Requirement: A filter can ask for a level

The system MUST let a filter select the entities that have a level of a scorecard of their blueprint, or that pass one of its
rules. It MUST refuse a scorecard, a level or a rule that does not exist.

#### Scenario: Those that are behind

- **WHEN** a filter asks for the levels Basic and Bronze of a scorecard
- **THEN** it returns the entities whose own page shows one of these levels, and no other

#### Scenario: Those without a level

- **GIVEN** an entity that the scorecard leaves out
- **WHEN** a filter asks for a level that is not Gold
- **THEN** the entity is in the result

#### Scenario: A view of a scorecard that was deleted

- **GIVEN** a view whose filter names a scorecard that was deleted
- **WHEN** somebody opens it
- **THEN** the table shows no rows, and says why
