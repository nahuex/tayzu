# Delta spec: catalog-ui-core

## ADDED Requirements

### Requirement: The settings have an Integrations page

The web app MUST let an administrator connect GitHub, see its state and its last syncs, edit its mapping as YAML,
start a sync and disconnect it. Everything MUST exist in English and Spanish and work with the keyboard.

#### Scenario: Connect and see the first data

- **WHEN** an administrator connects GitHub from the page
- **THEN** the page shows the sync advancing, and then the counts of each kind

#### Scenario: A mapping with an error

- **WHEN** an administrator saves a mapping that the API refuses, or a text that is not YAML
- **THEN** the page says which line is wrong and keeps what they wrote

#### Scenario: Disconnect

- **WHEN** an administrator disconnects GitHub
- **THEN** the page asks first, says that the entities stay, and gives the address to remove the App in GitHub

#### Scenario: A member opens the address

- **WHEN** a member opens the page by its address
- **THEN** the page says that they cannot see it, as the other settings do
