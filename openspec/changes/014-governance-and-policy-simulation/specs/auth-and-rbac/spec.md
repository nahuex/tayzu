# Delta: auth-and-rbac

## ADDED Requirements

### Requirement: A blueprint has its own permissions

An administrator MAY say who registers, who changes and who deletes the entities of a blueprint, by role, team, person or owning
team. Each list MUST replace the general rule for that action, and an action without a list MUST keep it. Administrators and the
moderators of the blueprint MUST always be able to. The same rules MUST apply to people, service accounts and agents.

#### Scenario: Only one team registers

- **GIVEN** a blueprint whose list to register has the team `platform`
- **WHEN** a member of another team registers an entity
- **THEN** it is refused, and nothing is written

#### Scenario: Nothing was said

- **GIVEN** a blueprint with a list to register and none to change
- **WHEN** a member changes an entity that has no owner
- **THEN** it is changed, as before

#### Scenario: A locked entity

- **GIVEN** a list that lets a person change the entities of a blueprint
- **WHEN** they change one that is locked
- **THEN** it is refused

#### Scenario: Another organization

- **WHEN** somebody asks for the permissions of a blueprint of another organization
- **THEN** the answer is the same as for one that does not exist

### Requirement: A property has its own list

A property or a relation MAY have a list of its own. Only who is in it MUST be able to change its value, also when the entity is
registered. Who is only in that list MUST be able to change that value and nothing else.

#### Scenario: A property that is protected

- **GIVEN** a service that a person can change, and a list for `tier` without them
- **WHEN** they change `tier` and the description together
- **THEN** it is refused, neither of them changes, and the answer names `tier`

#### Scenario: It did not change

- **WHEN** the same person sends the whole service with the same `tier` and another description
- **THEN** it is changed

#### Scenario: Only that property

- **GIVEN** a person that cannot change a service, and is in the list of its `oncall`
- **WHEN** they change only `oncall`
- **THEN** it is changed

### Requirement: The reason of a permission

An administrator MUST be able to ask what a person can do with a blueprint or with an entity, and which rule decides each answer.
They MAY ask it for permissions that are not saved. The answer MUST come from the same policy as the real decision, and asking
MUST NOT change anything.

#### Scenario: Why not

- **GIVEN** a member that is not in the list to change a blueprint
- **WHEN** an administrator asks what they can do with one of its entities
- **THEN** the answer says that they cannot change it because they are not in the list

#### Scenario: Before saving

- **GIVEN** permissions that an administrator is writing
- **WHEN** they ask for a person
- **THEN** the answer is the one that they would have after saving, and the saved ones are the same

#### Scenario: Somebody who is not an administrator

- **WHEN** a member asks what another person can do
- **THEN** it is refused
