# Delta spec: platform-deployment

## ADDED Requirements

### Requirement: The worker of workflows

The workflows MUST run in a workload of their own, from the image of the API, without ingress, with its own identity and
database role. Only it MUST have the private key of the secrets of the organizations. The key that signs the tokens of the
reports MUST be used for nothing else.

#### Scenario: What each process receives

- **WHEN** the API receives the private key of the secrets, or the worker of workflows receives a secret of the GitHub App
- **THEN** that process does not start

#### Scenario: What its database role can reach

- **WHEN** the role `tayzu_workflows` reads a definition, an output, the value of a secret or a table of the catalog
  other than the last number of each tenant's sequence
- **THEN** the database denies it

#### Scenario: It does not advance

- **WHEN** the oldest work that is due waits for more than 15 minutes
- **THEN** an alert fires
