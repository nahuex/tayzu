# Proposal: 053-teams-and-membership

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-23 (`design.md` Q3 to Q6).

## Why

Tayzu reads a person's teams in three places: the policies let a team's members edit what it owns, the
register rule lets them create entities for it, and the filters of `005` have "My teams". Nothing writes
those teams. Only the system actor may write `_team`, `_user` has no `teams` relation outside the tests,
and no change of the roadmap owned it until D19. In a real organization every one of those features does
nothing, and an entity that has an owner team can be edited by administrators and moderators only.

## What Changes

- **Teams**: an administrator creates a team, changes its title and description, and deletes it.
- **Membership**: an administrator adds a person to a team and removes them. A person can be in several
  teams. It takes effect on their next request.
- **A Teams page** in the settings, with the members of each team.
- **Safe deletion**: a team that still owns entities, or that another relation names, is not deleted,
  because an entity with no owner team can be edited by every member of the organization.
- **An owner must be a team**: an `ownerTeam` that points at anything else gives access to nobody.
- **A security event** for each change of membership and each deleted team.
- **The `_user` and `_team` blueprints** gain what this needs, and the existing backfill job brings
  organizations that already exist up to date.

Not in this change:

- Teams from an identity provider (`025-sso-and-identity-federation`).
- A parent team, and access that follows it (T1).
- Members of a team who manage it themselves, and requests to join one (T2).
- Transfer of everything a team owns to another team (T3).
- A page for people: invitations, status and roles stay API-only, as `043` left them.

## Capabilities

### New Capabilities

- `teams-and-membership`: teams, who is in them, and who may change that.

### Modified Capabilities

- `auth-and-rbac`: the system blueprints hold the membership, and only these operations write it;
  an owner is an entity of `_team`.
- `catalog-ui-core`: the settings have a Teams page.
- `catalog-core`: a field that the address of a request names is refused in its body and its query.

## Impact

- **Database**: no migration. Teams and people are entities and membership is a relation.
- **Cerbos**: no policy change. `team` already lets an administrator do everything and a member view and
  list (`002`, Q3a).
- **Code**: `@tayzu/catalog` (one service, five operations), the backfill script of `apps/api` and
  `@tayzu/web`. The OpenAPI contract gets five operations.
- **Dependencies** and **infrastructure**: none.
- **References**: the platform-engineering library has no row for teams. Port's pages on users and teams
  and on ownership were read on 2026-12-23; they do not say who may manage a team or what deleting one
  does, so those rules are Tayzu's own.
