# Delta: catalog-core

## ADDED Requirements

### Requirement: A timer ends once

A blueprint MAY have properties that are a timer. When the date of one comes, the system MUST write one change of the entity
that says which timer ended, MUST write it once, and MUST NOT lose it after a stop.

#### Scenario: The date comes

- **GIVEN** an entity with a timer that ends in one minute
- **WHEN** the minute passes
- **THEN** in some seconds there is one change that says that the timer ended, and its version is the same

#### Scenario: Tayzu was stopped

- **GIVEN** a timer that ended while Tayzu was stopped for 30 hours
- **WHEN** it starts again
- **THEN** the change is written, once, and the workflows that wait for it start

#### Scenario: The date changes

- **GIVEN** a timer that ends today
- **WHEN** somebody changes it to tomorrow
- **THEN** nothing happens today

#### Scenario: A date in the past

- **WHEN** somebody writes a timer with a date of an hour ago, and another one of two days ago
- **THEN** the first one ends at once, and the second one never does

### Requirement: Properties that are a page or a link with a text

A property MAY say that its value is a page of another site or the description of an API, and a link MAY have a text. The
system MUST refuse a combination that it cannot show, and an address that is not `http` or `https`.

#### Scenario: A link with a text

- **WHEN** somebody writes a link with the text "Dashboard" and an address that starts with `javascript:`
- **THEN** it is refused at its place

#### Scenario: A page that asks for a sign-in of its own

- **WHEN** somebody saves a blueprint with `specAuthentication`
- **THEN** it is refused, and the answer says why
