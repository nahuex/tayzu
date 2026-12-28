# Proposal: 007-workflow-runs-and-execution

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-28 (`design.md` Q2).

## Why

Today a run goes to its end alone. Nobody can stop one that was launched by mistake, or that waits for somebody who left.
One that fails in its last step starts again from the first, with its form filled in again. And while a job works in
another system, the page says only "Waiting".

## What Changes

- **Cancel a run**, for who launched it and for administrators. The step under way ends first, because a request that left
  does not come back. The runs that it called are cancelled too.
- **Try again from the step that failed.** The steps that went well are not repeated, nor are the approvals. Port cannot
  do it.
- **Run again with the same inputs**: the form, filled in.
- **What a job says while it works**: its lines of log and its links, with Port's JSON, on the page of the run.
- **Find a run**: by its state, how it started, its date, and only the ones of the person.
- **On the page of an entity, which runs changed it.** On the page of a run, which entities it changed.

Not in this change:

- To end a step by force: Port has it because its steps are long. Here one under way takes seconds, and one that waits is
  cancelled at once.
- To tie to a run what another system writes with the API (T1), and the summary that a program can write on a run (T2).
- Runs in a dashboard (`020`), notifications (`034`), and the canvas (`008`).

## Capabilities

### Modified Capabilities

- `workflows`: cancelling, trying again, logs, links and filters.
- `catalog-ui-core`: the page of a run, the list of runs, and the tab of an entity.

## Impact

- **Database**: one migration, `0026`. **Cerbos**: two actions more for the kind `workflow_run`. Both need Checkpoint 3.
- **API**: four operations, one route for the receivers, and more filters. **Web app**: no new page. **Worker**: it hides
  the secrets of the lines of log.
- **Dependencies, infrastructure and secrets**: none.
- **References**: `SPE4`, `OBS` and `VULN` do not say how to manage a run. Port's pages on tracking runs, on the page of a
  run and on the outputs of a node were read on 2026-12-28.
