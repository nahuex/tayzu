# Proposal: 008-workflow-canvas

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-28 (`design.md` Q1).

## Why

A workflow is written as JSON. Somebody who has never seen one has to learn its shape, its names and how the steps are
connected before they can do anything, and a run is a list of steps that does not say which way it went.

## What Changes

- **A canvas to write a workflow**: an administrator adds steps, connects them, and fills in each one in a panel. The JSON
  is still there, as the other view of the same thing: what changes in one is in the other.
- **An error is shown on its step**, and not only as a text.
- **The graph of a run**: each step with its state while it goes on, the way that it took, and what it did not do.
- **Everything can be done with a keyboard**, with no dragging.

Not in this change:

- **Testing a workflow before it is published**, with invented results for its steps. It needs runs of another kind, with
  their own storage, permissions and limits, so it goes to a change of its own, `058-workflow-test-runs` (`design.md` D8).
- Writing it with AI (`009`), and the forms of the inputs in depth, such as several pages or files (`010`).
- Two people who write the same workflow at once. The second one who saves is told, as today.

## Capabilities

### Modified Capabilities

- `workflows`: a run gives the graph of its version.
- `catalog-ui-core`: the canvas, and the graph of a run.

## Impact

- **Database and Cerbos**: nothing, so there is no Checkpoint 3.
- **API**: one field more in the answer of a run. **Web app**: the page of a workflow, the one of a new workflow, and the
  one of a run. **Worker and infrastructure**: nothing.
- **Dependencies**: two, both MIT and only in the web app: `@xyflow/react` 13.1.0 (React Flow, named in `project.md`) and
  `@dagrejs/dagre` 3.1.5, which places the steps. They load only with a page that has a graph.
- **References**: Port's pages on the editor, on testing and on the page of a run were read on 2026-12-28. The reports of
  `docs/references/platform-engineering/` say nothing on a canvas.
