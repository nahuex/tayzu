# catalog-ui-customization Specification

## Purpose
How an organization and its users change the way the catalog is shown, without changing the catalog's
data: page layouts, saved views and the organization's appearance.

## Requirements

### Requirement: Each blueprint has one page layout

The system MUST store at most one layout for each blueprint of a tenant. It MUST hold the table's
columns in order, each shown or hidden, the table's default sort, the properties of the entity page
in order, each shown or hidden, and whether empty properties are hidden. A column or property the
blueprint does not have MUST be rejected when the layout is written. Reading a layout MUST be allowed
to whoever may view the blueprint. Writing or resetting it MUST be allowed to an administrator and
to a moderator of that blueprint. A write MUST carry the version it was based on and MUST fail
when another write came first. Deleting the blueprint MUST delete its layout.

#### Scenario: A moderator sets the layout

- **GIVEN** a `member` whose `moderatedBlueprints` includes `service`
- **WHEN** they save a layout for `service`
- **THEN** it is stored, and every user of the tenant sees it

#### Scenario: A member cannot set the layout

- **GIVEN** a `member` who does not moderate `service`
- **WHEN** they save a layout for `service`
- **THEN** it fails with `AUTH_FORBIDDEN`

#### Scenario: Two writes from the same version

- **WHEN** two administrators save a layout based on the same version
- **THEN** the second one fails with `CATALOG_VERSION_CONFLICT` and the first one stays

#### Scenario: A property removed from the blueprint

- **GIVEN** a layout that names a property the blueprint no longer has
- **WHEN** the layout is read
- **THEN** that property is left out, and a property the layout does not know comes last and is shown

### Requirement: Users save table views

A user MUST be able to create, rename, change and delete personal views of a blueprint's table. A view
holds a name, the columns in order, the sort, the page size and an optional filter, and no other data. The
filter MUST be valid for the blueprint when the view is saved, and MUST be returned as it was saved. A personal view
MUST be visible to its owner only: for anyone else, an administrator included, it MUST look exactly
like a view that does not exist. An administrator and a moderator of the blueprint MUST be able to
create, change and delete shared views, which every user of the tenant who may view the blueprint
can read. The number of views MUST be limited for each owner and blueprint, and for the shared views
of a blueprint. Deleting the blueprint MUST delete
its views. The personal views of a disabled user MUST be kept, visible to nobody, and be theirs again
if the user is enabled.

#### Scenario: A personal view of another user is not found

- **GIVEN** a personal view of user `a`
- **WHEN** user `b`, a moderator of the blueprint or an administrator reads, changes or deletes it by
  its id
- **THEN** it fails with `CATALOG_NOT_FOUND`, exactly like an id that does not exist

#### Scenario: A list never shows another person's view

- **GIVEN** personal views of users `a` and `b`, and a shared view, of one blueprint
- **WHEN** `b`, or an administrator, lists the views of the blueprint
- **THEN** the list holds the shared view and their own, and nothing of `a`

#### Scenario: A moderator of another blueprint

- **GIVEN** a `member` who moderates `service` only, and a shared view of `deployment`
- **WHEN** they change that view
- **THEN** it fails with `AUTH_FORBIDDEN`

#### Scenario: A member cannot share a view

- **GIVEN** a `member` who does not moderate the blueprint
- **WHEN** they create a shared view, or share a copy of a personal one
- **THEN** it fails with `AUTH_FORBIDDEN`

#### Scenario: The limit of views

- **GIVEN** a user with the maximum number of personal views of a blueprint
- **WHEN** they create one more
- **THEN** it fails with `CATALOG_LIMIT_EXCEEDED`, also when two requests arrive at the same time

#### Scenario: A disabled user

- **GIVEN** a user with personal views and one shared view they created
- **WHEN** the user is disabled, and later enabled again
- **THEN** the shared view stays available meanwhile, and the personal ones are theirs again

#### Scenario: A view with a filter

- **GIVEN** a shared view with a filter by "my teams"
- **WHEN** two users of different teams open it
- **THEN** each sees the entities of their own teams, with the view's columns and sort

#### Scenario: A filter that is not valid

- **WHEN** a user saves a view whose filter names a property the blueprint does not have
- **THEN** it fails with `CATALOG_VALIDATION_FAILED` and nothing is saved

#### Scenario: The blueprint changes later

- **GIVEN** a view with a filter on `tier`
- **WHEN** `tier` is removed from the blueprint and the view is read
- **THEN** the view still has its filter, and a search with it fails with `CATALOG_VALIDATION_FAILED`

### Requirement: The organization sets its appearance

The system MUST store for each tenant an optional display name, an optional icon name and an optional
announcement banner with a localized plain text, a level and an optional end time. Every signed-in
user of the tenant MUST be able to read it, and only an administrator MUST be able to change it. The
banner MUST be shown as plain text, never as a link or as markup.

#### Scenario: An administrator publishes a banner

- **WHEN** an administrator saves a banner of level `warning` with a text in `en`
- **THEN** every user of the tenant sees it in the app, in `en` also when their locale is `es`

#### Scenario: A banner past its end time

- **GIVEN** a banner whose end time has passed
- **WHEN** a user opens the app
- **THEN** no banner is shown

#### Scenario: A banner with an address or markup

- **WHEN** a banner's text holds `https://example.com` or `<b>now</b>`
- **THEN** it is shown as the same characters, with no link and no formatting

#### Scenario: A member cannot change the appearance

- **WHEN** a `member` saves the appearance
- **THEN** it fails with `AUTH_FORBIDDEN`

### Requirement: Customization follows the same path and isolation as the catalog

Every operation of this capability MUST go through the catalog's operation pipeline, be authorized by
Cerbos before any change is made, and behave the same for a person, an agent and an integration. Data
of another tenant MUST look exactly like data that does not exist. Every change MUST emit the audit
log event. Names, banner texts and the display name MUST never reach a span, a metric, a log or
an error.

#### Scenario: Another tenant's customization is not found

- **GIVEN** a layout, a shared view and an appearance of tenant `t1`
- **WHEN** a user of tenant `t2` asks for them by the same identifiers
- **THEN** each answer is the one for something that does not exist

#### Scenario: Free text never reaches telemetry

- **WHEN** a view, a banner or a display name holds a marker text, and the operation succeeds or fails
- **THEN** the marker appears in no span, metric, log or error response
