# Delta: catalog-ui-core

## ADDED Requirements

### Requirement: The page of a group of scorecards

The app SHALL show the groups of scorecards, and for each one how many entities have each level, together and for each
blueprint. Only administrators SHALL see how to write one.

#### Scenario: One number for the organization

- **GIVEN** a group of `service` and `library`
- **WHEN** a member opens its page
- **THEN** they see the entities of each level in both together, and a row for each blueprint with a link to its scorecard

#### Scenario: One blueprint is too large

- **WHEN** the numbers of `service` cannot be counted in time
- **THEN** the page shows the ones of `library`, and says that the total does not have `service`

#### Scenario: A scorecard of a group

- **WHEN** an administrator opens the scorecard that a group wrote
- **THEN** it names the group, with a link, and has no editor
