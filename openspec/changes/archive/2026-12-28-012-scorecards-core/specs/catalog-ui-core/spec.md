# Delta for catalog-ui-core

## ADDED Requirements

### Requirement: Scorecards in the app

The app MUST show the level of an entity and each rule on its page, the levels as columns of the table, and a page with the
numbers of each scorecard. It MUST NOT show a result only with a color. Only who may change a scorecard MUST see how to.

#### Scenario: What is missing

- **WHEN** a person opens the tab _Scorecards_ of an entity that is not at the last level
- **THEN** the rules that it needs for the next level come first

#### Scenario: The table does not wait

- **WHEN** the levels take long, or fail
- **THEN** the rows are there, and only the columns of the scorecards say it

#### Scenario: From a number to the entities

- **WHEN** a person chooses a level, or a rule that is not passed, on the page of a scorecard
- **THEN** the table opens with those entities
