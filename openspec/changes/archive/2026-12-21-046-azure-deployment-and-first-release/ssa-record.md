# SSA record of `046-azure-deployment-and-first-release` (tasks 13.2 to 13.4)

## Mode A re-check (task 13.2)

The `vcdm-ssa-validator` re-ran Mode A against the implemented change. The first pass found two
blocking gaps: B1, the collector image was never built or scanned, closed by Q114; and B2, the
workloads had no first images, closed by Q116. N1 and N2 became docs and tickets (Q115), and Q114
closed N3. The re-check after Q116 found **zero blocking gaps**. Its three non-blocking findings,
F1 to F3, are fixed by Q117.

## Security review (task 13.4)

`/security-review` over the production diff against `master`: no HIGH findings and one MEDIUM. A
dispatch from an unmerged branch could plan production and decrypt its state. Q118 fixes it: the
workflow guard, plus `plan-production`'s deployment branches limited to `master`. Every other
candidate was an accepted, documented decision (Risks, D5, Q39, Q46).

## Mode B with the human (task 13.3)

- **Security-training attestation (Q20, Q120):** on 2026-12-21 the human confirmed in chat that
  the owner of Tayzu has completed the annual security training. The completion date is still to
  be recorded: the human chose to archive `046` without it, and it is a ticket for `049`'s SSA.
  Row 63 of the table below closes when it is recorded.
- **Previous year's open improvement items (Q40, Q119):** the orchestrator gathered the tickets of
  `002`, `043`, `044`, `045`, `003`, `048` and this change into the table below. On 2026-12-21 the
  human approved it as is. The open items stay as tickets. The nine items that need the deployed
  state, and the twelve closed items still to confirm there, go to `049`'s SSA of the deployed
  state.
- **Statuses based on a text search only:** rows 12, 13, 15, 46, 57, 74, 75 and 76 are open
  because nothing was found for them. Row 42 (dependency advisories) relies on 13.1's `ci:local`
  run: no high or critical production advisory; the non-blocking critical audit flags dev-only
  `cross-spawn` (via eslint) and `vite`.

## SSA 046 task 13.3 (Q40): previous year's open improvement items

Sources: the Tickets tables and SSA residuals of `002` (design.md:1320-1332, ssa-pre-assessment.md:90-215),
`043` (design.md:3719), `044` (design.md:1462, 1266-1290, 1587), `045` (design.md:951), `003` (design.md:1196),
`048` (design.md:874, 867-872) and `046` (design.md:1241). No change is archived after `048`, so "closed"
means closed by a later archived change or by `046` itself. Items repeated by several changes are merged.

Left out on purpose: the first-deployment **gates** (`046` owns the 81-gate inventory, `048` proposal),
items closed inside their own change (`002` Mode A tickets 1-14, see row 1; `043` HMAC cap key, banned
oracle, ban-hook mirror, auth-schema repository module) and the non-security feature tickets of `003`
(#37 RUM, #38, #39, #41, #43, #44 ADR backfill, #49, #51, #54).

| # | Origin (change, ref) | Item | SSA section | Status and evidence | Needs deployed state (049)? |
| --- | --- | --- | --- | --- | --- |
| 1 | 002 ssa-pre-assessment tickets 1-14 | Native Better Auth org routes, set-active re-check, pre-auth rate limit, machine-token revocation, service-account role, attack-surface doc, TLS/HSTS task, reset scope, `onBehalfOf`, invite enumeration, invite cap, D6 wording, decision-log statement | SEC02/03/05/06/11/16 | Closed in 002/043 (ssa-pre-assessment.md "Resolution": D18-D21, 043 D4/D6, tasks 11.9-11.13, 16.4) | No |
| 2 | 002 Risks (design:1322) | `same_tenant` vacuous for catalog operations; RLS is the real barrier | SEC03 | Open: deferred to `042` Cerbos scopes (043 design:778) | No |
| 3 | 002 Risks | `machine_credential_revocation` key on `credential_id` only | SEC03 | Closed by 043 migration `0011`, composite `(tenant_id, credential_id)` (043 design:764) | No |
| 4 | 002 Risks | Back-channel logout: non-atomic replay, uncached JWKS, hand-rolled JWT, unbounded `exp - iat` | SEC05/SEC06 | Closed by 048 F6 (atomic guard, cached discovery/JWKS, `exp - iat` bound); real-token run is a 046 identity gate (046 design:1103) | Yes (verify) |
| 5 | 002 Risks | Better Auth per-key API limit 10/24 h | SEC06 | Closed by 043 D8 (60/h, configurable, 043 design:119) | No |
| 6 | 002 Risks | Machine-credential create/revoke on Better Auth owner check, no `x-tayzu-risk` | SEC03 | Closed by 043 M9 (credential routes behind Cerbos, 043 design:3613) | No |
| 7 | 002 Risks; 043 design:2924 | `HttpInstrumentation` exports `url.query` and `client.address` | SEC16 | Closed in code: `apps/api/src/telemetry.ts:121` strips `url.query`; 046 D8 collector deletes `client.address` (046 design:586) | Yes ("no `client.address`/`url.query` in Azure Monitor", 046 design:1108) |
| 8 | 002 Risks | Shared `no-trusted-ip` fallback bucket of the pre-auth limiter | SEC06 | Closed by 048 D3 (`TRUST_PROXY_HOPS`/`TRUST_PROXY_CIDRS`) | Yes (spoofed `X-Forwarded-For` test) |
| 9 | 002 Risks | One `BETTER_AUTH_SECRET` for cookies, TOTP, JWKS, OAuth | SEC05/SEC10 | Closed by 048 C2 (`BETTER_AUTH_SECRETS`, rotation runbook) | No |
| 10 | 002 Risks | Email and `sub` existence oracles in `createUser`/`linkSsoAccount` | SEC06 | Closed by 043 M9 (043 design:3613) | No |
| 11 | 002 Risks | `MIGRATION_DATABASE_URL`/`AUTH_DATABASE_URL` wiring, bootstrap `userSync` | SEC14 | Closed by 048 B1 (migration role) and 043 `UserSyncPort` (043 design:180, 473) | Yes ("`db:migrate` refuses the runtime URL" at release) |
| 12 | 002 final re-run (design:1332) | `.claude/settings.json` agent allow rules accept extra flags | SEC13 | Open: 046 task 1.6 added deny rules (commit `2a80611`, Q52); the allow rules themselves are not tightened | No |
| 13 | 002 final re-run | Require JSON on `/sign-in/social` and `/link-social` (Q60 `idToken` refusal) | SEC06 | Open: no later change or code names it | No |
| 14 | 002 final re-run, Q83 | SSO `sid`/`sub` hardening; back-channel cannot revoke a session created without `sid` | SEC06 | Open: decided after the Visma Connect test-environment run (046 identity gate, design:1102-1106) | Yes |
| 15 | 002 final re-run | Explicit empty-roles deny in `planEntityList` | SEC03 | Open: `runEntityListPlan` passes roles to Cerbos with no explicit check (`packages/catalog/src/service/entities.ts:310-340`; the check at `:983` is the single-entity path) | No |
| 16 | 002 Q59; 043 "Alerts for `010`"; 044 "Security alerts on denial events"; 048 G12/G13 | Post-launch monitoring (SEC12 Q3 "Weak"), alerts and a reviewer for `catalog.security.*`/`auth.security.*` | SEC12/SEC16 | Built by 046 (alerts on every declared gate, SEC16 row design:1033); the human reviewer/on-call remains | Yes (every alert query runs, one test alert reaches owner and GSOC) |
| 17 | 043 Tickets; 045 Tickets | Last-active-admin protection (disable and org deletion) | SEC03 | Open: only a break-glass runbook (044 design:1589; 045 design:166) | No |
| 18 | 043 "Member management", TK-2 | Cerbos-gated `updateMemberRole`/`removeMember`; a promotion sheds SSO links | SEC03 | Open (routes stay blocked by 002 D18 allowlist) | No |
| 19 | 043 "User notifications" | Notices for status, role, credential and SSO link/unlink/shed | SEC06 | Open (044 design:1587 "Not closed here"); password/MFA notices were closed by 044 | No |
| 20 | 043 Tickets | Service-account (`member`) can list every user's email | SEC03 | Open | No |
| 21 | 043; 046 Tickets | Credential hygiene alerts (stale `lastRequest`, overdue rotation) | SEC09/SEC10 | Open (046 design Tickets, needs a declared signal) | No |
| 22 | 043 "ZAP guards", "DAST probe of the accept route" | Sandbox tenant, no-send sender, destructive-route exclusion; probe of the public accept route | SEC02/SEC12 | Probe closed by 044 D17 (`scripts/ci/dast-probe.ts`); ZAP guards open | Yes (ZAP against the deployed sandbox through Front Door) |
| 23 | 043 "SSO-only when linked"; 044 "SSO-only password setting", "Reset for users linked to Visma Connect" | Local password for SSO-linked users | SEC04 | Open, owned by `025` | No |
| 24 | 043 "Per-recipient oracle", "Recipient-cap alias normalization" | Visible 429 oracle; dot/case aliases bypass the cap | SEC06/SEC11 | Open (044 design:1587) | No |
| 25 | 043 "Email in the `{user}` path" | Email as a route segment reaches ingress/proxy logs; opaque-id route | SEC16 | Open | No |
| 26 | 043 "Account squatting", O-10; 044 | Admin-created account with known temporary password; per-tenant cap on `identity.users.create` | SEC04/SEC06 | Partly closed by 044 (recovery path, account-created notice caps Q20, 044 design:1270); creation cap and activation flow open | No |
| 27 | 043 Tickets | `principal_rejected` WARN log flood | SEC16 | Open | No |
| 28 | 043 Tickets | Partial unique index for one active credential per service account | SEC03/SEC10 | Open (migration, Checkpoint 3) | No |
| 29 | 043 Tickets | Bounce, complaint and suppression handling for ACS | SEC11 | Open (044 design:1587) | No |
| 30 | 043 Tickets | In-app invitation inbox to drop the emailed link | SEC11 | Open (003 built none) | No |
| 31 | 043; 048 (D13); 046 Tickets | FQDN egress allowlist (ACS, pwnedpasswords, managed-identity endpoint, Entra ID) | SEC15 | Open (046 SEC15 row "stays a ticket", design:1032) | No |
| 32 | 043 Tickets | Persistent per-tenant email-disable list | SEC11 | Open (044 design:1587) | No |
| 33 | 043 Tickets | Offline breached-password corpus | SEC05/SEC15 | Open | No |
| 34 | 043 Tickets | Per-candidate redaction in catalog `view` results | SEC03 | Open | No |
| 35 | 043 "Off-boarding review by creator" | Creator filter and runbook review of a disabled admin's credentials and links | SEC03 | Partly: runbook answer (044 Q147, design:1262); filter open | Yes (break-glass and staff off-boarding adopted, 046 design:1117) |
| 36 | 043 O-7, "Read-only role for the maintenance scripts"; 044 "`tayzu_auth` least privilege"; 048 "narrow notice-recipient role" | Narrow the `tayzu_auth` role for scripts, reset routes, CLI and warning job | SEC14 | Open | No |
| 37 | 043 O-7 | Unpinned laptop Postgres image | SEC07/SEC13 | Open: `compose.yaml:12` is `postgres:18`, no digest | No |
| 38 | 043 "Member uniqueness" | `UNIQUE (organization_id, user_id)` on `auth.member` | SEC03 | Open (migration, Checkpoint 3) | No |
| 39 | 043 TK-1 | One Visma Connect link per user; `ssoSidForSignIn` reads the first link | SEC03 | Open | No |
| 40 | 043 TK9-2, TK12-1 | Serialized acceptance attempts and invitation writes (per-invitation lock) | SEC03 | Open | No |
| 41 | 043 TK9-1 | Rejected active-organization switches not logged or alerted | SEC16 | Closed by 048 G13 (`auth.security.active_organization_rejected`); alert in 046 | Yes (alert runs, row 16) |
| 42 | 043 TK11-1; 044 "Moderate and low dependency advisories"; 003 #52 | `braces`, `smol-toml`, `katex`, `markdown-it`, `fastify`, `fast-uri`, `ip-address`, vitest bumps | SEC07 | Open: no `smol-toml`/`katex` override in `package.json:53-59`; re-check with `pnpm audit` in task 13.1 | No |
| 43 | 043 O-1 | Cerbos outage in the identity wrapper logged as a denial | SEC16 | Closed by 048 G12 (`identity.internal_error`, `tayzu.authz.errors`) | No (alert under row 16) |
| 44 | 043 O-2 | Identity policies grant `*`; list admin actions explicitly | SEC03 | Open (044 design:1277); Cerbos change, Checkpoint 3 | No |
| 45 | 043 O-4 | scrypt N=16384, r=16, p=1 below OWASP | SEC04/SEC05 | Closed by 048 F8 (N=2^15, r=8, p=3, rehash on sign-in) | No |
| 46 | 043 O-6 | Bootstrap CLI prints the temporary password; runbook warning | SEC09 | Open: no runbook warning found in `docs/` | No |
| 47 | 043 O-11; 044 "Security log retention"; 045 "Cerbos decision logs" | Cerbos audit backend in production; decision-log content and retention | SEC16 | Closed by 048 G3 (`config/cerbos.production.yaml`, closed attribute-set test) and 046 retention (12 + 24 months) | Yes (decision log arrives with retention, 046 design:1109) |
| 48 | 043 "Password, MFA and email-change notifications"; 044 "Email-change notice" | Email-change notice | SEC06 | Password/MFA notices closed by 044; email-change open (no such path yet) | No |
| 49 | 044 Tickets | Backup-code-use notice | SEC06 | Open | No |
| 50 | 044 "Unusual-login notice"; 003 #47; 046 Tickets | Suspicious-location sign-in detection and notice | SEC06 | Open (046 Tickets) | No |
| 51 | 044 Tickets | Second approver or delay for admin MFA reset | SEC03 | Open | No |
| 52 | 044 Tickets | Constant-work reset request path instead of minimum-duration padding | SEC06 | Open; the padding value comes from 049's load test (046 design:1113) | Yes (padding sized; the ticket itself stays) |
| 53 | 044 Tickets | Proof-of-work or CAPTCHA on the reset request route | SEC06 | Open | No |
| 54 | 044 Tickets | Rename `INVITATION_EMAIL_KILL_SWITCH` (deprecate and alias) | SEC11 | Open | No |
| 55 | 044 Tickets | Reset-row janitor for `password-reset:` rows | SEC16 | Open | No |
| 56 | 044; 045; 048 (Q41); 046 Tickets | Prune `auth.rate_limit`; index on `last_request` if slow | SEC06 | Prune closed by 046 D12 (`tayzu-rate-limit-prune` job, design:525); index ticket open | Yes (prune timing measured) |
| 57 | 044 Tickets | IPv6 /64 key for `002`'s sign-in limiter | SEC06 | Open: `client-ip-key.ts` is used by identity and CSP routes, not `packages/auth/src/rate-limit/pre-auth-rate-limit.ts` | No |
| 58 | 044 Tickets | Remaining-backup-codes display | SEC06 | Open | No |
| 59 | 044 Tickets | TOTP replay within the window | SEC06 | Open | No |
| 60 | 044 Tickets | Admin rotation/revocation from `043`'s viewer after a reset | SEC03 | Open | No |
| 61 | 044 Tickets | Audit count of SSO links and credentials at reset time | SEC16 | Open | No |
| 62 | 044 Tickets | Security log retention (1 year) and ingress source of IPs | SEC16 | Built by 046 (12 + 24 month retention, ingress logs, SEC16 row) | Yes |
| 63 | 044 Tickets (Q34) | Security training record | SEC12 | Being closed in this task: attestation with date (Q20) | No |
| 64 | 044 Tickets (Q34); 003 Q33 | Periodic access review of repository, CI and deployment | SEC13 | Open: 046 adds PIM groups and access review (C6, design:1020) | Yes |
| 65 | 044 Tickets (Q34) | Log export procedure within 48 hours | SEC16 | Closed in docs: `docs/security/incident-log-export.md` | Yes (runbook run, time to SOC measured, Q14) |
| 66 | 044 Tickets (Q37) | Statements after the token issue sit outside a catch | SEC06 | Open | No |
| 67 | 044 Tickets | Admin MFA reset as a Container Apps Job | SEC03/SEC13 | Open: 046 jobs are reconcile, reversal, purge, purge-warning, rate-limit-prune (design:443) | No |
| 68 | 045 Tickets | Per-user advisory lock in purge step 2 and membership inserts | SEC03 | Open | No |
| 69 | 045 Tickets | Retention windows for invitation rows and expired `Invited` users | SEC16 | Open | No |
| 70 | 045 Tickets; 046 Tickets | Custom Azure role so a job start cannot override command/args/image | SEC14 | Open, pending 049's A8 check | Yes |
| 71 | 003 #45 | Trusted Types (`require-trusted-types-for 'script'`) | SEC06 | Open | No |
| 72 | 003 #46 (Q30); 046 "Close issue #46" | CSP violation reporting | SEC06/SEC16 | Closed by 048 D8 (`POST /v1/csp-reports`); issue #46 still to close | Yes (`Reporting-Endpoints` header check) |
| 73 | 003 #48 (Q34) | Misuse detection and WAF at the ingress | SEC06/SEC15 | Built by 046 (Front Door WAF) | Yes ("the WAF blocks a test payload", 046 design:1101) |
| 74 | 003 #50 | Visma Connect sign-in/step-up URL origin check | SEC06 | Open (no origin check found in `apps/web/src`) | No |
| 75 | 003 #42 (Q52) | Reject `pageSize` below 1 on `entities.list`/`blueprints.list` | SEC06 | Open (no minimum check found) | No |
| 76 | 003 #53 (SSA G7) | Assert every route under `/assets/` is static | SEC02 | Open (prefix entry in `route-auth-allowlist.int.test.ts:121`, no such assertion found) | No |
| 77 | 003 #40 | Repoint "`010`" first-deployment references to `046` | SEC01 | Closed: no `010` reference left in `docs/security/*.md` | No |
| 78 | 048 Tickets (Q40) | Better Auth adapter spans carry database error text | SEC16 | Closed at the collector by 046 D8/Q43 (task 3.1); Tayzu span processor code fix stays a ticket | Yes (forced adapter error shows no text in Azure Monitor) |
| 79 | 048 Tickets; 046 Tickets | Warning job's TLS error names `DATABASE_URL` | SEC16 | Open (046 Tickets "still open") | No |
| 80 | 048 Tickets | Step-up guard fetches discovery and JWKS per check | SEC06 | Open | No |
| 81 | 048 Tickets | Accept flow's repository errors have no internal-error event | SEC16 | Open | No |
| 82 | 048 Tickets | Shared store for `/v1` and SPA budgets | SEC06 | Open; decided with 049's replica and load evidence | Yes |
| 83 | 048 Tickets | Global concurrency cap on password hashing, `UV_THREADPOOL_SIZE` | SEC06 | Open; sized by 049's load test (046 design:1113) | Yes |
| 84 | 046 Tickets | Image signing and provenance | SEC07/SEC13 | Open (current-year ticket) | No |
| 85 | 046 Tickets | Node 22 end of life (2027-04-30) | SEC07 | Open (current-year ticket) | No |
| 86 | 046 Tickets | Custom `ocb` collector build | SEC07 | Open (current-year ticket) | No |
| 87 | 046 Tickets (N24) | Entra-authenticated telemetry ingestion | SEC10 | Open (current-year ticket) | No |
| 88 | 046 Tickets (Q57) | Email provider migration off ACS Email (`050`) | SEC07 | Open (current-year ticket) | No |
| 89 | 046 Tickets (N1, Q115) | OTLP receiver authentication | SEC03/SEC15 | Open (current-year ticket) | No |
| 90 | 046 Tickets (N2) | Registry and ACS diagnostic logs to Log Analytics | SEC16 | Open (current-year ticket) | No |

### Summary

- Closed: 21 (rows 1, 3-11, 41, 43, 45, 47, 56, 62, 65, 72, 73, 77, 78); 12 of them still need a deployed-state check in `049` (4, 7, 8, 11, 41, 47, 56, 62, 65, 72, 73, 78).
- Open, no deployed state needed: 60 (rows 2, 12, 13, 15, 17-21, 23-34, 36-40, 42, 44, 46, 48-51, 53-55, 57-61, 63, 66-69, 71, 74-76, 79-81, 84-90; the partial row 26 counts as open; row 63 closes with this task's training attestation; rows 84-90 are 046's own current-year tickets).
- Open, needs deployed state (`049`): 9 (rows 14, 16, 22, 35, 52, 64, 70, 82, 83).
