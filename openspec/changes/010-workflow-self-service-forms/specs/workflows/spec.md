# Delta: workflows

## ADDED Requirements

### Requirement: A form answers to what is written

A field of a form MAY be hidden, disabled, read-only or filled in by an expression over the fields before it, and a form
MAY have rules over several fields. The system MUST evaluate them again at the launch, and MUST NOT start a run with a
form that is not good or that could not be evaluated.

#### Scenario: A field that does not apply

- **GIVEN** a form where "Reason" is only visible when "Environment" is production
- **WHEN** somebody launches it for staging and sends a reason
- **THEN** the launch is refused at "Reason", and there is no run

#### Scenario: Two values that do not fit

- **GIVEN** a rule that says that the maximum is not less than the minimum
- **WHEN** somebody launches it with a maximum of 1 and a minimum of 3
- **THEN** they get the message of the rule, and there is no run

#### Scenario: An expression that fails

- **WHEN** an expression of the form gives an error or does not end
- **THEN** there is no run, and the answer says at which field and never which expression

#### Scenario: A slow form of another organization

- **WHEN** the form of an organization uses all of its time
- **THEN** the forms and the launches of the others do not wait for it

#### Scenario: In a step that waits for people

- **WHEN** an administrator writes a rule in the form of an `INPUT` node
- **THEN** the save is refused at its place, and nothing is accepted that would not be applied

#### Scenario: Somebody who may not launch it

- **WHEN** they ask for the form
- **THEN** the answer is the same as for a workflow that does not exist

### Requirement: A list of entities can have a filter

A field that names an entity MAY have a filter, whose values MAY come from the fields before it. The system MUST refuse a
launch with an entity that does not pass it.

#### Scenario: The environments of a service

- **GIVEN** a form where "Environment" only takes the ones of the service that was chosen
- **WHEN** somebody launches it with an environment of another service
- **THEN** the launch is refused at "Environment"

#### Scenario: A filter with no value

- **WHEN** the value of the filter is missing or could not be worked out
- **THEN** the list is empty, and a launch with any entity is refused

### Requirement: A workflow says where it is offered

A trigger MAY say that it is offered on an entity, or when an entity of a blueprint is created. Being offered MUST NOT let
anybody launch it.

#### Scenario: On the page of an entity

- **GIVEN** a workflow that is offered on services and that only leads launch
- **WHEN** a member who is not a lead asks for the workflows of a service
- **THEN** it is not there
