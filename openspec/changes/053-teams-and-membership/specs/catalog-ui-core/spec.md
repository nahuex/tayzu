# Delta spec: catalog-ui-core

## ADDED Requirements

### Requirement: Administrators manage teams in the settings

The web app MUST have a Teams page in the settings for administrators, where they create, change and
delete teams and add and remove people. It MUST NOT be offered to anyone else. It MUST work with the
keyboard alone, at a width of 360 pixels, in both languages and both themes.

#### Scenario: Add a person

- **GIVEN** an administrator on the page of a team
- **WHEN** they search a person by part of the name, choose them and complete the verification
- **THEN** the person is in the list of members

#### Scenario: A team that cannot be deleted

- **GIVEN** a team that owns an entity
- **WHEN** an administrator deletes it
- **THEN** the page says why and names the entity, and the team is still there

#### Scenario: A member opens the address

- **WHEN** a member opens `/settings/teams`
- **THEN** they see the not-found page, and the user menu does not offer it

#### Scenario: Someone else changed the team

- **WHEN** an administrator saves a title over a newer version
- **THEN** the page keeps what they wrote and offers to load the new version
