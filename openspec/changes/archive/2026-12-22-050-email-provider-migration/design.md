# Design: 050-email-provider-migration

## Context

- **Why and what**: see `proposal.md`. Roadmap decision D16 (`openspec/project.md:532-538`) created
  this change and left the provider open; the human chose it on 2026-12-21 (Q1, SMTP submission,
  provider-neutral) and moved the change before `049` (Q2). Roadmap rows:
  `openspec/project.md:417-418`; execution order paragraph `:420`.
- **Fixed rules that shape the approach.** Root `CLAUDE.md`: secrets come only from the environment
  (Key Vault references in Azure), no tenant free text in telemetry or errors, TLS verification,
  dependencies only when the design names them, Agentic TDD with the test-writer/implementer split.
  ADR-0027: nothing is applied from an agent session. `046` D2: every invariant-bearing IaC argument
  is a literal or a plain variable, so the static checks see it.
- **References** (project.md §22; no `050` row exists, so the project-wide row
  `docs/references/platform-engineering/README.md:71` applies). `SOV` L218 (report statement): a
  platform that depends on one proprietary service is not sovereign wherever it runs; L630-L636
  (report statement): global services are used "as a pure commodity", managed through abstract IaC,
  so that a provider can be abandoned "with minimal refactoring"; L983-L989 (report statement):
  identify the SaaS-only parts of the stack, which "are single points of failure in an exit
  strategy". Inference for Tayzu: email delivery is a commodity reached through a standard protocol
  (SMTP submission, RFC 6409, with TLS per RFC 8314), and the vendor is configuration (Q1). The
  report's statistics are not cited.
- **Repository state** (`master` at `398b750`, the archive commit of `046`):
  - The port: `packages/auth/src/identity/email/sender.ts:17-30` (`EmailTemplate`, `EmailSender`,
    one recipient, `validateRecipient` at `:41-46`). Fakes: `createRecordingEmailSender`
    (`sender.ts:58-67`), `non-sending-sender.ts`, the allowlist wrapper `email-allowlist.ts`, which
    imports `EmailProviderError` from the ACS adapter (`:8`, thrown at `:53`).
  - The ACS adapter: `azure-communication-email.ts` (`EmailProviderError` at `:55-61`, config parser
    `parseAzureEmailConfig` at `:93-100`, tracking off and no Reply-To at `:165-170`, every failure
    replaced by the fixed error at `:171-179`), tested by `azure-communication-email.test.ts` and
    `azure-email-sender.test.ts`; exported from `packages/auth/src/index.ts:16-30`; dependency
    `@azure/communication-email` `1.1.0` (`packages/auth/package.json:18`).
  - The host: `apps/api/src/config.ts:32-43` (`emailProvider: 'acs' | 'none'`, `acsEndpoint`,
    `azureClientId`, `emailSenderAddress`, allowlist, disabled tenants), the settings type at
    `:371-377`, the retired-string refusal from `:380` and `loadEmail` at `:420-449` (refuses `ACS_CONNECTION_STRING` in every environment, unset provider fails closed
    outside test, a real provider under test needs the allowlist); `apps/api/src/email-sender.ts`
    (selects recording, `none` or `acs`, builds a `ManagedIdentityCredential`, wraps the allowlist).
  - Scripts that send mail: `purge-warning-job.ts:250-263` (managed identity through
    `createEmailSender` and `AZURE_CLIENT_ID`; it never imports `@azure/identity`),
    `recover-admin-mfa.ts:91-104` (`AzureCliCredential` under PIM), the manual `acs-email-smoke.ts`;
    their variables in `apps/api/scripts/script-config.ts:65-101` (`SCRIPT_VARIABLES`), `:104-127`
    (optional), `:131-143` (`ACS_REQUIRED`, `ACS_PROVIDER_REQUIRED`), `:176-189` (the retired string). The purge
    job sends nothing (`PURGE_DATABASE_URL` only). `@azure/identity` (`apps/api/package.json:30`)
    stays: `orphan-marker-check-job.ts:13` uses it.
  - Callers treat any send failure as one outcome: `apps/api/src/identity/recovery-mailer.ts:84,
    193, 240` (`provider_failure`), the invitation and notice paths, the warning job. None retries.
  - Telemetry: no email span exists; the identity contract declares `tayzu.identity.recovery_emails`
    (`packages/auth/src/telemetry/identity-contract.ts:160-162`), the `tayzu.identity.email.template`
    and `tayzu.identity.email.outcome` attributes (`:57`, `:502`, `:564`) and the events
    `catalog.security.email_recipient_blocked`, `email_tenant_blocked`, `recovery_email_suppressed`
    (`:301-360`). The G9 alerts (`infra/alerts/g9-recovery-email-*.kql`) read those names and no ACS
    name, so they stay.
  - IaC: `infra/modules/email/main.tf` (ACS, email service, domain, sender through `azapi`; the
    `Tayzu ACS Email Sender` role and its assignments to the API, the warning job and the operator
    group; SPF with `include:spf.protection.outlook.com -all`, two ACS DKIM CNAMEs, DMARC
    `p=reject`); `infra/main.tf:64-80` (locals, `acs_endpoint`, `email_sender_address`), `:97-100`,
    `:302-321`; `infra/modules/containers/main.tf:333-338` and `variables.tf:73-83`;
    `infra/workloads.json` (API `EMAIL_PROVIDER=acs` and `ACS_ENDPOINT`, warning job the same with an
    empty allowlist); policies `TAYZU_ACS_001` to `003` and the global-Communication exception of
    `TAYZU_NET_006` (`046` Q89); `scripts/ci/workloads-check.ts:41-43` (`AZURE_CLIENT_ID` is a
    platform variable), `:362` (retired variables), `:364-368` (`EMAIL_PROVIDER: 'acs'`);
    `scripts/ci/infra-secrets-check.ts:69-84` (ACS key-bearing rules).
  - Network: the `container-apps` and `cloud-shell` subnets carry no NSG and no route table
    (`infra/modules/network/main.tf:22-33`, `:60-70`); the two NSGs (`:78-174`) hold inbound rules
    only. Outbound TCP 587 and 465 from the environment is therefore not blocked today; Azure blocks
    outbound port 25 from most subscription types, which this design never uses.
  - Tests that pin ACS (task 1.1 confirms the list): `packages/auth` (the two ACS test files,
    `email-allowlist.test.ts`, `email-sender.test.ts`); `apps/api/src/` `config.test.ts`,
    `script-config.test.ts`, `email-sender.test.ts`, `scripts-smoke.test.ts`,
    `recover-admin-mfa.int.test.ts`, `recover-admin-mfa-evidence.int.test.ts`,
    `dockerfile.test.ts`, `system-diagram.test.ts`, `release-checklist.test.ts`; the IaC tests
    `infra-email.test.ts`, `infra-workloads.test.ts`, `infra-secrets.test.ts`,
    `infra-identities.test.ts`, `infra-network.test.ts`;
    `apps/web/src/build-check/check-bundle.test.ts` (secret-name lists). Touched only if the `Config`
    or manifest change breaks them (task 1.1 found no ACS string in them): `mount-gate.int.test.ts`,
    `password-reset-wiring.int.test.ts`, `production-cookies.int.test.ts`,
    `otel-smoke-check.int.test.ts`, `bootstrap-wiring.int.test.ts`, `identity-wiring.int.test.ts`,
    `e2e-script.test.ts`, `dast-script.test.ts`, `image-smoke-script.test.ts`,
    `purge-warning-job.int.test.ts`, `infra-environments.test.ts`, `infra-alerts.test.ts`,
    `infra-monitoring.test.ts`. CI, DAST, e2e and the image
    smoke test run with `EMAIL_PROVIDER=none` (`scripts/ci/dast.sh:206`, `e2e.sh:268`,
    `image-smoke.sh:452`) and stay so.
  - Docs that name ACS: `docs/security/secrets.md` (inventory `:28-33`, "Communication Services
    access" `:151-175`, operator CLI `:299-318`, warning job `:425-444`), `attack-surfaces.md`,
    `crypto-inventory.md`, `data-retention.md` (`:318`, `:445`, `:468-480`), `dependencies.md`,
    `docs/architecture/system-diagram.md` and its PNG export, `docs/release/rehearsal-runbook.md:30,
    63-67` (`G-EMAIL-*`).
- **Nothing is deployed.** `049` has not applied anything, so no ACS resource exists in Azure and no
  data migrates.

## Goals / Non-Goals

**Goals:**

- The same `EmailSender` port, templates, caps, kill switches, tenant gate and allowlist, sent
  through any SMTP submission relay chosen by configuration, with TLS that cannot be downgraded and a
  credential that never leaves Key Vault, the process environment and the TLS session.
- Every invariant that can be checked without a relay account is a red-green test against an
  in-process test relay or the IaC; every vendor-side fact is a `049` gate with evidence.
- No trace of ACS in code, IaC, dependencies or docs except the retired-variable refusals and the
  history in archived designs and ADRs.

**Non-Goals:**

- Choosing the vendor (OQ1) or setting any credential or DNS value (`049`).
- Bounce and complaint processing, inbound mail, a sending queue or retries (a ticket if `049`'s
  measurements ask for one); vendor HTTP APIs and their SDKs.
- Any change to the templates, the caps, the allowlist semantics or the tenant gate.
- The FQDN egress allowlist (ticket, now naming the relay host and port).
- Any Cerbos policy change or database migration: nothing stops at Checkpoint 3.

## Decisions

### D1. The SMTP adapter behind the existing port (Q1, Q3, Q6, Q19, Q20)

- New module `packages/auth/src/identity/email/smtp-email-sender.ts` exporting
  `createSmtpEmailSender(options)` and `parseSmtpEmailConfig(env)`. It renders through the same
  render functions the ACS adapter uses (one `switch` over `EmailTemplate`, moved unchanged), calls
  `validateRecipient` before any connection, and submits with `nodemailer`'s SMTP transport.
- **One connection per message** (Q6): a transport is created per send and closed in `finally`. The
  volume is a few messages per minute at most (the caps of `043` and `044`), so a pool would only add
  idle-connection handling and a long-lived authenticated session.
- **Message shape** (unchanged contract): `from` and the envelope sender are `EMAIL_SENDER_ADDRESS`;
  the envelope has exactly one recipient; `subject`, `text` and `html` come from the renderer; no
  `cc`, `bcc`, `replyTo`, `attachments`, custom `headers`, `list` or `priority`. `xMailer: false`,
  `disableFileAccess: true` and `disableUrlAccess: true` (`nodemailer` options that stop a message
  field from reading a local file or URL), `logger: false` and `debug: false` (the SMTP transcript,
  which holds the AUTH exchange, is never logged). The EHLO name is the sender address's domain, so
  the container host name is never disclosed (Q19). Engagement tracking is a vendor account setting
  with SMTP; the code adds no tracking header, and the setting is a `049` gate.
- `EmailProviderError` moves to `sender.ts` (the port module, Q20), gains a read-only `retryable`
  flag (D5) and keeps its fixed message and no cause; `email-allowlist.ts` imports it from there and
  throws it with `retryable: false`.
- The ACS adapter, its two test files and its exports (`createAzureCommunicationEmailSender`,
  `parseAzureEmailConfig`, `AcsCredential`) are removed; `@tayzu/auth` exports
  `createSmtpEmailSender`, `parseSmtpEmailConfig`, `EmailProviderError` and the option types.
- _Alternatives_: a hand-written SMTP client over `node:tls` (no dependency, but STARTTLS, AUTH,
  dot-stuffing and MIME are where such clients fail); a vendor HTTP API and SDK (better delivery
  data, but it binds the code to one vendor, against Q1 and `SOV` L630-L636).

### D2. Dependencies (Q4)

- `nodemailer` **`10.6.3`** (published 2026-12-02, MIT-0, no dependencies, ships its own types, no
  install script) as an exact runtime dependency of `@tayzu/auth`. `smtp-server` **`3.21.9`**
  (published 2026-12-02, MIT-0, depends on `nodemailer` `10.6.3` and `punycode.js` `2.3.1`, ships
  its own types) as an exact development dependency of `@tayzu/auth`, for the test relay (D10).
  Both are at least 14 days old on 2026-12-21 (`npm view ... time`, checked that day). `10.6.3` is
  chosen over the newest qualifying `10.6.4` so that one `nodemailer` copy serves both packages; task
  1.2 re-checks the advisories on the day of the pin and moves both to the newest qualifying pair if
  an advisory affects `10.6.3`. No `@types/*` package is needed. `allowBuilds` is unchanged.
- `@azure/communication-email` is removed from `@tayzu/auth`; `@azure/identity` stays in
  `apps/api` for the orphan-marker check job only. `docs/security/dependencies.md` records the
  license, the steward and the exit path of each (the exit path of `nodemailer` is any SMTP client,
  since the protocol is standard).

### D3. Configuration and fail-closed startup (Q5, Q10, Q11)

| Variable | Class | Rule |
| --- | --- | --- |
| `EMAIL_PROVIDER` | Sensitive | `smtp` or `none`; unset fails closed outside test (unchanged); `acs` fails with a fixed message |
| `SMTP_HOST` | Sensitive | Required for `smtp`: a DNS host name of at most 253 characters, letters, digits, hyphens and dots, at least one dot; no scheme, port, path, user info or IP literal (the certificate is checked against this name) |
| `SMTP_PORT` | Setting | Required for `smtp`: exactly `587` (STARTTLS required) or `465` (implicit TLS); any other value fails (Q5) |
| `SMTP_USERNAME` | Secret | Required for `smtp`: non-blank, at most 512 bytes, no CR, LF or NUL; a Key Vault reference in Azure |
| `SMTP_PASSWORD` | Secret | Required for `smtp`: the same rules; a Key Vault reference in Azure |
| `EMAIL_SENDER_ADDRESS` | Sensitive | Required for `smtp`: a single plain address (`validateRecipient`'s rule) |
| `EMAIL_RECIPIENT_DOMAIN_ALLOWLIST` | Sensitive | Unchanged (D8 for the sandbox) |
| `ACS_CONNECTION_STRING`, `ACS_ENDPOINT` | Retired | Set and non-blank fails startup of the API and of every script, whatever the provider (Q11) |

- Every error names only the variable, never a value, and is raised before any network or database
  work. `apps/api/src/config.ts` validates and keeps `smtpHost`, `smtpPort`, `smtpUsername`,
  `smtpPassword`; `azureClientId` and `acsEndpoint` leave `Config` (the API no longer reads
  `AZURE_CLIENT_ID`; it stays a platform variable set on every workload, `workloads-check.ts:43`).
  `apps/api/src/email-sender.ts` maps the config through `parseSmtpEmailConfig` (a second,
  independent check) into `createSmtpEmailSender`; the options type has no credential object any
  more.
- `apps/api/scripts/script-config.ts`: `ACS_ENDPOINT` and `AZURE_CLIENT_ID` leave the declarations
  of `recover-admin-mfa` and `purge-warning-job`; `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`,
  `SMTP_PASSWORD` join them, optional unless `EMAIL_PROVIDER=smtp` (the `ACS_PROVIDER_REQUIRED` map
  becomes `SMTP_PROVIDER_REQUIRED`); `refuseAcsConnectionString` becomes a refusal of both retired
  names. `recover-admin-mfa.ts` drops `@azure/identity`; `purge-warning-job.ts` stops passing
  `AZURE_CLIENT_ID`.
- `apps/api/scripts/acs-email-smoke.ts` is replaced by `smtp-email-smoke.ts`: the same contract
  (sends the fixed admin-accepted notice to `SMOKE_RECIPIENT`, never in CI), reads the `SMTP_*`
  variables and `EMAIL_SENDER_ADDRESS`, and prints only `ok` or `failed: <failure class>` (D5's
  closed classes, never provider text).

### D4. TLS posture (Q5)

- Port 587: `secure: false`, `requireTLS: true`, `ignoreTLS: false`, `opportunisticTLS: false`; the
  transport refuses a relay that does not advertise STARTTLS and sends no `AUTH`, `MAIL` or `DATA`
  before the upgrade. Port 465: `secure: true` (TLS from the first byte). RFC 8314 §3.3 prefers
  implicit TLS for submission; with `requireTLS` STARTTLS cannot be stripped either, so both are
  allowed and the vendor's documented port decides.
- `tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true, servername: SMTP_HOST }`; no maximum, so
  TLS 1.3 is used when offered. The trust store is Node's bundled roots; no configuration variable
  adds a CA. The adapter factory accepts a `trustedCertificates` option used only by tests (D10);
  `apps/api` never passes it, which a test of `email-sender.ts` asserts.
- SMTP AUTH uses the mechanism the relay offers (`PLAIN` or `LOGIN`), only inside TLS. Recorded in
  `docs/security/crypto-inventory.md`.

### D5. Timeouts, failure classes and no leak (Q7, Q8)

- Constants, not configuration (Q7): connection 5 s, greeting 5 s, socket inactivity 15 s, DNS 5 s,
  and an overall deadline of 20 s per send enforced by a timer that closes the transport. The worst
  case adds 20 s to the request that sends (today the ACS poller had no deadline at all).
- Every failure becomes `EmailProviderError` with one of seven closed classes (Q8), derived from the
  `nodemailer` error's `code` and `responseCode` only, never from its message:

  | Class | Source | `retryable` |
  | --- | --- | --- |
  | `timeout` | the deadline, `ETIMEDOUT` | true |
  | `connection` | `ECONNECTION`, `ESOCKET` without a TLS `originalCode`, `EDNS` | true |
  | `transient_rejection` | a 4xx reply outside AUTH | true |
  | `tls` | `ETLS`, no STARTTLS offered, a certificate or protocol-version error | false |
  | `authentication` | `EAUTH`, `ENOAUTH` | false |
  | `permanent_rejection` | a 5xx reply outside AUTH, `EENVELOPE` | false |
  | `other` | anything else | false |

  Task 1.2 read the pinned `nodemailer` 10.6.3 source (`dist/esm/smtp-connection/index.js`,
  `dist/esm/errors.js`); the tests of D10 pin these codes against the test relay:
  - **STARTTLS missing** (`requireTLS`, the relay does not advertise it): `nodemailer` still sends
    `STARTTLS`, and the refusal raises `ETLS` ("Error upgrading connection with STARTTLS").
  - **Certificate or TLS-version error during the STARTTLS upgrade**: `ETLS` ("Error initiating TLS
    - ..."). The original Node TLS code is not kept.
  - **The same errors on implicit TLS (465)**: they reach the socket error handler, which raises
    `ESOCKET` with the Node TLS code in `originalCode` (for example
    `UNABLE_TO_VERIFY_LEAF_SIGNATURE` or `ERR_TLS_CERT_ALTNAME_INVALID`). The adapter therefore
    classifies an `ESOCKET` with a TLS `originalCode` as `tls`.
  - **Authentication failure**: `EAUTH`, also for missing credentials ("Missing credentials").
  - **Timeouts** (connection, greeting, socket): `ETIMEDOUT`.
  - **Connection failures**: a refused connection is `ESOCKET` with `originalCode` `ECONNREFUSED`;
    a DNS failure is `EDNS`; an unexpected close is `ECONNECTION`.
- The adapter never retries: a timeout after `DATA` may already have delivered, and the callers'
  current handling stays (one `provider_failure` outcome; the warning job retries on its next daily
  run). `retryable` feeds the new counter (Observability contract) and is available to a later
  change.
- No leak: the fixed message, no `cause`, the class as the only detail; the relay's reply text, the
  host, the recipient and the credential reach no error, response, span, metric or log. The
  existing scenario "The email provider's failure never leaks" is re-pinned against the test relay
  with a reply text that contains the recipient.

### D6. Sending identities, credential storage and rotation (Q10, Q17)

- Senders: the API (invitations, notices, reset mail, org-deletion notice), the pre-purge warning
  job, the operator CLI `recover:admin-mfa`, and the manual smoke script. No other workload declares
  an `SMTP_*` variable (the manifest test asserts it).
- In Azure, `SMTP_USERNAME` and `SMTP_PASSWORD` are versionless Key Vault references to the secrets
  `smtp-username` and `smtp-password`, declared in `infra/workloads.json` only by `tayzu-api` and
  `tayzu-purge-warning`; the identities module already derives one secret-scoped `Key Vault Secrets
  User` assignment per declared pair (`infra/modules/identities/main.tf:26-38`), so no IaC role code
  changes. Both values are Secret class: the username identifies the vendor account, and rotating the
  pair together keeps them consistent (Q10). The IaC creates no secret value; `049` sets them through
  the operator path.
- One credential per environment, send-only, restricted at the vendor to the environment's sender
  domain, with no account-administration right (a `049` gate). The operator CLI and the smoke script
  read both values with a Key Vault read under the PIM role, held in the run's process environment
  only, exactly as `AUTH_DATABASE_URL` today (`docs/security/secrets.md:311-317`, Q17); no Azure
  credential is involved any more.
- Rotation (documented in `secrets.md`, "Email relay credential"): every 12 months, on a vendor
  incident or on suspicion. Create a second credential at the vendor, write new versions of both
  secrets, restart the API revision (the jobs read the new version at their next start), confirm a
  sent message and the absence of `authentication` failures, then revoke the old credential.
  Exposure response: revoke at the vendor first, then rotate; the invitation kill switch stops the
  app's mail meanwhile.

### D7. Sending domain authentication (Q12, Q13; OQ2)

- The sending domain stays `mail.<public host name>` with the single sender `no-reply` (`046`
  N25; `infra/main.tf:76-80`), in the environment's Azure DNS zone. The `email` module keeps only the
  records: one TXT record set at the label with the vendor's optional ownership values and the SPF
  record `v=spf1 include:<var.email_spf_include> -all` (the `-all` a literal); the DKIM records from
  `var.email_dkim_records` (a map from selector to `{ type = "CNAME" | "TXT", value }`, created as
  `<selector>._domainkey.mail`); DMARC `v=DMARC1; p=reject` as a literal (Q13, the value the IaC
  already sets; the spec now requires `reject`).
- The vendor values are per-environment variables with empty defaults, set in `049`. A
  `terraform_data` precondition in the module fails the plan when `workload_secrets_ready` is on and
  the SPF include or every DKIM record is missing (fail closed, as the containers module does for a
  missing placeholder).
- Policy `TAYZU_ACS_003` becomes `TAYZU_MAIL_001`: the DMARC record's policy is `reject`, the SPF
  value ends in `-all`, and the DKIM records sit under `_domainkey` of the label. `TAYZU_ACS_001`
  (the role) and `TAYZU_ACS_002` (the ACS resource) and their fixtures are deleted; the global
  exception of `TAYZU_NET_006` (`046` Q89) and its self-test fixtures go with them.

### D8. Egress, sandbox and the recipient allowlist (Q14, Q15)

- Egress (Q14): no network module change. A static test pins that no NSG rule denies outbound TCP
  587 or 465 and that the `container-apps` and `cloud-shell` subnets have no route table, so a later
  egress change must update the test deliberately. The 046 ticket "FQDN egress allowlist" now names
  the relay host and port instead of ACS. `SMTP_PORT` can never be 25 (D3).
- Sandbox (Q15): `infra/workloads.json` sets `EMAIL_RECIPIENT_DOMAIN_ALLOWLIST` to the placeholder
  `${email_recipient_domain_allowlist}` for the API and the warning job (replacing the warning job's
  literal empty value); the root variable `email_recipient_domain_allowlist` is set per environment;
  a precondition of the containers module fails the plan when the sandbox's workloads are enabled
  with an empty list. Production sets its value explicitly (empty until the human decides
  otherwise). The relay host and port are the root variables `smtp_host` (no default) and
  `smtp_port` (validation `587` or `465`), passed as the placeholders `${smtp_host}` and
  `${smtp_port}`; while `smtp_host` is null an email workload fails its precondition, as
  `acs_endpoint` did.
- Local development, CI, DAST and e2e keep `EMAIL_PROVIDER=none` or the recording fake; no relay
  account is ever needed outside `049`.

### D9. IaC and checks that change

- `infra/modules/email/`: rewritten to the DNS records of D7 (its `variables.tf` loses the ACS and
  role inputs and gains the vendor values). `infra/main.tf`: the ACS locals and the
  `communication_service_name`, `email_service_name`, `acs_endpoint` values go, `email_sender_address`
  stays; the `module "email"` call passes the DNS values. `infra/variables.tf` and both
  `infra/environments/*.tfvars.json`: `smtp_host`, `smtp_port`, `email_recipient_domain_allowlist`,
  `email_spf_include`, `email_dkim_records`, `email_domain_verification_values`.
  `infra/modules/containers/`: `acs_endpoint` replaced by the SMTP and allowlist values.
  `infra/modules/identities/outputs.tf`: the description drops the ACS role.
- The apply identity's role-assignment condition (Q25), written by hand at bootstrap
  (`docs/security/secrets.md:759-782`, pinned by `apps/api/src/infra-identities.test.ts:4482-4488`):
  `Tayzu ACS Email Sender` leaves it, so it names four custom roles, and the operator group may be
  granted only Reader and Storage Account Key Operator Service Role. The Q55 residual
  (`secrets.md:831-836`) is removed with the role. No bootstrap has run, so nothing changes in Azure.
- `infra/workloads.json`: the API and the warning job set `EMAIL_PROVIDER=smtp`, `SMTP_HOST`,
  `SMTP_PORT`, the allowlist placeholder and the two Key Vault references; `ACS_ENDPOINT` leaves.
  `scripts/ci/workloads-check.ts`: `EMAIL_PROVIDER: 'smtp'`, `ACS_ENDPOINT` added to the retired
  list, and `SMTP_HOST`/`SMTP_PORT` as placeholder variables of the email workloads.
- `scripts/ci/infra-secrets-check.ts` keeps its ACS key-bearing rules as a guard (Q18); its tests
  add the `SMTP_PASSWORD` and `SMTP_USERNAME` Secret rows.
- Alerts: two rules from the new counter (Observability contract) in `infra/alerts/alerts.json`,
  `infra/alerts/email-provider-authentication.kql` and `email-provider-failures.kql`, with their
  entries in `apps/api/src/__fixtures__/alert-gates.ts`.
- Tests: `infra-email.test.ts` (rewritten), `infra-workloads.test.ts`, `infra-secrets.test.ts`,
  `infra-identities.test.ts` (assertions over the real root that name the ACS role or its
  assignments go; self-test fixtures that use an ACS-like role as a negative example stay),
  `infra-network.test.ts` (Q89 exception out, egress test in), `infra-environments.test.ts`,
  `infra-alerts.test.ts`. `infra-operator.test.ts`, `TAYZU_ID_006`, `TAYZU_MON_002`,
  `TAYZU_OPS_002` and the self-test fixtures `apps/api/src/__fixtures__/checkov-id-004`,
  `checkov-id-005` and `checkov-ops-003` mention ACS only in comments or self-test fixtures and are
  left as they are (Q26). The comments at `infra/modules/monitoring/main.tf:87` and
  `infra/__fixtures__/checkov/TAYZU_ID_006.yaml:25` are reworded in task 4.6.

### D10. Testing strategy (Q16)

- **Unit, fake transport**: `createSmtpEmailSender` takes an injected transport factory; tests
  assert the transport options of D4 and D5 for both ports, the message shape of D1, the recipient
  validation before any factory call, the class mapping of D5 from synthetic `code`/`responseCode`
  errors, and that nothing reaches the console.
- **Unit, local test relay**: `smtp-server` on `127.0.0.1` with an ephemeral port, in the
  `@tayzu/auth (unit)` project (no database, no external network). Certificates come from a Vitest
  global setup that runs `openssl` into a temporary directory (a test CA, a leaf for `localhost`, a
  leaf for another name, and a second untrusted CA), deleted at teardown and failing with an explicit
  message when `openssl` is missing. No private key is committed, so `.gitleaks.toml` is unchanged.
  The tests pin: STARTTLS missing refused with no AUTH and no data received; untrusted issuer, wrong
  host name and a TLS 1.1-only relay refused as `tls`; implicit TLS on a 465-style listener; AUTH
  only after TLS; exactly one envelope recipient and no CC, BCC, Reply-To, attachment or tracking
  header in the received raw message; 4xx, 5xx and AUTH failures classified; a silent relay timing
  out within the deadline; a reply text with the recipient appearing nowhere.
- **Host**: `config.test.ts`, `script-config.test.ts`, `email-sender.test.ts` and the integration
  tests that build the app keep their shape with `smtp` instead of `acs`; the int tests use the
  recording fake or `none`, as today.
- **IaC**: manifest and Checkov policy tests as in `046` D15.

### D11. Docs, ADR and the gates handed to `049`

- ADR-0032 "SMTP submission for outbound email": the provider decision (Q1), the TLS posture, the
  credential model replacing `048` D13's managed identity, the exit path, and the rejected
  alternatives (another cloud email API, a vendor HTTP SDK, a self-run MTA).
- `docs/security/secrets.md`: inventory rows, the "Communication Services access" section replaced by
  "Email relay credential" (D6), the operator CLI and warning job sections, the per-workload table,
  the apply identity's role-assignment condition with four custom roles and the operator group
  limited to Reader and Storage Account Key Operator Service Role, and the Q55 residual removed (Q25);
  `attack-surfaces.md` (the outbound submission path and the credential-abuse scenario, including
  that the relay cannot restrict by source IP and the credential is the only control on sending as
  the domain, Q26);
  `crypto-inventory.md` (D4); `data-retention.md` (the vendor's message and log retention, recorded
  in `049`); `dependencies.md` (D2); `docs/architecture/system-diagram.md` (the ACS node becomes
  "Email relay (SMTP submission, TLS)", with arrows from the API, the warning job and the operator
  path; the ACS role arrow and its protocol label removed and the operator path's SMTP-over-TLS
  arrow added, Q26) and its PNG export `docs/architecture/system-diagram-external.png`, changed the
  same way; `docs/release/rehearsal-runbook.md` and
  `docs/release/first-release-checklist.md` ("Gates handed to `049`").

## Observability contract

Names follow `001`'s rules. Every existing span, metric and log name is kept. One new metric:

### Spans

None new. The send runs inside the span of the request or job that sends; `nodemailer` has no
OpenTelemetry instrumentation, and no span carries a relay attribute.

### Metrics

| Instrument | Type, unit | Attributes | Purpose |
| --- | --- | --- | --- |
| `tayzu.identity.email.provider_failures` | Counter, `{failure}` | `tayzu.identity.email.template`, `tayzu.identity.email.failure_class` (`timeout`\|`connection`\|`transient_rejection`\|`tls`\|`authentication`\|`permanent_rejection`\|`other`) | One per failed send of the SMTP adapter, for the alerts below |

Declared in `packages/auth/src/telemetry/identity-contract.ts` with the closed values of the new
attribute, and in `packages/auth/src/__fixtures__/identity-contract-expected.ts`. Emitted only by the
SMTP adapter (not by the allowlist refusal, which keeps `catalog.security.email_recipient_blocked`,
nor by the fakes). **Forbidden**: the relay host, port, reply code or text, the recipient, the
sender, the username and any tenant id. The collector samples and drops no metric (`046` D8).

### Log events

None new. `catalog.security.recovery_email_suppressed` (`provider_failure`) and
`tayzu.identity.email.outcome` (`failed`) keep their meaning for every provider failure.

### Alert rules

| Signal | Condition | Sev |
| --- | --- | --- |
| `tayzu.identity.email.provider_failures` with class `authentication` or `tls` | any in 15 min (a revoked or expired credential, or a relay certificate problem, stops all mail) | 1 |
| `tayzu.identity.email.provider_failures`, any other class | volume above a per-environment threshold in 15 min (orchestrator default 5, tuned in `049`) | 2 |

## Security considerations (SSA SEC01-SEC16 mapping)

| Section | Applies | Posture in `050` | Left to `049` |
| --- | --- | --- | --- |
| SEC01 Diagram | Yes | The ACS node and its HTTPS arrows replaced by the relay and its SMTP-over-TLS arrows; the role arrow removed (D11) | Marked current after apply |
| SEC02 Attack surfaces | Yes | No new listener; one outbound dependency (the relay); credential abuse (sending as the domain) recorded with its mitigations (D6) | Vendor rate limits recorded |
| SEC03 Access control | Yes | No policy change; the relay credential readable only by the two email workloads' identities (secret-scoped); the ACS custom role and its operator-group assignment removed | — |
| SEC04 Password storage | N/A | Unchanged | — |
| SEC05 Cryptography | Yes | TLS 1.2 or newer, certificate and host-name verification, no plaintext session, AUTH only inside TLS (D4); `crypto-inventory.md` | The relay's real chain observed by the smoke |
| SEC06 Misuse | Yes | Caps, kill switches, tenant gate and allowlist unchanged; bounded sends (D5); sandbox allowlist enforced at enable time (D8) | Vendor-side send limits |
| SEC07 Dependencies | Yes | `nodemailer` and `smtp-server` pinned exactly under the 14-day rule, no install scripts; `@azure/communication-email` removed (D2) | — |
| SEC08 File upload | N/A | No upload; `disableFileAccess` and `disableUrlAccess` set (D1) | — |
| SEC09 Secrets in code | Yes | No credential in code, IaC, manifests or tests; test certificates generated at test time, no committed key (D10) | — |
| SEC10 Secret management | Yes | Key Vault references, one credential per environment, rotation and exposure procedure (D6) | Values set; rotation rehearsed once |
| SEC11 Phishing | Yes | SPF `-all`, DKIM, DMARC `reject` as code, one sender, fixed templates, no tracking header (D7) | Vendor tracking off; records verified; aligned pass observed |
| SEC12 Testing | Yes | Local test relay with TLS negative tests; IaC policy and manifest tests (D10) | Smoke from the operator path and from the sandbox API |
| SEC13 Secure deployment | Yes | No pipeline change | — |
| SEC14 Infra permissions | Yes | The `CommunicationServices/Write` residual of `046` disappears with the role | — |
| SEC15 Network and host | Yes | Outbound 587 or 465 only, never 25; no NSG blocks it, pinned by a test (D8) | Egress allowlist stays a ticket |
| SEC16 Logging | Yes | Provider-failure counter by class and two alerts; no provider text anywhere (D5) | The authentication alert fired once |

The full SSA in Mode B (training attestation and the previous year's improvement items) is `049`'s,
for the deployed state; `050` runs the Mode A pre-assessment at the start and again at the end
(Q21).

## Gates handed to `049`

They replace `G-EMAIL-ACS-ONBOARDING`, `G-EMAIL-SENDER-ROLE` and `G-EMAIL-ACS-SMOKE` in the rehearsal
runbook and the release checklist; the other `G-EMAIL-*` gates keep their ids with new wording.

| Gate | Evidence |
| --- | --- |
| `G-EMAIL-RELAY-VENDOR` (first of the email gates) | The vendor chosen (OQ1) and accepted: EU processing and storage, a data-processing agreement through Visma, submission on 587 with STARTTLS or on 465, TLS 1.2 or newer with a publicly trusted certificate for the host, send-only credentials restricted to the sender domain, one per environment, custom-domain SPF and DKIM, open and click tracking off for the account |
| `G-EMAIL-SMTP-CREDENTIAL` | `smtp-username` and `smtp-password` set in each environment's vault through the operator path; a decrypted plan shows neither; one rotation rehearsed in the sandbox (D6) |
| `G-EMAIL-SMTP-SMOKE` | `smtp-email-smoke.ts` prints `ok` from the operator path; one invitation from the sandbox API reaches an allowlisted mailbox; a send through the sandbox API with a revoked sandbox credential raises the authentication alert (the smoke script and the operator CLI export no metrics) |
| `G-EMAIL-SPF-DKIM-DMARC` | The vendor's values in each environment's variables; a received message shows SPF, DKIM and DMARC pass, aligned with the sender domain |
| `G-EMAIL-TRACKING-OFF` | The account's tracking off; the received link is not rewritten |
| `G-EMAIL-DATA-LOCATION-RETENTION` | The vendor's location and retention of message content and delivery logs recorded in `docs/security/data-retention.md` |

## Risks / Trade-offs

- [A stored credential replaces an identity token (`048` Q13 reversed)] → Key Vault only, read by two
  identities, one per environment, send-only and domain-restricted at the vendor, rotated and
  alerted on (D6, Observability contract). Most relays cannot restrict by source IP because the
  environment's egress addresses are not static; recorded in `attack-surfaces.md`.
- [Tracking and data residency become vendor settings] → Not checkable in CI; `049` gates with
  evidence, and the vendor acceptance checklist (OQ1).
- [A timeout after `DATA` may still deliver] → The adapter never retries, so at most the caller's own
  retry (a resend, the next warning run) duplicates a fixed message.
- [`openssl` needed by the test relay's setup] → Present on the CI runners, the cloud sandbox and
  macOS; the setup fails with an explicit message otherwise, never skips.
- [A 20 s worst case on a request that sends] → Bounded where today it is not; the caps keep the
  number of such requests small.
- [`nodemailer` is a single-maintainer project] → Small, dependency-free, MIT-0; the exit path is any
  SMTP client behind the same port (`dependencies.md`).
- [SPF and DKIM values unknown until the vendor is chosen] → Variables with empty defaults and a plan
  precondition once the workloads are enabled (D7).

## Migration Plan

Nothing is deployed, so there is no live cut-over: the PR replaces the adapter, the configuration,
the IaC and the docs together. `049`'s first apply creates no ACS resource. Rollback before `049` is a
revert of the PR. After `049`, a vendor change is new values for `smtp_host`, `smtp_port`, the two
secrets and the DNS variables, with no code change.

## Tickets (not built in this change)

| Ticket | Item |
| --- | --- |
| FQDN egress allowlist (`046`) | Now lists the relay host and port instead of ACS |
| Registry and ACS diagnostic logs (`046`) | The ACS half is obsolete; the registry half stays |
| Bounce and complaint handling | Suppress hard-bounced addresses if `049`'s measurements show a need |
| A send queue with retries | Only if `049` measures relay latency or transient failures that hurt requests |

## Resolved decisions

Per `openspec/project.md` §20. Q1 and Q2 were answered by the human in chat on 2026-12-21. Q3 to
Q21 are the orchestrator's choices, open to Checkpoint 1. A later answer becomes a row from Q22 on.

| # | Question | Decision |
| - | -------- | -------- |
| Q1 | Which email provider replaces ACS Email | A provider-neutral SMTP submission adapter: port 587 with STARTTLS required (or implicit TLS on 465, justified in D4), TLS 1.2 or newer with certificate verification, SMTP AUTH with a credential from Key Vault through the environment; the relay vendor is configuration (host, port, username, sender address), not code; new dependency `nodemailer` (D1 to D4). Answered by the human in chat on 2026-12-21, recommended option. |
| Q2 | Must `050` land before `049` | Yes: the first release never depends on ACS Email onboarding, so `050` also replaces `046`'s ACS infrastructure, its docs and its `049` gates (D7 to D11). Answered by the human in chat on 2026-12-21, recommended option. |
| Q3 | SMTP client | `nodemailer`'s SMTP transport, not a hand-written client or a vendor SDK (D1). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q4 | Versions | `nodemailer` `10.6.3` and `smtp-server` `3.21.9` (development), exact, both published 2026-12-02; aligned so one `nodemailer` copy exists; re-checked in task 1.2 (D2). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q5 | Ports | `587` (STARTTLS required) and `465` (implicit TLS) only, the mode derived from the port; never 25 (D3, D4). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q6 | Connection model | One connection per message, no pool (D1). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q7 | Timeouts | Constants: connection 5 s, greeting 5 s, socket 15 s, DNS 5 s, overall 20 s (D5). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q8 | Failure handling | Seven closed classes with a `retryable` flag; no retry in the adapter; callers unchanged (D5). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q9 | Telemetry | One counter by class and two alerts; no new span or log event (Observability contract). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q10 | Credential storage | Username and password both Secret-class Key Vault secrets (`smtp-username`, `smtp-password`), one pair per environment, read only by the API and the warning job (D6). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q11 | Retired configuration | `ACS_ENDPOINT` joins `ACS_CONNECTION_STRING` as a retired variable that fails startup when set; `EMAIL_PROVIDER=acs` refused (D3). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q12 | DNS records | Stay as code in the `email` module, vendor values as per-environment variables with a precondition once enabled (D7; subject to OQ2). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q13 | DMARC policy | `p=reject` as a literal, required by the spec and `TAYZU_MAIL_001` (D7). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q14 | Egress | No network change; a static test pins that 587 and 465 are not blocked; the egress ticket updated (D8). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q15 | Sandbox sending | Real sends only to a per-environment recipient-domain allowlist, required non-empty for the sandbox when its workloads are enabled; the domains supplied by the human in `049` (D8). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q16 | Tests without a relay account | A fake transport plus `smtp-server` on loopback, with certificates generated by `openssl` at test time; no committed key (D10). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q17 | Operator path | The CLI and the smoke script read the credential from Key Vault under PIM, like `AUTH_DATABASE_URL`; no Azure credential (D6). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q18 | ACS rules of the secrets check | Kept as a guard against a key-bearing ACS resource coming back (D9). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q19 | Message hardening | EHLO name from the sender domain; `logger`, `debug` and `xMailer` off; file and URL access disabled (D1). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q20 | Error type location | `EmailProviderError` moves to the port module `sender.ts` with a `retryable` flag (D1). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q21 | SSA depth | Mode A pre-assessment at the start and at the end; the full Mode B is `049`'s for the deployed state. **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-21.** |
| Q22 | Who chooses the relay vendor (OQ1) | The owner chooses, before `049`, from the email-delivery vendors Visma already has under contract with EU processing, accepted against the `G-EMAIL-RELAY-VENDOR` checklist; procurement and the data-processing agreement are already in place. Answered by the human in chat on 2026-12-21, recommended option. |
| Q23 | Sending domain and its DNS owner (OQ2) | The dedicated subdomain `mail.<public host name>` in Tayzu's own Azure DNS zone, its SPF, DKIM and DMARC records as code with the vendor's values as variables (D7), isolating Tayzu's sender reputation from Visma's corporate mail. Answered by the human in chat on 2026-12-21, recommended option. |
| Q24 | Amending `openspec/project.md` (OQ3) | A dated amendment of D16 (provider SMTP, Q1; before `049`, Q2), `049`'s row depending on `046` and `050`, and the execution order `... -> 046 -> 050 -> 049`, made by task 5.6, as `046` Q51 did. Answered by the human in chat on 2026-12-21, recommended option. |
| Q25 | The apply identity's role-assignment condition still allows `Tayzu ACS Email Sender` (SSA Mode A B1) | Remove it: the condition in `docs/security/secrets.md` names four custom roles, the operator group keeps only Reader and Storage Account Key Operator Service Role, and the Q55 residual is removed; amend D9 and D11 and tasks 4.2 (Verify: `apps/api/src/infra-identities.test.ts` asserts four custom roles and those operator-group roles) and 5.2 (rewrite the condition, drop the residual `secrets.md:831-836`). No bootstrap has run, so it costs nothing now. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q26 | Non-blocking findings N1 to N9 of the SSA Mode A pre-assessment (task 1.1) | Folded in: N1, the Context line ranges, D3's warning-job wording, D5's `connection` row and the list of tests that pin ACS corrected; N2, the remaining ACS references named in tasks 3.8, 3.9, 4.1, 4.4, 4.6 and 5.2 or in D9's "left as they are" list (`secrets.md:808` stays under Q18); N3, the recipient passed as `{ address }` with an explicit envelope and C0 control characters refused (task 2.4); N4, TLS 1.1-only, untrusted-issuer and wrong-host relay modes (tasks 1.3, 2.6); N5, alert retention equal to the security-log retention (task 4.8); N6, both SMTP names in `check-bundle.test.ts` (tasks 3.8, 5.2); N7, no source-IP restriction recorded (task 5.3); N8, no action, the links are unchanged and `G-EMAIL-TRACKING-OFF` covers link rewriting; N9, the diagram's arrows and PNG export (D11, task 5.4). **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q27 | Task order found at task 3.4 | `apps/api/src/infra-workloads.test.ts` cross-checks `infra/workloads.json` against `loadConfig` and the script declarations, so once tasks 3.1 to 3.4 switch the host to SMTP the ACS manifest fails it. Task 4.1 (the manifest and `workloads-check.ts`) moves ahead of task 3.5 and is committed with tasks 3.1 to 3.4, keeping every commit green. Tasks 3.5 and 3.6 join that commit too: keeping the typecheck green already switched both scripts' senders to SMTP, so their integration tests were rewritten in the same cycle and passed on first run. Also from task 3.3: `config.ts` keeps its own D3 checks (the second, independent check) because the test expects one `parseSmtpEmailConfig` call per sender build; `@tayzu/auth` exports `createSmtpEmailSender`, `parseSmtpEmailConfig`, `EmailProviderError` and `validateRecipient` from task 3.1 on, ahead of task 3.9's ACS removal. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q28 | Task order found at task 4.2 | Removing the ACS role (4.2) and `acs_endpoint` (4.3) breaks the email-module and network tests that tasks 4.4 to 4.6 rewrite, so tasks 4.2 to 4.6 run as one red-green cycle and land in one commit, keeping every commit green. The email-role block of `infra-workloads.test.ts`, which no task named, is rewritten under 4.2's scenario "The email role is narrow". **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q29 | How task 4.5's test reaches the precondition | Task 4.5 names `tofu plan` "as `046`'s precondition tests do", but `046`'s precondition tests evaluate the HCL statically with `__fixtures__/hcl-eval.ts`, and the CI `test` job never fetches OpenTofu. The test evaluates the email module's preconditions statically, as `046` does, with a non-vacuity self-test; `tofu validate` and Checkov over the real root stay in `infra-check.sh` (task 4.9). Also: the custom Checkov policies live under `infra/__fixtures__/checkov/`, a path the TDD hook keeps from the implementer, so the test-writer wrote `TAYZU_MAIL_001` together with its self-tests. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q30 | The gate of the two email provider alerts | Neither the design nor the tasks name a gate for `email-provider-authentication` and `email-provider-failures`, so `alert-gates.ts` gains the gate `050-EMAIL` (29 rows). Both are scheduled queries over `AppMetrics` on `tayzu.identity.email.provider_failures`: severity 1 on any `authentication` or `tls` failure, severity 2 on the other classes above the per-environment `email_provider_failure_threshold` (default 5). Task 4.7 is a guard that already holds on the root. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q31 | The four non-blocking gaps of the SSA re-run (task 6.3) | G1: `secrets.md` said "five custom roles" in the apply identity's paragraph; now four. G2: the smoke script and the operator CLI import only the OTel API, so `G-EMAIL-SMTP-SMOKE`'s revoked-credential run goes through the sandbox API; the gate's wording in this design and in the runbook says so. G3: the smoke script sends without the recipient allowlist, recorded in `attack-surfaces.md` with its limits (operator path under PIM, one fixed template with no link, only `ok` or the class printed). G4: `PLAIN_ADDRESS` still accepts DEL (0x7F) and non-ASCII, and the EHLO name is the sender domain checked only by that rule; both are operator-set configuration or pass through `{ address }`, so there is no injection path. G4 is handed to `049` as a hardening ticket. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q32 | Move the PR to ready for review (task 6.5) | Approved by the human in chat on 2026-12-22 ("apruebo"), with the evidence of tasks 6.1 to 6.5 attached to the PR. Checkpoint 2 review follows. |
| Q33 | Checkpoint 2, merge and archive | Approved by the human in chat on 2026-12-22 ("ok mergea"): PR nahuex/tayzu#71 merged as 54ab0d8, which accepts Q25 to Q31 as listed in its description. The human then approved archiving this change and preparing `049` ("dale archiva y continua"). |

## Open Questions

None. OQ1 to OQ3 were answered by the human in chat on 2026-12-21 (Q22 to Q24).
