# Delta spec: catalog-ui-customization

## MODIFIED Requirements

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
