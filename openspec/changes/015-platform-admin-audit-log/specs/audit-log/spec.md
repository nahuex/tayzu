# Delta: audit-log

## ADDED Requirements

### Requirement: Each change of the configuration leaves a record

A change of a blueprint, an entity, a permission, a layout, a shared view, the appearance, a scorecard, an exception, a workflow, an
integration, a person, an invitation, a service account or a credential MUST leave one record: who did it and on behalf of whom, when,
the action, the resource, and the values before and after. A record MUST NOT be changed, and MUST NOT have a secret.

#### Scenario: A permission

- **WHEN** an administrator adds a team to the list of a blueprint
- **THEN** the log has who, when, and the list before and after

#### Scenario: A change that fails

- **WHEN** a change is refused, or its transaction fails
- **THEN** there is no record

#### Scenario: A secret

- **WHEN** an administrator changes the value of a secret of a workflow
- **THEN** the record has the name of the secret, and no value

#### Scenario: A workflow writes an entity

- **WHEN** a run changes an entity
- **THEN** the record says that the workflow did it

#### Scenario: A token in a webhook

- **WHEN** an administrator writes a token by hand in a header of a workflow
- **THEN** the record says that the header changed, and does not have what it says

### Requirement: Administrators read the log of the organization

An administrator MUST be able to read the log, newest first, and filter it by kind, person, action, blueprint, resource and dates.
Anybody else MUST be refused. A record of another organization MUST never be in it.

#### Scenario: A member

- **WHEN** a member asks for the log
- **THEN** it is refused

#### Scenario: What somebody did in a week

- **WHEN** an administrator filters by a person and two dates
- **THEN** they see only what that person changed between them, whatever the kind

#### Scenario: Something changes while they read

- **GIVEN** an administrator on the first page
- **WHEN** new records are written and they ask for the next page
- **THEN** no record is repeated or missing

### Requirement: The history of an entity

Whoever can see an entity MUST be able to see its changes since it was created, with what was there before. The answer MUST NOT have the
email of who did it. The history of a person MUST be only for administrators.

#### Scenario: Who changed the tier

- **WHEN** a member opens the history of a service
- **THEN** they see who changed `tier`, when, and its value before and after

#### Scenario: An entity of another organization

- **WHEN** somebody asks for the history of an entity of another organization
- **THEN** the answer is the same as for one that does not exist

#### Scenario: A person

- **WHEN** a member asks for the history of a person
- **THEN** it is refused, and an administrator gets it

#### Scenario: The same identifier twice

- **GIVEN** an entity that was deleted, and another one with its identifier
- **WHEN** somebody opens the history of the second
- **THEN** it starts when the second was created
