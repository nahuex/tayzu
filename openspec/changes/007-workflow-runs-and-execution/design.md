# Design: 007-workflow-runs-and-execution

## Context

`006` keeps each run as a row that is also its place in the queue. A worker takes it, saves each step before the next one,
and lets go of it while it only waits. `workflow_node_run` has a number of try since then, always 1. `055` stores who
caused a run, because they cannot approve it, and does once what follows the end of a run: it tells who called it and
starts who waits for it.

## Goals / Non-Goals

**Goals:** to stop a run in seconds; to go on from a failure without repeating what went well, and with no way around an
approval; and to see what a job says less than ten seconds after it says it.

**Non-Goals:** to undo what a run wrote, to change its inputs in the middle, and to keep the logs of other systems for
ever.

## Decisions

### D1. Cancelling

`POST /v1/workflow-runs/{run}/cancellation`. A run has a state more, `cancelled`, with who asked for it and when.

- **Waiting to start, or waiting for something**: it ends at once, in the transaction of the request. Its open steps end
  with `run_cancelled`. A report or an answer that comes later is told that it is late, as today.
- **Under way**: the request is stored, and the worker reads it with the lock of the run before each step and before it
  waits. The step under way ends first, and its result is saved. The longest is about 20 seconds. The page says
  "Cancelling". If the worker dies, the next one reads the same, and if it dies twice the run ends as cancelled and not as
  failed.
- A run whose last step ends well in the meantime is completed. One that fails in the meantime is cancelled.
- **The runs that it called and waits for are cancelled too**, one level after another, by what follows the end of a run.
  One that it does not wait for goes on.
- For who called it, the step fails with `workflow_cancelled`. A trigger for the end of a run can ask for Port's
  `CANCELLED`, which `055` refused. One that asks for `FAILED` does not start.

Twice gives the same answer. A run that ended gives a conflict. A cancelled one is not tried again (D2): it can be run
again (D3).

### D2. Trying again

`POST /v1/workflow-runs/{run}/attempts`, for a run that `failed`. It is the same run, with its id, its inputs and its
version. It goes back to the queue, and these steps get a try more: the one that failed, and those that were open and
ended because of it. A step that failed and let the run go on, with `onFailure` or `onTimeout`, is not repeated. What
ended well stays, with its output.

**Nobody gets around an approval with it:**

- An approval that was decided stays: they approved this run, with these inputs and this version. One that was still open
  asks again from zero, and the answers of its earlier try do not count.
- Who tries again, and for whom, are causes of the run too, so they cannot approve what is left of it (`055`). When it had
  none, as one of a schedule, they are the first. A run whose cause nobody knew goes on saying so, in a column of its own.
- Only with the version of today. An administrator may have corrected the old one because it was dangerous. After a
  correction the way is D3. Port has the same rule to run again.

**When it is refused:**

- After 7 days from the first time that it ended, or after 10 times.
- When its trigger is not published, or its reason is `chain_too_long` or `definition_invalid`.
- When what follows its end was not done yet, or a run that one of these steps called has not ended.
- When another run called it. The one that called it is tried again, and calls again: that is a new run, from its start,
  with its own approvals. The page says so.

**Who**: who launched it, or an administrator; and it is somebody who may launch it now with those inputs. The one of an
event or a schedule, only an administrator. It counts as a launch in the limits: the run stores when it was last tried.

It takes the lock of the workflows and then the one of the run, as what follows an end does. That happens again after the
new end: a workflow that waits for `SUCCESS` starts when it ends well at last.

**A request can go out twice.** When nobody knows if the last one arrived, or its job was still working (`interrupted`,
`request_failed`, `request_timeout`, `worker_died`, `run_ended`, `timeout`), the new one has the same `webhook-id`, and
the token of the earlier try is good for it: a receiver that ignores what it already has can still report. After an answer
that was not good, or a `FAILED`, it has another id and only its own token, because the work has to be done again.
`.workflowNodeRun.attempt` says which try it is. The page says which requests can arrive twice before it does it.

### D3. Running again

It is only in the page: _Run again_ opens the form of the workflow with the values of that run, and launches a new one as
always. A value that does not fit the form of today is left empty. It is there for a run of a form that ended, for who can
see it and launch it. The address has the id of the run and none of its values.

### D4. What a job says

With the same token as the report, and before it, a receiver can send Port's body to `/v1/workflow-callbacks/logs`:

```json
{ "logs": [{ "level": "INFO", "message": "Cloning the template" }], "links": ["https://ci.example.com/runs/42"] }
```

- The levels are `DEBUG`, `INFO`, `WARN` and `ERROR`. From 1 to 100 lines in a request, or only links; 4,096 characters in
  each line; and 2,000 lines or 1 MiB in a try, counted with the run locked. Over it, the request is refused and the step
  goes on. The route has a limit of its own for each address, so that lines never take the place of the reports.
- **A line can have a secret, because the receiver got it.** The API cannot open the secrets, by design (ADR-0040). So it
  stores the lines where no operation reads them, and the worker hides the secrets and only then shows them. It looks
  every two seconds.
- It hides the secrets of the step, also a long one that is printed line by line, over all the lines of a request at once.
  And everything with the form of a token of a callback, because a job that prints its environment shows it, and with it
  anybody could report.
- When it cannot know what to hide, because a secret was deleted, was changed after the step started, or does not open,
  the lines are deleted and one of Tayzu says so. The report of `006` gets the same two rules: today a secret that was
  changed while the step waited is seen in it.
- Each request is one row, with its lines. They go with the run.
- With `"verbose": true`, which Port has and `006` refuses, the step writes lines of its own: the method, the host, the
  status and the time of the request, and until when it waits. Without it, only what went wrong: a wait that ended, and a
  link that is not valid.
- `GET /v1/workflow-runs/{run}/logs` gives them in order, 500 lines in a page, for who can see the run. The page of the
  run searches in what it has, and asks for more while the run goes on.

**Links.** Up to three in the step, as Port's `links`: templates that are filled in when it ends, or when it starts to
wait. And up to three from the receiver, with its lines or its report. Only `https`, 2,048 characters, with no user or
password in them. A template with a secret or with the token is refused when it is saved, and what the receiver sends goes
through the same masking. The page shows the whole address and not a text that somebody chose, so nobody dresses it as
another one.

### D5. Finding a run

`listRuns` also takes `state`, `triggerType`, `mine`, `from` and `to`. A member still gets only their own. Each
combination is one query with an index that begins with the organization, and the page keeps the filters in its address.

### D6. Runs and entities

- **Of an entity**: `GET /v1/blueprints/{blueprint}/entities/{entity}/workflow-runs`. The history of the catalog already
  says which run made each change, so there is no new table. It reads the last 1,000 changes of the entity. Who can see
  the entity sees the title of the workflow and when: they already see the change and the identifier of who made it. The
  id of the run is in the answer only for who can see the run. A run that is gone after 90 days is not in it. A system
  blueprint gives nothing.
- **Of a run**: a step that wrote an entity says which one, and the page has a link. It comes from its output.

### D7. Cerbos

`cancel` and `retry` for `workflow_run`: administrators, and a member with `launchedByCaller`. For `retry`, also the
permission to launch, which is another check of the same operation. An agent has what its roles give. A worker, nothing:
it does not cancel, it obeys.

### D8. The tables

Migration `0026`:

- `workflow_run`: the state `cancelled`, who asked for it and when, how many times it was tried again and when the last
  one was, when it ended the first time, whether its cause was unknown, and an index by state.
- `workflow_node_run`: its links and its `webhook-id`.
- `workflow_node_log`: the step, when, the lines, and whether they can be shown. With the isolation, the grants and the
  purge of `0023`.
- `tayzu_workflows` can also read whether cancelling was asked for, and not by whom, and which organizations have lines to
  hide, and not the lines. The rule that lets it delete old runs also takes the cancelled ones.

The way down turns a cancelled run into a failed one, and deletes the lines and the links. It takes `FORCE ROW LEVEL
SECURITY` away for that change and puts it back, because without that the owner sees no row.

### D9. The app

- The page of a run has _Cancel_, _Try again_ and _Run again_, each one only when it can be done. The first two ask first.
  _Try again_ names the steps that are repeated, and says which ones send a request that may have arrived.
- Each step shows its links, its entity, its lines of log and, closed, its earlier tries.
- _Workflows_ and the page of a workflow have the filters over their list of runs.
- The entity has a tab _Runs_, which is asked for when it is opened.

## Observability contract

- Spans: `workflows.cancelRun`, `workflows.retryRun`, `workflows.listRunLogs`, `workflows.listEntityRuns` and
  `workflows.logs` (the hiding of the secrets), with the outcome.
- Metrics: `tayzu.workflows.runs` has the outcome `cancelled`; and `tayzu.workflows.log.lines`, with
  `tayzu.workflows.log.outcome` (`shown` or `dropped`).
- Logs: `workflows.logs_dropped`, with the code and the number of lines.
- Security logs: `catalog.security.workflow_run_cancelled` and `catalog.security.workflow_run_retried`.
- No line, link, address, value or title in any of them.

## Risks

- **T1.** A system that writes entities with its own credential cannot say for which run. Port has it only for its old
  actions.
- **T2.** Port's `summary` of a run, up to 10,000 characters, which a program writes. For `030` or when somebody asks.
- **T3.** A receiver can send lines with data of people. They are seen by who can see the run, and go after 90 days.
- **T4.** Trying again can do twice what another system does not know how to do once. The page says it, and D2 gives the
  receiver what it needs to know.
- **T5.** A secret that a job cuts between two requests of lines is not found. The guide says to send whole lines.

## Resolved decisions

| Id | Question | Decision |
| --- | --- | --- |
| Q1 | The security review of the design, before Checkpoint 1 | Six blocking findings and nine that are not, all of them in D1, D2, D4, D6 and D8 now: the causes of a run that is tried again, answers of an approval that was open, tokens and changed secrets in the lines, the order with what follows an end, and a worker that dies twice |
| Q2 | Checkpoint 1 | Approved by the human on 2026-12-28: who launched a run and administrators cancel it and try it again; only the version of today; what was decided stays and what was open is asked from zero; 7 days and 10 times; a member sees the title of the workflow on the page of an entity |
| Q3 | The other checkpoints | The human said on 2026-12-28, for this change and after being told that the migration and the policy would be asked apart: "do not ask me more, approve, open the pull request and merge automatically". So the migration `0026` and the two actions of Cerbos are approved as D7 and D8 describe them, and Checkpoint 2 and the merge when everything passes. Anything in them that is not in D7 or D8 is asked |
| Q4 | Checkpoint 3 | The migration `0026` and the two actions have only what D7 and D8 say, so the approval of Q3 is good for them. The index of the lines that are hidden and the checks of who cancelled are part of those columns |
| Q5 | What D1 and D2 left open | Only an answer that was not good (`http_status`) and a `FAILED` get another `webhook-id`. With any other reason it is the same, also when an expression failed after a good answer: the work may be done. Who cancels, and for whom, are causes too, of the run and of those that are cancelled with it. A try counts for the limit of the next try, and not for the one of a new launch, because nothing finds it with an index |
| Q6 | What D4 to D6 left open | A link of the receiver that is not good refuses its request with a 400, because the job can correct it; one of the step is left out and a line says so, because nobody is there to correct it. A page of lines ends before the first row whose secrets are not hidden yet, so none is ever skipped. `to` of the filter is not included, and the page asks for the day after. The tab of an entity has at most 100 runs |
| Q7 | What the security review of the code found | A step never changes its start, also when another worker takes it, because it says which secrets its request had. A secret has the time of its row and not the one of its transaction, and who opens it waits for who replaces it. After `secret_changed` the new request has another `webhook-id`: with the same one, no report of it could ever be kept. The page says that it can arrive twice. The secrets of a step can have 500 lines in total, and with more all that its receiver says is `***`, because looking for them would stop the worker of everybody. The turn of an organization is 5 s. A link with characters that nobody sees is not one. A program with nobody behind makes the cause unknown, also when it tries again or cancels. Not done: a limit of lines for a whole run. It has at most 1 MiB for each try of each step, and only who can publish decides how many there are |
