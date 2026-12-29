# Delta: workflows

## ADDED Requirements

### Requirement: A workflow starts with the deadline of a rule

A trigger MAY be about the reminders of the rules of the scorecards, or about the end of their time. The system MUST start the
workflow once for each one, and the cause of the run MUST be whoever broke the rule.

#### Scenario: A reminder

- **GIVEN** a rule with 30 days and a reminder 7 days before, and a workflow that writes in a chat
- **WHEN** a service has 7 days left
- **THEN** the workflow runs once, with the service, the rule and the date

#### Scenario: Repaired in time

- **GIVEN** a service that passes the rule again with 8 days left
- **WHEN** the day of the reminder comes
- **THEN** nothing starts

#### Scenario: Tayzu was stopped

- **GIVEN** two reminders that passed while Tayzu was stopped
- **WHEN** it starts again
- **THEN** the workflow runs once for both
