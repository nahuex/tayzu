# Delta for catalog-ui-core

## ADDED Requirements

### Requirement: What waits for a person

The web MUST show to each person the steps of workflows that wait for their answer, with the text, the form and the buttons of
each one, and MUST NOT show the ones that they may not answer. It MUST work with the keyboard and in both languages.

#### Scenario: Somebody approves

- **GIVEN** a member with one step that waits for them
- **WHEN** they open _Workflows_, fill in the form and choose _Approve_
- **THEN** the page says that the answer was saved, and the step is not in the list any more

#### Scenario: Somebody was faster

- **WHEN** a person answers a step that ended in the meantime
- **THEN** the page says that it ended, and the list is read again

#### Scenario: Nothing waits

- **WHEN** nothing waits for the person
- **THEN** the page has no such section, and the navigation shows no number

#### Scenario: The answers of a run

- **WHEN** somebody who may see a run opens it after an approval
- **THEN** it shows who answered, with what and when, and links to the runs that it called
