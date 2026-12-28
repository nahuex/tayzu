# Delta for catalog-query

## ADDED Requirements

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
