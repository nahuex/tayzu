# Authentication and authorization

Authentication (`@tayzu/auth`, Better Auth) and authorization (`@tayzu/authz`,
Cerbos) are OpenSpec change
[`002-auth-and-rbac`](../../openspec/changes/archive/2026-10-15-002-auth-and-rbac/design.md). They
sit in front of the catalog described in [Catalog core](catalog-core.md).
Every catalog operation, whether it comes from a human, an agent or an
integration, passes through exactly one authentication resolver
(`resolveContext`) and exactly one authorization engine (Cerbos). Where the
implementation and an older sentence in the design differ, this page describes
the implementation.

The per-route view (who can reach what, and how it is checked) is in
[Attack surfaces](../security/attack-surfaces.md).

## How a request becomes a decision

1. `apps/api` receives the request. Anything under `/api/auth/*` that is not
   on the route allowlist gets `404` before Better Auth is reached.
2. `resolveContext` turns the credential into a catalog context
   `{ tenantId, actor, principal }`. Nothing in the body, path, query string
   or a header is ever read for `tenantId`, `actor` or `actor.onBehalfOf`.
3. The catalog operation pipeline validates the context, then asks Cerbos
   (`CheckResources`, or `PlanResources` for `entities.list`). A deny raises
   `AUTH_FORBIDDEN` before any database work.
4. The operation opens a tenant transaction that sets `app.tenant_id`, and
   PostgreSQL row-level security applies as the last layer
   ([ADR-0014](../adr/0014-postgres-roles-and-forced-rls.md)).

`actor.type` is data. Cerbos receives the same kind of attributes for every
actor, and no code path branches on it except step-up, which applies to
`user` actors only.

### Credentials and sign-in methods

| Caller               | Credential                                                     | Resolves to                                                                           |
| -------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Human, local sign-in | Better Auth session cookie (email and password, optional TOTP) | `{ tenantId: activeOrganizationId, actor: { type: 'user', id } }`                     |
| Human, Visma Connect | The same session cookie, established through Visma Connect     | The same shape as a local sign-in                                                     |
| Agent or integration | `Authorization: Bearer` machine access token                   | `{ tenantId, actor: { type: 'agent' \| 'integration', id } }` from the token's claims |

A request with no credential, a session with no active organization, an
expired or invalid token, a revoked machine credential, or a failed
membership re-check all fail exactly as `CATALOG_CONTEXT_REQUIRED`. There is
no second "unauthenticated" code.

- **Sessions** last 7 days on a rolling basis and expire after 12 hours of
  inactivity. Changing a password revokes every other session.
- **The tenant** is the session's active organization. `resolveContext`
  re-checks that the user is still a member of it, through a cache of at most
  5 seconds, and fails closed.
- **Sign-up is disabled.** Users are created only by an admin
  (`identity.users.create`, in-process) or by the bootstrap script for an
  organization's first admin. The temporary password is shown once and never
  emailed.
- **Visma Connect** is a second, non-exclusive sign-in method
  ([ADR-0021](../adr/0021-visma-connect-as-primary-idp.md)). A Tayzu user is
  linked to a Visma Connect account only by its immutable `sub`, never by
  email. A failed sign-in is always the same `401 AUTH_SSO_REJECTED`.
- **Machine credentials** are exchanged for 1-hour access tokens, always with
  the `member` role, and revoking one takes effect within 5 seconds
  ([ADR-0016](../adr/0016-machine-credential-token-exchange.md)).
- **Step-up.** An operation marked `x-tayzu-risk: high` needs a fresh
  verification (within 5 minutes) when a `user` actor calls it. A local
  session uses its TOTP. A session established through Visma Connect
  delegates to Visma Connect, and the returned `auth_time`, `acr` and `amr`
  are validated on the server. Agents, integrations and the system are not
  gated by step-up. The marked operations are `blueprints.update`,
  `blueprints.delete` and `entities.delete`.

### Password reset and account recovery (change 044)

Tayzu owns both reset routes. Better Auth's own `/request-password-reset`,
`/reset-password` and `/reset-password/:token` stay off the route allowlist and
answer the same `404` as any unknown path (`auth-route-allowlist.test.ts`
asserts it). Both Tayzu routes exist only when `MOUNT_IDENTITY_ROUTES` is
`true`, require `x-csrf-token: orpc` and an allowed `Origin`, never read a
session, and answer with `Cache-Control: no-store` and `Pragma: no-cache`.

| Route                                  | Auth                        | Answer                                                      |
| -------------------------------------- | --------------------------- | ----------------------------------------------------------- |
| `POST /v1/auth/password-reset/request` | None (public)               | Always `200 { "accepted": true }` for a well-formed request |
| `POST /v1/auth/password-reset/confirm` | The reset token in the body | `200 { "completed": true }`, or the refusals below          |

- **Request.** The answer and its timing are the same whether the address is
  known, unknown, banned, disabled or without a local password. Only an
  eligible account whose send the mailer admits (kill switch, recipient-domain
  allowlist, disabled tenants, then the recipient, IP and global caps) gets a
  token and one `PasswordResetEmail`. A suppressed request issues and deletes
  nothing, so an earlier link stays valid until it expires.
  A dependency failure while the account is checked or the caps are counted
  gets the same answer and is logged with the suppression reason
  `dependency_failure` (`044` Q35).
- **The token** is a 22-character public id and a 43-character secret, both
  from 16 and 32 random bytes. Only the sha256 digest is stored, in
  `auth.verification` (`password-reset:<id>`), for 30 minutes, with a budget of
  five failed attempts. The newest admitted token wins. It travels only in the
  URL fragment of the emailed link and in the confirm body.
- **Confirm.** Any account- or token-dependent refusal is the same
  `404 CATALOG_NOT_FOUND`. A malformed body is `CATALOG_VALIDATION_FAILED`
  (400), a password-policy or breach refusal names only the rule, and the IP
  limiter answers `AUTH_RATE_LIMITED` (429). A user with a second factor
  must send `factor` (`totp` or `backup_code`) with the new password; without
  one, or with a wrong, locked or inconsistent factor, the answer is
  `AUTH_STEP_UP_REQUIRED`, so a mailbox alone never changes the password of an
  MFA-enrolled user. The policy and the breached-password check run before the
  token or a backup code is spent.
- **Effects.** One SQL transaction under the per-user lock writes the new
  password hash, consumes the token, clears the temporary-password marker and
  pending two-factor challenges, marks the email verified and deletes every
  session of the user in every tenant. It never clears `banned`, never
  re-enables a `_user` and creates no session. After the commit the user gets
  a `PasswordChangedNotice`.
- **Reset by an admin.** `identity.users.resetMfa` (`POST
/v1/users/{user}/mfa/reset`, `x-tayzu-risk: high`, body `{ reason }` from a
  closed set) removes the second factor of a plain member of the caller's own
  tenant. An admin or owner target, a member of several organizations, the
  caller themselves and a user with no enrolled factor are refused with the
  same `CATALOG_VALIDATION_FAILED` (or `AUTH_FORBIDDEN` from Cerbos for the
  self, admin and owner cases). The service reads these checks under the
  target's per-user lock, in the transaction that applies the reset, so a
  reset that waited for the lock decides on the state it finds (`044` Q36).
  Those users are recovered with the operator CLI `recover:admin-mfa`, which
  needs a named approver different from the operator and refuses to run with
  telemetry off.

#### The re-enrolment gate

An MFA reset (either form) writes `mfa-reenrol:<userId>` in
`auth.verification`. While the marker exists:

- a session may reach only `/two-factor/enable`, `/two-factor/verify-totp`,
  `/get-session` and `/sign-out`; every other `/api/auth/*` route answers a
  fixed refusal, and a failed marker lookup refuses (fail closed);
- `resolveContext` rejects the session on `/v1` like a missing context, as it
  does for the temporary-password marker;
- the marker is deleted when `/two-factor/verify-totp` makes `twoFactorEnabled`
  true. A password reset does not delete it.

#### Closed Better Auth routes

Better Auth's three reset routes are not in `ALLOWED_AUTH_ROUTES` and the drift
test lists them as blocked. This change adds no allowlisted Better Auth route.
The two public Tayzu routes are in `PUBLIC_ROUTE_ALLOWLIST`, each with a reason.

### Organization deletion (change 045)

Change
[`045-org-deletion-and-data-retention`](../../openspec/changes/archive/2026-11-18-045-org-deletion-and-data-retention/design.md)
adds `identity.organization.delete` (`DELETE /v1/organization`,
`x-tayzu-risk: high`), behind the same `MOUNT_IDENTITY_ROUTES` switch. Any
admin of the tenant may call it. The query parameter `confirmation` must equal
the host tenant id, or the answer is `CATALOG_VALIDATION_FAILED`. Phase 1
writes a `pending` deletion marker, revokes the tenant's sessions and
credentials, cancels its pending invitations and notifies its admins. A
scheduled job purges the tenant after the window (7 to 14 days), and only a
reviewed operator workflow can cancel a pending deletion. Both are maintenance
scripts with no Cerbos check.

**A closed tenant rejects every principal.** A tenant with a `pending` or
`purged` marker is closed; a `cancelled` marker (a tombstone) is not.

- `resolveContext` checks the marker of the context's tenant for a session
  and for a machine token, through a per-tenant cache of at most 5 seconds. A
  closed tenant fails as `CATALOG_CONTEXT_REQUIRED`, like a missing context.
- Token exchange checks the marker before it mints a token, with no cache. A
  closed tenant fails as `AUTH_INVALID_CREDENTIALS`, the same answer as a
  wrong secret.
- A lookup failure counts as closed and is never cached (fail closed).
- The check is chosen by the credential branch, never by `actor.type`. Each
  rejection of a closed tenant logs `catalog.security.principal_rejected` with
  the reason `tenant_pending_deletion` and counts it on
  `tayzu.identity.principal_rejections`. A lookup failure emits neither,
  because it does not know the reason.
- An invitation of a closed tenant answers the uniform `CATALOG_NOT_FOUND` of
  every dead invitation. The denial reason `tenant_pending_deletion` is only in
  `catalog.security.invitation_acceptance_denied`.
- The two password-reset routes are left untouched (`045` Q152): a reset grants
  no access, because every session it leads to is rejected.

### The web app's view of its session (change 003)

Change
[`003-catalog-ui-core`](../../openspec/changes/archive/2026-11-27-003-catalog-ui-core/design.md)
adds a browser app, served by `apps/api` on its own origin (design D9). It is
one more client of the routes above, with the same session cookie: it adds no
second authentication path and no Cerbos rule. The pages are described in
[Catalog UI](catalog-ui.md).

#### `GET /v1/me` and `resolveSessionState`

`/api/auth/get-session` returns the user and the session but not the role,
the organization or the gates, and `resolveContext` refuses a gated session
with the same error as no session. So the shell reads `GET /v1/me` (design D8,
Q13), a plain Fastify route registered before the `/v1/*` catch-all.

- **The resolver.** `@tayzu/auth` exports
  `createSessionStateResolver(options: ContextResolverOptions)`, which returns
  `resolveSessionState(headers): Promise<SessionState>` (Q54,
  `packages/auth/src/session-state.ts`). It drops the `authorization` header,
  then runs `resolveContext`'s own session checks through the shared
  `SessionChecks` of `context-resolver.ts`, in the same order: the session
  read (idle timeout, expiry, `banned`), the markers, then the active
  organization, the membership, the open tenant and the `_user` state. Where
  `resolveContext` rejects a marker, the resolver records it as the gate and
  goes on, so a gated session that fails a later check is still rejected.
- **Uniform rejection.** Every failure, a failed marker lookup included, is
  `AuthContextError`, answered as the same `401 CATALOG_CONTEXT_REQUIRED` body
  as the catch-all. A machine access token is no session, so it gets that
  `401` too.
- **The answer.** `200` with `Cache-Control: no-store`:

  | Field          | Value                                                                                                           |
  | -------------- | --------------------------------------------------------------------------------------------------------------- |
  | `user`         | `{ id, name, email }` of the session's user                                                                     |
  | `organization` | `{ id, name }` of the active organization, which is the tenant                                                  |
  | `role`         | The highest of `owner`, `admin` and `member` in the stored membership role (a comma-separated list is allowed)  |
  | `signInMethod` | `visma-connect` when the session carries an `ssoSid`, else `password`                                           |
  | `mfa`          | `{ enrolled }`, the local `twoFactorEnabled` flag                                                               |
  | `gate`         | `password_expired`, `password_change_required`, `mfa_enrolment_required` or `none`, in that order of precedence |

  `mfa_enrolment_required` comes from the re-enrolment marker, or from an
  admin (an owner folds to admin, as in `toCerbosRole`) without an enrolled
  factor, the case the admin MFA enrollment gate refuses on `/v1`.

- **Reading a session under an expired temporary password.** `043` Q146 is
  amended by `003` Q55: the `/api/auth/*` before-hook lets `/get-session`
  through under an expired marker too, so the in-process `getSession` of the
  route can read it and report `password_expired`. Every other `/api/auth/*`
  route stays refused, `/change-password` included, and `/v1` still rejects
  the session.
- **The shell's rules** (design D12, Q68). Only the protected routes read
  `GET /v1/me`. A `401` sends them to `/sign-in?returnTo=<path>`. A gate other
  than `none` sends them to its page: `/change-password` for both temporary
  password gates (it shows the "ask an administrator" page under
  `password_expired`) and `/mfa/enrol` for `mfa_enrolment_required`. The public
  pages (sign-in, forgot password, reset, accept invitation, step-up complete)
  never read it. The gate in the UI is only a redirect: the server refuses a
  gated session on `/v1` on its own.
- Rate limit, span and route list are in
  [Attack surfaces](../security/attack-surfaces.md#get-v1me) and under
  [Telemetry](#identity-spans).

#### Step-up in the web app (change 003)

Any call answered `403 AUTH_STEP_UP_REQUIRED` opens one step-up dialog, which
the shell mounts once (design D11, Q75). Its variant follows the session's
`signInMethod` and `mfa.enrolled` from `GET /v1/me`, never the shape of the
error, because a local factor never satisfies a Visma Connect session:

| Session                                    | What the dialog offers                                                                                                                      | Then                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Local, with MFA                            | A TOTP code (`/two-factor/verify-totp`), with a switch to a backup code (`/two-factor/verify-backup-code`)                                  | The original call is retried once; a second `AUTH_STEP_UP_REQUIRED` fails it                        |
| Local, without MFA                         | The password (`/api/auth/verify-password`)                                                                                                  | The same single retry                                                                               |
| Visma Connect, with a `reauthorizationUrl` | A "Continue with Visma Connect" button, shown only for an absolute `https:` URL                                                             | A round trip to Visma Connect; nothing is retried, the user repeats the action on return (Q14, Q76) |
| Visma Connect, without a usable URL        | A "try again in a few minutes" message and no field (the server returns no URL when five re-authorizations are pending or discovery failed) | Nothing                                                                                             |

A refused code or password never ends the session and shows one message. The
code and password are sent directly by the auth client, never through the
query cache, and the field is emptied after every request. Cancel rejects the
call with the original error. The reset and invitation pages, which are
public and have no shell, show their own factor field instead (Q78, Q80).

**The Visma Connect round trip.** On the click, the app stores the router's
current path, through `safeReturnPath`, in `sessionStorage` under
`tayzu.stepUp.returnTo` (`/search` without its query) and navigates to the
URL. Visma Connect returns to
`/v1/auth/visma-connect/reauthorize/callback`, which completes the exchange
and, when `WEB_DIST_DIR` is set, redirects:

| Callback outcome                                        | Answer                                                   |
| ------------------------------------------------------- | -------------------------------------------------------- |
| Exchange succeeded                                      | `303`, `Location: /step-up/complete`                     |
| Unknown or expired `state`, or a failed exchange        | `303`, `Location: /step-up/complete?result=failed`       |
| The callback's limiter refused it                       | `303`, `Location: /step-up/complete?result=rate_limited` |
| A limiter-store or database failure before the exchange | The sanitized JSON `500`, no `Location` (Q56)            |

Every `Location` is a constant, never built from the request or the OIDC
state. Without `WEB_DIST_DIR` the callback keeps its `200`, `400` and JSON
`429` answers. `/step-up/complete` is public, reads the stored path once and
deletes it, and validates it again. With no `result` it replaces itself with
that path, where the shell shows "you are back, repeat the action"; it never
says "verified", because it cannot know whether the next request will pass.
With `result=failed` or `result=rate_limited` it stays, with an alert and a
"Go back" link. `Retry-After` does not survive the browser's `303`, so the
rate-limit message names no number of seconds.

**The two step-up events.**

- `auth.security.step_up_succeeded` is now also emitted by a successful
  re-authorization callback, with `tayzu.auth.method` `visma_connect` and the
  actor (and, when the session has an active organization, the tenant) of the
  session the `state` is bound to. `emitStepUpSucceeded` takes the method as a
  parameter instead of always writing `local`.
  With `visma_connect` it means "the Visma Connect re-authorization returned"
  (Q99): the callback stores the new ID token, and the step-up check then
  validates its `auth_time`, `acr`, `amr` and `sid` on the retried call. A token
  that fails that check is logged as `auth.security.step_up_insufficient`, so a
  `step_up_succeeded` followed by `step_up_insufficient` is a returned
  re-authorization that did not meet the step-up rules.
- `auth.security.reauthorization_failed` (WARN, new in `003`, Q29, Q57) is
  emitted by a failed callback, with `tayzu.auth.reauthorization.reason`
  `invalid_state` or `exchange_failed`. It carries no tenant, because an
  unknown state is bound to none.

Neither event carries a code, a `state`, a token or a claim. Both emitters live
in `packages/auth/src/step-up-telemetry.ts`, and both names are declared in the
`@tayzu/auth` and `@tayzu/authz` contracts.

#### Page rules met

Design D11's page rules, and the parts of D15 that concern authentication, as
built and tested:

- **The tenant comes from the session.** No page sends a `tenantId`, an
  organization id or an actor, and there is no organization switcher.
- **No submit without a user action**, on every authentication page.
  `/accept-invitation` does not even read `GET /v1/me` before the user picks
  "I already have an account" (Q79).
- **Fragments.** `/reset-password` and `/accept-invitation` read their
  fragment before the first render, remove it with `history.replaceState`
  before any request, and keep the values in component state only (never
  storage, the URL, the query cache or a log). A missing or malformed fragment
  shows the same invalid-link message as a refused one.
- **`Referrer-Policy: no-referrer`** on every response, and **no third-party
  request** of any kind (the CSP and the e2e network check).
- **Secrets stay in memory.** Passwords use `autocomplete="current-password"`
  or `"new-password"` and are cleared after each submit. The TOTP URI, the
  secret and the backup codes of `/mfa/enrol` live only in component state and
  are dropped when the page is left.
- **Uniform messages.** Sign-in shows one failure message for every reason
  but a rate limit (which names the seconds from `Retry-After`); the forgot
  password page shows the same message for every answer but a rate limit; the
  link pages show one invalid-link message for every refusal. Server
  `message` text is never shown, except a password-policy rule, mapped to its
  localized name.
- **No open redirect.** The Visma Connect sign-in posts `callbackURL: "/"` and
  `errorCallbackURL: "/sign-in?error=sso"`, and follows the returned URL only
  if it is an absolute `https:` URL, after a click. `returnTo` and the stored
  step-up path are accepted only as a signed-in in-app route.
- **The session cookie stays HTTP-only.** No code reads `document.cookie`
  (lint-enforced), and sign-out clears the query cache and the session-bound
  stores whatever `/api/auth/sign-out` answers.

They are asserted over HTTP by `apps/api/src/web-page-rules.http.int.test.ts`
and in the browser by `apps/web/e2e/links.spec.ts`, `sign-in.spec.ts`,
`step-up.spec.ts` and `sso.spec.ts`.

## Resource kinds

Cerbos knows sixteen fixed resource kinds (constants in
`packages/authz/src/resource-kinds.ts`). Blueprints do not get a kind each:
the blueprint is an attribute of the entity resource. Change
[`043-identity-lifecycle-and-org-admin`](../../openspec/changes/archive/2026-10-14-043-identity-lifecycle-and-org-admin/design.md)
(D3) added `service_account` and `credential`, change `045` (D6) added
`organization`, and change `047` (D7) added `blueprint_layout`, `saved_view` and
`organization_appearance`. Change `004` (D9) added `integration`, and change
`006` (D6, D12) `workflow`, `workflow_run` and `workflow_secret`, `055` (D1) `workflow_input`, and `012` (D6) `scorecard`,
`013` (D6) `scorecard_group`, `057` (D5) `scorecard_exception`, and `015` (D4) `audit_log`.

| Kind                      | What it stands for                                                              | Attributes sent to Cerbos                                                                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalog_blueprint`       | A blueprint (a tenant-defined type)                                             | `tenantId`                                                                                                                                                                                                                                                             |
| `catalog_entity`          | An entity of any blueprint                                                      | `tenantId`, `blueprintId`, `ownerTeam` (absent when the entity has no owner, never null), `createdBy`, `locked`. A write also sends `isListed`, and with [a list](entity-permissions.md) `permittedRoles`, `permittedTeams`, `namedUser` and `permitsOwner` (`014` D3) |
| `team`                    | A team (the `_team` system blueprint)                                           | `tenantId`                                                                                                                                                                                                                                                             |
| `user`                    | A user (the `_user` system blueprint)                                           | `tenantId`. The identity operations also send `accountKind`, and `portRole` and `moderatedBlueprints` when they are known                                                                                                                                              |
| `service_account`         | A service account (a `_user` of `accountKind` `service`)                        | `tenantId`, `accountKind` (always `service` for a valid target)                                                                                                                                                                                                        |
| `credential`              | An organization API credential (a Better Auth `apikey`)                         | `tenantId`                                                                                                                                                                                                                                                             |
| `organization`            | The organization (the tenant) itself                                            | `tenantId` (always the host tenant)                                                                                                                                                                                                                                    |
| `blueprint_layout`        | The page layout of one blueprint                                                | `tenantId`, `blueprintId`                                                                                                                                                                                                                                              |
| `saved_view`              | A saved view of one blueprint                                                   | `tenantId`, `blueprintId`, `visibility` (`personal` or `shared`), `viewOwnerId` (personal views only). `views.list` sends no view attribute.                                                                                                                           |
| `organization_appearance` | The name, icon and announcement of the organization                             | `tenantId`                                                                                                                                                                                                                                                             |
| `scorecard`               | A [scorecard](scorecards.md) of one blueprint                                   | `tenantId`, `blueprintId`. The list of every blueprint sends no `blueprintId`.                                                                                                                                                                                         |
| `scorecard_group`         | A [group of scorecards](scorecards.md#the-same-standard-for-several-blueprints) | `tenantId`. The list sends `_` as the identifier.                                                                                                                                                                                                                      |
| `scorecard_exception`     | More time for [one rule of one entity](scorecards.md#an-exception)              | `tenantId`, `blueprintId`, `isAsker` (who asked, or the person for whom an agent asked) and `deciderType` (the type of the actor, to decide). `list` sends only the first two.                                                                                         |
| `audit_log`               | [Who changed what](audit-log.md) in the organization. One for each organization | `tenantId`                                                                                                                                                                                                                                                             |
| `integration`             | The connection of the organization with an external service                     | `tenantId`                                                                                                                                                                                                                                                             |
| `workflow`                | A workflow, and for `execute` one of its manual triggers                        | `tenantId`. `execute` also sends `executeRoles`, `executeTeams` and `namedUser` (whether the trigger names the caller), and `policyMatched` (`055` D5)                                                                                                                 |
| `workflow_run`            | A run of a workflow                                                             | `tenantId`. `view` also sends `launchedByCaller`                                                                                                                                                                                                                       |
| `workflow_input`          | A step that asks people                                                         | `tenantId`. `respond` also sends `respondRoles`, `respondTeams`, `namedUser`, `causedByCaller` (false when the step allows it) and `responderType`                                                                                                                     |
| `workflow_secret`         | A secret of the workflows, and the key that signs their webhooks                | `tenantId`                                                                                                                                                                                                                                                             |

For the identity kinds the attributes describe the target, resolved on the
server (D14): `tenantId` is the target's real tenant, never the caller's
echoed back. The resource id is opaque: the literal `new` for `invite`,
`users.create`, `serviceAccounts.create` and `credentials.create`, the
literal `list` for `credentials.list`, the invitation id for cancel and
resend, the Better Auth user id (or the `svc-…` identifier of a service
account) for a status change, a service-account deletion and an SSO link or
unlink, the `apikey` id for rotate and revoke, and the host tenant id for
`identity.organization.delete`, which resolves with no lookup and never from
input. An email is never a
resource id, so it never reaches Cerbos's decision log. The resource id of a
layout is the blueprint identifier, the one of a view is its UUID, and the one of
the appearance is a literal. For a view, the blueprint, the visibility and the
owner come from the stored row, never from the request.

The principal carries `tenantId`, `roles`, `teams` and `moderatedBlueprints`.
`resolveContext` fills it, and nothing else does for a request. The integrations
worker builds the one of an [integration](../integrations/README.md#who-writes) from its stored row, and the workflows worker the one of a
[workflow](../workflows/README.md#as-whom-it-writes), which moderates only the blueprints that its
definition names. A missing or empty principal is a
deny, never a default role.

For a session, the context also has `principal.userIdentifier`, the identifier
of the caller's `_user` entity. A filter reads it for "me"
([Search and query](search-and-query.md)). It is an email, so it never goes to
Cerbos or to telemetry, and it is not a permission. A machine credential never
has one.

## Role and ownership model

### Roles

| Cerbos role | Source                                             | Notes                                                   |
| ----------- | -------------------------------------------------- | ------------------------------------------------------- |
| `admin`     | Better Auth `owner` or `admin`                     | May do everything on every kind, inside its own tenant. |
| `member`    | Better Auth `member`, and every machine credential | The baseline. Machine credentials are never `admin`.    |

**Moderator is not a role.** A principal moderates a blueprint when that
blueprint's identifier is in the principal's `moderatedBlueprints`, a list on
its `_user` entity. It is a per-blueprint grant.

**Team ownership** is resolved by the catalog service, not by Cerbos, before
each check. An entity's effective owner team is `None`, its own team relation
(`Direct`), or a team read along the blueprint's declared relation chain
(`Inherited`). If a blueprint has both, `Direct` wins. An owner that is not one
team of `_team` counts as a team that nobody belongs to, never as `None`
(`053` D6). Who is in a team, and who may change it, is in [Teams](teams.md).

### Policies

Role policies are a **ceiling**: an action reaches a principal only if the
role policy allows it and a resource-policy rule grants it. See
[ADR-0013](../adr/0013-cerbos-as-sole-authorization-engine.md). Each resource
policy starts with an explicit deny when `R.attr.tenantId != P.attr.tenantId`,
and imports the `same_tenant` derived role, so a rule that forgets a tenant
check still cannot cross tenants. Tenancy is a plain attribute, not a Cerbos
scope ([ADR-0015](../adr/0015-cerbos-dynamic-context-not-scoped-policies.md)).

| Kind                      | `admin`                                                                                                            | `member`                                                                                                                                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalog_blueprint`       | All                                                                                                                | `view`, `list`                                                                                                                                                                                                                                                                                                |
| `catalog_entity`          | All                                                                                                                | `view`, `list` on every entity of the tenant. `create` and `update` when the entity has no owner team. `delete` only where `createdBy` is the principal. Everything the derived roles below add. All of this while the blueprint has no list for the action: with [one](entity-permissions.md), who is in it. |
| `team`                    | All                                                                                                                | `view`, `list`                                                                                                                                                                                                                                                                                                |
| `user`                    | All                                                                                                                | `view`, `list`                                                                                                                                                                                                                                                                                                |
| `service_account`         | All                                                                                                                | None                                                                                                                                                                                                                                                                                                          |
| `credential`              | All                                                                                                                | None                                                                                                                                                                                                                                                                                                          |
| `organization`            | `delete`                                                                                                           | None                                                                                                                                                                                                                                                                                                          |
| `blueprint_layout`        | All                                                                                                                | `view`. `update` and `delete` on a blueprint they moderate.                                                                                                                                                                                                                                                   |
| `saved_view`              | `list`. All on shared views and on their own personal ones.                                                        | `list`. `view` on shared views, and all on their own personal ones. All on the shared views of a blueprint they moderate.                                                                                                                                                                                     |
| `organization_appearance` | `view`, `update`                                                                                                   | `view`                                                                                                                                                                                                                                                                                                        |
| `scorecard`               | All                                                                                                                | `list`, `view`. `create`, `update` and `delete` on a blueprint they moderate. Not for the workers, which have no role `member`.                                                                                                                                                                               |
| `scorecard_group`         | All                                                                                                                | `list`, `view`, also for a moderator. Not for the workers.                                                                                                                                                                                                                                                    |
| `scorecard_exception`     | `list`. `approve`, `reject` and `revoke` as a person, never of what they asked for. `withdraw` what they asked for | On a blueprint they moderate, the same as an administrator. `withdraw` what they asked for. Not for the workers.                                                                                                                                                                                              |
| `audit_log`               | `view`                                                                                                             | None, and none for a moderator                                                                                                                                                                                                                                                                                |
| `integration`             | `list`, `view`, `create`, `update`, `sync`, `delete`                                                               | None                                                                                                                                                                                                                                                                                                          |
| `workflow`                | All                                                                                                                | `list`. `execute` when the trigger names their role, one of their teams or them, and its policy matches                                                                                                                                                                                                       |
| `workflow_run`            | All                                                                                                                | `list`. `view` when they launched it                                                                                                                                                                                                                                                                          |
| `workflow_input`          | `list`. `respond` as a member, and never by being one                                                              | `list`. `respond` when the step names their role, one of their teams or them, they are a person, and they did not cause the run                                                                                                                                                                               |
| `workflow_secret`         | All                                                                                                                | None                                                                                                                                                                                                                                                                                                          |

The new content of change 043 on `user` is two explicit `EFFECT_DENY` rules
(an allow cannot narrow the admin's `*`): `updateStatus` is denied when the
target is the caller (`R.id == P.id`), and every action is denied on a
service account whose resulting `portRole` is not `member` or whose
`moderatedBlueprints` is not empty. `service_account` denies every action
unless the resolved target's `accountKind` is `service`, so a route of that
kind can never act on a human. Both new policies carry the explicit
cross-tenant deny of every resource policy.

Change 045 adds `organization` with the single action `delete`, admin only.
`policies/role_policies/admin.yaml` lists the kind with `delete` alone, and
`member.yaml` does not list it, so every action stays denied to a member.
`policies/resource_policies/organization.yaml` starts with the explicit
cross-tenant deny, imports `same_tenant` and allows `delete` to that derived
role only when the principal has the `admin` role. It reads no other attribute.

Change 047 adds the three kinds that decide how the catalog looks, never who can
read it. A personal view is closed to everyone but its owner, administrators
included: the query leaves it out first, so the answer is `CATALOG_NOT_FOUND`,
and Cerbos repeats the rule. Cerbos compares the id of the owner only. The type of
the owner is compared in the query, because the principal has no actor type.
No step-up applies: none of these operations gives access or
destroys catalog data ([ADR-0033](../adr/0033-catalog-customization-storage.md)).

Derived roles on `catalog_entity`. `moderates_blueprint` is also used by
`blueprint_layout` and, for shared views, by `saved_view`:

| Derived role          | Condition                                                              | Grants                                                 |
| --------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------ |
| `owning_team_member`  | The entity's `ownerTeam` is in the principal's `teams`                 | `view`, `update`, `create`. The last two, with no list |
| `moderates_blueprint` | The entity's `blueprintId` is in the principal's `moderatedBlueprints` | Every action the role ceiling allows                   |

Two dynamic attribute rules are worked examples of the same pattern:

- **Grant.** A member may `delete` an entity whose `createdBy` is their own
  id, although the member role alone does not grant `delete`.
- **Deny.** A non-admin may not `update` an entity whose `locked` is `true`, nor change a value with a
  list in it (`set_value`). This covers `update`, upsert and status writes. An admin still can.

The policy of `catalog_entity` has a name in each rule, which Cerbos gives with its decision. It is the reason that
["Check a person"](entity-permissions.md#in-the-app) shows. A request that does not say whether there is a list
(`isListed`) is denied to a member.

A Cerbos evaluation error denies the action (`strictEvaluation: true`), so
the system fails closed rather than open. Policies are compiled and tested
with `pnpm policy:compile`, and every policy change is a Checkpoint 3 review.

### Action each operation asks for

| Operation                                                            | Kind                      | Cerbos action                                                                                    |
| -------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------ |
| `blueprints.create`                                                  | `catalog_blueprint`       | `create`                                                                                         |
| `blueprints.get`                                                     | `catalog_blueprint`       | `view`                                                                                           |
| `blueprints.list`                                                    | `catalog_blueprint`       | `list`                                                                                           |
| `blueprints.update`                                                  | `catalog_blueprint`       | `update`                                                                                         |
| `blueprints.delete`                                                  | `catalog_blueprint`       | `delete`                                                                                         |
| `blueprintPermissions.get`, `.set`, `.explain`                       | `catalog_blueprint`       | `manage_permissions`                                                                             |
| `entities.create`                                                    | `catalog_entity`          | `create`                                                                                         |
| `entities.get`, `entities.listRelated`                               | `catalog_entity`          | `view`                                                                                           |
| `entities.list`                                                      | `catalog_entity`          | `list` (a query plan folded into the tenant-scoped query)                                        |
| `entities.upsert`, `entities.writeStatus`                            | `catalog_entity`          | `update`, and `set_value` for each value with a [list](entity-permissions.md) that changes       |
| `entities.delete`                                                    | `catalog_entity`          | `delete`. With `detachReferences`, also `update` or `set_value` on each entity that points to it |
| `layouts.get`                                                        | `blueprint_layout`        | `view`                                                                                           |
| `layouts.set`                                                        | `blueprint_layout`        | `update`                                                                                         |
| `layouts.reset`                                                      | `blueprint_layout`        | `delete`                                                                                         |
| `views.list`                                                         | `saved_view`              | `list`                                                                                           |
| `views.create`                                                       | `saved_view`              | `create`                                                                                         |
| `views.get`                                                          | `saved_view`              | `view`                                                                                           |
| `views.update`                                                       | `saved_view`              | `update`                                                                                         |
| `views.delete`                                                       | `saved_view`              | `delete`                                                                                         |
| `scorecards.list`                                                    | `scorecard`               | `list`                                                                                           |
| `scorecards.get`                                                     | `scorecard`               | `view`                                                                                           |
| `scorecards.create`, `scorecards.update`, `scorecards.delete`        | `scorecard`               | `create`, `update`, `delete`                                                                     |
| `scorecards.summary`, `scorecards.levels`                            | `catalog_entity`          | `list` (a query plan), and `view` on each `scorecard`                                            |
| `scorecards.ofEntity`                                                | `catalog_entity`          | `view`, and `view` on each `scorecard`                                                           |
| `scorecardGroups.list`, `.get`                                       | `scorecard_group`         | `list`, `view`                                                                                   |
| `scorecardGroups.create`, `.update`, `.delete`                       | `scorecard_group`         | `create`, `update`, `delete`                                                                     |
| `ruleDeadlines.ofEntity`                                             | `catalog_entity`          | `view`, and `view` on each `scorecard`                                                           |
| `ruleDeadlines.list`                                                 | `catalog_entity`          | `list` (a query plan), and `view` on the `scorecard`                                             |
| `ruleExceptions.ask`                                                 | `catalog_entity`          | `update`                                                                                         |
| `ruleExceptions.list`                                                | `scorecard_exception`     | `list`, and `list` (a query plan) on `catalog_entity`                                            |
| `ruleExceptions.waiting`                                             | `scorecard_exception`     | `approve` on each one that waits, and `list` (a query plan) on `catalog_entity`                  |
| `ruleExceptions.withdraw`, `.approve`, `.reject`, `.revoke`          | `scorecard_exception`     | The same names, and `view` on the `catalog_entity`                                               |
| `auditLog.list`                                                      | `audit_log`               | `view`                                                                                           |
| `auditLog.ofEntity`                                                  | `catalog_entity`          | `view`. For a `_user`, `view` on `audit_log`                                                     |
| `appearance.get`                                                     | `organization_appearance` | `view`                                                                                           |
| `appearance.set`                                                     | `organization_appearance` | `update`                                                                                         |
| `teams.create`                                                       | `team`                    | `create`                                                                                         |
| `teams.update`                                                       | `team`                    | `update`                                                                                         |
| `teams.delete`                                                       | `team`                    | `delete`                                                                                         |
| `teams.addMember`, `teams.removeMember`                              | `team`                    | `updateMembers`                                                                                  |
| `integrations.list`                                                  | `integration`             | `list`                                                                                           |
| `integrations.get`, `integrations.listRuns`                          | `integration`             | `view`                                                                                           |
| `integrations.startConnection`, `integrations.finishConnection`      | `integration`             | `create`                                                                                         |
| `integrations.updateMapping`                                         | `integration`             | `update`                                                                                         |
| `integrations.sync`, `integrations.acceptDeletions`                  | `integration`             | `sync`                                                                                           |
| `integrations.disconnect`                                            | `integration`             | `delete`                                                                                         |
| `workflows.list`                                                     | `workflow`                | `list`, then `execute` or `view` for each                                                        |
| `workflows.get`                                                      | `workflow`                | `view`                                                                                           |
| `workflows.create`, `workflows.update`, `workflows.delete`           | `workflow`                | `create`, `update`, `delete`                                                                     |
| `workflows.run`                                                      | `workflow`                | `execute`                                                                                        |
| `workflows.listRuns`, `workflows.getRun`                             | `workflow_run`            | `list`, `view`                                                                                   |
| `workflowInputs.list`, `workflowInputs.respond`                      | `workflow_input`          | `list`, then `respond` for each; `respond`                                                       |
| `workflowSecrets.list`, `workflowSecrets.delete`                     | `workflow_secret`         | `list`, `delete`                                                                                 |
| `workflowSecrets.set`, `workflowSecrets.rotateSigningKey`            | `workflow_secret`         | `set`                                                                                            |
| `identity.users.create`                                              | `user`                    | `create`                                                                                         |
| `identity.users.invite`                                              | `user`                    | `invite`                                                                                         |
| `identity.users.cancelInvitation`, `identity.users.resendInvitation` | `user`                    | `invite`                                                                                         |
| `identity.users.setStatus`                                           | `user`                    | `updateStatus`                                                                                   |
| `identity.users.linkSsoAccount`, `identity.users.unlinkSsoAccount`   | `user`                    | `update`                                                                                         |
| `identity.users.resetMfa`                                            | `user`                    | `resetMfa`                                                                                       |
| `identity.serviceAccounts.create`                                    | `service_account`         | `create`                                                                                         |
| `identity.serviceAccounts.delete`                                    | `service_account`         | `delete`                                                                                         |
| `identity.credentials.list`                                          | `credential`              | `list`                                                                                           |
| `identity.credentials.create`                                        | `credential`              | `create`                                                                                         |
| `identity.credentials.rotate`                                        | `credential`              | `rotate`                                                                                         |
| `identity.credentials.revoke`                                        | `credential`              | `revoke`                                                                                         |
| `identity.organization.delete`                                       | `organization`            | `delete`                                                                                         |

The identity actions are all gated to the `admin` role. The public
invitation acceptance and the two password-reset routes are not `identity.*`
procedures and have no Cerbos check: they authenticate by the invitation or
reset token (changes 043 D4 and 044 D2).

The `identity.*` procedures are called in-process. Their routes are mounted
over HTTP only when `MOUNT_IDENTITY_ROUTES` is `true` (off by default, 043
D15). Where an operation names an entity the caller cannot read, the error
lists only the readable identifiers and rolls the rest into a `+N not
visible` count.

## Error codes

| Code                       | HTTP | Meaning                                                                                                                                               |
| -------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CATALOG_CONTEXT_REQUIRED` | 401  | No valid context was established: no or invalid credential, no active organization, a failed membership re-check, or a revoked or unverifiable token. |
| `AUTH_FORBIDDEN`           | 403  | Cerbos denied the action inside the caller's own tenant.                                                                                              |
| `AUTH_STEP_UP_REQUIRED`    | 403  | The action needs a fresh MFA verification, or a fresh Visma Connect re-authorization for a session it established.                                    |
| `AUTH_INVALID_CREDENTIALS` | 401  | The machine-token exchange rejected the client id and secret. Unknown, wrong and revoked look the same.                                               |
| `AUTH_RATE_LIMITED`        | 429  | A rate limit was exceeded. The response carries `Retry-After`.                                                                                        |
| `AUTH_SSO_REJECTED`        | 401  | A Visma Connect sign-in failed. One identical response for an unlinked account, a `state` mismatch and an invalid token.                              |
| `CATALOG_NOT_FOUND`        | 404  | The target does not exist, **or belongs to another tenant**. The two are indistinguishable.                                                           |

An in-tenant deny (`AUTH_FORBIDDEN`) is deliberately different from a
cross-tenant access (`CATALOG_NOT_FOUND`), so denies stay visible in the
audit trail without confirming that another tenant's data exists. The
catalog's own codes (`CATALOG_VALIDATION_FAILED`, `CATALOG_ALREADY_EXISTS`
and the rest) are listed in [Catalog core](catalog-core.md#errors). Any error
that has no table code becomes a generic `INTERNAL` (500) with no detail.

## Telemetry

The executable mirror of the contract below is
`packages/authz/src/telemetry/contract.ts`, checked by its `contract.test.ts`
and exercised by `pnpm otel-smoke-check`. `@tayzu/auth` keeps its own,
narrower `packages/auth/src/telemetry/contract.ts` for the signals it emits
itself. The catalog's own signals are in [Catalog core](catalog-core.md#telemetry).

Forbidden on every signal: property values, titles, descriptions, validation
messages and SQL bind values, plus client secrets, access, session and ID
tokens, TOTP and backup codes, the Visma Connect `sub` and `sid`, and the
caller's email address and IP address, in raw, hashed or partial form.
Attributes are closed enums or shared keys, and identifiers are never metric
attributes.

### Spans

| Span                               | When                                                          | Required attributes                               | Conditional attributes                  |
| ---------------------------------- | ------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------- |
| `authz.check`                      | Child of every catalog operation span, before the transaction | `tayzu.authz.resource.kind`, `tayzu.authz.action` | `tayzu.authz.cerbos.call_id`            |
| `authz.plan`                       | Child, for `entities.list` only                               | `tayzu.authz.resource.kind`                       | `tayzu.authz.plan.kind`                 |
| `auth.token.exchange`              | Machine-token exchange                                        | `tayzu.auth.credential.kind`                      | none                                    |
| `auth.session.step_up_check`       | A `user` actor invokes an `x-tayzu-risk: high` operation      | `tayzu.auth.method`                               | `tayzu.auth.step_up.fresh`              |
| `auth.sso.callback`                | Every Visma Connect callback request                          | `tayzu.auth.method`                               | `tayzu.auth.sso.outcome`                |
| `auth.backchannel_logout.received` | Every back-channel logout request                             | none                                              | `tayzu.auth.backchannel_logout.outcome` |

### Metrics

| Metric                                 | Instrument, unit      | Allowed attributes                                                                           | Purpose                                                                                 |
| -------------------------------------- | --------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `tayzu.authz.decisions`                | Counter, `{decision}` | `tayzu.tenant.id`, `tayzu.authz.resource.kind`, `tayzu.authz.action`, `tayzu.authz.decision` | Authorization volume and deny rate                                                      |
| `tayzu.authz.check.duration`           | Histogram, `s`        | `tayzu.authz.resource.kind`                                                                  | Cerbos call latency                                                                     |
| `tayzu.auth.session.events`            | Counter, `{event}`    | `tayzu.auth.event`                                                                           | Authentication security signal                                                          |
| `tayzu.auth.mfa.events`                | Counter, `{event}`    | `tayzu.auth.event`                                                                           | MFA usage and failure signal                                                            |
| `tayzu.auth.step_up.required`          | Counter, `{event}`    | `tayzu.catalog.operation`                                                                    | Step-up friction signal                                                                 |
| `tayzu.auth.token.exchanges`           | Counter, `{exchange}` | `tayzu.auth.credential.kind`, `tayzu.auth.exchange.outcome`                                  | Machine-credential usage and abuse signal                                               |
| `tayzu.auth.rate_limit.events`         | Counter, `{event}`    | `tayzu.auth.rate_limit.scope`                                                                | Pre-authentication brute-force signal                                                   |
| `tayzu.auth.token.revocation_checks`   | Counter, `{check}`    | `tayzu.auth.credential.kind`, `tayzu.auth.revocation.result`                                 | Revocation-check volume and fail-closed signal                                          |
| `tayzu.auth.sso.events`                | Counter, `{event}`    | `tayzu.auth.event`                                                                           | Visma Connect sign-in volume and rejection signal                                       |
| `tayzu.auth.account_link.events`       | Counter, `{event}`    | `tayzu.auth.event`, `tayzu.auth.link.actor`                                                  | Account-linking audit signal                                                            |
| `tayzu.audit.write_failures`           | Counter, `{failure}`  | `tayzu.tenant.id`, `tayzu.audit.kind`                                                        | [A record of the audit log](audit-log.md#when-a-record-is-missing) that was not written |
| `tayzu.auth.backchannel_logout.events` | Counter, `{event}`    | `tayzu.auth.backchannel_logout.outcome`                                                      | Back-channel logout volume and replay signal                                            |

Values of the closed enums: `tayzu.authz.decision` is `allow` or `deny`.
`tayzu.auth.method` is `local` or `visma_connect`. `tayzu.auth.rate_limit.scope`
is `sign_in`, `two_factor_verify` or `token_exchange`, plus the six values
change 043 adds (see [Amendments by change 043](#amendments-by-change-043))
and the two of change 048 (see
[Production-hardening signals](#production-hardening-signals-change-048)).
`tayzu.auth.backchannel_logout.outcome` is `revoked`, `replay`, `invalid` or
`no_match`. `tayzu.auth.link.actor` is `self` or `admin`.
`tayzu.auth.credential.kind` is `integration` or `agent`.

### Log events

| Event                                       | Severity | Attributes                                                                                                 | Purpose                                                             |
| ------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `auth.security.login_succeeded`             | INFO     | `tayzu.actor.id`, `tayzu.tenant.id` when the session has an active organization                            | Authentication audit trail                                          |
| `auth.security.step_up_succeeded`           | INFO     | `tayzu.tenant.id`, `tayzu.actor.id`, `tayzu.auth.method` (`local`, or `visma_connect` since `003`)         | A fresh step-up verification on an existing session, not a login    |
| `auth.internal_error`                       | ERROR    | `error.type`, `db.response.status_code` (SQLSTATE) when present                                            | An unmapped error, sanitized: no message, stack text or bind values |
| `auth.security.login_failed`                | WARN     | `tayzu.auth.failure_reason`                                                                                | Brute-force and misuse signal                                       |
| `auth.security.session_revoked`             | INFO     | `tayzu.tenant.id`, `tayzu.actor.id`, `tayzu.auth.revocation.reason`                                        | Session revocation audit trail                                      |
| `catalog.security.authz_denied`             | WARN     | `tayzu.tenant.id`, `tayzu.actor.type`, `tayzu.actor.id`, `tayzu.authz.resource.kind`, `tayzu.authz.action` | Tells a Cerbos deny apart from a validation error or a not-found    |
| `auth.security.step_up_required`            | WARN     | `tayzu.tenant.id`, `tayzu.actor.id`, `tayzu.catalog.operation`                                             | High-risk operation friction and misuse                             |
| `auth.security.step_up_insufficient`        | WARN     | `tayzu.tenant.id`, `tayzu.actor.id`, `tayzu.auth.method`                                                   | A Visma Connect re-authorization did not meet the threshold         |
| `auth.security.token_exchange_failed`       | WARN     | `tayzu.auth.credential.kind`                                                                               | Machine-credential abuse signal                                     |
| `auth.security.revoked_token_rejected`      | WARN     | `tayzu.tenant.id`, `tayzu.auth.credential.kind`                                                            | Confirms revocation reaches an already-issued token                 |
| `auth.security.rate_limited`                | WARN     | `tayzu.auth.rate_limit.scope`                                                                              | Pre-authentication brute-force signal, no IP or email               |
| `auth.security.sso_sign_in_failed`          | WARN     | `tayzu.auth.failure_reason`                                                                                | Why a Visma Connect sign-in was rejected, internally only           |
| `auth.security.account_linked`              | INFO     | `tayzu.tenant.id`, `tayzu.actor.id`, `tayzu.auth.link.actor`                                               | Account-linking audit trail                                         |
| `catalog.audit.write_failed`                | ERROR    | `tayzu.tenant.id`, `tayzu.audit.kind`                                                                      | The same failure, with no name or email                             |
| `auth.security.account_unlinked`            | INFO     | `tayzu.tenant.id`, `tayzu.actor.id`, `tayzu.auth.link.actor`                                               | Account-linking audit trail                                         |
| `auth.security.backchannel_logout_received` | INFO     | `tayzu.auth.backchannel_logout.outcome`                                                                    | Back-channel logout audit trail, no `sub`, `sid` or session id      |
| `auth.security.reauthorization_failed`      | WARN     | `tayzu.auth.reauthorization.reason` (`invalid_state`, `exchange_failed` or `session_mismatch`)             | A failed Visma Connect re-authorization callback (`003`), no tenant |

`tayzu.auth.failure_reason` is `bad_credentials`, `mfa_failed` or
`account_disabled` on `login_failed`, and `sso_unlinked`, `sso_state_mismatch`
or `sso_token_invalid` on `sso_sign_in_failed`. It is the only place the real
cause of an SSO rejection is recorded, because the HTTP response never says.

`tayzu.auth.reauthorization.reason` is `invalid_state` (an unknown, expired,
consumed or corrupt `state`, a missing or non-string `code` or `state`, or a
session gone by callback time, all refused before any exchange) or
`exchange_failed` (the token exchange failed, or storing its result did), or,
since `048`, `session_mismatch` (the callback's session cookie is not the
session that started the re-authorization). See
[Step-up in the web app](#step-up-in-the-web-app-change-003).

`tayzu.auth.revocation.reason` is `password_change` or `admin_action` as
`002` declares them, plus `sso_link_shed` (see below).

Every log event above, and the catalog's own `catalog.security.*` events,
must never be sampled, filtered or dropped by a downstream pipeline.

### Amendments by change 043

Change 043 amends two closed enums that `002` declared. Neither executable
telemetry contract enumerates the values (the authz contract lists attribute
keys only), so no contract assertion changes. The values are listed in
`IDENTITY_ATTRIBUTE_VALUES` of the identity contract module and in the
`RateLimitScope` union of `packages/auth/src/rate-limit/pre-auth-rate-limit.ts`.

**Rate-limit scope.** `tayzu.auth.rate_limit.scope` was the closed three-value
enum `sign_in`, `two_factor_verify`, `token_exchange`. It gains six values:

| Scope                      | Limits                                             |
| -------------------------- | -------------------------------------------------- |
| `invitation_accept`        | The public invitation acceptance route             |
| `invitation_tenant`        | Invitations created or resent per tenant           |
| `invitation_recipient`     | Invitations sent to one recipient                  |
| `notice_tenant`            | Admin-accepted notices sent per tenant             |
| `notice_recipient`         | Admin-accepted notices sent to one recipient       |
| `reauthorization_callback` | The public Visma Connect re-authorization callback |

The generic helper reports a bucket denial on `002`'s existing
`tayzu.auth.rate_limit.events` metric and `auth.security.rate_limited` log
event with the new scope as the attribute value. There is no new instrument.
The invitation caps also log `catalog.security.invitation_rate_limited`
(below). A bucket key is stored only as a SHA-256 hash, the new `tenant` key
kind included.

**Session revocation reason.** `auth.security.session_revoked` declared the
closed two-value reason `password_change` and `admin_action`. It gains
`sso_link_shed`. `@tayzu/auth` now exports `emitSessionRevoked` with the
reason as a parameter. `002`'s code only ever emitted `password_change`; since
change 043 `identity.users.setStatus` emits `admin_action`, and the SSO link
shed and an admin unlink emit `sso_link_shed`.

### Identity lifecycle signals (change 043)

The names below live in the identity contract module
`packages/auth/src/telemetry/identity-contract.ts`, not in
`packages/auth/src/telemetry/contract.ts` (change 043, Resolved decision Q74):
the older file must equal the authz contract's `auth.*` subset and contain no
`catalog.` name. `otel-smoke-check` imports both modules. The tracer and meter
scope is `@tayzu/auth`. `apps/api` creates every span, counter and event
through helpers that `@tayzu/auth` exports. `catalog.security.authz_denied`
and `tayzu.authz.decisions` are reused from the tables above, and the identity
router now emits them on every Cerbos decision.

Forbidden here, as on every signal: invited emails, invitation tokens,
credential names and secrets, and the SSO `sub`. A `svc-…` identifier is the
account's opaque id and is allowed in the identity signals.

#### Identity spans

All are `INTERNAL`, one per operation.

| Span                              | When               | Required attributes                                                                                                     |
| --------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `identity.invitation.create`      | Operation          | `tayzu.identity.invitation.id`, `tayzu.identity.invitation.role`                                                        |
| `identity.invitation.accept`      | Operation          | `tayzu.identity.invitation.id`                                                                                          |
| `identity.invitation.cancel`      | Operation          | `tayzu.identity.invitation.id`, `tayzu.identity.invitation.reason`                                                      |
| `identity.invitation.resend`      | Operation          | `tayzu.identity.invitation.id`                                                                                          |
| `identity.user.set_status`        | Operation          | `tayzu.identity.user.status.from`, `tayzu.identity.user.status.to`                                                      |
| `identity.service_account.create` | Operation          | `tayzu.identity.service_account.id`                                                                                     |
| `identity.service_account.delete` | Operation          | `tayzu.identity.service_account.id`                                                                                     |
| `identity.credential.list`        | Operation          | `tayzu.identity.credential.count`                                                                                       |
| `identity.credential.create`      | Operation          | `tayzu.identity.credential.kind`                                                                                        |
| `identity.credential.rotate`      | Operation          | `tayzu.identity.credential.kind`                                                                                        |
| `identity.credential.revoke`      | Operation          | `tayzu.identity.credential.kind`                                                                                        |
| `identity.user.reconcile`         | Maintenance script | `tayzu.tenant.id`, `tayzu.identity.operator.id`, `tayzu.identity.reconcile.created`, `tayzu.identity.reconcile.orphans` |
| `identity.session.me`             | Route (`003`)      | `tayzu.identity.session.gate`; `tayzu.tenant.id` when the session resolves                                              |

`tayzu.identity.invitation.id` is the constant `invalid` on
`identity.invitation.accept` for an id that fails its shape or length check.
`tayzu.identity.invitation.path` (`new_account` or `existing_account`) is a
conditional attribute of `identity.invitation.accept`.

`identity.session.me` (`003` D8) is the span of `GET /v1/me`, in the same
identity contract module. `tayzu.identity.session.gate` is `none`,
`password_change_required`, `password_expired`, `mfa_enrolment_required` or
`unauthenticated` (every uniform `401`). It never carries the user's name or
email or the organization's name.

#### Identity metrics

| Metric                                | Instrument, unit        | Allowed attributes                                                                        | Purpose                                 |
| ------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------- |
| `tayzu.identity.invitations`          | Counter, `{invitation}` | `tayzu.tenant.id`, `tayzu.identity.invitation.mutation`                                   | Invitation funnel                       |
| `tayzu.identity.user_status_changes`  | Counter, `{change}`     | `tayzu.tenant.id`, `tayzu.identity.user.status.to`, `tayzu.actor.type`                    | Lifecycle churn                         |
| `tayzu.identity.service_accounts`     | Counter, `{account}`    | `tayzu.tenant.id`, `tayzu.identity.service_account.mutation`                              | Service-account volume                  |
| `tayzu.identity.credential_mutations` | Counter, `{mutation}`   | `tayzu.tenant.id`, `tayzu.identity.credential.kind`, `tayzu.identity.credential.mutation` | Credential hygiene signal               |
| `tayzu.identity.principal_rejections` | Counter, `{rejection}`  | `tayzu.identity.rejection.reason`, `tayzu.actor.type`                                     | Enforcement of "disabled means refused" |

Values of the closed enums, as the implementation settles them:

- `tayzu.identity.invitation.mutation` is `created`, `accepted`, `rejected`,
  `cancelled`, `expired` or `rate_limited`. `expired` is counted once per
  refused acceptance of an expired invitation, where
  `catalog.security.invitation_acceptance_denied` is logged with the denial
  reason `expired` (Better Auth never stores `expired`; it is derived from
  `expiresAt`), so one invitation tried three times counts three. `rejected`
  is declared but **not produced by change 043**: no reject path is reachable
  (Better Auth's reject endpoint is not on the `/api/auth` allowlist and no
  procedure calls it) until a later change adds one (Q143).
- `tayzu.actor.type` of `tayzu.identity.user_status_changes` is `user` when
  the principal of the status write is an admin, a user on a first sign-in or
  an invitee on an acceptance, and `system` for the reconcile, the bootstrap
  (both run as the `system` actor on behalf of the operator) and the ban hook
  (Q144).
- `tayzu.identity.service_account.mutation` is `created`, `disabled`,
  `enabled` or `deleted`.
- `tayzu.identity.credential.kind` is `service_account`, `integration` or
  `agent`, and `tayzu.identity.credential.mutation` is `created`, `rotated` or
  `revoked`. The key that `identity.serviceAccounts.create` issues counts as a
  `created` mutation of kind `service_account`, and the rotation and
  revocation of a service account's key carry the same kind. The keys of
  `identity.credentials.create` keep `integration` or `agent` (Q145).
- `tayzu.identity.rejection.reason` is `user_disabled` (a human `_user` that
  is present and not `Active`), `user_banned` (a human whose Better Auth user
  is `banned`), `service_account_disabled`, `service_account_missing` or
  `user_missing`.

#### Identity log events

Every event below is exempt from sampling and from any downstream filter or
drop rule, like the other `catalog.audit.*` and `catalog.security.*` events.
`tayzu.actor.id` of an audit event of an admin operation is the admin who
acted, never the `system` actor.

| Event                                                    | Severity | Attributes                                                                                                                                                                                                                                                             | Purpose                                                                    |
| -------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `catalog.audit.invitation_created`                       | INFO     | `tayzu.tenant.id`, `tayzu.actor.type`, `tayzu.actor.id`, `tayzu.identity.invitation.id`, `tayzu.identity.invitation.role`                                                                                                                                              | Audit, the role is logged                                                  |
| `catalog.audit.invitation_accepted`                      | INFO     | The same, plus `tayzu.identity.user.id` and `tayzu.identity.invitation.path`                                                                                                                                                                                           | Audit. The invitee is the actor: type `user`, id the invitee's user id     |
| `catalog.audit.invitation_cancelled`                     | INFO     | `tayzu.tenant.id`, `tayzu.actor.id`, `tayzu.identity.invitation.id`, `tayzu.identity.invitation.reason`                                                                                                                                                                | Audit                                                                      |
| `catalog.audit.invitation_resent`                        | INFO     | `tayzu.tenant.id`, `tayzu.actor.type`, `tayzu.actor.id`, `tayzu.identity.invitation.id`                                                                                                                                                                                | Audit                                                                      |
| `catalog.audit.user_created`                             | INFO     | `tayzu.tenant.id`, `tayzu.actor.id` (for source `bootstrap`, `tayzu.identity.operator.id` in its place), `tayzu.identity.user.id`, `tayzu.identity.user.role`, `tayzu.identity.user.source`                                                                            | Audit of `identity.users.create` and of the bootstrap                      |
| `catalog.audit.user_status_changed`                      | INFO     | `tayzu.tenant.id`, the principal of the write (see below), the subject id, `tayzu.identity.user.status.from` (absent for a row created with its first status), `tayzu.identity.user.status.to`, `tayzu.identity.user.status.event`, `tayzu.identity.user.account_kind` | Audit of every status change, service accounts included                    |
| `catalog.audit.service_account_created`                  | INFO     | `tayzu.tenant.id`, `tayzu.actor.id`, `tayzu.identity.service_account.id`                                                                                                                                                                                               | Audit                                                                      |
| `catalog.audit.service_account_deleted`                  | INFO     | The same                                                                                                                                                                                                                                                               | Audit                                                                      |
| `catalog.audit.credential_created`                       | INFO     | `tayzu.tenant.id`, `tayzu.actor.id`, `tayzu.identity.credential.id`, `tayzu.identity.credential.kind`                                                                                                                                                                  | Audit                                                                      |
| `catalog.audit.credential_rotated`                       | INFO     | `tayzu.tenant.id`, `tayzu.actor.id`, `tayzu.identity.credential.old_id`, `tayzu.identity.credential.new_id`                                                                                                                                                            | Audit, opaque ids only                                                     |
| `catalog.audit.users_reconciled`                         | INFO     | `tayzu.tenant.id`, `tayzu.identity.operator.id`, `tayzu.identity.reconcile.created`, `tayzu.identity.reconcile.orphans`                                                                                                                                                | The reconcile of one tenant, recorded with the operator's opaque id        |
| `catalog.security.invitation_acceptance_denied`          | WARN     | `tayzu.identity.invitation.id`, `tayzu.identity.invitation.denial_reason`                                                                                                                                                                                              | Misuse of dead or foreign invitations. The reason is never in the response |
| `catalog.security.invitation_rate_limited`               | WARN     | `tayzu.tenant.id`, `tayzu.identity.invitation.limit_scope`                                                                                                                                                                                                             | Invite and resend volume abuse, no email                                   |
| `catalog.security.self_status_change_denied`             | WARN     | `tayzu.tenant.id`, `tayzu.actor.id`                                                                                                                                                                                                                                    | Self-service status tampering                                              |
| `catalog.security.principal_rejected`                    | WARN     | `tayzu.identity.rejection.reason`, `tayzu.actor.type`                                                                                                                                                                                                                  | A principal that is not `Active`, or is missing, was refused               |
| `catalog.security.credential_revoked`                    | WARN     | `tayzu.tenant.id`, `tayzu.actor.id`, `tayzu.identity.credential.id`                                                                                                                                                                                                    | A revocation is security-relevant, not routine                             |
| `catalog.security.credential_rotation_incomplete`        | WARN     | `tayzu.tenant.id`, `tayzu.actor.id`, `tayzu.identity.credential.old_id`, `tayzu.identity.credential.new_id`                                                                                                                                                            | A rotation left two usable credentials or none                             |
| `catalog.security.admin_notice_failed`                   | WARN     | `tayzu.tenant.id`                                                                                                                                                                                                                                                      | The admin-accepted notice could not be sent. The acceptance goes on        |
| `catalog.security.notice_suppressed`                     | WARN     | `tayzu.tenant.id`, `tayzu.identity.notice.template`, `tayzu.identity.notice.suppression`, `tayzu.identity.notice.dropped`                                                                                                                                              | A notice was suppressed or truncated by a switch or a cap                  |
| `catalog.security.email_recipient_blocked`               | WARN     | `tayzu.identity.email.template`                                                                                                                                                                                                                                        | The recipient-domain allowlist refused a recipient, no address logged      |
| `catalog.security.email_tenant_blocked`                  | WARN     | `tayzu.tenant.id`, `tayzu.identity.email.template`                                                                                                                                                                                                                     | An email was suppressed for a tenant on `EMAIL_DISABLED_TENANT_IDS`        |
| `catalog.security.banned_sign_in_attempt`                | WARN     | `tayzu.identity.user.id`, `tayzu.identity.sign_in.channel`                                                                                                                                                                                                             | A banned user tried to sign in. The response stays uniform                 |
| `catalog.security.sso_link_shed`                         | WARN     | `tayzu.tenant.id`, `tayzu.identity.user.id`, `tayzu.identity.sso_link.path`                                                                                                                                                                                            | An admin-recorded SSO link was deleted and the user's sessions revoked     |
| `catalog.security.sso_link_marker_failed`                | WARN     | `tayzu.identity.user.id`                                                                                                                                                                                                                                               | The provenance marker of a user-made link could not be written             |
| `catalog.security.invitation_accept_compensation_failed` | WARN     | `tayzu.identity.invitation.id`                                                                                                                                                                                                                                         | A failed acceptance could not undo what it had created                     |
| `catalog.security.accepting_session_revocation_failed`   | WARN     | `tayzu.tenant.id`, `tayzu.identity.invitation.id`, `tayzu.identity.user.id`                                                                                                                                                                                            | The accepting session could not be revoked. An operator revokes it         |
| `catalog.security.identity_conflict_refused`             | WARN     | `tayzu.tenant.id`, `tayzu.actor.id`, `tayzu.identity.conflict.reason`, `tayzu.identity.user.id` when the target account exists                                                                                                                                         | A conflict was refused with one generic answer. The cause lives only here  |

The principal of `catalog.audit.user_status_changed` is the admin as
`tayzu.actor.id` for `setStatus`, `invite`, `users.create` and
`serviceAccounts.create`; the operator as `tayzu.identity.operator.id` in its
place for the reconcile and the bootstrap; the user's own id as
`tayzu.actor.id` for the first sign-in; the invitee for an acceptance; and
neither for the ban hook. The subject is `tayzu.identity.user.id`, or
`tayzu.identity.service_account.id` for a service account, or
`tayzu.identity.invitation.id` for the `created_invited` write of an
invitation (the invited email may have no user yet).
`tayzu.identity.user.status.event` is `created_staged`, `created_invited`,
`created_active`, `invitation_accepted`, `first_sign_in`, `admin_disable` or
`admin_enable`, so a self-activation is told apart from an admin action.

Values of the other closed enums:

- `tayzu.identity.invitation.role`: `member` or `admin`.
- `tayzu.identity.invitation.reason`: `admin_cancel`, `re_invite`,
  `user_disabled`, `inviter_disabled` or `user_created`.
- `tayzu.identity.invitation.path`: `new_account` or `existing_account`.
- `tayzu.identity.invitation.limit_scope`: `tenant`, `recipient` or `global`.
- `tayzu.identity.invitation.denial_reason`: `malformed_request`, `expired`,
  `cancelled`, `rejected`, `already_accepted`, `token_mismatch`,
  `disabled_user`, `not_found`, `session_required`, `email_mismatch`,
  `account_conflict`, `csrf_rejected`, `origin_rejected`,
  `inviter_not_active_admin`, `member_limit` or `consume_conflict`.
- `tayzu.identity.user.role`: `member` or `admin`. `tayzu.identity.user.source`:
  `admin` or `bootstrap`.
- `tayzu.identity.notice.template`: `admin_accepted`.
  `tayzu.identity.notice.suppression`: `global`, `tenant`, `recipient` or
  `truncated`. `tayzu.identity.email.template`: `invitation` or
  `admin_accepted`.
- `tayzu.identity.sign_in.channel`: `local` or `sso`.
  `tayzu.identity.sso_link.path`: `acceptance`, `membership_hook` or
  `reconcile`.
- `tayzu.identity.conflict.reason`: `account_exists`,
  `target_in_other_tenant`, `sub_already_linked` or `target_is_admin_or_owner`.

`auth.security.login_failed` is reused unchanged: a banned sign-in logs the
reason `account_disabled` that `002` already declared, so the response is the
same as for bad credentials and the cause is visible only internally.

Catalog spans and audit events never carry a `_user` identifier (it is a
member's email): they carry one fixed placeholder instead. That rule is in
[Catalog core](catalog-core.md#telemetry).

### Organization deletion signals (change 045)

The names below are appended to the same identity contract module,
`packages/auth/src/telemetry/identity-contract.ts`, under the same `@tayzu/auth`
scope. `002`'s contract is untouched. The purge job
(`pnpm --filter @tayzu/api identity:purge`) and the reversal script
(`identity:cancel-org-deletion`) start telemetry and flush it before they exit,
so their audit events are exported. The `authz.check` span,
`catalog.security.authz_denied` and `tayzu.authz.decisions` are reused for the
Cerbos check of `identity.organization.delete`.

Forbidden here, as on every signal: the organization's name and the
confirmation value (the query string never reaches a span), emails, tokens,
credential names and secrets. `tayzu.identity.operator.id` is the operator's
opaque `gh:<numeric actor id>`, taken from the workflow's authenticated actor.

#### Organization deletion spans

All are `INTERNAL`.

| Span                                    | When                               | Required attributes                                                                                   |
| --------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `identity.organization.delete`          | Operation                          | `tayzu.tenant.id`                                                                                     |
| `identity.organization.cancel_deletion` | Reversal script                    | `tayzu.tenant.id`, `tayzu.identity.operator.id`                                                       |
| `identity.organization.purge`           | Purge job, one per tenant and step | `tayzu.tenant.id`, `tayzu.identity.org_deletion.step`, `tayzu.identity.org_deletion.entities_removed` |

A refused reversal ends its span with status `ERROR` and the refusal reason
(`invalid_tenant`, `no_pending_marker`, `purge_begun` or `purge_date_passed`)
as `error.type`, with no exception event. The span carries `tayzu.tenant.id`
only once the tenant id has passed its shape check (`045` Q175). A failed purge
step lets its error cross the purge span (`error.type` `internal`, one
sanitized exception), and the job goes on to the next tenant.

#### Organization deletion metric

| Metric                         | Instrument, unit      | Allowed attributes                    | Purpose                               |
| ------------------------------ | --------------------- | ------------------------------------- | ------------------------------------- |
| `tayzu.identity.org_deletions` | Counter, `{deletion}` | `tayzu.identity.org_deletion.outcome` | A rare, high-impact operation, always |

`tayzu.identity.org_deletion.outcome` is `requested`, `completed`, `failed` or
`cancelled`. A step-up refusal is not counted here: the guard already counts it
on `tayzu.auth.step_up.required`. `tayzu.identity.principal_rejections` gains
the reason `tenant_pending_deletion`, with no new instrument.

#### Organization deletion log events

Every event below is exempt from sampling and from any downstream filter or
drop rule.

| Event                                          | Severity | Attributes                                                                                                                              | Purpose                                                                   |
| ---------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `catalog.audit.org_deletion_requested`         | INFO     | `tayzu.tenant.id`, `tayzu.actor.id`                                                                                                     | Phase 1 ran: access revoked, tenant marked                                |
| `catalog.audit.org_deletion_cancelled`         | INFO     | `tayzu.tenant.id`, `tayzu.identity.operator.id`                                                                                         | The reversal script tombstoned a pending marker                           |
| `catalog.audit.org_deletion_completed`         | INFO     | `tayzu.tenant.id`, `tayzu.identity.org_deletion.entities_removed`                                                                       | The irreversible purge happened, logged before the organization row goes  |
| `catalog.security.org_deletion_notice_failed`  | WARN     | `tayzu.tenant.id`                                                                                                                       | The notice to an admin could not be sent. The request is not blocked      |
| `catalog.security.org_deletion_failed`         | WARN     | `tayzu.tenant.id`, `tayzu.identity.org_deletion.step`                                                                                   | A purge step failed                                                       |
| `catalog.security.org_deletion_repeated`       | WARN     | `tayzu.tenant.id`, `tayzu.actor.id`                                                                                                     | A deletion was requested again while pending. The revocations were re-run |
| `catalog.security.org_deletion_cancel_refused` | WARN     | `tayzu.identity.operator.id`, `tayzu.identity.org_deletion.cancel_refusal`, `tayzu.tenant.id` when the tenant id passed its shape check | The reversal script refused to revive a tenant                            |

The actor attributes follow the table, not a general rule (`045` Q176):
`org_deletion_requested` and `org_deletion_repeated` carry `tayzu.actor.id`,
the admin who acted; `org_deletion_cancelled` carries
`tayzu.identity.operator.id` and no `tayzu.actor.id`; `org_deletion_completed`
and `org_deletion_failed` carry no actor, because the purge acts on no one's
request at run time. None of them carries the `system` actor type.

Values of the new closed enums:

- `tayzu.identity.org_deletion.step`: `catalog` or `auth`.
- `tayzu.identity.org_deletion.cancel_refusal`: `invalid_tenant`,
  `no_pending_marker`, `purge_begun` or `purge_date_passed`, one per refusal of
  the reversal script.

Values added to enums declared above:

- `tayzu.identity.rejection.reason` gains `tenant_pending_deletion`, logged on
  `catalog.security.principal_rejected` (see
  [Organization deletion](#organization-deletion-change-045)).
- `tayzu.identity.invitation.denial_reason` gains `tenant_pending_deletion`.
- `tayzu.identity.invitation.reason` gains `org_deletion`, on
  `catalog.audit.invitation_cancelled` for each pending invitation that phase 1
  cancels.
- `tayzu.identity.email.template` gains `org_deletion`, the eighth template
  (`OrgDeletionNotice`), and `tayzu.identity.notice.template` gains
  `org_deletion` too. A suppressed or truncated notice logs
  `catalog.security.notice_suppressed` with that template.

### Production-hardening signals (change 048)

Change `048` (design "Observability contract") adds these names in groups 6
to 12. Each is declared in its contract module before the code that emits it,
and `otel-smoke-check` drives every one of them.

| Name                                           | Kind                | Attributes                                                                  | Purpose                                                                                                                              |
| ---------------------------------------------- | ------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `tayzu.web.csp_violations`                     | Counter, `{report}` | `tayzu.web.csp.directive`                                                   | Browser-reported CSP violations from `POST /v1/csp-reports`. Reports can be spoofed: alert on trends only                            |
| `tayzu.authz.errors`                           | Counter, `{error}`  | `tayzu.authz.resource.kind`, `tayzu.authz.action`                           | An authorization-engine error in the identity pipeline, counted apart from denials                                                   |
| `identity.internal_error`                      | Log event, ERROR    | `tayzu.catalog.operation`, `error.type` (`authz_unavailable`)               | An engine error in an identity operation or an acceptance re-check, which still fails closed (D11)                                   |
| `auth.security.active_organization_rejected`   | Log event, WARN     | `tayzu.actor.id`, `tayzu.auth.set_active.outcome` (`not_member` or `other`) | A rejected `/organization/set-active`, without the organization id the caller supplied (D12)                                         |
| `identity.organization.purge_warning`          | Span, INTERNAL      | `tayzu.tenant.id`                                                           | One per marker the pre-purge warning job claims; a failed tenant ends it with `error.type` only (D14)                                |
| `tayzu.identity.org_deletion_warnings`         | Counter, `{marker}` | `tayzu.identity.org_deletion_warning.outcome` (`dispatched` or `failed`)    | Pre-purge warnings handed to the notice dispatcher, or failed (D14)                                                                  |
| `catalog.audit.org_deletion_marker_seen`       | Log event, INFO     | `tayzu.tenant.id`                                                           | The warning job claimed a pending marker; `046` joins it against `catalog.audit.org_deletion_requested` to find orphan markers (D14) |
| `catalog.security.org_deletion_warning_failed` | Log event, WARN     | `tayzu.tenant.id`                                                           | The pre-purge warning could not be handed to the provider; no provider text (D14)                                                    |

Values that `048` adds to existing names:

- `tayzu.auth.reauthorization.reason` gains `session_mismatch`: the step-up
  callback arrived with a session cookie other than the one that started the
  re-authorization (D6).
- `tayzu.auth.rate_limit.scope` gains `token_exchange_client` (the
  address-plus-client-id bucket of `POST /v1/auth/token`) and
  `backchannel_logout`. `token_exchange` and both new scopes are counted in
  the shared `auth.rate_limit` store (D7).
- `tayzu.auth.event` on `tayzu.auth.session.events` gains
  `set_active_rejected` (D12).
- `tayzu.identity.email.template` gains `org_deletion_warning`, its ninth
  template, and `tayzu.identity.notice.template` gains it too, so
  `catalog.security.notice_suppressed` and
  `catalog.security.email_tenant_blocked` name the warning (D14).
- `tayzu.web.csp.directive` is one of `default-src`, `script-src`,
  `style-src`, `img-src`, `font-src`, `connect-src`, `media-src`,
  `object-src`, `frame-src`, `worker-src`, `manifest-src`, `base-uri`,
  `form-action` or `frame-ancestors`, or `other`. A `-elem` or `-attr`
  variant counts as its base directive. No other field of a report is read.

An engine error records neither a `deny` in `tayzu.authz.decisions` nor a
`catalog.security.authz_denied`. The engine's own message reaches no signal
and no error response. `identity.internal_error`,
`auth.security.active_organization_rejected` and the two warning events are
exempt from sampling and from drop rules, like every security event above.

### Rate-limit prune signals (change 046)

Change `046` (design D12 and "Observability contract", tasks 10.1 and 10.5)
adds the signals of the daily prune of `auth.rate_limit`, declared in both
contract modules and driven by `otel-smoke-check` (Resolved decision Q83). They
carry no key, count per key, error text or SQL text.

| Name                               | Kind                | Attributes                                                              | Purpose                                                                 |
| ---------------------------------- | ------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `auth.rate_limit.prune`            | Span, INTERNAL      | `error.type` (`internal`) on failure only                               | One prune run of `prune-rate-limit-job`                                 |
| `tayzu.auth.rate_limit.pruned`     | Counter, `{record}` | none                                                                    | Records deleted, including those of a run that later failed             |
| `tayzu.auth.rate_limit.prune_runs` | Counter, `{run}`    | `tayzu.auth.rate_limit.prune.outcome` (`completed`, `capped`, `failed`) | Prune runs, for the missed-run, capped-run and failed-run alerts        |
| `auth.rate_limit.prune_completed`  | Log event, INFO     | none                                                                    | A run finished (a capped run too); its absence for 26 hours is an alert |
| `auth.rate_limit.prune_failed`     | Log event, ERROR    | `error.type` (`internal`)                                               | A run failed; the alert                                                 |

The prune age is seven days (`RATE_LIMIT_PRUNE_AGE_SECONDS` of `@tayzu/auth`),
and `loadConfig` refuses any rate-limit or cap window longer than it, naming
only the variable, so no record of an open window is pruned.
Both log events are exempt from sampling and from drop rules, like every
security event above.

### Exporting traces (OpenTelemetry SDK)

`apps/api` starts the OpenTelemetry SDK in `main.ts`, before the app is
built, and only when `OTEL_EXPORTER_OTLP_ENDPOINT` (or one of the
`OTEL_EXPORTER_OTLP_{TRACES,METRICS,LOGS}_ENDPOINT` variables) is set. It
exports traces, metrics and logs over OTLP/HTTP. The HTTP instrumentation
records no bodies and no headers, and the pg instrumentation runs with
`enhancedDatabaseReporting: false`, so no bind value is exported.

Manual smoke script (one trace from an inbound request to its Postgres span):

1. Start any OTLP/HTTP collector or trace UI, for example Jaeger:
   `docker run --rm -p 16686:16686 -p 4318:4318 jaegertracing/all-in-one`.
2. Start the API with the usual environment plus
   `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` and
   `OTEL_SERVICE_NAME=tayzu-api`, with `pnpm --filter @tayzu/api start`.
3. Send a request that reaches the database, for example
   `curl -i -X POST http://localhost:3000/api/auth/sign-in/email -H 'content-type: application/json' -H 'origin: <allowed origin>' -d '{"email":"nobody@example.test","password":"x"}'`.
4. Open the UI at `http://localhost:16686`, pick the `tayzu-api` service and
   open the latest trace. It has one `POST` server span with a `pg.query`
   child span below it, all in the same trace.
5. Check that no span attribute holds the email, the password, a cookie or a
   token.
