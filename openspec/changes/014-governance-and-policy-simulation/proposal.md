# Proposal: 014-governance-and-policy-simulation

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-29 (`design.md` Q1).

## Why

Every blueprint has the same permissions, written in the code of Tayzu: a member changes any entity without an owner, and the
ones of their teams. An organization cannot say that only the platform team registers environments, or that nobody but the
security team changes the `tier` of a service. And when somebody cannot do something, nobody can tell them why.

## What Changes

- **Each blueprint can have its own permissions**: who registers, changes and deletes its entities, by role, team, person or
  owning team.
- **A property or a relation can have its own list**: to protect one, or to let somebody change only that one.
- **"Why can they, or why not"**: an administrator chooses a person and an entity, and sees what they can do and which rule
  says so, also for a change that is not saved yet.

Not in this change (`design.md` D7): who can **see** entities and properties, "view as" somebody else, and the permissions of
pages.

## Capabilities

### Modified Capabilities

- `auth-and-rbac`: the permissions of a blueprint and of its properties, and the explanation of a decision.

## Impact

- **One migration, `0030`** (Checkpoint 3): one table.
- **The Cerbos policy `catalog_entity`** changes (Checkpoint 3), and with it a small repair of `blueprint_layout` and
  `saved_view`.
- `packages/catalog`, `packages/authz`, `packages/auth`, `apps/api` and `apps/web`.
- A blueprint with no permissions of its own works as today. No new dependency.
