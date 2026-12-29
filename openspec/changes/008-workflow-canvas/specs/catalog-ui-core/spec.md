# Delta: catalog-ui-core

## ADDED Requirements

### Requirement: Writing a workflow on a canvas

The app SHALL let administrators write a whole workflow as a graph, with the same result as with its JSON. What the graph
does not know SHALL stay as it was. Everything SHALL be possible with only a keyboard.

#### Scenario: From nothing

- **WHEN** an administrator adds a form, a condition and a webhook, connects them, fills them in and saves
- **THEN** the workflow exists, and its JSON has the three steps and their connections

#### Scenario: Both views

- **GIVEN** a workflow whose JSON has a field that the canvas does not know
- **WHEN** somebody changes a title on the canvas and opens the JSON
- **THEN** only the title is different

#### Scenario: A mistake

- **WHEN** the server refuses the address of a webhook
- **THEN** its step is marked, and its panel says what is wrong with the address

#### Scenario: With no mouse

- **WHEN** somebody uses only the keyboard
- **THEN** they can add, connect, fill in and delete a step, undo it, and save

### Requirement: Seeing the way of a run

The page of a run SHALL show its graph, with the state of each step and the connections that it followed. The state SHALL
NOT be only a color.

#### Scenario: A condition

- **GIVEN** a run whose condition chose one of two ways
- **WHEN** somebody opens it
- **THEN** the steps of the other way say that they were not done

#### Scenario: While it goes on

- **WHEN** a step ends
- **THEN** its state changes on the graph with no reload
