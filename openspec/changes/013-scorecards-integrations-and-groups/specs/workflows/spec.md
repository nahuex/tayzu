# Delta: workflows

## ADDED Requirements

### Requirement: A workflow starts when the result of a rule changes

A workflow SHALL be able to start when an entity stops passing a rule of a scorecard or passes it again. Each change of a
result SHALL start it once. The run SHALL have the result before and after, and the entity.

#### Scenario: A rule is broken

- **GIVEN** a published trigger for the results that go from "Passed" to "Not passed", and a service with an owner
- **WHEN** somebody removes its owner
- **THEN** one run starts, with the rule, the scorecard and the service

#### Scenario: Only time passed

- **GIVEN** a rule for a deploy in the last 30 days, and a service that was deployed 30 days ago
- **WHEN** a day goes by and nobody changes it
- **THEN** a run starts within two hours

#### Scenario: The first time

- **GIVEN** 500 services that do not pass a rule
- **WHEN** an administrator publishes the first trigger, or changes the text of the rule
- **THEN** no run starts for them

#### Scenario: Two workflows in a circle

- **GIVEN** a workflow that repairs a rule and another one that breaks it
- **WHEN** the first one starts
- **THEN** they stop at the limit of a chain, as with the changes of an entity

#### Scenario: An organization without such a trigger

- **WHEN** its entities change
- **THEN** no result is stored

#### Scenario: Who broke it cannot approve

- **GIVEN** a workflow that starts when a rule is broken and asks for an approval
- **WHEN** somebody breaks the rule, and another person edits the same entity right after
- **THEN** neither of them can answer

#### Scenario: A property is removed

- **WHEN** a rule stops passing for every entity because its property was removed from the blueprint
- **THEN** no run starts
