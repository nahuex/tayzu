# Delta spec: org-deletion-and-data-retention

## ADDED Requirements

### Requirement: The data of workflows expires and is purged

The purge of an organization MUST delete its workflows, versions, triggers, runs, cursor and secrets. A run MUST be deleted
90 days after it ends. From the moment an organization is deleted, its workflows MUST NOT execute.

#### Scenario: The purge of an organization

- **GIVEN** a deleted organization with workflows, runs and secrets
- **WHEN** the purge runs
- **THEN** no row of them is left, and those of other organizations are intact

#### Scenario: An organization that is being deleted

- **GIVEN** a run that waits for a report, and a schedule
- **WHEN** the organization is deleted
- **THEN** the report does not continue the run, and the schedule starts nothing

#### Scenario: An old run

- **GIVEN** a run that ended 91 days ago
- **WHEN** the worker cleans
- **THEN** it is gone, and what it wrote stays in the history of the catalog
