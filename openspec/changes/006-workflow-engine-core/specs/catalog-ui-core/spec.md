# Delta spec: catalog-ui-core

## ADDED Requirements

### Requirement: The Workflows pages

The web MUST have a page with the workflows that the person can launch, a form for the inputs of each, and their runs with
the state of each node. For administrators it MUST also have the definition in JSON and the secrets.

#### Scenario: Launch and follow

- **WHEN** a member opens a workflow, fills in the form and launches it
- **THEN** they see the run and each node as it advances, until it ends

#### Scenario: Nothing to launch

- **WHEN** a member who can launch nothing opens the page
- **THEN** it says so, and does not name any workflow

#### Scenario: An input with an error

- **WHEN** an input is wrong
- **THEN** the form says it next to the input and keeps the rest

#### Scenario: A definition with an error

- **WHEN** an administrator saves a definition with an error
- **THEN** the page shows it at its line and keeps the text

#### Scenario: A run that failed

- **WHEN** a run failed
- **THEN** the page says in words which node and why, without the value of any secret

#### Scenario: A secret

- **WHEN** an administrator saves a secret
- **THEN** the page never shows its value again, and offers to replace or delete it
