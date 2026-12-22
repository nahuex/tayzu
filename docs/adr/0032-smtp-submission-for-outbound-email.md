# ADR-0032: SMTP submission for outbound email

- **Status**: Accepted
- **Date**: 2026-12-22
- **Change**: [`050-email-provider-migration`](../../openspec/changes/archive/2026-12-22-050-email-provider-migration/design.md) (design D1 to D11; Resolved decisions Q1, Q2, Q3, Q5, Q10, Q17, Q22 and Q23; replaces `048` D13's managed identity for email)

## Context

Tayzu sends a small, fixed set of transactional messages: invitations, the
password-reset mail and its notices, the organization-deletion notice, the
pre-purge warning of `048` and the break-glass notice of `044`. Until `050`
they went to Azure Communication Services (ACS) Email over HTTPS, with an
Entra ID token of each sender's managed identity (`048` D13) or, for the
operator CLI, of the operator's `az login` session.

Microsoft lists ACS Email as retired: a migration is required before
2028-09-30, onboarding of retiring services has been limited since
2026-10-23, and the service gets security and critical fixes only (roadmap
decision D16, `046` Q57). `049` starts from a new subscription, so the first
release would have depended on an onboarding that Microsoft may refuse.

Email delivery is a commodity reached through a standard protocol. A platform
that binds its code to one proprietary email API has no cheap exit
(`docs/references/platform-engineering/README.md`, the project-wide row).

## Decision

On 2026-12-21 the human chose a provider-neutral SMTP submission adapter
(Q1) and asked for it to land before `049` (Q2).

### The adapter (D1 to D3)

`@tayzu/auth` submits each message with `nodemailer`'s SMTP transport
(Q3), behind the existing `EmailSender` port: one connection per message, one
recipient, the same fixed templates, and no CC, BCC, Reply-To, attachment or
tracking header. The relay is configuration, not code: `SMTP_HOST`,
`SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD` and `EMAIL_SENDER_ADDRESS`.
`EMAIL_PROVIDER` takes `smtp` or `none`. Startup fails closed on a missing or
invalid value, on port 25, and when a retired ACS variable is set.

### TLS posture (D4)

- Port 587 requires STARTTLS (`requireTLS`). The transport sends no `AUTH`,
  `MAIL` or `DATA` before the upgrade, and a relay that does not offer
  STARTTLS is refused. Port 465 uses implicit TLS. RFC 8314 prefers implicit
  TLS, but with `requireTLS` STARTTLS cannot be stripped either, so both are
  allowed and the vendor's documented port decides.
- TLS 1.2 or newer, with certificate and host-name verification against
  Node's bundled roots. No configuration variable adds a CA or turns
  verification off.
- SMTP AUTH (`PLAIN` or `LOGIN`, whichever the relay offers) runs only inside
  TLS.

### The credential (D6)

The relay credential replaces the managed-identity token of `048` D13: no
Azure credential sends mail any more.

- One credential per environment, send-only, restricted at the vendor to the
  environment's sender domain, with no account-administration right.
- `SMTP_USERNAME` and `SMTP_PASSWORD` are Key Vault references to the secrets
  `smtp-username` and `smtp-password`. Only `tayzu-api` and
  `tayzu-purge-warning` declare them, so only their identities get the
  secret-scoped read. The operator CLI and the smoke script read them under
  PIM, in the process environment only.
- Rotation every 12 months, on a vendor incident or on suspicion. On exposure,
  revoke the credential at the vendor first, then rotate
  (`docs/security/secrets.md`, "Email relay credential").

The relay cannot restrict submission by source address, so the credential is
the only control on who sends as Tayzu's domain.

### The sending domain (D7)

The sending domain stays `mail.<public host name>` in Tayzu's own Azure DNS
zone (Q23). Its SPF (`-all`), DKIM and DMARC (`p=reject`) records are code,
with the vendor's values as per-environment variables.

### The vendor (Q22)

The owner chooses the relay vendor before `049`, from the email-delivery
vendors Visma already has under contract with EU processing. The vendor is
accepted against the `G-EMAIL-RELAY-VENDOR` gate: EU processing and storage,
a data-processing agreement, submission on 587 or 465, TLS 1.2 or newer,
send-only credentials limited to the sender domain, and tracking off.

## Exit path

A vendor change needs no code change. The operator sets new values for
`smtp_host`, `smtp_port`, the two Key Vault secrets and the DNS variables
(SPF include and DKIM records), restarts the API revision, and repeats the
`G-EMAIL-SMTP-SMOKE` and `G-EMAIL-SPF-DKIM-DMARC` checks. Only the vendor
gates of `049` have to be repeated for the new vendor.

## Alternatives considered

- **Another cloud email API** (a different hyperscaler's email service):
  the same lock-in as ACS, with a vendor-specific identity and SDK in the
  code, and the same risk that the service is retired.
- **A vendor HTTP API and SDK**: better delivery data (bounces, events), but
  it binds the code to one vendor, against Q1 and the exit-by-design goal.
  Bounce handling stays a ticket until `049` measures a need.
- **A self-run MTA**: Tayzu would own IP reputation, outbound port 25, queue
  management and abuse handling, which is outside the product's scope and
  hurts deliverability.
- **A hand-written SMTP client over `node:tls`**: no dependency, but
  STARTTLS, AUTH, dot-stuffing and MIME are where such clients fail.

## Consequences

- New dependency `nodemailer` `10.6.3`, pinned exactly (D2).
  `@azure/communication-email` is removed.
- The ACS resource, its custom role `Tayzu ACS Email Sender`, its policies
  and its `049` gates are gone. The apply identity's role-assignment
  condition names four custom roles (Q25).
- The outbound submission path and credential abuse are recorded in
  `docs/security/attack-surfaces.md`, the TLS posture in
  `docs/security/crypto-inventory.md`, and the vendor's retention in
  `docs/security/data-retention.md` (recorded in `049`).
- A relay outage or a revoked credential shows as `provider_failure`
  outcomes and the counter `tayzu.identity.email.provider_failures`. Any
  `authentication` or `tls` failure raises a severity 1 alert. The adapter
  never retries.
