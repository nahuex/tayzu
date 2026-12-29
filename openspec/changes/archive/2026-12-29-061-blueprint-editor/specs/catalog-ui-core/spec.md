# Delta: catalog-ui-core

## ADDED Requirements

### Requirement: Writing a blueprint without JSON

An administrator SHALL be able to create a blueprint and change its title, its icon, its properties, its relations, its
status and the properties that Tayzu works out, without writing JSON and only with the keyboard. The app SHALL show the same
definition as JSON, and SHALL keep what its form does not know.

#### Scenario: A new blueprint

- **WHEN** an administrator writes a title, adds a property with two values and a relation, and saves
- **THEN** the blueprint is in the sidebar, and its table has those columns in that order

#### Scenario: A property that Tayzu works out

- **WHEN** they add a mirror and choose its path step by step
- **THEN** the page offers only the relations and the properties that exist, and the value is in the table after the save

#### Scenario: A definition that was written with the API

- **GIVEN** a blueprint with every kind of property
- **WHEN** they open it and change only its title
- **THEN** nothing else of the definition changes

#### Scenario: Somebody who is not an administrator

- **WHEN** a member opens the address of the editor
- **THEN** they do not see it, and the table has no "Edit blueprint"

### Requirement: What a change of a blueprint does is said

The app SHALL say what a save deletes before it is sent, and SHALL show why the server refuses one, next to the field when
there is one. It SHALL NOT lose what is written because of a refusal or a verification.

#### Scenario: Entities that would not be valid

- **WHEN** they make a property required, and two entities have no value
- **THEN** the page lists the two with a link to each one, nothing is saved, and the draft is still there

#### Scenario: A property that a scorecard uses

- **WHEN** they delete it and press "Save"
- **THEN** the page names it and the scorecard, and saves only when they confirm

#### Scenario: Another version

- **WHEN** somebody else saved the blueprint meanwhile
- **THEN** nothing is overwritten, and they can load the new version

#### Scenario: A verification with Visma Connect

- **WHEN** the save asks for it, and they come back from Visma Connect
- **THEN** the page shows what they had written, and does not save it until they press "Save"

### Requirement: Deleting a blueprint in the app

An administrator SHALL be able to delete a blueprint after writing its identifier. One that has entities or that another
blueprint points at SHALL stay, and the app SHALL say why.

#### Scenario: One with entities

- **WHEN** they confirm the deletion of a blueprint with entities
- **THEN** it is not deleted, and the page says that it has entities, with a link to them
