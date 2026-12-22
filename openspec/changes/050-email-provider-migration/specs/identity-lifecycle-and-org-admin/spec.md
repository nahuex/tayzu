# Spec Delta: identity-lifecycle-and-org-admin

## ADDED Requirements

### Requirement: The email provider is reached through authenticated TLS submission

The platform's real email sender MUST submit each message to the configured relay over SMTP with
TLS: on port 587 the relay MUST offer STARTTLS and the sender MUST complete the upgrade before it
authenticates or sends any envelope or message data, and on port 465 the connection MUST be TLS from
its first byte; no other port and no plaintext session is allowed. TLS MUST be version 1.2 or newer,
and the relay's certificate MUST chain to a trusted root and match the configured host name. The
sender MUST authenticate with the username and password its host supplies from the environment and
MUST NOT send them before TLS is established. The relay host, port, username, password and sender
address are configuration, so changing the relay vendor MUST need no code change. Where the real
sender is selected, startup MUST fail unless the host is a DNS host name (no scheme, port, path or
IP literal), the port is 587 or 465, the username and password are set and contain no line break,
and the sender address is a single plain address, each failure naming only the variable. In every
environment, startup MUST fail when a retired variable of the previous provider
(`ACS_CONNECTION_STRING` or `ACS_ENDPOINT`) is set, naming only the variable, and the provider value
`acs` MUST be refused. Every send MUST be bounded in time. A failure MUST surface as one fixed error
that states only whether a later retry can succeed; the relay's reply text, the recipient, the host
and the credential MUST NOT appear in any error, response or telemetry signal. The sender MUST
receive its configuration from its host, so that its tests run against a local test relay with no
external network access.

#### Scenario: A relay that does not offer STARTTLS is refused

- **GIVEN** the real sender is configured for port 587
- **WHEN** the relay does not advertise STARTTLS
- **THEN** the send fails, and the relay receives no authentication command, no envelope and no message data

#### Scenario: An unverifiable relay is refused before authentication

- **WHEN** the relay presents a certificate from an untrusted issuer, a certificate for another host name, or offers only a TLS version older than 1.2
- **THEN** the send fails as not retryable before any credential or message data is sent

#### Scenario: The credential and the message travel only inside TLS

- **WHEN** an invitation email is sent to a relay that offers STARTTLS on port 587, and to one that uses implicit TLS on port 465
- **THEN** each relay receives the authentication only after TLS is established, an envelope with exactly one recipient, and the fixed template with no CC, BCC, attachment, Reply-To or tracking header

#### Scenario: Startup validates the relay configuration

- **WHEN** the platform or an email-sending job starts with the real provider and a missing host, a host with a scheme or an IP literal, a port other than 587 or 465, a username or password with a line break, or a sender address that is not a single plain address
- **THEN** startup fails, naming only the offending variable and never its value

#### Scenario: The retired provider is refused

- **WHEN** the platform or a job starts with `EMAIL_PROVIDER=acs`, or with `ACS_CONNECTION_STRING` or `ACS_ENDPOINT` set, whatever the provider and the environment
- **THEN** startup fails, naming only the variable

#### Scenario: A failure is classified and never echoed

- **WHEN** the relay answers with a temporary rejection whose text contains the recipient address, with a permanent rejection, with an authentication failure, or closes the connection
- **THEN** the send fails with the fixed error, retryable for the temporary rejection and the closed connection and not retryable for the permanent rejection and the authentication failure, and neither the reply text nor the address appears in the error, the response or any exported signal

#### Scenario: A send is bounded in time

- **WHEN** the relay accepts the connection and never sends its greeting, or stops answering during the exchange
- **THEN** the send fails as retryable within the configured deadline and the connection is closed

## REMOVED Requirements

### Requirement: The email provider is reached through a managed identity

**Reason**: Microsoft lists Azure Communication Services Email as retired (roadmap decision D16).
The human chose a provider-neutral SMTP submission relay instead (`050` Q1), which authenticates
with a relay credential rather than a cloud identity token, so `048` Q13's rule that no stored email
credential exists no longer holds.

**Migration**: Use the requirement "The email provider is reached through authenticated TLS
submission". Set `EMAIL_PROVIDER=smtp` with `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`,
`SMTP_PASSWORD` and `EMAIL_SENDER_ADDRESS`, the two credential values as Key Vault references; unset
`ACS_ENDPOINT`, which now fails startup like `ACS_CONNECTION_STRING`.
