# Proposal: 015-platform-admin-audit-log

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-29 (`design.md` Q1 to Q4).

## Why

An administrator cannot answer "who changed this, and what was there before". Tayzu stores each change of a blueprint and of an
entity with its result, and no screen and no API shows it. The changes of permissions, scorecards, workflows, integrations,
people and credentials are only in the technical logs, which an organization cannot read.

## What Changes

- **An audit log of the organization** for administrators: who, what, when and from where, with the values before and after. It has
  filters by kind, person, action, blueprint, resource and dates, on a page and in the API.
- **The history of an entity**, in a tab of its page.
- **What has no record today gets one**, in the same transaction as the change when that is possible.

Not in this change (`design.md` D8): the usage statistics, the record of what an AI does, and sending the log to other systems.

## Capabilities

### New Capabilities

- `audit-log`: what is recorded, who reads it, and how it is searched.

## Impact

- **One migration, `0031`** (Checkpoint 3): one table, and indexes on `catalog_change_event`.
- **One Cerbos policy, `audit_log`** (Checkpoint 3).
- `packages/catalog`, `packages/workflows`, `packages/integrations`, `apps/api` and `apps/web`. No new dependency.
