# ADR-0046: A run that failed is tried again as itself, and what a job says is hidden first

- **Status**: Accepted
- **Date**: 2026-12-28
- **Change**: [`007-workflow-runs-and-execution`](../../openspec/changes/archive/2026-12-28-007-workflow-runs-and-execution/design.md)
  (design D1, D2, D4)

## Context

A run fails for something that is outside of it: a system that was down, a token that
expired. Launching it again asks for the same approvals and repeats what was done well. And
who looks at a run that waits for a job sees nothing until the job ends.

Trying again has two dangers. Somebody could get around an approval with it. And a request
that nobody knows if it arrived goes out twice.

## Decision

1. **Trying again is the same run**, with its id, its inputs and its version. Only the step
   that failed, and the ones that were open and ended because of it, get another try.
2. **What was decided stays and what was open is asked from zero.** Who tries again joins the
   causes of the run, so they cannot approve what is left of it.
3. **Only with the version of today**, within 7 days and up to 10 times.
4. **A request that may have arrived keeps its `webhook-id`**, so its receiver can know that it
   already has it. The token of the earlier try is still good. After an answer that was an
   error, or a `FAILED`, both are new, because the work has to be done again.
5. **A cancelled run stays cancelled.** The step that is being done ends, and nothing else
   starts. Tayzu does not tell the other system.
6. **The lines of a job are stored where no operation reads them.** The worker hides the
   secrets in them, and only then they are seen. When it cannot know what to hide, it deletes
   them.

## Alternatives considered

- **A new run for each try.** Rejected: its approvals would have to be copied from a run to
  another one, and that copy is what nobody could trust.
- **Trying again with the corrected workflow.** Rejected: what was approved was another
  definition. The page has "Run again" for it, which is a launch like any other.
- **To always use a new `webhook-id`.** Rejected: a job that is still working would be done
  twice, with no way to know it.
- **To let the API hide the secrets.** Rejected: it would have to open them, and
  [ADR-0040](0040-secrets-that-only-the-worker-opens.md) says that only the worker can.

## Consequences

- A receiver that does not look at `webhook-id` can do the work twice. The page says it before
  it tries again.
- The lines of a job take about two seconds to be seen, and do not come if the worker is
  stopped.
- A receiver that cuts a secret between two requests can show it.
- The page of a run has every try, so nothing of what failed is lost.
