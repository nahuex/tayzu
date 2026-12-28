# scorecards Specification

## Purpose
The scorecards of a blueprint: their definition, the level that each entity has at the moment of the question, the numbers of
a blueprint, and who may write one.

## Requirements

### Requirement: A blueprint has scorecards

The system MUST let a blueprint have scorecards, each with ordered levels, rules that belong to a level, and an optional
filter. It MUST refuse one that has an unknown key, a level or a property that does not exist, or more than the limits,
with the place of the error and never its value.

#### Scenario: Written for Port

- **GIVEN** a scorecard in Port's JSON whose rules use properties, relations and `$team`
- **WHEN** an administrator creates it for a blueprint that has them
- **THEN** it is stored, and gives levels at once

#### Scenario: A rule about something else

- **WHEN** a rule follows a path to another entity, or refers to who is looking
- **THEN** it is refused, with the place of the condition

#### Scenario: Two people change it

- **WHEN** somebody saves it with a version that is not the current one
- **THEN** it fails with a conflict, and nothing changes

### Requirement: The level of an entity

The system MUST give an entity the last level such that it passes every rule of that level and of the ones before it.
The level MUST come from the data at the moment of the question, and MUST be the same for everybody who may view the
entity.

#### Scenario: One rule is missing

- **GIVEN** an entity that passes every rule of Silver, and one of the two of Bronze
- **WHEN** somebody looks at it
- **THEN** it is at Basic, and the rule of Bronze that is missing is named

#### Scenario: A level with no rules

- **GIVEN** the levels Basic, Bronze, Silver and Gold, and rules only for Bronze and Gold
- **WHEN** an entity passes the ones of Bronze and not the ones of Gold
- **THEN** it is at Bronze, and with all of them it is at Gold

#### Scenario: Nothing passes

- **WHEN** an entity passes no rule
- **THEN** it is at the first level

#### Scenario: The filter leaves it out

- **WHEN** an entity does not match the filter of the scorecard
- **THEN** it has no level there, and no total counts it

#### Scenario: Time passes

- **GIVEN** a rule that asks for a deploy in the last month
- **WHEN** a month passes with no deploy and nobody changes the entity
- **THEN** the rule is not passed

#### Scenario: The property is gone

- **GIVEN** a rule about a property that the blueprint does not have any more
- **WHEN** somebody looks at an entity
- **THEN** the rule is not passed, and says that it cannot be checked

#### Scenario: The entity and not the scorecard

- **GIVEN** a caller who may view an entity and may not view scorecards
- **WHEN** they ask for its levels, or filter by one
- **THEN** they learn no level and no name

### Requirement: The numbers of a scorecard

The system MUST say how many entities each level has and how many pass each rule. It MUST count only what the caller may
list, and MUST limit how long it takes and how many run at once.

#### Scenario: Not everything is theirs

- **GIVEN** a caller who may list 3 of 10 entities
- **WHEN** they ask for the numbers
- **THEN** the total is 3

### Requirement: Who writes a scorecard

The system MUST let only administrators and the moderators of the blueprint create, change and delete its scorecards.
Every member MAY read them. A person and an agent with the same rights MUST get the same answer.

#### Scenario: A member

- **WHEN** a member who does not moderate the blueprint changes one
- **THEN** it is forbidden

#### Scenario: Another organization

- **WHEN** somebody asks for the scorecard of another organization
- **THEN** it looks as if it did not exist

### Requirement: The same standard for several blueprints

An administrator SHALL write a group of scorecards for several blueprints, with the same rules or with rules of each one.
Each blueprint SHALL have a scorecard with the levels of the group.

#### Scenario: One standard for two blueprints

- **GIVEN** the blueprints `service` and `library`, both with an owner
- **WHEN** an administrator writes the group `readiness` for both, with the rule "Has an owner"
- **THEN** each one has a scorecard, and the page of an entity of either shows its level in it

#### Scenario: A rule that does not fit

- **GIVEN** a rule about a property that `library` does not have
- **WHEN** an administrator saves the group for both
- **THEN** nothing is saved, and the answer names `library` and the rule

#### Scenario: A blueprint less

- **WHEN** an administrator takes `library` out of the group
- **THEN** its scorecard is deleted, and the one of `service` stays

#### Scenario: A scorecard of a group on its own

- **WHEN** a moderator of `service` changes or deletes the scorecard that the group wrote
- **THEN** it is refused, and the answer says that it belongs to a group

#### Scenario: Who writes a group

- **WHEN** a member, a moderator, or an agent without the role of administrator writes a group
- **THEN** it is refused

#### Scenario: The name is taken

- **GIVEN** a scorecard `service_readiness` that a moderator wrote
- **WHEN** an administrator writes the group `readiness` for `service`
- **THEN** nothing is saved, and the answer names that scorecard
