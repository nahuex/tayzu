# Delta: catalog-ui-core

## ADDED Requirements

### Requirement: Worked out values are shown as the others

The table and the page of an entity MUST show the values of the mirror, calculation and aggregation properties with the
format of their type, and MUST say that Tayzu works them out.

#### Scenario: A column

- **WHEN** a member shows the column of an aggregation in a table and filters by it
- **THEN** each row has its number, and a view that they save keeps both

#### Scenario: A value that is not ready

- **GIVEN** an entity that was changed a second ago
- **WHEN** a member opens its page
- **THEN** the calculation says that it is being worked out, and then its value is there without loading the page again

#### Scenario: A value that they cannot see

- **WHEN** a viewer of a team opens an entity with a calculation that uses other entities
- **THEN** the page says that they cannot see that value, and not that it is empty
