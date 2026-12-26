## ADDED Requirements

### Requirement: A sync does work for what changed

The system MUST find the entities that did not change by the page, and not with a request for each one. How the objects
are grouped MUST NOT change what a sync writes, deletes or reports.

#### Scenario: Nothing changed, at a bounded cost

- **GIVEN** a sync of 200 repositories that ended well
- **WHEN** another one runs and nothing changed in GitHub or in the catalog
- **THEN** it reports all of them as unchanged, and its transactions and its questions to Cerbos depend on the number of
  pages and not on the number of repositories

#### Scenario: A person changed an entity

- **GIVEN** an entity that a person changed in the catalog after the last sync, in a property that the mapping writes
- **WHEN** the next sync runs, with no change in GitHub
- **THEN** the entity has the value of GitHub again

#### Scenario: A bad object in a group

- **WHEN** an expression fails for one object of a page
- **THEN** only that object is a problem of the run, and the others of the page are written

#### Scenario: The same entity twice in a page

- **GIVEN** an entity of the catalog with the values of the second of two objects that give it
- **WHEN** a sync reads both in one page
- **THEN** the entity has the values of the second one at the end

#### Scenario: Nothing passes from one evaluation to another

- **WHEN** a mapping is evaluated after another one, in the same thread
- **THEN** its result is the one of a new process

#### Scenario: A run that stops in the middle of a page

- **WHEN** the worker is told to stop while entities of a page are being written
- **THEN** the writes under way end, no other one starts, and the next run completes the rest
