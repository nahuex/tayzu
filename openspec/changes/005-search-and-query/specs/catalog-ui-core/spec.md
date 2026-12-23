# Delta spec: catalog-ui-core

## ADDED Requirements

### Requirement: The catalog table can be filtered

A user MUST be able to add, change and remove conditions on the table with the keyboard alone, joined
by all or any, with only the operators that the property accepts and a control for its type. The filter
MUST be in the link, in the part that the browser never sends to the server, and a link MUST show the
same filter to another user, with the entities that user may see. A condition the editor cannot draw MUST be shown and kept, and MUST be removable. If a filter
is not valid any more, the table MUST show no entity and say why, and never the unfiltered list. An
empty result MUST say that the filter matches nothing.

#### Scenario: Filter by an enum

- **GIVEN** a blueprint with an enum `tier`
- **WHEN** a user adds the condition `tier` is one of `critical`
- **THEN** the table shows only those entities, from the first page

#### Scenario: A shared link

- **GIVEN** a URL with a filter by "my teams"
- **WHEN** a user of another team opens it
- **THEN** they see the entities of their own teams

#### Scenario: A property that no longer exists

- **GIVEN** a link with a filter on a property removed from the blueprint
- **WHEN** a user opens it
- **THEN** the table shows no entity, names the problem, and offers to edit or remove the filter

#### Scenario: An advanced condition

- **GIVEN** a view with a nested group, created with the API
- **WHEN** a user adds another condition
- **THEN** the nested group is still part of the filter

#### Scenario: A malformed filter in the URL

- **WHEN** a user opens a URL whose filter is not valid JSON or is too long
- **THEN** the table shows no entity and says that the filter is not valid
