# teams-and-membership Specification

## Purpose
Create, rename and delete the teams of an organization and put people in them, from the organization
settings and the API, so that team ownership and "My teams" work. Only administrators change teams,
every member sees them, and a team that owns entities cannot be deleted.

## Requirements

### Requirement: Administrators manage teams

The system MUST let an administrator create a team with an identifier and a title, change its title and
description, and delete it. The identifier MUST be unique in the organization and MUST NOT change. Any
other caller MUST be refused with `AUTH_FORBIDDEN`, and every member MUST be able to see the teams.

#### Scenario: A new team

- **WHEN** an administrator creates the team `payments`
- **THEN** every member of the organization sees it in the catalog, and it has no members

#### Scenario: An identifier in use

- **GIVEN** the team `payments`
- **WHEN** an administrator creates another `payments`
- **THEN** it fails with `CATALOG_ALREADY_EXISTS`

#### Scenario: A member tries to create a team

- **WHEN** a member creates a team
- **THEN** it fails with `AUTH_FORBIDDEN` and no team exists

#### Scenario: Two changes at once

- **GIVEN** two administrators with the same version of a team
- **WHEN** both change its title
- **THEN** the second fails with `CATALOG_VERSION_CONFLICT`

#### Scenario: A team of another organization

- **WHEN** an administrator changes a team that exists only in another organization
- **THEN** it fails with `CATALOG_NOT_FOUND`, exactly as a team that does not exist

### Requirement: Administrators decide who is in a team

The system MUST let an administrator add a person to a team and remove them. A person MUST be able to be
in several teams. A change MUST apply from the person's next request, without a new sign-in. A change of
membership MUST NOT lose another change of the same person made at the same time. Service accounts and
disabled people MUST NOT be added. Repeating a change MUST succeed without effect.

#### Scenario: Access follows the membership

- **GIVEN** an entity owned by `payments` and a signed-in member who is in no team
- **WHEN** an administrator adds them to `payments`
- **THEN** their next request can update the entity, and after they are removed it fails with `AUTH_FORBIDDEN`

#### Scenario: My teams

- **GIVEN** a person in `payments`
- **WHEN** they filter by `$team` `in` their teams
- **THEN** they get the entities of `payments`

#### Scenario: A member adds themselves

- **WHEN** a member adds themselves to a team
- **THEN** it fails with `AUTH_FORBIDDEN` and their teams do not change

#### Scenario: A service account

- **WHEN** an administrator adds a service account to a team
- **THEN** it fails with `CATALOG_VALIDATION_FAILED`

#### Scenario: A disabled person

- **GIVEN** a disabled person in `payments`
- **WHEN** an administrator adds them to `platform`, and then removes them from `payments`
- **THEN** the first fails with `CATALOG_VALIDATION_FAILED` and the second succeeds

#### Scenario: At the same time as a change of status

- **WHEN** one administrator disables a person while another adds them to a team
- **THEN** no successful change is lost

#### Scenario: A person deleted in between

- **WHEN** a person is deleted while an administrator adds them to a team
- **THEN** the person does not exist afterwards

#### Scenario: Too many teams

- **GIVEN** a person in 50 teams
- **WHEN** an administrator adds them to one more
- **THEN** it fails with `CATALOG_LIMIT_EXCEEDED`

### Requirement: Deleting a team never opens what it owns

The system MUST refuse to delete a team while a relation other than membership names it. Deleting a team
MUST remove it from its members in the same transaction.

#### Scenario: A team that owns entities

- **GIVEN** an entity owned by `payments`
- **WHEN** an administrator deletes `payments`
- **THEN** it fails with `CATALOG_REFERENCE_VIOLATION`, and the team, its members and the owner do not change

#### Scenario: The refusal names no person

- **GIVEN** `payments` with two members and an entity it owns
- **WHEN** an administrator deletes it
- **THEN** the error counts and names the entity only, and has no email

#### Scenario: A team with members only

- **GIVEN** `payments` with two members and nothing owned
- **WHEN** an administrator deletes it
- **THEN** the team is gone and neither person has it

#### Scenario: An entity gets the team while it is deleted

- **WHEN** a team is deleted while someone makes it the owner of an entity
- **THEN** one of the two fails, and no entity is left without the owner it asked for

### Requirement: Changes of access are verified and recorded

Adding and removing a member and deleting a team MUST need a recent step-up verification of a person.
Each one that changes something MUST emit a security event with who did it, the team and the person's
internal id. No signal, error or address MUST contain a name, an email, a title or a description.

#### Scenario: No recent verification

- **GIVEN** an administrator whose last verification was more than 5 minutes ago
- **WHEN** they add a person to a team
- **THEN** it fails with `AUTH_STEP_UP_REQUIRED` and nothing changes

#### Scenario: The event of a change

- **WHEN** an administrator adds a person to a team, twice
- **THEN** exactly one `catalog.security.team_membership_changed` is logged, without the email
