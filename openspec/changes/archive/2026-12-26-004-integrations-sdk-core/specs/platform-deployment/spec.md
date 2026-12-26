# Delta spec: platform-deployment

## ADDED Requirements

### Requirement: The worker of integrations

The infrastructure MUST define the worker as a Container App of the same image, without ingress, with its own
identity, its own database role and only the secrets that it needs. The API MUST work when the worker is stopped.

#### Scenario: What the worker can reach

- **WHEN** the infrastructure is planned
- **THEN** the worker has no ingress and no secret of sessions, email or migrations

#### Scenario: What its database role can reach

- **WHEN** the role `tayzu_integrations` reads a table of the catalog or of the authentication
- **THEN** PostgreSQL refuses it

#### Scenario: A stopped worker

- **GIVEN** a stopped worker
- **WHEN** an administrator asks for a sync
- **THEN** the sync waits, and starts when the worker is back
