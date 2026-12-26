# Delta spec: auth-and-rbac

## ADDED Requirements

### Requirement: Only administrators manage integrations

The system MUST allow the operations of an integration to administrators only, with the kind `integration`.
Connecting, changing a mapping and disconnecting MUST need a verification from the last 5 minutes for a person.

#### Scenario: A member opens the integrations

- **WHEN** a member lists or reads integrations
- **THEN** it fails with `AUTH_FORBIDDEN`

#### Scenario: An old session

- **GIVEN** an administrator whose last verification was 10 minutes ago
- **WHEN** they disconnect an integration
- **THEN** it fails with `AUTH_STEP_UP_REQUIRED`

#### Scenario: An integration of another organization

- **WHEN** an administrator reads an integration that exists only in another organization
- **THEN** it fails with `CATALOG_NOT_FOUND`, exactly as one that does not exist

### Requirement: The webhook is public and signed

The route that receives GitHub's events MUST NOT use a session or a credential of Tayzu. It MUST check the
signature before it reads the body, MUST have its own limits of size and of requests, and MUST answer the same
for an installation that is known and for one that is not.

#### Scenario: A session on the webhook

- **WHEN** a request with an administrator's cookie and no signature arrives
- **THEN** it is answered `401`

#### Scenario: Too many events of one installation

- **WHEN** an installation sends more events than its limit
- **THEN** the rest is refused with `429`, and the events of other installations are accepted

#### Scenario: An installation that nobody connected

- **WHEN** a signed event names an unknown installation
- **THEN** the answer is the same `202`
