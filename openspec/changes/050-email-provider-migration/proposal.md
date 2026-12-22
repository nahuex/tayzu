# Proposal: 050-email-provider-migration

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-21 ("apruebo"). The provider (Q1) and the timing (Q2) were answered by the
human in chat on 2026-12-21, as were the vendor source (Q22), the sending domain (Q23) and the
`project.md` amendment (Q24); the orchestrator's choices Q3 to Q21 of `design.md` were accepted
at Checkpoint 1.

## Why

Microsoft lists Azure Communication Services (ACS) Email as retired: a migration is required before
2028-09-30, onboarding of retiring services has been limited since 2026-10-23, and the service gets
security and critical fixes only (roadmap decision D16, `openspec/project.md:532-538`; `046` Q57).
`049-sandbox-rehearsal-and-first-release` starts from a new subscription, so its first release would
depend on an onboarding Microsoft may refuse. On 2026-12-21 the human chose a provider-neutral SMTP
submission adapter (Q1) and asked for it to land before `049` (Q2), so the first release never
depends on ACS and a later change of email vendor is configuration, not code (exit-by-design).

## What Changes

- **SMTP submission adapter** in `@tayzu/auth`, behind the existing `EmailSender` port: one message
  per connection to a configured relay on port 587 with STARTTLS required, or 465 with implicit
  TLS, TLS 1.2 or newer with certificate and host-name verification, SMTP AUTH with a credential
  from Key Vault through the environment, bounded timeouts, and a closed failure classification
  (retryable or not) whose provider text never leaves the adapter. The same fixed templates, one
  recipient, no CC, BCC, attachment, Reply-To or tracking.
- **BREAKING (configuration)**: `EMAIL_PROVIDER` takes `smtp` or `none`; `acs` is refused. New
  variables `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`; `ACS_ENDPOINT` joins
  `ACS_CONNECTION_STRING` as a retired variable that fails startup when set. The relay host, port,
  credential and sender address are configuration, so a vendor change needs no code change.
- **Removal of ACS**: the ACS adapter, its tests and its smoke script (replaced by an SMTP smoke
  script), the `@azure/communication-email` dependency, the managed-identity and Azure CLI
  credentials of the email path (the API, the warning job and the `recover:admin-mfa` CLI).
- **Infrastructure as code**: the ACS resources, the `Tayzu ACS Email Sender` role and its
  assignments leave `infra/`; the `email` module keeps only the sending domain's DNS records (SPF,
  DKIM and DMARC), with the vendor's values as per-environment variables and DMARC `p=reject` as a
  literal; the API and the warning job read `smtp-username` and `smtp-password` from Key Vault
  through their own identities; a sandbox recipient-domain allowlist; the policies, the secrets
  check, the workload check and the infra tests follow; an alert on authentication and TLS failures
  of the relay.
- **Telemetry**: one new counter of provider failures by class (declared in `design.md`); every
  existing name is kept.
- **Docs**: ADR-0032 (SMTP submission for outbound email), `docs/security/secrets.md`,
  `attack-surfaces.md`, `crypto-inventory.md`, `data-retention.md`, `dependencies.md`, the system
  diagram, and the rehearsal runbook and release checklist gates that `049` runs (the ACS onboarding
  gate is replaced by the relay vendor's acceptance).

Out of scope: choosing the concrete relay vendor (configuration, from Visma-contracted vendors per Q22, set in `049`), the `apply` and
any Azure login (`049`), the FQDN egress allowlist (still a ticket), any change to the templates,
caps, kill switches or the allowlist semantics.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `identity-lifecycle-and-org-admin`: the requirement "The email provider is reached through a
  managed identity" is replaced by one that reaches the provider through authenticated, verified-TLS
  SMTP submission with a credential from the environment (reverses `048` Q13 by Q1).
- `platform-deployment`: the narrow ACS send role is replaced by Key Vault secrets readable only by
  the email-sending workloads; `ACS_ENDPOINT` becomes a retired variable; a new requirement covers
  the sending domain's authentication records and the relay's egress.

## Impact

- **Code**: `packages/auth/src/identity/email/` (new `smtp-email-sender.ts`, `EmailProviderError`
  moved to `sender.ts`, the ACS adapter and its two test files removed), `packages/auth/src/index.ts`,
  the identity telemetry contract and its expected fixture; `apps/api/src/config.ts`,
  `email-sender.ts`, `apps/api/scripts/` (`script-config.ts`, `purge-warning-job.ts`,
  `recover-admin-mfa.ts`, `acs-email-smoke.ts` replaced by `smtp-email-smoke.ts`) and their tests.
- **Infrastructure**: `infra/main.tf`, `infra/variables.tf`, `infra/environments/*`,
  `infra/modules/email`, `infra/modules/containers`, `infra/modules/identities` (output text),
  `infra/workloads.json`, `infra/alerts/`, `infra/__fixtures__/checkov/` (`TAYZU_ACS_001` to `003`
  and the `TAYZU_NET_006` exception), `scripts/ci/workloads-check.ts`, and the `apps/api/src/infra-*`
  tests named in `design.md` D9.
- **Database and policies**: no migration and no Cerbos policy change, so nothing stops at
  Checkpoint 3.
- **Dependencies**: `nodemailer` `10.6.3` (runtime, `@tayzu/auth`) and `smtp-server` `3.21.9`
  (development, `@tayzu/auth`), both exact pins at least 14 days old (D2); `@azure/communication-email`
  removed; `@azure/identity` stays for the orphan-marker check job.
- **Human steps**: the vendor choice and its acceptance, the credential values and the DNS values,
  all in `049`; the amendment of roadmap decision D16 and of `049`'s dependencies (Q24).
- **References**: `docs/references/platform-engineering/README.md:71` (project-wide row; no `050`
  row exists): `SOV` L218, L630-L636 and L983-L989 (exit-by-design, design Context).
