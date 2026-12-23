# Delta spec: org-deletion-and-data-retention

## ADDED Requirements

### Requirement: The data of integrations expires and is purged

The purge of an organization MUST delete its integrations, their runs, their records of entities and the stored
events of their installations. A stored event MUST be deleted when it is processed, and after 7 days in any case. A
run MUST be deleted after 30 days.

#### Scenario: The purge of an organization

- **GIVEN** a deleted organization with a connected GitHub and events that are waiting
- **WHEN** the purge runs
- **THEN** no row of its integrations is left, and those of other organizations are intact

#### Scenario: An event that nobody could process

- **GIVEN** an event stored 8 days ago
- **WHEN** the worker cleans
- **THEN** the event is gone
