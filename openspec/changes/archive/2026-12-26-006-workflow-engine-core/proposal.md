# Proposal: 006-workflow-engine-core

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-26 (`design.md` Q5 to Q10).

## Why

Tayzu knows what exists and can do nothing with it. Asking for a new service, warning a team when something
changes or starting a deployment happens outside, with other permissions and no common record. Workflows are the
part that acts: the visual editor, the forms, the agents and the notifications of the roadmap all run on this engine.

## What Changes

- **Workflows as a graph**, written in JSON with the structure of Port's, so that its examples work here: triggers,
  actions and conditions joined by connections. Every save makes a new version, and a run keeps the one it started with.
- **Three triggers**: a person or an agent launches it with inputs, something changes in the catalog, or a time comes.
- **Two actions and one condition**: call a webhook (waiting for its answer, or for a later report), write an entity,
  and choose a path with jq.
- **Runs** with the state, times and result of each node, that survive a restart of the server.
- **Who can launch** is part of each trigger. By default, only administrators.
- **Secrets of the organization** for the webhooks. Nobody can read one back.
- **A minimal page**: the workflows a person can launch, a simple form, their runs, and for administrators the definition
  in JSON and the secrets.
- **A second worker process** that executes the runs.

Not in this change:

- `055-workflow-approvals-and-composition`, new, right after this one: the node that waits for a person's approval,
  starting GitHub Actions, workflows that call others, the trigger for the end of a run, and permissions that depend on
  data (Port's `policy`).
- `007`: cancelling, running again, logs and links of a node, and the full view of runs. The data of this change already
  keeps what a new try from the failed node needs.
- `008` the visual editor, `009` writing them with AI, `010` forms with several steps and fields that depend on others,
  `026` the workflows as tools of an MCP server.
- Kafka, AI nodes (`028`, `030`), and backends without a public address (`041`).

## Capabilities

### New Capabilities

- `workflows`: defining, launching and running workflows, and their secrets.

### Modified Capabilities

- `catalog-core`: `workflow` as a type of actor.
- `auth-and-rbac`: three new kinds, and one public route that only a signed token opens.
- `catalog-ui-core`: the Workflows pages.
- `org-deletion-and-data-retention`: the purge covers the new tables, and runs expire.
- `platform-deployment`: the second worker, its database role and its keys.

## Impact

- **Database**: one migration, with seven tables, one role, and `workflow` as a type of actor in three existing checks.
  **Checkpoint 3.**
- **Cerbos**: three new policies, for `workflow`, `workflow_run` and `workflow_secret`. **Checkpoint 3.** The policies of
  entities do not change.
- **Code**: the new packages `@tayzu/workflows` and `@tayzu/expressions` (the jq of `004`, moved so that both use it),
  `apps/api` and `@tayzu/web`.
- **Dependencies**: none new.
- **Infrastructure**: one more Container App from the same image, without ingress, always on. Nothing is deployed until
  `049` Part B.
- **What the human provides**: nothing.
- **References**: the row `004-workflow-engine-core` of the platform-engineering library, which numbers this change with
  its old id: permission checks before acting (`RA-AZ` L540-L556), generic external targets, and one trace for a run
  (`OBS` L164-L166). Sign-off is in `055`. Port's pages on workflows were read on 2026-12-26.
