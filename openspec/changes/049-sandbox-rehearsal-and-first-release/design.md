# Design: 049-sandbox-rehearsal-and-first-release

## Context

`046` declared the Azure platform as code and `050` replaced its email provider. Both are archived
and merged, and nothing is applied. The gates are the 68 rows of `docs/release/rehearsal-runbook.md`
and the 9 rows of `docs/release/first-release-checklist.md`.

**What the human confirmed on 2026-12-22:** no Azure subscription exists yet, no second human is
named, and no relay vendor is chosen (Q1 to Q3).

### What blocks the first apply today

Found by reading the workflow, the IaC and the runbook together. Each is fixed in Part A.

| # | Defect | Evidence |
| --- | --- | --- |
| B1 | The first dispatch cannot finish. The `images` job pushes to the environment's registry, but the registry is created by the apply, and the plan is skipped when `images` fails | `.github/workflows/deploy.yml`, jobs `images` and `plan`; `infra/modules/identities/main.tf` (`azurerm_container_registry`) |
| B2 | After an apply with `workload_secrets_ready` false, the `release` job runs and fails, because no app or job exists | `deploy.yml`, job `release`; `infra/modules/containers/main.tf` (`count` and `for_each` on the variable) |
| B3 | The relay's values have no way in. The variables files set them to null or empty; `-var-file` takes precedence over `TF_VAR_*`, so an environment variable is ignored; and `infra-environments.test.ts` refuses a host-shaped value in those files. The workflow passes none of them | A test with the pinned OpenTofu on 2026-12-22: with the key in the file, the environment's value is ignored; without it, the value is used |
| B4 | Two gates turn switches that cannot be turned. `mount_identity_routes` is set in no variables file and passed by no workflow, and `PASSWORD_RESET_MIN_RESPONSE_MS` is not in `infra/` at all, so it is always 400 ms | `infra/variables.tf`, `infra/workloads.json`; gates `G-MOUNT-SANDBOX`, `G-MOUNT-PRODUCTION`, `G-LOAD-I5` |
| B5 | The runbook cannot be followed in order. Gate 8 holds both applies, but the second needs the secrets and the `tayzu_migrator` role that gates 17 to 19 create, and no step starts before every earlier one has its evidence | `docs/release/rehearsal-runbook.md`, gates 8, 17, 18 and 19 |
| B6 | The API cannot start in the apply that creates it. At startup it checks both of its database roles, but those roles come from the first migration, which runs in the release after that apply, and they have no password yet. The new revision never becomes healthy, so the apply may fail before any migration | `apps/api/src/bootstrap.ts`, `assertRuntimeRole`; found while writing the runbook on 2026-12-22 |
| B7 | The first migration fails. `tayzu_migrator` gets `CREATE` on the database only, and since PostgreSQL 15 that does not allow a table in the schema `public`. CI does not see it, because it migrates as a superuser | A local PostgreSQL 18 on 2026-12-22, as a role without superuser: `permission denied for schema public` |
| B8 | Nothing creates the database `tayzu`, and no document names it | No `azurerm_postgresql_flexible_server_database` in `infra/`, and no step in the runbook |

Two smaller gaps go with them: the checklist's production repeats omit every email gate, although
the credential, the DNS records and the tracking setting are per environment; and
`docs/security/secrets.md` does not list `PUBLIC_HOST`, which the release's smoke request reads.

### Other facts

- The repository is **public**. Issues, workflow logs, job summaries and artifacts can be read by
  anyone (artifacts by any signed-in user). The runbook puts evidence in "the rehearsal issue".
- `/healthz` reads no database and the migrations create a role only when it does not exist. So with
  the runtime roles created before the apply, with their passwords, the API becomes healthy on an
  empty database (D11). Without them it does not start (B6).
- Workflow dispatch runs only from `master`, so every pipeline fix must be merged before it can be
  rehearsed.
- A Defender plan and the monthly budget are subscription-wide (`046` Q107).
- **References** (`openspec/project.md` section 22): the relevance matrix has no row for `049`. No
  decision below relies on a report.

## Goals / Non-Goals

**Goals:**

- Fix B1 to B8 offline, with tests, so that the first apply is limited by the entry conditions only.
- Record the evidence of every gate without publishing anything about the deployed platform.
- Release production with the identity routes mounted as the last step.

**Non-Goals:**

- A second path to Azure. Every apply and release goes through `deploy.yml`.
- Letting the agent log in to Azure, run an apply or approve a deployment. It prepares, reads
  redacted evidence and fixes the repository.
- Active DAST, a chaos test or a capacity benchmark.

## Decisions

### D1. Two parts, one change

Part A (groups 1 to 6) needs no Azure and is merged on its own, with its own Checkpoint 2. Part B
(groups 7 to 10) starts when all the entry conditions hold. The change stays open between the two and is archived
after production. Fixes found in Part B are separate pull requests, each with its Checkpoint 2,
because a dispatch runs only from `master`.

_Alternative_: move Part A to a new change. Rejected: its tasks exist only to make these gates
runnable, and the specs would be split over two changes. (OQ3)

**Entry conditions of Part B:**

| Input | Owner | Needed by |
| --- | --- | --- |
| The Azure subscriptions, in the number OQ2 decides, with rights to create role assignments | Owner | Group 7 |
| The second human's GitHub account, and their agreement to review every plan and apply | Owner | Group 7 |
| The relay vendor, accepted against `G-EMAIL-RELAY-VENDOR` | Owner | Group 7 |
| The public host name of each environment, and who delegates its DNS zone | Owner | Group 7 |
| The Visma Connect test client, then the production client | Owner | Group 7, then task 9.1 |
| The PIM operator group and a second approver for its activation | Owner | Group 7 |
| The date the owner completed the annual security training (`046` Q120) | Owner | Group 10 |

### D2. The scope of a dispatch (B1, B2)

`deploy.yml` gains a choice input `scope`:

| Scope | Jobs that run | Used for |
| --- | --- | --- |
| `full` (default) | `images`, `plan`, `apply`, `release` | Every normal deployment, as today |
| `infrastructure` | `plan`, `apply` | The first apply of an environment. The three image variables stay unset, as `046` Q116 allows |
| `images` | `images` | The first push to the new registry, so that the pull request that turns on `workload_secrets_ready` finds the `master` tag and its plan can pass |

Every scope keeps the same GitHub environments, reviewers, `master`-only rule and encrypted plan file.

GitHub skips a job when any job earlier in its `needs` chain was skipped, unless its condition uses a
status function. The conditions are therefore explicit: `plan` runs on a dispatch only when `images`
succeeded (`full`) or was skipped by `infrastructure`; `apply` requires
`!cancelled() && needs.plan.result == 'success'`; `release` requires both the apply and the images to
have succeeded.

Skipping `images` would also skip the only check that CI passed for the commit (`046` Q117 F3), so on
a dispatch the plan job itself requires CI's IaC job to have concluded `success` for that commit.

The input is compared in `if:` expressions only and never reaches a shell (`046` D9, N5). An
`infrastructure` dispatch in an environment whose workloads are on fails its plan, because the module
preconditions require the images; it fails closed and changes nothing.

_Alternatives_: create the registry in the bootstrap (rejected: it would leave the IaC, its policies
and its drift detection); make the push tolerate a missing registry (rejected: it would hide a real
push failure in every later release); a boolean input (rejected: the pull request that turns on the
workloads would always show a failed plan).

### D3. One channel per input (B3, B4)

Every root variable reaches a plan through exactly one channel:

| Channel | Which variables | Rule |
| --- | --- | --- |
| The committed variables file | Sizes, thresholds, switches: nothing that names a host, an address or an identity | Set in both files; the workflow passes no `TF_VAR_*` for it |
| A variable of the `plan-<env>` GitHub environment | Identifiers and host names: everything `046` D1 calls uncommitted except the next row, and now the relay's values | No default, absent from both files, passed by the workflow |
| A secret of the `plan-<env>` GitHub environment | `alert_owner_email`, `alert_gsoc_email`, `monthly_budget_amount` | As above, but masked in the public logs (D7) |
| A secret of the `deploy-<env>` GitHub environment | `database_administrator_password` only (`046` Q74) | Unchanged |
| Written by the workflow | The three image digests (`046` Q116) | Unchanged |

- `smtp_host`, `email_recipient_domain_allowlist`, `email_spf_include`, `email_dkim_records` and
  `email_domain_verification_values` move to the second channel and lose their defaults. A value
  missing in GitHub arrives as an empty string: the validations of the host and of the SPF include
  refuse it (the second stops accepting an empty value), and a list or map does not parse, so the
  plan fails closed. "None" is written explicitly, as `[]` or `{}`.
- `smtp_port` and `email_provider_failure_threshold` stay committed.
- `mount_identity_routes` (`false`) and the new `password_reset_min_response_ms` (`400`) are
  committed in both files. The API receives the second as `PASSWORD_RESET_MIN_RESPONSE_MS`.
- The exemption `050` gave the relay's key names in `infra-environments.test.ts` shrinks to
  `smtp_port`. The static checks read only the variables files, so the task that moves the values
  confirms that the relay's Checkov policy still sees its records and that the skipped checks stay
  at nine.

A test reads the root variables, both files and the workflow, and fails when a variable has no
channel or two. This is what would have caught B3 and B4.

_Alternative_: allow host-shaped values in the files. Rejected: `046` D1 keeps such values out of
the repository, and the repository is public.

### D4. Staged switches

`workload_secrets_ready`, `mount_identity_routes` and `purge_job_enabled` change during Part B, each
through a reviewed pull request that touches one environment's file. One table holds the expected
stage of each environment, and every test that pins a switch to `false` today
(`infra-environments.test.ts`, `infra-workloads.test.ts`) reads it, so a change of a switch needs a
change of the table in the same pull request. The order is an invariant: `mount_identity_routes` and
`purge_job_enabled` are refused while `workload_secrets_ready` is false.

### D5. The order of the runbook (B5)

A gate whose evidence comes from two moments becomes two gates:

| Today | Before | After |
| --- | --- | --- |
| `G-APPLY-SANDBOX` | `G-APPLY-SANDBOX-INFRASTRUCTURE` | `G-APPLY-SANDBOX-WORKLOADS` |
| `G-DB-CREATEROLE-REHEARSAL` | the same id: the database, `tayzu_migrator` and the runtime roles created (D11) | `G-DB-FIRST-MIGRATION` |
| `G-EMAIL-SMTP-CREDENTIAL` | the same id: the secrets set | `G-EMAIL-SMTP-ROTATION`: one rotation with a confirmed send |
| `G-EMAIL-SMTP-SMOKE` | the same id: the smoke script prints `ok` | `G-EMAIL-INVITATION`: an invitation received, and the revoked-credential alert |

`G-APPLY-PRODUCTION` is split like the sandbox's. The sandbox order:

1. **Inputs**: the second human, the bootstrap, the state controls, the relay vendor, the Visma
   Connect test client, and last the GitHub settings (Q27).
2. **Infrastructure**: the plan identity's check, `G-APPLY-SANDBOX-INFRASTRUCTURE`, then what it
   created (rule set version, plan decryption, the delete locks (Q26), encryption drift, Entra
   administrator, decrypted state, DNS and certificate, Private Link approval, Defender, Activity Log, operator path).
3. **Secrets**: the database, `tayzu_migrator`, the runtime roles with their passwords (D11), the
   relay credential and every other secret, through the operator path.
4. **Workloads**: the `images` dispatch; `workload_secrets_ready` on by pull request;
   `G-APPLY-SANDBOX-WORKLOADS`, a `full` dispatch that also releases; the first migration;
   then the ingress, release, job, database and collector gates.
5. **Everything provable with the routes unmounted**: first the bootstrap CLI, the backfill and the
   reconcile, because two telemetry gates need a signed-in user (Q30); edge, negative and telemetry
   gates; the smoke, the rotation, SPF, DKIM and DMARC, and tracking off; the Visma Connect run and the SSO gates, which do not depend on the switch; `044`
   gates 1 and 3; the unfilled items of task 1.2.
6. **`G-MOUNT-SANDBOX`.**
7. **Only what needs the routes**: `G-EMAIL-INVITATION`, `G-LOAD-I5` and `G-DAST-ZAP-SANDBOX`.

Step 7 after step 6 narrows, **for the sandbox only**, `046` Q18, `044` gates 4 and 7, the note in
`docs/security/dependencies.md` and the main spec's rule that every hand-off item is closed first.
The reason is that a reset time, a scan of the routes and a real invitation cannot be observed while
the routes do not exist; `043` and `044` already asked for the scan with the switch on. The sandbox
then holds synthetic users only and sends only to allowlisted domains. Production keeps the rule
exactly: its mount is the last step (Q15).

Production starts with `G-ID-VISMA-PRODUCTION-CLIENT`, because the client id is an input of its first
plan and its secret is needed before the workloads.

### D6. Production repeats

The checklist gains one row per gate that must be proven again in production, instead of a list
inside one row, so that each has its own evidence. A repeated gate's id is the sandbox gate's with
the suffix `-PROD`:

- **Infrastructure**: `G-DELETE-LOCKS`, `G-STATE-DECRYPTED-INSPECTION`, `G-PEER-ENCRYPTION-NO-DRIFT`,
  `G-ENTRA-DB-ADMIN`, `G-DNS-CERTIFICATE`, `G-PRIVATE-LINK-APPROVAL`, `G-PLAT-DEFENDER`,
  `G-TEL-ACTIVITY-LOG-EXPORT` (each subscription has its own, Q12), `G-PLAT-OPERATOR-PATH-PIM`.
- **Database and jobs**: `G-DB-CREATEROLE-REHEARSAL`, `G-DB-ROLE-PASSWORDS`,
  `G-DB-ROLE-PASSWORDS-SET`, `G-DB-RUNTIME-ROLE-ATTRIBUTES`, `G-PLAT-BOOTSTRAP-CLI-JIT`,
  `G-DB-USER-BACKFILL-RECONCILE`. The first migration is `G-REL-MIGRATIONS-0016-0018`.
- **Email**: `G-EMAIL-SMTP-CREDENTIAL`, `G-EMAIL-SMTP-SMOKE`, `G-EMAIL-SPF-DKIM-DMARC`,
  `G-EMAIL-TRACKING-OFF`.
- **Edge**: `G-INGRESS-N8`, `G-EDGE-TLS-HSTS`, `G-EDGE-DNS-DDOS`, `G-EDGE-XFF-SPOOF`,
  `G-EDGE-HEADERS` and the four `G-NEG-*` gates.
- **Telemetry**: `G-COLLECTOR-INGESTION`, `G-TEL-RECORDS-RETENTION`,
  `G-TEL-ALERT-QUERIES-TEST-ALERT`.

### D7. Evidence stays private, its index is public (OQ1)

- **The evidence** (command output, screenshots, query results) goes to a private location the owner
  controls, chosen in OQ1, never to an issue, a pull request or a commit of this repository.
- **The index**, `docs/release/evidence-index.md`, has one row per gate: id, result (`pending`,
  `pass`, `fail`, `not applicable` with a reason), date, who recorded it (role, not name) and an
  opaque reference such as `EV-018`. It never holds a resource id, a host name or an output.
- A test keeps the index and the two gate tables in step: the same gates in the same order, no row
  `pass` without a date and a reference, and no row `pass` while an earlier one is `pending`.
- **The deployed-state SSA record** lists open weaknesses, so it is evidence: it goes to the private
  location and only its index row is public (Q16).
- **The workflow logs stay public.** The runner prints a job's `env` block in every step, and masks
  secrets only; `sensitive = true` hides a value from the plan text, not from that block. The two
  notification addresses and the budget therefore become secrets (D3), and every
  `az containerapp ... update` runs with `--output none`, because it would print the whole resource.
  What stays visible is resource names, identifiers, the public host name and the relay's public DNS
  values. None is a secret; it is recorded as a residual in `attack-surfaces.md`.

### D8. Rehearsal tools

Scripts in `scripts/rehearsal/`, run with `tsx` by whoever records the evidence. They read their
target from the environment, accept only `https:` and refuse redirects to another host. They
print names, status codes and durations, never a cookie, a token, an address or a response body.

| Script | Gates | What it does |
| --- | --- | --- |
| `edge-probe.ts` | `G-EDGE-HEADERS`, `G-EDGE-XFF-SPOOF`, `G-NEG-HOST-SPOOF-COLLECTOR`, `G-NEG-DEFAULT-DOMAIN`, `G-NEG-WAF-PAYLOAD` | A small fixed set of requests: the security headers on a page, an API route and a `404`; the rate-limit bucket with and without a forged `X-Forwarded-For`; a forged `Host`; the Front Door default domain; one harmless string the managed rules block. One pass or fail line per check |
| `reset-timing-probe.ts` | `G-LOAD-I5` | A bounded number of password-reset requests for a known and an unknown synthetic address, spaced to stay under the route's limits; prints p50, p95 and p99 of each and their difference. Refuses the environment name `production` and stops at the first `429` |
| `queries/*.kql` | `G-TEL-*`, `G-COLLECTOR-*` | One query per telemetry gate, with what a pass looks like in its first comment. A test checks that each reads only declared tables and names, like the alert queries (`046` D11) |

`dast.sh` gains `remote-scan`: the same pinned ZAP image, rules and passive scan against
`DAST_REMOTE_URL`, without the local stack, followed by the probe of `044` D17, which `044` gate 4
requires against the sandbox with the switch on. It scans what an anonymous visitor reaches; the
authenticated API scan stays in CI, against the same commit.

The timing of `G-LOAD-I5` is measured with `password_reset_min_response_ms` set to 1 in the sandbox,
because the padding hides the work it must cover, and then set above the slowest answer of at least
four runs in both files (Q23).

_Alternative_: a load-testing tool such as k6. Rejected: a new dependency for one route whose own
rate limits rule out a high request rate.

### D9. Address validation (`050` Q31 G4)

`PLAIN_ADDRESS` in `sender.ts` accepts only printable ASCII without spaces in the local part, and a
domain made of DNS labels. It refuses DEL and every non-ASCII character. The adapter sends no
`SMTPUTF8`, so a non-ASCII address cannot be delivered today either; it is refused before a
connection is opened instead of by the relay. The sender address uses the same rule, so the EHLO
name derived from it is always a valid host name.

### D10. What the agent does in Part B

Every command that changes Azure or GitHub settings is run by a human. For each gate the agent
prepares the exact commands, reads the redacted output the human shares, updates the index by pull
request, and fixes defects in the repository. The harness deny rules (`046` Q52) stay.

A gate that fails stops the sequence. Its fix is a reviewed pull request, and the gates it affects
are run again.

### D11. The database before the workloads (B6, B7, B8)

Two SQL files in `scripts/rehearsal/` prepare the database through the operator path, in step 3,
before any workload exists:

- `database-admin.sql`, run by the server administrator: creates the database `tayzu` and
  `tayzu_migrator` with `CREATEROLE`, and grants it `CREATE` on the database and `USAGE` (with the
  grant option) and `CREATE` on the schema `public`. Nothing else.
- `database-roles.sql`, run by `tayzu_migrator`: creates the six runtime roles with exactly the
  attributes the migrations give them, and sets their passwords. `tayzu_migrator` stays the role that administers them.

So step 3 runs in this order: `G-DB-ROLE-PASSWORDS` generates the seven passwords and stores them in
Key Vault, `G-DB-CREATEROLE-REHEARSAL` runs the first file, and `G-DB-ROLE-PASSWORDS-SET` runs the
second. `046` asks for the `CREATEROLE` rehearsal before any other database step; it still is the
first one that touches the server.

**The server never receives a password in clear (Q29).** `pg_stat_statements`, Query Store and the
server log can keep the text of `ALTER ROLE … PASSWORD`. So `scripts/rehearsal/scram-verifier.mjs`
(`node:crypto` only) reads a password from the environment and prints its SCRAM-SHA-256 verifier,
and the files take verifiers, from environment variables and never from an argument. A verifier of a
256-bit random password does not give the password back. A rotation uses the same script.

The names are fixed in the files and the passwords never are. Tests keep the role list and the
attributes equal to those of the migrations, and apply every migration as a role that has only the
grants of the first file. The API then starts on the empty database, the release migrates it, and
one `full` dispatch is enough. This was run once by hand on a local PostgreSQL 18 with the real API:
healthy on the empty database, migrated while it was running, and answering afterwards.

_Alternatives_: a separate switch for the API, or a dispatch scope that only migrates (rejected: a
new stage and more workflow for a problem that ordering solves); the API tolerating a missing role
at startup (rejected: that check is a security control and fails closed on purpose); the database
as an IaC resource (rejected for now: its roles and grants are not in the IaC either, and the two
belong together).

## Observability contract

No new span, metric or log event, and no change to an existing one. The rehearsal scripts emit no
telemetry. The evidence queries read only names the existing contracts declare.

## Security considerations (SSA SEC01-SEC16 mapping)

| Section | Applies | Part A | Part B |
| --- | --- | --- | --- |
| SEC01 Diagram | Yes | No component changes | The Azure components marked current, PNG exports regenerated |
| SEC02 Attack surfaces | Yes | Addresses and the budget masked in the public logs; the rest recorded as a residual (D7) | The edge and negative probes, in both environments |
| SEC03 Access control | Yes | No policy change; no new role | PIM group, access review, refusals of non-members |
| SEC04 Password storage | N/A | Unchanged | — |
| SEC05 Cryptography | Yes | Unchanged | TLS report, `verify-full` against the real server |
| SEC06 Misuse | Yes | The mount switch refused before the secrets exist (D4) | Reset timing, WAF, `X-Forwarded-For` |
| SEC07 Dependencies | Yes | None added | — |
| SEC08 File upload | N/A | No upload | — |
| SEC09 Secrets in code | Yes | Host names and relay values leave the committed files (D3); the evidence index holds none | — |
| SEC10 Secret management | Yes | Unchanged | Values set out of band, one rotation of each kind, a decrypted state inspected |
| SEC11 Phishing | Yes | Stricter addresses (D9) | SPF, DKIM and DMARC pass, tracking off |
| SEC12 Testing | Yes | Tests for every item of Part A | DAST of the deployed sandbox |
| SEC13 Secure deployment | Yes | The infrastructure-only dispatch keeps both approvals (D2) | The second human, environment settings, first apply and release |
| SEC14 Infra permissions | Yes | No new role | Role assignments compared with `secrets.md` |
| SEC15 Network and host | Yes | Unchanged | Vault, database and registry refused from outside |
| SEC16 Logging | Yes | Evidence queries | Retention, alerts, collector loss, export timed |

The SSA in Mode B covers the deployed state (`G-REL-FULL-SSA`), with the training date and the
previous year's improvement items that `046` handed over.

## Risks / Trade-offs

- [The entry conditions may take weeks] → Part A does not wait for them, and the roadmap can continue
  with `047` meanwhile (OQ3).
- [Part A changes a workflow that cannot be run] → Its text tests cover each condition, for every
  scope and result; the first dispatch proves it, and it only plans until a human approves.
- [Relay values typed into GitHub are not reviewed in a pull request] → The plan shows the DNS records
  and the relay host, and the second human approves that plan.
- [The sandbox's identity routes are mounted before three gates] → Only the gates that need the
  routes come after; synthetic users only and an allowlist of recipient domains (D5).
- [The API runs before its database roles have passwords] → `/healthz` reads no database, so the
  release completes; until the operator sets the passwords every query fails closed. No user has the
  address yet.
- [Same-zone HA in production] → Inherited from `046` Q53; retried on the day.
- [Azure behaves differently from the static checks] → This is what the sandbox is for. A finding is
  fixed by a reviewed pull request before production starts.

## Migration Plan

1. Part A merges. Nothing reaches Azure: `TAYZU_DEPLOY_ENABLED` is unset.
2. Part B follows the runbook in the sandbox, then the checklist in production.
3. Rollback: a release goes back to the previous digests; an infrastructure change is reverted and
   its plan reviewed; the mount switch is turned off by the pull request that reverts it. Before the
   first real user, an environment can also be destroyed and created again by the human.

## Tickets (not built in this change)

| Ticket | Item |
| --- | --- |
| Authenticated DAST of the deployed sandbox | `remote-scan` is anonymous (D8); the authenticated scan needs a seeded session in Azure |
| A ZAP port clash in CI | The API scan of master's run on 54ab0d8 failed once because ZAP could not bind its proxy port; a single retry on that error alone would avoid a red run |
| A ZAP false alarm on the temporary password | `POST /v1/users` answers with a random temporary password, and about 1 in 580 contains `$#` and four letters or digits, which ZAP's rule 10099 reads as Perl source (seen on 04e3ee9). Leaving `#` out of the generator's symbols ends it and costs about half a bit of roughly 147; ignoring the rule would hide real findings |

## Resolved decisions

| # | Question | Decision |
| --- | --- | --- |
| Q1 | Does an Azure subscription exist | None yet. An entry condition of Part B. Answered by the human in chat on 2026-12-22. |
| Q2 | Who is the second human | Not named yet. Part B's first gate, as `046` Q49 says. Answered by the human in chat on 2026-12-22. |
| Q3 | Is the relay vendor chosen | Not yet. An entry condition of Part B; the owner chooses from Visma's contracted vendors (`050` Q22). Answered by the human in chat on 2026-12-22. |
| Q4 | What comes next if the inputs take time | `047-catalog-ui-customization`, which needs no Azure. Answered by the human in chat on 2026-12-22, recommended option. Whether Part A goes before it is OQ3. |
| Q5 | How the first apply runs without a registry (B1, B2) | An `infrastructure_only` dispatch (D2). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-22.** |
| Q6 | How the relay's values reach the plan (B3) | GitHub environment variables, removed from the committed files, with one channel per variable enforced by a test (D3). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-22.** |
| Q7 | How the switches are turned (B4) | Committed per environment, changed by reviewed pull request, with their order enforced (D3, D4). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-22.** |
| Q8 | The runbook's order (B5) | Each environment's apply split into two gates; the sandbox mounted before the gates that need its identity routes, which narrows `046` Q18 for the sandbox only (D5). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-22.** |
| Q9 | Rehearsal tools | Small `tsx` scripts and committed queries, no load-testing dependency (D8). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-22.** |
| Q10 | The `050` G4 ticket | Closed here (D9). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-22.** |
| Q11 | Where the evidence goes (OQ1) | A private location in Visma's Microsoft 365 or another store the owner controls, with only the index in this repository, which stays public (D7). Answered by the human in chat on 2026-12-22, recommended option. |
| Q12 | One subscription or two (OQ2) | Two, sandbox and production, so `defender_plans_enabled` stays on in both files. Answered by the human in chat on 2026-12-22, recommended option. |
| Q13 | The order of Part A and `047` (OQ3) | Part A now, then `047` until the entry conditions hold, then Part B; `openspec/project.md` is amended (task 6.1). Answered by the human in chat on 2026-12-22, recommended option. |
| Q14 | Checkpoint 1 | Approved by the human in chat on 2026-12-22, with Q5 to Q10 and the earlier sandbox mount of D5. |
| Q15 | Which gates may follow the sandbox's mount (SSA Mode A, gap 4) | The mount needs every gate that can be proven with the routes unmounted, among them TLS and HSTS, DDoS, the backfill and the reconcile, `044` gates 1 and 3, tracking off and DMARC. After it come only the reset timing, the DAST and the real invitation (D5). The option the human chose also listed the Visma Connect run after the mount; it does not depend on the switch, so it stays before it, which is stricter. Sandbox only. Answered by the human in chat on 2026-12-22, recommended option. |
| Q16 | Where the deployed-state SSA record goes | The private location, with only its index row here (D7). Answered by the human in chat on 2026-12-22, recommended option. |
| Q17 | Addresses in the public logs (SSA Mode A, gap 1) | `alert_owner_email`, `alert_gsoc_email` and `monthly_budget_amount` become secrets of `plan-<env>`, and the `az` updates print nothing (D3, D7). Amends `046` Q74's "only secret" and D9 b8 in the stricter direction. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q18 | Gates with evidence from two moments, and gates placed before what they read (SSA Mode A, gaps 2 and 3) | Split in two, and the order of D5. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q19 | A boolean or a scope for the dispatch (SSA Mode A, non-blocking) | A `scope` of `full`, `infrastructure` or `images`, and the plan checks CI's IaC job itself (D2). Refines Q5. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q20 | Tasks done as one cycle | 2.1, 2.2 and 2.4 edit one workflow and one test file, and their conditions depend on each other, so they are one red-green cycle and one commit; so are 2.3, 2.5, 2.6 and 2.7, which share the variables files. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q21 | `TAYZU_APP_006` refuses a file with `workload_secrets_ready` on (found in the 2.7 red phase) | The policy proves that every app, job and secret read is counted on the switch, which it can only see with the switch off, so the pull request of task 8.3 would fail CI. `infra-check.sh` runs that one policy over a copy of each environment's file with the switch off, and every other check over the committed file. No check is skipped and the count of skipped checks stays at nine (task 2.8). **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q22 | A character whose lower-case form is ASCII, such as the Kelvin sign U+212A (found in the 5.1 red phase) | No change. The allowlist wrapper canonicalizes first and sends to the canonical address, so the message goes to the owner of the ASCII address and never to the submitted form; an address that is not canonicalized is refused by D9. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q23 | How many samples the timing probe takes (found in the 4.3 red phase) | At most 5 per address and run. The sixth reset for one address in an hour, and the eleventh from one client address, silently take the cheaper suppressed path, so a longer run would measure a value that is too low. The caps are a security control and stay as they are. `G-LOAD-I5` therefore records at least four runs, each an hour or more apart, and sets the response time above the slowest answer of all of them, which is never below the p99. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q24 | `remote-scan` without its origin or known address (found in the 4.5 red phase) | Refused before the scan starts, naming the variable, so a run never passes with half of the evidence. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q25 | The `044` probe follows redirects (found in the group 4 green phase) | It never follows one: `remote-scan` now points it at a deployed host, where a `307` would forward the known address to another server. A redirect counts as the answer it is, so the coverage check judges it (task 4.6). **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q26 | The delete locks of `046` D4 (found in the group 3 red phase) | `G-BOOTSTRAP` asked for locks on the workspace, the Key Vault and the database server, which only the first apply creates. The bootstrap keeps the locks of the state account and its own vault, and a new gate, `G-DELETE-LOCKS`, right after the infrastructure apply, covers the other three in each environment (`G-DELETE-LOCKS-PROD`). **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q27 | Two gates and one order D5 left open (found in the group 3 red phase) | `G-JOB-BACKFILL-SIDECAR` and `G-EMAIL-DATA-LOCATION-RETENTION` go in step 5, before the mount. `G-DEPLOY-ENABLED` closes step 1, as task 7.4 says, so nothing can be dispatched before every input exists. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q28 | The first start of the API, the first migration and the database (B6, B7, B8; found while writing the runbook) | The database, `tayzu_migrator` and the runtime roles are created before the workloads apply, by two reviewed SQL files (D11, task 3.5). The passwords are set in the same step, so `G-DB-ROLE-PASSWORDS-SET` moves before the apply and the second `full` dispatch goes away. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q29 | Role passwords reach the server in clear (second SSA run, blocking) | The operator's shell computes SCRAM-SHA-256 verifiers and only those reach the server (D11). Confirmed on 2026-12-22 with a local PostgreSQL 18: `pg_stat_statements` kept the text of `ALTER ROLE` with the password. That Azure accepts a verifier is not verified offline; if it does not, the step fails closed and nothing is created. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q30 | Two telemetry gates come before any user exists (blocking) | `G-PLAT-BOOTSTRAP-CLI-JIT` and `G-DB-USER-BACKFILL-RECONCILE` open step 5. `G-TEL-RECORDS-RETENTION` needs a Cerbos decision, which an anonymous request never produces, and `G-TEL-NO-THIRD-PARTY-ERROR-TEXT` needs a sign-in. The latter forces both errors at once with the routes unmounted: `tayzu_migrator` adds a `CHECK (false) NOT VALID` constraint to `auth.session`, a synthetic user signs in, and the constraint is dropped. In the sandbox only. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q31 | The operator group has no documented Key Vault role (blocking) | Key Vault Secrets Officer, eligible through PIM and scoped to that environment's vault, assigned by hand after the infrastructure apply, with its evidence in `G-PLAT-OPERATOR-PATH-PIM` of each environment. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q32 | Three release gates ask for evidence the workflow never prints | The release job prints the `yq` version, each new status name of the migration execution, and the HTTP status of the smoke request instead of its body. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q33 | `remote-scan` can be pointed at production; `CODEOWNERS` does not cover `scripts/` | `remote-scan` requires `DAST_REMOTE_ENVIRONMENT=sandbox`, like the timing probe. `/scripts/** @nahuex` joins `CODEOWNERS`. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q34 | The apply job cannot mask the two addresses; a masked budget equal to a public number can be inferred | Both are recorded in `docs/security/`, with the advice to choose a budget that appears nowhere in `infra/`. Not masked in the apply: it would copy two more secrets into another environment for a provider error that has not been seen. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q35 | The client address query reads only the properties | It also counts the older keys the collector deletes, the `ClientIP` column (other than the masked `0.0.0.0`) and a `Url` with a query string. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q36 | The server's log keeps whole rows (third SSA run, blocking; inherited from `046`) | The server parameter `log_error_verbosity` is `terse`, set by the IaC with a policy of its own, so an error never logs its `DETAIL`, which quotes the row. Confirmed on 2026-12-22 with a local PostgreSQL 18: `default` logged the row and `terse` did not. `G-TEL-NO-THIRD-PARTY-ERROR-TEXT` also searches `PGSQLServerLogs` for the detail. Residual: a primary message can still quote one malformed value, for example of a `uuid`; the API validates its input before the database, and the statement is logged with placeholders. That Azure accepts the parameter is proven by the first apply. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q37 | The first user's password expires in 48 hours, and an administrator without MFA produces no Cerbos decision | `G-PLAT-BOOTSTRAP-CLI-JIT` of each environment includes the first sign-in within 48 hours, the password change and the MFA enrolment. Its evidence is the completion line with the password and the address removed: the CLI prints both. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q38 | Checkpoint 2 of Part A | Approved by the human in chat on 2026-12-22, with Q15 to Q37 as recorded. Merged as nahuex/tayzu#73 (994b71b). The `#` of the temporary password symbols stays. The change stays open for Part B. |

## Open Questions

None. OQ1 to OQ3 were answered by the human in chat on 2026-12-22 (Q11 to Q13).
