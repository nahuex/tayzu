# Spec Delta

## ADDED Requirements

### Requirement: Expired rate-limit records are pruned

A scheduled job MUST delete the shared rate-limit records whose last request is older than the prune
age, seven days, so that the store no longer grows with every distinct key a public route has seen.
The job MUST run as its own database role, which can read only the record identifier and the
last-request time and delete records, and nothing else; it MUST refuse to run as any other role,
MUST refuse to start without telemetry, and MUST delete in bounded batches. It MUST never delete a
record whose last request is within the prune age. The platform MUST refuse to start when any
configured rate-limit or cap window is longer than the prune age, with a message that names only the
variable, so that no record of an open window can be pruned. Each run MUST record the number of
records deleted and its outcome, including a run that stops at its statement cap, with no key value
in any signal.

#### Scenario: Only records older than the prune age are deleted

- **GIVEN** rate-limit records whose last request is six days, seven days and one second, and thirty days old
- **WHEN** the prune job runs
- **THEN** the two older records are deleted, the six-day record remains, and the run's counter records two

#### Scenario: The prune role can do nothing else

- **WHEN** the prune role reads a key or a count, writes a record, or touches any other table
- **THEN** the database refuses it, and no other role can assume the prune role

#### Scenario: The prune job refuses another role

- **WHEN** the prune job is given a connection string for any other database role
- **THEN** it deletes nothing and fails with a fixed message that names no role, user or host

#### Scenario: A window longer than the prune age is refused at startup

- **WHEN** the platform starts with a rate-limit or cap window longer than seven days
- **THEN** startup fails with a message that names only that window's variable

#### Scenario: A large backlog is pruned in batches

- **GIVEN** more expired records than one batch holds
- **WHEN** the prune job runs
- **THEN** every expired record is deleted over several bounded statements, records within the prune age remain, and a run that reaches its statement cap records the capped outcome

#### Scenario: The prune job needs telemetry

- **WHEN** the prune job starts with telemetry disabled or without an OTLP endpoint, under any environment
- **THEN** it exits with an error before it opens a database connection
