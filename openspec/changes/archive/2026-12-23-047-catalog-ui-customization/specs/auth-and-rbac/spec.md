# Delta spec: auth-and-rbac

## ADDED Requirements

### Requirement: The Moderator grant covers how a blueprint is shown

A user with a Moderator grant over a blueprint MUST be permitted to change that blueprint's page
layout and its shared views, in addition to the entity-level actions of the grant. The grant MUST NOT
permit a change of the blueprint's definition, of another blueprint's layout or shared views, of
another person's personal views, or of the organization's appearance.

#### Scenario: A moderator changes the layout of a moderated blueprint

- **GIVEN** a `member` whose `moderatedBlueprints` includes `service` only
- **WHEN** they save the layout of `service`, and then the layout of `deployment`
- **THEN** the first is permitted, and the second fails with `AUTH_FORBIDDEN`

#### Scenario: The grant does not reach the definition

- **GIVEN** the same user
- **WHEN** they update the blueprint `service` itself
- **THEN** it fails with `AUTH_FORBIDDEN`
