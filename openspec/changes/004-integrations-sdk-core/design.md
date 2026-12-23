# Design: 004-integrations-sdk-core

## Context

- `actor.type` already allows `integration`, and every row records who wrote it. Nothing uses it yet from
  inside the platform; an external script can, with a machine credential (`002`, ADR-0016).
- `entity.upsert` has a `merge` mode: keys that are not sent stay, and a write that changes nothing makes no
  event. The status of an entity is a separate write.
- A member may update an entity only when it has no owner team or they are in it. A moderator of a blueprint
  may do everything on its entities, except update a locked one (`catalog_entity.yaml`).
- Blueprints that start with `_` are written by the `system` actor only (`domain/reserved.ts`).
- The API runs as `tayzu_app`, under row-level security. Jobs that cross tenants have a role of their own with
  few grants (`0013`, `0017`, `0018`).
- Secrets come from the environment only, and Key Vault resolves them. Nothing stores a tenant's secret today.
- ADR-0012 chose `jq-wasm` and asks for a time limit, an output limit and no reach outside the input.
  Measured on 2026-12-23 with `jq-wasm` 3.0.0 (jq 1.8.2) on Node 22: `env` gives an invented environment and
  never the real one, `import` finds no module, `input` is empty, and one evaluation takes about 1.1 ms. It has
  no limit of its own, and a call cannot be interrupted from its own thread.
- `openspec/project.md` §2 names BullMQ and Redis for the queue. Nothing uses Redis yet (OQ1).

## Goals

- An administrator connects GitHub in minutes and sees their repositories, pull requests and teams.
- A second adapter is a folder with one interface to fill, not a second design.
- A source, a mapping or a webhook that misbehaves damages one integration of one tenant, never the API.

## Decisions

### D1. The parts

- `@tayzu/integrations` holds the framework (`mapping/`, `sync/`, `queue/`), the adapters
  (`adapters/github/`) and the service with the operations of D9. It depends on `@tayzu/catalog`, never the
  other way.
- An adapter gives: its `kind`, the kinds of object it reads, `list(kind, page)`, `fromEvent(event)`, which
  says what to read again or remove, its default blueprints and its default mapping. It never touches the
  database.
- The worker is another entry point of the same image. The API never calls GitHub during a sync and never
  runs a mapping over data; it only checks one when it is saved.

### D2. Connecting GitHub (OQ2)

- **One GitHub App of Tayzu**, registered once per environment. A tenant stores the id of its installation,
  which is not a secret. The key of the App is an environment secret, so no secret of a tenant exists.
- The App asks for `metadata`, `pull_requests` and the organization's `members`, all read-only.
- The steps: an administrator starts, Tayzu answers GitHub's address with a `state`, GitHub sends the browser
  back with `installation_id` and a `code`.
- **The `installation_id` of that address is not trusted**: anybody can write another one there. Tayzu exchanges the
  `code` for the user's token, asks GitHub which installations that user can reach, and accepts the id only if
  it is in the list. The token is used once, never stored or logged.
- The `state` is signed, lasts 10 minutes, works once, and names the tenant and the person. The session that
  comes back must be the same.
- An installation belongs to one integration of one tenant. A second one is refused.
- When the person may only _request_ the App in GitHub, there is no installation yet; the page says so.
- Connecting creates the default blueprints that do not exist, as the administrator who connects, and does
  not touch the ones that do.
- Without the App's variables, GitHub is "not available" and the rest works. A part of them stops the start.

_Rejected:_ a personal access token (a secret of a person, stored, with their whole reach, that dies when they
leave); an App per tenant (a private key per tenant to store and rotate).

### D3. The mapping

- The structure is Port's: `resources[]` with `kind`, `selector.query` and `port.entity.mappings`
  (`identifier`, `title`, `blueprint`, `properties`, `relations`), with `port.itemsToParse` and
  `port.itemsToParseName`. What this change does not support yet is refused by name, never ignored.
- The page edits YAML and sends JSON, so the server reads no YAML.
- Limits, checked first: 128 KiB, 30 resources, 100 expressions in each, 4 KiB for an expression.
- Each expression is compiled on its own before it is put in a program, so one cannot close a parenthesis of
  another.
- **Refused in a mapping**: a blueprint that starts with `_`, a `blueprint` that is not a literal text, and the
  relation `ownerTeam`, because it would let whoever renames things in GitHub give write access in Tayzu.
- `null` or nothing for a property removes it from the entity. An expression that fails makes the object a
  problem of the sync, with the name of the field and no value.

### D4. Running jq

- Expressions are the tenant's own and are treated as hostile. They run in a worker thread, one page of objects
  at a time: 5 seconds a page and 1 MiB for the result of an object. Past the time, the thread is ended and the
  resource fails.
- `env`, `$ENV`, `input`, `inputs`, `input_filename`, `debug`, `stderr`, `halt`, `halt_error`, `import`, `include`,
  `modulemeta` and `get_search_list` are refused when the mapping is saved. `now` stays: Port's examples use it.
- A thread does not limit the memory of the module. The memory of the container does, and it is the worker's, not
  the API's. A run that ends the process twice is failed, so it cannot loop.
- Saving a mapping compiles it in a thread of the API with 1 second, on no data.

### D5. The full sync

1. The resources run in order, page by page. Each object that passes the selector becomes an upsert with `merge`.
2. An entity that fails because a target does not exist yet is tried again once, at the end.
3. **Reconciliation**: entities this integration created, that this sync did not see, are deleted.

- **It deletes only what it created.** `integration_entity` records each entity that an integration wrote and if
  it created it. One that a person made, or another integration, is updated and never deleted.
- **It deletes nothing after a doubtful read**: when any resource failed, when the App lost a permission, or when
  more than half of what it created would go. The run says why, and an administrator can confirm that one by
  asking for a sync that accepts it.
- An entity that another one needs is not deleted: it stays and is a problem of the run.
- An entity changed by a live event during the sync was seen, so it is not deleted.
- Pull requests: the open ones, and those closed in the last 30 days, at most 500 for each repository.
- One full sync at a time for an integration. Asking again answers the one that is waiting or running.

### D6. Live events

- `POST /v1/integrations/github/webhook` is public. It checks GitHub's HMAC-SHA256 signature over the raw body,
  in constant time and before it parses anything, and then only stores the event. The worker does the rest.
- An event is a hint, not the truth: the worker reads the object again from GitHub, or removes it when GitHub
  says it is gone. So an old, repeated or disordered event does no harm.
- The delivery id is unique, so a repeated delivery is stored once. An installation that no tenant has is
  answered `202`, like the others, and dropped.
- `installation` events end the integration's connection, or suspend it. Its entities stay.
- An event that fails is tried 5 times, with more time in between, and then waits for the next full sync.

### D7. The queue (OQ1)

- Runs and events are rows. A worker takes one with `for update skip locked` and a lease of 2 minutes that it
  renews; a worker that dies loses the lease and another continues.
- Fair between tenants: at most one run and one batch of events at once for an integration, and the oldest first.
- The worker creates the hourly run of each integration, with some minutes of difference between them.
- `LISTEN` wakes the worker, and it also looks every 15 seconds.

_Rejected for now:_ BullMQ with Redis. It is one more service with tenant data to secure, back up and pay, its
jobs are not in the transaction of the row they talk about, and nothing here needs its throughput. The queue is
behind one module, so a later change can replace it.

### D8. How it writes

- The worker writes through the entity service, one entity at a time, as
  `{ type: 'integration', id: <integration id> }`. Same validation, same policies, same events.
- Its principal is a `member` with no teams, and moderates the blueprints that its mapping names, read from the
  stored mapping on every run. So it can update an entity that got an owner team, a locked one stays as it is, and
  no other blueprint is within reach. It needs no change in the policies.
- Before each run and each batch of events the worker checks that the organization is not being deleted.

### D9. The operations

| Operation | Route | Action on `integration` | High risk |
| --- | --- | --- | --- |
| `integrations.list` | `GET /v1/integrations` | `list` | No |
| `integrations.get` | `GET /v1/integrations/{integration}` | `view` | No |
| `integrations.startConnection` | `POST /v1/integrations/github/connection` | `create` | Yes |
| `integrations.finishConnection` | `POST /v1/integrations/github/connection/finish` | `create` | No |
| `integrations.updateMapping` | `PUT /v1/integrations/{integration}/mapping` | `update` | Yes |
| `integrations.sync` | `POST /v1/integrations/{integration}/runs` | `sync` | No |
| `integrations.listRuns` | `GET /v1/integrations/{integration}/runs` | `view` | No |
| `integrations.disconnect` | `DELETE /v1/integrations/{integration}` | `delete` | Yes |

- Only administrators, for all of them (OQ3). A problem of a run can name a private repository.
- High risk needs a verification from the last 5 minutes, as in `053`.
- Finishing needs no second verification: its `state` proves the first and lasts 10 minutes.
- `updateMapping` takes the version it is based on, and starts a full sync.
- Disconnecting deletes the integration, its runs and its events. The entities stay (OQ4). It does not uninstall
  the App in GitHub; the page gives the address where the person does it.
- At most 10 integrations for a tenant, and 1 requested sync a minute for each.

### D10. The data

| Table | Holds | Read by |
| --- | --- | --- |
| `integration` | Kind, title, installation id (unique), account name, mapping, state, version | `tayzu_app` in its tenant |
| `integration_run` | The queue and the history: kind, state, lease, counts, up to 100 problems | `tayzu_app` in its tenant; the worker's role takes one |
| `integration_entity` | Which entity it wrote, if it created it, and the last run that saw it | `tayzu_app` in its tenant |
| `integration_event` | Delivery id, installation id, type, body, attempts | Inserted by `tayzu_app`, read by the worker's role only |

- `integration_event` has no tenant when it arrives: the worker finds it by the installation. It is the only table
  here without `tenant_id`, the API can only insert in it, and nothing returns it.
- `tayzu_integrations` is the worker's role for what crosses tenants: finding the tenant of an installation, taking
  runs and events, creating the hourly runs. It reaches no table of the catalog. Everything else the worker does
  as `tayzu_app`, inside a tenant.
- A stored event is deleted when it is processed, and after 7 days in any case. Runs stay 30 days.
- The purge of a tenant covers the three tables with a tenant, and the events of its installations.

### D11. Talking to GitHub

- `fetch` to `https://api.github.com` and `https://github.com` only, written in the code. No redirects, 15 seconds a
  request, 10 MiB a response. Another host is possible in tests only.
- The token of an installation lasts an hour and lives in the memory of the worker.
- It stops at 90% of the installation's rate limit and continues when GitHub says it resets; the run waits, it does
  not fail.
- A refused token or a removed App changes the state of the integration to `needs_attention`.
- No library for GitHub: it is four calls and one signature, which `node:crypto` makes.

### D12. The page

- _Settings > Integrations_, for administrators. A card for GitHub: connect, or its account, state and last sync.
- The detail: the last syncs with counts for each kind and their problems, the mapping in a text area with its
  errors by line, sync now, disconnect.
- While a sync is waiting or running, the page asks again every 5 seconds.

## Observability contract

Spans, by the worker unless it says otherwise:

| Span | Attributes |
| --- | --- |
| `integrations.<operation>` (API) | `tayzu.tenant.id`, `tayzu.actor.type`, `tayzu.integration.kind`, `tayzu.integration.outcome` |
| `integrations.run` | `tayzu.tenant.id`, `tayzu.integration.kind`, `tayzu.integration.run.type`, `tayzu.integration.outcome` |
| `integrations.resource` | `tayzu.integration.object_kind`, `tayzu.integration.outcome` |
| `integrations.event` | `tayzu.tenant.id`, `tayzu.integration.kind`, `tayzu.integration.event_type`, `tayzu.integration.outcome` |
| `integrations.webhook` (API) | `tayzu.integration.kind`, `tayzu.integration.outcome` |

| Metric | Type, unit | Attributes |
| --- | --- | --- |
| `tayzu.integrations.runs` | counter, `{run}` | kind, run type, outcome |
| `tayzu.integrations.run.duration` | histogram, `s` | kind, run type |
| `tayzu.integrations.entities` | counter, `{entity}` | kind, result (`created`, `updated`, `unchanged`, `deleted`, `failed`) |
| `tayzu.integrations.events` | counter, `{event}` | kind, outcome |
| `tayzu.integrations.queue.age` | gauge, `s` | queue (`runs`, `events`) |
| `tayzu.integrations.source.requests` | counter, `{request}` | kind, status class |

| Log event | Level |
| --- | --- |
| `catalog.security.integration_connected`, `_mapping_changed`, `_disconnected` | info |
| `catalog.security.integration_connection_refused` | warn |
| `integrations.webhook_rejected` | warn |
| `integrations.run_failed`, `integrations.reconciliation_skipped` | warn |
| `integrations.internal_error` | error |

An expression, a value, the name of a repository or an account, and an installation id never reach any of them.

## Security assessment (SSA)

| Section | Applies | Where |
| --- | --- | --- |
| SEC01, SEC02 Diagram and surfaces | Yes | The worker, GitHub in both directions, and one public route |
| SEC03 Access control | Yes | One new kind, administrators only (D9); the reach of the integration (D8); the proof of the installation (D2) |
| SEC05 Cryptography | Yes | HMAC-SHA256 and RS256 with `node:crypto`; the inventory gets both |
| SEC06 Misuse | Yes | Limits before work (D3, D4), the rate limit of the public route, one run at a time |
| SEC07 Dependencies | Yes | `jq-wasm`, `yaml` |
| SEC09, SEC10 Secrets | Yes | Four secrets of the environment, none of a tenant (D2) |
| SEC12 Tests | Yes | A stub of GitHub; every limit has a test (ADR-0012) |
| SEC14, SEC15 Infrastructure | Yes | The worker has no ingress, its own identity and its own role |
| SEC16 Logging | Yes | The contract above |
| SEC04, SEC08, SEC11, SEC13 | No | No passwords, uploads or emails; the deployment path does not change |

## Risks

- **[A mapping that runs out of memory ends the worker]** → It is not the API, the run fails at the second time (D4),
  and the others continue.
- **[A wrong mapping deletes many entities]** → The rule of the half (D5).
- **[jq in the API when a mapping is saved]** → A thread, 1 second, no data, high-risk operation.
- **[Personal data]** → A pull request has the login of its author, and a team has its members' count only. The
  retention document gets a row, and no email is read.
- **[A flood of events from one organization]** → One batch at a time for an integration; the oldest waits, and
  the age of the queue has an alert.
- **[GitHub changes its API]** → The version goes in a header, and a refused call is `needs_attention`, not a deletion.

## Migration plan

1. One migration, only additions, with its way down. The API works without the worker: syncs wait.
2. The App is registered for each environment and its variables are saved. Without them, nothing changes for anyone.
3. To go back: stop the worker. The entities stay.

## Tickets

| Ticket | Why not here |
| --- | --- |
| T1: try a mapping on real objects before saving it | The API does not run mappings over data (D1) |
| T2: an interval for each integration | One hour is enough while live events work |
| T3: ownership from GitHub's teams or CODEOWNERS | It gives access; it needs its own rules, with `054` |
| T4: GitHub Enterprise Server | Another host for each tenant is a request to an address that a tenant chooses |

## Open questions

| Id | Question | Recommendation |
| --- | --- | --- |
| OQ1 | The queue: PostgreSQL now, or BullMQ with Redis as `project.md` §2 says | PostgreSQL (D7) |
| OQ2 | How GitHub connects: one App of Tayzu, or a token of the customer | One App (D2) |
| OQ3 | Who sees and manages integrations | Only administrators (D9) |
| OQ4 | What happens to the entities when an integration is disconnected | They stay (D9) |

## Resolved decisions

| Id | Topic | Resolution |
| --- | --- | --- |
| Q1 | Order | `004` after `053`. **The human, 2026-12-23.** |
| Q2 | Size | Split in two: the framework and basic GitHub here, the rest in `054-integrations-github-depth` (D20 of `openspec/project.md`). **The human, 2026-12-23.** |
