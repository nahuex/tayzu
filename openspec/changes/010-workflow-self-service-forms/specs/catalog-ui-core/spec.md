# Delta: catalog-ui-core

## ADDED Requirements

### Requirement: Launching from where the work is

The page of an entity SHALL offer the workflows for it that the person may launch, with the entity filled in. A form SHALL
follow what is written, and a form with several pages SHALL check each one before the next.

#### Scenario: From a service

- **GIVEN** a member on the page of a service, and a workflow that is offered on services
- **WHEN** they choose it in "Actions"
- **THEN** the form opens with that service, and they can launch it from there

#### Scenario: A field that appears

- **WHEN** somebody chooses production, and "Reason" becomes visible
- **THEN** it is after the field that they changed, the focus does not move, and a screen reader says that there is a new
  field

### Requirement: A link to a form that is filled in

A person SHALL be able to share a link that fills in a form. Opening it SHALL NOT launch anything, and its values SHALL
NOT be sent to a server until somebody uses the form.

#### Scenario: Somebody opens it

- **WHEN** a person opens a link with values
- **THEN** the page shows them and asks before filling in the form, and nothing is launched

### Requirement: Writing a form without JSON

An administrator SHALL be able to add, order and describe the fields of a form, its pages and its rules without writing
JSON.

#### Scenario: Only the keyboard

- **WHEN** an administrator adds two fields and changes their order with only the keyboard
- **THEN** the form has them in that order
