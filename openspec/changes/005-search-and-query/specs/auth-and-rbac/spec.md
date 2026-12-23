# Delta spec: auth-and-rbac

## ADDED Requirements

### Requirement: The context names the caller's user entity

For a session, the host MUST put the identifier of the caller's `_user` entity in the catalog context,
when that entity exists. It MUST come from the verified session and never from the request. For a
machine credential, a service account included, it MUST be absent. It MUST NOT be sent to Cerbos or to telemetry.

#### Scenario: A session

- **GIVEN** a signed-in user with a `_user` entity
- **WHEN** the host resolves the context
- **THEN** the context names that entity

#### Scenario: A value in the request

- **WHEN** a request carries a user identifier in a header, the query or the body
- **THEN** the context does not change

#### Scenario: A machine

- **WHEN** a machine credential is resolved
- **THEN** the context names no user entity
