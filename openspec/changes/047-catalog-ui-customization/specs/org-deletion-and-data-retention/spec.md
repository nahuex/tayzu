# Delta spec: org-deletion-and-data-retention

## ADDED Requirements

### Requirement: The purge covers the customization tables

The purge of a tenant MUST delete its page layouts, saved views and appearance in the same run as the
rest of the tenant's data, under the same database role and the same conditions. A tenant table that
the purge does not name MUST fail the tests.

#### Scenario: Nothing is left after a purge

- **GIVEN** a purged tenant that had layouts, shared and personal views, a display name and a banner
- **WHEN** the customization tables are read for that tenant
- **THEN** there is no row

#### Scenario: Another tenant is untouched

- **WHEN** a tenant is purged
- **THEN** the layouts, views and appearance of every other tenant are unchanged
