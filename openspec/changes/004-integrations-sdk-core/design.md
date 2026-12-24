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
  no limit of time, and a call cannot be interrupted from its own thread. Its memory ends at 256 MiB: it aborts,
  Node survives, and that instance answers nothing more.
- `openspec/project.md` §2 names BullMQ and Redis for the queue. Nothing uses Redis yet (Q4).

## Goals

- An administrator connects GitHub in minutes and sees their repositories, pull requests and teams.
- A second adapter is a folder with one interface to fill, not a second design.
- A source, a mapping or a webhook that misbehaves damages one integration of one tenant, never the API.

## Decisions

### D1. The parts

- `@tayzu/integrations` holds the framework (`mapping/`, `sync/`, `queue/`), the adapters
  (`adapters/github/`) and the service with the operations of D9. It depends on `@tayzu/catalog`, never the
  other way.
- An adapter gives: its `kind`, the kinds of object it reads, `readAll` and `readOne`, `fromEvent(event)`, which
  says what to read again, its default blueprints and its default mapping. It never touches the
  database.
- The worker is another entry point of the same image. The API never calls GitHub during a sync and never
  runs a mapping over data; it only checks one when it is saved.

### D2. Connecting GitHub (Q5)

- **One GitHub App of Tayzu**, registered once per environment. A tenant stores the id of its installation,
  which is not a secret. The key of the App is an environment secret, so no secret of a tenant exists.
- The App asks for `metadata`, `pull_requests` and the organization's `members`, all read-only.
- The steps: an administrator starts, Tayzu answers GitHub's address with a `state`, GitHub sends the browser
  back with `installation_id` and a `code`.
- **The `installation_id` of that address is not trusted**: anybody can write another one there. Tayzu exchanges the
  `code` for the user's token, asks GitHub which installations that user can reach, and accepts the id only if
  it is in the list. The token is used once, never stored or logged.
- **Only an owner of the organization in GitHub can connect it** (Q5). That list also has the installations that a
  person can only read, so a contractor could take a customer's organization to their own tenant and lock its owner
  out. Tayzu also asks GitHub for the person's membership, which must be active and `admin`, or for the same account
  when the installation is of a person.
- The `state` is signed with a key derived from the session secret, lasts 10 minutes, and names the tenant, the person
  and the session. The session that comes back must be the same. It needs no storage: GitHub's `code` works once.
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
- Limits, checked first: 128 KiB, 20 resources, 50 expressions in each, 300 in all, 4 KiB for an expression.
- Each expression is compiled on its own, so one cannot close a parenthesis of another, and then the final program of
  each resource, because a comment at the end of one is valid alone and breaks what follows.
- **Refused in a mapping**: a blueprint that starts with `_`, a `blueprint` that is not a literal text, the relation
  `ownerTeam`, because it would let whoever renames things in GitHub give write access in Tayzu, and the property
  `locked`, which would let GitHub decide who can edit an entity.
- `null` or nothing for a property removes it from the entity. An expression that fails makes the object a
  problem of the sync, with the name of the field and no value.

### D4. Running jq

- Expressions are the tenant's own and are treated as hostile. They run in a worker thread, one page of objects
  at a time: 5 seconds a page, 1 MiB for the result of an object and 8 MiB for those of a page. Past the time, the thread
  is ended and the resource fails. An object past the 8 MiB is a problem of the sync, as one past its own limit: without
  the limit of the page, a hundred of them took more memory than the container has. What waits for a target that does not exist yet has 4 MiB for the whole run; past them the entity is a problem of the sync, and the next one writes it.
- `env`, `$ENV`, `input`, `inputs`, `input_filename`, `debug`, `stderr`, `halt`, `halt_error`, `import`, `include`,
  `modulemeta` and `get_search_list` are refused when the mapping is saved. `now` stays: Port's examples use it.
- Each run has its own instance of the module, and an instance that aborts is discarded: its resource fails. A run that
  ends the process twice is failed, so it cannot loop.
- Saving a mapping compiles it in a thread of the API, on no data, within 2 seconds and one at a time in a replica.
  Another one waits for its turn, up to 5 seconds.

### D5. The full sync

1. The resources run in order, page by page. Each object that passes the selector becomes an upsert with `merge`.
2. An entity that fails because a target does not exist yet is tried again once, at the end.
3. **Reconciliation**: entities this integration created, that this sync did not see, are deleted.

- **It deletes only what it created.** `integration_entity` records each entity that an integration wrote, by its
  internal id. Before deleting, the author of the entity must be this integration too: the two writes are separate, and
  a person can delete an entity and create another with the same identifier. One that a person made, or another
  integration, is updated and never deleted.
- **An object with a problem is still in the source.** Nothing of it is written, and its entity is not deleted: the sync
  evaluates only its selector and its identifier again and marks what it finds as seen. When these fail too, the
  run deletes nothing.
- A personal account has no teams: that is an empty list, not a failed read. A repository or a team that disappears while
  the sync reads (`404`) is skipped. Of the pull requests, the open ones come first and then the closed ones, the most
  recently updated first in both. A suspended or removed App is a failed read, never an empty source.
- **It reads twice before it deletes.** Pages move while they are read: when a pull request closes, another one can jump
  to a page that was already read. When something is missing, the sync reads the resources of its blueprint once more and deletes only
  what is missing in both.
- **Only the blueprints of the mapping are reconciled.** When an administrator takes one out, its entities stay, as when
  they disconnect. A blueprint that does not exist is a resource that failed.
- Two new entities that point at each other: the first is written without the relation, and once more at the end.
- **A locked entity is not deleted.** The policy's lock denies only `update`, so the sync checks it, and
  deletes only the version that it checked. For that the entity service takes an expected version when it deletes; the
  contract of the API does not change. It stays and is a
  problem of the run.
- The title is always the mapping's. The icon of an entity is sent back as it is, because an upsert without it clears it.
- **It deletes nothing after a doubtful read**: when any resource failed, when the App lost a permission, or when
  more than half of what it created would go. Up to 5 always can go, or a small organization could delete nothing. The run says why, and an administrator can confirm that one by
  asking for a sync that accepts it.
- An entity that another one needs is not deleted: it stays and is a problem of the run.
- An entity changed by a live event during the sync was seen, so it is not deleted.
- Pull requests: the open ones, and those closed in the last 30 days, at most 500 for each repository.
- One full sync at a time for an integration. Asking again answers the one that is waiting or running.

### D6. Live events

- `POST /v1/integrations/github/webhook` is public. It checks GitHub's HMAC-SHA256 signature over the raw body,
  in constant time and before it parses anything, and then only stores what the event points at: its type, its action
  and the ids of the installation, the organization, the repository, the pull request or the team. The body is not stored.
- Limits: 1 MiB for a body, and requests by address and by installation. Anybody can install the App and send events with
  a good signature, so the address alone is not enough. What is refused arrives with the next full sync. By default 3,000 a
  minute for an address, because GitHub sends the events of every installation from the same ones, and 300 a minute for an
  installation, counted after the signature. Each replica counts its own.
- Without the variables of the App, the route does not exist (`404`).
- An event is a hint, not the truth: the worker reads the object again from GitHub and writes what it says now. So an old, repeated
  or disordered event does no harm.
- When GitHub says that the object is gone, or that the repositories of the installation changed, the worker asks for a
  full sync now, and that one deletes with all of its checks (D5).
- The delivery id is unique and stays 7 days, also when the event was processed, so a repeated delivery is stored once. An installation that no tenant has is
  answered `202` and stored like the others, and the worker drops it: the API cannot tell, and so it gives nothing away.
- `installation` events change the state: suspended, active again with a full sync, or `needs_attention` when the App was
  removed. The entities stay.
- An event that fails is tried 5 times, with more time in between, and then waits for the next full sync.
- A refused token in an event is tried again, and changes no state: the full sync decides that. A mapping that takes too
  long ends the event, because another try gives the same; the full sync reports it.
- **Known limits.** The next full sync fixes the first two: it can write a page that it read just before a newer event, and
  an object deleted while a sync runs goes with the next one. The third needs _Sync now_, because a suspended integration
  has no hourly sync: two changes of the installation in a few seconds can arrive in the other order.

### D7. The queue (Q4)

- Runs and events are rows. A worker takes one with `for update skip locked` and a lease of 2 minutes that it
  renews; a worker that dies loses the lease and another continues.
- Before each page and before it deletes, the worker checks that it still has the lease, that the integration exists and
  that the organization is not being deleted.
- Fair between tenants: at most one run and one batch of events at once for an integration. The tenants take turns, for the runs and for the events: first those with no turn yet, then the one of longest ago, and of its work the oldest. Each worker keeps its turns in memory, because what is stored of a tenant goes away when it disconnects.
- **No tenant holds the worker.** It never sleeps for the limit of requests of one: past a minute, the work goes back to the
  queue until the time that GitHub gives, without spending an attempt. A run goes back once and starts again; if it meets
  the limit a second time, it ends with `source_rate_limited`. A run ends after 30 minutes with `sync_too_long`, and from then on it deletes nothing. A batch of events goes back after 2 minutes, for a minute; the event under way counts a failed try.
- **Known limit**: a sync can wait up to 30 minutes for each tenant with a very long one. More workers at once shorten it.
- **Known limit**: a sync has to fit in 30 minutes and in the requests of an hour, about 4,000 repositories with the default
  mapping. A larger one brings what it reached, and never deletes.
- The worker creates the hourly run of each integration, with some minutes of difference between them.
- That run is created when it is due, 60 to 70 minutes after the last one, so a waiting one never delays an administrator.
- An administrator who accepts the deletions while a run waits changes that run. One that is already running does not change.
- `LISTEN` wakes the worker, and it also looks every 15 seconds.

_Rejected for now:_ BullMQ with Redis. It is one more service with tenant data to secure, back up and pay, its
jobs are not in the transaction of the row they talk about, and nothing here needs its throughput. The queue is
behind one module, so a later change can replace it.

### D8. How it writes

- The worker writes through the entity service, one entity at a time, as
  `{ type: 'integration', id: <integration id> }`. Same validation, same policies, same events.
- Its principal has the role `integration`, no teams, and moderates the blueprints that its mapping names. One function
  of the worker builds it, from the stored row. No rule gives anything to that role, so the derived role of the
  moderator is all it has: it can update an entity that got an owner team, a locked one stays as it is, and any other
  blueprint is denied. Checked against the current policies on 2026-12-23. The role `member` was rejected: a member
  may create and update every entity without an owner team, of any blueprint.
- The policies of entities do not change. Their test suites gain the role, so that a later rule cannot widen it.

### D9. The operations

| Operation | Route | Action on `integration` | High risk |
| --- | --- | --- | --- |
| `integrations.list` | `GET /v1/integrations` | `list` | No |
| `integrations.get` | `GET /v1/integrations/{integration}` | `view` | No |
| `integrations.startConnection` | `POST /v1/integrations/github/connection` | `create` | Yes |
| `integrations.finishConnection` | `POST /v1/integrations/github/connection/finish` | `create` | No |
| `integrations.updateMapping` | `PUT /v1/integrations/{integration}/mapping` | `update` | Yes |
| `integrations.sync` | `POST /v1/integrations/{integration}/runs` | `sync` | No |
| `integrations.acceptDeletions` | `POST /v1/integrations/{integration}/runs/accept-deletions` | `sync` | Yes |
| `integrations.listRuns` | `GET /v1/integrations/{integration}/runs` | `view` | No |
| `integrations.disconnect` | `DELETE /v1/integrations/{integration}` | `delete` | Yes |

- The contract and the router live in `packages/integrations/src/api`, as those of the catalog, and `apps/api` mounts them.
- They run in the pipeline of `@tayzu/catalog` (authentication, limits, authorization, transaction, errors, audit), which
  is exported as `@tayzu/catalog/pipeline` and takes the name of the span. There is no second pipeline.
- The kind `integration` joins `RESOURCE_KINDS`, and the role policy of the administrator (`role_policies/admin.yaml`)
  names it: without that entry an administrator is denied.
- `INTEGRATION_CONNECTION_REFUSED` (403) and `INTEGRATION_NOT_AVAILABLE` (409) join the table of errors of the API, the
  contract and the web.
- Only administrators, for all of them (Q6). A problem of a run can name a private repository.
- High risk needs a verification from the last 5 minutes, as in `053`.
- Finishing needs no second verification: its `state` proves the first and lasts 10 minutes.
- `updateMapping` takes the version it is based on, and starts a full sync. When one is already running, the worker
  creates another as soon as it ends, because the first one read the old mapping.
- `acceptDeletions` is a `sync` that lifts the limit of deletions for that run (D5). It is an operation of its own because
  deleting one entity already asks for a verification, and a plain `sync` should not. The run keeps who accepted, also when
  somebody else had asked for it and it was waiting, and a security event says it. A run that is under way does not accept
  them, and then there is no event.
- `sync` also works on an integration that is suspended or needs attention: it is active again, and the run says if the
  problem is still there. Without this, one refused token would stop it for good.
- When a default blueprint cannot be created, there is no integration, and the ones already created stay for the next try.
- `packages/integrations` also takes `@orpc/{contract,server}` and `zod`, in the versions of the catalog. The document of
  the contract is made with the catalog's code.
- A machine is always a member (002 Q28), so over HTTP it gets `AUTH_FORBIDDEN`, as any member. The operations themselves
  do not look at the type of actor.
- The logs of this package use `@opentelemetry/api-logs`, the version that the workspace already has.
- Disconnecting deletes the integration and its runs. The worker drops the events of an installation that no tenant has.
  The entities stay (Q7). It does not uninstall
  the App in GitHub; the page gives the address where the person does it.
- At most 10 integrations for a tenant, and 1 requested sync a minute for each.

### D10. The data

| Table | Holds | `tayzu_app`, in its tenant | `tayzu_integrations`, all tenants | `tayzu_purge` |
| --- | --- | --- | --- | --- |
| `integration` | Kind, title, installation id (unique), account name, mapping, state, version | All | Read id, tenant, kind, installation and state, never the mapping | Read, delete |
| `integration_run` | The queue and the history: type, state, lease, counts, up to 100 problems | All | Create; take one (state, lease and attempts); delete the old ones | Read, delete |
| `integration_entity` | Which entity it wrote and the last run that saw it | All | Nothing | Read, delete |
| `integration_event` | Delivery id, installation id, type, action, ids, attempts | Insert only | Read, change, delete | Delete by installation |

- The package declares its tables with `drizzle-orm`, the version that the workspace already has.
- Row-level security is enabled and forced on the four, with a policy for each role, and the grants are by column where
  the table says so.
- `integration_event` has no tenant when it arrives: the worker finds it by the installation. It is the only table here
  without `tenant_id`, and no operation returns it.
- The purge deletes the events of an installation before its integration. The coverage test finds tables by their
  `tenant_id`, so this one gets an entry of its own there.
- `tayzu_integrations` reaches no table of the catalog and no table of the authentication. Everything else the worker does
  as `tayzu_app`, inside a tenant.
- Events are deleted after 7 days, or after 1 hour when no tenant has the installation, and runs after 30.
- `tayzu_integrations` also writes `integration.state`, for an account that stopped answering, and reads which tenants are
  being deleted.

### D11. Talking to GitHub

- `fetch` to `https://api.github.com` and `https://github.com` only, written in the code. 15 seconds a
  request, 10 MiB a response. Another host is possible in tests only.
- GitHub answers `301` for a repository that was renamed. The client follows one redirect of a `GET`, to the same host
  only; any other redirect is an error.
- The secrets are the App's private key, its client secret and the webhook's secret, in Key Vault. GitHub lets the first
  two have two values at once, so they rotate without a stop. The webhook's variable accepts two values for that reason.
- The token of an installation lasts an hour and lives in the memory of the worker.
- Each process gets only what it uses, and does not start if it receives a secret of the other. The worker has the id of
  the App and its private key, which reads the accounts of every customer. The API, which faces the internet, has the
  slug, the client id, the client secret and the secret of the webhook, and never the private key.
- An environment has the App or not: `github_app_enabled`, off in both until the App is registered. Without it there is no
  worker, and nothing names the secrets of GitHub. With it, the release identity may also update the worker, the eleventh
  resource of its role, and `TAYZU_ID_005` accepts that one only.
- A deployment gives the worker the same image, by digest, after the migration and with the API.
- The worker is `apps/api/src/integrations-worker.ts`, with two addresses of the database: `DATABASE_URL` as `tayzu_app` and
  `INTEGRATIONS_DATABASE_URL` as `tayzu_integrations`. Its port serves only `/healthz`, for the probes, with no ingress.
- A refusal by the rate limit (`403` or `429`) waits for `retry-after`; without it, for `x-ratelimit-reset` when nothing
  remains; without both, a minute, and longer each time.
- It stops at 90% of the installation's rate limit. A request waits up to a minute in all, and past it the work goes back to
  the queue (D7). Until then no other request goes out for that installation.
- A `GET` that fails by the network, by its time or with a `5xx` is tried again twice, after 1 and 5 seconds.
- A refused token or a removed App changes the state of the integration to `needs_attention`.
- No library for GitHub: it is four calls and one signature, which `node:crypto` makes.

### D12. The page

- _Settings > Integrations_, for administrators. A card for GitHub: connect, or its account, state and last sync.
- The detail: the last syncs with counts for each kind and their problems, the mapping in a text area with its
  errors by line, sync now, disconnect.
- While a sync is waiting or running, the page asks again every 5 seconds.
- The addresses: `/settings/integrations`, `/settings/integrations/{integration}` and `/settings/integrations/github/connected`,
  the one that GitHub sends the browser back to.
- That last page takes `state`, `code` and `installation_id` out of the address before anything else, sends them once, and
  goes to the detail. With `setup_action=request` it says that an owner in GitHub must approve the App. With something
  missing, or a refusal, it offers to start again and never says why.
- The browser leaves only for an `https:` address of `github.com`.
- A run that deleted nothing because they were too many says how many, and offers to sync again accepting them, after a
  confirmation. A run that waits for more than 5 minutes says that the syncs may be stopped.
- The page works on the YAML text and sends JSON. An error of the API at `/mapping/resources/0/selector` is shown at the
  line of that part. A conflict of versions keeps the text and offers to load the saved one.
- With an organization connected, the page still offers to connect another one, up to the limit of D9.
- The address to remove the App is that of an organization. The page says in words where it is for a personal account.
- **Known limit:** a verification with Visma Connect leaves the page, so a mapping that was not saved is lost. The browser
  asks before it leaves.
- The web may import `@tayzu/integrations/contract` too, and its pages load apart, as those of the teams.

## Observability contract

Spans, by the worker unless it says otherwise:

| Span | Attributes |
| --- | --- |
| `integrations.<operation>` (API, by the shared pipeline) | The same as an operation of the catalog |
| `integrations.run` | `tayzu.tenant.id`, `tayzu.integration.kind`, `tayzu.integration.run.type`, `tayzu.integration.outcome` |
| `integrations.resource` | `tayzu.integration.object_kind`, `tayzu.integration.outcome` |
| `integrations.event` | `tayzu.tenant.id`, `tayzu.integration.kind`, `tayzu.integration.event_type`, `tayzu.integration.outcome` |
| `integrations.webhook` (API) | `tayzu.integration.kind`, `tayzu.integration.outcome` |

The outcomes of the webhook are `accepted`, `ignored`, `invalid`, `unauthorized` and `rate_limited`. A body that is too large or of
another type is refused before the route and has only the span of the HTTP server.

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
| `catalog.security.integration_deletions_accepted` | info |
| `catalog.security.integration_connection_refused` | warn |
| `integrations.webhook_rejected` | warn |
| `integrations.run_failed`, `integrations.reconciliation_skipped` | warn |
| `integrations.internal_error` | error |

A run ends as its state in the table, or as `interrupted` when it was given back or lost. `interrupted`
is only in the span: the metrics count runs that ended. The webhook ends as its answer, or as `failed` when it could not
store the event, and its span belongs to the instrumentation of the routes of the API. An event ends as `processed`,
`retried`, `postponed`, `given_up` or `lost`. A run whose worker died twice is counted and logged as `run_failed` by the worker that
finds it.

The age of the queue counts from when the work was due: the time of its next try, or the end of a lease that was lost. Work
under way, scheduled for later, or of an integration that no worker takes does not count.

An expression, a value, the name of a repository or an account, and an installation id never reach these signals. The
spans and the audit log of the catalog already have the identifier of an entity, and for a repository that is its name.

## Security assessment (SSA)

| Section | Applies | Where |
| --- | --- | --- |
| SEC01, SEC02 Diagram and surfaces | Yes | The worker, GitHub in both directions, and one public route |
| SEC03 Access control | Yes | One new kind, administrators only (D9); the reach of the integration (D8); the proof of the installation (D2) |
| SEC05 Cryptography | Yes | HMAC-SHA256 and RS256 with `node:crypto`; the inventory gets both |
| SEC06 Misuse | Yes | Limits before work (D3, D4), the rate limit of the public route, one run at a time |
| SEC07 Dependencies | Yes | `jq-wasm`, `yaml` |
| SEC09, SEC10 Secrets | Yes | Three secrets of the environment with their rotation (D11), none of a tenant (D2) |
| SEC12 Tests | Yes | A stub of GitHub; every limit has a test (ADR-0012) |
| SEC14, SEC15 Infrastructure | Yes | The worker has no ingress, its own identity, its own role and its own Cerbos beside it |
| SEC16 Logging | Yes | The contract above |
| SEC13 Deployment | Yes | The worker gets the image of the API by its digest, and the release role gets one resource more, only where the App is (D11) |
| SEC04, SEC08, SEC11 | No | No passwords, uploads or emails |

## Risks

- **[A mapping that uses all its memory]** → The module stops at 256 MiB, its resource fails (D4), and the others continue.
- **[A wrong mapping deletes many entities]** → The rule of the half (D5).
- **[jq in the API when a mapping is saved]** → A thread, 2 seconds, no data, high-risk operation.
- **[Personal data]** → A pull request has the login of its author, and a team has its members' count only. No email is
  read. The login stays in the history of changes, which nothing edits, until the organization is purged; the retention
  document says so.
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
| T5: try the connection with the real App, before the first use | GitHub does not document that `state` and `code` come back together after an installation, nor what comes when a person can only ask for it. The code refuses whatever lacks either |
| T6: try the edge with real events of GitHub, with `049` Part B | Its firewall reads the bodies, and the description of a pull request can hold code that looks like an attack. It also allows 1,000 requests a minute for each address, and GitHub sends from few. A refused event is only late: the sync of each hour brings it. An exception for this address of the API is a decision of security, so it waits for the test |
| T7: alerts on `integrations.webhook_rejected` and `integration_connection_refused`, with `049` Part B | They are logged and nothing reads them. A threshold needs the traffic of a real environment, or it only makes noise |
| T8: a load test of the memory of the worker, with `049` Part B: the worst run and the worst batch of events at the same time | Each has a thread of jq. With the limits of D4 the worst run that the security review found levels off near 700 MiB of the 1 GiB of the container, where before it grew without end. A container that dies gives its work to the next one, and a run that kills two fails with `worker_died` |

## Open questions

None.

## Resolved decisions

| Id | Topic | Resolution |
| --- | --- | --- |
| Q1 | Order | `004` after `053`. **The human, 2026-12-23.** |
| Q2 | Size | Split in two: the framework and basic GitHub here, the rest in `054-integrations-github-depth` (D20 of `openspec/project.md`). **The human, 2026-12-23.** |
| Q3 | Mode A, 2026-12-23: five blocking gaps | Closed here: the role of the integration (D8), who can connect an organization (D2), locked entities (D3, D5), the grants of the four tables (D10), and the pipeline of the operations (D9). Its small findings are in D2 to D11. |
| Q4 | OQ1, the queue | PostgreSQL (D7). Rejected: BullMQ with Redis, one more service with tenant data. **The human, 2026-12-23.** |
| Q5 | OQ2, how GitHub connects | One read-only App of Tayzu, that only an owner of the organization in GitHub connects (D2). Rejected: a token of each customer. **The human, 2026-12-23.** |
| Q6 | OQ3, who manages integrations | Only administrators, to see them too (D9). **The human, 2026-12-23.** |
| Q7 | OQ4, disconnecting | The entities stay (D9). Rejected: deleting them. **The human, 2026-12-23.** |
| Q8 | Checkpoint 1 | Approved in chat. **The human, 2026-12-23.** |
| Q9 | Checkpoint 3 of task 2.1 | The migration `0021`: the four tables of D10, their row-level security and the role `tayzu_integrations`. Approved in chat. **The human, 2026-12-23.** |
| Q10 | Checkpoint 3 of task 2.4 | The policy of the kind `integration` for administrators only, its entry in the role policy of the administrator, and tests of the role `integration` on entities. Approved in chat. **The human, 2026-12-23.** |
| Q11 | Checkpoint 3, an index more in `0021` | A partial index on `integration_event` for the events that nobody processed, so that the worker does not read seven days of them every 15 seconds. Approved in chat. **The human, 2026-12-23.** |
| Q12 | (Implementation, task 11.1, orchestrator choice, approved in Q16) An entity whose identifier has a `/` cannot be opened by its address (`003` Q18), so no repository could | The default mapping uses `:`, which no name of GitHub can have: `acme:api` and `acme:api:pull:12`. The rule of the addresses does not change. A mapping of the tenant can still use `/`, and the documentation says what it costs. |
| Q13 | (Implementation, task 11.2, orchestrator choice, approved in Q16) The API received the private key of the App and never used it | It does not receive it, nor the id of the App, and refuses to start with the key (D11). |
| Q14 | (Mode A before Checkpoint 2, recommended option, approved in Q16) Accepting the deletions of a sync deleted many entities with no second factor and no record of who accepted, when deleting one asks for it | An operation of its own, high risk, with a security event (D9). A plain sync stays as it was. |
| Q15 | (Security review before Checkpoint 2, approved in Q16) Six ways for a tenant to stop the syncs of the others, in two passes: the worker slept up to an hour for the limit of one installation, a valid mapping or the entities that wait for a target took all of its memory, one event wrote for an hour, and an old backlog or a new connection always went first. The third pass found none | The work goes back to the queue instead of waiting, with limits of time and turns between tenants (D7), and a limit of output for a page (D4). No change to the migration. |
| Q16 | Checkpoint 2 | Approved in chat, with Q12 to Q15 and the worker as the eleventh resource of the release role (D11). **The human, 2026-12-24.** |
