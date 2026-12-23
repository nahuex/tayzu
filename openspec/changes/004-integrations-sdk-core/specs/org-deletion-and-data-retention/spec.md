# Delta spec: org-deletion-and-data-retention

## ADDED Requirements

### Requirement: The data of integrations expires and is purged

The purge of an organization MUST delete its integrations, their runs, their records of entities and the stored
events of their installations. A stored event MUST NOT hold the body that GitHub sent, and MUST be deleted after 7
days. A run MUST be deleted after 30 days.

#### Scenario: The purge of an organization

- **GIVEN** a deleted organization with a connected GitHub and events that are waiting
- **WHEN** the purge runs
- **THEN** no row of its integrations is left, and those of other organizations are intact

#### Scenario: An old event

- **GIVEN** an event stored 8 days ago and a run of 31 days ago
- **WHEN** the worker cleans
- **THEN** both are gone

#### Scenario: What an event keeps

- **WHEN** the event of a pull request is stored
- **THEN** no title, text, login or address of it is in the database
