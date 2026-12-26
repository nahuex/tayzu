# Delta spec: catalog-core

## ADDED Requirements

### Requirement: A workflow is a type of actor

The catalog MUST accept `workflow` as a type of actor, with the workflow and the run in its id, and MUST let it act on behalf
of the principal who launched it. No external credential MUST give that type.

#### Scenario: A workflow in the history

- **WHEN** a workflow writes an entity
- **THEN** the entity and its change event have the actor `workflow` with `<workflow>:<run>`, and who launched it if somebody did

#### Scenario: A credential that asks for it

- **WHEN** a credential is created or used with the type `workflow`
- **THEN** it is refused

#### Scenario: A reserved blueprint

- **WHEN** the actor `workflow` writes an entity of a blueprint that starts with `_`
- **THEN** it fails with `CATALOG_RESERVED_IDENTIFIER`
