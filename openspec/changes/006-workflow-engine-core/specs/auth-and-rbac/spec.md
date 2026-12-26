# Delta spec: auth-and-rbac

## ADDED Requirements

### Requirement: Only administrators write workflows and their secrets

The system MUST allow only administrators to create, update, delete and see the definition of a workflow, and to manage
secrets. Writing MUST need a recent verification. Another organization's workflow, run or secret MUST look as if it did
not exist.

#### Scenario: A member

- **WHEN** a member or a machine calls an operation that writes a workflow or a secret
- **THEN** it fails with `AUTH_FORBIDDEN`

#### Scenario: What a member sees of a workflow

- **GIVEN** a workflow that a member may launch
- **WHEN** they list the workflows
- **THEN** they get its title, description and inputs, and nothing of its nodes

#### Scenario: Without a recent verification

- **WHEN** an administrator who verified 10 minutes ago saves a workflow
- **THEN** the system asks for the verification again

#### Scenario: Another organization

- **WHEN** an administrator asks for a workflow, a run or a secret of another organization
- **THEN** it fails with `CATALOG_NOT_FOUND`

### Requirement: A run is seen by who launched it and by administrators

The system MUST show a run, with its inputs and outputs, only to administrators and to who launched it.

#### Scenario: Another member

- **WHEN** a member asks for a run that another person launched
- **THEN** it fails with `CATALOG_NOT_FOUND`, and their list does not have it

#### Scenario: A run that nobody launched

- **WHEN** a member asks for a run that an event or a schedule started
- **THEN** it fails with `CATALOG_NOT_FOUND`

### Requirement: The report of a webhook is public and has a token

The route for the reports of webhooks MUST be public, MUST accept only a token that the system signed, and MUST limit the
requests of each address and the size of the body before it checks the token.

#### Scenario: Without a token

- **WHEN** a request arrives without a token
- **THEN** it answers `401` and the database is not asked

#### Scenario: Too many requests

- **WHEN** an address passes the limit
- **THEN** it answers `429`
