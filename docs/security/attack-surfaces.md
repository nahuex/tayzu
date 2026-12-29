# Attack surfaces

SSA section SEC02, for `002-auth-and-rbac` (VCDM pre-assessment, ticket 6;
design D13, D18, D22-D26), `043-identity-lifecycle-and-org-admin` (design
D10, D15), `044-password-reset-and-account-recovery` (design D2, D13, D16),
`045-org-deletion-and-data-retention` (design D3, D6), `003-catalog-ui-core`
(design D8 to D11), `004-integrations-sdk-core` (design D2, D6 and D9),
`006-workflow-engine-core` (design D6, D9, D10 and D12) and, for
the network edge, `046-azure-deployment-and-first-release` (design D3, D6 and D17).
It lists every route the API application
(`apps/api`) exposes, with the actor category that reaches it, how the caller
is authenticated, and which authorization check applies, and the one entry
points outside the API: the
[maintenance workflow](#maintenance-workflow-entry-point-workflow_dispatch), the
[deployment workflow](#deployment-workflow-entry-points-pull_request-and-workflow_dispatch)
and the [public Azure endpoints](#public-azure-endpoints-outside-the-edge) that
the pipeline and the collector use. The system diagram
in [`docs/architecture/system-diagram.md`](../architecture/system-diagram.md)
uses the same surface names.

## How this list was derived

From the code, not from the design. The routes are those that
`createApp` in `apps/api/src/server.ts` registers, plus the two route lists
they read from: `ALLOWED_AUTH_ROUTES` in
`packages/auth/src/http/allowed-routes.ts` and the catalog contract in
`packages/catalog/src/api/contract.ts`. The integration routes come from
`packages/integrations/src/api/contract-definition.ts` and the webhook from
`apps/api/src/github-webhook-route.ts`. The workflow routes come from
`packages/workflows/src/api/contract-definition.ts` and the route of the reports from
`apps/api/src/workflow-callback-route.ts`. The identity routes come from
`apps/api/src/identity-router.ts` and the accept route from `createApp`. The
web app's routes come from `apps/api/src/web-static.ts` and
`apps/api/src/spa-fallback.ts`, and the public ones are reviewed in
`PUBLIC_ROUTE_ALLOWLIST` (`apps/api/src/public-routes.ts`). The
maintenance workflow entry point comes from
`.github/workflows/identity-maintenance.yml` and `.github/CODEOWNERS`. The
authorization column is read from
`policies/` and from each operation's `authorization` declaration. The network
edge rows come from the HCL in `infra/modules/edge`, `infra/modules/network` and
`infra/modules/containers`. Where the
code and the design differ, this page follows the code and the difference is
listed under [Where the code differs from the design](#where-the-code-differs-from-the-design).

`createApp` registers these route groups and nothing else:

1. `GET /healthz`, liveness only.
2. `ALL /api/auth/*`, guarded by the allowlist below.
3. `POST /v1/auth/visma-connect/backchannel-logout`.
4. `GET /v1/auth/visma-connect/reauthorize/callback`, the SSO
   step-up re-authorization callback.
5. `POST /v1/auth/token`, the machine credential exchange.
   `POST /v1/csp-reports`, the browsers' CSP violation reports (`048` D9): public,
   no session, always `204`, counted by directive only, see the row below.
6. `POST /v1/auth/invitations/accept`, the public invitation acceptance, and
   `POST /v1/auth/password-reset/request` and `POST /v1/auth/password-reset/confirm`,
   the two public password-reset routes. All three are registered only when
   `MOUNT_IDENTITY_ROUTES` is `true`, see [Mount gate](#mount-gate).
7. `GET /v1/me`, the web shell's view of its own session (`003` D8),
   registered before the catch-all, see [Web UI](#web-ui-003).
   `POST /v1/integrations/github/webhook`, the events of GitHub (`004` D6),
   which answers `404` when the environment has no GitHub App.
   `POST /v1/workflow-callbacks`, the reports of who received a webhook (`006` D10), and
   `POST /v1/workflow-callbacks/logs`, what it says before that (`007` D4). Both answer `404` when the environment has no keys of the workflows.
8. `ALL /v1/*`, which is the `OpenAPIHandler` of the one router that merges the
   catalog router with the integrations, workflows and identity routers. The
   identity procedures are behind the same switch.
9. Only when `WEB_DIST_DIR` is set (`003` D9): `GET /assets/<file>` for each
   hashed file of the build, `GET /theme-init.js` and `GET /favicon.svg`, and the
   SPA fallback `GET /*` (each `GET` with its derived `HEAD`), see
   [Web UI](#web-ui-003).
10. Fastify's own `404` for every other path.

The `404` in item 10 is verified against the code, with two nuances. With
`WEB_DIST_DIR` set, a `GET` or `HEAD` of an app path (see
[Web UI](#web-ui-003)) answers the app page instead. A path under
`/api/auth` that is not allowlisted, any path outside the groups above and any
request target the request-target rule below refuses all get Fastify's own
`404`. A path under `/v1` that no route of the merged router matches is not Fastify's
`404`: the `/v1/*` catch-all answers `401` without a valid credential and the
oRPC `404` with one (see [Catalog routes](#catalog-routes-v1)). The catch-all
accepts only the methods the router routes (`GET`, `POST`, `PUT`, `PATCH` and
`DELETE`), so `QUERY` and any other method answer Fastify's own `404` (Q141).

There is no readiness, metrics, documentation or OpenAPI-serving route.
`apps/api/src/main.ts` is the process entry point: it starts the OpenTelemetry
SDK, builds the app with `createAppFromEnv` and listens on `HOST` and `PORT`.

## Actor categories

| Category               | Who                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------- |
| Anonymous              | A caller with no credential yet: someone signing in, or a script probing the API.                             |
| `user`                 | A human with a Better Auth session cookie, signed in locally or through Visma Connect.                        |
| `agent`, `integration` | A machine holding an access token exchanged from a machine credential.                                        |
| Visma Connect          | The external identity provider, calling Tayzu or redirecting a browser back to it.                            |
| GitHub                 | GitHub itself, sending the events of the App. It has no session and no role: its signature is the only proof. |
| `system`               | Tayzu's own automation. Never reachable over HTTP and never mapped from an external credential.               |

## Controls that apply before a route runs

The first four rows are the network edge, declared in `infra/` by `046`
([ADR-0029](../adr/0029-front-door-waf-over-private-link.md)) and applied in
`049`: they act before a request reaches the process. The other rows are the
state as `createAppFromEnv` (the only production bootstrap) wires them.
`createApp` alone enables a limiter only when the host passes its option; the
defaults below come from `apps/api/src/config.ts`, and the environment only
tunes them (see [Secrets](secrets.md#rate-limits-and-request-size)).

| Control                          | Applies to                                                                         | State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public edge (Front Door)         | Every request from the internet                                                    | Declared in `046` (design D3, N7, Q5, Q6). An environment's only public endpoint is one Front Door Premium endpoint with one custom domain on the Visma-owned subdomain, a Front Door managed certificate and TLS 1.2 at least. The route answers HTTP with a redirect to HTTPS and forwards to the origin over HTTPS only (`forwarding_protocol = HttpsOnly`) with the origin certificate name check on. It is not linked to the `*.azurefd.net` default domain (`link_to_default_domain = false`), so that host serves nothing, and it sends the fixed origin host `tayzu-api.<environment default domain>`, so a spoofed `Host` reaches no other app.                                                                                                                                                                                                                                                                                                                                                                                |
| Edge WAF and rate limits         | Every path of the custom domain                                                    | Declared in `046` (design D3, Q34). Prevention mode with request body inspection, `Microsoft_DefaultRuleSet` 2.2 with action `Block` (2.1 if the Front Door API refuses 2.2 in `049`) and `Microsoft_BotManagerRuleSet` 1.1. Two rate-limit rules keyed on the socket address: `GlobalRateLimit`, 1 000 requests per minute for every request, and `AssetsRateLimit`, 300 per minute for the hashed assets and the root build files (`/assets/`, `/theme-init.js`, `/favicon.svg`). The thresholds are per-environment variables, tuned in `049` under load. The WAF is a coarse outer layer: the application limiters below stay the primary limits (`002` design, lines 619-622).                                                                                                                                                                                                                                                                                                                                                     |
| Origin path (Private Link)       | Front Door to the API                                                              | Declared in `046` (design D3, D6, N8, Q25). Front Door's only origin is a Private Link to the Container Apps environment, which is internal (`internal_load_balancer_enabled = true`, `public_network_access = Disabled`, workload profiles) and has no public endpoint. Inside it, only `tayzu-api` and the collector have `external_enabled = true`, which in an internal environment means reachable from the VNET only, never publicly; the collector is further restricted, see [Not reachable over the network](#not-reachable-over-the-network). Every other app and every job has no external ingress. Traffic between the apps is encrypted peer to peer (Q71). The private endpoint connection is approved by hand in `049`.                                                                                                                                                                                                                                                                                                  |
| Front Door default domain        | The endpoint's `*.azurefd.net` host name                                           | Off. Declared in `046` (design D3, N21; `infra/modules/edge/main.tf`): the route has `link_to_default_domain = false`, so only the custom domain is routed and the default host name serves nothing. `049` proves it from outside (`G-NEG-DEFAULT-DOMAIN`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Request-target rule              | Every request                                                                      | On (Q74). The first `onRequest` hook of all: a request target that is not origin-form (it does not start with a single `/`, so an absolute URI, `*` or `//host` form), or whose path before the query holds a percent-encoded byte (`%`), a backslash or `//`, answers Fastify's own `404` through `callNotFound()` before any other hook or the router can decode or normalize it. A raw-socket regression matrix covers every guarded surface.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Security headers (`helmet`)      | Every response: HTML, JSON, assets and every `404`, with or without `WEB_DIST_DIR` | On (`003` D10, [ADR-0026](../adr/0026-strict-content-security-policy.md)). The strict self-only CSP, with `useDefaults: false`: `default-src 'self'; script-src 'self'; style-src 'self' 'nonce-<n>'; img-src 'self'; font-src 'self'; connect-src 'self'; media-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` (no `upgrade-insecure-requests`, no `script-src-attr`). `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`, `X-Content-Type-Options: nosniff` and helmet's other defaults. HSTS for one year with subdomains. A separate hook sets `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`. Helmet and that hook are registered just before the request-target rule (Q60), so its `404`s carry the headers too; neither reads the request. |
| Style nonce                      | Every response                                                                     | On (`003` D10, Q15). An `onRequest` hook draws a fresh 128-bit nonce per response (`apps/api/src/style-nonce.ts`); the CSP's `style-src` and the SPA fallback's `index.html` read the same value. A non-HTML response carries a nonce nothing uses. See [Cryptographic inventory](crypto-inventory.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `Cache-Control: no-store`        | Every response, including Fastify's `404`                                          | On, unless the handler already set its own `Cache-Control` (Better Auth's `get-session` does; so do the hashed assets, `public, max-age=31536000, immutable`, and the root build files, `no-cache`). The app page itself is `no-store`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| CORS                             | Every route                                                                        | On. Exact-match origin allowlist from `ALLOWED_ORIGINS`, credentials only for an allowed origin, no CORS headers for any other. Outside test, startup fails unless every origin is `https` and wildcard-free.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Origin check and cookies         | `/api/auth/*`                                                                      | On in every environment: `disableOriginCheck: false`, `useSecureCookies: true`, and `ALLOWED_ORIGINS` as Better Auth's trusted origins.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Client address                   | Every route                                                                        | `trustProxy` from `TRUST_PROXY_HOPS` and `TRUST_PROXY_CIDRS` (`048` design D2): a forwarded address is trusted only within the hop count and only from a peer inside the ranges, so a caller outside them cannot spoof `X-Forwarded-For`; startup fails without both outside test. `toWebRequest` overwrites `x-forwarded-for` with Fastify's resolved `request.ip` before Better Auth sees the request, so whatever header the caller sent never picks a limiter bucket. `046` design D3 sets `TRUST_PROXY_HOPS=2` (Front Door, then the environment's ingress) and `TRUST_PROXY_CIDRS` to the Container Apps infrastructure subnet (`10.20.0.0/23`); `049` verifies with a spoofed `X-Forwarded-For` that Front Door's Private Link source addresses fall inside it.                                                                                                                                                                                                                                                                  |
| Route allowlist                  | `/api/auth/*`                                                                      | On, deny by default. Any path not in the allowlist gets Fastify's own `404`, never `403`. The hook, like every other guard in `createApp` (the `/v1` media-type check, the `idToken` refusal, the link and unlink step-up, the token-exchange limiter), keys on the parsed pathname (the target without its query), never on the raw `request.url` (Q74). The `onRequest` hook returns the reply after `callNotFound()`, so an unlisted mutating route never reaches Better Auth and has no side effect (Q68).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Body size limit                  | Every route                                                                        | On. Fastify `bodyLimit`, default 1 MiB (`BODY_LIMIT_BYTES`), with `413` before any handler. The catch-all body parser skips that limit for non-JSON types, so a body-bearing `/v1/*` request whose media type is not `application/json` gets `415 UNSUPPORTED_MEDIA_TYPE` in `onRequest`, before any body is read (Q66). Only the back-channel logout (its own scoped form parser) and `POST /v1/csp-reports` (only its two report media types, `048` D9) are exempt; the re-authorization callback takes no body (`048` D6).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| CSRF header                      | Mutating `/v1/*` catalog routes                                                    | On. The oRPC simple CSRF check requires the custom header on every catalog route that is not `GET` or `HEAD`. `POST /v1/auth/token`, the back-channel logout and the re-authorization callback are plain Fastify routes with no cookie and no CSRF header: the credential, the `logout_token` and the single-use `state` are their proof.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Per-principal rate limit         | `/v1/*` catalog routes and `GET /v1/me`                                            | On. Default 600 per 60 seconds, keyed `tenant:actor type:actor id` (`unauthenticated:` plus the IP when the context does not resolve). `GET /v1/me` uses the same key shape for its session (`tenant:user:user id`), so the budget follows the person, gated or not. Internal key only, never exported. `POST /v1/auth/token` is exempt. The bucket is in memory, so the budget is per replica (`048` Q11); `046` records the replica ceiling, so the platform-wide budget is at most the ceiling times this value.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| SPA fallback rate limit          | The SPA fallback (`GET /*`)                                                        | On when `WEB_DIST_DIR` is set (`003` D9, Q59). `@fastify/rate-limit` runs with `global: false`, and the fallback opts in to its own in-memory bucket of 300 requests per minute per replica, keyed `spa-fallback:<ip>` (never logged or answered); `046` records the replica ceiling it multiplies by (`048` Q11). Only requests answered with the app page count. The hashed assets and the root build files have no in-process limit and rely on the edge's `AssetsRateLimit` rule (300 per minute per address, see the edge rows above).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Token-exchange rate limit        | `POST /v1/auth/token`                                                              | On, in the shared `auth.rate_limit` store, so the budget is the same across replicas (`048` D7). Two buckets: 30 per 60 seconds by address (`token_exchange`), so varying the client id cannot mint a fresh bucket, then 60 per 60 seconds by the submitted client id (`token_exchange_client`, Q21), counted across addresses, only for a string id of 1 to 128 characters. Keys are hashed. `429 AUTH_RATE_LIMITED` with `Retry-After`; a store failure is the sanitized `500`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Pre-authentication rate limit    | `POST /api/auth/sign-in/email`, `/two-factor/verify-totp`, `-backup-code`, `-otp`  | On. One budget, default 10 per 60 seconds, for all four routes. Sign-in has an IP bucket and a normalized-email bucket; the two-factor routes have an IP bucket and, when the request carries a session (a step-up), a per-user bucket of 5 failures in 5 minutes (Q80). Keys are SHA-256 hashes in `auth.rate_limit`. Password-checking routes (`/verify-password`, `/change-password`, `/two-factor/enable`, `/two-factor/generate-backup-codes`, `/link-social`) share a separate budget, default 10 per 60 seconds, per IP and per user.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Password-reset route rate limits | `POST /v1/auth/password-reset/request` and `/confirm`                              | On (044 D9, D16). Two separate buckets, each default 10 per 60 seconds per caller IP (`PASSWORD_RESET_REQUEST_RATE_LIMIT_*`, `PASSWORD_RESET_CONFIRM_RATE_LIMIT_*`). The key is the normalized client IP: an IPv4 address as is, an IPv6 address by its first 64 bits. A limiter-store failure answers the sanitized `500`, never a pass. `429 AUTH_RATE_LIMITED` with `Retry-After`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Reset and notice email caps      | The reset email and the notices                                                    | On (044 D5, D9). Per recipient (default 5 per hour for a reset email), per normalized IP (10 per hour) and for the platform (600 per hour, fixed window). Notices have their own per-recipient cap, and the account-created notice a per-tenant and a global one. A cap refusal is silent: the answer stays uniform.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Back-channel logout rate limit   | `POST /v1/auth/visma-connect/backchannel-logout`                                   | On. Default 600 per minute per source address (`BACKCHANNEL_LOGOUT_RATE_LIMIT_PER_MINUTE`), counted in the shared `auth.rate_limit` store across replicas and consumed before any verification (`048` D7).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| GitHub webhook limits            | `POST /v1/integrations/github/webhook`                                             | On when the environment has a GitHub App (`004` D6). 3,000 requests a minute for each address, counted before the body is read, and 300 events a minute for each installation, counted after the signature. Both are in memory. The route has its own parser: `application/json` only, at most 1 MiB, kept as raw bytes for the signature.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Workflow report limits           | `POST /v1/workflow-callbacks`                                                      | On when the environment has the keys of the workflows (`006` D10). 3,000 requests a minute for each address, in memory, counted before the body is read. The route has its own parser: `application/json` only, at most 256 KiB, and nothing is parsed before the token is checked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Workflow log limits              | `POST /v1/workflow-callbacks/logs`                                                 | As the reports, with a budget of its own of 3,000 requests a minute for each address, so the lines never take the place of the reports (`007` D4). At most 512 KiB, 100 lines of 4,096 characters and 3 links in a request, and 2,000 lines or 1 MiB in a try of a step, counted with the run locked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Launch limit                     | `POST /v1/workflows/{workflow}/runs`                                               | On (`006` D12). 60 a minute for each organization, and none while 1,000 of its runs wait to start.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Step-up guard                    | Every `/v1/*` catalog operation                                                    | On. An interceptor runs `createStepUpGuard` after the context resolves and before the operation. It acts only on operations marked `x-tayzu-risk: high` and only for `user` actors, see [Step-up](#step-up).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Admin MFA enrollment gate        | Every `/v1/*` catalog route                                                        | On. A caller whose roles include `admin` and whose session user has no enrolled factor gets `403 AUTH_STEP_UP_REQUIRED` and can only reach the `/api/auth/two-factor/*` enrollment routes. It reads the local `twoFactorEnabled` flag, so an admin signed in through Visma Connect needs a local factor too. An admin who can sign in only through Visma Connect is therefore locked out of `/v1`: SSO-only admins are unsupported until `025` (Q72).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Sanitized logging and telemetry  | Better Auth and the OTLP exporter                                                  | On (Q67). Better Auth's logger is a no-op and its `onAPIError` turns a non-API error into a bare `500`, so no raw error text, stack or driver message is written. The span exporter drops `url.query` and cuts the query and fragment from `url.full`, `http.url`, `http.target` and `url.path`, so OAuth `code`, `state` and tokens are never exported.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Idle timeout on `/api/auth/*`    | Session-bearing `/api/auth/*` routes                                               | On (Q75, task 27.3). A Better Auth `before` hook peeks at the session with `disableRefresh: true` and refuses a session idle for more than 12 hours with `401`, so a stale cookie cannot reach Better Auth's refresh-on-read and reset the idle clock. Sign-in routes (`/sign-in/*`, `/callback/*`) are exempt. It is the same peek `resolveContext` runs for `/v1`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Runtime role assertion           | Process startup                                                                    | On outside test (Q62, task 25.3). `createAppFromEnv` checks `current_user` of both pools and aborts with a fixed message when the role is a superuser, has `BYPASSRLS` or owns a `catalog_*` table. Skipped when `NODE_ENV=test`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Error sanitizing                 | `/v1/*` and the plain routes                                                       | On. An error with no table code becomes a generic `INTERNAL` `500` with no message from the thrown value. Input-validation failures keep only JSON Pointer paths and a fixed message. `createApp` also sets a Fastify error handler (Q67): an unmapped error that reaches Fastify, for example a database failure in the admin MFA gate or the re-authorization callback, answers the same generic `500 INTERNAL`. Only 4xx errors that Fastify and its plugins raise on purpose keep their status and body.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

### Replica ceiling and per-replica budgets

The API app runs one replica at least and scales up to a ceiling set per
environment (`046` design D6, Q33): `api_max_replicas` is 3 in
`infra/environments/production.tfvars.json` and 2 in
`infra/environments/sandbox.tfvars.json`, and `infra/modules/containers/`
sets the app's `min_replicas = 1` and `max_replicas` from it. The collector
app is fixed at one replica (Q26, Q44). The limiters below keep their bucket
in process memory, so each replica has its own budget and the platform-wide
budget is at most the ceiling times the per-replica value (`048` Q11):

| Limiter                              | Per replica (default)                                                            | Production (3 replicas) | Sandbox (2 replicas) |
| ------------------------------------ | -------------------------------------------------------------------------------- | ----------------------- | -------------------- |
| Per-principal (`/v1/*`, `/v1/me`)    | 600 per 60 seconds per principal (`RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_SECONDS`) | 1,800 per 60 seconds    | 1,200 per 60 seconds |
| SPA fallback (`GET /*`)              | 300 per minute per address                                                       | 900 per minute          | 600 per minute       |
| CSP reports (`POST /v1/csp-reports`) | 60 per minute per address                                                        | 180 per minute          | 120 per minute       |
| GitHub webhook, by address           | 3,000 per minute                                                                 | 9,000 per minute        | 6,000 per minute     |
| GitHub webhook, by installation      | 300 per minute                                                                   | 900 per minute          | 600 per minute       |
| Workflow reports, by address         | 3,000 per minute                                                                 | 9,000 per minute        | 6,000 per minute     |

The edge allows 1,000 requests a minute for each address, so behind it the
webhook never reaches its budget by address. What the edge refuses is an event
that is lost, and the [next full sync](../integrations/README.md#known-limits)
brings what it said.

Every other application limiter (token exchange, pre-authentication,
password reset, back-channel logout and the email caps) counts in the shared
`auth.rate_limit` store, so its budget does not grow with the replicas. The
edge's WAF rate limits act before any replica and are counted by Front Door.
`049` confirms the ceiling and these budgets in the deployed environments.

## Better Auth routes (`/api/auth/*`, allowlisted)

All methods are mounted (`app.all`), and Better Auth answers a method it does
not define. The method column is the one Better Auth defines. The list is
`ALLOWED_AUTH_ROUTES` as it stands today. The cookie is
Better Auth's session cookie. No route here reads `tenantId` or `actor` from
its input, and none of them runs through Cerbos: Better Auth's own checks
apply, and every mutation of membership or credentials is kept off this list
on purpose (see [Blocked routes](#blocked-routes)).

| Route                                        | Method        | Actor category                              | Authentication                                                                                | Authorization check                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------- | ------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/auth/sign-in/email`                    | `POST`        | Anonymous                                   | Email and password (`scrypt`). Same failure for a wrong password and an unknown account.      | None needed. Sign-up is disabled, so the account already exists. Limited per IP and per normalized email (pre-authentication budget).                                                                                                                                                                                                                                                                                                                                     |
| `/api/auth/sign-out`                         | `POST`        | `user`                                      | Session cookie                                                                                | Acts on the caller's own session only.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `/api/auth/get-session`                      | `GET`, `POST` | `user`                                      | Session cookie                                                                                | Returns the caller's own session. The 12-hour idle timeout applies, as on every session-bearing `/api/auth/*` route (Q75), and `session.updateAge` is one hour so an active session keeps `updatedAt` fresh and stays valid past 12 hours of age (Q69).                                                                                                                                                                                                                   |
| `/api/auth/two-factor/enable`                | `POST`        | `user`                                      | Session cookie and password                                                                   | Own account only. Returns the TOTP URI, which is why `get-totp-uri` is not allowlisted.                                                                                                                                                                                                                                                                                                                                                                                   |
| `/api/auth/two-factor/verify-totp`           | `POST`        | `user`                                      | Session cookie or the pending two-factor challenge                                            | Own account only. A body with `trustDevice: true` is refused with `400 TRUST_DEVICE_NOT_SUPPORTED`, so every sign-in of an enrolled user is MFA-checked (Q61). Success writes an `mfa` step-up marker for the resulting session. It logs `login_succeeded` when it creates a new session and `step_up_succeeded` when it verifies an existing one (Q77). Limited per IP (pre-authentication budget) and, on an existing session, per user, 5 failures in 5 minutes (Q80). |
| `/api/auth/two-factor/generate-backup-codes` | `POST`        | `user`                                      | Session cookie and password                                                                   | Own account only. Refused with `AUTH_STEP_UP_REQUIRED` unless the session has a fresh `mfa` marker: a password alone never suffices. Codes are shown once.                                                                                                                                                                                                                                                                                                                |
| `/api/auth/two-factor/verify-backup-code`    | `POST`        | `user`                                      | Session cookie or the pending two-factor challenge                                            | Own account only. Same marker and limit as `verify-totp`.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `/api/auth/organization/set-active`          | `POST`        | `user`                                      | Session cookie                                                                                | Better Auth refuses an organization the caller is not a member of, and `resolveContext` independently re-checks membership on every request (fails closed).                                                                                                                                                                                                                                                                                                               |
| `/api/auth/sign-in/social`                   | `POST`        | Anonymous                                   | None; starts the flow with `provider: visma-connect`                                          | Registered only when SSO is configured. Authorization code with PKCE (`S256`), `state` and `nonce`. A body carrying `idToken` is refused with `400 BAD_REQUEST` before Better Auth, so a client-submitted ID token cannot bypass the code callback (Q60).                                                                                                                                                                                                                 |
| `/api/auth/callback/visma-connect`           | `GET`, `POST` | Visma Connect, through the caller's browser | The `code` and `state` Visma Connect returns (`form_post` or query), then a verified ID token | The Visma Connect `sub` must already be linked to a Tayzu user. Every failure is one identical `401 AUTH_SSO_REJECTED`. Never creates a user. The session stores the token's `sid`.                                                                                                                                                                                                                                                                                       |
| `/api/auth/link-social`                      | `POST`        | `user`                                      | Session cookie                                                                                | Links Visma Connect to the caller's own account. A body carrying `idToken` is refused with `400 BAD_REQUEST` (Q60). A Fastify pre-handler requires a fresh step-up marker first (`mfa`, or `password` when the caller has no enrolled factor), else `403 AUTH_STEP_UP_REQUIRED`, also when there is no valid session.                                                                                                                                                     |
| `/api/auth/unlink-account`                   | `POST`        | `user`                                      | Session cookie                                                                                | Own account only. Same step-up pre-handler as `link-social`. Refused if it would leave no sign-in method.                                                                                                                                                                                                                                                                                                                                                                 |
| `/api/auth/list-accounts`                    | `GET`         | `user`                                      | Session cookie                                                                                | Read-only, own account only.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `/api/auth/verify-password`                  | `POST`        | `user`                                      | Session cookie and current password                                                           | Own account only. Success writes a `password` step-up marker (5 minutes) unless a fresh `mfa` marker already exists. This is the step-up for a user without MFA.                                                                                                                                                                                                                                                                                                          |
| `/api/auth/change-password`                  | `POST`        | `user`                                      | Session cookie and current password                                                           | Own account only. A user with an enrolled factor needs a fresh `mfa` step-up marker, else `403 AUTH_STEP_UP_REQUIRED`, so the password alone never suffices (Q70). A user without MFA is unaffected. `revokeOtherSessions` is forced on, so every other session of the user ends.                                                                                                                                                                                         |
| `/api/auth/jwks`                             | `GET`         | Anonymous                                   | None; public by design                                                                        | Publishes the public keys of the `jwt` plugin, which signs the machine access tokens (`EdDSA`). No private material.                                                                                                                                                                                                                                                                                                                                                      |

## Catalog routes (`/v1`)

Served by `ALL /v1/*` through the catalog `OpenAPIHandler`. Every route takes
the same two credentials: a Better Auth session cookie, or
`Authorization: Bearer` with a machine access token, so every route here is
reachable by the `user`, `agent` and `integration` categories and by nobody
else. A missing, expired or invalid credential, a session with no active
organization, a failed membership re-check and a revoked machine credential
all answer `401 CATALOG_CONTEXT_REQUIRED`, before any handler. `tenantId`,
`actor` and `onBehalfOf` are never read from the request.

After the context is resolved, each operation asks Cerbos (`authz.check`, or
`authz.plan` for the list) before any database work, then runs inside a tenant
transaction under row-level security. A deny is `403 AUTH_FORBIDDEN`. A
cross-tenant target is `404 CATALOG_NOT_FOUND`. The roles and rules are in
[Authentication and authorization](../catalog/auth-and-rbac.md#role-and-ownership-model).

| Route                                                            | Operation                                     | Cerbos kind and action                                              | Who is allowed, inside the caller's own tenant                                                                                                            | CSRF header | Step-up                                            |
| ---------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | -------------------------------------------------- |
| `POST /v1/blueprints`                                            | `blueprints.create`                           | `catalog_blueprint`, `create`                                       | `admin`                                                                                                                                                   | Yes         | No                                                 |
| `GET /v1/blueprints`                                             | `blueprints.list`                             | `catalog_blueprint`, `list`                                         | `admin`, `member`                                                                                                                                         | No          | No                                                 |
| `GET /v1/blueprints/{blueprint}`                                 | `blueprints.get`                              | `catalog_blueprint`, `view`                                         | `admin`, `member`                                                                                                                                         | No          | No                                                 |
| `PUT /v1/blueprints/{blueprint}`                                 | `blueprints.update`                           | `catalog_blueprint`, `update`                                       | `admin`                                                                                                                                                   | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `DELETE /v1/blueprints/{blueprint}`                              | `blueprints.delete`                           | `catalog_blueprint`, `delete`                                       | `admin`                                                                                                                                                   | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `POST /v1/blueprints/{blueprint}/entities`                       | `entities.create`                             | `catalog_entity`, `create`                                          | `admin`; a `member` when the entity has no owner team; a member of the owner team; a moderator of the blueprint                                           | Yes         | No                                                 |
| `GET /v1/blueprints/{blueprint}/entities`                        | `entities.list`                               | `catalog_entity`, `list` (plan)                                     | `admin`, `member`. The plan is folded into the tenant-scoped query.                                                                                       | No          | No                                                 |
| `POST /v1/blueprints/{blueprint}/entities/search`                | `entities.query`                              | `catalog_entity`, `list` (plan)                                     | `admin`, `member`. The plan is folded into the tenant-scoped query and into every relation step of the filter; a denied plan answers `200 { items: [] }`. | Yes         | No                                                 |
| `GET /v1/blueprints/{blueprint}/entities/{entity}`               | `entities.get`                                | `catalog_entity`, `view`                                            | `admin`, `member`                                                                                                                                         | No          | No                                                 |
| `PUT /v1/blueprints/{blueprint}/entities/{entity}`               | `entities.upsert`                             | `catalog_entity`, `update`                                          | `admin`; a `member` when there is no owner team; a member of the owner team; a moderator. Denied to non-admins when `locked` is true.                     | Yes         | No                                                 |
| `DELETE /v1/blueprints/{blueprint}/entities/{entity}`            | `entities.delete`                             | `catalog_entity`, `delete`                                          | `admin`; a moderator of the blueprint; a `member` who created the entity. With `detachReferences`, also `update` on every distinct referrer.              | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `PUT /v1/blueprints/{blueprint}/entities/{entity}/status`        | `entities.writeStatus`                        | `catalog_entity`, `update`                                          | The same rule as `entities.upsert`                                                                                                                        | Yes         | No                                                 |
| `GET /v1/blueprints/{blueprint}/entities/{entity}/related`       | `entities.listRelated`                        | `catalog_entity`, `view`                                            | `admin`, `member`                                                                                                                                         | No          | No                                                 |
| `GET /v1/search/entities`                                        | `search.entities` (operation `entity.search`) | `catalog_entity`, `list` (plan)                                     | `admin`, `member`. The plan is folded into the tenant-scoped search query; a denied plan answers `200 { items: [] }` without running the search.          | No          | No                                                 |
| `GET /v1/blueprints/{blueprint}/layout`                          | `layouts.get`                                 | `blueprint_layout`, `view`                                          | `admin`, `member`                                                                                                                                         | No          | No                                                 |
| `PUT /v1/blueprints/{blueprint}/layout`                          | `layouts.set`                                 | `blueprint_layout`, `update`                                        | `admin`; a moderator of the blueprint                                                                                                                     | Yes         | No                                                 |
| `DELETE /v1/blueprints/{blueprint}/layout`                       | `layouts.reset`                               | `blueprint_layout`, `delete`                                        | `admin`; a moderator of the blueprint                                                                                                                     | Yes         | No                                                 |
| `GET /v1/blueprints/{blueprint}/views`                           | `views.list`                                  | `saved_view`, `list`                                                | `admin`, `member`. The answer has the shared views and the caller's own.                                                                                  | No          | No                                                 |
| `POST /v1/blueprints/{blueprint}/views`                          | `views.create`                                | `saved_view`, `create`                                              | A personal view: `admin`, `member`. A shared one: `admin`; a moderator of the blueprint.                                                                  | Yes         | No                                                 |
| `GET /v1/views/{view}`                                           | `views.get`                                   | `saved_view`, `view`                                                | A shared view: `admin`, `member`. A personal one: its owner.                                                                                              | No          | No                                                 |
| `PUT /v1/views/{view}`                                           | `views.update`                                | `saved_view`, `update`                                              | A shared view: `admin`; a moderator of the blueprint. A personal one: its owner.                                                                          | Yes         | No                                                 |
| `DELETE /v1/views/{view}`                                        | `views.delete`                                | `saved_view`, `delete`                                              | The same rule as `views.update`                                                                                                                           | Yes         | No                                                 |
| `GET /v1/scorecards`                                             | `scorecards.list`                             | `scorecard`, `list`                                                 | `admin`, `member`                                                                                                                                         | No          | No                                                 |
| `POST /v1/blueprints/{blueprint}/scorecards`                     | `scorecards.create`                           | `scorecard`, `create`                                               | `admin`; a moderator of the blueprint                                                                                                                     | Yes         | No                                                 |
| `GET /v1/blueprints/{blueprint}/scorecards/{scorecard}`          | `scorecards.get`                              | `scorecard`, `view`                                                 | `admin`, `member`                                                                                                                                         | No          | No                                                 |
| `PUT /v1/blueprints/{blueprint}/scorecards/{scorecard}`          | `scorecards.update`                           | `scorecard`, `update`                                               | `admin`; a moderator of the blueprint                                                                                                                     | Yes         | No                                                 |
| `DELETE /v1/blueprints/{blueprint}/scorecards/{scorecard}`       | `scorecards.delete`                           | `scorecard`, `delete`                                               | `admin`; a moderator of the blueprint                                                                                                                     | Yes         | No                                                 |
| `GET /v1/blueprints/{blueprint}/scorecards/{scorecard}/summary`  | `scorecards.summary`                          | `catalog_entity`, `list` (plan), and `scorecard`, `view`            | `admin`, `member`. It counts only the entities that the caller may list                                                                                   | No          | No                                                 |
| `GET /v1/blueprints/{blueprint}/entities/{entity}/scorecards`    | `scorecards.ofEntity`                         | `catalog_entity`, `view`, and `scorecard`, `view`                   | `admin`, `member`                                                                                                                                         | No          | No                                                 |
| `POST /v1/blueprints/{blueprint}/entities/scorecards`            | `scorecards.levels`                           | `catalog_entity`, `list` (plan), and `scorecard`, `view`            | `admin`, `member`. An entity that the caller may not list is absent                                                                                       | Yes         | No                                                 |
| `GET /v1/scorecard-groups`                                       | `scorecardGroups.list`                        | `scorecard_group`, `list`                                           | `admin`, `member`                                                                                                                                         | No          | No                                                 |
| `POST /v1/scorecard-groups`                                      | `scorecardGroups.create`                      | `scorecard_group`, `create`                                         | `admin`                                                                                                                                                   | Yes         | No                                                 |
| `GET /v1/scorecard-groups/{group}`                               | `scorecardGroups.get`                         | `scorecard_group`, `view`                                           | `admin`, `member`                                                                                                                                         | No          | No                                                 |
| `PUT /v1/scorecard-groups/{group}`                               | `scorecardGroups.update`                      | `scorecard_group`, `update`                                         | `admin`                                                                                                                                                   | Yes         | No                                                 |
| `DELETE /v1/scorecard-groups/{group}`                            | `scorecardGroups.delete`                      | `scorecard_group`, `delete`                                         | `admin`                                                                                                                                                   | Yes         | No                                                 |
| `GET /v1/appearance`                                             | `appearance.get`                              | `organization_appearance`, `view`                                   | `admin`, `member`                                                                                                                                         | No          | No                                                 |
| `PUT /v1/appearance`                                             | `appearance.set`                              | `organization_appearance`, `update`                                 | `admin`                                                                                                                                                   | Yes         | No                                                 |
| `POST /v1/teams`                                                 | `teams.create`                                | `team`, `create`                                                    | `admin`                                                                                                                                                   | Yes         | No                                                 |
| `PUT /v1/teams/{team}`                                           | `teams.update`                                | `team`, `update`                                                    | `admin`                                                                                                                                                   | Yes         | No                                                 |
| `DELETE /v1/teams/{team}`                                        | `teams.delete`                                | `team`, `delete`                                                    | `admin`                                                                                                                                                   | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `POST /v1/teams/{team}/members`                                  | `teams.addMember`                             | `team`, `updateMembers`                                             | `admin`                                                                                                                                                   | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `POST /v1/teams/{team}/members/remove`                           | `teams.removeMember`                          | `team`, `updateMembers`                                             | `admin`                                                                                                                                                   | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `GET /v1/integrations`                                           | `integrations.list`                           | `integration`, `list`                                               | `admin`                                                                                                                                                   | No          | No                                                 |
| `GET /v1/integrations/{integration}`                             | `integrations.get`                            | `integration`, `view`                                               | `admin`                                                                                                                                                   | No          | No                                                 |
| `POST /v1/integrations/github/connection`                        | `integrations.startConnection`                | `integration`, `create`                                             | `admin`                                                                                                                                                   | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `POST /v1/integrations/github/connection/finish`                 | `integrations.finishConnection`               | `integration`, `create`                                             | `admin`                                                                                                                                                   | Yes         | No                                                 |
| `PUT /v1/integrations/{integration}/mapping`                     | `integrations.updateMapping`                  | `integration`, `update`                                             | `admin`                                                                                                                                                   | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `POST /v1/integrations/{integration}/runs`                       | `integrations.sync`                           | `integration`, `sync`                                               | `admin`                                                                                                                                                   | Yes         | No                                                 |
| `POST /v1/integrations/{integration}/runs/accept-deletions`      | `integrations.acceptDeletions`                | `integration`, `sync`                                               | `admin`                                                                                                                                                   | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `GET /v1/integrations/{integration}/runs`                        | `integrations.listRuns`                       | `integration`, `view`                                               | `admin`                                                                                                                                                   | No          | No                                                 |
| `DELETE /v1/integrations/{integration}`                          | `integrations.disconnect`                     | `integration`, `delete`                                             | `admin`                                                                                                                                                   | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `GET /v1/workflows`                                              | `workflows.list`                              | `workflow`, `list`, then `execute` or `view` for each               | `admin`. `member`, only what they can launch                                                                                                              | No          | No                                                 |
| `POST /v1/workflows`                                             | `workflows.create`                            | `workflow`, `create`                                                | `admin`                                                                                                                                                   | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `GET /v1/workflows/{workflow}`                                   | `workflows.get`                               | `workflow`, `view`                                                  | `admin`                                                                                                                                                   | No          | No                                                 |
| `PUT /v1/workflows/{workflow}`                                   | `workflows.update`                            | `workflow`, `update`                                                | `admin`                                                                                                                                                   | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `DELETE /v1/workflows/{workflow}`                                | `workflows.delete`                            | `workflow`, `delete`                                                | `admin`                                                                                                                                                   | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `POST /v1/workflows/{workflow}/runs`                             | `workflows.run`                               | `workflow`, `execute`                                               | `admin`. Who the `permissions` of the trigger name; for anybody else it does not exist                                                                    | Yes         | No                                                 |
| `POST /v1/workflows/{workflow}/triggers/{trigger}/form`          | `workflows.getForm`                           | `workflow`, `execute`. `update` for a trigger that is not published | As `workflows.run`. It stores nothing, runs jq outside of any transaction, and never gives an expression (`010` D1)                                       | No          | No                                                 |
| `GET /v1/workflow-runs`                                          | `workflows.listRuns`                          | `workflow_run`, `list`                                              | `admin`. `member`, only the runs that they launched                                                                                                       | No          | No                                                 |
| `GET /v1/workflow-runs/{run}`                                    | `workflows.getRun`                            | `workflow_run`, `view`                                              | `admin`. Who launched it. Also the title and type of the steps that its trigger leads to, never their configuration (`008` D6)                            | No          | No                                                 |
| `GET /v1/workflow-runs/{run}/logs`                               | `workflows.listRunLogs`                       | `workflow_run`, `view`                                              | As the run. Only lines that the worker already looked for secrets (`007` D4)                                                                              | No          | No                                                 |
| `POST /v1/workflow-runs/{run}/cancellation`                      | `workflows.cancelRun`                         | `workflow_run`, `cancel`                                            | `admin`. Who launched it. A security event says who (`007` D1)                                                                                            | Yes         | No                                                 |
| `POST /v1/workflow-runs/{run}/attempts`                          | `workflows.retryRun`                          | `workflow_run`, `retry`, and `workflow`, `execute`                  | `admin`. Who launched it, if they may launch it now. It joins the causes of the run, and a security event says who (`007` D2)                             | Yes         | No                                                 |
| `GET /v1/blueprints/{blueprint}/entities/{entity}/workflow-runs` | `workflows.listEntityRuns`                    | `catalog_entity`, `view`, and `workflow_run`, `view` for each run   | Who can see the entity sees the title of the workflow and when. The run is `null` without the second check (`007` D6)                                     | No          | No                                                 |
| `GET /v1/workflow-inputs`                                        | `workflowInputs.list`                         | `workflow_input`, `list`, then `respond` for each                   | `admin`, `member`: only what they can answer                                                                                                              | No          | No                                                 |
| `POST /v1/workflow-inputs/{request}/responses`                   | `workflowInputs.respond`                      | `workflow_input`, `respond`                                         | A person that the step names and who did not cause the run (`055` D1). For anybody else, and for every agent, it does not exist                           | Yes         | No                                                 |
| `GET /v1/workflow-secrets`                                       | `workflowSecrets.list`                        | `workflow_secret`, `list`                                           | `admin`. Never a value                                                                                                                                    | No          | No                                                 |
| `PUT /v1/workflow-secrets/{name}`                                | `workflowSecrets.set`                         | `workflow_secret`, `set`                                            | `admin`                                                                                                                                                   | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `DELETE /v1/workflow-secrets/{name}`                             | `workflowSecrets.delete`                      | `workflow_secret`, `delete`                                         | `admin`                                                                                                                                                   | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `POST /v1/workflow-signing-key`                                  | `workflowSecrets.rotateSigningKey`            | `workflow_secret`, `set`                                            | `admin`. The answer has the new key, once                                                                                                                 | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |

The layout, view and appearance routes (`047` D4 to D7) take documents a person
wrote. Unknown and unsafe keys are refused. The limits (64 KiB and 256 items for
a layout or a view, 8 KiB for the appearance) are checked before Cerbos and the
database. A blueprint has at most 50 shared views, and 50 personal ones for each
owner. Another person's personal view is `404 CATALOG_NOT_FOUND`, exactly like a
view that does not exist, also for an administrator. The owner is always the
caller, never an input. The banner is plain text with no link. Names and texts
never reach telemetry.

The scorecard routes (`012` D4) take a definition that a person wrote. Its limits (32 KiB, 30
rules, 100 conditions) are checked before Cerbos and the database, and its conditions become SQL
only through the compiler of the filter language, with every name and value as a
parameter. A level is shown only to who may see both the entity and the scorecard. The
numbers of a scorecard are a search, with its time and its number at once. A level is
not an access control ([Scorecards](../catalog/scorecards.md)). A scorecard of another
tenant is the same as one that does not exist.

A group of scorecards (`013` D4) writes in up to 20 blueprints at once, so only administrators may. Its
limits (256 KiB, 20 blueprints, 50 groups) are checked first, and each of its scorecards has the limits above. A
refusal names a blueprint or a scorecard only to an administrator, who can see them all.

A workflow can start when a rule breaks (`013` D1 to D3). Its loop is in the worker of the workflows, with no route. It
reads and writes one tenant in each step, with the same row-level security, never evaluates a blueprint of the
system, whose identifiers can be emails, and puts in the event no name of who made the change. Everybody who caused
the change is stored with the run, so none of them can answer an approval of it (`055`).

The team routes (`053` D2 to D5) are the only ones that write `_team` and the
teams of a person; the entity routes refuse both blueprints. The caller is
authorized on `team` with their own principal, and then the system writes on
their behalf. The person goes in the body, because their identifier is an email.
A refused deletion never names a person, and shows only what the caller may see.
A team of another tenant is the same as one that does not exist.

The integration routes (`004` D9) are for administrators, through any
credential that has the role. `finishConnection` has no step-up of its own: its
`state` is signed, lasts 10 minutes and exists only for the session that did the
step-up of `startConnection`. Then GitHub has to confirm that the person controls
the account ([ADR-0036](../adr/0036-one-github-app-and-proof-of-ownership.md)).
Every reason for a refusal gives the same `403 INTEGRATION_CONNECTION_REFUSED`,
also when the account is connected to another organization. A mapping is untrusted
code: its limits are in [Mapping](../integrations/mapping.md#limits). An
integration of another tenant is the same as one that does not exist.

A field that the address names is refused in the body and in the query of every
catalog route (`053` D2). oRPC would let it replace the one in the address, and
the access log would name another target.

`GET /v1/search/entities` (`003` D5) takes `q` and an optional `limit` in the
query string, never a tenant, and answers at most `limit` items (default 20,
at most 50) across the caller's own tenant, each with only `blueprint`,
`identifier`, `title` and `match`. The query limits are checked in the
operation's `validateInput` stage, before Cerbos and before any database
connection (`003` Q53): `q` of 2 to 100 characters after trimming and NFC
normalization and with no control character, and a positive integer `limit`,
else `CATALOG_VALIDATION_FAILED`; a `limit` above 50 is
`CATALOG_LIMIT_EXCEEDED`. The prefix pattern escapes the `LIKE`
metacharacters, and the value is a bind parameter. Without a valid
context the catch-all answers `401` before the pipeline. The query text never
reaches telemetry: the operation span records only its length, and exported
spans drop the query string (`002` Q67).

`POST /v1/blueprints/{blueprint}/entities/search` (`005` D5) writes nothing. It
is a `POST` so that the filter stays out of the URL and the access logs. The
page size, the sort, the cursor and the depth, size and shape of the filter are
checked before Cerbos and the database; its names are checked against the
blueprint only after a plan that is not a denial. Every name and value is a bind
parameter. A search has 3 seconds for each statement, and each replica runs at
most 3 at once for a caller and 5 for a tenant: past that it is
`CATALOG_LIMIT_EXCEEDED` (`filter.duration` or `filter.concurrency`).

With `detachReferences: true`, `entities.delete` asks Cerbos for `catalog_entity` `update` on each distinct referrer, with its loaded attributes, before it detaches any spec-scope edge (Q65). One deny fails closed with the existing redacted reference violation and nothing is detached. Status-scope edges are system-written and point at the entity being deleted, so they are detached without a check on their observers (Q81).

Any other path under `/v1` is answered `401` when it has no valid credential
and `404` when it does. Blueprint identifiers beginning with `_` are reserved
for the `system` actor, which no HTTP credential can be.

### Step-up

The three operations marked `x-tayzu-risk: high` (`blueprints.update`,
`blueprints.delete`, `entities.delete`) need a fresh verification when a `user`
actor calls them. `createApp` applies `createStepUpGuard` to every `/v1`
operation through an interceptor, and the guard acts only on the marked ones.
Agents and integrations are never gated by step-up.

Step-up runs before the role check. The interceptor sits ahead of the
operation, and the operation is where Cerbos is asked, so a `member` calling a
high-risk route (including the high-risk identity routes below) sees the
step-up error first and `403 AUTH_FORBIDDEN` only after a successful step-up.
The order reveals nothing about the target and grants nothing.

| Session                                             | What the guard accepts                                                                                                                                                   |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Local, user with an enrolled factor                 | A `step-up-verified` marker with factor `mfa`, written by a successful `/two-factor/verify-*` in the last 5 minutes. A `password` marker does not satisfy it.            |
| Local, user without an enrolled factor              | An `mfa` or a `password` marker, the latter written by `/verify-password`, in the last 5 minutes.                                                                        |
| Established through Visma Connect (`ssoSid` is set) | An ID token from a Visma Connect re-authorization (`max_age=300`, `prompt=login`, `acr_values=urn:idp:vismaconnect:mfa`) whose `auth_time`, `acr`, `amr` and `sid` pass. |

`/api/auth/change-password` follows the local rule for an enrolled user too (Q70), as a Better Auth hook rather than the oRPC guard. A failure is `403 AUTH_STEP_UP_REQUIRED`. For a Visma Connect session, when SSO
is configured, the error carries `data.reauthorizationUrl`, built on
`BETTER_AUTH_URL` (the first entry of `ALLOWED_ORIGINS` only when it is unset,
in test), never on a request header (Q64). A marker is keyed by the
session token, so it never carries over to another session.

## Identity routes (`/v1`, behind the mount gate)

Fifteen oRPC procedures of `identity-router.ts`: the thirteen of `043` (design
D10), `044`'s `identity.users.resetMfa` and `045`'s
`identity.organization.delete` (`045` design D6). They are served by the
same `ALL /v1/*` handler as the catalog routes, so the context resolution, the
error mapping, the CSRF check and the per-principal limit of the catalog routes
apply to them. They are registered only when the mount gate is on, see
[Mount gate](#mount-gate). Every one is reachable only with a Better Auth
session cookie or a machine access token, and is allowed for an `admin` of the
caller's own tenant alone: a `member`, a machine `member` token included, gets
`403 AUTH_FORBIDDEN`. Every procedure is built with `defineIdentityOperation`
(Q45, Q57), which asks Cerbos first with the caller's tenant and no target, then
parses the input, resolves the target on the server inside the caller's tenant
(D14) and asks Cerbos again with the target's real tenant and attributes before
the handler runs. It fails closed. A cross-tenant or unknown target is
`404 CATALOG_NOT_FOUND`. `tenantId` and `actor` are never read from the input.
The Cerbos policies are `policies/resource_policies/user.yaml`,
`service_account.yaml`, `credential.yaml` and `organization.yaml` (`045` D6),
and the gating by action rather
than by the origin of the account is in
[ADR 0020](../adr/0020-cerbos-gates-invite-and-status-not-origin.md).

| Route                                            | Operation                | Cerbos kind and action      | CSRF header | Step-up                                            |
| ------------------------------------------------ | ------------------------ | --------------------------- | ----------- | -------------------------------------------------- |
| `POST /v1/users/invitations`                     | `users.invite`           | `user`, `invite`            | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `POST /v1/users/invitations/{invitation}/cancel` | `users.cancelInvitation` | `user`, `invite`            | Yes         | No                                                 |
| `POST /v1/users/invitations/{invitation}/resend` | `users.resendInvitation` | `user`, `invite`            | Yes         | No                                                 |
| `PUT /v1/users/{user}/status`                    | `users.setStatus`        | `user`, `updateStatus`      | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `POST /v1/users/{user}/mfa/reset`                | `users.resetMfa`         | `user`, `resetMfa`          | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `POST /v1/users`                                 | `users.create`           | `user`, `create`            | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `POST /v1/users/{user}/sso-account`              | `users.linkSsoAccount`   | `user`, `update`            | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `DELETE /v1/users/{user}/sso-account`            | `users.unlinkSsoAccount` | `user`, `update`            | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `POST /v1/service-accounts`                      | `serviceAccounts.create` | `service_account`, `create` | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `DELETE /v1/service-accounts/{user}`             | `serviceAccounts.delete` | `service_account`, `delete` | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `GET /v1/credentials`                            | `credentials.list`       | `credential`, `list`        | No          | No                                                 |
| `POST /v1/credentials`                           | `credentials.create`     | `credential`, `create`      | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `POST /v1/credentials/{credential}/rotate`       | `credentials.rotate`     | `credential`, `rotate`      | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `POST /v1/credentials/{credential}/revoke`       | `credentials.revoke`     | `credential`, `revoke`      | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |
| `DELETE /v1/organization`                        | `organization.delete`    | `organization`, `delete`    | Yes         | Yes, `x-tayzu-risk: high`, see [Step-up](#step-up) |

`{user}` is the `_user` identifier (an email, or `svc-…`), sent unencoded, and a
path holding `%` is Fastify's `404` (`002` Q74). Such identifiers never reach
telemetry (D16). Every procedure parses its input with one shared parser that
builds null-prototype objects, rejects `__proto__`, `constructor` and
`prototype` at every depth, rejects an undeclared field and checks length
limits before any lookup.

The mount gate also covers three plain Fastify routes: the public acceptance
and the two public password-reset routes below. The gate therefore covers
eighteen routes in all: fifteen oRPC procedures and three plain routes (`045`
design D6).

### Organization deletion route

`DELETE /v1/organization` (`identity.organization.delete`, `045` design D1 and
D6) is phase 1 of the two-phase org deletion: it revokes the tenant's access at
once and inserts the deletion marker that the purge job acts on after the
window (`ORG_DELETION_WINDOW_DAYS`, see [Secrets](secrets.md)).

- **Actor.** An `admin` of the caller's own tenant. Any admin may request it
  (`045` Q27). A `member` gets `403 AUTH_FORBIDDEN`. A machine token carries
  the fixed `member` role, so an agent or an integration is always denied.
- **Authentication.** A step-up-verified session: a Better Auth session cookie
  with a fresh step-up (`x-tayzu-risk: high`), see [Step-up](#step-up). A
  failure is `403 AUTH_STEP_UP_REQUIRED`.
- **Cerbos check.** `organization`, `delete`, allowed to `admin` only by
  `policies/resource_policies/organization.yaml`, which carries the explicit
  cross-tenant `EFFECT_DENY`. The target is the host tenant itself, resolved
  with no lookup and never read from the input.
- **Confirmation.** The organization identifier travels in the query string
  (`?confirmation=<organization identifier>`, `043` Q47 item 2) and must equal
  the host `ctx.tenantId`. A confirmation sent only in a body does not count. A
  mismatch is `400 CATALOG_VALIDATION_FAILED`. The query never reaches
  telemetry (`045` D9).
- **Mount gate.** Behind `MOUNT_IDENTITY_ROUTES`, which is off by default, see
  [Mount gate](#mount-gate). With the switch off the route answers like an
  unknown `/v1` path.
- **DAST.** The route is destructive, so it is on the scan's explicit exclusion
  list (`045` task 8.2) as an identity-document entry with its reason and
  covering test (`apps/api/src/identity/org-deletion.int.test.ts`; `046` Q110).
  Since `046` the identity document is scanned, so the exclusion is effective,
  and a conversion fails if the entry stops matching the operation. The scan
  runs against a throwaway tenant of the local CI stack.

### Public accept route

`POST /v1/auth/invitations/accept` is the first unauthenticated route that
changes data. It is a plain Fastify route, outside the tenant pipeline and not
in any OpenAPI document, and it is on the public-route allowlist of
`apps/api/src/public-routes.ts`. The invitation token is the credential. The
route derives the tenant from the invitation, never from the request, and
validates its body as an allowlist.

- **Rate limit.** A database-backed bucket per caller IP, default 10 requests
  per 60 seconds (`INVITATION_ACCEPT_RATE_LIMIT_MAX` and
  `INVITATION_ACCEPT_RATE_LIMIT_WINDOW_SECONDS`, Q138, Q140). The limiter is
  never off.
- **Session binding.** A new person needs no session. An existing account is
  accepted only with a valid session cookie (read without refreshing it, and
  passing the idle timeout, the banned check and the temporary-password check)
  whose user email equals the invitation email, so the session proves control of
  the account and the token proves the mailbox (Q38). The acceptance never sets
  or changes a password for an existing account.
- **CSRF header and origin check.** The session is read only when the request
  carries the custom header `x-csrf-token: orpc` and an `Origin` header that is
  present and exact-matches `ALLOWED_ORIGINS` (Q24, Q38, Q47). `/v1` has only
  the custom header and Better Auth's origin check covers only `/api/auth/*`,
  so the route performs its own check. A request that fails it is treated as
  having no session, and an existing account gets the uniform rejection.
- **Step-up.** Only when the invited role is `admin`, and evaluated after the
  token verifies: the same guard as the catalog operations, with the
  Visma Connect re-authorization for an SSO session.
- **Failure shape.** One uniform rejection that never reveals why the
  acceptance failed.

### Public password-reset routes

`POST /v1/auth/password-reset/request` and `POST /v1/auth/password-reset/confirm`
(`044` D1, D2) are the second and third unauthenticated routes that act on an
account. Both are plain Fastify routes outside the tenant pipeline, are not in
any OpenAPI document, and are on the public-route allowlist of
`apps/api/src/public-routes.ts` with a reason each. They exist only when
`MOUNT_IDENTITY_ROUTES` is `true`. With the switch off they answer like an
unknown `/v1` path, see [Mount gate](#mount-gate).

- **Request route.** Body `{ "email" }`. It answers `200 { "accepted": true }`
  for every address, with a minimum response time
  (`PASSWORD_RESET_MIN_RESPONSE_MS`, default 400 ms), so a known and an unknown
  address, a banned user and a user with no local password look the same. Only
  an admitted request issues a token and sends mail (kill switch,
  recipient-domain allowlist, disabled tenants, then the recipient, IP and
  global caps). A refused request changes no earlier token. A dependency that
  fails while the account is checked or the caps are counted (a read, or the
  cap store) gets the same padded `200`, issues no token and is logged as
  `dependency_failure`, so an outage does not tell a known address from an
  unknown one (`044` Q35). Malformed, cross-site and over-limit requests
  answer `400` or `429`, which depend on the request alone. Mounting these
  routes without the email path fails startup: `createApp` itself refuses a
  start with the switch on and no email settings (`044` D9, Q36).
- **Confirm route.** Body `{ "id", "token", "newPassword", "factor"? }`. The
  token, 256 bits of CSPRNG output stored as a digest, is the credential and
  travels in the body, never in a URL. Every account- or token-dependent
  refusal is one uniform `404 CATALOG_NOT_FOUND`. A user with a second factor
  must send it in the same request (`AUTH_STEP_UP_REQUIRED` otherwise), and a
  wrong factor spends the token's attempt budget. A completed reset changes the
  password, consumes the token and revokes every session in one transaction,
  then sends a notice.
- **CSRF header and origin check.** Both routes require
  `x-csrf-token: orpc` and an `Origin` in `ALLOWED_ORIGINS` before any lookup.
  They never read a session, so a request without either is always rejected.
- **Rate limits.** The per-IP buckets above. They are only as trustworthy as the
  proxy trust (`TRUST_PROXY_HOPS`, `TRUST_PROXY_CIDRS`), whose values `046`
  verifies against the ingress.
- **Parsing and caching.** The strict `043` parser (null-prototype objects,
  `__proto__`, `constructor` and `prototype` rejected at every depth,
  undeclared fields such as `redirectTo` rejected, lengths checked first).
  Every response carries `Cache-Control: no-store` and `Pragma: no-cache`.
- **No client-supplied redirect.** The link in the email is built from
  `PASSWORD_RESET_LINK_BASE_URL` and the fixed path `/reset-password`, with the
  identifier and token in the URL fragment. Since `003` the web app serves
  that page, so the link is live wherever `WEB_DIST_DIR` is set and the routes
  are mounted: `/reset-password` reads the fragment before the first render,
  removes it from the address bar with `history.replaceState` and keeps both
  values in component state only, then calls the confirm route on the user's
  click (`003` D11, Q78). See [Web UI](#web-ui-003).
- **Source IPs for forensics (SEC16).** No signal carries the caller IP. The
  source of IP forensics for these routes is the Container Apps ingress logs,
  correlated with the trace id of the security events
  (`catalog.security.password_reset_denied`, `recovery_email_suppressed`). Their
  retention is declared in `046` (design D10), a first-deployment item.
- **Admin route.** `POST /v1/users/{user}/mfa/reset` (`identity.users.resetMfa`)
  is an authenticated oRPC procedure behind the same switch, with Cerbos and
  step-up. It is not a public route.

### Invitation link

The email carries a link built from `INVITATION_LINK_BASE_URL` (outside test it
is required, `https` and one of `ALLOWED_ORIGINS`, Q32) and the fixed path
`/accept-invitation`. The invitation identifier and token travel in the URL
fragment, which browsers never send to a server. Until `003` no page served
that path and the link was inert. Since `003` the web app serves
`/accept-invitation` wherever `WEB_DIST_DIR` is set: the page strips the
fragment as the reset page does, keeps the identifier and token in component
state only, and calls the accept route only on a click (`003` D11, Q79, Q80).
With `MOUNT_IDENTITY_ROUTES` off the page still renders, but the accept route
answers like an unknown `/v1` path, so nothing accepts the invitation. See
[Web UI](#web-ui-003).

### Mount gate

`MOUNT_IDENTITY_ROUTES` (`mountIdentityRoutes`) is **off by default** (D15). With
it off, none of the eighteen routes is registered, and each answers like an
unknown `/v1` path: `401 CATALOG_CONTEXT_REQUIRED` without a valid credential
and the oRPC `404` with one. State today: the switch is off, `identity.*` is not
mounted over HTTP, and the routes are exercised in process and by tests only. The
hard rule (`002` Q73) is that they are not mounted before the hand-offs from
`002` (group 13 of `043`) are done. Turning the switch on in a deployment is a
first-deployment gate for `049`.

### Identity OpenAPI document

`openapi/identity.openapi.json` lists the fifteen oRPC routes (not the three
plain routes) with paths, methods, path parameters and `x-tayzu-risk` only, with no
request or response schemas (Q52): the router hand-parses its input and the
change adds no schema dependency.

Since `046` (design D13, I2) the DAST API scan runs a second, passive pass over
this document, against a throwaway tenant of the local CI stack with the
non-sending email sender and `MOUNT_IDENTITY_ROUTES` on (`scripts/ci/dast.sh`):

- **Target user.** `scripts/ci/zap-seed.ts` creates a member, enrolls TOTP for
  it and disables it. Every `{user}` path parameter of the scanned copy names
  that member, never the scanning admin (Q112).
- **Bodies.** The scanned copy, never the committed document, gets one example
  body per operation that takes one (`scripts/ci/dast-identity-bodies.json`),
  each parsed by the router's own input schemas in a unit test. The status
  example is `Active`, so the scan order cannot leave the target disabled
  (Q111).
- **Exclusions.** Only operations that cannot be targeted safely: organization
  deletion, service-account deletion (no service account is seeded) and the
  `{credential}` and `{invitation}` operations (no id to send). Each names its
  reason and covering test in `scripts/ci/dast-exclusions.json` (Q110).
- **Coverage.** Every other identity operation must answer 2xx, and a new
  operation that is neither scanned nor excluded fails the scan, naming it. A
  final TOTP step-up proves the scanning admin is still active and enrolled.

The scan still checks reachability, status codes and passive findings, not
body schemas, which the document does not declare.

## Health, machine credential, back-channel and re-authorization routes

| Route                                         | Method | Actor category                                         | Authentication                                                                                                                                                                                                                                                                                                                                                                                                          | Authorization check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------- | ------ | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/healthz`                                    | `GET`  | Anonymous                                              | None, by design                                                                                                                                                                                                                                                                                                                                                                                                         | Liveness only. Answers `200 {"status":"ok"}` with no dependency check and no detail. Not rate limited. It shares the headers, CORS and `no-store` controls of every route.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `/v1/auth/token`                              | `POST` | `agent`, `integration`                                 | Client id and secret of a machine credential in the JSON body, checked with `verifyApiKey`. A missing or non-string field is `400`. Any other failure is one identical `401 AUTH_INVALID_CREDENTIALS`.                                                                                                                                                                                                                  | Shared rate limits by address and by client id (see [Token-exchange rate limit](#controls-that-apply-before-a-route-runs)). Mints a 1-hour `jwt`-plugin token for the credential's tenant, actor and fixed `member` role; a credential without the `member` role fails closed. Revocation is checked on use within 5 seconds. Exempt from the per-principal limiter and from the CSRF check.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `/v1/auth/visma-connect/backchannel-logout`   | `POST` | Visma Connect (unauthenticated)                        | None, by design. The caller is Visma Connect's infrastructure, so there is no cookie and no CSRF header. The `logout_token` is the only proof.                                                                                                                                                                                                                                                                          | Answers `404` when SSO is not configured. Fail-closed validation in the order the code runs it: `typ` `logout+jwt`, `iss`, `aud`, `iat` and `exp` (30 seconds of skew, and `exp - iat` at most 300 seconds, `048` D8), the back-channel `events` member, no `nonce`, a `sid` or `sub`, then the signature against the discovered JWKS (`RS256`, discovery and keys cached per app for at most ten minutes, an unknown `kid` refreshed at most once a minute, never an expired copy) last, so a token that fails a cheap check triggers no outbound fetch, and finally `jti` replay, recorded through the partial unique index of migration `0016` in the same transaction as the session delete, so concurrent deliveries are processed once and a failed delete consumes nothing. Rate limited per source IP in the shared store (`backchannel_logout`), before any verification. Answers `200` for every well-formed request whatever the outcome, and `400` only when `logout_token` is missing. Revokes only Visma Connect sessions. |
| `/v1/auth/visma-connect/reauthorize/callback` | `GET`  | Visma Connect, through the caller's browser            | The single-use, unguessable `state` (10 minutes), bound to the session that started the re-authorization; the session cookie of that same session, compared in constant time (`session_mismatch` otherwise); and the ID token's `nonce`, drawn at the start and checked after the exchange (`048` D6). `code` arrives in the query only (`response_mode=query`); a form `POST` is the `415` of any unknown `/v1` route. | Exchanges the `code` for an ID token and stores it under that session for the step-up guard, which validates it. Without `WEB_DIST_DIR` it answers a bare `200`, or `400` for any failure, with nothing from the provider in the body. With `WEB_DIST_DIR` set it answers `303 See Other` to a fixed path instead, see [Callback redirect](#callback-redirect). Always registered; without SSO configured it can only fail.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `/v1/integrations/github/webhook`             | `POST` | GitHub (unauthenticated)                               | The `x-hub-signature-256` header: an HMAC-SHA256 of the raw body, compared in constant time with one or two secrets, before the body is parsed. No cookie and no CSRF header.                                                                                                                                                                                                                                           | `404` with no GitHub App. In this order: the budget by address, the type and size of the body, the signature (`401`), the delivery id (a UUID), the JSON, the budget by installation. Then it stores the type, the action and the ids of the event, and answers `202`, also for an event it does not use and for an installation that nobody has. It inserts as `tayzu_app`, which cannot read the table. No text of the body is stored or logged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `/v1/workflow-callbacks`                      | `POST` | Who received a webhook of a workflow (unauthenticated) | A `Bearer` token: the tenant, the run, the node and its end, signed with HMAC-SHA256 and a key that is used for nothing else. Compared in constant time with one or two keys, before the body is parsed. No cookie and no CSRF header.                                                                                                                                                                                  | `404` without the keys. In this order: the budget by address, the type and size of the body, the token (`401`), the report (`400`). The tenant comes from the token, never from the body. It stores the report of that node, once: a second one, or a late one, is `409`. There is no Cerbos check, because the token is the permission, for one node only (`006` D10). No operation returns the report as it came, and no text of it is logged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `/v1/workflow-callbacks/logs`                 | `POST` | Who received a webhook of a workflow (unauthenticated) | The same token as the report, checked in the same way.                                                                                                                                                                                                                                                                                                                                                                  | The same order and the same answers, and `409` with `WORKFLOW_LOG_FULL` when the step has all the lines that it can have. The lines are stored hidden: no operation reads them until the worker hides the secrets and the tokens in them, and it deletes them when it cannot (`007` D4). They are texts and never HTML. A link has to be `https` with no user or password, and the page shows it whole. No line and no link is logged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Web UI (`003`)

The web app of `003-catalog-ui-core` is current: it was the planned `Web UI`
surface of `003` and is now served by `apps/api` itself, on the API's own
origin ([ADR-0025](../adr/0025-same-origin-web-hosting.md)). It is a
single-page app: the server hands out static files, and every piece of data
reaches the browser through the `/v1` and `/api/auth` routes above, with the
same session cookie, CSRF header and checks as any other client. The pages,
their client-side rules and the browser storage inventory are in
[Catalog UI](../catalog/catalog-ui.md).

| Route                                                          | Method        | Actor category                              | Authentication                                                                                                                                                       | Authorization check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------- | ------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| HTML pages: the SPA fallback `/*` on an [app path](#app-paths) | `GET`, `HEAD` | Anonymous, or a `user`'s browser            | None, by design. The fallback never reads the session: authentication happens in the API calls the page then makes.                                                  | None: the same static `index.html` for every path, with no data in it. Registered only with `WEB_DIST_DIR`. A reviewed `PUBLIC_ROUTE_ALLOWLIST` entry ("static, public by nature, no data"). `text/html; charset=utf-8`, `Cache-Control: no-store`, the response's own style nonce in its `tayzu-style-nonce` meta, and the [SPA fallback rate limit](#controls-that-apply-before-a-route-runs). Any other method on an app path is Fastify's `404`.                                                                                                                                       |
| Hashed assets `/assets/<file>`                                 | `GET`, `HEAD` | Anonymous, or a `user`'s browser            | None, by design                                                                                                                                                      | None: static build output. `@fastify/static` with `wildcard: false` (the file list is read once at startup, one route per file, so a request never reaches the file system with a client path), `dotfiles: 'deny'`, `index: false`, no listing, `Cache-Control: public, max-age=31536000, immutable`. A missing asset is Fastify's `404`. A reviewed prefix entry for `/assets/` in `PUBLIC_ROUTE_ALLOWLIST` (Q39).                                                                                                                                                                        |
| Root build files `/theme-init.js`, `/favicon.svg`              | `GET`, `HEAD` | Anonymous, or a `user`'s browser            | None, by design                                                                                                                                                      | None: two fixed names, each read into memory once at startup with its fixed content type and served with `Cache-Control: no-cache`; nothing else in the build root can be served, and a file the build does not ship has no route (Q58). An exact `PUBLIC_ROUTE_ALLOWLIST` entry each.                                                                                                                                                                                                                                                                                                     |
| `/v1/me`                                                       | `GET`, `HEAD` | `user`                                      | Session cookie only. The `authorization` header is dropped before Better Auth reads the headers, so a machine access token is no session and gets the uniform `401`. | No Cerbos check: it returns the caller's own session state only, read from the session, never from the path, query or body. See [`GET /v1/me`](#get-v1me).                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `/v1/csp-reports`                                              | `POST`        | Anonymous (a browser reporting a violation) | None, by design (`048` D9). No cookie, session, CSRF header or Origin is read.                                                                                       | None: it only counts. A reviewed `PUBLIC_ROUTE_ALLOWLIST` entry. Only `application/csp-report` and `application/reports+json` (anything else is the `/v1` hook's `415`), at most 8 KiB, at most 20 entries of a batch, 60 reports per minute per address in a capped in-memory store (per replica), parsed into null-prototype objects with `__proto__`, `constructor` and `prototype` refused at every depth. Always an empty `204`. Only the directive is read and counted on `tayzu.web.csp_violations`; spoofable, so `046` alerts on trends only. Covered by the scripted DAST probe. |
| `/v1/search/entities`                                          | `GET`, `HEAD` | `user`, `agent`, `integration`              | Session cookie or machine access token, through the `/v1/*` catch-all                                                                                                | Cerbos `catalog_entity` `list` (plan), see [Catalog routes](#catalog-routes-v1).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `/v1/auth/visma-connect/reauthorize/callback` (the redirect)   | `GET`         | Visma Connect, through the caller's browser | The single-use `state`, the session cookie and the `nonce`, as in the [table above](#health-machine-credential-back-channel-and-re-authorization-routes)             | The same exchange. With `WEB_DIST_DIR` set, the answer is a `303` to a constant path, see [Callback redirect](#callback-redirect).                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

### App paths

One predicate, `isSpaPath(pathname)` in `apps/api/src/spa-paths.ts`, decides
an app path, both for the SPA fallback and for the span template `/{spa}` of
the HTTP server spans. It reads the raw pathname (undecoded, without the
query) and is case-sensitive, like Fastify's router. A path is an app path
unless it is `/v1`, `/api` or `/assets` or lies under one of them (whole
segments only), or it is exactly `/healthz`, `/theme-init.js` or
`/favicon.svg`. There is no file-extension rule, because a `_user` entity page
(`/catalog/_user/alice@example.com`) and an identifier such as `v1.2` hold a
dot. A non-app path that reaches `GET /*` (an unknown `/api/...` or
`/assets/...` path) gets Fastify's own `404`, exactly what the server answers
without a build. The request-target rule runs first, so a path with `%`, `//`
or a backslash never reaches the fallback (it is the bare `404` of that rule,
whose JSON `message` repeats the target to the same client only, `003` Q81).

Every app path exports the span route `/{spa}`, at any status and for any
method, so a `_user` email in the address bar never reaches telemetry.

### `GET /v1/me`

A plain Fastify route (`003` D8, Q13, Q54), registered before the `/v1/*`
catch-all as token exchange is, and in no public allowlist, so
`route-auth-allowlist.int.test.ts` keeps proving it closed to an anonymous
caller. `resolveSessionState` of `@tayzu/auth` runs `resolveContext`'s session
checks in their order, but records a marker as a gate instead of rejecting it.

- **Uniform `401`.** No session, an idle or expired session, a banned user, a
  failed marker lookup, no active organization, a failed membership re-check, a
  tenant with a `pending` or `purged` deletion marker and a disabled `_user` all
  answer the same `401 CATALOG_CONTEXT_REQUIRED` body as the catch-all, so the
  route reveals nothing an anonymous caller cannot learn.
- **`200`**, with `Cache-Control: no-store`: `{ user: { id, name, email },
organization: { id, name }, role, signInMethod, mfa: { enrolled }, gate }`.
  Every value is the caller's own. `gate` is `password_expired`,
  `password_change_required`, `mfa_enrolment_required` (the re-enrolment
  marker, or an admin or owner without an enrolled factor) or `none`. The
  shell uses it to send the user to the page of the gate; the `/v1` catch-all
  still refuses a gated session on its own.
- **Rate limit.** The per-principal bucket, see
  [Controls](#controls-that-apply-before-a-route-runs).
- **Telemetry.** The span `identity.session.me` carries the gate and, for a
  valid session, `tayzu.tenant.id`; the names, the email and the organization
  name never reach a signal.

### Callback redirect

With `WEB_DIST_DIR` set, the Visma Connect re-authorization callback answers
`303 See Other` instead of JSON (`003` D11, Q14, Q56):

| Outcome                                                      | Answer                                                                       |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| The exchange succeeded                                       | `303`, `Location: /step-up/complete`                                         |
| Unknown, expired or malformed `state`, or a failed exchange  | `303`, `Location: /step-up/complete?result=failed`                           |
| The callback's own limiter refused the request               | `303`, `Location: /step-up/complete?result=rate_limited`, with `Retry-After` |
| The limiter store or the database failed before the exchange | The sanitized JSON `500 INTERNAL`, with no `Location`                        |

Each `Location` is a constant in `server.ts`, never derived from the request,
the OIDC `state` or the provider's answer, so the route cannot be an open
redirect. The page it lands on is public and reads only a return path that
the app itself stored (`tayzu.stepUp.returnTo`, validated as an in-app path
both when it is stored and when it is read). Without `WEB_DIST_DIR` the answers
are unchanged. A successful callback logs `auth.security.step_up_succeeded`
with `tayzu.auth.method` `visma_connect`; a failed one logs
`auth.security.reauthorization_failed` (see
[Authentication and authorization](../catalog/auth-and-rbac.md#step-up-in-the-web-app-change-003)).

### Browser-side controls

- **Same origin only.** The CSP allows no other origin for scripts, styles,
  images, fonts, connections, frames or workers, and `form-action 'self'`.
  The app leaves the origin only by a top-level navigation to an absolute
  `https:` Visma Connect URL that the API returned, after the user's click.
  The build check (`pnpm --filter @tayzu/web check:bundle`) fails on an
  inline script or style in `index.html`, an `http:` or `https:` origin in
  it, a Secret-class name of [Secrets](secrets.md) in any built file, and a
  `VITE_*` environment read in the sources.
- **The session cookie stays HTTP-only**: no code reads `document.cookie`
  (lint-enforced).
- **The tenant comes from the session.** No request carries a `tenantId`, an
  organization id or an actor.
- **Link pages.** `/reset-password` and `/accept-invitation` remove the
  fragment from `location` before any request, keep its values in component
  state only, send nothing without a click, and every response carries
  `Referrer-Policy: no-referrer`. `web-page-rules.http.int.test.ts` and
  `apps/web/e2e/links.spec.ts` assert it.
- **Return paths** (`returnTo`, the stored step-up path) are accepted only as
  a signed-in in-app route, so sign-in and step-up are not open redirects.
- **No client telemetry and no client logging** (`console` is banned), so
  tenant free text never leaves the page.

## Maintenance workflow entry point (`workflow_dispatch`)

`.github/workflows/identity-maintenance.yml` (`045` design D3, Resolved
decisions Q41, Q55, Q64, Q153) is not an API route, but it is the one entry
point that reaches production data from outside `apps/api`: it starts Azure
Container Apps Jobs that run inside the VNET as `tayzu_deletion_admin`,
`tayzu_app` and `tayzu_auth`. Nothing else starts those three jobs.

| Entry point                                  | Trigger                                                                              | Actor category                                                                            | Authentication                                                                                                                                                                                                                                                                        | Authorization check                                                                                                                                                                                                                                                                                                                                                                                                                                  | What it can start                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Identity maintenance` workflow, job `start` | `workflow_dispatch` only, from `refs/heads/master` only (a job condition on the ref) | A repository member with permission to run workflows, approved by the second human (Q153) | GitHub's own authentication of the actor, then the review of the `identity-maintenance` environment (required reviewers with "prevent self-review"), then OIDC (`id-token: write`, no stored cloud secret) to an Azure federated identity whose subject is pinned to that environment | The environment's required reviewers, deployment branches limited to `master` and the federated identity's Azure role, limited to starting the named jobs and scoped to those job resources. The operator id is `gh:` plus the numeric `github.actor_id`, never the login, handed to the job through `env` (Q70). `CODEOWNERS` (`@nahuex`, with the second human) covers the workflow, its actions, the `CODEOWNERS` file and `apps/api/scripts/**`. | One of three named Container Apps Jobs, chosen by the `job` input (a `choice`): `tayzu-cancel-org-deletion` (the reversal, with `TAYZU_TENANT_ID` validated against the tenant-id pattern before the Azure login), `tayzu-backfill-user-blueprint` and `tayzu-reconcile-users` (`043` D9). Nothing else: not the purge job, not the bootstrap CLI (Q91) and not `recover-admin-mfa` (Q155). |

- **No repository code on the runner.** There is no checkout and no setup step.
  The steps are an input check, the SHA-pinned `azure/login` and one
  `az containerapp job start` call, so no repository code runs on a runner that
  holds the OIDC token (`045` Q173).
- **Inputs.** Every input reaches the steps through `env`, never as an
  expression inside `run:`. The `az` flags are an allowlist, and `--env-vars`
  passes only the fixed names `TAYZU_OPERATOR_ID` and `TAYZU_TENANT_ID`
  (`045` Q174). `identity-maintenance-workflow.test.ts` asserts these rules on
  the file's text.
- **Start overrides.** Whether a job start can override the job's command,
  arguments or image, and whether `--env-vars` needs `--container-name`, is
  confirmed in `049`'s sandbox rehearsal (Q157, Q174). The GitHub and Azure
  settings are human-owned; their checklist is in
  [Secrets](secrets.md#github-settings-checklist-of-the-maintenance-workflow).
- **Re-runs.** The first step refuses a run whose triggering actor differs from
  the actor of the first run, so the operator id recorded by the job is always
  the person who started that run (`045` Q177).
- **No administrator bypass.** The environment's administrator bypass is off
  and the `master` ruleset has no bypass actors, so the second approver and the
  code-owner review cannot be skipped by an admin account (`045` Q179, item 6
  of the settings checklist).
- **Not enabled yet.** The workflow cannot be enabled until the second human is
  a reviewer of the environment and a code owner (Q153), a first-deployment
  gate for `049`.

## Deployment workflow entry points (`pull_request` and `workflow_dispatch`)

`.github/workflows/deploy.yml` (`046` design D9; Q12, Q29, Q42, Q46, Q109) is
not an API route either, but it plans, applies and releases the environments.
Every job that logs in to Azure has
`if: vars.TAYZU_DEPLOY_ENABLED == 'true'`, so the workflow is inert until
`049` sets that variable after the second human is a reviewer
(`G-SECOND-HUMAN`, then `G-DEPLOY-ENABLED`).

| Entry point                            | Trigger                                                                                                                                                                        | Actor category                                                                                       | Authentication                                                                                                                                                                                    | Authorization check                                                                                                                                                                                                    | What it can start                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Deploy` workflow, `pull_request`      | A pull request that touches `infra/**`                                                                                                                                         | Anyone who can open a pull request on the repository, approved by the second human (Q42)             | GitHub's own authentication, then the review of the `plan-sandbox` environment ("prevent self-review"), then OIDC (`id-token: write`, no stored cloud secret) to the plan identity                | The environment's required reviewers and the plan identity's roles: Storage Blob Data Reader on the sandbox state container and encrypt and decrypt on the sandbox state key only                                      | The `plan` job only, against the **sandbox only** (Q109): `tofu plan -lock=false` of the pull request's `infra/` and the encrypted plan file as an artifact. The `apply` and `release` jobs require `workflow_dispatch` on `refs/heads/master`, so a pull request never applies, releases or decrypts the production state. `049` proves the plan identity can plan (`G-T12-PLAN-IDENTITY-READER`).                                                                                                                                                                                                                 |
| `Deploy` workflow, `workflow_dispatch` | A manual run with two `choice` inputs: `environment` (`sandbox` or `production`) and `scope` (`full`, `infrastructure` or `images`, [Secrets](secrets.md#scope-of-a-dispatch)) | A repository member with permission to run workflows, approved by the second human at each job (Q12) | GitHub's own authentication, then the review of `plan-<env>`, `deploy-<env>` and `release-<env>` in turn, then OIDC to the plan, apply and release identities, each pinned to its own environment | The environments' required reviewers and branch rules (`G-DEPLOY-ENABLED`); `apply` and `release` run only from `refs/heads/master`; each identity's roles, scoped to its environment (`G-RWF-RELEASE-IDENTITY-ROLES`) | A plan of the chosen environment; the apply of exactly that plan file (`G-RWF-PLAN-DECRYPT`); the release: the three images pushed by commit, the migration job run and awaited, the jobs and the API rolled by digest (`G-RWF-DIGEST-MATCH`, `G-RWF-YAML-UPDATE-KEEPS-SECRETS`) and a smoke request through Front Door (`G-RWF-HEALTHZ-FRONT-DOOR`). The scope selects which of these jobs run. First apply, scope `infrastructure`: `G-APPLY-SANDBOX-INFRASTRUCTURE`, `G-APPLY-PRODUCTION-INFRASTRUCTURE`. First apply with workloads, scope `full`: `G-APPLY-SANDBOX-WORKLOADS`, `G-APPLY-PRODUCTION-WORKLOADS`. |

- **No repository script on a runner with a token.** No job that holds an
  OIDC token runs the setup action or a repository script; inputs reach the
  steps only through `env` (design D9, N5). The `plan` job does run the
  pull request's OpenTofu configuration, which is why it needs the second
  human's approval and why a pull request plans the sandbox only.

### Public workflow logs

This repository is public, so anyone can read the logs of its workflow runs
(`049` D7). The runner prints a job's `env` block in every step and masks only
GitHub secrets.

- **Kept out.** The two notification addresses, the monthly budget and the
  database administrator password are GitHub secrets, so the runner masks them
  ([Secrets](secrets.md#variables-and-secrets-of-the-deployment-workflow)).
  `sensitive = true` hides a value from the plan text only, not from the `env`
  block. Every `az containerapp ... update` runs with `--output none`, because
  its output is the whole resource configuration.
- **Residual: what stays visible.** Resource names, Azure and Entra
  identifiers, the public host name, and the relay's host, recipient domains
  and public DNS values. None is a secret or gives access by itself.
- **Residual: the two addresses in the `apply` job (`049` Q34).** The
  notification addresses are secrets of the `plan-<env>` environment only, so
  the runner does not mask them in the `apply` job, which reads them from the
  plan file. OpenTofu hides them, but an error text of the provider could show
  them. No such error has been seen, and masking them would copy two more
  secrets into another environment.
- **Residual: a masked budget can be inferred (`049` Q34).** The runner masks
  every occurrence of a secret's value. If the monthly budget equals a number
  that is public in `infra/`, the mask in a known place reveals it. Choose a
  budget that appears nowhere in `infra/`.

### The database server's log

The PostgreSQL server sends its log to the environment's workspace (table
`PGSQLServerLogs`). By default an error logs its `DETAIL`, which quotes the
whole row, for example a session token or an address.

- **Kept out.** The IaC sets `log_error_verbosity` to `terse`
  (`infra/modules/database/main.tf`, policy `TAYZU_DB_008`), so the server never
  logs the `DETAIL` (`049` Q36). `G-TEL-NO-THIRD-PARTY-ERROR-TEXT` proves it
  with a forced error.
- **Residual: one malformed value.** The primary message of an error can still
  quote one value, for example a malformed `uuid`. The API validates its input
  before the database, and the statement is logged with placeholders.

## Public Azure endpoints outside the edge

Front Door is the only public endpoint of the application. These Azure
resources also keep a public endpoint, because GitHub-hosted runners or the
collector reach them from outside the VNET (`046` design N21). None of them
accepts a shared key, an admin user or an anonymous caller: each accepts only
Entra tokens.

| Endpoint                                | Declared in                                                                    | Why it is public                                                                    | Who can use it                                                                                                                                                                                                                                                                                                                                                                            | `049` step                                                                                                                                         |
| --------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Container registry                      | `infra/modules/identities/main.tf` (Standard, `public_network_access_enabled`) | GitHub-hosted runners push the images to it (design D5, Q39)                        | Admin user and anonymous pull off, no token or scope map: only the release identity pushes (`AcrPush`) and only the workloads' managed identities and the plan identity, which reads the `master` tag's digest for a pull request's plan (Q116, Q117), pull (`AcrPull`). A private endpoint would need self-hosted runners in the VNET; that is a ticket if the residual is not accepted. | `G-NEG-VAULT-PG-REGISTRY` (an anonymous pull is refused), `G-RWF-RELEASE-IDENTITY-ROLES`; the residual is accepted or ticketed in `G-REL-FULL-SSA` |
| State storage account                   | The bootstrap, outside `infra/` (design D2, N6; [Secrets](secrets.md))         | The `azurerm` backend runs on GitHub-hosted runners                                 | Shared-key access disabled, so Entra only (`use_azuread_auth = true`), TLS 1.2, one container per environment; the apply identity writes only its own container, the plan identity reads only (`-lock=false`), and no human holds a data role outside PIM. The state is encrypted (D2, Q30).                                                                                              | `G-BOOTSTRAP`, `G-STATE-STORAGE-CONTROLS`, `G-T12-PLAN-IDENTITY-READER`, `G-STATE-DECRYPTED-INSPECTION`                                            |
| Bootstrap key vault                     | The bootstrap, outside `infra/`; used by `infra/encryption.tf`                 | The `azure_vault` key provider calls Key Vault Encrypt and Decrypt from the runner  | Holds one RSA state key per environment and nothing else; the plan and apply identities hold encrypt and decrypt on their own environment's key only. Purge protection, a `CanNotDelete` lock and a key backup.                                                                                                                                                                           | `G-BOOTSTRAP`, `G-RWF-PLAN-DECRYPT`                                                                                                                |
| Application Insights ingestion endpoint | `infra/modules/monitoring/main.tf` (`DisableLocalAuth = true`)                 | The collector exports to it from the environment; no private link scope is declared | Local authentication off, so the instrumentation key alone ingests nothing: only the collector's managed identity, with Monitoring Metrics Publisher on this component only (Q65; `infra/modules/identities/main.tf`).                                                                                                                                                                    | `G-COLLECTOR-INGESTION`, `G-COLLECTOR-OUTAGE-QUEUE`                                                                                                |

## Blocked routes

These answer `404`, the same as a path that does not exist. They must never
be added to `ALLOWED_AUTH_ROUTES`. The reasons are the design decisions
named.

| Route or group                                                                                                            | Why it is blocked                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/auth/sign-up/email`                                                                                            | Public self sign-up is disabled (D22). It is off in Better Auth too, so an in-process call is refused as well.                                                                                                                                                                                                       |
| `POST /api/auth/admin/create-user`                                                                                        | Users are created only by `identity.users.create` or the bootstrap script, both in-process (D22).                                                                                                                                                                                                                    |
| `/api/auth/organization/invite-member`, `/update-member-role`, `/remove-member`, `/create`, `/delete`                     | A second, ungoverned authorization path next to Cerbos (D18). Membership changes go through Cerbos-gated procedures that call `auth.api.*` in-process.                                                                                                                                                               |
| `/api/auth/api-key/create`, `/get`, `/list`, `/update`, `/delete`                                                         | Machine credentials are created and revoked through Cerbos-gated code, never through the plugin's own routes (D18, D5).                                                                                                                                                                                              |
| `/api/auth/token` (the `jwt` plugin's session-bound route)                                                                | Needs a session and signs the user, not a machine credential. The machine access token is minted by `POST /v1/auth/token`. (`/api/auth/jwks` is allowlisted.)                                                                                                                                                        |
| `/api/auth/two-factor/get-totp-uri`, `/api/auth/send-verification-email`, `/api/auth/verify-email`                        | Removed from the allowlist. `/two-factor/enable` already returns the TOTP URI, and no email-verification flow exists (Q52, Q56).                                                                                                                                                                                     |
| Better Auth's own reset routes (`/api/auth/request-password-reset`, `/api/auth/reset-password` and the callback by token) | Replaced by the two Tayzu routes (`044` D1, Q2): Better Auth's token is stored in clear, travels in a query string and a redirect, and its request path ignores the caps, `banned` users and the mount switch. They stay off the allowlist and answer the same `404` as an unknown path, asserted by the drift test. |
| Every other `/api/auth/*` path                                                                                            | Deny by default (D18). A CI test enumerates Better Auth's mounted routes against the allowlist and fails when a new one appears unlisted.                                                                                                                                                                            |

## Not reachable over the network

| Capability                                                                                        | How it is reached                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every `identity.*` procedure                                                                      | In-process through `createRouterClient`. Over HTTP only when `MOUNT_IDENTITY_ROUTES` is `true`, which is off by default, see [Mount gate](#mount-gate). Cerbos-gated on the `user`, `service_account`, `credential` or `organization` kind.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Machine credential creation and revocation (`createMachineCredential`, `revokeMachineCredential`) | In-process only. The only HTTP path is `identity.credentials.*` and `identity.serviceAccounts.*`, behind the same switch.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Hard rule (Q73)                                                                                   | `identity.*` and the machine-credential routes are not mounted over HTTP before group 13 of `043` (hand-offs from `002`) is done.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Break-glass MFA recovery CLI (`recover:admin-mfa`)                                                | Run out of band by an operator from the operator path (the Cloud Shell row below) under Azure PIM (`044` D12, `046` D17). Never mounted. It connects as `tayzu_auth` and loads no Better Auth signing key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Operator path (Azure Cloud Shell with VNET isolation)                                             | Declared in `046` (design D17, Q47). Cloud Shell runs in its own container subnet (`10.20.4.0/24`), delegated to container instances, with its relay reached through a private endpoint and a storage account with public access off (task 5.6). Only the PIM operator group may use it, with personal Entra accounts, and it has no inbound listener. From it, the database subnet's NSG admits 5432, the private-endpoint subnet's NSG admits 443 and the collector admits OTLP/HTTP. `049` uses it for the Key Vault values, the database roles, the bootstrap CLI and `recover:admin-mfa`.                                                                                                                                                                     |
| OTLP collector (`tayzu-otel-collector`)                                                           | Declared in `046` (design D6, D8, Q67; [ADR-0030](../adr/0030-telemetry-path-through-a-collector.md)). One replica whose ingress has `external_enabled = true` inside the internal environment, so it is reachable from the VNET and never publicly, with IP security restrictions that admit only the Container Apps infrastructure subnet (`10.20.0.0/23`) and the Cloud Shell container subnet (`10.20.4.0/24`). Front Door does not route to it: the origin host is fixed to the API. `049` verifies that no other source reaches it. Residual: the receiver does not authenticate its senders, so any workload or Cloud Shell session in those subnets can send forged telemetry, security events included; receiver authentication is a ticket (`046` Q115). |
| First-admin bootstrap script                                                                      | Run out of band by an operator. Calls the same `auth.api.createUser` path. Idempotent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Org-deletion purge job (`identity:purge`)                                                         | A scheduled Container Apps Job inside the VNET (`045` D2), declared in `046`'s IaC, with no HTTP listener and no other trigger: the maintenance workflow does not start it. It holds one database secret and connects only as `tayzu_purge`, which it asserts at start.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Integrations worker (`tayzu-integrations-worker`)                                                 | A container app with no ingress (`004` D7), only where `github_app_enabled` is on. Its `/healthz` answers the probes of its own replica. It takes its work from PostgreSQL as `tayzu_integrations`, which reaches the queue and no catalog or `auth` table, and does it as `tayzu_app` inside one tenant, through the same pipeline and Cerbos rules as a person. It holds no secret of a session, of the webhook or of the OAuth client.                                                                                                                                                                                                                                                                                                                          |
| Workflows worker (`tayzu-workflows-worker`)                                                       | A container app with no ingress (`006` D1). Its `/healthz` answers the probes of its own replica. It takes its work from PostgreSQL as `tayzu_workflows`, which reads no definition, output or secret, and does it as `tayzu_app` inside one tenant, through the same pipeline and Cerbos rules as a person. **It sends requests to addresses that customers write**, see below. It has the private key of the secrets of the workflows, and does not start with a variable of the GitHub App.                                                                                                                                                                                                                                                                     |
| Org-deletion reversal (`identity:cancel-org-deletion`)                                            | A Container Apps Job inside the VNET (`045` D3), started only through the [maintenance workflow](#maintenance-workflow-entry-point-workflow_dispatch). It connects only as `tayzu_deletion_admin`, which can only tombstone a pending marker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Cerbos PDP                                                                                        | gRPC from `apps/api`, with TLS unless `CERBOS_ADDRESS` is `localhost`, `127.0.0.1` or `[::1]` (the sidecar case, no TLS). Nothing outside the boundary can reach a loopback sidecar.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| PostgreSQL                                                                                        | Outbound from `apps/api` over TLS with `sslmode=verify-full` (`createPool` refuses anything else), as `tayzu_app` for the catalog and the integrations and `tayzu_auth` for Better Auth. Outside test, startup asserts neither role is privileged (Q62). The `tayzu_auth` identity has two more users in `044` (SEC14), see [Identity use of `tayzu_auth`](#identity-use-of-tayzu_auth-sec14).                                                                                                                                                                                                                                                                                                                                                                     |

## Outbound calls to an external system

| Destination                   | Calls                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Visma Connect                 | HTTPS (`https` is required outside test). Discovery at startup, which fails startup when the provider cannot be discovered, then the authorize redirect, the token exchange, the JWKS and userinfo. A failure at sign-in time is a rejected sign-in and never a partial one, and a userinfo failure does not block a sign-in. The step-up re-authorization adds one token exchange with a 5-second timeout.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Pwned Passwords               | HTTPS to `api.pwnedpasswords.com`, the range query of Better Auth's `haveIBeenPwned` plugin (Q23). Only the first five hex characters of the password's SHA-1 leave the system (k-anonymity), see [Cryptography inventory](crypto-inventory.md). It runs wherever a password is set: the invitation acceptance, `identity.users.create`, the bootstrap script, a password change and the password-reset confirm route (`044` D7). It fails closed: when the service is unreachable the password is not set and the caller gets the generic `500 INTERNAL`.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GitHub                        | HTTPS to `api.github.com` and `github.com`, fixed in the code, never taken from input or from an answer (`004` D1, D2). The API calls it once for each connection: it exchanges the code and reads the installations and the membership of that person. The worker reads repositories, pull requests and teams with a token of the installation. 15 seconds and 10 MiB for each answer; one redirect, and only to the same host. No content of the tenant is sent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Addresses of a workflow       | Only from the workflows worker, HTTPS to port 443 (`006` D9, [ADR-0041](../adr/0041-requests-to-addresses-of-a-tenant.md)). The host is written in the definition by an administrator, never calculated. Its name is resolved once, all of its addresses must be public, and the connection goes to the one that was checked, so a workflow cannot reach the network of Azure, `169.254.169.254` or `168.63.129.16`. No redirect. 1 MiB, an answer of 256 KiB, and 10 seconds. **It sends content of the tenant, and secrets of the tenant, on purpose.** A refused address is the event `catalog.security.workflow_address_refused`.                                                                                                                                                                                                                                                                                                                                                           |
| Email relay (SMTP submission) | SMTP submission over TLS (`050` design D1, D4; ADR-0032) to `SMTP_HOST` on port 587 with STARTTLS required or 465 with implicit TLS, TLS 1.2 or newer with certificate and host-name verification, SMTP AUTH with the environment's relay credential only inside TLS. It is called from the `EmailSender` adapter that sends the invitation email (D5), the reset email and the notices (`044` D5, D8), from the pre-purge warning job (`048`), from the `recover:admin-mfa` CLI for its one notice (`044` D12) and from the manual smoke script, when `EMAIL_PROVIDER` is `smtp`. The recipient is validated and gated first (kill switch, disabled tenants, caps and the recipient-domain allowlist). One connection per message, a 20-second deadline, no retry; the relay's reply text, the host, the recipient and the credential reach no error, response or signal (D5). The template is fixed and carries no attachment. Azure Communication Services was this destination until `050`. |
| OTLP collector                | OpenTelemetry export of traces, metrics and logs to the `OTEL_EXPORTER_OTLP_*` endpoints. Outside test, startup fails without an endpoint unless `TAYZU_TELEMETRY_DISABLED=true`. In Azure the endpoint is the internal collector app, see [Not reachable over the network](#not-reachable-over-the-network).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Azure Monitor Log Analytics   | HTTPS to `api.loganalytics.azure.com`, from the orphan-marker check job only (`046` design D19, Q96), once a day: two fixed KQL queries with no input interpolated, against the environment's workspace over `P16D`, with a managed identity token for `https://api.loganalytics.azure.com/.default`. The job's identity holds only the custom `Tayzu Orphan Marker Reader` role, which reads `AppTraces` and no other table (Q93, Q102). The response is untrusted: parsed into null-prototype objects, forbidden keys refused at every depth, at most 10 000 rows, and every tenant id checked against the tenant-id format before an event is emitted. A failed query fails the run; no response text, workspace id or token reaches a signal or an error.                                                                                                                                                                                                                                   |
| Cerbos engine                 | None. The engine makes no outbound call: its anonymous usage telemetry to `telemetry.cerbos.dev` is disabled in both `config/cerbos.yaml` and `config/cerbos.production.yaml` (`telemetry.disabled: true`, `046` Q62, asserted by `packages/authz/src/config.test.ts`), and it reads the policies from its own disk, with no remote store. In production the sidecar listens on `127.0.0.1:3592` and `127.0.0.1:3593` only (`046` design D7, Q50), so only the API in the same replica reaches it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

`044` adds no new destination: the confirm route reuses the Pwned Passwords range call and the mail path reuses the email destination (the email relay since `050`).

### Email relay credential abuse (`050`)

The relay cannot restrict submission by source IP address: it is a vendor
service on the internet, and the workloads leave Azure through shared egress
addresses. **The relay credential (`SMTP_USERNAME`, `SMTP_PASSWORD`) is
therefore the only control on sending as the domain.** Anyone who holds it can
submit mail from anywhere as the sending domain, and that mail passes SPF, DKIM
and DMARC.

- **Scope.** One credential per environment, send-only, restricted at the
  vendor to the environment's sending domain, with no account-administration
  right (gate `G-EMAIL-RELAY-VENDOR`).
- **Exposure.** It is held only in Key Vault, read by the API and the warning
  job through secret-scoped references and by the operator path under PIM, and
  never logged: the transport's logger and debug output are off, and the
  adapter's errors carry no credential (`050` D1, D5).
- **Detection.** A failed authentication is counted as
  `tayzu.identity.email.provider_failures` with class `authentication` and
  raises a severity 1 alert. A stolen credential used elsewhere shows only in
  the vendor's logs and in DMARC aggregate reports.
- **Response.** Revoke at the vendor first, then rotate
  ([Secrets](secrets.md#email-relay-credential)).
- **Downgrade.** A network attacker cannot strip STARTTLS or read the
  credential: on port 587 TLS is required before `AUTH`, and the certificate
  and host name are verified ([Cryptographic inventory](crypto-inventory.md)).
- **Smoke script.** `smtp-email-smoke.ts` sends to the `SMOKE_RECIPIENT` the
  operator names, without the recipient-domain allowlist. It runs only from the
  operator path under PIM, sends one fixed template with no link, and prints
  only `ok` or the failure class, so it cannot carry tenant content (`050` D3,
  SSA re-run G3).

## Email and phishing (SEC11)

The answers of Resolved decision Q34 of `043` for the invitation email, extended
by `044` (D5, D8) for the reset email and the notices. The platform now sends
several kinds of email.

1. The platform sends email: yes. The invitation, the password-reset email and
   five notices: the admin-accepted notice of `043` and the four of `044`
   (password changed, MFA changed, MFA reset, account created).
2. The invitation email and the reset email each hold one clickable link. The
   notices hold none.
   - The invitation link is unavoidable for an invitee who has no account yet.
     It is mitigated by the token in the URL fragment, single use, a 48-hour
     expiry and a configured origin (`INVITATION_LINK_BASE_URL`).
   - The reset link is the single justified link of the reset path, the form
     OWASP's forgot-password guidance permits. It is mitigated by the token in
     the fragment, single use, a 30-minute expiry, a fixed path and a configured
     origin (`PASSWORD_RESET_LINK_BASE_URL`, one of `ALLOWED_ORIGINS`), and the
     request schema rejects any client-supplied `redirectTo`.
3. The content is the same for every recipient: only the recipient address
   varies (and, for the two link emails, the link and the expiry text).
4. There are no attachments. The SMTP adapter adds no tracking header and sets
   no Reply-To for any template; open and click tracking are off for the relay
   account (gate `G-EMAIL-TRACKING-OFF`).
5. Each template is fixed and the recipient is validated. A notice goes to the
   account's own address read from the auth schema, never from request input,
   with one exception: the account-created notice goes to the address an admin
   gave to `identity.users.create`. That is its purpose (it warns the owner of
   an address an account was created for), so it has its own per-tenant and
   global caps in front of the recipient cap (`044` Q20).
6. Volume is bounded by the caps under
   [Controls](#controls-that-apply-before-a-route-runs), the recipient-domain
   allowlist, the disabled-tenant list and the kill switch.
   `INVITATION_EMAIL_KILL_SWITCH` keeps its name but now stops every email
   (renaming it is a ticket).

## Identity use of `tayzu_auth` (SEC14)

`044` adds no migration and no grant, but the `tayzu_auth` database identity
gains two users, both listed here so `043`'s O-7 (narrowing the role) covers
them:

| User                                               | What it touches                                                                                                                                                                                     |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The unauthenticated reset routes (`apps/api`)      | `auth.verification` (reset and attempt rows), `auth.rate_limit` (route and email caps), `auth.user`, `auth.account` and `auth.session` (the completed reset), `auth.two_factor` (the factor check). |
| The `recover:admin-mfa` CLI (operator environment) | `auth.two_factor`, `auth.session`, `auth.user` and the re-enrolment marker; it reads membership to resolve its target.                                                                              |

The role has full CRUD on the `auth` schema (`0003`). Narrowing it, with these
two users now in scope, is `043` O-7 and a ticket of `044`.

## Pending

Human-owned and deployment-coupled items. Each open one is a gate of the
first deployment (`049`), from "Gates handed to `049`" in
[the `046` design](../../openspec/changes/archive/2026-12-21-046-azure-deployment-and-first-release/design.md),
and names the step of the [rehearsal runbook](../release/rehearsal-runbook.md)
or the [first release checklist](../release/first-release-checklist.md) that
fills it.

| Item                                                        | State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TLS minimum and HSTS on the public ingress (task 11.12)     | Pending. Since `046` the public ingress is Front Door (TLS 1.2 minimum, managed certificate); HSTS is set by the application. `049` fills it at `G-DNS-CERTIFICATE` and `G-EDGE-TLS-HSTS`, recorded in the tables of [Dependencies](dependencies.md#tls-hsts-and-ddos-posture-on-the-public-edge-task-1112-sec05). It is also Gate 9 of `044` before `MOUNT_IDENTITY_ROUTES` is turned on (Q25): `G-MOUNT-SANDBOX` and `G-MOUNT-PRODUCTION` follow it.                                                                                                                                                                                                                                      |
| Verification against Visma Connect's test environment (Q57) | Pending (`046` F2). `sid` present and preserved on `prompt=login`, and the `response_mode=query` callback (the `form_post` callback is gone, `048` D6) under the production origin check. `049` fills it at `G-ID-TEST-ENVIRONMENT-RUN`, then `G-ID-SID-SUB-DECISION`; the production client at `G-ID-VISMA-PRODUCTION-CLIENT`.                                                                                                                                                                                                                                                                                                                                                             |
| `MIGRATION_DATABASE_URL` wiring (Q58)                       | Done in `048` (design D1): `db:migrate` reads only `MIGRATION_DATABASE_URL`, see [Secrets](secrets.md#migrations). `046` keeps the gate of provisioning `tayzu_migrator` and running the migration step with it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Configurable `TRUST_PROXY` (Q58)                            | Done in `048` (design D2): `TRUST_PROXY_HOPS` and `TRUST_PROXY_CIDRS`, required outside test. `046` sets them to the Container Apps ingress hop count and peer range and verifies them in the sandbox.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| SSO step-up callback bound to the browser (Q71)             | Done in `048` (design D6): `nonce`, `response_mode=query` and the session cookie at the callback, tested against the local OIDC stub. `046`'s F2 run checks that Visma Connect's test environment honours `response_mode=query` and echoes the `nonce`.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Back-channel logout and replicas (Q73)                      | Rate-limit stores done in `048` (D7: token exchange and back-channel logout share `auth.rate_limit`; the `/v1` per-principal limiter and the SPA fallback stay per replica, with `046`'s replica ceiling) and the atomic replay guard done (D8, migration `0016`). Pending (`046` F3): confirm Visma Connect sends `typ: logout+jwt`, at `G-ID-LOGOUT-JWT-TYP` of `049`.                                                                                                                                                                                                                                                                                                                    |
| DAST of the identity document (I2)                          | Done in `046` (design D13; Q110, Q111, Q112): the API scan's second pass over `openapi/identity.openapi.json`, see [Identity OpenAPI document](#identity-openapi-document). It runs in CI on every pull request, not against a deployment.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Cerbos audit log (Q58)                                      | Done in `048` (design D10): `config/cerbos.production.yaml` writes the decision log to standard output (`audit.backend: file`, `file.path: stdout`), tested equal to `config/cerbos.yaml` except the audit backend and run against the pinned image, with no request metadata key, a closed attribute key set and shape-guarded caller identifiers (Q32). Pending (`046`): mount the production file in the Cerbos sidecar and route its standard output to Azure Monitor with the retention of `048` Q4. Declared in `046` (`config/cerbos/Dockerfile`, `infra/modules/containers/main.tf`); `049` verifies that the decision log arrives with its retention at `G-TEL-RECORDS-RETENTION`. |

## Where the code differs from the design

The code is authoritative. Each row is a design or task sentence the running
code does not match yet, recorded so the design or the code can be reconciled
before Checkpoint 2.

| Design says                                                                         | The code does                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Task 23.2, Known residual risks: `R.attr.tenantId` comes from the loaded entity row | The catalog pipeline sends `ctx.tenantId` as `R.attr.tenantId` for every operation (`buildAttributes` drops any `tenantId` in the extra attributes). The loaded row supplies `ownerTeam`, `createdBy` and `locked`, not the tenant. |
| `004` D6: an event stays 7 days                                                     | The event of an installation that no integration has stays 1 hour.                                                                                                                                                                  |
| `004` D10: `tayzu_integrations` reads `integration`                                 | It can also change the `state` of an integration, and reads which organizations have a pending deletion.                                                                                                                            |
| `006` D13: `tayzu_workflows` takes a run                                            | It can also write the reason of a run, for one that stopped its worker twice.                                                                                                                                                       |
