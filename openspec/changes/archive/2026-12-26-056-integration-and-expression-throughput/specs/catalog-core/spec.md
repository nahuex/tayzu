## ADDED Requirements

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
