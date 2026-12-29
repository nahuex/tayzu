# Delta: workflows

## ADDED Requirements

### Requirement: The graph of a run

A run SHALL give the steps of the version of its workflow that it uses, with their title and type, and how they are
connected, to who can see the run. It SHALL give only the steps that its trigger leads to, and SHALL NOT give their
configuration.

#### Scenario: The workflow changed after

- **GIVEN** a run of version 2 of a workflow that now has version 3
- **WHEN** its launcher opens it
- **THEN** the graph is the one of version 2

#### Scenario: A member who launched it

- **GIVEN** a workflow with a webhook that uses a secret, and a member who launched it
- **WHEN** the member reads the run
- **THEN** the graph has the title of the webhook, and neither its address nor the name of the secret

#### Scenario: Somebody who may not see the run

- **WHEN** they ask for the run
- **THEN** the answer is the same as for one that does not exist

#### Scenario: A workflow with another way to start

- **GIVEN** a workflow with a form for members and another one only for administrators, each with its own steps
- **WHEN** a member reads the run that they started with the first one
- **THEN** the graph has neither the second form nor the steps that only it leads to
