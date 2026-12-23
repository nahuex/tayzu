# ADR-0035: Teams and membership are entities of the catalog

- **Status**: Accepted
- **Date**: 2026-12-23
- **Change**: [`053-teams-and-membership`](../../openspec/changes/archive/2026-12-23-053-teams-and-membership/design.md) (design D1, D2, D5 and D6; Resolved decisions Q1 to Q8)

## Context

The policies let the members of a team edit what the team owns, and a filter has "my
teams". Both read the relation `teams` of the person's `_user` entity. No blueprint
declared that relation and nothing could write it, so nobody was in a team.

A membership gives access. The way it is stored and written decides who can give
themselves access, and what stays open when a team goes away.

## Decision

1. **A team is an entity of `_team`, and a membership is the relation `teams` of
   `_user`.** The API context, the policies, the filters and the pages of the catalog
   already read them there. There is no migration.
2. **Only five operations write them**: create, update and delete a team, add a member,
   remove a member. The generic entity routes keep refusing `_user` and `_team`. The
   caller is authorized on the kind `team`; then the system writes on their behalf.
3. **Only an administrator may call them.** Adding, removing and deleting also need a
   verification from the last five minutes.
4. **A team that something names is not deleted.** The refusal names what the caller may
   see. The memberships are the only references that a deletion removes.
5. **An owner is an entity of `_team`.** An owner that is not one counts as a team that
   nobody belongs to, never as "no owner".

## Alternatives considered

- **A membership table.** Rejected: a migration, a second source for what the policies
  read, and the filters could not follow it.
- **A relation from the team to its people.** Rejected: every change rewrites one row
  that all share, and each request would need a reverse read.
- **The generic entity routes, open for administrators.** Rejected: the person's own
  attributes, such as the moderator grant, are in the same entity.
- **A team managed by its own members, or by a lead.** Rejected for now: it needs a
  policy change, and any member could give access to others.
- **Removing the owner of what a deleted team owned.** Rejected: an entity with no owner
  can be edited by every member, and it would happen in silence.

## Consequences

- An environment that exists needs the `backfill-user-blueprint` job after the release,
  because `_user` gets a relation and `_team` a property. Until it runs, adding a member
  fails. A second run changes nothing.
- A change of members applies to the person's next request. They do not sign in again.
- The teams of a person go to Cerbos with every request, so a person can be in 50 at
  most.
- The deletion of a team writes each of its members in one transaction. A team of 1,000
  takes a few seconds, and a larger one must be emptied first.
- `ownerTeam` is a name that the platform reads. A blueprint whose `ownerTeam` points at
  something else, or at many, is refused.
