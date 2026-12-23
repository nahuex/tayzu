# Delta spec: catalog-core

## ADDED Requirements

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
