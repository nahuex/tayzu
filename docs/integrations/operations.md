# Operations of the integrations

What each state means, what to do, and what alerts.

## States of an integration

| State               | What it means                                                          | What to do                                                                                                                                                         |
| ------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Active              | It syncs                                                               | Nothing                                                                                                                                                            |
| Suspended in GitHub | An owner suspended the App. Nothing syncs, and the events are not used | Activate it in GitHub. It starts again by itself                                                                                                                   |
| Needs attention     | GitHub refused the access, or the App was removed                      | Check in GitHub that the App is installed, and that nobody has to approve a new permission. Then "Sync now". If it was removed, disconnect it and connect it again |

"Sync now" makes the integration active again before it starts. If GitHub still
refuses, the state comes back.

## States of a run

| State                   | In the API      | What it means                                                                      |
| ----------------------- | --------------- | ---------------------------------------------------------------------------------- |
| Waiting to start        | `queued`        | No worker took it yet. After 5 minutes the page says that the syncs may be stopped |
| Syncing                 | `running`       | A worker is doing it                                                               |
| Completed               | `succeeded`     | Everything was read and written                                                    |
| Completed with problems | `with_problems` | Something was not written or not deleted. The reasons say what                     |
| Not completed           | `failed`        | Every resource failed, the saved mapping is not valid, or Tayzu failed             |
| Stopped                 | `aborted`       | The integration was disconnected, or the organization is being deleted             |

The counts are for each kind of object. "Not deleted" is how many entities a sync
would have deleted and did not.

## Reasons of a sync

A reason can be of the whole sync, of a kind, or of one entity. The sync keeps the
first reason, and up to 100 problems.

Of GitHub:

| Code                      | What to do                                                                              |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `source_unauthorized`     | See "Needs attention" above                                                             |
| `source_gone`             | Nothing: the object was deleted while it was read                                       |
| `source_rate_limited`     | Wait for the next sync. If it repeats, another tool may be using the same installation  |
| `source_unavailable`      | Wait for the next sync, and look at the status page of GitHub                           |
| `source_response_invalid` | Wait for the next sync. If it repeats, GitHub changed something: tell the team of Tayzu |

Of the mapping:

| Code                                                         | What to do                                                                                     |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `mapping_invalid`                                            | The saved mapping is no longer accepted. Correct it and save it                                |
| `blueprint_not_found`                                        | Create the blueprint, or correct its name in the mapping                                       |
| `expression_failed`                                          | An expression failed for that object. It is often a `null`: use `// ""` or `?`                 |
| `many_results`                                               | An expression gave more than one result. Put it between `[` and `]`, or use `first(...)`       |
| `not_a_list`, `not_a_text`, `not_a_relation`                 | The result has another type. `tostring` makes a text                                           |
| `object_not_identified`                                      | The selector or the identifier failed for an object. Until it is corrected, nothing is deleted |
| `output_too_large`                                           | The result of one object has more than 1 MiB. Take less                                        |
| `mapping_timeout`, `mapping_out_of_memory`, `mapping_failed` | Make the expressions of that kind simpler                                                      |
| `mapping_busy`, `mapping_aborted`                            | Wait for the next sync                                                                         |

Of the catalog:

| Code                 | What to do                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------- |
| `target_not_found`   | The entity of a relation does not exist. Create it, or correct the relation in the mapping  |
| `entity_invalid`     | A value does not fit the blueprint, or a required property has none. Correct one of the two |
| `entity_locked`      | The entity is locked, so a sync does not change or delete it. Unlock it if it should        |
| `entity_in_use`      | Another entity needs it, so it was not deleted. Correct the other one                       |
| `entity_conflict`    | Somebody kept changing it at the same time. Wait for the next sync                          |
| `entity_forbidden`   | The policies do not let the integration write it                                            |
| `too_many_deletions` | See [Accept the deletions](#accept-the-deletions)                                           |

Of Tayzu:

| Code             | What to do                                                                                                                 |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `internal_error` | Look for `integrations.internal_error` in the logs, at the time of the run. It has the type of the error                   |
| `sync_too_long`  | The sync took more than 30 minutes, see [Known limits](README.md#known-limits). Take out of the mapping what is not needed |
| `worker_died`    | The worker stopped twice in this run. Look at its restarts and its memory. A new sync starts from the beginning            |

## Accept the deletions

A sync does not delete when more than 5 entities would go and they are more than half
of what the integration created. It is often a sign of something else: the App lost
repositories, or an identifier of the mapping changed.

1. Look in GitHub, "Settings" of the account, "GitHub Apps", which repositories the App
   can read.
2. If something is missing there, add it and choose "Sync now".
3. If the entities really have to go, choose "Sync and delete them", and confirm. In the
   API it is `POST /v1/integrations/{integration}/runs/accept-deletions`. It asks for a
   fresh second factor, as deleting one entity does.

It accepts the deletions of that sync only. If a sync is already running, it does not
change: ask again when it ends. A sync that could not read everything deletes nothing,
even when they were accepted.

## Live events

An event is tried 5 times, with waits of 30 seconds and then 2, 8 and 32 minutes.
After that it is left, and the next full sync brings the change. An event for an
integration that is not active is not used.

To see if GitHub is sending them, look at "Advanced", "Recent deliveries" in the
settings of the App. GitHub can send one again from there.

| Answer       | What it means                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------- |
| `202`        | It was stored, or it is of a type that is not used                                                             |
| `400`        | The body is not what GitHub sends                                                                              |
| `401`        | The signature is wrong: the secret of the App and the one of the environment are not the same                  |
| `403`        | The firewall of the edge refused it, see [Known limits](README.md#known-limits)                                |
| `404`        | The environment has no GitHub App                                                                              |
| `413`, `415` | The body is larger than 1 MiB, or is not `application/json`: check the content type in the settings of the App |
| `429`        | Too many events in a minute                                                                                    |

## Alerts

Both have severity 2, are checked every 5 minutes, and exist only where
`github_app_enabled` is on. They are in `infra/alerts/alerts.json`.

| Alert                                  | When                                            | What to do                                                                                                                                                                                 |
| -------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `integrations-queue-age`               | The oldest work has waited more than 15 minutes | Look at the replica of `tayzu-integrations-worker` and at its last logs. A sync lasts 30 minutes at most, and several long ones make the others wait: look at the spans `integrations.run` |
| `integrations-worker-telemetry-absent` | The worker sent nothing for 15 minutes          | The worker is stopped, or cannot reach the collector. Look at its restarts. If it does not start, a variable or a secret is missing, and its first log says which                          |

Nothing is lost while the worker is stopped. The runs and the events wait in the
database, and it continues where it was. An event waits up to 7 days.

A restart of the worker is safe at any time. It gives its work back before it stops.
It is unhealthy when it shows no activity for 3 minutes, and then Azure restarts it.

## Telemetry

| Kind          | Names                                                                                                                            |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Spans         | `integrations.<operation>`, `integrations.run`, `integrations.resource`, `integrations.event`, `integrations.webhook`            |
| Metrics       | `tayzu.integrations.runs`, `.run.duration`, `.entities`, `.events`, `.queue.age`, `.source.requests`                             |
| Logs          | `integrations.run_failed`, `integrations.reconciliation_skipped`, `integrations.webhook_rejected`, `integrations.internal_error` |
| Security logs | `catalog.security.integration_connected`, `_mapping_changed`, `_deletions_accepted`, `_disconnected`, `_connection_refused`      |

None of them has a name, a title or an expression of the organization.
