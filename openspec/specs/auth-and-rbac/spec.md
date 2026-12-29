# auth-and-rbac Specification

## Purpose
Authenticates every human and machine caller of Tayzu, and authorizes every
catalog operation through Cerbos so that role, team ownership, and dynamic
attributes — never the caller's actor type — decide what an operation is
allowed to do.

## Requirements

### Requirement: HTTP requests resolve to a catalog context or fail exactly like a missing context
Every HTTP-served catalog and auth-and-rbac procedure MUST accept exactly two
forms of caller credential: a Better Auth session cookie, or a machine access
token (`Authorization: Bearer`). A valid session cookie MUST resolve to
`{ tenantId: session.activeOrganizationId, actor: { type: 'user', id: user.id } }`.
A valid machine access token MUST resolve to
`{ tenantId, actor: { type: 'integration'|'agent', id } }` per the token's own
claims. A request with neither credential, a session with no active
organization, or an invalid or expired token MUST be rejected with the same
status and body as `CATALOG_CONTEXT_REQUIRED`. This resolution MUST run before
the catalog operation pipeline, and it MUST NOT read `tenantId` or `actor`
from the request body, path, or query string. It MUST also NOT read
`actor.onBehalfOf` from the request body, path, query string, or any header:
this capability does not accept a client-supplied attribution override, so a
request carrying such a value MUST have it ignored, not honored.

#### Scenario: Session cookie resolves a human context
- **GIVEN** a signed-in user with an active organization
- **WHEN** they call a catalog operation over HTTP
- **THEN** it runs with `actor.type` `user` and `tenantId` equal to their active organization

#### Scenario: Missing credential is rejected like a missing context
- **WHEN** a catalog operation is called over HTTP with no session cookie and no `Authorization` header
- **THEN** it fails exactly as `CATALOG_CONTEXT_REQUIRED`

#### Scenario: Session without an active organization is rejected
- **WHEN** a signed-in user with no active organization calls a catalog operation
- **THEN** it fails exactly as `CATALOG_CONTEXT_REQUIRED`

#### Scenario: Expired machine access token is rejected
- **WHEN** a catalog operation is called with an access token issued more than 1 hour ago
- **THEN** it fails exactly as `CATALOG_CONTEXT_REQUIRED`

#### Scenario: A client-supplied onBehalfOf value is ignored
- **GIVEN** a valid session cookie or machine access token
- **WHEN** the caller additionally supplies an `onBehalfOf` value in the request body, path, query string, or a header
- **THEN** the resolved context's `actor.onBehalfOf` is not set from that value, and the operation is attributed to the resolved actor alone

### Requirement: Only an allowlisted set of Better Auth routes is reachable over HTTP
`apps/api` mounts Better Auth's `/api/auth/*` catch-all handler behind a
Fastify route allowlist, deny by default. Every route the organization
plugin exposes for mutating organization membership (invite member, update
member role, remove member, set active organization, create organization,
delete organization) and every route the `apiKey` plugin exposes for
managing keys directly MUST NOT be reachable through this allowlist; a
request to any such route MUST receive the same `404` response as a request
to a path that does not exist. Every organization-membership or
machine-credential mutation this capability or a later change needs MUST
instead be exposed as a Cerbos-gated oRPC procedure that calls the
corresponding `auth.api.*` method in-process.

#### Scenario: A native organization-mutation route is not reachable
- **WHEN** a caller sends a request directly to Better Auth's native `inviteMember`, `updateMemberRole`, `removeMember`, or organization create/delete route
- **THEN** the response is `404`, identical to a request for a path that does not exist

#### Scenario: A native API-key management route is not reachable
- **WHEN** a caller sends a request directly to a Better Auth `apiKey` plugin route for creating, listing, or revoking a key
- **THEN** the response is `404`

#### Scenario: An unlisted Better Auth route fails the allowlist test
- **GIVEN** Better Auth's actual set of mounted `/api/auth/*` routes
- **WHEN** a route exists that the allowlist does not explicitly name
- **THEN** the allowlist test fails, rather than silently allowing or blocking it by default

### Requirement: Tenant-switch membership is independently re-verified
Setting a session's active organization MUST be rejected when the caller is
not a member of that organization. In addition to Better Auth's own
membership check on `setActiveOrganization`, `resolveContext()`'s
session-cookie branch MUST independently re-verify, via a membership-row
lookup, that `session.activeOrganizationId` names an organization the
session's user currently belongs to, using a cache no older than a few
seconds. A failed or unavailable re-verification MUST fail closed, with the
same status and body as `CATALOG_CONTEXT_REQUIRED`. Every rejected attempt to
set the active organization MUST be logged as a security event and counted,
carrying the caller's opaque user id and a fixed outcome, and never the
organization id the caller supplied.

#### Scenario: Setting an active organization you are not a member of is rejected
- **GIVEN** a signed-in user who is not a member of organization `t2`
- **WHEN** they attempt to set their active organization to `t2`
- **THEN** the request is rejected and their active organization is unchanged

#### Scenario: Context resolution independently rejects a stale non-membership
- **GIVEN** a session whose `activeOrganizationId` names an organization the user is no longer a member of
- **WHEN** a catalog operation is called with that session
- **THEN** it fails exactly as `CATALOG_CONTEXT_REQUIRED`

#### Scenario: A rejected tenant switch is logged without the supplied organization
- **GIVEN** a signed-in user who is not a member of organization `t2`
- **WHEN** they attempt to set their active organization to `t2`
- **THEN** `auth.security.active_organization_rejected` is logged with the user's opaque id and a fixed outcome, the session-event counter records the rejection, and `t2` appears in no exported signal

### Requirement: Session policy
A session MUST expire 7 days after its last use and MUST roll forward on use,
up to that 7-day cap. It MUST additionally expire after 12 hours of
inactivity, whichever limit is reached first. A password change MUST revoke
every other active session belonging to that user.

#### Scenario: Idle session expires after 12 hours
- **GIVEN** a session last used 13 hours ago, within its 7-day window
- **WHEN** it is used again
- **THEN** it fails exactly as `CATALOG_CONTEXT_REQUIRED`

#### Scenario: Active session rolls forward up to 7 days
- **GIVEN** a session used every day for 10 days
- **WHEN** it is used on day 10
- **THEN** it is still valid

#### Scenario: Password change revokes other sessions
- **GIVEN** a user signed in on two devices
- **WHEN** they change their password from the first device
- **THEN** the second device's session fails exactly as `CATALOG_CONTEXT_REQUIRED` on its next use

### Requirement: Visma Connect SSO sign-in
The system MUST let a human user sign in through Visma Connect (OIDC,
authorization code with PKCE) as an alternative to local email+password,
neither method excluding the other. A successful Visma Connect sign-in for a
`sub` already linked to a Tayzu user MUST resolve to that user's context. A
Visma Connect sign-in for a `sub` with no linked Tayzu user MUST be rejected
with `AUTH_SSO_REJECTED`, and MUST NOT create a new user account under any
circumstance. Every rejection of this flow — an unlinked account, a `state`
or `nonce` mismatch, or an invalid or unverifiable token — MUST return the
same status, error code, and body shape, regardless of cause.

#### Scenario: Sign-in with a linked Visma Connect account succeeds
- **GIVEN** a Tayzu user whose account is linked to a Visma Connect `sub`
- **WHEN** that person completes sign-in through Visma Connect
- **THEN** it resolves to `actor.type` `user` for the linked Tayzu user

#### Scenario: Sign-in with an unlinked Visma Connect account is rejected generically
- **GIVEN** a Visma Connect `sub` with no linked Tayzu user
- **WHEN** that person completes sign-in through Visma Connect
- **THEN** it fails with `AUTH_SSO_REJECTED`, and no user account is created

#### Scenario: A mismatched state value is rejected the same way as an unlinked account
- **GIVEN** a Visma Connect callback whose `state` does not match the value the sign-in was initiated with
- **WHEN** the callback is processed
- **THEN** it fails with the same `AUTH_SSO_REJECTED` status, error code, and body shape as an unlinked account

### Requirement: Account linking to Visma Connect is explicit and keyed on the Visma Connect UserID
Linking a Tayzu user to a Visma Connect account MUST happen only through one
of two explicit paths: a user, signed in locally, linking their own account;
or an org admin recording a user's Visma Connect UserID on that user's
account. Neither path, nor any sign-in flow, MUST link or match an account by
email. The link MUST be keyed on the Visma Connect account's immutable
UserID. Linking from an authenticated session MUST require step-up: a fresh MFA
verification when the caller has an enrolled MFA factor, otherwise a fresh
password re-entry. Unlinking MUST require the same step-up. An admin MUST be
able to unlink an account. Neither linking nor unlinking MUST be permitted to
leave a user with no sign-in method at all.

#### Scenario: A signed-in user links their own Visma Connect account
- **GIVEN** a user signed in locally with a fresh MFA verification
- **WHEN** they link their Visma Connect account
- **THEN** their account is linked, keyed on the Visma Connect UserID

#### Scenario: Linking without a fresh MFA verification is blocked for an MFA-enrolled user
- **GIVEN** a user signed in locally with an enrolled MFA factor but no fresh verification
- **WHEN** they attempt to link their Visma Connect account
- **THEN** it fails with `AUTH_STEP_UP_REQUIRED`

#### Scenario: Linking without a fresh password re-entry is blocked for a user without MFA
- **GIVEN** a user signed in locally with no enrolled MFA factor and no fresh password re-entry
- **WHEN** they attempt to link or unlink a Visma Connect account
- **THEN** it fails with `AUTH_STEP_UP_REQUIRED`

#### Scenario: An admin records a user's Visma Connect UserID
- **GIVEN** a caller with the `admin` role
- **WHEN** they record a Visma Connect UserID on another user's account
- **THEN** that account is linked, keyed on the Visma Connect UserID, and the action is audited

#### Scenario: Unlinking the only sign-in method is rejected
- **GIVEN** a user whose only sign-in method is their linked Visma Connect account, with no password set
- **WHEN** an admin attempts to unlink it
- **THEN** the request is rejected and the account remains linked

### Requirement: Display data from Visma Connect is refreshed just-in-time and never used as an identity key
On every successful Visma Connect sign-in, the linked user's display name and
email MUST be refreshed from Visma Connect's current profile data. This
refreshed email MUST be stored and used only as display data; it MUST NOT
become or replace the value used to resolve which account signed in, and it
MUST NOT be used for local email+password sign-in identity resolution.

#### Scenario: Display name and email are refreshed on sign-in
- **GIVEN** a linked user whose name at Visma Connect has changed since their last sign-in
- **WHEN** they sign in through Visma Connect again
- **THEN** their Tayzu display name reflects the new value

#### Scenario: A changed Visma Connect email does not alter local sign-in identity
- **GIVEN** a user with both a local password and a linked Visma Connect account
- **WHEN** their email at Visma Connect changes and they sign in through Visma Connect
- **THEN** their local email+password sign-in identity is unchanged

### Requirement: Back-channel logout from Visma Connect revokes the matching sessions
The system MUST expose a public endpoint that accepts a Visma Connect
back-channel logout token, validates it per the OIDC Back-Channel Logout
specification (signature, issuer, audience, expiry, event type, absence of a
`nonce` claim, and replay protection on the token's unique id), and revokes
every Tayzu session established through Visma Connect that matches the
token's session id or subject. A token that fails validation, or a replayed
token, MUST NOT revoke any session. This endpoint's response MUST NOT reveal
whether a matching session existed. The replay record MUST be enforced by a
database uniqueness constraint, not by a check followed by an insert, and the
replay record and the session revocation MUST commit together or not at all.
A token whose lifetime (`exp` minus `iat`) exceeds the platform's bound MUST be
rejected. The provider's discovery document and signing keys MUST be cached
for a bounded time; when they are neither cached nor retrievable, the token
MUST be rejected, never accepted.

#### Scenario: A valid logout token revokes the matching session
- **GIVEN** an active Tayzu session established through Visma Connect
- **WHEN** a valid back-channel logout token naming that session's Visma Connect session id is received
- **THEN** that session fails exactly as `CATALOG_CONTEXT_REQUIRED` on its next use

#### Scenario: A replayed logout token is rejected without revoking anything twice
- **GIVEN** a back-channel logout token already processed once
- **WHEN** the same token is received again
- **THEN** it is rejected as a replay and no further session state changes

#### Scenario: An invalid signature is rejected without revealing session existence
- **GIVEN** a logout token with an invalid signature
- **WHEN** it is received
- **THEN** it is rejected, and the response is identical in shape to a valid token naming a session that does not exist

#### Scenario: Concurrent deliveries of one token are processed once
- **GIVEN** a valid logout token
- **WHEN** it is delivered twice at the same time
- **THEN** exactly one delivery records it and revokes the matching sessions, and the other is a replay

#### Scenario: A failed revocation does not consume the token
- **GIVEN** a valid logout token whose session revocation fails after the replay record was written
- **WHEN** the same token is delivered again
- **THEN** the second delivery is not a replay and revokes the matching sessions

#### Scenario: A long-lived logout token is rejected
- **WHEN** a logout token whose `exp` is further from its `iat` than the platform's bound is received
- **THEN** it is rejected, its `jti` is not recorded and no session is revoked

#### Scenario: Unavailable signing keys fail closed
- **GIVEN** no cached discovery document or key set, and a provider that cannot be reached
- **WHEN** a logout token is received
- **THEN** it is rejected and no session is revoked

### Requirement: Multi-factor authentication
The system MUST let a human user enroll a TOTP factor and generate backup
codes. Once a factor is enrolled, sign-in MUST require a valid TOTP code or an
unused backup code in addition to the password. A user with no enrolled
factor MUST be able to sign in with password alone. A backup code MUST NOT be
usable more than once.

#### Scenario: Enrolled user must supply a TOTP code to sign in
- **GIVEN** a user has enrolled a TOTP factor
- **WHEN** they sign in with the correct password but no TOTP code
- **THEN** sign-in does not complete and a TOTP code is requested

#### Scenario: Backup code is single-use
- **GIVEN** a user has an unused backup code
- **WHEN** they sign in with it once, then attempt to sign in with it again
- **THEN** the first attempt succeeds and the second is rejected

#### Scenario: Unenrolled user signs in with password alone
- **GIVEN** a user with the organization role `member` and no enrolled MFA factor
- **WHEN** they sign in with the correct password
- **THEN** sign-in completes with no additional factor requested

#### Scenario: An unenrolled admin is limited to MFA enrollment
- **GIVEN** a user with the organization role `admin` or `owner` and no enrolled MFA factor
- **WHEN** they sign in with the correct password
- **THEN** the session may only reach MFA enrollment, and every other operation fails with `AUTH_STEP_UP_REQUIRED` until a factor is enrolled

### Requirement: Authentication responses resist account enumeration
Sign-in responses MUST NOT reveal whether an email address has an account. A
failed sign-in MUST return the same status, error code, and body shape
whether the account does not exist, the password is wrong, or the account is
disabled. There is no sign-up surface to protect (see "Public self sign-up is
not available"). The forgot-password and account-recovery surface is specified
by the `password-reset-and-account-recovery` capability, which carries its own
enumeration requirement for the reset request and the reset confirmation; this
requirement covers the sign-in surface.

#### Scenario: Sign-in failure looks the same for an unknown account and a wrong password
- **GIVEN** one email with no account and one email with an account and a known password
- **WHEN** sign-in is attempted for the first with any password, and for the second with the wrong password
- **THEN** both attempts fail with the same status, error code, and body shape

### Requirement: Public self sign-up is not available
Sign-up MUST be disabled under every circumstance, over HTTP and in-process
alike. A Tayzu user account MUST be created only by an organization admin
through a Cerbos-gated procedure, or by a one-time bootstrap script creating
an organization's first admin. Neither path MUST send the new user's
credential anywhere other than the creating admin's or operator's own
response/output; there is no invitation email in this capability (invitations
are `043-identity-lifecycle-and-org-admin`'s).

#### Scenario: Self sign-up is not available
- **WHEN** a request is sent to Better Auth's sign-up route over HTTP
- **THEN** it fails with the same `404` response as a request to a path that does not exist

#### Scenario: In-process sign-up is refused
- **WHEN** the sign-up handler is invoked in-process, bypassing HTTP entirely
- **THEN** it is refused and no user account is created

#### Scenario: An org admin can create a user
- **GIVEN** a caller with the `admin` role
- **WHEN** they create a user with an email and a fixed actor kind
- **THEN** a Tayzu user account exists, and a temporary credential is returned once in the response

#### Scenario: A member cannot create a user
- **GIVEN** a caller with only the `member` role
- **WHEN** they attempt to create a user
- **THEN** it fails with `AUTH_FORBIDDEN`

#### Scenario: Bootstrapping an organization's first admin is idempotent
- **GIVEN** an organization that has already been bootstrapped with a first admin
- **WHEN** the bootstrap script is run again for that same organization
- **THEN** no duplicate organization or user is created

### Requirement: Pre-authentication rate limiting protects against credential stuffing
Sign-in, two-factor verification, and any sign-up or email-verification route
MUST be rate-limited before a caller is authenticated, keyed by both the
caller's IP address and a normalized form of the submitted email, using
storage shared across every running replica. `POST /v1/auth/token` MUST be
separately rate-limited, keyed by both the caller's IP address and the
submitted client id, each in its own bucket of the same shared storage,
independent of the per-authenticated-actor rate limit this capability also
has; a varying client id MUST NOT open a fresh address bucket. The
back-channel logout endpoint MUST be limited per caller address in the same
shared storage. The per-authenticated-actor limit MAY be counted per replica,
and its budget MUST then be documented as a per-replica budget. Exceeding any
of these limits MUST fail with `AUTH_RATE_LIMITED` and a `Retry-After` header,
and MUST NOT reveal whether the underlying account or credential exists. Every
rate-limit rejection MUST be recorded as a security log event and a metric,
neither of which carries the caller's IP address, email or client id.

#### Scenario: Repeated failed sign-ins from the same source are rate-limited
- **GIVEN** a caller who has exceeded the configured sign-in attempt limit for their IP and email
- **WHEN** they attempt to sign in again
- **THEN** it fails with `AUTH_RATE_LIMITED` and a `Retry-After` header, and the `auth.security.rate_limited` event is logged

#### Scenario: Machine token exchange is rate-limited independently of the authenticated bucket
- **GIVEN** a caller who has exceeded the configured attempt limit for `POST /v1/auth/token` keyed by their IP and client id
- **WHEN** they attempt another token exchange
- **THEN** it fails with `AUTH_RATE_LIMITED`, regardless of any authenticated-actor rate-limit bucket's state

#### Scenario: The token-exchange budget is shared across replicas
- **GIVEN** two running replicas over the same database
- **WHEN** one caller address spends half of the token-exchange limit on each replica
- **THEN** its next exchange on either replica fails with `AUTH_RATE_LIMITED`

#### Scenario: One client id is limited across addresses
- **WHEN** one client id is submitted from many addresses beyond its own limit
- **THEN** further exchanges for that client id fail with `AUTH_RATE_LIMITED`, and the client id reaches no signal

#### Scenario: The back-channel logout budget is shared across replicas
- **GIVEN** two running replicas over the same database
- **WHEN** one caller address exceeds the back-channel logout limit across both
- **THEN** further deliveries from it fail with `AUTH_RATE_LIMITED` before any token is verified

### Requirement: Step-up authentication for high-risk operations
An operation whose OpenAPI route carries `x-tayzu-risk: high`, when invoked by
a `user` actor, MUST additionally require an MFA verification fresh within
the threshold in Conventions. Without one, it MUST fail with
`AUTH_STEP_UP_REQUIRED` and MUST NOT perform the operation. This requirement
applies only to human (`user`) callers; `agent`, `integration`, and `system`
actors are governed by Cerbos policy alone. For a session established
through Visma Connect, freshness MUST instead be established by a Visma
Connect re-authorization requesting its MFA authentication context, with the
returned token's authentication time, context class, and method claims
validated by the server — a client-stripped or otherwise unvalidated
re-authorization request MUST NOT satisfy this requirement. The
re-authorization MUST be bound to the browser session that started it: its
request MUST carry a single-use `state`, a fresh unguessable `nonce` and
`response_mode=query`; its callback MUST accept only a top-level `GET`, MUST
require the session cookie of the session that started it, compared in
constant time, and MUST verify that the returned ID token carries the same
`nonce` before any result is stored. A callback without that cookie, with
another session's cookie, or with a token whose `nonce` differs MUST store no
result, MUST be logged as a re-authorization failure with a bounded reason,
and MUST answer exactly as any other failed callback.

#### Scenario: A fresh Visma Connect re-authorization with an MFA method satisfies step-up
- **GIVEN** a user whose session was established through Visma Connect, re-authorizing with an MFA method within the freshness threshold
- **WHEN** they call `blueprints.delete`
- **THEN** the deletion proceeds

#### Scenario: A Visma Connect re-authorization without a qualifying MFA claim does not satisfy step-up
- **GIVEN** a user whose session was established through Visma Connect, completing a re-authorization whose returned claims do not include a qualifying MFA method or authentication context level
- **WHEN** they call `blueprints.delete`
- **THEN** it fails with `AUTH_STEP_UP_REQUIRED` and the blueprint is not deleted

#### Scenario: High-risk operation without a fresh MFA verification is blocked
- **GIVEN** a user signed in without verifying MFA in the last 5 minutes
- **WHEN** they call `blueprints.delete`
- **THEN** it fails with `AUTH_STEP_UP_REQUIRED` and the blueprint is not deleted

#### Scenario: High-risk operation with a fresh MFA verification succeeds
- **GIVEN** a user verified an MFA factor 1 minute ago
- **WHEN** they call `blueprints.delete` on an otherwise-deletable blueprint
- **THEN** the deletion proceeds

#### Scenario: High-risk operation by an integration actor is not gated by step-up
- **GIVEN** an `integration` actor authorized by Cerbos to delete a blueprint
- **WHEN** it calls `blueprints.delete`
- **THEN** the deletion proceeds without any step-up check

#### Scenario: The re-authorization request is bound to the browser
- **WHEN** a Visma Connect session starts a re-authorization
- **THEN** the authorization URL carries a single-use `state`, a `nonce` of at least 256 bits that no other start returned, and `response_mode=query`

#### Scenario: A callback in another browser stores nothing
- **GIVEN** a re-authorization started by session `A`
- **WHEN** its callback arrives with no session cookie, or with the cookie of session `B`
- **THEN** no result is stored for either session, the failure is logged with the reason `session_mismatch`, and the answer is the same as for any failed callback

#### Scenario: A token with another nonce stores nothing
- **GIVEN** a re-authorization started by a session that holds its cookie at the callback
- **WHEN** the returned ID token's `nonce` differs from the one the start sent
- **THEN** no result is stored and the next high-risk call still fails with `AUTH_STEP_UP_REQUIRED`

#### Scenario: A form-posted callback is not accepted
- **WHEN** a `POST` with a code and a state arrives at the re-authorization callback path
- **THEN** no code is exchanged and no result is stored

### Requirement: Machine credentials
The system MUST let an organization admin create a named machine credential
of a fixed kind (`integration` or `agent`, chosen at creation): a client id
and a client secret, generated once, returned only in the creation response,
and stored hashed thereafter. The admin MUST be able to revoke a credential;
there is no in-place rotation, only revoke-and-recreate. `POST /v1/auth/token`
with a valid, non-revoked client id and its matching secret MUST return an
access token valid for 1 hour and MUST NOT return a refresh token. An invalid
or revoked credential MUST fail with `AUTH_INVALID_CREDENTIALS`. Revoking a
credential MUST also take effect against any access token already issued
from it, within a bounded revocation-check TTL of at most 5 seconds — a
still-unexpired token from a revoked credential MUST be rejected once that
TTL has elapsed, exactly as `CATALOG_CONTEXT_REQUIRED`. A revocation-check
failure (the revocation list is unreachable) MUST fail closed, rejecting the
token, never treating an unreachable check as "not revoked."

#### Scenario: Valid client id and secret exchange for an access token
- **GIVEN** an active `integration`-kind machine credential
- **WHEN** its client id and secret are posted to `POST /v1/auth/token`
- **THEN** an access token is returned that resolves to `actor.type` `integration`

#### Scenario: Revoked credential is rejected
- **GIVEN** a machine credential that has been revoked
- **WHEN** its client id and secret are posted to `POST /v1/auth/token`
- **THEN** it fails with `AUTH_INVALID_CREDENTIALS`

#### Scenario: Wrong secret is rejected
- **WHEN** a valid client id is posted with an incorrect secret
- **THEN** it fails with `AUTH_INVALID_CREDENTIALS`

#### Scenario: Credential is shown only once
- **WHEN** a machine credential is created
- **THEN** its secret appears in the creation response and in no later read of that credential

#### Scenario: Access token expires after 1 hour
- **GIVEN** an access token issued at time `T`
- **WHEN** it is used at `T` + 61 minutes
- **THEN** it fails exactly as `CATALOG_CONTEXT_REQUIRED`

#### Scenario: A token issued before revocation is rejected within the revocation TTL
- **GIVEN** an access token issued from an active machine credential, still within its 1-hour lifetime
- **WHEN** an admin revokes the credential, and the token is used again after the revocation-check TTL has elapsed
- **THEN** it fails exactly as `CATALOG_CONTEXT_REQUIRED`

### Requirement: Tenant isolation is enforced by the database independent of application code
Every catalog table MUST have row-level security enabled and forced, with a
policy that permits a row only when its `tenant_id` matches the
session-local `app.tenant_id` setting. The runtime database role MUST NOT
hold the bypass-RLS attribute, MUST NOT own the tables it operates on, and
MUST NOT hold `UPDATE`, `DELETE`, or `TRUNCATE` on `catalog_change_event`. A
query executed with no `app.tenant_id` set MUST return zero rows on read and
affect zero rows on write, never an error.

#### Scenario: Query without a tenant setting sees no rows
- **GIVEN** catalog tables containing data for tenant `t1`
- **WHEN** a query runs as the runtime role with `app.tenant_id` unset
- **THEN** it returns zero rows and, if a write, affects zero rows

#### Scenario: Runtime role cannot alter the change-event log
- **WHEN** the runtime role attempts `UPDATE`, `DELETE`, or `TRUNCATE` on `catalog_change_event`
- **THEN** Postgres rejects the statement on privilege grounds

#### Scenario: Runtime role cannot bypass row-level security
- **GIVEN** a row belonging to tenant `t2`
- **WHEN** the runtime role queries with `app.tenant_id` set to `t1`
- **THEN** the `t2` row is not returned, even by a query with no `tenant_id` predicate of its own

### Requirement: Authorization is decided by Cerbos and fails closed
Every catalog and auth-and-rbac mutation and read MUST be checked against
Cerbos before it runs, using the resource kind, action, and attributes for
that operation, with `tenantId` as the first-checked attribute. An action
with no matching Cerbos rule MUST be denied. A Cerbos evaluation error MUST
also deny the action, never allow it. A denied check MUST fail with
`AUTH_FORBIDDEN`, which MUST be distinguishable from `CATALOG_NOT_FOUND`: a
deny inside the caller's own tenant is not the same outcome as a cross-tenant
lookup. Listing operations MUST use Cerbos's query-plan API to push the
authorization filter into the database query, in addition to, never instead
of, the tenant scope.

#### Scenario: Action with no matching rule is denied
- **GIVEN** a resource kind and action with no rule granting it to the caller's role
- **WHEN** the caller attempts that action
- **THEN** it fails with `AUTH_FORBIDDEN`

#### Scenario: Cerbos evaluation error denies rather than allows
- **GIVEN** a policy condition that raises an evaluation error for this request
- **WHEN** the action is checked
- **THEN** it fails with `AUTH_FORBIDDEN`

#### Scenario: Denied action is distinct from not found
- **GIVEN** entity `payments` exists in the caller's own tenant but the caller's role does not permit reading it
- **WHEN** the caller gets `payments`
- **THEN** it fails with `AUTH_FORBIDDEN`, not `CATALOG_NOT_FOUND`

#### Scenario: List results are filtered by the query plan, not by scanning and checking
- **GIVEN** a tenant with entities the caller may and may not read
- **WHEN** the caller lists entities of that blueprint
- **THEN** only the entities the query plan admits are returned, and the database query carries the authorization filter

### Requirement: Three-tier role baseline
The system MUST recognize two Cerbos roles derived from Better Auth
organization membership: `admin` (organization `owner` or `admin`) and
`member` (organization `member`). An `admin` MUST be permitted every catalog
and auth-and-rbac action within their own tenant. A `member` MUST be
permitted to read every blueprint and entity, to view and list the users and
teams (resource kinds `user` and `team`) of their own tenant, and to create
and update entities as the ownership rules below allow. A `member` MUST NOT be
permitted to create, update, or delete blueprints, users, or teams, change
roles, invite users, or manage machine credentials, and MUST NOT delete
entities, except where a Moderator grant or a dynamic attribute-based rule
additionally permits an entity-level action.

#### Scenario: Admin can manage blueprints
- **GIVEN** a caller with the `admin` role
- **WHEN** they create, update, or delete a blueprint
- **THEN** the action is permitted

#### Scenario: Member cannot manage blueprints
- **GIVEN** a caller with only the `member` role
- **WHEN** they attempt to create, update, or delete a blueprint
- **THEN** it fails with `AUTH_FORBIDDEN`

#### Scenario: Member can create and update entities that have no owner team
- **GIVEN** a caller with only the `member` role and an entity of an existing blueprint with no owner team
- **WHEN** they create or update that entity
- **THEN** the action is permitted, because any member of the tenant may create and update an entity with no owner team

#### Scenario: Member can view and list users and teams
- **GIVEN** a caller with only the `member` role
- **WHEN** they view or list the users and teams of their own tenant
- **THEN** the action is permitted

#### Scenario: Member cannot create, update, or delete users or teams, or change roles
- **GIVEN** a caller with only the `member` role
- **WHEN** they attempt to create, update, or delete a user or a team, or to change a role
- **THEN** it fails with `AUTH_FORBIDDEN`

#### Scenario: Member cannot delete an entity by role alone
- **GIVEN** a caller with only the `member` role and no Moderator grant
- **WHEN** they delete an entity
- **THEN** it fails with `AUTH_FORBIDDEN`

### Requirement: Moderator grant
An admin MUST be able to grant a user Moderator status over one or more
specific blueprints, recorded on that user's `_user` entity's
`moderatedBlueprints` list. A user with a Moderator grant over a blueprint
MUST be permitted every entity-level action on that blueprint's entities, in
addition to whatever their base role already permits, regardless of team
ownership.

#### Scenario: Moderator can update entities of a moderated blueprint
- **GIVEN** a `member` whose `moderatedBlueprints` includes `service`
- **WHEN** they update an entity of blueprint `service` owned by a team they do not belong to
- **THEN** the action is permitted

#### Scenario: Moderator has no extra permission on a non-moderated blueprint
- **GIVEN** a `member` whose `moderatedBlueprints` includes `service` only
- **WHEN** they update an entity of blueprint `deployment`, which they do not moderate and do not own
- **THEN** it fails with `AUTH_FORBIDDEN`

### Requirement: Team ownership
An entity's owning team MUST resolve to exactly one of: no ownership
(`None`), a team recorded directly on the entity (`Direct`), or a team
inherited along a designated relation chain declared on the entity's
blueprint (`Inherited`). Configuring both `Inherited` ownership and a direct
team relation on the same blueprint MUST make `Direct` win silently: the
direct relation is kept and inherited ownership is dropped. An entity with no
owner team MUST be creatable and updatable by any member of the tenant. An
entity with an owner team MUST be updatable only by a member of that team, by
a Moderator of its blueprint, or by an admin. Creating an entity owned by a
team MUST be permitted only if the creating member is themselves a member of
that team, or is a Moderator of its blueprint, or is an admin.

#### Scenario: Owning team member can update an owned entity
- **GIVEN** entity `payments` is directly owned by team `platform`
- **WHEN** a `member` of `platform` updates `payments`
- **THEN** the action is permitted

#### Scenario: Non-owning member cannot update another team's entity
- **GIVEN** entity `payments` is directly owned by team `platform`
- **WHEN** a `member` who does not belong to `platform` and has no Moderator grant updates `payments`
- **THEN** it fails with `AUTH_FORBIDDEN`

#### Scenario: Any member can update an entity with no owner team
- **GIVEN** entity `notes` has no owner team
- **WHEN** any `member` of the tenant updates `notes`
- **THEN** the action is permitted

#### Scenario: Admin can update an owned entity
- **GIVEN** entity `payments` is directly owned by team `platform`
- **WHEN** an `admin` who does not belong to `platform` updates `payments`
- **THEN** the action is permitted

#### Scenario: Direct ownership wins over a conflicting inherited configuration
- **GIVEN** a blueprint configured with both `Inherited` ownership and a direct team relation
- **WHEN** an entity of that blueprint is read
- **THEN** its owning team is the one from the direct relation, and inherited ownership plays no part

#### Scenario: Creating an entity owned by a team the caller does not belong to is denied
- **GIVEN** a `member` who does not belong to team `platform`
- **WHEN** they create an entity directly owned by `platform`
- **THEN** it fails with `AUTH_FORBIDDEN`

### Requirement: Dynamic attribute-based access control
The system MUST let a tenant admin express an authorization rule over
attributes already available to Cerbos — for example the requesting user's
own `_user` properties, or an entity's own attributes such as `createdBy` and
`locked` — without deploying a new Cerbos resource kind or a policy file per
blueprint. Such a rule MUST be evaluated alongside the role and ownership
checks above and MUST NOT bypass the tenant check. A grant rule adds an
allowance the role alone would not give, and MUST NOT be able to grant an
action outside what the resource kind's role-policy ceiling permits. A deny
rule is an explicit, documented exception that removes an allowance the role
would otherwise give; it MUST name the principals it exempts, and an admin
MUST remain exempt unless the rule states otherwise.

#### Scenario: Attribute-based rule grants access a role alone would not
- **GIVEN** a rule permitting `delete` on `catalog_entity` where `resource.createdBy == principal.id`
- **WHEN** a `member` deletes an entity they created
- **THEN** it is permitted although the `member` role alone does not grant `delete`

#### Scenario: Attribute-based rule denies access a role alone would have granted
- **GIVEN** a rule denying `update` on `catalog_entity` for non-admin principals where `resource.locked == true`
- **WHEN** a `member` updates a locked entity they could otherwise update
- **THEN** it fails with `AUTH_FORBIDDEN`, while an `admin` can still update it

### Requirement: User and Team system blueprints
The `_user` and `_team` system blueprints MUST exist in every tenant, created
by the `system` actor per catalog-core's reserved-identifier rule. `_user`
MUST carry at least `identifier` (the user's email), `title` (the user's
name), `status` (`Active` or `Disabled`, at minimum — the full lifecycle is
`043-identity-lifecycle-and-org-admin`), `portRole` (`admin` or `member`),
and `moderatedBlueprints`. `_team` MUST carry at least `identifier` and
`title`. An admin-created user, a bootstrap-created first admin, a role
change, or a ban/unban event MUST upsert the matching `_user` entity through
the `system` actor path. No actor other than `system` MUST be able to write
`_user` or `_team` entities directly.

#### Scenario: Creating a user creates a matching `_user` entity
- **WHEN** an org admin creates a new user, or the bootstrap script creates an organization's first admin
- **THEN** a `_user` entity exists for them with `status` `Active`

#### Scenario: Disabling a user updates its `_user` entity status
- **WHEN** an admin bans a user
- **THEN** that user's `_user` entity `status` becomes `Disabled`

#### Scenario: Direct write to `_user` by a non-system actor is rejected
- **WHEN** a `user` or `agent` actor attempts to upsert a `_user` entity directly through the catalog API
- **THEN** it fails with `CATALOG_RESERVED_IDENTIFIER`

### Requirement: Authorization decisions are auditable
Every Cerbos deny and every step-up requirement MUST be recorded as a
security log event, distinguishable from a catalog validation error,
carrying the tenant, actor, resource kind, and action, and never the
entity's title, description, or property values. In production, the
authorization engine's own decision log MUST be written to standard output,
so that it is collected with the platform's other logs, from a production
configuration that differs from the reviewed local configuration only in the
audit backend. The principal and resource attributes the platform sends to
the authorization engine MUST be a closed, declared set of keys whose values
are identifiers, roles and enumerated flags, never tenant free text. A
caller-supplied resource identifier, blueprint or owner team that does not
match its identifier pattern MUST be replaced with a fixed placeholder
before the authorization engine is called, so that it never reaches the
decision log; the placeholder matches no grant, and the operation's answer
is unchanged.

#### Scenario: A denied action is logged as a security event
- **WHEN** an action is denied by Cerbos
- **THEN** a security log event records the tenant, actor, resource kind, and action, with no entity property values

#### Scenario: A step-up requirement is logged as a security event
- **WHEN** an action fails with `AUTH_STEP_UP_REQUIRED`
- **THEN** a security log event records the tenant, actor, and the operation name

#### Scenario: The production engine configuration exports the decision log
- **WHEN** the production and the local engine configurations are compared
- **THEN** they are equal except for the audit backend, and the production one writes decision logs to standard output with access logs off

#### Scenario: The decision log carries no tenant free text
- **GIVEN** an entity whose title, description and properties hold a marker string
- **WHEN** it is created, read, updated and deleted through the catalog, and an identity operation targets a user
- **THEN** every principal and resource attribute key sent to the authorization engine is in the declared set, and the marker appears in no attribute value, no resource id and no principal id

#### Scenario: A caller-supplied identifier that is not a valid identifier never reaches the decision log
- **GIVEN** a catalog request whose entity identifier, blueprint and owner team hold a marker string that is not a valid identifier
- **WHEN** the request is authorized
- **THEN** the authorization engine receives the fixed placeholder in their place, the marker appears in no resource id and no attribute sent to it, the check fails closed, and the answer is the same as without the placeholder

### Requirement: The client address comes only from trusted proxy hops

The address that every per-address rate limit, cap and security check keys on MUST be
derived from a forwarded header only within a configured number of proxy hops, and only
while each trusted hop's peer address lies inside a configured list of network ranges. A
forwarded address supplied by a peer outside those ranges, or beyond the configured hop
count, MUST be ignored, and the connection's own peer address MUST be used instead. The
hop count and the ranges MUST come from the trusted host's configuration, and outside the
test environment the platform MUST refuse to start when either is missing or malformed,
with an error that names only the variable. IPv4-mapped IPv6 peer addresses MUST be
compared as their IPv4 form.

#### Scenario: A spoofed forwarded address from an untrusted peer is ignored

- **GIVEN** the platform trusts one hop from the range `10.0.0.0/16`
- **WHEN** a request arrives from the peer `203.0.113.7` with `X-Forwarded-For: 198.51.100.1`
- **THEN** the request is keyed on `203.0.113.7`, so exhausting a per-address limit with varying forwarded values still limits that peer

#### Scenario: A forwarded address from the trusted ingress is used

- **GIVEN** the platform trusts one hop from the range `10.0.0.0/16`
- **WHEN** a request arrives from the peer `10.0.4.2` with `X-Forwarded-For: 198.51.100.1`
- **THEN** the request is keyed on `198.51.100.1`

#### Scenario: Extra hops beyond the configured count are not trusted

- **GIVEN** the platform trusts one hop from the range `10.0.0.0/16`
- **WHEN** a request arrives from the peer `10.0.4.2` with `X-Forwarded-For: 198.51.100.9, 10.0.4.3, 198.51.100.1`
- **THEN** the request is keyed on `198.51.100.1`, the right-most forwarded value, and never on an address further left

#### Scenario: Startup fails without the proxy trust outside the test environment

- **WHEN** the platform starts with `NODE_ENV` other than `test` and without the hop count or the ranges, or with a malformed range
- **THEN** startup fails with a message that names only the variable

### Requirement: Schema migrations run only as the migration role

The migration command MUST read its connection string only from a variable of its own,
distinct from every runtime role's variable, and MUST NOT fall back to any other variable
when it is unset. Before it applies any migration, it MUST refuse to run, with a fixed
message that names no role, user or host, when it is connected as any runtime database
role of the platform. Its TLS requirement MUST hold as for every other connection, and an
error about that requirement MUST name the variable that held the connection string.

#### Scenario: The migration command needs its own variable

- **GIVEN** the migration role's variable is unset and the runtime role's variable is set
- **WHEN** the migration command runs
- **THEN** it fails before connecting, with a message that names only the migration role's variable

#### Scenario: The migration command refuses a runtime role

- **WHEN** the migration command is given a connection string for any runtime database role
- **THEN** it applies nothing and fails with a fixed message that names no role, user or host

#### Scenario: A TLS error names the variable it was given

- **WHEN** the migration command is given a non-local connection string without verified TLS
- **THEN** it fails before connecting, and the message names the migration role's variable, not the runtime one

### Requirement: The public origin is checked at startup

The origin of the authentication base URL MUST be one of the allowed origins; when it is
set and its origin is not in the allowed list, the platform MUST refuse to start with a
message that names only the two variables and no value.

#### Scenario: An authentication base URL outside the allowed origins is refused

- **WHEN** the platform starts with an authentication base URL whose origin is not in the allowed origins
- **THEN** startup fails, and the message names the two variables and no value

### Requirement: Authentication secrets are versioned and come only from the host

The authentication secret MUST be a versioned list, each entry a non-negative version and
a value of at least 32 characters, with unique versions, the first entry being the current
one, read only from the trusted host's configuration and passed to the authentication
library explicitly, so that no ambient environment variable can add, replace or remove a
key. The retired single-secret variable MUST be refused at startup when it is set. Data
the library encrypts (second-factor secrets, backup codes, provider tokens and the token
signing key) MUST stay readable after a new version becomes current while the earlier
version is still listed. A malformed list MUST fail startup with a message that names only
the variable.

#### Scenario: Encrypted data survives a rotation

- **GIVEN** a user whose TOTP factor was enrolled while version `1` was current
- **WHEN** the platform restarts with version `2` current and version `1` still listed
- **THEN** that user's TOTP code still verifies at sign-in

#### Scenario: An ambient variable cannot change the keys

- **GIVEN** the platform's configured list holds version `1` only
- **WHEN** the process environment also carries another versioned list or the retired single secret
- **THEN** the authentication instance uses exactly the configured keys

#### Scenario: The retired variable is refused

- **WHEN** the platform starts with the retired single-secret variable set
- **THEN** startup fails, naming only that variable

#### Scenario: A malformed list is refused

- **WHEN** the list has a duplicated version, a negative or non-numeric version, an entry without a value, or a value under 32 characters
- **THEN** startup fails with a message that names only the variable and no value

### Requirement: Expired rate-limit records are pruned

A scheduled job MUST delete the shared rate-limit records whose last request is older than the prune
age, seven days, so that the store no longer grows with every distinct key a public route has seen.
The job MUST run as its own database role, which can read only the record identifier and the
last-request time and delete records, and nothing else; it MUST refuse to run as any other role,
MUST refuse to start without telemetry, and MUST delete in bounded batches. It MUST never delete a
record whose last request is within the prune age. The platform MUST refuse to start when any
configured rate-limit or cap window is longer than the prune age, with a message that names only the
variable, so that no record of an open window can be pruned. Each run MUST record the number of
records deleted and its outcome, including a run that stops at its statement cap, with no key value
in any signal.

#### Scenario: Only records older than the prune age are deleted

- **GIVEN** rate-limit records whose last request is six days, seven days and one second, and thirty days old
- **WHEN** the prune job runs
- **THEN** the two older records are deleted, the six-day record remains, and the run's counter records two

#### Scenario: The prune role can do nothing else

- **WHEN** the prune role reads a key or a count, writes a record, or touches any other table
- **THEN** the database refuses it, and no other role can assume the prune role

#### Scenario: The prune job refuses another role

- **WHEN** the prune job is given a connection string for any other database role
- **THEN** it deletes nothing and fails with a fixed message that names no role, user or host

#### Scenario: A window longer than the prune age is refused at startup

- **WHEN** the platform starts with a rate-limit or cap window longer than seven days
- **THEN** startup fails with a message that names only that window's variable

#### Scenario: A large backlog is pruned in batches

- **GIVEN** more expired records than one batch holds
- **WHEN** the prune job runs
- **THEN** every expired record is deleted over several bounded statements, records within the prune age remain, and a run that reaches its statement cap records the capped outcome

#### Scenario: The prune job needs telemetry

- **WHEN** the prune job starts with telemetry disabled or without an OTLP endpoint, under any environment
- **THEN** it exits with an error before it opens a database connection

### Requirement: The Moderator grant covers how a blueprint is shown

A user with a Moderator grant over a blueprint MUST be permitted to change that blueprint's page
layout and its shared views, in addition to the entity-level actions of the grant. The grant MUST NOT
permit a change of the blueprint's definition, of another blueprint's layout or shared views, of
another person's personal views, or of the organization's appearance.

#### Scenario: A moderator changes the layout of a moderated blueprint

- **GIVEN** a `member` whose `moderatedBlueprints` includes `service` only
- **WHEN** they save the layout of `service`, and then the layout of `deployment`
- **THEN** the first is permitted, and the second fails with `AUTH_FORBIDDEN`

#### Scenario: The grant does not reach the definition

- **GIVEN** the same user
- **WHEN** they update the blueprint `service` itself
- **THEN** it fails with `AUTH_FORBIDDEN`

### Requirement: The context names the caller's user entity

For a session, the host MUST put the identifier of the caller's `_user` entity in the catalog context,
when that entity exists. It MUST come from the verified session and never from the request. For a
machine credential, a service account included, it MUST be absent. It MUST NOT be sent to Cerbos or to telemetry.

#### Scenario: A session

- **GIVEN** a signed-in user with a `_user` entity
- **WHEN** the host resolves the context
- **THEN** the context names that entity

#### Scenario: A value in the request

- **WHEN** a request carries a user identifier in a header, the query or the body
- **THEN** the context does not change

#### Scenario: A machine

- **WHEN** a machine credential is resolved
- **THEN** the context names no user entity

### Requirement: The system blueprints hold the membership of teams

`_user` MUST have a relation `teams`, to any number of `_team` entities, and it MUST be the only source of
a person's teams. New organizations MUST have it from the start, and the backfill MUST add it to the
others without a change to their people. Only the operations on teams MUST write it.

#### Scenario: A new organization

- **WHEN** an organization is created
- **THEN** its `_user` blueprint has the relation `teams` to `_team`

#### Scenario: An organization from before this change

- **GIVEN** an organization whose `_user` has no relation `teams`
- **WHEN** the backfill runs twice
- **THEN** the first run adds it, the second changes nothing, and every `_user` entity keeps its properties

#### Scenario: Writing the membership through the entity routes

- **WHEN** an administrator updates the `teams` of a `_user` entity through the catalog API
- **THEN** it fails with `CATALOG_RESERVED_IDENTIFIER`

#### Scenario: Other writes keep the teams

- **GIVEN** a person in `payments`
- **WHEN** their name, role or status changes, or the reconcile job runs
- **THEN** they are still in `payments`

### Requirement: Only a team can own an entity

A relation named `ownerTeam` MUST be single and MUST target `_team`; a blueprint that says otherwise MUST be
refused when it is written. If a stored `ownerTeam` is many or is not an entity of `_team`, the system MUST treat the
entity as owned by a team that nobody belongs to, in every check and in every list.

#### Scenario: An owner with the name of a team

- **GIVEN** a stored blueprint whose `ownerTeam` targets `squad`, and an entity owned by the squad `payments`
- **WHEN** a member of the team `payments` updates it
- **THEN** it fails with `AUTH_FORBIDDEN`, and an administrator can update it

#### Scenario: A new blueprint with another target

- **WHEN** an administrator creates a blueprint whose `ownerTeam` targets `squad`
- **THEN** it fails with `CATALOG_VALIDATION_FAILED` on the path of that relation

#### Scenario: A team with the name of the fixed owner

- **WHEN** a person belongs to a team whose identifier is `_`
- **THEN** that team gives them access to no entity

### Requirement: Only administrators manage integrations

The system MUST allow the operations of an integration to administrators only, with the kind `integration`.
Connecting, changing a mapping and disconnecting MUST need a verification from the last 5 minutes for a person.

#### Scenario: A member opens the integrations

- **WHEN** a member lists or reads integrations
- **THEN** it fails with `AUTH_FORBIDDEN`

#### Scenario: An old session

- **GIVEN** an administrator whose last verification was 10 minutes ago
- **WHEN** they disconnect an integration
- **THEN** it fails with `AUTH_STEP_UP_REQUIRED`

#### Scenario: An integration of another organization

- **WHEN** an administrator reads an integration that exists only in another organization
- **THEN** it fails with `CATALOG_NOT_FOUND`, exactly as one that does not exist

### Requirement: The webhook is public and signed

The route that receives GitHub's events MUST NOT use a session or a credential of Tayzu. It MUST check the
signature before it reads the body, MUST have its own limits of size and of requests, and MUST answer the same
for an installation that is known and for one that is not.

#### Scenario: A session on the webhook

- **WHEN** a request with an administrator's cookie and no signature arrives
- **THEN** it is answered `401`

#### Scenario: Too many events of one installation

- **WHEN** an installation sends more events than its limit
- **THEN** the rest is refused with `429`, and the events of other installations are accepted

#### Scenario: An installation that nobody connected

- **WHEN** a signed event names an unknown installation
- **THEN** the answer is the same `202`

### Requirement: Only administrators write workflows and their secrets

The system MUST allow only administrators to create, update, delete and see the definition of a workflow, and to manage
secrets. Writing MUST need a recent verification. Another organization's workflow, run or secret MUST look as if it did
not exist.

#### Scenario: A member

- **WHEN** a member or a machine calls an operation that writes a workflow or a secret
- **THEN** it fails with `AUTH_FORBIDDEN`

#### Scenario: What a member sees of a workflow

- **GIVEN** a workflow that a member may launch
- **WHEN** they list the workflows
- **THEN** they get its title, description and inputs, and nothing of its nodes

#### Scenario: Without a recent verification

- **WHEN** an administrator who verified 10 minutes ago saves a workflow
- **THEN** the system asks for the verification again

#### Scenario: Another organization

- **WHEN** an administrator asks for a workflow, a run or a secret of another organization
- **THEN** it fails with `CATALOG_NOT_FOUND`

### Requirement: A run is seen by who launched it and by administrators

The system MUST show a run, with its inputs and outputs, only to administrators and to who launched it.

#### Scenario: Another member

- **WHEN** a member asks for a run that another person launched
- **THEN** it fails with `CATALOG_NOT_FOUND`, and their list does not have it

#### Scenario: A run that nobody launched

- **WHEN** a member asks for a run that an event or a schedule started
- **THEN** it fails with `CATALOG_NOT_FOUND`

### Requirement: The report of a webhook is public and has a token

The route for the reports of webhooks MUST be public, MUST accept only a token that the system signed, and MUST limit the
requests of each address and the size of the body before it checks the token.

#### Scenario: Without a token

- **WHEN** a request arrives without a token
- **THEN** it answers `401` and the database is not asked

#### Scenario: Too many requests

- **WHEN** an address passes the limit
- **THEN** it answers `429`

### Requirement: A blueprint has its own permissions

An administrator MAY say who registers, who changes and who deletes the entities of a blueprint, by role, team, person or owning
team. Each list MUST replace the general rule for that action, and an action without a list MUST keep it. Administrators and the
moderators of the blueprint MUST always be able to. The same rules MUST apply to people, service accounts and agents.

#### Scenario: Only one team registers

- **GIVEN** a blueprint whose list to register has the team `platform`
- **WHEN** a member of another team registers an entity
- **THEN** it is refused, and nothing is written

#### Scenario: Nothing was said

- **GIVEN** a blueprint with a list to register and none to change
- **WHEN** a member changes an entity that has no owner
- **THEN** it is changed, as before

#### Scenario: A locked entity

- **GIVEN** a list that lets a person change the entities of a blueprint
- **WHEN** they change one that is locked
- **THEN** it is refused

#### Scenario: Another organization

- **WHEN** somebody asks for the permissions of a blueprint of another organization
- **THEN** the answer is the same as for one that does not exist

### Requirement: A property has its own list

A property or a relation MAY have a list of its own. Only who is in it MUST be able to change its value, also when the entity is
registered. Who is only in that list MUST be able to change that value and nothing else.

#### Scenario: A property that is protected

- **GIVEN** a service that a person can change, and a list for `tier` without them
- **WHEN** they change `tier` and the description together
- **THEN** it is refused, neither of them changes, and the answer names `tier`

#### Scenario: It did not change

- **WHEN** the same person sends the whole service with the same `tier` and another description
- **THEN** it is changed

#### Scenario: Only that property

- **GIVEN** a person that cannot change a service, and is in the list of its `oncall`
- **WHEN** they change only `oncall`
- **THEN** it is changed

### Requirement: The reason of a permission

An administrator MUST be able to ask what a person can do with a blueprint or with an entity, and which rule decides each answer.
They MAY ask it for permissions that are not saved. The answer MUST come from the same policy as the real decision, and asking
MUST NOT change anything.

#### Scenario: Why not

- **GIVEN** a member that is not in the list to change a blueprint
- **WHEN** an administrator asks what they can do with one of its entities
- **THEN** the answer says that they cannot change it because they are not in the list

#### Scenario: Before saving

- **GIVEN** permissions that an administrator is writing
- **WHEN** they ask for a person
- **THEN** the answer is the one that they would have after saving, and the saved ones are the same

#### Scenario: Somebody who is not an administrator

- **WHEN** a member asks what another person can do
- **THEN** it is refused
