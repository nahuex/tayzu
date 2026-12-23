# Delta spec: catalog-core

## ADDED Requirements

### Requirement: A request names its target once

A field that the address of a request names MUST NOT be accepted in its body or in its query, not even with
the same value. The catalog MUST refuse such a request before it authorizes it, so that the address, the
access log and the target of the operation are always the same.

#### Scenario: The body names another target

- **GIVEN** the teams `payments` and `ledger`
- **WHEN** an administrator sends a deletion to the address of `payments` with `ledger` in the body
- **THEN** it is refused with a validation error, and both teams are still there

#### Scenario: The query names another target

- **WHEN** a caller reads a blueprint with the identifier of another one in the query
- **THEN** it is refused with a validation error
