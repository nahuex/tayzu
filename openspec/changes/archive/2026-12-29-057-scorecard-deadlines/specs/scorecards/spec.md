# Delta: scorecards

## ADDED Requirements

### Requirement: A rule has a deadline

A rule MAY say how many days there are to repair it. The system MUST count them from when the entity stopped passing the rule, or
from when the deadline was added if it was broken before, and MUST show the date to everybody who sees the entity.

#### Scenario: A rule breaks

- **GIVEN** a rule with 30 days
- **WHEN** a service stops passing it on the 1st of March
- **THEN** its page says that there is time until the 31st of March

#### Scenario: It was already broken

- **GIVEN** a service that does not pass a rule since last year
- **WHEN** somebody adds a deadline of 30 days to the rule
- **THEN** the service has 30 days from now

#### Scenario: It is repaired

- **WHEN** the service passes the rule again
- **THEN** it has no date, and nobody is told

#### Scenario: Another rule changes

- **GIVEN** a service that has 5 days left for a rule
- **WHEN** somebody changes another rule of the same scorecard
- **THEN** it still has 5 days left

### Requirement: What is late is seen

The page of a scorecard MUST list the entities with a date, the first to end at the top, and only the ones that the person can see.

#### Scenario: Not everything is theirs

- **GIVEN** two late services, and a person that can see only one
- **WHEN** they open the page of the scorecard
- **THEN** they see that one, and nothing says that there is another

### Requirement: An exception gives more time

Whoever can edit an entity MAY ask for an exception for a rule with a deadline, with a reason and an end. Another person, that is an
administrator or a moderator of the blueprint, MUST approve it before it has any effect. It MUST NOT change the level.

#### Scenario: More time

- **GIVEN** a service that is late, and an exception of 60 days that waits
- **WHEN** a moderator approves it
- **THEN** the service is not late for 60 days, its level is the same, and the rule says that it has an exception

#### Scenario: Their own

- **GIVEN** an administrator that asked for an exception, or for whom an agent says that it asked
- **WHEN** they try to approve it
- **THEN** they cannot

#### Scenario: Another request

- **GIVEN** a request of 7 days that a moderator is reading
- **WHEN** who asked takes it back and asks for 365, and then the moderator approves
- **THEN** nothing is approved, and the moderator sees that there is another one

#### Scenario: It ends

- **GIVEN** an exception that ends today, and a rule that is still not passed
- **WHEN** its time comes
- **THEN** the service is late, and the workflows that wait for it start

#### Scenario: Another organization

- **WHEN** somebody asks for the exception of an entity of another organization
- **THEN** the answer is the same as for one that does not exist
