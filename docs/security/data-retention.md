# Data retention and identity runbooks

Design D12 of `openspec/changes/archive/2026-10-14-043-identity-lifecycle-and-org-admin/design.md`
(task 16.5). This file holds the policies and operator runbooks of the identity
lifecycle: the credential rotation cadence, the invitation caps, the email
policy, the repairs for a failed acceptance, the off-boarding step and the
first-deployment run of the bootstrap CLI. Change `045-org-deletion-and-data-retention`
extends it with the retention policy, the erasure statement of org deletion and
the reversal runbook, in [Org deletion and data retention](#org-deletion-and-data-retention).

Secrets, their owners and the emergency flip of the kill switch are in
[Secrets](secrets.md). The routes and the egresses are in
[Attack surfaces](attack-surfaces.md). Alerts named below were a
ticket of the design for the first deployment; `046` builds them (design D11).

## Credential rotation cadence

A machine credential (a service account's key or an unbound integration or
agent key) is rotated every **90 days**. The org credentials viewer computes
`rotationDueAt` from the key's `rotatedAt` metadata, or from its `createdAt` for
a key never rotated, against that default (`DEFAULT_ROTATION_INTERVAL_DAYS` in
`apps/api/src/identity/credentials.ts`). The interval is a parameter of the
computation; no environment variable sets it today.

The cadence is a documented policy default, not an enforced expiry: no
credential is force-disabled for being overdue (Resolved decision Q20).
Rotation cuts over immediately: the old key is revoked in the same operation
and its already-issued tokens are rejected within seconds
([ADR-0018](../adr/0018-credential-rotation-immediate-cutover.md)). There is
no grace window, so the integration that holds the key must be updated at the
moment of rotation.

## Invitation and notice caps

Defaults live in `apps/api/src/config.ts` and are tuned by the environment. A
set value must be a positive integer, and a zero or disabled value fails
startup.

| Scope                                  | Default                    | Variables                                                                                       |
| -------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------- |
| `invitation_tenant` (per tenant)       | 30 emails per hour         | `INVITATION_TENANT_RATE_LIMIT_MAX`, `INVITATION_TENANT_RATE_LIMIT_WINDOW_SECONDS`               |
| `invitation_recipient` (per recipient) | 3 emails per 24 hours      | `INVITATION_RECIPIENT_RATE_LIMIT_MAX`, `INVITATION_RECIPIENT_RATE_LIMIT_WINDOW_SECONDS`         |
| `notice_tenant` (per tenant)           | 60 emails per hour         | `NOTICE_TENANT_RATE_LIMIT_MAX`, `NOTICE_TENANT_RATE_LIMIT_WINDOW_SECONDS`                       |
| `notice_recipient` (per recipient)     | 3 emails per 24 hours      | The same defaults as `invitation_recipient`, counted in a bucket of its own (Q101).             |
| `invitation_accept` (per IP)           | 10 requests per 60 seconds | `INVITATION_ACCEPT_RATE_LIMIT_MAX`, `INVITATION_ACCEPT_RATE_LIMIT_WINDOW_SECONDS` (Q140)        |
| `reauthorization_callback` (per IP)    | 10 requests per 60 seconds | `REAUTHORIZATION_CALLBACK_RATE_LIMIT_MAX`, `REAUTHORIZATION_CALLBACK_RATE_LIMIT_WINDOW_SECONDS` |

The buckets live in the shared `auth.rate_limit` table (the DB-backed store of
`002`), so they hold across replicas.

### What a window means (Resolved decision Q66)

The store resets a bucket only after a **full window with no allowed
request**. Every allowed request moves the bucket's last-request time and the
table has no window-start column. A cap of "3 per 24 hours" therefore means
"3 allowed requests while the gaps between them stay shorter than 24 hours": a
slow trickle of one request every 23 hours never resets the bucket, and the
count accumulates until the cap. That is stricter than the nominal rate. It
errs on the restrictive side, so it is accepted; a test pins the slow-trickle
case, and no window-start column or counter table is built.

### Cross-tenant denial of invitation

The per-recipient cap is keyed by the address, not by the tenant. One tenant's
admin can send three invitations to a victim address and so exhaust the
cap, and other tenants' legitimate invitations to that address are denied until
the bucket resets. This is a denial of invitation, and a weak oracle for
whether an address was invited recently. Both are accepted. The notices have a bucket of their own (`notice_recipient`),
so invitations cannot drain a person's admin notices and the reverse
(Resolved decision Q101).

A denied send logs `catalog.security.invitation_rate_limited`; a suppressed or
truncated notice logs `catalog.security.notice_suppressed` with the template,
the reason (`global`, `tenant`, `recipient` or `truncated`) and the number of
emails dropped. Neither carries an address.

### Kill switch

`INVITATION_EMAIL_KILL_SWITCH` (`true` or `false`, unset is off) stops every
email template despite its name, the notices included, before any cap is
consumed. It is an **environment variable**, so flipping it needs a **new app
revision**; there is no runtime toggle. The emergency procedure is in
[Secrets](secrets.md).

The kill switch also drops the
[pre-purge warnings](#the-pre-purge-warning) of its window: the warning job
still claims each due marker and stamps `warned_at`, the send is suppressed,
and a claimed marker is never warned again. An organization whose purge falls
in that window gets no warning before its data is deleted. So whenever the
kill switch is flipped on, the operator considers pausing the purge job with it
(`048` design, gate G10, SSA re-run N5).

## Password reset and recovery

Design D3, D5, D11, D16 and D18 of
`openspec/changes/archive/2026-11-16-044-password-reset-and-account-recovery/design.md`. The change
adds no table, no column and no migration; `0012`-`0014` stay reserved for `045`.

### Identifier families in `auth.verification`

The change writes exactly two families. A test
(`apps/api/src/identity/verification-families.int.test.ts`) runs each writer once
and fails on any other prefix, so the list below is the one the test declares.

| Family                 | Written by                                                          | Lifetime                                                                                                 | Removed by                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `password-reset:<id>`  | The reset-token store, only after the mailer admitted the send (D3) | 30 minutes, a constant                                                                                   | The confirm that consumes it; a newer admitted request for the same user; the opportunistic purge of expired rows in the next issue; the budget of 5 failed factors    |
| `mfa-reenrol:<userId>` | `writeMfaReenrolMarker`, the only writer (D11)                      | Far-future sentinel `expires_at` (`9999-12-31`), shared with the temporary-password and SSO-link markers | The user's enrolment of a factor (`hooks.after` on `/two-factor/verify-totp`). A password reset does not delete it: a reset does not give back a factor that was reset |

The `password-reset:<id>` row holds the lowercase hex SHA-256 digest of the
token, the user id and a failure count in `value`; the token is in no column.
The identifier holds a random id, neither a tenant nor a user.

A completed reset also deletes the user's `temp-password:<userId>` marker, the
user's pending `2fa-<random>` challenge rows and `trust-device-*` rows (both
matched by `value` = user id). The sibling `2fa-attempts-2fa-<random>` rows have
the value `0`, are not matched, and expire with their challenge (10 minutes).

### Reset caps in `auth.rate_limit`

The caps added by this change are keyed by hashed values, so `auth.rate_limit`
holds no address or email in clear: the recipient caps use the HMAC of the
canonical address under `IDENTITY_TOKEN_HMAC_SECRET`, and the IP keys are the
normalized client key of D16 (an IPv4 address, or the first 64 bits of an IPv6
one). Both are pseudonymous and carry no tenant.

| Scope                                             | Default                                 | Variables                                                                                                 |
| ------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `password_reset_request` (route, per IP)          | 10 requests per 60 seconds              | `PASSWORD_RESET_REQUEST_RATE_LIMIT_MAX`, `PASSWORD_RESET_REQUEST_RATE_LIMIT_WINDOW_SECONDS`               |
| `password_reset_confirm` (route, per IP)          | 10 requests per 60 seconds              | `PASSWORD_RESET_CONFIRM_RATE_LIMIT_MAX`, `PASSWORD_RESET_CONFIRM_RATE_LIMIT_WINDOW_SECONDS`               |
| `reset_email_recipient` (per recipient)           | 5 emails per hour                       | `PASSWORD_RESET_RECIPIENT_RATE_LIMIT_MAX`, `PASSWORD_RESET_RECIPIENT_RATE_LIMIT_WINDOW_SECONDS`           |
| `reset_email_ip` (per normalized IP)              | 10 emails per hour                      | `PASSWORD_RESET_IP_RATE_LIMIT_MAX`, `PASSWORD_RESET_IP_RATE_LIMIT_WINDOW_SECONDS`                         |
| `reset_email_global` (platform)                   | 600 emails per hour, fixed window       | `PASSWORD_RESET_GLOBAL_RATE_LIMIT_MAX`, `PASSWORD_RESET_GLOBAL_RATE_LIMIT_WINDOW_SECONDS`                 |
| `recovery_notice_recipient` (per recipient)       | 10 emails per 24 hours                  | `RECOVERY_NOTICE_RECIPIENT_RATE_LIMIT_MAX`, `RECOVERY_NOTICE_RECIPIENT_RATE_LIMIT_WINDOW_SECONDS`         |
| `account_created_notice_tenant` (creating tenant) | 20 notices per 24 hours                 | `ACCOUNT_CREATED_NOTICE_TENANT_RATE_LIMIT_MAX`, `ACCOUNT_CREATED_NOTICE_TENANT_RATE_LIMIT_WINDOW_SECONDS` |
| `account_created_notice_global` (platform)        | 1000 notices per 24 hours, fixed window | `ACCOUNT_CREATED_NOTICE_GLOBAL_RATE_LIMIT_MAX`, `ACCOUNT_CREATED_NOTICE_GLOBAL_RATE_LIMIT_WINDOW_SECONDS` |

**Fixed windows for the two global caps (Resolved decision Q32).** The two
platform-wide buckets have one key each. Under the window semantics of `002`
(a bucket resets only after a full window with no allowed request) steady
traffic at the cap would stop the whole platform for a whole idle window. For
these two buckets only, the cap store appends the index of the current window to
the bucket value, `<key>:<floor(now / window)>`, so each hour or day starts a new
row at zero and the cap means N per fixed window. Every other bucket keeps the
semantics of `002`. The row of a past window is an ordinary expired
`auth.rate_limit` row, covered by the pruning item below.

### Pruning expired `auth.rate_limit` rows

The retention of `auth.rate_limit` is seven days (`046` design D12). The
daily Container Apps Job `tayzu-rate-limit-prune`
(`apps/api/scripts/prune-rate-limit-job.ts`, package script
`auth:prune-rate-limit`) deletes every row whose `last_request` is older than
the prune age, `RATE_LIMIT_PRUNE_AGE_SECONDS` of `@tayzu/auth` (604 800 s,
fixed in code). It deletes in bounded statements of 5 000 rows, at most 200
statements per run (one million rows); a run that reaches that cap records the
outcome `capped` and the next run continues. It runs as its own database role,
`tayzu_rate_limit_prune` (migration `0018`), which can read only `id` and
`last_request` and delete rows, and it refuses any other role and any start
without telemetry.

No record of an open window is pruned: `loadConfig` refuses at startup any
rate-limit or cap window above the prune age, naming only the variable, and
every default is at most one day. The fixed-window rows of the two global caps
and every other expired bucket are therefore removed within a day of turning
seven days old.

Each run emits the span `auth.rate_limit.prune`, the counters
`tayzu.auth.rate_limit.pruned` and `tayzu.auth.rate_limit.prune_runs` (outcome
`completed`, `capped` or `failed`), and `auth.rate_limit.prune_completed` or
`auth.rate_limit.prune_failed`. No key or count reaches any signal. A missing
`prune_completed` for 26 hours, any `prune_failed` and any `capped` run alert.

A start that fails before the prune opens its span (a refused telemetry
configuration, a refused database role or a failed connection at the role
check) emits no prune signal, by design: the job exits non-zero with a fixed
message, and only the 26-hour alert on a missing
`auth.rate_limit.prune_completed` reports it. A broken credential therefore
pages up to a day late; after a rotation of `RATE_LIMIT_PRUNE_DATABASE_URL`,
check the next run's `prune_completed` instead of waiting for the alert.

### Hand-off note to `045` (closed)

**Closed by `045`, Resolved decision Q150.** Both families are classified as
recommended below: `mfa-reenrol:<userId>` is deleted by purge step 2 before the
user, and `password-reset:<id>` is exempt as 30-minute state. `045`'s
completeness test (`apps/api/src/purge-coverage.int.test.ts`) holds both lines,
and `auth.rate_limit` stays exempt for the reason Resolved decision Q151
corrects ([What a purge does not remove](#what-a-purge-does-not-remove)). The
note below is kept as the record of the hand-off.

`044` adds no migration. Its two families need a classification in the
completeness test of `045`, which classifies every `auth.verification` family by
pattern and fails on an unlisted one:

| Family                 | Recommended classification                                                                                                            | Reason                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `password-reset:<id>`  | Exempt as short-lived state (30 minutes, a random id, a digest, and a user id in `value`; purged opportunistically by the next issue) | The identifier holds neither a tenant nor a user, so a purge policy that joins by identifier family cannot join it, and it does not need to |
| `mfa-reenrol:<userId>` | Purge step: delete with the user's other `verification` markers (`temp-password:`, `sso-link:`) before the row its policy joins       | Keyed by user id; far-future `expires_at`, so nothing else removes it                                                                       |

Also for `045`: `auth.rate_limit` now holds the hashed reset caps and IP keys
above (pseudonymous, no tenant; exempt as `045` already treats the table), and
the `EmailTemplate` union and the `tayzu.identity.email.template` set are
extended by `044` first, so the `OrgDeletionNotice` of `045` rebases onto them.
`verification-families.int.test.ts` is the early-warning list.

## Org deletion and data retention

Design D1 to D3 of `openspec/changes/archive/2026-11-18-045-org-deletion-and-data-retention/design.md`
([ADR-0019](../adr/0019-org-deletion-two-phase-purge.md))
(task 10.3). Org deletion has two phases: the request revokes access at once and
records a deletion marker, and a scheduled job purges the tenant's data once the
window has passed. Server-level point-in-time restore cannot restore one tenant
out of the shared-schema database, so the only way back is the operator's
reversal while the deletion is pending:
[Runbook: reversing a pending deletion](#runbook-reversing-a-pending-deletion).

### The purge window

`ORG_DELETION_WINDOW_DAYS` (`apps/api/src/config.ts`) is an integer from **7 to
14 days**, and the default is **14 days** (Resolved decisions Q21 and Q167). A
value outside the range, zero, negative, fractional or not a number fails
startup naming only the variable. It is an environment variable, so a change
needs a new app revision.

The request computes the purge date in SQL, `now() + make_interval(days => $1)`,
from the same transaction clock as the database-set `requested_at`, and a
`CHECK` on `tenant_deletion_marker` keeps `purge_after` between 7 and 14 days
after `requested_at`. During the window every principal of the tenant, human or
machine, is rejected, an invitation of the tenant cannot be accepted, and the
data is still there. There is no in-product cancel.

Once `purge_after` has passed, the purge job
(`pnpm --filter @tayzu/api identity:purge`, a Container Apps Job that runs as `tayzu_purge` and holds no
other role) purges the tenant on its next scheduled run, in two idempotent steps
that resume where a failed run stopped: the catalog data (the integrations with
their events, runs and records, the workflows with their versions, runs, outputs and
secrets, the append-only change events and the revocation
rows included), then the Better Auth data (invitation
tokens and shed records, invitations, each user left with no other membership
with that user's accounts, sessions, second-factor and `verification` rows, API
keys, the tenant's remaining sessions, members, and the organization row last).
It logs `catalog.audit.org_deletion_completed` before it deletes the
organization row, and `catalog.security.org_deletion_failed` with the step when
a step fails.

### The pre-purge warning

Since `048` (design D14, Resolved decisions Q12, Q23 and Q24) the
organization's administrators get one fixed email 24 to 48 hours before the
purge, so a deletion they did not expect can still be reversed.

- **Cadence.** The warning job (`pnpm --filter @tayzu/api
identity:purge-warning`, a Container Apps Job that `046` schedules **daily**)
  runs as `tayzu_purge_warning` and `tayzu_auth` only. A daily run inside a
  24-hour-wide window reaches every marker once, whatever the run time.
- **Window.** It claims the pending markers whose `purge_after` is more than 24
  and at most 48 hours away and that were not warned yet. The role's RLS
  policies hold the same window, so it can read or stamp no other marker.
- **At most once.** One `UPDATE ... SET warned_at = now() ... RETURNING`
  claims the markers, so two overlapping runs never claim a marker twice, and a
  claimed marker is never warned again, even when its send failed or a notice
  control suppressed it. The job records the outcome
  (`tayzu.identity.org_deletion_warnings`, `dispatched` or `failed`, and
  `catalog.security.org_deletion_warning_failed` on a failure), and a failure
  never stops the other tenants.
- **What it sends.** The `OrgPurgeWarningNotice`: a fixed subject and a body
  whose only variable is the purge date, with no link, to the 20
  longest-standing administrators. It goes through the same notice controls as
  the deletion notice: the kill switch, the disabled tenants, the per-tenant
  notice cap and the notices' per-recipient bucket. A warning the kill switch
  suppresses is lost, not postponed (see [Kill switch](#kill-switch)).
- **What it keeps.** Only `warned_at` on the marker, a timestamp with no tenant
  free text. It stays on the marker, which outlives the purge as its record
  (state `purged`).
- **Orphan-marker detection (`046`).** For each claimed marker the job emits
  `catalog.audit.org_deletion_marker_seen` with the tenant id. `046` alerts on
  a marker seen with no matching `catalog.audit.org_deletion_requested`: a
  marker that no deletion request created.

### What the request removes at once

Phase 1 (`identity.organization.delete`, `DELETE /v1/organization`) records the
marker, revokes every session whose active organization is the tenant, revokes
every org-owned credential, cancels the pending invitations, sends the
org-deletion notice to at most 20 administrators and logs
`catalog.audit.org_deletion_requested`. In the same operation that deletes the
tenant's sessions it also deletes, on the `tayzu_auth` pool, the
`sso-reauth-state:` and `sso-reauth-result:` rows keyed by the tokens of those
sessions (Resolved decision Q170). A `sso-reauth-result:` row can hold a
never-consumed `id_token`, which is personal data, and purge step 2 cannot find
it later: the sessions it would join are already gone.

A repeated request while the deletion is pending inserts no second marker,
sends no second notice and returns the original date, but runs the idempotent
revocations again, and logs `catalog.security.org_deletion_repeated`.

### Backups

The PostgreSQL backup retention is **7 days** (Resolved decision Q156); `046`
declares it on the server (design D4) and `049` applies it, a first-deployment
gate. A backup keeps
a purged tenant's rows until that retention expires, so purged data is gone from
the backups at most **21 days** after the request with the default window (14
days of window and 7 of backup retention), and at most 14 days with the 7-day
window. Both figures count the purge on its due date; the purge job's schedule
adds at most the time to its next run. A backup is not a reversal path: it
cannot restore one tenant.

### What a purge does not remove

The erasure statement: the purge deletes the tenant's catalog and Better Auth
data, and these stay after it, each until the point named.

| Data                                                | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Stays until                                                                                                                                                                                   |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL backups                                  | A copy of the database, the purged tenant's rows included                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | The backup retention of 7 days expires ([Backups](#backups))                                                                                                                                  |
| Cerbos decision logs                                | `decisionLogsEnabled: true` records each check's principal and resource ids and attributes: a closed key set (`CERBOS_PRINCIPAL_ATTRIBUTE_KEYS`, `CERBOS_RESOURCE_ATTRIBUTE_KEYS` of `@tayzu/authz`), opaque ids, roles, flags and shape-guarded identifiers, never tenant free text and no request metadata key (`048` design D10, Q32). In production `config/cerbos.production.yaml` writes them to the sidecar's standard output (`audit.backend: file`, `file.path: stdout`); local, CI and the sandbox keep the `local` backend of `config/cerbos.yaml` | Azure Monitor's retention for the container's standard output, which `046` sets to 12 months interactive plus archive to 24 months (`048` Resolved decision Q4); a purge deletes none of them |
| Azure Monitor data                                  | The telemetry the app exported: spans, metrics and log events with tenant ids and opaque actor ids, never tenant free text                                                                                                                                                                                                                                                                                                                                                                                                                                    | The backend's retention, set by `046` (design D10); the security events among them follow [Audit and security log retention](#audit-and-security-log-retention)                               |
| Email relay records                                 | The relay vendor's message records and delivery logs of the tenant's emails, the org-deletion notice included: the recipient address and the fixed subject and body                                                                                                                                                                                                                                                                                                                                                                                           | The vendor's retention, which the operator records in [Email relay: data location and retention](#email-relay-data-location-and-retention) before `049` deploys                               |
| `password-reset:<id>` rows                          | `044`'s reset token: a random id, a digest and a user id in `value`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 30 minutes, or the next issue's opportunistic purge of expired rows (Resolved decision Q150)                                                                                                  |
| `auth-state:<state>` rows                           | Better Auth's OAuth state of an SSO sign-in, keyed by a random value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 10 minutes, or the callback that consumes it                                                                                                                                                  |
| `2fa-<random>` and `2fa-attempts-2fa-<random>` rows | Better Auth's two-factor challenge of an enrolled sign-in and its attempt counter, keyed by a random value                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Their own expiry, 10 minutes                                                                                                                                                                  |
| `backchannel-logout:<client>:<jti>` rows            | Replay state keyed by the identity provider's client and token id, not by tenant                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | The logout token's expiry plus a skew                                                                                                                                                         |
| `auth.rate_limit` rows                              | A count and a timestamp under an unsalted SHA-256 of a scope and a tenant id, a user id, an IP or the keyed (HMAC) hash of an email (`043`'s task 6.7b): no personal data in clear. A tenant-keyed bucket's key can be recomputed from the tenant id, which the tombstone keeps anyway                                                                                                                                                                                                                                                                        | The daily prune job of `046` removes rows older than seven days; `tayzu_purge` has no grant on the table (Resolved decision Q151, [Pruning](#pruning-expired-authrate_limit-rows))            |
| `auth.jwks` rows                                    | The platform's signing keys, not per tenant                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Key rotation                                                                                                                                                                                  |
| The marker's tombstone                              | The `tenant_deletion_marker` row: the tenant id, the state, the timestamps (`requested_at`, `purge_after`, the two step timestamps, `cancelled_at`) and the opaque `requested_by` and `cancelled_by` ids; no name or email                                                                                                                                                                                                                                                                                                                                    | Kept, so that a later run finds nothing to purge                                                                                                                                              |

Each exemption, and its reason, is a line of the completeness test
(`apps/api/src/purge-coverage.int.test.ts`), which fails on any tenant table,
`auth` table or `auth.verification` family that no purge step deletes and no
line exempts.

### Runbook: reversing a pending deletion

A reversal tombstones a pending marker, so that the tenant's principals are
accepted again. It is possible only while the marker is `pending`, no purge step
is recorded and `purge_after` is in the future.

**Access.** The maintenance workflow, `.github/workflows/identity-maintenance.yml`
("Identity maintenance"), is the only way the reversal reaches production
(Resolved decision Q41). Its GitHub environment, `identity-maintenance`, has
required reviewers with "prevent self-review", and those reviewers are the
**named second approver**: a second human, who is also a code owner (Resolved
decision Q153). Until that person is added, the workflow cannot be enabled, and
neither a bot account nor self-review stands in. Any other operator access, such
as reading the marker or the job's logs, is just-in-time access through Azure PIM
with a personal account. No one connects to the production database from a
workstation.

1. Start the workflow from `master` (a job condition refuses any other ref) with
   the inputs `job=cancel-org-deletion` and `tenant_id=<tenant id>`. The workflow
   refuses a tenant id that does not match `^[A-Za-z0-9_-]{1,64}$`, and the input
   reaches its steps only through `env`. It also refuses a re-run started by
   anyone other than the person who started the first run, because the operator
   id is that first person's: a re-run by someone else is dispatched again
   (Resolved decision Q177).
2. A reviewer of the environment approves the run.
3. The workflow logs in to Azure through OIDC and starts the Container Apps Job
   `tayzu-cancel-org-deletion` with two fixed variables: `TAYZU_TENANT_ID` and
   `TAYZU_OPERATOR_ID`, which is `gh:<numeric GitHub actor id>` of the
   workflow's authenticated actor, never typed and never the login.
4. The job runs `apps/api/scripts/cancel-org-deletion.ts`
   (`pnpm --filter @tayzu/api identity:cancel-org-deletion`) inside the VNET as
   `tayzu_deletion_admin` (Resolved decision Q35), which can only tombstone a
   pending marker and reads no tenant data. It asserts that role at start and
   refuses to run without an operator id, with `TAYZU_TELEMETRY_DISABLED=true` or
   without an OTLP endpoint, so its audit event is always exported (Resolved
   decision Q178; the purge job applies the same rule). It sets `state = 'cancelled'`,
   `cancelled_at` and `cancelled_by` (the row is never deleted), logs
   `catalog.audit.org_deletion_cancelled` with the tenant and the operator's
   opaque id, and increments `tayzu.identity.org_deletions` with the outcome
   `cancelled`.
5. Check the job's result. A refusal exits non-zero, writes
   `cancel-org-deletion refused: <reason>` to standard error and logs
   `catalog.security.org_deletion_cancel_refused` with the operator's opaque id
   and the reason; the marker is unchanged.
6. Tell the organization's administrators to rotate every credential (below),
   and record the run, the approver and the operator id in the change record.

**Refusals.** The script refuses with one of four reasons (Resolved decision
Q171). The tombstone policy of `tayzu_deletion_admin` refuses the same marker in
the database. A missing or malformed operator id fails at the configuration load
instead, with no event.

| Reason              | When                                                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `invalid_tenant`    | The tenant id is missing or does not match the catalog's tenant-id pattern; the event carries no tenant (Resolved decision Q172) |
| `no_pending_marker` | The tenant has no pending marker: never requested, already cancelled or already purged, or another run tombstoned it first       |
| `purge_begun`       | A purge step timestamp is recorded, so a half-purged tenant is never revived with its catalog data gone                          |
| `purge_date_passed` | `purge_after` is past by the database clock, so the purge job may start at its next run                                          |

**What a reversal does not restore.** Phase 1's revocations are permanent. Every
org-owned credential stays revoked, so the administrators rotate each one: they
issue a new key and update the integration that held the old one
([Credential rotation cadence](#credential-rotation-cadence)). The revoked
sessions are gone, so members sign in again, and the cancelled invitations stay
cancelled, so administrators invite again.

**A later request.** After a reversal the tombstone stays, and a new deletion
request inserts a new marker beside it (only one `pending` marker per tenant is
unique), with a new window from that request, a new notice and a new
`catalog.audit.org_deletion_requested` event.

### The `_user` backfill and reconcile

`043`'s `_user` blueprint backfill and [`_user` reconcile](#the-_user-reconcile)
are now started through the same workflow, with `job=backfill-user-blueprint` or
`job=reconcile-users` and no tenant id, so the environment's reviewers are their
named second approver too and their operator id is derived from the workflow's
authenticated actor (Resolved decision Q41). The workflow starts nothing else:
the bootstrap CLI and `044`'s break-glass `recover-admin-mfa` stay out of band,
run by an operator under just-in-time access (Resolved decisions Q91 and Q155).

### Audit and security log retention

Audit and security logs (the `catalog.audit.*`, `catalog.security.*` and
`auth.security.*` log events, the deletion's own events included) are kept for
**12 months interactive plus archive to 24 months**, independent of tenant
deletion: a purge deletes none of them. They carry tenant ids and opaque ids,
never tenant free text. `046` declares this retention as code (design D10,
Resolved decision Q156) and `049` applies it, a first-deployment gate; it
matches [Security log retention](#security-log-retention). The org-wide
audit-log product surface, with its own retention and export tooling, is `015`.

## Integrations

What `004` keeps, and for how long (design D5 to D7). The worker deletes the old
rows once an hour.

| Data                 | What it holds                                                                                            | Kept                                                                      |
| -------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `integration`        | The id and the name of the GitHub account, the mapping, the state, who connected it                      | Until an administrator disconnects it, or the purge                       |
| `integration_run`    | The states, counts and reasons of a sync, and up to 100 problems with a kind, an identifier and a reason | 30 days after it ends. With the integration when it is disconnected       |
| `integration_entity` | Which entity each integration wrote, and whether it created it                                           | As the entity, or until the integration is disconnected                   |
| `integration_event`  | The type and the ids of an event of GitHub. Never its body                                               | 7 days, processed or not. 1 hour when no integration has the installation |

The entities that a sync wrote are catalog data. They stay when the integration
is disconnected. The default mapping copies the login of the author of a pull
request, which is personal data. It leaves the entity when the pull request does,
but the change history of the catalog keeps it until the purge of the
organization. Tayzu stores no token of GitHub.

## Permissions of a blueprint

The lists of [who writes the entities](../catalog/entity-permissions.md) have the emails of people and the identifiers of teams. They stay when a
person or a team is deleted, give nothing to anybody, and the page marks them until an administrator takes them out. They go with the
blueprint and with the organization. The logs have internal ids and never the emails.

## Who changed what

[The audit log](../catalog/audit-log.md) is in `catalog_change_event` and `audit_event`. Nobody can change or delete a row, and both are
kept until the purge of the organization, which deletes them. They have personal data that outlives its origin: the values that an entity
had before, the emails of the lists of permissions, and the ones of invitations, linked accounts and second factors. Only an
administrator reads them, but the history of an entity, which whoever sees the entity can read. They have no secret.

## Workflows

What `006` keeps, and for how long (design D2, D5, D11 and D13). The worker deletes the
old rows once an hour.

| Data                           | What it holds                                                                                                                | Kept                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `workflow`, `workflow_trigger` | The identifier, the title, the triggers and the last problem                                                                 | Until an administrator deletes it, or the purge                    |
| `workflow_version`             | A definition: addresses, bodies and expressions                                                                              | The current one, as the workflow. Another one, while a run uses it |
| `workflow_run`                 | Who launched it, who caused it, the inputs or the change that started it, and its state                                      | 90 days after it ends. With the workflow when it is deleted        |
| `workflow_node_run`            | The state, the times and the output of each node, what it asks and to whom, the method, the host and the status of a request | As its run                                                         |
| `workflow_response`            | Who answered a step, which button, what they wrote and when                                                                  | As its run                                                         |
| `workflow_event_cursor`        | The number of the last change that was read                                                                                  | Until the purge                                                    |
| `workflow_secret`              | A name, an encrypted value, and who saved it and when                                                                        | Until an administrator deletes it, or the purge                    |

The report of a receiver stays as it came only until the run reads it or ends. Then the
secrets of the node are hidden in it, and it is part of the output. The inputs and the outputs can have personal data. Only administrators and who launched
the run can read them. What a run wrote in the catalog is catalog data: it stays, with its
history. What a webhook sent to another system is there, and Tayzu cannot delete it.

## Security log retention

Security events (the `catalog.security.*`, `catalog.audit.*` and
`auth.security.*` log events, and the infrastructure security logs) are kept for
12 months interactive plus archive to 24 months (`044` design, Resolved
decision Q34; `openspec/project.md` D14). The application only emits them. The
log backend that stores them is the environment's Log Analytics workspace,
which `046` declares (design D10) and `049` deploys: every table that holds
security and audit logs, the decision log, ingress and WAF logs, container logs
and the Activity Log is listed in `infra/retention.json` with 365 days
interactive and 730 days in total ("archive to 24 months" read as 24 months in
total, `046` Q38). A manifest test checks that every table an alert query or
the export runbook names is in that list (`046` Q45).

The export on request is [Incident log export](incident-log-export.md). The
estimate to hand logs to the GSOC in an incident is **48 hours**. It is still an
estimate: `046` Resolved decision Q14 keeps it and has `049` measure the real
time in the sandbox rehearsal and record it in that runbook.

## Email policy

- **Provider.** `EMAIL_PROVIDER` is `smtp` (the email relay, `050`) or `none`
  (the non-sending sender).
  "Production" means `NODE_ENV !== 'test'`, as in `002`: every deployed
  environment must set `EMAIL_PROVIDER` explicitly, and an unset value fails
  startup (Resolved decision Q96). CI and DAST use `none`; `dast.sh` exports
  it. Tests use the recording fake.
- **Recipient-domain allowlist** (`EMAIL_RECIPIENT_DOMAIN_ALLOWLIST`, Resolved
  decisions Q67, Q96 and Q99). It is **mandatory only** when a real provider is
  configured under `NODE_ENV=test`: startup fails without it. It is **honored
  wherever it is set**, a deployed staging environment included. A recipient
  whose domain is not on the list is refused like a provider failure
  (sanitized, the operation is not blocked beyond that) and logged as
  `catalog.security.email_recipient_blocked` with the template and no address.
  Its purpose is that a known demo login cannot be used to relay phishing to a
  third party.
- **Fixed content.** Two fixed templates exist: the invitation and the
  admin-accepted notice. Exactly one recipient, no CC, BCC, attachment or
  Reply-To, and no tenant or inviter free text. The invitation token travels in
  the URL fragment and never leaves the email: no response, log record or
  sender record carries it.
- **Notices.** A notice goes to at most 20 administrators, the longest-standing
  members first, through the same kill switch and tenant list and caps as the
  invitation, and never blocks the operation that triggered it.

### Email relay: data location and retention

Since `050` (ADR-0032) the adapter submits each message over SMTP with TLS to
the email relay, authenticated with the environment's send-only relay
credential ([Secrets](secrets.md#email-relay-credential)). The sending domain
is authenticated with SPF, DKIM and DMARC, and open and click tracking are off
for the account. What leaves the system for the relay vendor is the recipient
address, the fixed subject and body, and, for an invitation, the accept link
with its single-use token. Anyone who can read the vendor's message records
can therefore read a live invitation token until it is consumed or expires
after 48 hours.

The vendor processes and stores the data in the EU under a data-processing
agreement through Visma (gate `G-EMAIL-RELAY-VENDOR`). Its own retention of
message content and delivery logs is set by the vendor, not by Tayzu, and the
vendor is chosen only before `049`. **Before the first deployment (`049`), the
operator records here the vendor, its data location and the retention it
applies to message content and delivery logs (gate
`G-EMAIL-DATA-LOCATION-RETENTION`).** Until then this section is incomplete,
and it is a gate, not a statement of fact. Tayzu keeps no copy of an email's
body: the non-sending sender discards the message and the real sender stores
nothing. Azure Communication Services, the provider until `050`, holds no
Tayzu data: nothing was ever deployed to it.

### Demo-tenant provisioning runbook

A demo tenant has a widely known login, so it must never cause a real send from
the Tayzu sender domain.

1. Provision the demo tenant.
2. Add its tenant id to `EMAIL_DISABLED_TENANT_IDS` (comma-separated, each
   entry a valid tenant id; a malformed entry fails startup).
3. Deploy a new app revision with the updated list. The list is read at
   startup.
4. Check that an invitation in the demo tenant logs
   `catalog.security.email_tenant_blocked` and sends nothing.

A listed tenant's email is suppressed before any cap is consumed and the
operation is not blocked (Resolved decision Q80).

## Canonical email form and rejected addresses

One canonical form of an address is used for the `_user` identifier, the Better
Auth email, the invitation email, the per-recipient cap key and the allowlist
domain: Unicode NFC, trimmed, lower-cased (`apps/api/src/identity/email-canonical.ts`).
`identity.users.invite` and `identity.users.create` answer
`CATALOG_VALIDATION_FAILED` for an address that the catalog's entity identifier
pattern cannot hold or that contains `/` (it cannot be a path segment). That
also excludes `+` aliases, so the per-recipient cap cannot be bypassed with
plus-addressing (Resolved decision Q33). It is a known limitation: some valid
addresses cannot be invited.

## Keyed hash of an invited email

`auth.rate_limit` persists the per-recipient bucket key, and it must not hold an
address or a bare digest, which anyone could recompute. The key is the
lowercase hex **HMAC-SHA256 of the canonical email** under
`IDENTITY_TOKEN_HMAC_SECRET` (`apps/api/src/identity/recipient-key.ts`,
Resolved decision Q93). The table then keeps that keyed hash, hashed again with
the scope into the bucket key. Rotating the secret changes every key, so every
recipient bucket resets; the owner and the rotation are in [Secrets](secrets.md).

## The `_user` reconcile

A member whose tenant has no usable `_user` row is rejected by the context
resolver with `user_missing` (Resolved decisions Q46 and Q50). The repair is the
`_user` reconcile, an operator-started job (design D9).

**Start.** Since `045`, the job is started only through the maintenance
workflow, with `job=reconcile-users`
([The `_user` backfill and reconcile](#the-_user-backfill-and-reconcile)): the
environment's reviewers are the **named second approver**, and the workflow
derives the operator id from its authenticated actor. Before `045`, an operator
started the job by hand as a Container Apps Job inside the VNET, under
just-in-time access (Azure PIM) with a personal account, and recorded the named
second approver in the change record. The entry point is `pnpm --filter @tayzu/api identity:reconcile-users`.
The job:

- holds `tayzu_app` and `tayzu_auth`, and no `BETTER_AUTH_SECRETS`;
- reaches its own Cerbos sidecar at `CERBOS_ADDRESS` (loopback, no TLS);
- takes the operator's opaque id as `TAYZU_OPERATOR_ID` (1 to 128 of
  `A-Z a-z 0-9 _ . : -`, never an email) and refuses to run without it; the id
  is the `onBehalfOf` of its writes. The workflow sets it to
  `gh:<numeric GitHub actor id>` of its authenticated actor; set by hand before
  `045`, it was not authenticated, and the PIM record and the second approver
  were the control.

**What it does**, per tenant:

1. For every member with no `_user` row, it first runs the SSO link shed when
   the member holds two or more memberships, then creates the row through the
   adapter (a banned user ends `Disabled`).
2. It leaves an existing row untouched.
3. It removes **orphans**, counted in its result.

**Orphan rule.** An orphan is a human `_user` that is `Active` and has no
`member` row in its tenant. It is never an `Invited` or `Staged` row, nor a
service account. It is removed only once its **`updatedAt`**, which is its
activation, is **more than one hour old**, whatever its `createdAt` (Resolved
decisions Q84, Q89 and Q124). A failed new-account acceptance of an invitation
older than an hour therefore stays protected while a retry is in flight.

**Order.** The backfill and the reconcile run once per environment, after the
code that reads `accountKind` is deployed and before the release that carries
the `user_missing` rejection serves traffic in an environment that has
members, and before the mount switch is turned on.

## Off-boarding a disabled administrator

Disabling an administrator does not touch what they created. After the status
change:

1. **Service accounts and credentials.** List the credentials by the viewer's
   `createdBy` (the key's metadata records the admin who created or rotated
   it). For each, decide whether the integration still needs it; revoke it,
   or rotate it so that the new key is owned by a current admin.
2. **SSO links the admin recorded.** An admin can record an SSO `sub` on another
   user's account. Such a link has no provenance marker (a link the user made
   through the callback route has one). Find them through the
   `auth.security.account_linked` events whose `tayzu.auth.link.actor` is
   `admin` and whose `tayzu.actor.id` is the disabled admin, and unlink each
   one that is not wanted. A link that is left is shed when its user joins a
   second tenant, or refused at the SSO callback (see the last runbook below).
3. **Filters of shared views.** A shared view can have a filter with the person's
   email, and it stays until someone changes the view or the organization is
   purged. Look through the shared views and correct the ones that name them.

A filter of the viewer by creator is a ticket, not built.

## Failed acceptances

An acceptance has two paths (design D4). On the **new-account** path any
failure compensates the whole join. On the **existing-account** path a
compensation runs only for a failure **before the attempt's `_user` step**.

### Existing-account attempt that failed after its `_user` step

Since Resolved decision Q118 such an attempt keeps its membership and its
`Active` `_user` on purpose, so that a retry of the same invitation completes
it. It is **not repaired**. Since Resolved decision Q122 the attempt has
already revoked the accepting session and the one a previous attempt recorded,
and has sent the admin notice. A never-retried attempt leaves only the
`emailVerified` write and the consumption of the token undone, and **needs no
operator step**: the invitation expires after 48 hours.

### Compensation that failed

The alert on `catalog.security.invitation_accept_compensation_failed` starts
this runbook (Resolved decision Q100). The event carries only the invitation id.

1. Read the invitation by that id in `auth.invitation` for the organization
   and the email.
2. Find the user and the member rows for that email and organization.
3. If the invitation was on the **new-account** path and the user has **no
   membership**, remove the user, so that the invitee can be invited again.
4. If the invitation was on the **existing-account** path and a membership was
   left by the failed compensation, remove that membership.
5. Check that no `_user` row of the tenant stays `Active` for a user with no
   membership; the reconcile removes it after its grace hour.

### A second tenant's `Invited` row

A membership that a failed existing-account compensation left can carry an
unshed SSO link and live sessions. Its `_user` stays `Invited` when the shed or
the `_user` step failed, because the acceptance activates the row only after
the shed (Resolved decision Q112). The resolver rejects that member, and the
first-sign-in hook does not activate the row for a user of two or more tenants
(Resolved decision Q111). Choose one of the two repairs:

- **Retry** the same invitation within its 48 hours. The acceptance sheds the
  links on every attempt and then activates the row.
- **Remove the membership.** The new acceptance then runs the shed with its
  session revocation (Resolved decision Q105).

A new invitation, the membership hook and the reconcile do not reactivate an
existing membership.

### Revocation of the accepting session failed

The revocation runs right after the acceptance's `_user` step and its failure
does not stop the acceptance (Resolved decisions Q115 and Q122). The alert on
`catalog.security.accepting_session_revocation_failed` starts this runbook. The
event carries the tenant, the invitation id and an opaque user id.

1. Revoke the sessions of that user id (delete the user's rows in
   `auth.session`; each deleted row should be recorded as an
   `auth.security.session_revoked` event).
2. Delete the `invitation-shed:<invitationId>` record in `auth.verification`,
   found by the invitation id the event carries.
3. Check that no session of the user outlives the shed: neither the accepting
   session nor the one an earlier attempt kept.

### An SSO link that pre-dates this change on a user of two tenants

A link without a provenance marker is shed when its user joins a second tenant.
A user who **already** belongs to two tenants has no join, and the reconcile
sheds only before it creates a missing row, so no path sheds the link. The SSO
callback refuses every sign-in through an unmarked link of such a user. A
`/link-social` of the same `sub` only updates the existing row and writes no
marker, so it does not repair it. The repair (design D4 step 7):

1. The user **unlinks** the account (`/unlink-account`).
2. The user **links it again** through `/link-social`, which requires step-up.
   The new row is created from the callback route and carries a marker.
3. The user signs in through SSO again.

Users exist only after `049` (`002` Q78), so the impact is limited.

## First deployment: the bootstrap CLI

The bootstrap CLI creates the first administrator of an environment. It stays
**out of band**: an operator runs it once per environment, with no job and no
role of its own, under just-in-time access like any other operator access
(Resolved decision Q91).

1. Obtain just-in-time access with a personal account and record a named second
   approver.
2. Set the environment of the CLI: `DATABASE_URL` (`tayzu_app`),
   `AUTH_DATABASE_URL` (`tayzu_auth`), `BETTER_AUTH_SECRETS`, `CERBOS_ADDRESS` and
   `TAYZU_OPERATOR_ID` (Resolved decision Q116). The CLI refuses to run
   without the operator id or with a malformed one, and it asserts its
   database roles at start. Never print these values.
3. Run `pnpm --filter @tayzu/api bootstrap:admin`.
4. The operator id is recorded as `tayzu.identity.operator.id` on the
   `catalog.audit.user_created` event and as the `onBehalfOf` of the membership
   hook's `_user` write for the bootstrap admin.
5. Record the run, the approver and the operator id in the change record.

The CLI prints a one-time temporary password, which the operator hands over
out of band and the administrator changes at once. A marker restricts the
session to the password change until then, and an expired marker blocks sign-in;
it expires 48 hours after creation (Resolved decisions Q36 and Q139).
