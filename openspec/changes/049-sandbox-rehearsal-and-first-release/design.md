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

Two smaller gaps go with them: the checklist's production repeats omit every email gate, although
the credential, the DNS records and the tracking setting are per environment; and
`docs/security/secrets.md` does not list `PUBLIC_HOST`, which the release's smoke request reads.

### Other facts

- The repository is **public**. Issues, workflow logs, job summaries and artifacts can be read by
  anyone (artifacts by any signed-in user). The runbook puts evidence in "the rehearsal issue".
- `/healthz` reads no database, so the API revision becomes healthy before the first migration. The
  runtime roles are created by the migrations without a password, so the API cannot query until the
  operator sets their passwords after the first migration.
- Workflow dispatch runs only from `master`, so every pipeline fix must be merged before it can be
  rehearsed.
- A Defender plan and the monthly budget are subscription-wide (`046` Q107).
- **References** (`openspec/project.md` section 22): the relevance matrix has no row for `049`. No
  decision below relies on a report.

## Goals / Non-Goals

**Goals:**

- Fix B1 to B5 offline, with tests, so that the first apply is limited by the entry conditions only.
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
| The Visma Connect test client, then the production client | Owner | Groups 8 and 9 |
| The PIM operator group and a second approver for its activation | Owner | Group 7 |
| The date the owner completed the annual security training (`046` Q120) | Owner | Group 10 |

### D2. An infrastructure-only dispatch (B1, B2)

`deploy.yml` gains a boolean input `infrastructure_only`, default `false`. When it is `true`:

- `images` and `release` are skipped, and the plan's "Take the pushed images" step does not run, so
  the three image variables stay unset, as `046` Q116 already allows;
- `plan` and `apply` run unchanged, with the same environments, reviewers and encrypted plan file.

GitHub skips a job when any job earlier in its `needs` chain was skipped, unless its condition says
otherwise. `apply` therefore requires `needs.plan.result == 'success'` explicitly behind a status
function, so it runs after a skipped `images` job and never after a failed or cancelled plan.

The input is compared in `if:` expressions only and never reaches a shell (`046` D9, N5).

An apply with `infrastructure_only` in an environment that already runs is harmless: OpenTofu
ignores image changes, and the plan is reviewed as always.

_Alternatives_: create the registry in the bootstrap (rejected: it would leave the IaC, its policies
and its drift detection); make the push tolerate a missing registry (rejected: it would hide a real
push failure in every later release).

### D3. One channel per input (B3, B4)

Every root variable reaches a plan through exactly one channel:

| Channel | Which variables | Rule |
| --- | --- | --- |
| The committed variables file | Sizes, thresholds, switches: nothing that names a host, an address or an identity | Set in both files; the workflow passes no `TF_VAR_*` for it |
| A variable of the `plan-<env>` GitHub environment | Everything `046` D1 calls uncommitted, and now the relay's values | No default, absent from both files, passed by the workflow |
| A secret of the `deploy-<env>` GitHub environment | `database_administrator_password` only (`046` Q74) | Unchanged |
| Written by the workflow | The three image digests (`046` Q116) | Unchanged |

- `smtp_host`, `email_recipient_domain_allowlist`, `email_spf_include`, `email_dkim_records` and
  `email_domain_verification_values` move to the second channel and lose their defaults. A value
  missing in GitHub arrives as an empty string: the host's validation refuses it and a list or map
  does not parse, so the plan fails closed. "None" is written explicitly, as `[]` or `{}`.
- `smtp_port` and `email_provider_failure_threshold` stay committed.
- `mount_identity_routes` (`false`) and the new `password_reset_min_response_ms` (`400`) are
  committed in both files. The API receives the second as `PASSWORD_RESET_MIN_RESPONSE_MS`.
- The exemption `050` gave the relay's key names in `infra-environments.test.ts` shrinks to
  `smtp_port`.

A test reads the root variables, both files and the workflow, and fails when a variable has no
channel or two. This is what would have caught B3 and B4.

_Alternative_: allow host-shaped values in the files. Rejected: `046` D1 keeps such values out of
the repository, and the repository is public.

### D4. Staged switches

`workload_secrets_ready`, `mount_identity_routes` and `purge_job_enabled` change during Part B, each
through a reviewed pull request that touches one environment's file. The test that pins them today
to `false` becomes a table of the expected stage of each environment, so a change of a switch needs
a change of the table in the same pull request. The order is an invariant: `mount_identity_routes`
and `purge_job_enabled` are refused while `workload_secrets_ready` is false.

### D5. The order of the runbook (B5)

`G-APPLY-SANDBOX` becomes two gates, and the global order becomes:

1. The second human, the bootstrap, the state controls, the GitHub settings, the relay vendor.
2. `G-APPLY-SANDBOX-INFRASTRUCTURE`: the infrastructure-only dispatch, `workload_secrets_ready`
   false. Then the checks that need only the infrastructure (state, DNS, encryption, Defender,
   Entra administrator, operator path).
3. Through the operator path: `tayzu_migrator` pre-created, the role passwords generated and stored,
   the relay credential and the other secrets set.
4. `G-APPLY-SANDBOX-WORKLOADS`: `workload_secrets_ready` true by pull request, then a full dispatch,
   which also makes the first release and runs the migrations.
5. The runtime roles' passwords set by `tayzu_migrator`, then every gate that needs a running
   platform.
6. `G-MOUNT-SANDBOX`.

`G-DB-ROLE-PASSWORDS` keeps its id and covers both moments: values in Key Vault before the second
apply, set on the roles after the first migration. `G-APPLY-PRODUCTION` is split in the same way.
Gates that only the identity routes can prove (an invitation that reaches a mailbox, the
password-reset timing, the Visma Connect run) need the routes mounted, so the sandbox is mounted
before them, while it holds synthetic users only and accepts only allowlisted recipient domains.
`G-MOUNT-SANDBOX` then moves ahead of those gates. This narrows `046` Q18, which mounted the
sandbox after all the evidence; production keeps Q18 exactly.

### D6. Production repeats

The checklist gains one row per gate that must be proven again in production, instead of a list
inside one row, so that each has its own evidence. It includes
`G-EMAIL-SMTP-CREDENTIAL`, `G-EMAIL-SPF-DKIM-DMARC`, `G-EMAIL-TRACKING-OFF`, the edge probe of D8,
`G-DB-RUNTIME-ROLE-ATTRIBUTES` and `G-TEL-ALERT-QUERIES-TEST-ALERT`. A repeated gate's id is the
sandbox gate's with the suffix `-PROD`.

### D7. Evidence stays private, its index is public (OQ1)

- **The evidence** (command output, screenshots, query results) goes to a private location the owner
  controls, chosen in OQ1, never to an issue, a pull request or a commit of this repository.
- **The index**, `docs/release/evidence-index.md`, has one row per gate: id, result (`pending`,
  `pass`, `fail`, `not applicable` with a reason), date, who recorded it (role, not name) and an
  opaque reference such as `EV-018`. It never holds a resource id, a host name or an output.
- A test keeps the index and the two gate tables in step: the same gates in the same order, no row
  `pass` without a date and a reference, and no row `pass` while an earlier one is `pending`.
- The workflow logs stay public, so the plan text is visible: resource names, identifiers and the
  public host name, with sensitive variables masked. None of it is a secret, and the IaC is public
  already. Recorded as a residual in `attack-surfaces.md`.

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
`DAST_REMOTE_URL`, without the local stack. It scans what an anonymous visitor reaches; the
authenticated API scan stays in CI, against the same commit.

The timing of `G-LOAD-I5` is measured with `password_reset_min_response_ms` set to 1 in the sandbox,
because the padding hides the work it must cover, and then set above the measured p99 in both files.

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

## Observability contract

No new span, metric or log event, and no change to an existing one. The rehearsal scripts emit no
telemetry. The evidence queries read only names the existing contracts declare.

## Security considerations (SSA SEC01-SEC16 mapping)

| Section | Applies | Part A | Part B |
| --- | --- | --- | --- |
| SEC01 Diagram | Yes | No component changes | The Azure components marked current, PNG exports regenerated |
| SEC02 Attack surfaces | Yes | Public workflow logs recorded as a residual (D7) | The edge and negative probes, in both environments |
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
- [Part A changes a workflow that cannot be run] → Its text tests cover each condition, including the
  skipped `images` job; the first dispatch proves it, and it only plans until a human approves.
- [Relay values typed into GitHub are not reviewed in a pull request] → The plan shows the DNS records
  and the relay host, and the second human approves that plan.
- [The sandbox's identity routes are mounted before all the evidence] → Synthetic users only, an
  allowlist of recipient domains, and the edge and database gates already passed (D5).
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

## Resolved decisions

| # | Question | Decision |
| --- | --- | --- |
| Q1 | Does an Azure subscription exist | None yet. An entry condition of Part B. Answered by the human in chat on 2026-12-22. |
| Q2 | Who is the second human | Not named yet. Part B's first gate, as `046` Q49 says. Answered by the human in chat on 2026-12-22. |
| Q3 | Is the relay vendor chosen | Not yet. An entry condition of Part B; the owner chooses from Visma's contracted vendors (`050` Q22). Answered by the human in chat on 2026-12-22. |
| Q4 | What comes next if the inputs take time | `047-catalog-ui-customization`, which needs no Azure. Answered by the human in chat on 2026-12-22, recommended option. Whether Part A goes before it is OQ3. |
| Q5 | How the first apply runs without a registry (B1, B2) | An `infrastructure_only` dispatch (D2). **Orchestrator choice, open to Checkpoint 1.** |
| Q6 | How the relay's values reach the plan (B3) | GitHub environment variables, removed from the committed files, with one channel per variable enforced by a test (D3). **Orchestrator choice, open to Checkpoint 1.** |
| Q7 | How the switches are turned (B4) | Committed per environment, changed by reviewed pull request, with their order enforced (D3, D4). **Orchestrator choice, open to Checkpoint 1.** |
| Q8 | The runbook's order (B5) | Each environment's apply split into two gates; the sandbox mounted before the gates that need its identity routes, which narrows `046` Q18 for the sandbox only (D5). **Orchestrator choice, open to Checkpoint 1.** |
| Q9 | Rehearsal tools | Small `tsx` scripts and committed queries, no load-testing dependency (D8). **Orchestrator choice, open to Checkpoint 1.** |
| Q10 | The `050` G4 ticket | Closed here (D9). **Orchestrator choice, open to Checkpoint 1.** |

## Open Questions

- **OQ1. Where does the evidence go, given that the repository is public?** (a) A private location in
  Visma's Microsoft 365 or another store the owner controls, with only the index here
  (recommended: nothing about the deployed platform is published, and the reviewers of a public
  repository's environments keep working); (b) a separate private GitHub repository; (c) make this
  repository private, which first needs a check that its GitHub plan offers required reviewers for
  private repositories, since every approval gate depends on them.
- **OQ2. One subscription or two?** (a) Two, sandbox and production (recommended: it isolates the
  sandbox's rights and spending, and the subscription-wide Defender plans and budget have one owner
  each, as `openspec/project.md` assumes); (b) one, with `defender_plans_enabled` turned off in the
  sandbox (`046` Q107).
- **OQ3. In which order do Part A and `047` run?** (a) Part A now, then `047` until the entry
  conditions hold (recommended: Part A is short, its findings are fresh, and the first apply is then
  ready on the day the inputs exist); (b) `047` first, and all of `049` when the inputs exist. Either
  way the execution order in `openspec/project.md` is amended.
