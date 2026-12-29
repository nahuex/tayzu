# Operations of the workflows

What each state means, what to do, and what alerts.

## States of a run

| State            | In the API  | What it means                                                            |
| ---------------- | ----------- | ------------------------------------------------------------------------ |
| Waiting to start | `queued`    | No worker took it yet, or it goes on after a report                      |
| Running          | `running`   | A worker is doing it                                                     |
| Waiting          | `waiting`   | Only people, reports or other runs are missing. It holds no worker       |
| Completed        | `succeeded` | Nothing is left to do. A node with `onFailure: continue` can have failed |
| Not completed    | `failed`    | A node ended it. `reason` and `failedNode` say why                       |
| Cancelled        | `cancelled` | Somebody cancelled it                                                    |

## To cancel a run

"Cancel the run" is in its page, for who launched it and for administrators. A run that waits
ends at once. When a worker is doing a step, that step ends and no other one starts: until then
the page says "Cancelling". The runs that it called are cancelled too, and the ones that
follow its end start only if they follow `CANCELLED`.

What was sent or written stays. Tayzu does not tell the other system, so stop the job there
too.

## To try it again

"Try again" is in the page of a run that failed. It is the same run: only the step that failed,
and the ones that were open, are repeated. An approval that somebody gave stays, and who tries
it again cannot give the ones that are left.

It is not possible when:

| What the page says                  | What to do                                                      |
| ----------------------------------- | --------------------------------------------------------------- |
| The workflow has a newer version    | "Run again", which launches the new one with the same values    |
| What started it is not published    | Publish its trigger                                             |
| It was tried too many times         | It was 10 times. Look for the cause, and then "Run again"       |
| It ended more than 7 days ago       | "Run again"                                                     |
| Another run called this one         | Try that one again. It calls this workflow from the start       |
| A run that it started has not ended | Wait for it, or cancel it                                       |
| It cannot be tried again            | Its workflows go in a circle, or its definition is not accepted |

**A request can go out twice** when nobody knows if the last one arrived. The page names those
steps. See [The same request twice](webhooks.md#the-same-request-twice).

"Run again" is for a run of a form that ended. It opens the form with the values of that run,
and launches a new one. A value that does not fit the form of today is empty.

## Reasons

Of a request:

| Code                 | What to do                                                                                                                                |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `address_refused`    | The address is not public, or a template changed its host. It is also a security event: look at who wrote the workflow                    |
| `request_failed`     | The name does not exist, nobody answered, or the certificate is not valid                                                                 |
| `request_timeout`    | It took more than 10 seconds, or 5 for one that reports later. Use `"synchronized": false` for a long job                                 |
| `request_invalid`    | A header has a character that is not allowed, often a new line that came from an input                                                    |
| `request_too_large`  | The body has more than 1 MiB                                                                                                              |
| `response_too_large` | The answer has more than 256 KiB                                                                                                          |
| `http_status`        | The answer was not from 200 to 299. Its status and its body are in the output                                                             |
| `timeout`            | No report came in time. Look at the job in the other system, and at `timeoutMinutes`                                                      |
| `reported_failure`   | The receiver reported `FAILED`. Its output says why                                                                                       |
| `interrupted`        | The worker stopped while the request was going out. Look in the other system if it arrived before you try it again                        |
| `secret_not_found`   | The secret was deleted after the save                                                                                                     |
| `secret_changed`     | The secret was changed while the step waited, so it could not be hidden in the report. Try it again: the job gets a new request           |
| `secret_not_opened`  | The secret was locked with a key that the worker does not have. See [Keys of the workflows](../security/secrets.md#keys-of-the-workflows) |

Of an entity:

| Code                  | What to do                                                         |
| --------------------- | ------------------------------------------------------------------ |
| `blueprint_not_found` | It was deleted after the save                                      |
| `target_not_found`    | The entity of a relation does not exist                            |
| `entity_invalid`      | A value does not fit the blueprint. The output says in which field |
| `entity_locked`       | Somebody locked the entity                                         |
| `entity_conflict`     | Somebody kept changing it at the same time. Launch it again        |
| `entity_forbidden`    | The policies do not let the workflow write it                      |

Of an approval, or of another workflow:

| Code                     | What to do                                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `timeout`                | Nobody answered, no report came, or the other run did not end in time. That one goes on                                         |
| `workflow_not_available` | The other workflow was unpublished, or its trigger has another name                                                             |
| `input_invalid`          | The values do not fit the form of the other workflow, an entity that they name does not exist, or the form cannot be worked out |
| `workflow_failed`        | The other run failed. Its page says why                                                                                         |
| `queue_full`             | 1,000 runs waited to start, or 5,000 waited for something                                                                       |
| `run_ended`              | Another node ended the run while this one waited                                                                                |
| `run_cancelled`          | Somebody cancelled the run                                                                                                      |

Of the workflow:

| Code                                      | What to do                                                                                                                       |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `expression_failed`, `condition_failed`   | An expression failed with those data. It is often a `null`: use `// ""` or `?`                                                   |
| `expression_timeout`, `condition_timeout` | The expressions of the node took more than 5 seconds, or the form of the other workflow could not start to be worked out in time |
| `output_too_large`, `output_invalid`      | The output is too large, or has a character that the database does not store. Take less with `variables`                         |
| `chain_too_long`                          | Workflows start one another in a circle. Add a `condition` to the trigger of one of them                                         |
| `definition_invalid`                      | A new version of Tayzu does not accept the saved definition. Correct it and save it                                              |

Of Tayzu:

| Code             | What to do                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------- |
| `internal_error` | Look for `workflows.internal_error` in the logs, at that time. It has the type of the error |
| `worker_died`    | The worker stopped twice in this run. Look at its restarts and its memory                   |

**Memory.** An expression can take up to 128 MiB, so the worker evaluates three at once,
each of another organization, and the rest wait with their time intact. With eight runs that
asked for all of it, the process reached about 500 MB (measured in the change `006`), and the
container has 1 GiB. Give it more memory before you raise `EVALUATIONS_AT_ONCE`.

## When an approval does not arrive

1. Does the page of the run name them, by a role, a team or their email? It keeps who could
   answer when the wait started, and not what the workflow says now.
2. Did they cause the run? Then they do not see it, also as an administrator. The page of the
   run says when nobody knows who caused it.
3. Are they somebody with a session? An agent cannot answer.

Nobody can answer for somebody else. If nobody is left who can, wait for its time, or correct
the workflow and launch it again.

## When the log of a step is empty

1. Does the receiver send it? Only a webhook has a log, with `"verbose": true` or with what its
   [receiver says](webhooks.md#say-what-it-does).
2. Is the worker running? It hides the secrets, and before that nobody sees the lines.
3. Does a line of Tayzu say that it deleted them? A secret of the step was deleted or changed
   after the step started. Look for `workflows.logs_dropped`: it has the reason and how many.

## When an event starts nothing

1. Is the trigger published? The events before that moment do not count.
2. Does the page of the workflow show a problem? A `condition` that fails counts as not
   met. It says too how many events were skipped for being older than 24 hours.
3. Is it about the [result of a rule](../catalog/scorecards.md#a-workflow-when-a-rule-breaks)? The first time, and after a
   change of the scorecard or of the blueprint, it only stores how everything is. With many entities that takes some
   minutes. `catalog.rule_result.first_done` says when it ended. If it is about the date of a rule, the dates of before the
   first workflow start nothing.
4. Does the organization have 1,000 runs waiting to start, or 5,000 waiting for something?
   The events wait until there is room. A run that follows another one waits too, and the page
   of its workflow shows `queue_full`.

## Alerts

Both have severity 2 and are checked every 5 minutes. They are in
`infra/alerts/alerts.json`.

| Alert                               | When                                            | What to do                                                                                                                                                                                                     |
| ----------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workflows-queue-age`               | The oldest work has waited more than 15 minutes | The metric says if it is of the runs, the events or the schedules. Look at the replica of `tayzu-workflows-worker` and its last logs. An organization with many runs waits for its own turn: 2 execute at once |
| `workflows-worker-telemetry-absent` | The worker sent nothing for 15 minutes          | The worker is stopped, or cannot reach the collector. If it does not start, a variable or a secret is missing, and its first log says which                                                                    |

Nothing is lost while the worker is stopped. The runs wait, a report that arrives is
stored, and the events wait up to 24 hours. A schedule fires once when it is back. A wait
for a report that ended in the meantime fails with `timeout`.

A restart of the worker is safe at any time. It ends the node that it is doing and gives
the run back. It is unhealthy when it shows no activity for 3 minutes, and then Azure
restarts it.

## To stop a workflow

Set `"published": false` in its triggers and save. What already started goes on. A
workflow with a run that has not ended cannot be deleted, and one that another one runs or
follows cannot either.

To stop them all, stop `tayzu-workflows-worker`. Everything waits.

## Telemetry

| Kind          | Names                                                                                                                                                                                                             |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spans         | `workflows.<operation>`, `workflowInputs.<operation>`, `workflowSecrets.<operation>`, `workflows.run.execute`, `workflows.conclude`, `workflows.node`, `workflows.events`, `workflows.logs`, `workflows.callback` |
| Metrics       | `tayzu.workflows.runs`, `.run.duration`, `.nodes`, `.queue.age`, `.webhook.requests`, `.responses`, `.log.lines`, `.form.failures`, `.form.refusals`                                                              |
| Logs          | `workflows.run_failed`, `workflows.events_skipped`, `workflows.chain_too_long`, `workflows.callback_rejected`, `workflows.logs_dropped`, `workflows.internal_error`                                               |
| Security logs | `catalog.security.workflow_changed`, `_deleted`, `_launched`, `_run_cancelled`, `_run_retried`, `_input_answered`, `_secret_set`, `_secret_deleted`, `_signing_key_rotated`, `_address_refused`                   |

`tayzu.workflows.form.failures` counts the forms that could not be worked out, by reason: `error`,
`timeout`, `too_large` or `busy`. `tayzu.workflows.form.refusals` counts the launches that sent
what the form does not let them: `hidden`, `read_only`, `rule` or `dataset`. Many of them from one
organization can be somebody who tries values.

`tayzu.workflows.webhook.requests` has the class of the status (`2xx`), or
`refused_address`, `timeout`, `network` or `too_large`. A run keeps the trace of who
launched it, and the receiver gets it in `traceparent`.
A run that is tried again counts once for each time that it ends, and its duration is from
when it was created.

None of them has a line of a log, a link, an address, an input, an output, a title or an expression. The worker
makes no automatic span of a request that goes out, because it would have its address.
