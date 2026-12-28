# Delta: catalog-ui-core

## ADDED Requirements

### Requirement: A run is managed from its page

The page of a run SHALL offer to cancel it, to try it again and to run it again, each one only when it can be done. It
SHALL ask before it cancels or tries again, and SHALL say which steps are repeated.

#### Scenario: Cancel it

- **GIVEN** the page of a run that is under way
- **WHEN** its launcher presses "Cancel" and confirms
- **THEN** the page says "Cancelling" and then "Cancelled", with no reload, and a screen reader hears it

#### Scenario: A step that may have arrived

- **GIVEN** a run that failed while a request went out
- **WHEN** its launcher presses "Try again"
- **THEN** the question names the step, and says that its request can arrive twice

#### Scenario: The same inputs

- **GIVEN** a run that ended, and a form that has a field more since then
- **WHEN** its launcher presses "Run again"
- **THEN** the form has the values of that run, the new field is empty, and nothing is launched until they press "Run"

#### Scenario: What a job says

- **GIVEN** a step that waits, with lines of log
- **WHEN** a person opens them and writes a word
- **THEN** only the lines with that word are listed, and each one has its time and its level

### Requirement: The runs of an entity are on its page

The page of an entity SHALL have a tab with the runs that changed it.

#### Scenario: One with none

- **GIVEN** an entity that no workflow changed
- **WHEN** a person opens the tab
- **THEN** it says so
