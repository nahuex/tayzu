# Delta spec: auth-and-rbac

## ADDED Requirements

### Requirement: The system blueprints hold the membership of teams

`_user` MUST have a relation `teams`, to any number of `_team` entities, and it MUST be the only source of
a person's teams. New organizations MUST have it from the start, and the backfill MUST add it to the
others without a change to their people. Only the operations on teams MUST write it.

#### Scenario: A new organization

- **WHEN** an organization is created
- **THEN** its `_user` blueprint has the relation `teams` to `_team`

#### Scenario: An organization from before this change

- **GIVEN** an organization whose `_user` has no relation `teams`
- **WHEN** the backfill runs twice
- **THEN** the first run adds it, the second changes nothing, and every `_user` entity keeps its properties

#### Scenario: Writing the membership through the entity routes

- **WHEN** an administrator updates the `teams` of a `_user` entity through the catalog API
- **THEN** it fails with `CATALOG_RESERVED_IDENTIFIER`

#### Scenario: Other writes keep the teams

- **GIVEN** a person in `payments`
- **WHEN** their name, role or status changes, or the reconcile job runs
- **THEN** they are still in `payments`

### Requirement: Only a team can own an entity

A relation named `ownerTeam` MUST be single and MUST target `_team`; a blueprint that says otherwise MUST be
refused when it is written. If a stored `ownerTeam` is many or is not an entity of `_team`, the system MUST treat the
entity as owned by a team that nobody belongs to, in every check and in every list.

#### Scenario: An owner with the name of a team

- **GIVEN** a stored blueprint whose `ownerTeam` targets `squad`, and an entity owned by the squad `payments`
- **WHEN** a member of the team `payments` updates it
- **THEN** it fails with `AUTH_FORBIDDEN`, and an administrator can update it

#### Scenario: A new blueprint with another target

- **WHEN** an administrator creates a blueprint whose `ownerTeam` targets `squad`
- **THEN** it fails with `CATALOG_VALIDATION_FAILED` on the path of that relation

#### Scenario: A team with the name of the fixed owner

- **WHEN** a person belongs to a team whose identifier is `_`
- **THEN** that team gives them access to no entity
