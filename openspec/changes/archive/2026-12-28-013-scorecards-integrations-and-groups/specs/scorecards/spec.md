# Delta: scorecards

## ADDED Requirements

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
