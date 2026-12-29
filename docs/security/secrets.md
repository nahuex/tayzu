# Secrets

Design D15 of `openspec/changes/archive/2026-10-15-002-auth-and-rbac/design.md`. Secrets come
only from the environment. In every deployed environment they are Azure Key
Vault secrets, referenced natively by Azure Container Apps and resolved into
environment variables at container start. Locally and in tests they come from
`.env` (git-ignored) or the shell. The application uses no Key Vault SDK.

`apps/api/src/config.ts` (`loadConfig`) validates them at startup. The
process refuses to start when a required value is missing, blank or
malformed. The error names the variable and never contains a value. Better Auth's own logger is silenced and the span exporter drops the URL query, so a secret or token in a query string is never written or exported (Q67). No secret
is ever logged, traced or returned in an error response. The algorithms that
use these secrets are in the [Cryptographic inventory](crypto-inventory.md).

## Inventory

Everything `apps/api` reads from the environment (the variables that only the
maintenance scripts read are in [Maintenance jobs](#maintenance-jobs-and-the-bootstrap-cli)). "Secret" means the value
must live in Key Vault; "Sensitive" means it is not a credential but reveals
topology or trust configuration, so it is still never logged or echoed.

| Variable                                                                                         | Class     | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                         | Validation                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------ | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                                   | Secret    | Runtime pool as `tayzu_app` (password inside). `db:migrate` never reads it (see Migrations). Outside test, startup refuses a role that is a superuser, has `BYPASSRLS` or owns a `catalog_*` table.                                                                                                                                                                                                                                             | Required, non-blank. `sslmode=verify-full` outside the test harness (`createPool`).                                                                                                                                                                                                                 |
| `AUTH_DATABASE_URL`                                                                              | Secret    | Better Auth pool as `tayzu_auth`. Never falls back to `DATABASE_URL`. Same startup role assertion as `DATABASE_URL`.                                                                                                                                                                                                                                                                                                                            | Required, non-blank. `sslmode=verify-full` outside the test harness.                                                                                                                                                                                                                                |
| `BETTER_AUTH_SECRETS`                                                                            | Secret    | Better Auth's versioned secrets (`<version>:<value>,...`, the first current; `048` D4): the current one signs cookies, every listed one decrypts the data below.                                                                                                                                                                                                                                                                                | Required, each value at least 32 characters. `BETTER_AUTH_SECRET` is retired and refused.                                                                                                                                                                                                           |
| `VISMA_CONNECT_CLIENT_SECRET`                                                                    | Secret    | OAuth client secret for Visma Connect.                                                                                                                                                                                                                                                                                                                                                                                                          | All three `VISMA_CONNECT_*` variables or none. When any is set, each is required and non-blank.                                                                                                                                                                                                     |
| `SMTP_USERNAME`                                                                                  | Secret    | Username of the environment's send-only credential at the SMTP relay (`050` design D6). It identifies the vendor account, so it is Secret class and rotates with the password. In Azure, a Key Vault reference to `smtp-username`, read only by the API and the pre-purge warning job.                                                                                                                                                          | Required when `EMAIL_PROVIDER` is `smtp`: at most 512 bytes, no CR, LF or NUL. Never printed.                                                                                                                                                                                                       |
| `SMTP_PASSWORD`                                                                                  | Secret    | Password of the environment's send-only credential at the SMTP relay (`050` design D6). In Azure, a Key Vault reference to `smtp-password`, read only by the API and the pre-purge warning job.                                                                                                                                                                                                                                                 | Required when `EMAIL_PROVIDER` is `smtp`: at most 512 bytes, no CR, LF or NUL. `ACS_CONNECTION_STRING` and `ACS_ENDPOINT` are retired: a set value fails startup of the API and of every script, naming only the variable. Never printed.                                                           |
| `AZURE_CLIENT_ID`                                                                                | Sensitive | Client id of a workload's user-assigned managed identity. Since `050` no email sender reads it (the relay uses the SMTP credential, not an Azure identity); the orphan-marker check job uses it for the Log Analytics query API (`046` design D19). An identifier, not a credential. The operator CLI does not read it.                                                                                                                         | Optional: without it the system-assigned identity is used.                                                                                                                                                                                                                                          |
| `IDENTITY_TOKEN_HMAC_SECRET`                                                                     | Secret    | Key of the HMAC-SHA256 that turns a recipient email into the cap key stored in `auth.rate_limit` (`043` Q93, `apps/api/src/identity/recipient-key.ts`). Read by `apps/api/src/config.ts`.                                                                                                                                                                                                                                                       | Required outside `NODE_ENV=test`: a deployed environment without it fails startup. At least 32 bytes. Never printed.                                                                                                                                                                                |
| `GITHUB_APP_PRIVATE_KEY`                                                                         | Secret    | Private key of the environment's GitHub App, RSA in PEM (`004` design D2, D11). It signs what Tayzu sends to GitHub as the App. In Azure, a Key Vault reference to `github-app-private-key`, read by the integrations worker only: the API does not start with it.                                                                                                                                                                              | Optional: the six `GITHUB_APP_*` variables together, or none. An RSA key in PEM; line breaks may be written as `\n`. Never printed.                                                                                                                                                                 |
| `GITHUB_APP_CLIENT_SECRET`                                                                       | Secret    | OAuth client secret of the GitHub App, for the `code` of the person who connects an organization (`004` design D2). In Azure, a Key Vault reference to `github-app-client-secret`, read by the API only.                                                                                                                                                                                                                                        | Optional: the six `GITHUB_APP_*` variables together, or none. Never printed.                                                                                                                                                                                                                        |
| `GITHUB_APP_WEBHOOK_SECRET`                                                                      | Secret    | Secret that verifies the signature of GitHub's webhooks: one value, or two with a comma while it rotates (`004` design D11). In Azure, a Key Vault reference to `github-app-webhook-secret`, read by the API only.                                                                                                                                                                                                                              | Optional: the six `GITHUB_APP_*` variables together, or none. At most two values. Never printed.                                                                                                                                                                                                    |
| `WORKFLOW_SECRETS_PRIVATE_KEY`                                                                   | Secret    | Opens the secrets that organizations keep for their workflows, RSA of 3072 bits or more in PEM (`006` design D11). In Azure, a Key Vault reference to `workflow-secrets-private-key`, read by the workflows worker only: the API does not start with it.                                                                                                                                                                                        | Required by the worker. An error names the variable and never has its value.                                                                                                                                                                                                                        |
| `WORKFLOW_SECRETS_PRIVATE_KEY_PREVIOUS`                                                          | Secret    | The private key before a rotation (`006` design D11). The worker opens a secret with it and locks it again with the current one.                                                                                                                                                                                                                                                                                                                | Optional, only while the key rotates.                                                                                                                                                                                                                                                               |
| `WORKFLOW_CALLBACK_KEY`                                                                          | Secret    | Key of the HMAC-SHA256 of the token with which a webhook reports (`006` design D10), and of nothing else. In Azure, a Key Vault reference to `workflow-callback-key`, read by the API and the workflows worker.                                                                                                                                                                                                                                 | Base64 of 32 bytes or more. In the API, together with `WORKFLOW_SECRETS_PUBLIC_KEY` or not at all.                                                                                                                                                                                                  |
| `WORKFLOW_CALLBACK_KEY_PREVIOUS`                                                                 | Secret    | The key of the reports before a rotation: a run can wait 30 days for its report.                                                                                                                                                                                                                                                                                                                                                                | Optional, only while the key rotates.                                                                                                                                                                                                                                                               |
| `OTEL_EXPORTER_OTLP_HEADERS` and per-signal `OTEL_EXPORTER_OTLP_{TRACES,METRICS,LOGS}_HEADERS`   | Secret    | Collector authentication headers, read by the OpenTelemetry exporters from the process environment, not by Tayzu code.                                                                                                                                                                                                                                                                                                                          | Not validated by Tayzu.                                                                                                                                                                                                                                                                             |
| `EMAIL_PROVIDER`                                                                                 | Sensitive | Email provider: `smtp` (submission to the email relay, `050` design D3) or `none` (the non-sending sender; DAST exports it). `acs` is retired and refused.                                                                                                                                                                                                                                                                                      | Required outside `NODE_ENV=test`; unset fails closed.                                                                                                                                                                                                                                               |
| `EMAIL_SENDER_ADDRESS`                                                                           | Sensitive | Sender address of the `smtp` provider (`no-reply` at the sending domain, `050` design D7).                                                                                                                                                                                                                                                                                                                                                      | Required when `EMAIL_PROVIDER` is `smtp`.                                                                                                                                                                                                                                                           |
| `SMTP_HOST`                                                                                      | Sensitive | Host name of the email relay's submission endpoint (`050` design D3); also the name its TLS certificate is checked against. In Azure, the root variable `smtp_host`.                                                                                                                                                                                                                                                                            | Required when `EMAIL_PROVIDER` is `smtp`.                                                                                                                                                                                                                                                           |
| `SMTP_PORT`                                                                                      | Sensitive | Submission port of the email relay: `587` with STARTTLS required or `465` with implicit TLS (`050` design D4). In Azure, the root variable `smtp_port`.                                                                                                                                                                                                                                                                                         | Required when `EMAIL_PROVIDER` is `smtp`: `587` or `465`; anything else, port 25 included, fails startup.                                                                                                                                                                                           |
| `EMAIL_RECIPIENT_DOMAIN_ALLOWLIST`                                                               | Sensitive | Comma-separated recipient domains a real sender may reach (Q67, Q99).                                                                                                                                                                                                                                                                                                                                                                           | Mandatory for a real provider under `NODE_ENV=test`; optional elsewhere.                                                                                                                                                                                                                            |
| `INVITATION_EMAIL_KILL_SWITCH`                                                                   | Setting   | Stops every email template (invitation, password reset, the five notices) in the app, and the `recover:admin-mfa` CLI's notice, before any cap is consumed (`043` Q15, Q53; `044` D9, D12). Its name says "invitation" but its scope is every email; renaming it is a breaking change, so it is a ticket.                                                                                                                                       | Unset or `false` is off, `true` is on, anything else fails startup. An environment variable: flipping it needs a new app revision.                                                                                                                                                                  |
| `EMAIL_DISABLED_TENANT_IDS`                                                                      | Sensitive | Comma-separated tenant ids (demo tenants) whose emails are suppressed and logged as `catalog.security.email_tenant_blocked` (`043` Q80).                                                                                                                                                                                                                                                                                                        | Optional. Each entry matches the catalog's tenant-id pattern, else startup fails. Never echoed.                                                                                                                                                                                                     |
| `INVITATION_LINK_BASE_URL`                                                                       | Sensitive | Base URL of the accept link in an invitation email (`043` Q32).                                                                                                                                                                                                                                                                                                                                                                                 | Required outside `NODE_ENV=test`, then `https` and one of `ALLOWED_ORIGINS`. Never echoed.                                                                                                                                                                                                          |
| `PASSWORD_RESET_LINK_BASE_URL`                                                                   | Sensitive | Base URL of the single link in a password reset email (`044` design D9). The path `/reset-password` is fixed in code.                                                                                                                                                                                                                                                                                                                           | Required outside `NODE_ENV=test`, then `https` and one of `ALLOWED_ORIGINS`; in test optional, `http` or `https`. Never echoed.                                                                                                                                                                     |
| `MOUNT_IDENTITY_ROUTES`                                                                          | Setting   | Mounts the `identity.*` routes (`043` task 14.3). Off by default.                                                                                                                                                                                                                                                                                                                                                                               | Unset or `false` is off, `true` is on, anything else fails startup.                                                                                                                                                                                                                                 |
| `ORG_DELETION_WINDOW_DAYS`                                                                       | Setting   | Days from an org-deletion request to its purge (`045` design D1, Resolved decision Q21). Configuration, not a secret.                                                                                                                                                                                                                                                                                                                           | Optional, 14 when unset. A set value must be an integer from 7 to 14, else startup fails.                                                                                                                                                                                                           |
| `WEB_DIST_DIR`                                                                                   | Setting   | Absolute path of the Vite build of `apps/web` that `apps/api` serves on its own origin (`003` design D9, Q21): the hashed assets, the root build files and the SPA fallback. A path, not a secret. Unset: no web route is registered and every other route answers as before; the security headers apply either way. With it set, the Visma Connect re-authorization callback also answers with a `303` to `/step-up/complete` instead of JSON. | Optional. When set (even empty), startup fails unless it is an absolute path to a readable directory containing an `index.html` file; the error names the variable, never its value. Startup also fails if that `index.html` lacks the style nonce placeholder or a root build file cannot be read. |
| `BETTER_AUTH_URL`                                                                                | Sensitive | Public base URL of the API (cookies, redirects).                                                                                                                                                                                                                                                                                                                                                                                                | Required outside test and then `https`. Optional in test.                                                                                                                                                                                                                                           |
| `ALLOWED_ORIGINS`                                                                                | Sensitive | Comma-separated CORS and Better Auth trusted origins. The first one also builds the SSO step-up callback URL.                                                                                                                                                                                                                                                                                                                                   | Required. Outside test, every origin is `https` and wildcard-free. Never echoed.                                                                                                                                                                                                                    |
| `CERBOS_ADDRESS`                                                                                 | Sensitive | `host:port` of the Cerbos gRPC endpoint. TLS is on unless it is `localhost`, `127.0.0.1` or `[::1]`.                                                                                                                                                                                                                                                                                                                                            | Required, non-blank.                                                                                                                                                                                                                                                                                |
| `VISMA_CONNECT_DISCOVERY_URL`                                                                    | Sensitive | OIDC discovery document of Visma Connect.                                                                                                                                                                                                                                                                                                                                                                                                       | `https` outside test. Startup fails when it cannot be discovered. Never echoed.                                                                                                                                                                                                                     |
| `VISMA_CONNECT_CLIENT_ID`                                                                        | Sensitive | OAuth client id for Visma Connect.                                                                                                                                                                                                                                                                                                                                                                                                              | See `VISMA_CONNECT_CLIENT_SECRET`.                                                                                                                                                                                                                                                                  |
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`                                       | Sensitive | Id, slug and OAuth client id of the GitHub App (`004` design D2). The id is of the worker only. Without the slug, the client id, the client secret and the secret of the webhook, GitHub is not available and the rest works; with a part of them the API does not start. In Azure, the root variables `github_app_id`, `github_app_slug` and `github_app_client_id`.                                                                           | Optional: the six `GITHUB_APP_*` variables together, or none.                                                                                                                                                                                                                                       |
| `WORKFLOW_SECRETS_PUBLIC_KEY`                                                                    | Sensitive | Locks the secrets of the workflows (`006` design D11). It is not a secret: it opens nothing. In Azure it is still a Key Vault reference, to `workflow-secrets-public-key`, so that both halves are together.                                                                                                                                                                                                                                    | Optional: without it and `WORKFLOW_CALLBACK_KEY`, no secret can be saved and no report is accepted; with only one of them the API does not start.                                                                                                                                                   |
| `WORKFLOW_CALLBACK_BASE_URL`                                                                     | Sensitive | Public origin of the API, where the receiver of a webhook reports (`006` design D10). Of the workflows worker only.                                                                                                                                                                                                                                                                                                                             | Required by the worker: `https`, with no path.                                                                                                                                                                                                                                                      |
| `OTEL_EXPORTER_OTLP_ENDPOINT` and per-signal `OTEL_EXPORTER_OTLP_{TRACES,METRICS,LOGS}_ENDPOINT` | Sensitive | OTLP collector URLs.                                                                                                                                                                                                                                                                                                                                                                                                                            | One must be set outside test, unless `TAYZU_TELEMETRY_DISABLED=true`.                                                                                                                                                                                                                               |
| `TAYZU_TELEMETRY_DISABLED`                                                                       | Setting   | Explicit opt-out of telemetry export (Q41). Security logging must not be silently absent.                                                                                                                                                                                                                                                                                                                                                       | Unset or `false` is off, `true` is on, anything else fails startup.                                                                                                                                                                                                                                 |
| `HOST`, `PORT`                                                                                   | Setting   | Listener address of `main.ts` (`HOST` defaults to `0.0.0.0`).                                                                                                                                                                                                                                                                                                                                                                                   | `PORT` is required, an integer from 0 to 65535.                                                                                                                                                                                                                                                     |
| `NODE_ENV`                                                                                       | Setting   | `test` relaxes the `https` checks, the `BETTER_AUTH_URL` requirement and the telemetry requirement.                                                                                                                                                                                                                                                                                                                                             | Must never be `test` in a deployed environment.                                                                                                                                                                                                                                                     |

### Rate limits and request size

Settings, not secrets. Each one only tunes a limiter that is on by default
(Q39), and a set value must be a positive integer, else startup fails. The
`PASSWORD_RESET_*` and notice rows are `044` design D9; the Max and Window
variables of one row are both read, and a missing one takes the default.

| Variable                                                             | Default           | What it tunes                                                                                                  |
| -------------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------- |
| `PRE_AUTH_SIGN_IN_RATE_LIMIT_MAX`, `..._WINDOW_SECONDS`              | 10 per 60 s       | Sign-in, and the same budget for the two-factor verification routes.                                           |
| `PRE_AUTH_PASSWORD_CHECK_RATE_LIMIT_MAX`, `..._WINDOW_SECONDS`       | 10 per 60 s       | Routes that check the current password, per IP and per user.                                                   |
| `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_SECONDS`                        | 600 per 60 s      | Per-principal budget on `/v1/*`.                                                                               |
| `TOKEN_EXCHANGE_RATE_LIMIT_MAX`, `..._WINDOW_SECONDS`                | 30 per 60 s       | `POST /v1/auth/token`, per IP.                                                                                 |
| `TOKEN_EXCHANGE_CLIENT_RATE_LIMIT_MAX`, `..._WINDOW_SECONDS`         | 60 per 60 s       | `POST /v1/auth/token`, per submitted client id, after the per-IP bucket.                                       |
| `BACKCHANNEL_LOGOUT_RATE_LIMIT_PER_MINUTE`                           | 600               | Back-channel logout, per source IP.                                                                            |
| `PASSWORD_RESET_REQUEST_RATE_LIMIT_MAX`, `..._WINDOW_SECONDS`        | 10 per 60 s       | Reset request route, per IP.                                                                                   |
| `PASSWORD_RESET_CONFIRM_RATE_LIMIT_MAX`, `..._WINDOW_SECONDS`        | 10 per 60 s       | Reset confirm route, per IP.                                                                                   |
| `PASSWORD_RESET_RECIPIENT_RATE_LIMIT_MAX`, `..._WINDOW_SECONDS`      | 5 per 3600 s      | Reset emails per recipient (HMAC key).                                                                         |
| `PASSWORD_RESET_IP_RATE_LIMIT_MAX`, `..._WINDOW_SECONDS`             | 10 per 3600 s     | Reset emails per normalized IP.                                                                                |
| `PASSWORD_RESET_GLOBAL_RATE_LIMIT_MAX`, `..._WINDOW_SECONDS`         | 600 per 3600 s    | Reset emails across the platform.                                                                              |
| `RECOVERY_NOTICE_RECIPIENT_RATE_LIMIT_MAX`, `..._WINDOW_SECONDS`     | 10 per 86 400 s   | The four `044` notices, per recipient, apart from the other buckets.                                           |
| `ACCOUNT_CREATED_NOTICE_TENANT_RATE_LIMIT_MAX`, `..._WINDOW_SECONDS` | 20 per 86 400 s   | Account-created notices per creating tenant (Q20).                                                             |
| `ACCOUNT_CREATED_NOTICE_GLOBAL_RATE_LIMIT_MAX`, `..._WINDOW_SECONDS` | 1000 per 86 400 s | Account-created notices across the platform (Q20, Q28).                                                        |
| `PASSWORD_RESET_MIN_RESPONSE_MS`                                     | 400               | Minimum response time of the reset request route (the confirm route is not padded), an integer from 1 to 5000. |
| `BODY_LIMIT_BYTES`                                                   | 1,048,576         | Maximum request body.                                                                                          |

### Pages of other sites

| Variable      | Default | What it sets                                                                                                                                                                       |
| ------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EMBED_HOSTS` | none    | The sites whose pages the app can show inside of an entity: up to 20 exact names, separated by commas, such as `boards.example.com`. No address, port, `*` or name of Tayzu itself |

A setting, not a secret, and every person who signs in can read it in `GET /v1/me`. A wrong value stops the
start. Name only sites whose content the company controls
([Pages of other sites](../catalog/timers-and-pages.md#pages-of-other-sites)).

### Proxy trust

Settings, not secrets (`048` design D2, Resolved decision Q6). They decide
which `X-Forwarded-For` values become the client address that keys every
per-address limiter.

| Variable            | Default (test only)                            | What it sets                                                                                                                                   |
| ------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `TRUST_PROXY_HOPS`  | the loopback, link-local and unique-local list | The number of proxy hops in front of the API, an integer from 1 to 5.                                                                          |
| `TRUST_PROXY_CIDRS` | (as above)                                     | Comma-separated IPv4 or IPv6 blocks (or bare addresses) a trusted hop must come from. A hop outside them, or past the count, is never trusted. |

Both are required outside `NODE_ENV=test`, and one without the other fails
startup in every environment. `046` sets them for the deployed environment:
the hop count of the Container Apps ingress (and of a WAF, if one is put in
front of it) and the peer range of the environment's infrastructure subnet,
verified in the sandbox. CI and the e2e and DAST stacks use one hop from
loopback (`127.0.0.1/32,::1/128`).

### Migrations

`db:migrate` (`packages/db/src/run-migrations.ts`) reads only
`MIGRATION_DATABASE_URL`, the connection string of the migration role
(`048` design D1, Resolved decision Q5). It is always required and never falls
back to `DATABASE_URL`: unset or blank, the command stops before connecting
with a fixed message that names only the variable. The value is a
pipeline-only secret: the deployment pipeline (`046`) holds it for the
migration step, no runtime process reads it, and it is rotated with the
migration role's password. CI and the e2e and DAST scripts point it at the
throwaway database's owner. Turborepo hashes only this variable for
`db:migrate` (`turbo.json`).

In Azure the database is `tayzu` and the role is `tayzu_migrator`. No IaC
creates either of them, and both exist before the first migration, like the
runtime roles (`046` design D4 and D17, Q47; `049` design D11). Two files
prepare them through the operator path, before any workload is applied:

- `scripts/rehearsal/database-admin.sql`, run by the server administrator,
  creates the database and `tayzu_migrator` with `CREATEROLE`. It grants the
  role `CREATE` on the database, and `CREATE` and `USAGE` (with the grant
  option) on the schema `public`, and nothing else.
- `scripts/rehearsal/database-roles.sql`, run by `tayzu_migrator`, creates the
  eight runtime roles with the verifiers of their passwords. The API checks its
  database roles
  when it starts, so they exist before it does.

Both files take SCRAM-SHA-256 verifiers, which
`scripts/rehearsal/scram-verifier.mjs` computes in the operator's shell: the
server can keep the text of a statement, so it never receives a password in
clear (`049` Q29).

The migrations create a role only when it does not exist, so in Azure they only
grant the runtime roles their rights. The commands are in the
[rehearsal runbook](../release/rehearsal-runbook.md#the-database-files).

Before applying anything, the command checks `current_user` and refuses, with
a fixed message that names no role, user or host, to run as any runtime role
(`RUNTIME_DATABASE_ROLES` of `@tayzu/db`: `tayzu_app`, `tayzu_auth`,
`tayzu_purge`, `tayzu_deletion_admin`, `tayzu_purge_warning`,
`tayzu_rate_limit_prune`, `tayzu_integrations` and `tayzu_workflows`), so pasting a runtime URL into the
pipeline cannot run DDL as that role.

The startup assertion that the runtime roles are not privileged is wired
(task 25.3, Q62). Outside test, `createAppFromEnv` checks `current_user` of
the `DATABASE_URL` and `AUTH_DATABASE_URL` pools and aborts with a fixed
message, naming no role, host or password, when the role is a superuser, has
`BYPASSRLS` or owns a `catalog_*` table. Because it judges the role in effect,
pointing either URL at the migrator or the bootstrap role fails startup.

The `jwt` plugin's signing key pair is generated by Better Auth and stored in
the database, with its private key encrypted under the current version of
`BETTER_AUTH_SECRETS`. The signing key pair itself is rotated separately (see
"Rotating the JWKS signing key" under the change procedure).

## Owner and rotation of the identity secrets

The owner is the team that holds the Key Vault secret and runs its rotation.
Each procedure below follows the [Change procedure](#change-procedure): a new
Key Vault version, a new app revision, then revocation of the old version.

| Secret                                                                                             | Owner    | Rotation                                                    |
| -------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------- |
| `IDENTITY_TOKEN_HMAC_SECRET`                                                                       | Platform | [Recipient cap key secret](#recipient-cap-key-secret)       |
| `AUTH_DATABASE_URL` of the jobs and the CLIs (the `tayzu_auth` password)                           | Platform | [Maintenance jobs](#maintenance-jobs-and-the-bootstrap-cli) |
| `PURGE_DATABASE_URL` of the purge job (the `tayzu_purge` password)                                 | Platform | [Org-deletion jobs](#org-deletion-jobs-purge-and-reversal)  |
| `REVERSAL_DATABASE_URL` of the reversal job (the `tayzu_deletion_admin` password)                  | Platform | [Org-deletion jobs](#org-deletion-jobs-purge-and-reversal)  |
| `PURGE_WARNING_DATABASE_URL` of the warning job (the `tayzu_purge_warning` password)               | Platform | [Pre-purge warning job](#pre-purge-warning-job)             |
| `RATE_LIMIT_PRUNE_DATABASE_URL` of the prune job (the `tayzu_rate_limit_prune` password)           | Platform | [Rate-limit prune job](#rate-limit-prune-job)               |
| `SMTP_USERNAME` and `SMTP_PASSWORD` (the email relay credential)                                   | Platform | [Email relay credential](#email-relay-credential)           |
| `INTEGRATIONS_DATABASE_URL` of the integrations worker (the `tayzu_integrations` password)         | Platform | [Integrations worker](#integrations-worker)                 |
| `GITHUB_APP_PRIVATE_KEY` of the integrations worker                                                | Platform | [GitHub App credentials](#github-app-credentials)           |
| `GITHUB_APP_CLIENT_SECRET` of the API                                                              | Platform | [GitHub App credentials](#github-app-credentials)           |
| `GITHUB_APP_WEBHOOK_SECRET` of the API                                                             | Platform | [GitHub App credentials](#github-app-credentials)           |
| `WORKFLOWS_DATABASE_URL` of the workflows worker (the `tayzu_workflows` password)                  | Platform | [Workflows worker](#workflows-worker)                       |
| `WORKFLOW_SECRETS_PRIVATE_KEY` and `WORKFLOW_SECRETS_PRIVATE_KEY_PREVIOUS` of the workflows worker | Platform | [Keys of the workflows](#keys-of-the-workflows)             |
| `WORKFLOW_CALLBACK_KEY` and `WORKFLOW_CALLBACK_KEY_PREVIOUS`                                       | Platform | [Keys of the workflows](#keys-of-the-workflows)             |

The credential lifecycle of machine credentials (the 90-day cadence and the
immediate cutover of a rotation) is a policy, not a Key Vault secret: it is in
[Data retention and identity runbooks](data-retention.md#credential-rotation-cadence)
and [ADR-0018](../adr/0018-credential-rotation-immediate-cutover.md).

### Email relay credential

Since `050` (design D6, Resolved decisions Q1, Q10 and Q17) the API, the
pre-purge warning job, the `recover:admin-mfa` CLI and the manual smoke script
send mail by SMTP submission to the email relay, over TLS (ADR-0032). Azure
Communication Services is no longer used (`050`): no Azure credential sends
mail.

**What it is.** One credential per environment, a username and a password
(`SMTP_USERNAME`, `SMTP_PASSWORD`), both Secret class: the username identifies
the vendor account, and the two rotate together.

**Scope.** The credential is send-only and restricted at the vendor to the
environment's sending domain, with no account-administration right (gate
`G-EMAIL-RELAY-VENDOR` of `049`). The relay cannot restrict submission by
source address, so this credential is the only control on who sends as the
domain (see [Attack surfaces](attack-surfaces.md)).

**Storage.** In Azure, `SMTP_USERNAME` and `SMTP_PASSWORD` are versionless Key
Vault references to the secrets `smtp-username` and `smtp-password`. Only
`tayzu-api` and `tayzu-purge-warning` declare them in `infra/workloads.json`,
so only their identities get a secret-scoped Key Vault Secrets User assignment
(see [Secrets per workload in Azure](#secrets-per-workload-in-azure)). The IaC
creates no value; `049` sets both through the operator path. The
`recover:admin-mfa` CLI and `apps/api/scripts/smtp-email-smoke.ts` read them
with a Key Vault read under the PIM role, held in the process environment of
the run only, exactly as `AUTH_DATABASE_URL` (see
[Operator CLI](#operator-cli-recover-admin-mfa)). The smoke script is never run
in CI.

**Retired variables.** A set `ACS_CONNECTION_STRING` or `ACS_ENDPOINT` fails
startup of the API and of every script, naming only the variable, so a
leftover copy of the retired configuration cannot be used by mistake.

**Rotation.** Every 12 months, on a vendor incident or on suspicion:

1. Create a second credential at the vendor, with the same send-only scope.
2. Write new versions of `smtp-username` and `smtp-password` in the
   environment's Key Vault, through the operator path.
3. Restart the API revision. The jobs read the new versions at their next
   start.
4. Confirm a sent message and the absence of
   `tayzu.identity.email.provider_failures` with class `authentication`.
5. Revoke the old credential at the vendor.

**Exposure.** Revoke the credential at the vendor first, then rotate as above.
Until the new credential is in place the app cannot send; flip the
[kill switch](#email-controls) if the app's mail must stop at once.

### GitHub App credentials

Each environment has a GitHub App of its own, or none (`004` design D2, D11).
Its three secrets and `INTEGRATIONS_DATABASE_URL` exist in Key Vault only where
`github_app_enabled` is on, and nothing names them while it is off. Set all
four before the pull request that turns the switch on: an app whose reference
names a missing secret does not start.

GitHub accepts two values at once of each one, or Tayzu does, so none needs a
stop. In every case the new value is a new Key Vault version and a restart, as
in the [Change procedure](#change-procedure):

- **`GITHUB_APP_PRIVATE_KEY`**: generate a second private key in the settings of
  the App, store it, and restart the integrations worker. Delete the old key in
  GitHub once it is healthy.
- **`GITHUB_APP_CLIENT_SECRET`**: generate a second client secret in the settings
  of the App, store it, and restart the API. Delete the old one in GitHub once
  the API is healthy.
- **`GITHUB_APP_WEBHOOK_SECRET`**: generate the value with
  `openssl rand -hex 32`. Store `<new>,<old>` and restart the API, then change
  the secret in the settings of the App. When GitHub's deliveries arrive with
  the new one, store `<new>` alone and restart again.

After a leak, delete the old value in GitHub first and accept the stop.

### Integrations worker

`tayzu-integrations-worker` reads three secrets (`004` design D11):

| Variable                    | Required | Class  | Owner    |
| --------------------------- | -------- | ------ | -------- |
| `INTEGRATIONS_DATABASE_URL` | Yes      | Secret | Platform |
| `DATABASE_URL`              | Yes      | Secret | Platform |
| `GITHUB_APP_PRIVATE_KEY`    | Yes      | Secret | Platform |

`INTEGRATIONS_DATABASE_URL` is the connection string of `tayzu_integrations`, and
no other workload reads it. The role
reaches the queue of integrations and no table of the catalog or of the
authentication (`004` design D10). It rotates as every
[database role password](#rotating-a-database-role-password), with
`role=tayzu_integrations` and `secret=integrations-database-url`, and then a
restart of the worker. Work waits in the queue while it restarts.

Rotating `DATABASE_URL` or `GITHUB_APP_PRIVATE_KEY` restarts the worker too. It
never receives the client secret or the secret of
the webhook, and does not start with them (`004` design D11).

### Workflows worker

`tayzu-workflows-worker` reads four secrets (`006` design D11):

| Variable                       | Required | Class  | Owner    |
| ------------------------------ | -------- | ------ | -------- |
| `WORKFLOWS_DATABASE_URL`       | Yes      | Secret | Platform |
| `DATABASE_URL`                 | Yes      | Secret | Platform |
| `WORKFLOW_SECRETS_PRIVATE_KEY` | Yes      | Secret | Platform |
| `WORKFLOW_CALLBACK_KEY`        | Yes      | Secret | Platform |

`WORKFLOWS_DATABASE_URL` is the connection string of `tayzu_workflows`, and no
other workload reads it. The role takes work across all organizations, and reads
no definition, output or secret (`006` design D13). It rotates as every
[database role password](#rotating-a-database-role-password), with
`role=tayzu_workflows` and `secret=workflows-database-url`, and then a restart of
the worker. The runs wait in the queue while it restarts.

The worker sends requests to addresses that organizations write, so it does not
start with any `GITHUB_APP_*` variable.

### Keys of the workflows

Each environment has a pair of keys and one key for the reports. The operator
makes them in Cloud Shell, never on a laptop, and saves them in Key Vault before
`workload_secrets_ready` is turned on. They only touch a folder in memory, which
is deleted also when a step fails:

```sh
(
  set -eu
  umask 077
  keys="$(mktemp -d -p /dev/shm)"
  trap 'rm -rf "$keys"' EXIT
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$keys/private.pem"
  openssl pkey -in "$keys/private.pem" -pubout -out "$keys/public.pem"
  openssl rand -base64 48 | tr -d '\n' > "$keys/callback-key"
  save() { az keyvault secret set --vault-name "$VAULT" --name "$1" --file "$2" --output none; }
  save workflow-secrets-private-key "$keys/private.pem"
  save workflow-secrets-public-key "$keys/public.pem"
  save workflow-callback-key "$keys/callback-key"
)
```

**The pair** (`WORKFLOW_SECRETS_PUBLIC_KEY` and `WORKFLOW_SECRETS_PRIVATE_KEY`),
every 12 months or on suspicion:

1. Save the old private key as `workflow-secrets-private-key-previous`, and add
   `WORKFLOW_SECRETS_PRIVATE_KEY_PREVIOUS` to the worker in
   `infra/workloads.json`, in a pull request.
2. Save the new private key and restart the worker. Then save the new public key
   and restart the API. In the other order, the worker could not open what the
   API locks.
3. The worker locks each secret again when a workflow uses it. Keep the old key
   until `select key_id, count(*) from workflow_secret group by key_id` gives one
   row, as `tayzu_workflows`: another role sees no row without an organization. A secret that no workflow uses stays with the old key until an
   administrator replaces or deletes it.
4. Remove the variable and the old key.

Without the private key, no secret can be opened again: organizations would have
to write them again. After a leak, rotate it, and ask every organization to
replace its secrets where they were issued: whoever has the key and a copy of the
database has read them.

**The key of the reports** (`WORKFLOW_CALLBACK_KEY`), every 12 months or on
suspicion:

1. Save the old one as `workflow-callback-key-previous`, and add
   `WORKFLOW_CALLBACK_KEY_PREVIOUS` to the API in `infra/workloads.json`.
2. Save the new one, and restart first the API and then the worker.
3. After 30 days, the longest wait of a webhook, remove the variable and the old
   key. After a leak, do not add the old one: the runs that wait end at their
   time without a report.

### Recipient cap key secret

`IDENTITY_TOKEN_HMAC_SECRET` keys the HMAC-SHA256 of the canonical recipient
email (Resolved decision Q93). The digest is what the per-recipient caps store
in `auth.rate_limit`, so a stolen table is not a list of recomputable email
digests. The algorithm is in the [Cryptographic inventory](crypto-inventory.md).
The secret is generated with at least 32 random bytes
(`openssl rand -base64 48`), never chosen by a person.

Rotation uses the [Change procedure](#change-procedure). A rotation changes
every cap key, so **the recipient buckets reset**: for each recipient the
`invitation_recipient` and `notice_recipient` counters start empty, and a
recipient may receive up to the cap again. That is accepted, and nothing else is
encrypted or signed under this secret, so no data needs re-encrypting. Do not
rotate it in the middle of an email incident; flip the kill switch first.

### Email controls

`INVITATION_EMAIL_KILL_SWITCH`, `EMAIL_PROVIDER`,
`EMAIL_RECIPIENT_DOMAIN_ALLOWLIST` and `EMAIL_DISABLED_TENANT_IDS` are
configuration, not credentials, and none of them is read at runtime after
startup, so **changing any of them needs a new app revision**. The policy behind
them is in [Data retention and identity runbooks](data-retention.md#email-policy).

- `EMAIL_PROVIDER` is `smtp` or `none` (`050` design D3). A deployed
  environment sets it explicitly; an unset value fails startup (Resolved
  decision Q96), and `acs` is refused.
- `SMTP_HOST` and `SMTP_PORT` name the relay's submission endpoint. With
  `smtp`, a missing value, a port other than `587` or `465`, or a missing
  credential fails startup.
- `EMAIL_RECIPIENT_DOMAIN_ALLOWLIST` lists the recipient domains a real sender
  may reach (Resolved decisions Q67 and Q99).
- `EMAIL_DISABLED_TENANT_IDS` lists the demo tenants whose emails are suppressed
  (Resolved decision Q80). The demo-tenant runbook adds each tenant to it.

**Emergency flip of the kill switch.** To stop every invitation and notice
email:

1. Set `INVITATION_EMAIL_KILL_SWITCH=true` in a new app revision, through the
   deployment pipeline, not by editing the running revision.
2. Confirm the new revision is healthy and serves the traffic. Until it does,
   the previous revision still sends.
3. Confirm in the relay vendor's records that no further messages are sent.
4. To resume, deploy a revision with the variable unset or `false`, once the
   cause is resolved.

There is no runtime toggle; a persistent per-tenant setting is a recorded ticket
(design, "Persistent per-tenant email-disable list").

## Maintenance jobs and the bootstrap CLI

The `_user` blueprint backfill and the `_user` reconcile are operator-started
Container Apps Jobs (design D9). Each has **its own identity** and its own Key
Vault references (Resolved decision Q49), and neither is started by anything
else than the reviewed maintenance workflow of `045` (design D3), see
[OIDC federation](#oidc-federation-of-the-maintenance-workflow). `045` adds two
more jobs, the purge and the reversal, each with its own identity too, see
[Org-deletion jobs](#org-deletion-jobs-purge-and-reversal). The bootstrap CLI is not a job: an
operator runs it out of band, once per environment, as `002` designed it
(Resolved decision Q91), under just-in-time access (Azure PIM) with a personal
account and a named second approver. The runbooks are in
[Data retention and identity runbooks](data-retention.md).

The scripts do not use `loadConfig`. They read only the variables they declare in
`apps/api/scripts/script-config.ts`, and a missing or malformed one throws an
error that names the variable and never a value.

| Variable                                                        | Backfill | Reconcile | Bootstrap CLI | `recover:admin-mfa` CLI | Class                                   | Owner                           |
| --------------------------------------------------------------- | -------- | --------- | ------------- | ----------------------- | --------------------------------------- | ------------------------------- |
| `DATABASE_URL`                                                  | Yes      | Yes       | Yes           | **No**                  | Secret                                  | Platform                        |
| `AUTH_DATABASE_URL`                                             | Yes      | Yes       | Yes           | Yes                     | Secret                                  | Platform                        |
| `CERBOS_ADDRESS`                                                | Yes      | Yes       | Yes           | **No**                  | Sensitive                               | Platform                        |
| `TAYZU_OPERATOR_ID`                                             | No       | Yes       | Yes           | Yes                     | Sensitive                               | The operator who starts the run |
| `BETTER_AUTH_SECRETS`                                           | **No**   | **No**    | Yes           | **No**                  | Secret                                  | Platform                        |
| `IDENTITY_TOKEN_HMAC_SECRET`                                    | No       | No        | No            | **No**                  | Secret                                  | Platform                        |
| `EMAIL_PROVIDER`, `EMAIL_SENDER_ADDRESS`                        | No       | No        | No            | Yes                     | Sensitive                               | Platform                        |
| `SMTP_HOST`, `SMTP_PORT`                                        | No       | No        | No            | Yes, when `smtp`        | Sensitive                               | Platform                        |
| `SMTP_USERNAME`, `SMTP_PASSWORD`                                | No       | No        | No            | Yes, when `smtp`        | Secret                                  | Platform                        |
| `EMAIL_RECIPIENT_DOMAIN_ALLOWLIST`                              | No       | No        | No            | Yes, for a real sender  | Sensitive                               | Platform                        |
| `EMAIL_DISABLED_TENANT_IDS`, `INVITATION_EMAIL_KILL_SWITCH`     | No       | No        | No            | Optional                | Sensitive                               | Platform                        |
| `OTEL_EXPORTER_OTLP_*_ENDPOINT`, `OTEL_EXPORTER_OTLP_*_HEADERS` | Yes      | Yes       | Yes           | Yes, required           | Sensitive (endpoints), Secret (headers) | Platform                        |
| `TAYZU_TELEMETRY_DISABLED`                                      | Yes      | Yes       | Yes           | Refused when true       | Setting                                 | Platform                        |

The `recover:admin-mfa` CLI also takes the argument `--approver <opaque id>`
(not an environment variable). It has no `BETTER_AUTH_SECRETS` (it cannot sign a
cookie or decrypt a factor secret), no `DATABASE_URL`, no `CERBOS_ADDRESS` and
no recipient key secret: it has no cap store, so its single notice is outside
the recipient caps. A test asserts its variable list.

- **`AUTH_DATABASE_URL`** is the `tayzu_auth` secret. Each script asserts its
  database roles at start through `runScript` and refuses to run as a role it
  did not declare. Rotating the `tayzu_auth` password is the
  [Change procedure](#change-procedure) step 2, and the new URL must reach the
  app, both jobs, the bootstrap CLI's and the `recover:admin-mfa` CLI's environment before the old password is
  revoked. A job resolves it when an execution starts, so a rotation affects the
  next run, not one in progress.
- **`CERBOS_ADDRESS`** points each job at **its own Cerbos sidecar** on the
  loopback link of `002` Q8 (TLS is on for any other address), with the same
  policy bundle and configuration as the `apps/api` revision's (design D9).
  Whether a job execution completes while its sidecar keeps running is verified
  in `049` before the first deployment.
- **Neither job holds `BETTER_AUTH_SECRETS`.** The reconcile's shed is
  parameterized SQL on its `tayzu_auth` pool and builds no Better Auth instance
  (Resolved decision Q114), so it cannot sign a session cookie or decrypt the
  `jwt` key. Only the app and the out-of-band bootstrap CLI hold it.
- **`TAYZU_OPERATOR_ID`** is an opaque id, 1 to 128 of `A-Z a-z 0-9 _ . : -`,
  never an email (Resolved decision Q116). For the jobs the maintenance
  workflow starts, the workflow sets it from its authenticated actor, as
  `gh:<numeric GitHub actor id>` (`045` Q70), and the environment approval is
  the control. For the bootstrap CLI and `recover:admin-mfa` the operator who
  starts the run sets it; there it is not authenticated, and the PIM record and
  the second approver are the control. The backfill reads no
  `TAYZU_OPERATOR_ID`, so the workflow hands it one it ignores (`045` Q173). It
  is not a secret. It is recorded as `tayzu.identity.operator.id`. It has no
  rotation; it identifies a run.
- **Telemetry.** Every script, the two org-deletion jobs of `045` included,
  starts telemetry through `runScript`, emits its audit events and flushes them
  before it exits (Resolved decision Q79). It reads the names the app reads:
  `OTEL_EXPORTER_OTLP_ENDPOINT` (and the per-signal variants), the headers
  variables of the inventory above, and `TAYZU_TELEMETRY_DISABLED`. Outside test,
  a script refuses to run without an endpoint unless
  `TAYZU_TELEMETRY_DISABLED=true`, so an audit event is never silently dropped.
  **The `recover:admin-mfa` CLI is stricter than this shared rule** (`044` D12,
  Q29, Q31): its `main()` refuses to start, before any database or email work,
  when `TAYZU_TELEMETRY_DISABLED` is true **or** no OTLP endpoint is set,
  whatever `NODE_ENV` says. No environment variable can switch its audit event
  off in a real run.

### Operator CLI: recover-admin-mfa

`apps/api/scripts/recover-admin-mfa.ts` (package script `recover:admin-mfa`,
`044` design D12) removes the second factor of a user whom the admin reset
cannot serve: the last admin, an owner, a member of several tenants, or a factor
a squatter enrolled. It is never mounted and is not a job. It cannot reset a
password: the person uses the reset flow for that.

**Who may run it.** A platform operator, only from the production-network
operator environment, under Azure PIM just-in-time access with a personal
account. Never from a laptop, never with a shared account.

**How the operator obtains the secrets.** `AUTH_DATABASE_URL` is a Key Vault
read under the PIM role, held in the process environment of the run only. The
relay credential, `SMTP_USERNAME` and `SMTP_PASSWORD`, is read the same way,
under the same PIM activation (`050` design D6; see
[Email relay credential](#email-relay-credential)); no Azure credential is
involved. The secrets are never typed into a shell,
never written to a file and never left in a shell history. The telemetry
variables are set the same way. The environment is discarded at the end of the
run.

**Before the run.**

1. Verify the person out of band (a video call or an employer-confirmed
   request).
2. Record a named second approver, different from the operator, and pass the
   opaque id as `--approver`. `TAYZU_OPERATOR_ID` is the operator's own opaque
   id. Neither is authenticated: the PIM record and the approver are the control.
3. Confirm that the telemetry endpoint is set. The command refuses to start
   otherwise (see the telemetry bullet above).

**The order of the recovery.** After the run the factor is gone and the password
is the only thing between the account and the next person to enrol, so the order
matters:

1. The verified person requests a password reset link **before** the run (valid
   for 30 minutes) and keeps the page open.
2. The operator runs `recover:admin-mfa` with `--organization-slug`, `--email`
   and `--approver`.
3. The person confirms the reset at once, with the link alone because no factor
   is enrolled any more. This replaces the password and ends every session.
4. The person signs in with the new password and enrols a second factor in a
   supervised session while the operator waits.
5. Only then is the account handed back, and the operator tells the person that
   the run is over.

If step 3 answers a factor request, someone enrolled in the window between steps
2 and 3: the operator repeats the run and the confirmation.

**The squatting path.** An owner who reports a reset asking for a code they never
set up has found a factor a squatter enrolled. Verify the owner out of band, then
follow the order above.

**After the run.** The command prints one line on stdout:
`mfa-reset operator=<id> approver=<id> user=<opaque user id> sessions_revoked=<n> notice=<sent|suppressed|failed>`.
The operator attaches it to the PIM record. If `notice` is `suppressed` or
`failed`, the person was not told by email and the operator tells them. A non-zero
exit after the line means the final telemetry flush failed: the reset is
committed and the audit event may be missing, so the completion line is the
record. The run is reviewed afterwards from the audit event
`catalog.audit.mfa_reset` (form `operator`), by someone other than the operator.

### Org-deletion jobs: purge and reversal

`045` (design D2 and D3, Resolved decision Q49) adds two Container Apps Jobs.
Each has **its own identity** and its own Key Vault reference, holds exactly
one database secret and asserts its own role (`current_user`) through
`runScript` at start, refusing to run as any other. No other script, no CLI and
not the app reads either URL, and none of `043`'s or `044`'s scripts holds
either role. Like every database URL here, neither is ever printed, and
`createPool` refuses one without `sslmode=verify-full` outside the test
harness. The two roles are created by migration `0013` with no password: the
password is set out of band, never in a migration.

| Variable                                                                                          | Purge job | Reversal | Class                                   | Owner                                                          |
| ------------------------------------------------------------------------------------------------- | --------- | -------- | --------------------------------------- | -------------------------------------------------------------- |
| `PURGE_DATABASE_URL`                                                                              | Yes       | **No**   | Secret                                  | Platform                                                       |
| `REVERSAL_DATABASE_URL`                                                                           | **No**    | Yes      | Secret                                  | Platform                                                       |
| `TAYZU_OPERATOR_ID`                                                                               | **No**    | Yes      | Sensitive                               | The maintenance workflow, from its authenticated actor         |
| `TAYZU_TENANT_ID`                                                                                 | **No**    | Yes      | Sensitive                               | The maintenance workflow, from its validated `tenant_id` input |
| `DATABASE_URL`, `AUTH_DATABASE_URL`, `BETTER_AUTH_SECRETS`, `CERBOS_ADDRESS`, the email variables | **No**    | **No**   | Secret or Sensitive                     | Platform                                                       |
| `OTEL_EXPORTER_OTLP_ENDPOINT` (and per-signal variants), `OTEL_EXPORTER_OTLP_*_HEADERS`           | Yes       | Yes      | Sensitive (endpoints), Secret (headers) | Platform                                                       |
| `TAYZU_TELEMETRY_DISABLED`                                                                        | Yes       | Yes      | Setting                                 | Platform                                                       |

`TAYZU_TENANT_ID` is the reversal's input, not its configuration (Resolved
decision Q172): `cancel-org-deletion.ts` reads it directly and
`script-config.ts` does not declare it, so a missing or malformed id is
refused and logged as `invalid_tenant` rather than failing at the
configuration load. The workflow also checks it against the tenant-id pattern
before the Azure login.

- **`PURGE_DATABASE_URL`** is the `tayzu_purge` secret, held by the scheduled
  purge job alone (`identity:purge`). The role's policies admit it only to
  tenants whose deletion window has passed. Rotation: a new
  verifier for `tayzu_purge`, set as `tayzu_migrator` ([Rotating a database role password](#rotating-a-database-role-password)),
  then a new Key Vault version of
  `PURGE_DATABASE_URL` ([Change procedure](#change-procedure) steps 1 and 2).
  No app revision is involved: the job resolves the secret when an execution
  starts, so the rotation affects the next execution, and a run in progress
  keeps its connection. Revoke the old version once an execution on the new one
  has succeeded. A run that fails on a revoked password deletes nothing more and
  the next run resumes from the progress recorded on the marker.
- **`REVERSAL_DATABASE_URL`** is the `tayzu_deletion_admin` secret, held by the
  reversal job alone (`identity:cancel-org-deletion`). The role can only
  tombstone a pending marker whose purge has not begun. Rotation: a new
  verifier for `tayzu_deletion_admin`, set as `tayzu_migrator` ([Rotating a database role password](#rotating-a-database-role-password)),
  then a new Key Vault version of
  `REVERSAL_DATABASE_URL`, the same steps. The reversal is started only through
  the maintenance workflow, whose concurrency group runs one start at a time, so
  rotate while no reversal execution is running; the next start reads the new
  version.
- **Suspected exposure** of either is handled the same way, immediately.

### Pre-purge warning job

`048` (design D14, Resolved decisions Q12, Q23 and Q24) adds a third
Container Apps Job, `identity:purge-warning`, run daily. It emails an
organization's administrators 24 to 48 hours before its purge. Like the purge
and the reversal, it has **its own identity** and its own Key Vault
reference, and `runScript` asserts its roles (`current_user`) at start,
refusing to run as any other role, the owner included. It refuses to start,
before any pool or email, with `TAYZU_TELEMETRY_DISABLED=true` or no OTLP
endpoint. Migration `0017` creates `tayzu_purge_warning` with no password.

| Variable                                                                                               | Warning job       | Class                                   | Owner    |
| ------------------------------------------------------------------------------------------------------ | ----------------- | --------------------------------------- | -------- |
| `PURGE_WARNING_DATABASE_URL`                                                                           | Yes               | Secret                                  | Platform |
| `AUTH_DATABASE_URL` (`tayzu_auth`: the administrators' addresses and the notice buckets)               | Yes               | Secret                                  | Platform |
| `IDENTITY_TOKEN_HMAC_SECRET` (the per-recipient notice key)                                            | Yes               | Secret                                  | Platform |
| `EMAIL_PROVIDER`, `EMAIL_SENDER_ADDRESS`, `SMTP_HOST`, `SMTP_PORT`, `EMAIL_RECIPIENT_DOMAIN_ALLOWLIST` | Yes               | Sensitive                               | Platform |
| `SMTP_USERNAME`, `SMTP_PASSWORD` (the email relay credential)                                          | Yes               | Secret                                  | Platform |
| `AZURE_CLIENT_ID` (the job's user-assigned managed identity)                                           | Optional          | Sensitive                               | Platform |
| `EMAIL_DISABLED_TENANT_IDS`, `INVITATION_EMAIL_KILL_SWITCH`                                            | Optional          | Sensitive                               | Platform |
| `OTEL_EXPORTER_OTLP_ENDPOINT` (and per-signal variants), `OTEL_EXPORTER_OTLP_*_HEADERS`                | Yes, required     | Sensitive (endpoints), Secret (headers) | Platform |
| `TAYZU_TELEMETRY_DISABLED`                                                                             | Refused when true | Setting                                 | Platform |
| `DATABASE_URL`, `PURGE_DATABASE_URL`, `REVERSAL_DATABASE_URL`, `BETTER_AUTH_SECRETS`                   | **No**            | Secret                                  | Platform |

- **`PURGE_WARNING_DATABASE_URL`** is the `tayzu_purge_warning` secret, held by
  the warning job alone. The role reads only the tenant id, the purge date, the
  state and the warned time of a pending marker due in 24 to 48 hours, never
  the requesting actor, and writes only `warned_at`, once, to the database's
  own `now()`. Rotation: a new
  verifier for `tayzu_purge_warning`, set as `tayzu_migrator` ([Rotating a database role password](#rotating-a-database-role-password)),
  then a new Key Vault version of
  `PURGE_WARNING_DATABASE_URL` ([Change procedure](#change-procedure) steps 1
  and 2). The job resolves the secret when an execution starts, so the
  rotation affects the next daily run. Revoke the old version once a run on
  the new one has succeeded. A run that fails on a revoked password claims
  nothing, and the next run warns the markers still in the window.
- **`SMTP_USERNAME` and `SMTP_PASSWORD`** are the environment's email relay
  credential, shared with the API and read through the job's own
  secret-scoped Key Vault references. The job reads new versions at its next
  daily run. Rotation and exposure:
  [Email relay credential](#email-relay-credential).
- **Suspected exposure** is handled the same way, immediately. The worst a
  leaked URL allows is marking an in-window marker as warned, which suppresses
  that organization's warning, never its purge or its reversal.

### Rate-limit prune job

`046` (design D12, Resolved decisions Q31 and b5) adds the daily Container
Apps Job `tayzu-rate-limit-prune` (package script `auth:prune-rate-limit`),
which deletes the `auth.rate_limit` rows older than seven days
([Data retention](data-retention.md#pruning-expired-authrate_limit-rows)). It
has **its own identity** (the user-assigned managed identity
`rate-limit-prune`) and its own Key Vault reference, and `runScript` asserts
its role (`current_user`) before any statement, refusing to run as any other
role, the owner included. It refuses to start, before any configuration or
pool, with `TAYZU_TELEMETRY_DISABLED=true` or no OTLP endpoint. Migration
`0018` creates `tayzu_rate_limit_prune` with no password.

| Variable                                                                                | Prune job         | Class                                   | Owner    |
| --------------------------------------------------------------------------------------- | ----------------- | --------------------------------------- | -------- |
| `RATE_LIMIT_PRUNE_DATABASE_URL`                                                         | Yes               | Secret                                  | Platform |
| `AZURE_CLIENT_ID` (the job's user-assigned managed identity)                            | Optional          | Sensitive                               | Platform |
| `OTEL_EXPORTER_OTLP_ENDPOINT` (and per-signal variants), `OTEL_EXPORTER_OTLP_*_HEADERS` | Yes, required     | Sensitive (endpoints), Secret (headers) | Platform |
| `TAYZU_TELEMETRY_DISABLED`                                                              | Refused when true | Setting                                 | Platform |
| Every other database URL, `BETTER_AUTH_SECRETS`, `IDENTITY_TOKEN_HMAC_SECRET`           | **No**            | Secret                                  | Platform |

- **`RATE_LIMIT_PRUNE_DATABASE_URL`** is the `tayzu_rate_limit_prune` secret,
  held by the prune job alone (`script-config.ts` declares only this variable
  for `prune-rate-limit-job`). The role holds `USAGE` on `auth`,
  `SELECT (id, last_request)` and `DELETE` on `auth.rate_limit`, and nothing
  else: it cannot read a key or a count, write a row, or touch any other table.
  Rotation: a new
  verifier for `tayzu_rate_limit_prune`, set as `tayzu_migrator` ([Rotating a database role password](#rotating-a-database-role-password)),
  then a new Key Vault version of
  `RATE_LIMIT_PRUNE_DATABASE_URL` ([Change procedure](#change-procedure) steps
  1 and 2). The job resolves the secret when an execution starts, so the
  rotation affects the next daily run. Revoke the old version once a run on
  the new one has succeeded. A run that fails on a revoked password deletes
  nothing and alerts (`auth.rate_limit.prune_failed`).
- **Suspected exposure** is handled the same way, immediately. The worst a
  leaked URL allows is deleting rate-limit rows, which resets the buckets they
  count (a rate-limit bypass for one window), never reading a key or any other
  table.

### OIDC federation of the maintenance workflow

`.github/workflows/identity-maintenance.yml` (`045` design D3, Resolved
decisions Q41 and Q64) starts the reversal, the blueprint backfill and the
reconcile through OIDC, with **no stored cloud secret**. The job requests
`id-token: write`, GitHub issues a short-lived token for that run, and the
SHA-pinned `azure/login` exchanges it for an Azure token of a federated
identity. The federated credential trusts only the subject of the
`identity-maintenance` environment, in the form
`repo:<owner>/<repository>:environment:identity-maintenance`.

- **What the workflow holds.** Three environment secrets that are identifiers,
  not credentials: `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and
  `AZURE_SUBSCRIPTION_ID` (`045` Q173). No other `secrets.` value is
  referenced. The resource group comes from the variable
  `MAINTENANCE_RESOURCE_GROUP`, which is configuration, not a secret.
- **What the federated identity can do.** Only start the three named jobs
  (`tayzu-cancel-org-deletion`, `tayzu-backfill-user-blueprint`,
  `tayzu-reconcile-users`), see the checklist below. It holds no database
  secret: each job resolves its own Key Vault references under its own
  identity.
- **Owner and rotation.** Platform owns the federated identity. There is no
  secret to rotate. To revoke access, delete the federated credential or the
  role assignment; recreating the identity changes the three identifiers, which
  are then updated in the environment.

### GitHub settings checklist of the maintenance workflow

The workflow is only as strong as these settings, which are human-owned
(Resolved decision Q55) and are applied by the human, not by code. The
workflow's text tests (`identity-maintenance-workflow.test.ts`) cover only the
file. Each item is a first-deployment gate for `049`.

| Item         | Setting                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Where                                                    | Decision            |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------- |
| 1            | Required reviewers on the `identity-maintenance` environment, with "prevent self-review"                                                                                                                                                                                                                                                                                                                                                                                            | GitHub, environment settings                             | Q55                 |
| 2            | Deployment branches of the environment limited to `master`                                                                                                                                                                                                                                                                                                                                                                                                                          | GitHub, environment settings                             | Q55                 |
| 3            | The OIDC federated credential's subject pinned to the `identity-maintenance` environment                                                                                                                                                                                                                                                                                                                                                                                            | Azure, federated identity                                | Q55                 |
| 4            | The federated identity's Azure role limited to the actions that read and start the named Container Apps Jobs and scoped to those three job resources only. Since `046` task 7.4 the IaC declares it (`Tayzu Maintenance Job Starter`, `Microsoft.App/jobs/read` and `Microsoft.App/jobs/start/action`, assigned per job behind `workload_secrets_ready`); the human only creates the federated identity and supplies its principal id (Q76)                                         | Azure, role assignment (IaC, `infra/modules/containers`) | Q64; `046` Q75, Q76 |
| 5            | `@nahuex` as the `CODEOWNERS` owner of `.github/workflows/**`, `.github/actions/**`, `.github/CODEOWNERS`, `apps/api/scripts/**` and `scripts/**`, with branch protection on `master` and "Require review from Code Owners", without which `CODEOWNERS` has no effect                                                                                                                                                                                                               | GitHub, `.github/CODEOWNERS` and branch protection       | Q64, Q72            |
| 6            | Administrator bypass **off** on the `identity-maintenance` environment ("Allow administrators to bypass configured protection rules" unchecked), and **no bypass actors** on the `master` ruleset or branch protection, so neither the required reviewer nor "Require review from Code Owners" can be skipped by an admin account, the sole owner's included, which is the account the agent acts with. Every pull request touching a `CODEOWNERS` path waits for the second human. | GitHub, environment and `master` ruleset                 | Q179                |
| Second human | The reviewer of the environment and the second code owner is a **second human**, added before the first deployment. "Prevent self-review" leaves a single-person repository with nobody who can approve, so the workflow cannot be enabled until that person is added. Neither a bot account nor self-review stands in.                                                                                                                                                             | GitHub, environment reviewers and `CODEOWNERS`           | Q153                |
| Rehearsal    | `049`'s sandbox rehearsal confirms whether a job start can override the job's command, arguments or image, and whether `--env-vars` needs `--container-name`. If an override is possible, the human records it as an accepted risk covered by `CODEOWNERS`, the environment approval and the workflow's text tests, and a custom Azure role is a ticket. If `--env-vars` needs `--container-name`, the workflow's flag allowlist changes.                                           | `049` sandbox                                            | Q157, Q174          |

### Out-of-band CLIs

Two CLIs are **not** started by the maintenance workflow, and its `choice`
input lists neither: the bootstrap CLI, which an operator runs out of band as
`002` designed it (Resolved decision Q91), and `044`'s break-glass
`recover:admin-mfa`, which stays out of band under just-in-time access (Azure
PIM) (Resolved decision Q155), see
[Operator CLI](#operator-cli-recover-admin-mfa). `CODEOWNERS` still covers both,
because they live under `apps/api/scripts/`.

## Secrets per workload in Azure

`infra/workloads.json` is the single list of what each Container Apps job and
app reads in Azure (`046` design D6, tasks 6.1 to 6.6). Every secret is a
versionless Key Vault reference, read with the workload's own user-assigned
identity; task 7.1 scopes each of that identity's Key Vault Secrets User
assignments to one secret its workload declares. No value is in the manifest,
the OpenTofu state or the image: `scripts/ci/workloads-check.ts` fails CI when
a Secret-class variable is set as a plain value or left to the job's start,
or when a reference carries anything besides `name` and `keyVaultSecret`. The
values are set out of band in `049`.

| Workload (Container Apps)       | Kind | Identity              | Variable                                | Key Vault secret                        |
| ------------------------------- | ---- | --------------------- | --------------------------------------- | --------------------------------------- |
| `tayzu-api`                     | App  | `api`                 | `DATABASE_URL`                          | `database-url`                          |
|                                 |      |                       | `AUTH_DATABASE_URL`                     | `auth-database-url`                     |
|                                 |      |                       | `BETTER_AUTH_SECRETS`                   | `better-auth-secrets`                   |
|                                 |      |                       | `VISMA_CONNECT_CLIENT_SECRET`           | `visma-connect-client-secret`           |
|                                 |      |                       | `IDENTITY_TOKEN_HMAC_SECRET`            | `identity-token-hmac-secret`            |
|                                 |      |                       | `SMTP_USERNAME`                         | `smtp-username`                         |
|                                 |      |                       | `SMTP_PASSWORD`                         | `smtp-password`                         |
|                                 |      |                       | `GITHUB_APP_CLIENT_SECRET`              | `github-app-client-secret`              |
|                                 |      |                       | `GITHUB_APP_WEBHOOK_SECRET`             | `github-app-webhook-secret`             |
|                                 |      |                       | `WORKFLOW_SECRETS_PUBLIC_KEY`           | `workflow-secrets-public-key`           |
|                                 |      |                       | `WORKFLOW_CALLBACK_KEY`                 | `workflow-callback-key`                 |
| `tayzu-integrations-worker`     | App  | `integrations-worker` | `DATABASE_URL`                          | `database-url`                          |
|                                 |      |                       | `INTEGRATIONS_DATABASE_URL`             | `integrations-database-url`             |
|                                 |      |                       | `GITHUB_APP_PRIVATE_KEY`                | `github-app-private-key`                |
| `tayzu-workflows-worker`        | App  | `workflows-worker`    | `DATABASE_URL`                          | `database-url`                          |
|                                 |      |                       | `WORKFLOWS_DATABASE_URL`                | `workflows-database-url`                |
|                                 |      |                       | `WORKFLOW_SECRETS_PRIVATE_KEY`          | `workflow-secrets-private-key`          |
|                                 |      |                       | `WORKFLOW_CALLBACK_KEY`                 | `workflow-callback-key`                 |
| `tayzu-otel-collector`          | App  | `otel-collector`      | `APPLICATIONINSIGHTS_CONNECTION_STRING` | `applicationinsights-connection-string` |
| `tayzu-migrate`                 | Job  | `migrate`             | `MIGRATION_DATABASE_URL`                | `migration-database-url`                |
| `tayzu-backfill-user-blueprint` | Job  | `backfill`            | `DATABASE_URL`                          | `database-url`                          |
|                                 |      |                       | `AUTH_DATABASE_URL`                     | `auth-database-url`                     |
| `tayzu-reconcile-users`         | Job  | `reconcile`           | `DATABASE_URL`                          | `database-url`                          |
|                                 |      |                       | `AUTH_DATABASE_URL`                     | `auth-database-url`                     |
| `tayzu-cancel-org-deletion`     | Job  | `reversal`            | `REVERSAL_DATABASE_URL`                 | `reversal-database-url`                 |
| `tayzu-purge`                   | Job  | `purge`               | `PURGE_DATABASE_URL`                    | `purge-database-url`                    |
| `tayzu-purge-warning`           | Job  | `purge-warning`       | `PURGE_WARNING_DATABASE_URL`            | `purge-warning-database-url`            |
|                                 |      |                       | `AUTH_DATABASE_URL`                     | `auth-database-url`                     |
|                                 |      |                       | `IDENTITY_TOKEN_HMAC_SECRET`            | `identity-token-hmac-secret`            |
|                                 |      |                       | `SMTP_USERNAME`                         | `smtp-username`                         |
|                                 |      |                       | `SMTP_PASSWORD`                         | `smtp-password`                         |
| `tayzu-rate-limit-prune`        | Job  | `rate-limit-prune`    | `RATE_LIMIT_PRUNE_DATABASE_URL`         | `rate-limit-prune-database-url`         |
| `tayzu-orphan-marker-check`     | Job  | `orphan-marker-check` | None                                    | None                                    |

The integrations worker and the two `GITHUB_APP_*` secrets of the API exist only where
`github_app_enabled` is on (`004` design D11).

The orphan-marker check reads no secret: its identity queries the Log
Analytics workspace through the `Tayzu Orphan Marker Reader` role (`046`
design D19; see [Azure role assignments](#azure-role-assignments)).

Four of these secrets are not in the [Inventory](#inventory), because
`apps/api` does not read them:

- **`MIGRATION_DATABASE_URL`**, class Secret, owner Platform: the migration
  role's connection string, read only by the migration job's identity (see
  [Migrations](#migrations)).
- **`INTEGRATIONS_DATABASE_URL`**, class Secret, owner Platform: see
  [Integrations worker](#integrations-worker).
- **`WORKFLOWS_DATABASE_URL`**, class Secret, owner Platform: see
  [Workflows worker](#workflows-worker).
- **`APPLICATIONINSIGHTS_CONNECTION_STRING`**, class Secret, owner Platform:
  the collector's ingestion connection string for the environment's
  Application Insights resource (ADR-0030). Only the collector's identity
  reads it, and no other workload talks to Azure Monitor: they export OTLP to
  the collector inside the VNET, so in Azure they set no
  `OTEL_EXPORTER_OTLP_*_HEADERS`. It is set out of band in `049` and replaced
  by a new secret version if the resource is recreated.

## Azure bootstrap

What the human creates by hand, once, before the first `apply` (`046` design
D2, D4 and D5; Resolved decisions Q1 and Q69), as ADR-0027 requires. None of
it is in the OpenTofu root, so the apply identity can neither create nor
remove it. `049` does the bootstrap and records it with the evidence of the
state storage controls (N6).

### Resource groups and the state storage

- **One resource group per environment** (Q69), `tayzu-<environment>`, in the
  environment's region, with the pipeline identities' role assignments below
  and **no** lock (Q94: a lock on the group would be inherited by every
  resource and block every replacement by apply). The root reads it as a data source
  (`infra/main.tf`) and never creates or deletes it; the apply identity has no
  right to create a resource group.
- **The state storage account** (D2, N6). The `azurerm` backend
  (`infra/backend.tf`) reaches it with `use_azuread_auth = true`, and the
  deployment workflow supplies the account, the container and the key with
  `-backend-config` at `tofu init`. Its required controls:
  - shared-key access disabled, so only Entra ID authenticates (no access key,
    no SAS token);
  - blob versioning and soft delete;
  - TLS 1.2;
  - a `CanNotDelete` lock;
  - no human holds a data role on the state containers: break-glass access is
    only through PIM;
  - the apply identity can write only its own environment's container;
  - the plan identity holds Storage Blob Data Reader and runs
    `tofu plan -lock=false`, because no data action takes a lease without
    `blobs/write` (task 1.2). `049` verifies that this identity can run
    `tofu init` and `tofu plan -lock=false`.
- **One state container and one state-encryption key per environment**
  (Q41), so the sandbox's identities can read neither production's state nor
  its key.

### The bootstrap key vault and state encryption

The bootstrap key vault holds one RSA state-encryption key per environment,
and nothing else that `046` names. It has purge protection, a `CanNotDelete`
lock and a backup of each key, because losing a key loses that environment's
state.

`infra/encryption.tf` enforces encryption of the state and of every plan file
(D2, Q30, Q46), with no fallback to plaintext. OpenTofu 1.13.9's native
`azure_vault` key provider wraps a 32-byte data key with the environment's key
through Key Vault Encrypt and Decrypt (`aes_gcm` method). The vault's URI and
the key's name are the root variables `state_encryption_vault_uri` and
`state_encryption_key_name`, never values in a committed file. The key never
leaves the vault, so there is no passphrase, no `pbkdf2` and no GitHub secret
for it. The plan and apply identities need `keys/encrypt/action` and
`keys/decrypt/action` on their own environment's key (Key Vault Crypto User or
a custom role, task 1.2), so both can decrypt the state; the plan environment
needs the second human's approval for that reason (Q42).

### Delete locks

The human sets every `CanNotDelete` lock; the apply identity cannot remove
one. The environment's resource group has none (Q94, amending Q69): a lock is
inherited by every resource below it, so it would stop apply from replacing a
job, an app or a role assignment. The data-bearing resources keep their own
locks, and the apply identity cannot delete a resource group.

| Resource                                                | Lock           | Source  |
| ------------------------------------------------------- | -------------- | ------- |
| The state storage account                               | `CanNotDelete` | D2, N6  |
| The bootstrap key vault                                 | `CanNotDelete` | D2      |
| Each environment's Log Analytics workspace              | `CanNotDelete` | D4, N24 |
| Each environment's Key Vault (`tayzu-<environment>-kv`) | `CanNotDelete` | D4, N24 |
| Each environment's PostgreSQL server                    | `CanNotDelete` | D4, N24 |

The bootstrap (`G-BOOTSTRAP`) sets the first two. The first `apply` creates the
other three resources, so their locks are set right after it: gate
`G-DELETE-LOCKS` in the sandbox and `G-DELETE-LOCKS-PROD` in production (`049`
Q26).

### Pipeline identities and their federated credentials

Four Entra identities reach Azure from GitHub Actions through OIDC, with no
stored client secret (D5, D9; Q46). Each federated credential trusts only the
subject of one GitHub environment, and each of those environments requires
the second human's review with "prevent self-review" (Q12, Q42), which `049`
sets once that person is named (Q49).

| Identity                     | GitHub environment     | Federated credential subject                                 | Bootstrap roles                                                                                                                                                                                               | Roles the IaC assigns                                                                                         |
| ---------------------------- | ---------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Plan, one per environment    | `plan-<env>`           | `repo:<owner>/<repository>:environment:plan-<env>`           | Reader on the resource group; `AcrPull` on the resource group (Q116); Storage Blob Data Reader on its state container; encrypt and decrypt on its state key                                                   | None                                                                                                          |
| Apply, one per environment   | `deploy-<env>`         | `repo:<owner>/<repository>:environment:deploy-<env>`         | Contributor and Role Based Access Control Administrator (with the condition below) on the resource group; the role-definition role of Q92; write on its state container; encrypt and decrypt on its state key | None                                                                                                          |
| Release, one per environment | `release-<env>`        | `repo:<owner>/<repository>:environment:release-<env>`        | None                                                                                                                                                                                                          | `AcrPush` on the registry, `Tayzu Release` on the apps and jobs, `Tayzu Migration Starter` on `tayzu-migrate` |
| Maintenance                  | `identity-maintenance` | `repo:<owner>/<repository>:environment:identity-maintenance` | None                                                                                                                                                                                                          | `Tayzu Maintenance Job Starter` on the three maintenance jobs                                                 |

- **Plan** runs `tofu plan -out` on a pull request that touches `infra/**` and,
  on a `full` dispatch, after the `images` job, with the digests that job pushed as
  `application_image`, `cerbos_image` and `otel_collector_image` (Q116). On a
  pull request it resolves each image to the digest running now
  (`az containerapp show`, through its Reader) or, for an app or job that does
  not exist yet, to the digest of the `master` tag in the registry, which is
  why it holds `AcrPull`; with neither, the variable stays unset and no app is
  created. An `infrastructure` dispatch leaves the three variables unset. It is read-only on Azure resources.
- **Apply** applies exactly the encrypted plan file that the plan job
  uploaded, after the `deploy-<env>` review. The apply identity also holds a
  custom role on the environment's resource group with only
  `Microsoft.Authorization/roleDefinitions/read`, `/write` and `/delete`
  (Q92), because Contributor excludes `Microsoft.Authorization/*/Write` and
  Role Based Access Control Administrator writes only assignments, so without
  it the apply could not create the four custom roles of the IaC. Its
  bootstrap rights also cover the subscription-level resources of D16 (the
  Defender for Cloud plans, the Activity Log diagnostic setting and the
  budget); the design names no role for them, so the bootstrap records the
  one it grants.
- **Release** runs two jobs of a `full` dispatch in `release-<env>`; an `images`
  dispatch runs only the first. The first,
  `images`, builds the three images (application, Cerbos sidecar, collector,
  Q114) and pushes them tagged by commit and `master`, and hands their digests
  to the plan and the release (Q116); it holds an OIDC token, so it runs no
  repository script, and the CI `image` job of the same commit scans the
  images (b7). The release job builds nothing: it deploys those same digests,
  updating the migration job, the other jobs, the collector, the integrations
  worker where there is one, and the API by `@sha256:` digest; it starts `tayzu-migrate` and waits for its execution
  (D9, Q91).
- **Maintenance** is the federated identity of
  [OIDC federation of the maintenance workflow](#oidc-federation-of-the-maintenance-workflow).
  The workflow has one environment, and its `MAINTENANCE_RESOURCE_GROUP`
  variable names the resource group it reaches.

The release and maintenance identities get every role from the IaC, under
drift detection, never from the bootstrap (Q75). Their principal ids reach the
root through required, uncommitted variables. All but the password reach the
plan only: the apply reads them from the plan file.

| Root variable                            | Supplied as                                                                                           | Decision |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------- |
| `release_identity_principal_id`          | `TF_VAR_release_identity_principal_id` on the `plan-<env>` environment                                | Q76      |
| `maintenance_identity_principal_id`      | `TF_VAR_maintenance_identity_principal_id` on the `plan-<env>` environment                            | Q76      |
| `operator_group_object_id`               | `TF_VAR_operator_group_object_id`, as the two above                                                   | Q72      |
| `container_instance_principal_object_id` | `TF_VAR_container_instance_principal_object_id`, as the two above                                     | Q79      |
| `database_administrator_password`        | `TF_VAR_database_administrator_password`, a secret of the `deploy-<env>` environment only (see below) | Q74      |

No data source looks the identities up, so the plan identity needs no read on
the bootstrap resource group (Q76).

The alerting inputs are required and uncommitted too, declared
`sensitive = true` so the plan text hides them (D1, D11; N5). That does not
hide them from the `env` block that the runner prints in the public logs, so
they are GitHub secrets, which the runner masks (`049` D3, D7, Q17). Choose a
budget that appears nowhere in `infra/`, or the mask itself gives it away
([Public workflow logs](attack-surfaces.md#public-workflow-logs), Q34):

| Root variable           | Supplied as                                                               | Used by                                                    | Decision |
| ----------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------- | -------- |
| `alert_owner_email`     | `TF_VAR_alert_owner_email`, a secret of the `plan-<env>` environment only | The action group's owner receiver (`infra/modules/alerts`) | Q13      |
| `alert_gsoc_email`      | `TF_VAR_alert_gsoc_email`, as the one above                               | The action group's Visma GSOC receiver                     | Q13      |
| `monthly_budget_amount` | `TF_VAR_monthly_budget_amount`, as the two above                          | The subscription's monthly budget (`infra/modules/budget`) | Q11      |

### Variables and secrets of the deployment workflow

Every name `.github/workflows/deploy.yml` reads from GitHub, and where to set
it (`049` D3). An environment-scoped name is set in both the sandbox and the
production environment. The channel is `vars.*` for a variable, which the public
logs show, and `secrets.*` for a secret, which they mask.

| Name                                                                                                                                                                   | GitHub environment                            | Channel  | Value                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | -------- | ------------------------------------------------------------------ |
| `TAYZU_DEPLOY_ENABLED`                                                                                                                                                 | None: the repository                          | Variable | `true` turns the workflow on                                       |
| `AZURE_CLIENT_ID`                                                                                                                                                      | `plan-<env>`, `deploy-<env>`, `release-<env>` | Variable | The identity of that GitHub environment                            |
| `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`                                                                                                                             | `plan-<env>`, `deploy-<env>`, `release-<env>` | Variable | The Entra tenant and the subscription                              |
| `STATE_STORAGE_ACCOUNT`, `STATE_CONTAINER`                                                                                                                             | `plan-<env>`, `deploy-<env>`                  | Variable | Where the encrypted state is                                       |
| `TF_VAR_STATE_ENCRYPTION_VAULT_URI`, `TF_VAR_STATE_ENCRYPTION_KEY_NAME`                                                                                                | `plan-<env>`, `deploy-<env>`                  | Variable | The bootstrap key vault and the key's name, never the key          |
| `REGISTRY_LOGIN_SERVER`, `RESOURCE_GROUP`                                                                                                                              | `plan-<env>`, `release-<env>`                 | Variable | The container registry and the resource group                      |
| `PUBLIC_HOST`                                                                                                                                                          | `release-<env>`                               | Variable | The public host name, for the smoke request after a release        |
| `TF_VAR_PUBLIC_HOST_NAME`                                                                                                                                              | `plan-<env>`                                  | Variable | The same public host name, for the plan                            |
| `TF_VAR_VISMA_CONNECT_DISCOVERY_URL`, `TF_VAR_VISMA_CONNECT_CLIENT_ID`                                                                                                 | `plan-<env>`                                  | Variable | The Visma Connect client; its secret is in Key Vault               |
| `TF_VAR_OPERATOR_GROUP_OBJECT_ID`, `TF_VAR_RELEASE_IDENTITY_PRINCIPAL_ID`, `TF_VAR_MAINTENANCE_IDENTITY_PRINCIPAL_ID`, `TF_VAR_CONTAINER_INSTANCE_PRINCIPAL_OBJECT_ID` | `plan-<env>`                                  | Variable | Entra object ids (see the table above)                             |
| `TF_VAR_SMTP_HOST`                                                                                                                                                     | `plan-<env>`                                  | Variable | The relay's submission host                                        |
| `TF_VAR_EMAIL_RECIPIENT_DOMAIN_ALLOWLIST`                                                                                                                              | `plan-<env>`                                  | Variable | A JSON list of recipient domains                                   |
| `TF_VAR_EMAIL_SPF_INCLUDE`                                                                                                                                             | `plan-<env>`                                  | Variable | The relay's SPF include                                            |
| `TF_VAR_EMAIL_DKIM_RECORDS`                                                                                                                                            | `plan-<env>`                                  | Variable | A JSON map of the relay's DKIM records                             |
| `TF_VAR_EMAIL_DOMAIN_VERIFICATION_VALUES`                                                                                                                              | `plan-<env>`                                  | Variable | A JSON list of the relay's verification values                     |
| `TF_VAR_GITHUB_APP_ID`, `TF_VAR_GITHUB_APP_SLUG`, `TF_VAR_GITHUB_APP_CLIENT_ID`                                                                                        | `plan-<env>`                                  | Variable | The ids of the GitHub App; unset while `github_app_enabled` is off |
| `TF_VAR_ALERT_OWNER_EMAIL`, `TF_VAR_ALERT_GSOC_EMAIL`                                                                                                                  | `plan-<env>`                                  | Secret   | The two notification addresses                                     |
| `TF_VAR_MONTHLY_BUDGET_AMOUNT`                                                                                                                                         | `plan-<env>`                                  | Secret   | The monthly budget                                                 |
| `TF_VAR_DATABASE_ADMINISTRATOR_PASSWORD`                                                                                                                               | `deploy-<env>` only                           | Secret   | The database administrator password (Q74)                          |

The five relay values are not in the committed variables files and have no
default. A missing value fails the plan. An empty list or map is written as
`[]` or `{}`; the DKIM records cannot stay `{}` once `workload_secrets_ready` is
on.
`smtp_port` stays committed.

`github_app_enabled` is committed too, and is in no GitHub variable: the plan
job reads it from the environment's variables file and hands it to the release,
which updates the worker only when it is `true`. With it on, a missing id of the
App fails the plan.

### Scope of a dispatch

A manual run takes a `scope` (`049` D2). Every scope keeps the same GitHub
environments, reviewers and `master`-only rule.

| Scope            | Jobs that run                        | When to use it                                                                                             |
| ---------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `full` (default) | `images`, `plan`, `apply`, `release` | Every normal deployment, and the first one with workloads                                                  |
| `infrastructure` | `plan`, `apply`                      | The first apply of an environment, before its registry exists. It fails its plan once the workloads are on |
| `images`         | `images`                             | The first push to the new registry, before the pull request that turns on `workload_secrets_ready`         |

### GitHub settings checklist of the deployment workflow

`.github/workflows/deploy.yml` (`046` tasks 9.1 to 9.5, ADR-0031) is only as
strong as these settings, which are human-owned and applied by the human, not
by code (D9; N4). The workflow's text tests (`deploy-workflow.test.ts`) cover
only the file. Each item is a first-deployment gate for `049`, after the
second human is named (Q49).

| Item                | Setting                                                                                                                                                                                                                                                                                                                                                      | Where                                     | Decision                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- | -------------------------------------- |
| 1                   | The environments `plan-sandbox`, `plan-production`, `deploy-sandbox`, `deploy-production`, `release-sandbox` and `release-production` exist, each with the **second human** as required reviewer and "prevent self-review" on                                                                                                                                | GitHub, environment settings              | Q12, Q42                               |
| 2                   | Deployment branches of every `deploy-*` and `release-*` environment, and of `plan-production`, limited to `master`. `plan-sandbox` also accepts pull requests, because a pull request touching `infra/**` plans the sandbox (Q109); production's state is never decrypted for an unmerged branch, since a branch can rewrite the workflow's own guard (Q118) | GitHub, environment settings              | Q12, Q109, Q118                        |
| 3                   | Administrator bypass **off** on all six environments ("Allow administrators to bypass configured protection rules" unchecked), as for `identity-maintenance`                                                                                                                                                                                                 | GitHub, environment settings              | Q12, Q42                               |
| 4                   | Each identity's federated credential subject bound to its own environment only: `repo:<owner>/<repository>:environment:plan-<env>`, `...:deploy-<env>` and `...:release-<env>`, one identity per environment, see [Pipeline identities and their federated credentials](#pipeline-identities-and-their-federated-credentials)                                | Azure, federated identity                 | Q46                                    |
| 5                   | Every environment-scoped variable and secret of [Variables and secrets of the deployment workflow](#variables-and-secrets-of-the-deployment-workflow), on the environments and in the channel that table names                                                                                                                                               | GitHub, environment variables and secrets | D9 (b8), Q74, Q76, Q116; `049` D3, Q17 |
| 6                   | The repository variable `TAYZU_DEPLOY_ENABLED` set to `true` last, once items 1 to 5 hold. Until then every job that reaches Azure is skipped                                                                                                                                                                                                                | GitHub, repository variables              | Q29, Q49                               |
| Plan artifact       | The encrypted plan file is a workflow artifact kept one day (the allowed range is 1 to 7). The apply job downloads it and applies exactly that file; no step prints `tofu show -json`                                                                                                                                                                        | `deploy.yml`                              | Q46, Q109; N5                          |
| One revision        | Each app and job is updated once per release with `--yaml`, both images by `@sha256:` digest, so the application and its sidecar never run from different commits                                                                                                                                                                                            | `deploy.yml`                              | Q109                                   |
| CODEOWNERS coverage | `.github/workflows/**`, `/scripts/**`, `/infra/**`, `/config/**`, `/Dockerfile` and `/.dockerignore` covered by `CODEOWNERS`, with the second human added as code owner (task 1.5)                                                                                                                                                                           | GitHub, `.github/CODEOWNERS`              | Q49                                    |

### The apply identity's role-assignment condition

The apply identity's Role Based Access Control Administrator assignment
carries a condition (D5; Q46, as amended by Q75, Q79, Q80 and Q91). It may
create or delete a role assignment only when all of these hold:

- the role is one this root assigns (see [Azure role assignments](#azure-role-assignments));
- the principal type is `ServicePrincipal`, or `Group` only for the operator
  group (`operator_group_object_id`) and only its roles of D17: Reader and
  Storage Account Key Operator Service Role (Q80, `050` Q25);
- the principal is never the plan identity or the apply identity (their
  object ids are excluded);
- the release identity receives only `AcrPush` on the registry,
  `Tayzu Release` and `Tayzu Migration Starter` (Q75, Q91);
- the maintenance identity receives only `Tayzu Maintenance Job Starter`
  (Q75);
- the role is named by its fixed id (Q93), so the bootstrap lists the ids of
  the four custom roles, `Tayzu Maintenance Job Starter`, `Tayzu Release`,
  `Tayzu Migration Starter` and `Tayzu Orphan Marker Reader` (D19), next to
  the built-in roles (`050` Q25 removed the ACS sender role); see
  [Azure role assignments](#azure-role-assignments) for how to compute them;
- the tenant's Azure Container Instance service principal
  (`container_instance_principal_object_id`) receives only its three
  assignments of D17: Network Contributor on the VNET and on the network
  profile, and Contributor on the relay (Q79).

So the apply identity can never grant a role to itself or to the plan
identity, nor to a group other than the operator group. The operator group's
PIM eligibility, including the right to set the Key Vault values out of band,
is outside both the IaC and this bootstrap list; `049` sets and reviews it
(C6).

## Key material and the state

The state holds as little key material as the providers allow (D2, Q41), and
it is encrypted with its environment's key. Its readers are the plan and apply
identities only. `049` decrypts one state and inspects it for key material.
The `infra-secrets-check` of CI (`scripts/ci/infra-secrets-check.ts`) refuses
the `azurerm` resources and data sources that would store ACS (kept as a
guard since `050`, Q18), Application
Insights, storage account or relay keys in the state, and any `azapi`
`response_export_values` that would. The Log Analytics workspace and the
Application Insights component belong to the `monitoring` module, which group
8 of `046` fills, so their rows below follow design D2 and D10.

| Item (N22)                                                                           | Class  | Owner    | Where it lives                                                                                                                                                                                  | In the state or the plan                                                                                                                                                                                  | Rotation                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------ | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| State-encryption key, one RSA key per environment (no passphrase)                    | Secret | Platform | The bootstrap key vault. It never leaves it: OpenTofu calls Key Vault Encrypt and Decrypt.                                                                                                      | No. The state holds only data encrypted under it.                                                                                                                                                         | No procedure is defined in `046`. The vault's purge protection, lock and key backup keep it from being lost.                                                                                                                                                                                                               |
| PostgreSQL administrator password (`tayzu_admin`)                                    | Secret | Platform | A secret of the `deploy-<env>` GitHub environment, generated by the operator in Cloud Shell with `openssl rand` and set with `gh secret set`, never pasted (Q74).                               | No. `administrator_password_wo` is write-only, so OpenTofu stores it as null, and the ephemeral, sensitive root variable is null at plan time, so the plan and the plan identity never see it (Q41, Q74). | A new value in the GitHub secret, then a reviewed change that bumps `administrator_password_wo_version`, applied from an approved plan (Q74). The design's fallback, a reset out of band under `ignore_changes`, is not needed: the pinned provider has the write-only argument (task 1.2).                                |
| Azure Communication Services access keys and connection strings                      | Secret | Platform | Nowhere since `050`: no ACS resource is declared. The row stays as a guard (`050` Q18) against a key-bearing ACS resource coming back.                                                          | No. `infra-secrets-check` refuses the `azurerm` ACS resources and data sources that would store them.                                                                                                     | None: no ACS resource exists.                                                                                                                                                                                                                                                                                              |
| Log Analytics workspace shared keys (primary and secondary)                          | Secret | Platform | On the workspace. Unused: local (shared-key) authentication is off, and the Container Apps environment sends its logs through a diagnostic setting (`azure-monitor`), not the shared key (D10). | **Yes**, a residual: `azurerm` 5.14.0 exports both keys even with local authentication off (see [Residuals](#residuals)).                                                                                 | None: they do not authenticate while local authentication is off.                                                                                                                                                                                                                                                          |
| `APPLICATIONINSIGHTS_CONNECTION_STRING`, the collector's ingestion connection string | Secret | Platform | The environment's Key Vault (`applicationinsights-connection-string`), read only by the collector's identity (D8, Q26).                                                                         | No. The Application Insights component is declared through `azapi` with no key-bearing `response_export_values`, and the value is set out of band in `049`.                                               | A new Key Vault version if the component is recreated (see [Secrets per workload in Azure](#secrets-per-workload-in-azure)). It holds only the instrumentation key and the ingestion endpoint: with local authentication off, ingestion is authorized by the collector identity's Monitoring Metrics Publisher role (Q65). |

The Cloud Shell storage account's keys and the relay's keys are kept out of
the state the same way (`azapi` with no `response_export_values`, Q81 and
Q82). The database role passwords are generated in the operator path at 128
bits or more and never pasted into a chat, ticket or terminal history (D4,
N22), and the server receives only their verifiers (`049` Q29).

### Residuals

- **Log Analytics shared keys in the state (Q41).** `azurerm` 5.14.0 exports
  `primary_shared_key` and `secondary_shared_key` even with local
  authentication off. With local authentication off they do not authenticate,
  the state is encrypted with a key per environment, and the decrypted-state
  inspection of `049` covers them.
- **Contributor plus identity assignment can run an image under a workload
  identity (Q46).** The apply identity holds Contributor on the resource group
  and may assign roles to service principals, so it could run any image under
  a workload identity and act with that identity's roles. It runs only on a
  plan file that the second human approved, and its condition never lets it
  grant a role to the plan or apply identities.
- **The apply identity could widen a custom role definition (Q92).** Its
  role-definition role lets it change the actions of
  `Tayzu Maintenance Job Starter`, `Tayzu Release`,
  `Tayzu Migration Starter` or `Tayzu Orphan Marker Reader`. Its condition
  still caps which roles it assigns and to whom. The definitions stay in the
  IaC, under drift detection and their policies (`TAYZU_ID_004`, `TAYZU_ID_005`, `TAYZU_ID_006`), and `049` checks the
  bootstrap role.

## Azure role assignments

Every Azure role assignment of an environment, from the bootstrap and from the
IaC. "Gate" is when the assignment exists: by hand in the bootstrap, on every
`apply` (Always), or only once the per-environment variable
`workload_secrets_ready` is true (N10), after `049` has set the secret values.
One more is set by hand after the
infrastructure apply, because the vault does not exist before it (`049` Q31).
With the gate on, the IaC creates 55 assignments: the 19 "Always" ones and 36
behind the gate. With `github_app_enabled` on too there are 6 more (`004` design
D11): three secret reads of the worker, two of the API and the release role at
the worker. `050` removed the three `Tayzu ACS Email Sender`
assignments and added the four reads of the relay credential.

| Principal                                                                                                              | Role                                                                                         | Scope                                                                                                                          | Gate                                                      | Module                                                                                                | Design                                                            |
| ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Plan identity                                                                                                          | Reader                                                                                       | The resource group `tayzu-<environment>`                                                                                       | Bootstrap                                                 | By hand                                                                                               | D5, Q69                                                           |
| Plan identity                                                                                                          | Storage Blob Data Reader                                                                     | Its environment's state container                                                                                              | Bootstrap                                                 | By hand                                                                                               | D2, N6                                                            |
| Plan identity                                                                                                          | Key Vault Crypto User, or a custom role with `keys/encrypt/action` and `keys/decrypt/action` | Its environment's state key in the bootstrap key vault                                                                         | Bootstrap                                                 | By hand                                                                                               | D2, Q30                                                           |
| Plan identity                                                                                                          | AcrPull                                                                                      | The resource group, so it covers the registry the IaC creates later                                                            | Bootstrap                                                 | By hand                                                                                               | Q116, Q117; `049` drops it if Reader alone reads the `master` tag |
| Apply identity                                                                                                         | Contributor                                                                                  | The resource group                                                                                                             | Bootstrap                                                 | By hand                                                                                               | D5                                                                |
| Apply identity                                                                                                         | Role Based Access Control Administrator, with the condition above                            | The resource group                                                                                                             | Bootstrap                                                 | By hand                                                                                               | D5; Q46, Q75, Q79, Q80, Q91                                       |
| Apply identity                                                                                                         | Custom role: `Microsoft.Authorization/roleDefinitions/read`, `/write`, `/delete`             | The resource group                                                                                                             | Bootstrap                                                 | By hand                                                                                               | Q92                                                               |
| Apply identity                                                                                                         | Write on blobs (the design names no role)                                                    | Its environment's state container                                                                                              | Bootstrap                                                 | By hand                                                                                               | D2, N6                                                            |
| Apply identity                                                                                                         | Key Vault Crypto User, or a custom role with `keys/encrypt/action` and `keys/decrypt/action` | Its environment's state key in the bootstrap key vault                                                                         | Bootstrap                                                 | By hand                                                                                               | D2, Q30                                                           |
| Apply identity                                                                                                         | The rights over the subscription-level resources (the design names no role)                  | The subscription                                                                                                               | Bootstrap                                                 | By hand                                                                                               | D16                                                               |
| Each of the eleven workload identities (`tayzu-<workload>-id`)                                                         | AcrPull                                                                                      | The registry `tayzu<environment>acr`                                                                                           | Always                                                    | `identities` (`acr_pull`)                                                                             | D5, Q39                                                           |
| Release identity (`release_identity_principal_id`)                                                                     | AcrPush                                                                                      | The registry                                                                                                                   | Always                                                    | `identities` (`acr_push`)                                                                             | D5; Q39, Q46, Q75, Q76                                            |
| A workload identity, once per identity and secret of `infra/workloads.json` (21, and 5 more with `github_app_enabled`) | Key Vault Secrets User                                                                       | One secret of `tayzu-<environment>-kv`                                                                                         | `workload_secrets_ready`                                  | `identities` (`secret_read`)                                                                          | D4, D5, D8; N10                                                   |
| The `otel-collector` identity                                                                                          | Monitoring Metrics Publisher                                                                 | The Application Insights component `tayzu-<environment>-appi`                                                                  | Always                                                    | `identities` (`collector_ingestion`)                                                                  | D5, Q65                                                           |
| Maintenance identity (`maintenance_identity_principal_id`)                                                             | `Tayzu Maintenance Job Starter`                                                              | Each of `tayzu-backfill-user-blueprint`, `tayzu-reconcile-users` and `tayzu-cancel-org-deletion` (3)                           | `workload_secrets_ready`                                  | `containers` (`maintenance_job_starter`)                                                              | D5, C4; Q75, Q76                                                  |
| Release identity                                                                                                       | `Tayzu Release`                                                                              | `tayzu-api`, `tayzu-otel-collector` and each of the eight jobs (10), and `tayzu-integrations-worker` with `github_app_enabled` | `workload_secrets_ready`                                  | `containers` (`release_api`, `release_otel_collector`, `release_integrations_worker`, `release_jobs`) | D5, D9; Q46, Q91                                                  |
| Release identity                                                                                                       | `Tayzu Migration Starter`                                                                    | `tayzu-migrate`                                                                                                                | `workload_secrets_ready`                                  | `containers` (`migration_starter`)                                                                    | D9, Q91                                                           |
| The `orphan-marker-check` identity                                                                                     | `Tayzu Orphan Marker Reader`                                                                 | The Log Analytics workspace `tayzu-<environment>-log`                                                                          | `workload_secrets_ready`                                  | `monitoring` (`orphan_marker_reader`)                                                                 | D19; Q93, Q96, Q101                                               |
| Operator group                                                                                                         | Reader                                                                                       | The Cloud Shell network profile                                                                                                | Always                                                    | `operator` (`operator_network_profile_reader`)                                                        | D17, Q80                                                          |
| Operator group                                                                                                         | Reader                                                                                       | The Cloud Shell relay `tayzu-<environment>-shell-relay`                                                                        | Always                                                    | `operator` (`operator_relay_reader`)                                                                  | D17, Q80                                                          |
| Operator group                                                                                                         | Storage Account Key Operator Service Role                                                    | The Cloud Shell storage account `tayzu<environment>shell`                                                                      | Always                                                    | `operator` (`operator_storage_key_operator`)                                                          | D17; Q78, Q80                                                     |
| Operator group                                                                                                         | Key Vault Secrets Officer                                                                    | The vault of its environment, `tayzu-<environment>-kv`                                                                         | After the infrastructure apply, eligible through PIM only | By hand                                                                                               | `049` Q31                                                         |
| Azure Container Instance service principal (`container_instance_principal_object_id`)                                  | Network Contributor                                                                          | The VNET                                                                                                                       | Always                                                    | `operator` (`container_instance_vnet_network_contributor`)                                            | D17, Q79                                                          |
| Azure Container Instance service principal                                                                             | Network Contributor                                                                          | The Cloud Shell network profile                                                                                                | Always                                                    | `operator` (`container_instance_network_profile_network_contributor`)                                 | D17, Q79                                                          |
| Azure Container Instance service principal                                                                             | Contributor                                                                                  | The Cloud Shell relay                                                                                                          | Always                                                    | `operator` (`container_instance_relay_contributor`)                                                   | D17, Q79                                                          |

The four custom role definitions of the IaC:

| Role                            | Actions (no data actions)                                                                                                                                               | Assignable at                                                                          | Gate                     | Module       |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------ | ------------ |
| `Tayzu Maintenance Job Starter` | `Microsoft.App/jobs/read`, `Microsoft.App/jobs/start/action`                                                                                                            | The three maintenance jobs                                                             | `workload_secrets_ready` | `containers` |
| `Tayzu Release`                 | `Microsoft.App/containerApps/read`, `Microsoft.App/containerApps/write`, `Microsoft.App/jobs/read`, `Microsoft.App/jobs/write`                                          | The two apps and the eight jobs, and the integrations worker with `github_app_enabled` | `workload_secrets_ready` | `containers` |
| `Tayzu Migration Starter`       | `Microsoft.App/jobs/read`, `Microsoft.App/jobs/start/action`, `Microsoft.App/jobs/executions/read`                                                                      | `tayzu-migrate`                                                                        | `workload_secrets_ready` | `containers` |
| `Tayzu Orphan Marker Reader`    | `Microsoft.OperationalInsights/workspaces/read`, `Microsoft.OperationalInsights/workspaces/query/read`, `Microsoft.OperationalInsights/workspaces/query/AppTraces/read` | The Log Analytics workspace                                                            | Always                   | `monitoring` |

Each custom role definition has a fixed id (Q93), so the bootstrap can name it
in the apply identity's condition before the first apply, and a recreated
definition keeps it. The id is
`uuidv5("url", "https://tayzu.dev/<environment>/role/<key>")`, with the keys
`maintenance-job-starter`, `release`, `migration-starter` and
`orphan-marker-reader` (D19), and `<environment>` as `sandbox` or
`production`. To compute one for the condition, run `tofu console` in
`infra/` and evaluate the same expression, for example
`uuidv5("url", "https://tayzu.dev/production/role/release")`.
`apps/api/src/infra-identities.test.ts` pins the derivation.

No workload identity holds Owner, Contributor, User Access Administrator or a
role-assignment role (policy `TAYZU_ID_003`), and no human holds a role in the
IaC except through the operator group. The operator group is also the
PostgreSQL server's only Entra administrator (Q72), a database role rather
than an Azure role assignment, held only while its PIM assignment is active.

## Change procedure

Rotation procedure, the same for every secret:

1. Create a new version of the secret in Key Vault. Never edit a value in the
   Container Apps configuration directly.
2. For a database role password, generate the new value in the operator path
   (at least 128 bits of randomness, never pasted into a chat, ticket or
   terminal history), first set its SCRAM-SHA-256 verifier on the server
   through the operator path, never the password in clear (`049` Q29), then
   update the Key Vault secret and the URL that embeds it
   (`DATABASE_URL`, `AUTH_DATABASE_URL`, `PURGE_DATABASE_URL`,
   `REVERSAL_DATABASE_URL`, `PURGE_WARNING_DATABASE_URL`,
   `RATE_LIMIT_PRUNE_DATABASE_URL`, `INTEGRATIONS_DATABASE_URL`,
   `WORKFLOWS_DATABASE_URL` or `MIGRATION_DATABASE_URL`). The commands
   are in [Rotating a database role password](#rotating-a-database-role-password).
   Which role runs the `ALTER ROLE` (`046` design D4 and Risks, N22):
   - A runtime role (`RUNTIME_DATABASE_ROLES`: `tayzu_app`, `tayzu_auth`,
     `tayzu_purge`, `tayzu_deletion_admin`, `tayzu_purge_warning`,
     `tayzu_rate_limit_prune`, `tayzu_integrations`, `tayzu_workflows`) is altered **as `tayzu_migrator`**. On
     PostgreSQL 16 and later a `CREATEROLE` role administers only the roles it
     created, and the server administrator is not a superuser, so
     `tayzu_migrator`, which created the runtime roles
     (`scripts/rehearsal/database-roles.sql`), is the only role that can set
     their passwords.
   - `tayzu_migrator` itself is altered by the server administrator that
     pre-created it, the PIM operator group (Q47, Q72), and its new password
     goes into `MIGRATION_DATABASE_URL`.
3. For `BETTER_AUTH_SECRETS` (`048` design D4), follow
   [Rotating the authentication secrets](#rotating-the-authentication-secrets)
   below instead of replacing the value.
4. For `VISMA_CONNECT_CLIENT_SECRET`, rotate it at Visma Connect first, then
   in Key Vault.
5. Restart the Container App revision so the new value is resolved. If the
   value is missing or malformed the revision fails to start (fail fast), and
   the previous revision keeps serving.
6. Revoke the old secret version once the new revision is healthy.

Never paste a secret into chat, an issue, a log or a commit.

### Rotating a database role password

The operator runs these commands with `bash` in the operator path, from the
repository root, in one session. The server receives a SCRAM-SHA-256 verifier
and never the password, because it can keep the text of a statement (`049`
Q29). No value reaches the terminal history, an argument or the screen; do not
turn on `set -x`.

Set the names. The Key Vault secret of each role is in
[Secrets per workload in Azure](#secrets-per-workload-in-azure):

```sh
role=tayzu_app
secret=database-url
server=<server>.postgres.database.azure.com
vault=<key vault name>
tls='sslmode=verify-full sslrootcert=system'
scram='^SCRAM-SHA-256[$][1-9][0-9]{3,6}:[A-Za-z0-9+/]{22}==[$][A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$'
```

Sign in as `tayzu_migrator`, with its password from Key Vault:

```sh
login=tayzu_migrator
url="$(az keyvault secret show --vault-name "$vault" --name migration-database-url --query value --output tsv)"
url="${url#*://*:}"
export PGPASSWORD="${url%%@*}"
```

To rotate `tayzu_migrator` itself (`migration-database-url`), the server
administrator signs in instead:

```sh
login=tayzu-operators
export PGPASSWORD="$(az account get-access-token --resource-type oss-rdbms --query accessToken --output tsv)"
```

Generate the password, set its verifier, and only then store the new
connection string:

```sh
export NEW_PASSWORD="$(openssl rand -hex 32)"
export NEW_VERIFIER="$(node scripts/rehearsal/scram-verifier.mjs NEW_PASSWORD)"
if [[ "$NEW_VERIFIER" =~ $scram ]] &&
  psql -X "host=$server port=5432 dbname=tayzu user=$login $tls" <<SQL; then
\set ON_ERROR_STOP on
\getenv verifier NEW_VERIFIER
ALTER ROLE $role PASSWORD :'verifier';
SQL
  printf 'postgres://%s:%s@%s:5432/tayzu?sslmode=verify-full' "$role" "$NEW_PASSWORD" "$server" |
    az keyvault secret set --vault-name "$vault" --name "$secret" \
      --file /dev/stdin --encoding utf-8 --output none
else
  echo 'The password was not changed: stop here.' >&2
fi
```

If only the last command fails, run it again in the same session: the server
already has the new password. If the server refuses the verifier, stop, and
never send the password in clear instead. Then prove the sign-in and remove
every variable:

```sh
PGPASSWORD="$NEW_PASSWORD" psql -X -w "host=$server port=5432 dbname=tayzu user=$role $tls" \
  -Atc 'select current_user'
unset PGPASSWORD NEW_PASSWORD NEW_VERIFIER url role secret server vault tls scram login
```

### Rotating the authentication secrets

`BETTER_AUTH_SECRETS` is a list, `<version>:<value>,...`, whose first entry is
the current one. Better Auth encrypts TOTP secrets, backup codes, OAuth tokens
and the `jwt` private key in an envelope that names the version it used, and
decrypts with whichever listed version the envelope names. Cookies are signed
with the current version only.

1. Generate a new value of at least 32 random characters
   (`openssl rand -base64 48`) and pick the next version number (greater than
   every version in the list).
2. Prepend it: `2:<new>,1:<old>`. Store the new list as a new Key Vault
   version and restart the revision (steps 1, 5 and 6 above).
3. **Every session is signed out.** Cookies signed with the old version no
   longer resolve, so schedule the rotation and announce it. Data encrypted
   under the old version stays readable, and new writes use the new one.
4. Keep the old entry for as long as any stored value may still be encrypted
   under it. Remove it only after every such value has been re-encrypted or
   has expired: a factor secret or backup code is re-encrypted when it is next
   rewritten (for example a re-enrolment or a spent backup code), not on its
   own.
5. `BETTER_AUTH_SECRET` (the old single value) is retired: the API and the
   bootstrap CLI refuse to start when it is set.

### Rotating the JWKS signing key

The `jwt` plugin signs the token-exchange JWTs with the newest key in
`auth.jwks` that has no `expires_at` in the past, and creates a new key pair
when none is live. It publishes every key whose `expires_at` is unset or less
than its grace period (30 days by default) in the past. Tayzu sets no
automatic rotation interval (Resolved decision Q9), so a rotation is manual:

1. Under just-in-time access, as the migration role, set
   `expires_at = now()` on the current row of `auth.jwks`. Change no other
   column and delete no row.
2. The next token the API signs creates a new key pair, encrypted under the
   current version of `BETTER_AUTH_SECRETS`.
3. The old public key stays in the published key set for the grace period, so
   tokens it signed keep verifying until they expire (they live one hour).
4. After the grace period the old row is no longer published. It can be
   deleted.
