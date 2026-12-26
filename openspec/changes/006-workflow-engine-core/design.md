# Design: 006-workflow-engine-core

## Context

- `openspec/project.md` §4 asks for one engine for self-service and automation, and §1 for one path for people and agents.
- `catalog_change_event` has every change of the catalog with a sequence for each tenant that has no gaps and follows the
  order of the commits. `catalog_tenant_sequence` has the last number. Each event has a snapshot after the change only.
- `actor.type` allows `user`, `agent`, `integration` and `system`, and an actor can have `onBehalfOf`. Three checks of the
  catalog's tables name those types for what a workflow writes.
- `004` left a queue in PostgreSQL with leases and turns between tenants (ADR-0038), a jq evaluator in a thread with limits,
  a principal that moderates only the blueprints it names, and a pipeline that other packages use.
- Blueprints that start with `_` are written by the `system` actor only. `openspec/project.md` §3 says that workflows are
  entities of a reserved blueprint.
- Nothing stores a secret of a tenant today. Nothing makes a request to an address that a tenant chose.
- Port does not document what happens with parallel branches, with a node that several others reach, with cycles, or with
  a run when its workflow changes. This design decides them (D3, D4).

## Goals

- An administrator writes a workflow, a member launches it, and both see what happened at each step.
- A run is never lost and never starts twice for one event, also when a process dies.
- A workflow cannot read a secret it does not name, reach the private network, or write outside the blueprints it names.
- A new type of node is a file with one interface to fill.

## Decisions

### D1. The parts

- `@tayzu/workflows`: `definition/` (parsing and checks), `engine/` (the graph), `nodes/` (one file for each type),
  `triggers/`, `queue/`, `secrets/`, `service/`, `api/` and `worker/`. It depends on `@tayzu/catalog`, never the other way.
- `@tayzu/expressions`: the evaluator of `004`, moved without changes of behavior. `@tayzu/integrations` uses it from there.
- The worker is `apps/api/src/workflows-worker.ts`, another entry point of the same image and **another process than the
  worker of the integrations** (Q7): that one holds the key of the GitHub App, which reads the accounts of every customer, and
  this one sends requests to addresses that tenants write.
- The API stores and reads. It never executes a node or evaluates an expression over data.

### D2. The definition

- JSON with Port's structure: `identifier`, `title`, `description`, `icon`, `nodes` and `connections`. A node has
  `identifier`, `title` and `config` with its `type`. A connection has `sourceIdentifier`, `targetIdentifier` and, from
  a condition, `sourceOutletIdentifier` or `fallback`.
- The types: `SELF_SERVE_TRIGGER`, `EVENT_TRIGGER`, `SCHEDULE_TRIGGER`, `WEBHOOK`, `UPSERT_ENTITY` and `CONDITION`. A type
  or an option of Port that is not here is an error at its place that says so. Nothing is ignored in silence.
- The identifier of a workflow follows the pattern of a blueprint's, up to 64 characters.
- Checked when it is saved: the shape, the limits, unique identifiers, connections between nodes that exist, no cycles,
  every node reachable from a trigger, no connection into a trigger, every expression compiles, every secret and
  blueprint that it names exists, and each `outputs["x"]` with a literal name is of a node that comes before.
- **Versions.** A save creates a version, which never changes afterwards. It names the version it is based on, and another
  one saved in between is `CATALOG_VERSION_CONFLICT`. A run keeps its version until it ends.
- A version that is not the current one is deleted when no run uses it: on a save, and when old runs are cleaned.
- Limits: 100 workflows for a tenant; 256 KiB, 50 nodes, 100 connections, 10 triggers and 300 expressions for a workflow;
  30 inputs for a trigger.

**Where it lives.** The definition is in its own table, because it has addresses and bodies that only administrators may
see, and every member can read the catalog. In the same transaction, the `system` actor writes an entity of `_workflow`
with its title, description, owner team and kinds of trigger. For that, the body of the entity's upsert and delete moves to a
function that takes an open transaction, and `@tayzu/catalog/pipeline` exports it for reserved blueprints only. That makes a workflow something
that the search finds and that relations and scorecards can point to, as §3 of the project asks. The first workflow of a
tenant creates the blueprint before its own transaction; creating it twice does nothing.

### D3. The graph

- A run starts at the trigger that fired. Nodes that only other triggers reach do not take part.
- **Several connections out of a node** are all followed. A condition follows one: its first outlet that is true, or the
  fallback; without either, that path ends and it is not a failure.
- **Several connections into a node**: it waits until each of them is decided, and executes once if at least one was
  followed. A path that was not chosen counts as decided. So a join never waits for a branch that will not come.
- No cycles. Repeating is another workflow, in `055`.
- A node that fails ends the run as failed, and what has not started does not start. With `onFailure: continue` (webhook and
  entity) the run follows, and the node's output is its error. A condition whose expression fails always ends it.
- A run succeeds when nothing is left to do and no node ended it.

### D4. Executing

- The run is the row of the queue: `queued`, `running`, `waiting`, `succeeded`, `failed`. A worker takes it with
  `for update skip locked` and a lease of 2 minutes that it renews, executes what is ready, and saves each node before the
  next one. When only reports from outside are missing, the run is `waiting` and holds no worker.
- One worker has a run at a time, so its parallel branches take turns. Those that wait for a report wait at the same time.
- A process executes 8 runs at once, at most 2 of the same tenant. The tenants take turns as in `004`.
- **A webhook is sent at most once.** Its node is saved as started before the request goes out. If the worker dies in
  between, nobody knows if it arrived, so the node fails with `interrupted` and the run follows `onFailure`. Sending it
  again could deploy twice. The request carries an id that never changes, so that a later new try (`007`) can be told apart.
- **An entity is written again without harm**: the identifier that Tayzu generates comes from the id of the node's run, and
  an upsert that changes nothing makes no event.
- A run that kills the worker twice fails with `worker_died`.
- A workflow or an organization that is being deleted executes nothing more.
- `LISTEN` wakes the worker, and it also looks every 15 seconds.

### D5. The triggers

**Manual.** `SELF_SERVE_TRIGGER` with `userInputs`: the types of properties of the catalog (ADR-0008) plus `format`
`entity`, `user` and `team`. `title`, `description`, `default`, `enum`, `required` and `order` work. What Port calculates
with jq in a form (`visible`, `readOnly`, `disabled`, `dependsOn`, a default) is in `010`. The API checks the inputs,
that a named entity exists included, and creates the run.

**Event.** `EVENT_TRIGGER` for an entity of one blueprint that was created, updated, deleted, or any of them, with
conditions in jq over `.diff.before` and `.diff.after`. A change of status is an update. Reserved blueprints are refused: a
`_user` has a person's email, and a webhook would send it out.

- The worker keeps a cursor for each tenant with a published event trigger, and compares it with the last number of
  `catalog_tenant_sequence`. It reads the events after it, evaluates the conditions, and creates the runs and moves the
  cursor in one transaction. So an event starts a workflow once, never zero or two times, and writing in the catalog costs nothing more.
- `before` is the snapshot of the event before of the same entity, and null for one that was created, also when an older one
  had its name. For a deletion, `before` is the last snapshot and `after` is null.
- Each trigger stores the number of the last event when it was published, and ignores up to that one.
- A condition that fails counts as not met, and the workflow shows it as its last problem.
- With 1,000 runs waiting, the cursor of that tenant stops until there is room. Events older than 24 hours are skipped, and
  the workflow says how many.
- **Loops.** What a workflow writes can start another. Each run knows how many came before it in the chain, and the sixth
  one does not start: it is stored as failed with `chain_too_long`, so that somebody sees it. The query takes the run from the
  actor of an event only where its type is `workflow`, so no code looks at the type of actor.

**Schedule.** `SCHEDULE_TRIGGER` with a cron of 5 fields in UTC, at least 5 minutes apart. After a stop of the worker it
fires once, not once for each time that it missed. The parser is ours, about 100 lines: UTC has no daylight saving.

A trigger with `published: false` does not fire. An agent launches as a person does, with the same operation and permission.

### D6. Who can launch

- `permissions` of a manual trigger has `roles`, `users` and `teams`; one that matches is enough. Without it, only
  administrators, who always can.
- Cerbos decides, for the kind `workflow` and the action `execute`. The lists of roles and teams are attributes, so the pipeline
  accepts a list of texts. The identifier of a person is an email and never goes to Cerbos: the service compares it and sends
  `namedUser`, true or false. A machine cannot be in `users`. Port's `policy`, with
  rules over data, is refused with its place (`055`).
- A trigger that a person may not launch does not exist for them in the Workflows pages and in the operations. In
  the catalog every member sees its title, description and owner team, so that they know whom to ask (Q9).

### D7. As whom it writes

- As `{ type: 'workflow', id: '<workflow>:<run>' }`, on behalf of who launched it. For an event or a schedule there is
  nobody behind, and it says so. The id of the run in the actor is also how the engine knows the chain of D5.
- Its principal has the role `workflow`, no teams, and moderates the blueprints that its version names in `UPSERT_ENTITY`,
  as the integrations do (`004` D8). The blueprint is written in the definition, never calculated. Reserved ones are refused.
- So a member can create an entity through a workflow that they could not create by hand. That is what self-service is
  for. The administrator decides it when they write the workflow and who can launch it.

### D8. Expressions and templates

- A text with `{{ … }}` evaluates each as jq. If it is all the text, the value keeps its type; if not, it becomes text.
- What they see: `.outputs["node"]`, `.outputs.trigger`, `.workflow`, `.workflowRun` and `.workflowNodeRun`, with Port's names
  for the ids, the version, the date, the trigger and the person. `variables` of a node gives another shape to its output.
- The limits of ADR-0012 as they are in `@tayzu/expressions`. A node has 5 seconds for all of its expressions.
- The output of a node has up to 256 KiB, and those of a run 4 MiB. A larger one fails the node.

### D9. The webhook

- `url`, `method`, `headers`, `body`, `synchronized`, `onFailure`, `onTimeout` and `timeoutMinutes`, as in Port.
- **Synchronous** (the default): 10 seconds, and any status from 200 to 299 is a success. Its status and body are the output.
- **Asynchronous**: 5 seconds to accept it, and then the run waits for a report, 24 hours if it does not say otherwise, up to
  30 days.
- **Where it can go.** The security of this node is the main risk of the change:
  - `https` and port 443 only. The address starts with a written host followed by `/` or `?`, with no user or password: a
    template can fill the path, the query, the headers and the body. The host is compared again after the templates. So the data of an event cannot choose who receives a secret.
  - The name is resolved once, every address must be public, and the connection goes to the address that was checked. Refused:
    private, loopback, link-local, shared, multicast, reserved, their forms inside IPv6, and `168.63.129.16`, the
    address of Azure's platform, which is in a public range.
  - No redirects. 1 MiB of request and 256 KiB of answer. The certificate is always checked.
  - The headers that belong to the connection (`host`, `content-length`, `transfer-encoding` and their like) are refused.
- **Signature.** With the _Standard Webhooks_ format: `webhook-id`, `webhook-timestamp` and `webhook-signature`, HMAC-SHA256
  of the three and the body, with a key of the organization. There are libraries for it in many languages. Port's own
  format uses its client secret, which here is a hash.

### D10. Reporting back (Q6)

- An asynchronous webhook gives the receiver `.workflowNodeRun.callbackUrl` and `.workflowNodeRun.callbackToken`.
- `POST /v1/workflow-callbacks` with that token as `Bearer`, and `{ status: "SUCCESS" | "FAILED", output? }`.
- **The token** has the tenant, the run, the node and when it expires, signed with HMAC-SHA256 and a **key of its own** in Key
  Vault, that only the API and this worker have. It is never derived from the secrets of the sessions. The current and the
  previous one are accepted, so that it rotates without breaking what waits up to 30 days.
- The route of `apps/api` checks the signature before it reads anything else, and builds the context: the tenant of the token,
  never of the body, and the actor `system` with the id `workflow-callback`. Then one update in that tenant looks for that run
  and that node, started or waiting, in an organization that is not being deleted. There is no Cerbos check: the token is
  the permission, for that node only.
- The token lives an hour more than the wait, so a late report is `409` and not `401`.
- **The API cannot open secrets, so it cannot hide one that comes back in a report.** It stores the report apart, no operation
  returns it, and the worker hides them before it becomes the output (D11).
- It finishes that node, once. A second report, or one after the time ended, is `409`. A bad token is `401`, whatever it is.
- It is a public route, with the limit for each address that the webhook of GitHub has, and 256 KiB.
- The run never shows it: of a request it has only the method, the host and the status.

### D11. Secrets (Q5)

- An administrator creates, replaces and deletes them. The value goes in and never comes out: the list has the name, who
  and when. Up to 100 for a tenant, 8 KiB each.
- **The API can lock a secret and cannot open it.** Each has its own AES-256-GCM key, and that key is encrypted with
  RSA-OAEP-256 and a public key of the environment. Only the worker has the private one, in Key Vault. The tenant and the
  name, and whether it is a secret or the signing key, are authenticated with the data, so a row copied to another place does not open.
- The worker accepts two private keys. When it finds a secret with the old one, it locks its key again with the new one.
- Only in a webhook, and only as `{{ .secrets.NAME }}` with nothing else inside: the value replaces it after jq ends, so it is
  never inside the evaluator. In the path, a header or the body.
- If an answer or a report has the value of a secret that the node used, it is stored as `***`: as it is, as JSON writes it, and in
  its URL and base64 forms. A secret has at least 8 characters, so that this does not cut common words. A receiver that
  changes it in another way can still show it; the documentation says so.
- A secret that a published trigger's workflow uses cannot be deleted; the error names the workflow.
- The key of the signature (D9) is stored the same way. The API makes it and shows it once.
  Until an administrator asks for it, the requests go without a signature, and the page says so.

### D12. The operations

| Operation | Route | Kind and action | High risk |
| --- | --- | --- | --- |
| `workflows.list` | `GET /v1/workflows` | `workflow` `list`, then `execute` or `view` for each | No |
| `workflows.get` | `GET /v1/workflows/{workflow}` | `workflow` `view` | No |
| `workflows.create` | `POST /v1/workflows` | `workflow` `create` | Yes |
| `workflows.update` | `PUT /v1/workflows/{workflow}` | `workflow` `update` | Yes |
| `workflows.delete` | `DELETE /v1/workflows/{workflow}` | `workflow` `delete` | Yes |
| `workflows.run` | `POST /v1/workflows/{workflow}/runs` | `workflow` `execute` | No |
| `workflows.listRuns` | `GET /v1/workflow-runs` | `workflow_run` `list` | No |
| `workflows.getRun` | `GET /v1/workflow-runs/{run}` | `workflow_run` `view` | No |
| `workflowSecrets.list` | `GET /v1/workflow-secrets` | `workflow_secret` `list` | No |
| `workflowSecrets.set` | `PUT /v1/workflow-secrets/{name}` | `workflow_secret` `set` | Yes |
| `workflowSecrets.delete` | `DELETE /v1/workflow-secrets/{name}` | `workflow_secret` `delete` | Yes |
| `workflowSecrets.rotateSigningKey` | `POST /v1/workflow-signing-key` | `workflow_secret` `set` | Yes |

- Only administrators write a workflow, see its definition or manage secrets (Q3). A member sees the title, the description
  and the inputs of what they can launch.
- A run is seen by administrators and by who launched it. A member's list has only theirs.
- The report of D10 is not in this table: it is a route of the host, not an operation.
- `list` asks Cerbos in groups of 50, up to 1,000 triggers, and only for the page that it returns: 25 workflows.
- They run in the pipeline of the catalog. High risk needs a verification from the last 5 minutes.
- 60 launches a minute for a tenant. With 1,000 runs waiting, launching is `WORKFLOW_QUEUE_FULL` (`409`).
- A workflow is deleted with its runs. With a run that has not ended it is refused; unpublishing its triggers stops new ones.
- New errors: `WORKFLOW_INPUT_INVALID`, `WORKFLOW_QUEUE_FULL`, `WORKFLOW_IN_USE`,
  `WORKFLOW_CALLBACK_REFUSED`, `WORKFLOW_NOT_AVAILABLE`.

### D13. The data

| Table | Holds | `tayzu_app`, in its tenant | `tayzu_workflows`, all tenants | `tayzu_purge` |
| --- | --- | --- | --- | --- |
| `workflow` | Identifier, title, current version, last problem | All | Nothing | Read, delete |
| `workflow_version` | The definition | Read, insert, delete | Nothing | Read, delete |
| `workflow_trigger` | The triggers of the current version: type, blueprint, next time | All | Read tenant, type, published and next time | Read, delete |
| `workflow_run` | The queue and the history: state, lease, version, trigger, who, chain, when its wait ends | All | Take one (state, lease, attempts, wait); delete the old ones | Read, delete |
| `workflow_node_run` | State, times, output, report, try | All | Nothing | Read, delete |
| `workflow_event_cursor` | The last event seen | Read, insert, update | Read | Read, delete |
| `workflow_secret` | Name, encrypted value and key, id of the key | All | Read tenant and id of the key | Read, delete |

- Row-level security is enabled and forced on the seven, and every one has `tenant_id`.
- `tayzu_workflows` also reads the tenant and the number of `catalog_tenant_sequence`, with a policy of its own because that
  table forces its row-level security, and which tenants are being deleted. It reaches no other table.
- No credential gives the type `workflow`: only this worker makes that actor. `openspec/specs/catalog-core` lists the types, so
  it changes too, and lets a workflow act on behalf of somebody.
- `workflow` joins the types of actor in the checks of `catalog_entity` and `catalog_change_event`.
- `workflow_node_run` has a number of try, always 1 here, so that `007` adds a new one from the failed node without a change.
- Runs are deleted 90 days after they end. What they wrote stays in the history of the catalog.

### D14. The pages

- _Workflows_, in the navigation, for everybody: what they can launch, and for administrators all of them.
- A workflow: _Run_ with a form for each manual trigger, and its runs. For administrators also the JSON in a text area
  with its errors by line, as the mapping of `004`, and delete.
- A run: its state, who or what started it, and each node with its state, times, output and error. It asks again every 5
  seconds while the run has not ended.
- _Settings > Workflow secrets_, for administrators.
- A form without inputs is a confirmation. A user, a team or an entity is chosen from a list with search.

## Observability contract

| Span | Attributes |
| --- | --- |
| `workflows.<operation>`, `workflowSecrets.<operation>` (API, by the shared pipeline) | The same as an operation of the catalog |
| `workflows.run.execute` | `tayzu.tenant.id`, `tayzu.workflow.run.id`, `tayzu.workflow.trigger_type`, `tayzu.workflow.outcome` |
| `workflows.node` | `tayzu.workflow.node_type`, `tayzu.workflow.outcome` |
| `workflows.events` | `tayzu.tenant.id`, `tayzu.workflow.outcome` |
| `workflows.callback` (API) | `tayzu.workflow.outcome` |

A run keeps the trace of who launched it, so one trace has the launch, each time that a worker takes it, and its nodes. A
webhook sends `traceparent`. The automatic span of an outgoing request has its address, and an address can have a secret in its
path, so this worker makes none for a webhook: `workflows.node` covers it.

| Metric | Type, unit | Attributes |
| --- | --- | --- |
| `tayzu.workflows.runs` | counter, `{run}` | trigger type, outcome |
| `tayzu.workflows.run.duration` | histogram, `s` | trigger type, outcome |
| `tayzu.workflows.nodes` | counter, `{node}` | node type, outcome |
| `tayzu.workflows.queue.age` | gauge, `s` | queue (`runs`, `events`, `schedules`) |
| `tayzu.workflows.webhook.requests` | counter, `{request}` | status class, or `refused_address`, `timeout`, `network` |

| Log event | Level |
| --- | --- |
| `catalog.security.workflow_changed`, `_deleted`, `_launched` | info |
| `catalog.security.workflow_secret_set`, `_deleted`, `workflow_signing_key_rotated` | info |
| `catalog.security.workflow_address_refused` | warn |
| `workflows.callback_rejected` | warn |
| `workflows.run_failed`, `workflows.events_skipped`, `workflows.chain_too_long` | warn |
| `workflows.internal_error` | error |

An expression, an input, an output, an address, the name of a secret and a title never reach these signals.

What the tables leave open: the key of the last column of each metric is `tayzu.workflow.outcome`, or `tayzu.workflow.queue`.
`webhook.requests` also counts `too_large`, and not a request that was refused before it went out. The span of a node can end
as `interrupted`. A warning has its code in `tayzu.workflow.reason`, and how many events were skipped in
`tayzu.workflow.count`. The automatic spans of the API have the template of a route, and not the name of a secret.

## Security assessment (SSA)

| Section | Applies | Where |
| --- | --- | --- |
| SEC01, SEC02 Diagram and surfaces | Yes | The second worker, requests to addresses of tenants, and one public route |
| SEC03 Access control | Yes | Three kinds (D6, D12), the reach of a workflow (D7), and the token of a report (D10) |
| SEC05 Cryptography | Yes | AES-256-GCM, RSA-OAEP-256 and HMAC-SHA256, all of `node:crypto`; the inventory gets the three |
| SEC06 Misuse | Yes | Limits before work, turns between tenants, chains, the minimum of a schedule |
| SEC07 Dependencies | Yes | None new. The checks of an address and the schedule are ours, so they get tests for each range and each operator |
| SEC09, SEC10 Secrets | Yes | The first secrets of tenants (D11), and two keys of the environment with their rotation (D10, D11) |
| SEC12 Tests | Yes | A receiver for the tests; every refused address and every limit has a test |
| SEC13, SEC14, SEC15 Deployment and infrastructure | Yes | No ingress, its own identity and role, its own Cerbos beside it |
| SEC16 Logging | Yes | The contract above |
| SEC04, SEC08, SEC11 | No | No passwords, new dependencies, uploads or emails |

## Risks

- **[A webhook reaches the private network]** → D9, and the worker reaches the database, Cerbos and the collector only by
  names that no definition can write.
- **[An administrator's account is stolen]** → Writing a workflow or a secret asks for a verification, and leaves a
  security event. A secret cannot be read back, but whoever can write a workflow can send it to another host: the
  documentation says so.
- **[A sync of `004` starts thousands of runs]** → The queue has a limit for each tenant and the cursor waits (D5).
- **[Personal data in inputs and outputs]** → Only administrators and who launched see them, and they expire in 90 days.
- **[The receiver does not check the signature]** → The documentation has the check in three languages.
- **[jq that takes all the memory]** → The limits of `004`. A run that kills two workers fails.

## Migration plan

1. One migration, only additions and three wider checks, with its way down. Nothing is deployed yet.
2. The pair of keys of D11 and the key of D10 are made for each environment and saved in Key Vault. Without it the API answers `WORKFLOW_NOT_AVAILABLE`
   to secrets, and everything else works.
3. To go back: stop the worker. The runs wait.

## Tickets

| Ticket | Why not here |
| --- | --- |
| T1: a list of hosts that an organization allows | Only administrators write workflows. It makes sense when others can |
| T2: try a workflow without executing it | Port has it for drafts. It needs simulated outputs, with `008` |
| T3: time zones in a schedule | Port has UTC only |
| T5: a limit of webhooks for each organization and each host | Only administrators write them, and 8 runs at once bound them. It is needed before others can, so that nobody floods a third party through Tayzu |
| T4: check the outbound address and the firewall in Azure, with `049` Part B | A customer may need to allow Tayzu's address, and there is no environment yet |
| T6: keep jq loaded between evaluations, and evaluate the conditions of a change together, in `056` | Each evaluation loads its module again, some 30 to 60 ms. The limits of Q13 bound it, and it needs its own measurements |
| T7: which workflow or secret changed, in the security log, and alerts for `workflow_address_refused` and `callback_rejected` | The history and the log of Cerbos have most of it. With the first environment, where an alert can be tried |

## Open questions

None.

## Resolved decisions

| Id | Topic | Resolution |
| --- | --- | --- |
| Q1 | Size | Split in two: this one, and `055-workflow-approvals-and-composition` right after it (D21 of `openspec/project.md`). **The human, 2026-12-26.** |
| Q2 | As whom a workflow writes | With an identity of its own, limited to the blueprints it names (D7). Rejected: the permissions of who launches it. **The human, 2026-12-26.** |
| Q3 | Who writes workflows | Only administrators (D12). Rejected: moderators too. **The human, 2026-12-26.** |
| Q4 | What page | A minimal one (D14). Rejected: only the API. **The human, 2026-12-26.** |
| Q5 | OQ1, the secrets of an organization | Encrypted in the database, and only the worker can open them (D11). Rejected: each one in Key Vault, and no secrets. **The human, 2026-12-26.** |
| Q6 | OQ2, who reports the end of a job | A signed token for one node (D10). Rejected: a machine credential. **The human, 2026-12-26.** |
| Q7 | OQ3, the process | A worker of their own (D1). Rejected: the one of the integrations. **The human, 2026-12-26.** |
| Q8 | Mode A, 2026-12-26: eight blocking gaps | Closed here: the address in telemetry (Observability), the key of the token, a secret that comes back in a report and the context of the report (D10, D11), the lists of `execute` (D6), the grant of the worker (D13), and one transaction for the workflow and its entity (D2). The eighth is Q9. Its small findings are in D2 to D13. |
| Q9 | OQ4, who sees that a workflow exists | Every member, in the catalog: its title, description, owner team and kinds of trigger, never its definition (D2, D6). Rejected: only its name, and hiding it. **The human, 2026-12-26.** |
| Q10 | Checkpoint 1 | Approved in chat. **The human, 2026-12-26.** |
| Q11 | Checkpoint 3 of task 2.1 | The migration `0022`: the seven tables of D13, their row-level security, the role `tayzu_workflows`, and `workflow` in three checks of the catalog. Approved in chat. **The human, 2026-12-26.** |
| Q12 | Checkpoint 3 of task 2.4 | The policies of `workflow`, `workflow_run` and `workflow_secret`, their entries in the role policies, and tests of the role `workflow` on entities. Approved in chat. **The human, 2026-12-26.** |
| Q13 | Reviews before Checkpoint 2, 2026-12-26 | Three ways of one organization to hold back the others, found by the security review and closed: the conditions of one change have 10 seconds together; jq evaluates three at once in the process, one for each organization and with 128 MiB each, gives the memory of a heavy one back before the next, and measures a result before it leaves; a list reads no expression, and what reads many definitions lets the others run between two. A second review of these fixes found the first ones incomplete in the memory and the list, and this is what they became. Also: the report of a node that nobody read is cleared when its run ends, and a span of the API has the template of the route, not the name of a secret. |
| Q14 | Checkpoint 2 | Approved in chat, with the pull request. **The human, 2026-12-26.** |
