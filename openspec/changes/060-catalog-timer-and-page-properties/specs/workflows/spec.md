# Delta: workflows

## ADDED Requirements

### Requirement: A workflow starts when a timer ends

A trigger MAY be about the end of the timers of a blueprint, or of one of them. The system MUST start the workflow once for
each end, and the cause of the run MUST be whoever set the timer.

#### Scenario: An access that ends

- **GIVEN** a workflow that deletes an access when its timer ends
- **WHEN** the date of an access comes
- **THEN** the workflow runs once, and that access is deleted

#### Scenario: Somebody sets a timer to approve their own run

- **GIVEN** a workflow that waits for an approval, and starts when a timer ends
- **WHEN** somebody sets a timer of one second, and then tries to approve the run
- **THEN** they cannot, as if they had launched it

#### Scenario: Through a rule

- **GIVEN** a workflow with an approval that starts when a rule of a scorecard breaks
- **WHEN** the rule breaks because of the end of a timer that somebody set
- **THEN** that person cannot approve the run

#### Scenario: A workflow for any change

- **GIVEN** a workflow that starts with any change of a service
- **WHEN** a timer of a service ends
- **THEN** it does not start
