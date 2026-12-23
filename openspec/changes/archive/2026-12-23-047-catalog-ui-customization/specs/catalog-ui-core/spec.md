# Delta spec: catalog-ui-core

## ADDED Requirements

### Requirement: The catalog pages follow the layout and the active view

The table MUST show the columns, the order and the sort of the active saved view, else of the
blueprint's layout, else every column in the authored order. The entity page MUST show the properties
of the layout in its order, and MUST let the user show the hidden ones. The active view MUST be in
the URL, and a view that does not exist MUST fall back to the layout with a notice. A user MUST be
able to show, hide and move columns with the keyboard alone, and to keep the result as a view.
A column the user hides MUST change what is shown only, never what the API is allowed to return.

#### Scenario: A layout hides a column

- **GIVEN** a layout that hides `url` and puts `tier` first
- **WHEN** a user opens the table with no view
- **THEN** `tier` is the first column and `url` is not shown

#### Scenario: A link with a view

- **GIVEN** a shared view that sorts by update time
- **WHEN** another user of the tenant opens the table's URL with that view
- **THEN** the table shows that view's columns and sort

#### Scenario: A link with someone else's personal view

- **WHEN** a user opens a URL with a personal view that is not theirs
- **THEN** the table uses the layout and says that the view does not exist

#### Scenario: Reorder with the keyboard

- **WHEN** a user opens the column menu and moves `language` up with the keyboard
- **THEN** the column moves, and the new position is announced to assistive technology

### Requirement: Icons and enum colors are drawn from fixed sets

The app MUST draw a blueprint's, an entity's and a property's icon from a fixed library that is part
of the build. A name the library does not have MUST show a default icon. An enum value with a color
MUST be shown as a label in that color, with its text always present, and every color MUST meet the
WCAG 2.2 AA contrast in both themes.

#### Scenario: An unknown icon name

- **GIVEN** a blueprint whose `icon` is `not-an-icon`
- **WHEN** the sidebar shows it
- **THEN** the default icon is drawn, and no request leaves the page for it

#### Scenario: A colored enum value

- **GIVEN** a property with `enumColors` `{ "high": "red" }`
- **WHEN** the table and the entity page show the value `high`
- **THEN** both show the text `high` in a red label
