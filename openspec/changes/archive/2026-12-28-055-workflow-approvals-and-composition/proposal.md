# Proposal: 055-workflow-approvals-and-composition

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-26 (`design.md` Q1).

## Why

A workflow of today goes from its trigger to its end with nobody in the middle. So it cannot ask for the approval that a
production change needs, and an organization has to copy the same steps into each workflow that uses them. Who may launch
one is a fixed list, so "only the team that owns this service" cannot be written.

## What Changes

- **A step can wait for people.** The node `INPUT` shows a text, a form and buttons to the people that it names, and the
  run goes on through the button that enough of them chose. Who caused the run cannot answer it, unless the workflow
  says so.
- **A page with what waits for you**, where they answer.
- **A workflow can call another one**, with inputs, and wait for its result: the node `EXECUTE_WORKFLOW` and the trigger
  `WORKFLOW_TRIGGER`.
- **A workflow can start when another one ends**: `WORKFLOW_RUN_CONCLUDED_TRIGGER`, for all of its results or only for
  its failures.
- **Who may launch can depend on what they chose**: `permissions.policy`, with rules over the form, the person and
  their teams. For example, only the team that owns the service of the form.

Not in this change:

- **Starting GitHub Actions from a node of its own.** It moves to `054` (`design.md` D7).
- Telling people that something waits for them, by email or chat (T1). A webhook beside the step can do it today.
- Cancelling or trying a run again (`007`).

## Capabilities

### Modified Capabilities

- `workflows`: waiting for people, calling others, starting at the end of others, and permissions over data.
- `catalog-ui-core`: the page of what waits for a person.

## Impact

- **Database**: one migration, `0023`: a table for the answers, and columns of the runs, their nodes and the triggers.
- **Cerbos**: a new kind, `workflow_input`, and one more rule for `workflow`. Both need Checkpoint 3.
- **API**: two operations. **Web app**: one section and one form.
- **Dependencies, infrastructure and secrets**: none.
- **References**: `SPE4` and `RA-AZ` ask for approvals that people can see and answer without a cloud console. Port's pages
  on these nodes were read on 2026-12-26.
