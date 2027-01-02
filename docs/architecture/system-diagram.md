# Tayzu system diagram

This is the single system diagram for the whole Tayzu product, as required by
SSA SEC01. It is maintained as docs-as-code (decision R6 of
`001-catalog-core`): every OpenSpec change that adds a component, an actor or a
network interaction updates it in the same pull request.

**Current state: `046-azure-deployment-and-first-release`.** Tayzu is a set of TypeScript
libraries, a PostgreSQL 18 schema and, since 002, the first application:
`apps/api`, a Fastify listener that serves the catalog API and Better Auth's
allowlisted routes, with Cerbos as the only authorization engine. Since 003,
the same container also serves the web app (`apps/web`), a browser SPA, from
`WEB_DIST_DIR`: its assets, its root build files and an `index.html` fallback for
every app page. The SPA calls `/v1` and `/api/auth` on that same origin over
HTTPS, and the browser is redirected to Visma Connect for the sign-in and the
step-up re-authorization (ADR-0025). The
catalog libraries are still also called in-process by tests. Nothing is
deployed yet: the Azure environment is built as code by `046` and deployed by `049`. The process entry point
(`apps/api/src/main.ts`) exists and starts the listener, and the CI DAST job
runs it against a throwaway database. Since 046, the Azure environment is
declared as code (`infra/`, the images and `.github/workflows/deploy.yml`):
Front Door Premium with its WAF in front of an internal Container Apps
environment, the OpenTelemetry collector app, Log Analytics and Application
Insights, every Container Apps Job of `infra/workloads.json`, the private
database and vault, the deployment workflow and the operator path through
Cloud Shell. Since 004, GitHub is a source of the catalog: `apps/api` has the
routes of the integrations and a public webhook, and a second container app, the
integrations worker, reads GitHub and writes the entities. The worker exists only in
an environment with the GitHub App. Since 006, `apps/api` also has the routes of the
workflows and a public route for their reports, and a third container app, the workflows
worker, runs them: it writes entities and sends webhooks to the systems of the customers.
None of it is deployed: each Azure node says so, and the
deployment is `049`. The parts that exist in the repository are drawn solid,
the declared Azure components with a green border, and everything else is
planned and drawn dashed, labeled with the change that introduces it.

## Diagram

```mermaid
---
config:
  flowchart:
    wrappingWidth: 420
---
flowchart TB
    subgraph productActors["Product actors"]
        direction TB
        user(["End user (human)"])
        admin(["Administrator (human)<br/>organization administrator role"])
        agent(["AI agent"])
        integ(["Integration<br/>Jira Cloud, Azure DevOps, Aikido,<br/>Orca Security, Escape, CodeRabbit"])
        invitee(["Invitee (human)<br/>with their mailbox"])
        mailClient(["Mail client (044)<br/>the end user's mailbox, receives reset and notice mail"])
        browserSpa(["Browser running the web app SPA (003)<br/>apps/web, loaded from the apps/api origin"])
    end

    subgraph delivery["Development and delivery (outside the product boundary)"]
        dev(["Developer<br/>humans and their Claude Code sessions"])
        ci(["CI: GitHub Actions CI<br/>.github/workflows/ci.yml<br/>lint · typecheck · test (postgres:18 service)<br/>contract:check · otel-smoke-check · pnpm audit · gitleaks<br/>web build · bundle check · gitleaks dir scan of apps/web/dist"])
        dast(["CI: DAST job dast-zap<br/>scripts/ci/dast.sh, throwaway stack per run<br/>ZAP baseline (authenticated, seeded session)<br/>ZAP OpenAPI API scan (safe mode, passive)"])
        e2e(["CI: E2E job e2e<br/>scripts/ci/e2e.sh, throwaway stack per run<br/>Playwright suite of apps/web on Chromium<br/>apps/api serving the web build, TLS proxy, OIDC stub"])
        gh["GitHub repository<br/>nahuex/tayzu"]
        npm["npm registry"]
        operator(["Platform operator (human)<br/>starts the identity jobs, not an Administrator"])
        maintenanceWorkflow(["Maintenance workflow (045)<br/>GitHub Actions identity-maintenance<br/>.github/workflows/identity-maintenance.yml<br/>workflow_dispatch from master, environment with required reviewers"])
        deployWorkflow(["Deployment workflow (046)<br/>GitHub Actions deploy.yml, inert until TAYZU_DEPLOY_ENABLED is set in 049<br/>plan, apply and release jobs, each in its own environment with the second human as reviewer"])
        secondHuman(["Second human (reviewer, named before 049)<br/>approves the plan, deploy, release and identity-maintenance environments, prevent self-review"])
        owner(["Tayzu owner (human)<br/>receives the alert email"])
    end

    subgraph tayzu["Tayzu (product boundary)"]
        subgraph acaEnv["Azure Container Apps environment (declared in 046, deployed in 049)<br/>internal, workload profiles, no public endpoint, mTLS between apps"]
        logSink["Container Apps log sink (048, configured by 046)<br/>console logs of every container, sent to Azure Monitor"]
        otelCollector["OpenTelemetry collector app tayzu-otel-collector (declared in 046, deployed in 049)<br/>contrib image pinned by digest, one replica, own identity<br/>environment-only OTLP ingress, redaction processors, persistent sending queue"]
            subgraph apiApp["apps/api: container app tayzu-api, Fastify listener (002, code exists; declared in 046, deployed in 049)"]
        cspReportsApi["CSP violation reports (048)<br/>POST /v1/csp-reports<br/>no session, counted by directive only, per-address budget"]
                direction TB
                api["Fastify + oRPC API server<br/>onRequest allowlist · CORS · helmet · CSRF · body limit<br/>rate limits · resolveContext · error mapping<br/>Web UI (003)"]
                catalogApi["/v1 catalog API<br/>55 oRPC routes: 33 under /v1/blueprints, GET /v1/search/entities (003), GET /v1/scorecards (012),<br/>5 under /v1/scorecard-groups (013), 5 under /v1/exceptions (057), 3 under /v1/views, 2 under /v1/appearance (047) and 5 under /v1/teams (053)"]
                healthApi["GET /healthz<br/>liveness only, unauthenticated"]
                authApi["Better Auth allowlisted routes<br/>/api/auth/* (deny by default)<br/>including public GET /api/auth/jwks"]
                tokenApi["POST /v1/auth/token<br/>machine credential exchange"]
                ssoApi["Visma Connect sign-in and callback<br/>/api/auth/sign-in/social<br/>/api/auth/callback/visma-connect<br/>/api/auth/link-social · /api/auth/unlink-account"]
                bclApi["Back-channel logout endpoint<br/>POST /v1/auth/visma-connect/backchannel-logout"]
                reauthApi["SSO step-up callback<br/>GET /v1/auth/visma-connect/reauthorize/callback (response_mode=query)<br/>URL built on BETTER_AUTH_URL"]
                inviteApi["Invitation routes (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/users/invitations<br/>POST /v1/users/invitations/{invitation}/cancel<br/>POST /v1/users/invitations/{invitation}/resend"]
                acceptApi["Public accept route (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/auth/invitations/accept<br/>unauthenticated, invitation token"]
                userApi["User lifecycle routes (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>PUT /v1/users/{user}/status<br/>POST /v1/users<br/>POST /v1/users/{user}/sso-account<br/>DELETE /v1/users/{user}/sso-account"]
                saApi["Service account routes (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/service-accounts<br/>DELETE /v1/service-accounts/{user}"]
                credApi["Credential routes (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>GET /v1/credentials<br/>POST /v1/credentials<br/>POST /v1/credentials/{credential}/rotate<br/>POST /v1/credentials/{credential}/revoke"]
                resetRequestApi["Public reset request route (044)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/auth/password-reset/request<br/>unauthenticated, uniform response"]
                resetConfirmApi["Public reset confirm route (044)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/auth/password-reset/confirm<br/>unauthenticated, reset token"]
                orgDeleteApi["Organization deletion route (045)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>DELETE /v1/organization<br/>admin with fresh step-up, high-risk"]
                meApi["Session state route (003)<br/>GET /v1/me<br/>session cookie only, uniform 401, per-principal rate limit"]
                integrationsApi["Integration routes (004)<br/>8 oRPC routes under /v1/integrations<br/>administrators only, step-up to connect, change a mapping or disconnect"]
                githubWebhookApi["GitHub webhook (004)<br/>POST /v1/integrations/github/webhook<br/>public, HMAC signature over the raw body, per-address and per-installation budgets<br/>404 without the GitHub App"]
                workflowsApi["Workflow routes (006 to 010)<br/>19 oRPC routes under /v1/workflows, /v1/workflow-runs, /v1/workflow-inputs, /v1/workflow-secrets and /v1/workflow-signing-key<br/>step-up to write a workflow or a secret, it cannot read a secret back<br/>works out the forms with jq, one runner for each organization (010)"]
                workflowCallbackApi["Workflow report routes (006, 007)<br/>POST /v1/workflow-callbacks and /logs<br/>public, signed token for one node, per-address budget<br/>404 without the keys of the workflows"]
                webRoutesApi["Web app routes (003)<br/>mounted only when WEB_DIST_DIR is set<br/>GET /assets/* (hashed, immutable) · root build files<br/>SPA fallback: index.html for / and every app page"]
            end
            authn["Better Auth (002)<br/>in-process library"]
            cerbos["Cerbos PDP sidecar (002)<br/>same ACA revision, loopback only<br/>no external arrow<br/>gRPC uses TLS on any other address"]
            integrationsWorker["Integrations worker (004)<br/>container app tayzu-integrations-worker, src/integrations-worker.ts<br/>same image as the API, own identity, one replica, no ingress<br/>only where github_app_enabled is on"]
            cerbosIntegrations["Cerbos sidecar of the integrations worker<br/>own container, loopback only"]
            workflowsWorker["Workflows worker (006)<br/>container app tayzu-workflows-worker, src/workflows-worker.ts<br/>same image as the API, own identity, one replica, no ingress<br/>the only one that opens the secrets of the organizations<br/>hides them in what a job says (007)<br/>stores the results of the scorecards for a trigger (013)<br/>and until when each rule has to be passed (057)<br/>works out the calculations of the entities with jq (011)<br/>ends the timers of the entities (060)"]
            cerbosWorkflows["Cerbos sidecar of the workflows worker<br/>own container, loopback only"]
            mcp["MCP server (013)<br/>MCP endpoint"]
            intg["More integration adapters (021/022)<br/>Integration webhook endpoints<br/>in the framework of 004, jq mapping"]
        end

        system(["System<br/>internal actor: Tayzu's own automation"])

        subgraph core["Catalog core (001): No network attack surface, in-process only"]
            catalog["@tayzu/catalog (library)<br/>domain · persistence · service pipeline<br/>oRPC router + OpenAPI contract (in-process only)"]
            db["@tayzu/db<br/>pg pool · tenant transaction (app.tenant_id)<br/>migration runner · migrations"]
            obs["@tayzu/observability<br/>OTel test harness (in-memory exporters)<br/>SDK bootstrap helper for host apps"]
            pg[("PostgreSQL 18<br/>catalog_blueprint · catalog_relation_definition<br/>catalog_entity · catalog_entity_relation<br/>catalog_change_event · audit_event (015), append-only · catalog_tenant_sequence<br/>catalog_blueprint_permissions (014) · catalog_blueprint_layout · catalog_timer · catalog_saved_view · catalog_organization_appearance (047)<br/>catalog_scorecard (012) · catalog_scorecard_group (013)<br/>catalog_rule_result, _walk and _cursor (013)<br/>catalog_rule_deadline, _walk and _cursor, catalog_rule_exception (057)<br/>catalog_entity_calculation and catalog_calculation_cursor (011)<br/>integration · integration_run · integration_entity · integration_event (004)<br/>001: ephemeral test databases only<br/>046: Azure Database for PostgreSQL Flexible Server, private access only (declared in 046, deployed in 049)")]
        end

        subgraph azure["Azure platform services (046)"]
            monitor["Log Analytics workspace (declared in 046, deployed in 049)<br/>Azure Monitor, one per environment, local authentication off<br/>365 days interactive, 730 days for the security tables"]
            acr["Azure Container Registry (declared in 046, deployed in 049)<br/>Standard, Entra tokens only, admin user and anonymous pull off"]
            frontDoor["Front Door Premium endpoint (declared in 046, deployed in 049)<br/>custom domain, managed certificate, TLS 1.2 minimum, default domain off<br/>WAF policy in prevention mode: default and bot manager rule sets, per-address rate limits"]
            appInsights["Application Insights (declared in 046, deployed in 049)<br/>workspace-based, ingestion connection string kept in Key Vault"]
            stateStorage[("State storage account (046 bootstrap, created by hand in 049)<br/>OpenTofu state, one container per environment, shared-key access off")]
            bootstrapVault["Bootstrap Key Vault (046 bootstrap, created by hand in 049)<br/>state encryption key, purge protection, CanNotDelete lock"]
            azureDns["Azure DNS (declared in 046, deployed in 049)<br/>public zone of the custom domain, delegated by the human"]
            privateDns["Private DNS zones (declared in 046, deployed in 049)<br/>database, vault, relay and file share names, linked to the VNET"]
            actionGroup["Action group (declared in 046, deployed in 049)<br/>fired by the alert rules and the budget notifications"]
            defender["Defender for Cloud (declared in 046, deployed in 049)<br/>plans for Key Vault, PostgreSQL, Resource Manager and storage"]
            cloudShell["Cloud Shell with VNET isolation (declared in 046, deployed in 049)<br/>operator path: PIM operator group only, own subnet<br/>relay and storage behind private endpoints"]
        end
    end

    subgraph external["Supporting systems (external)"]
        entraId(["Microsoft Entra ID<br/>issues the workload tokens of the managed identities<br/>and the operator's az login tokens"])
        llm["LLM API: Anthropic Claude<br/>via DecisionProvider (014)<br/>planned, nothing calls it yet"]
        toolApis["Integration tool APIs<br/>Jira Cloud, Azure DevOps, Aikido, Escape"]
        githubApp(["GitHub (004)<br/>api.github.com and github.com<br/>one read-only GitHub App of Tayzu per environment"])
        webhookReceivers(["Systems of a customer (006)<br/>they receive the webhooks of a workflow<br/>public addresses only, the host is written by an administrator"])
        visma(["Visma Connect (002)<br/>external OIDC identity provider<br/>connect.visma.com"])
        emailProvider(["Email relay (SMTP submission, TLS)<br/>vendor relay with EU processing, chosen in 049 (050)<br/>send-only credential per environment, sender domain only"])
        ghcr(["ghcr.io container registry<br/>Cerbos and ZAP images, pinned by digest"])
        playwrightCdn(["Playwright CDN<br/>Chromium builds for the pinned @playwright/test"])
        pwned(["Pwned Passwords (043)<br/>api.pwnedpasswords.com range API"])
        kv(["Azure Key Vault (002/046, declared in 046, deployed in 049)<br/>external secret store, private endpoint only, RBAC<br/>values set by the operator, read by the workloads' secret references"])
        gsoc(["Visma GSOC channel<br/>security operations mailbox, receives the alert email"])
    end

    subgraph identityJobs["Container Apps Jobs and the operator CLI (043 to 048), started by the platform operator, a workflow or a schedule"]
        purgeWarningJob["Pre-purge warning job (048)<br/>daily Container Apps Job tayzu-purge-warning, scripts/purge-warning-job.ts<br/>own identity, warns the administrators 24 to 48 hours before the purge"]
        direction TB
        backfillJob["Backfill job<br/>Container Apps Job tayzu-backfill-user-blueprint<br/>scripts/backfill-user-blueprint.ts"]
        cerbosBackfill["Cerbos sidecar of the backfill job<br/>own container, loopback only"]
        reconcileJob["Reconcile job<br/>Container Apps Job tayzu-reconcile-users<br/>scripts/reconcile-users.ts"]
        cerbosReconcile["Cerbos sidecar of the reconcile job<br/>own container, loopback only"]
        breakGlass["Break-glass CLI (044)<br/>recover:admin-mfa, named approver, telemetry required"]
        purgeJob["Purge job (045)<br/>scheduled Container Apps Job tayzu-purge, scripts/purge-job.ts<br/>own identity and secret, purges tenants whose deletion is due<br/>schedule disabled until 049"]
        reversalJob["Reversal job (045)<br/>Container Apps Job tayzu-cancel-org-deletion<br/>scripts/cancel-org-deletion.ts, own identity and secret"]
        migrateJob["Migration job (046)<br/>Container Apps Job tayzu-migrate, db:migrate<br/>own identity and secret, started only by the deployment workflow"]
        rateLimitPruneJob["Rate-limit prune job (046)<br/>daily Container Apps Job tayzu-rate-limit-prune<br/>scripts/prune-rate-limit-job.ts, own identity and secret"]
        orphanCheckJob["Orphan-marker check job (046)<br/>daily Container Apps Job tayzu-orphan-marker-check<br/>scripts/orphan-marker-check-job.ts, own identity, no database access"]
    end

    subgraph legend["Legend"]
        direction TB
        lgCurrent["Current component (exists in the repository)"]
        lgPlanned["Planned component (change number)"]
        lgDeclared["Declared Azure component (046): code in infra/, deployed in 049"]
        lgActor(["Actor"])
        lgStore[("Data store")]
        lgExternal["External supporting system"]
        lgCurrent -->|"current interaction: protocol"| lgStore
        lgPlanned -.->|"planned interaction: protocol"| lgExternal
    end

    %% Current interactions (001)
    dev -->|"HTTPS (git push, pull request)"| gh
    dev -->|"in-process call (local Vitest run)"| catalog
    ci -->|"HTTPS (job pickup on push and pull_request,<br/>git checkout)"| gh
    ci -->|"HTTPS (pnpm install, pnpm audit)"| npm
    ci -->|"in-process call (Vitest test run)"| catalog
    ci -->|"in-process call (pnpm db:migrate)"| db
    catalog -->|"in-process call"| db
    catalog -->|"in-process call (OTel API)"| obs
    db -->|"PostgreSQL wire protocol over TLS<br/>(sslmode=verify-full; test harness only:<br/>localhost without TLS)"| pg

    %% Current interactions (002)
    user -->|"HTTPS (browser, session cookie)"| catalogApi
    user -->|"HTTPS (browser, sign-in, session, MFA; anonymous JWKS read)"| authApi
    user -->|"HTTPS (anonymous liveness probe)"| healthApi
    user -->|"HTTPS (browser redirect to sign in and back)"| visma
    agent -->|"HTTPS (Bearer machine access token)"| catalogApi
    agent -->|"HTTPS (client id and secret)"| tokenApi
    ssoApi -->|"outbound HTTPS: discovery, authorize redirect,<br/>token, userinfo, JWKS"| visma
    visma -->|"inbound HTTPS: callback with code and state<br/>(response_mode form_post via the browser)"| ssoApi
    user -->|"HTTPS GET (browser redirect back from the step-up re-authorization, query)"| reauthApi
    visma -->|"inbound HTTPS GET: step-up callback with code and state<br/>(response_mode=query via the browser)"| reauthApi
    reauthApi -->|"outbound HTTPS: one token exchange<br/>(5-second timeout)"| visma
    visma -->|"inbound-only HTTPS POST: logout_token<br/>(public, no cookie, unauthenticated by design)"| bclApi
    api -->|"in-process call (resolveContext, auth.handler)"| authn
    api -->|"gRPC (Cerbos PDP API): TLS except when the address is<br/>localhost, 127.0.0.1 or [::1] (sidecar, no TLS)"| cerbos
    authn -->|"in-process call (Drizzle adapter, role tayzu_auth)"| db
    api -->|"in-process call (oRPC OpenAPIHandler)"| catalog
    ci -->|"job pickup (dast-zap)"| dast
    dast -->|"HTTP on localhost (ZAP, seeded session cookie):<br/>the served web app (/, the app pages, /assets/*), /healthz, /v1 and /api/auth/*; safe mode for the API scan"| api
    dast -->|"PostgreSQL over verified TLS (per-run CA, sslmode=verify-full):<br/>owner migrates, apps/api runs as tayzu_app and tayzu_auth"| pg

    %% Current interactions (043)
    admin -->|"HTTPS (browser, session cookie, step-up): invitations"| inviteApi
    admin -->|"HTTPS (browser, session cookie, step-up): user lifecycle"| userApi
    agent -->|"HTTPS (Bearer machine access token): service accounts"| saApi
    admin -->|"HTTPS (browser, session cookie, step-up): credential rotation, revoke, create"| credApi
    agent -->|"HTTPS (Bearer machine access token): credential rotation, revoke, create"| credApi
    inviteApi -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): invitation email"| emailProvider
    emailProvider -->|"SMTP (invitation email delivered to the mailbox)"| invitee
    invitee -->|"HTTPS (browser, public link with the invitation token)"| acceptApi
    authn -->|"HTTPS (Pwned Passwords range query, k-anonymity prefix only):<br/>haveIBeenPwned plugin on the BREACH_CHECKED_PATHS"| pwned
    acceptApi -->|"HTTPS (Pwned Passwords range query, k-anonymity prefix only):<br/>createUser of the new-account path, through Better Auth"| pwned
    %% Current interactions (045)
    admin -->|"HTTPS (browser, session cookie, step-up): organization deletion request"| orgDeleteApi
    orgDeleteApi -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): org-deletion notice to the administrators"| emailProvider
    %% Current interactions (044)
    user -->|"HTTPS/JSON (browser, request a reset link)"| resetRequestApi
    user -->|"HTTPS/JSON (browser, confirm the reset with the token)"| resetConfirmApi
    resetRequestApi -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): reset email"| emailProvider
    resetConfirmApi -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): password and MFA change notices"| emailProvider
    emailProvider -->|"SMTP (reset and notice mail delivered to the mailbox)"| mailClient
    mailClient -->|"IMAP protocol (the user fetches the mail from the mailbox)"| emailProvider
    resetRequestApi -->|"PostgreSQL wire protocol over TLS (role tayzu_auth): auth.verification writes (token digest)"| pg
    resetConfirmApi -->|"PostgreSQL wire protocol over TLS (role tayzu_auth): auth.verification, auth.account, auth.session writes in one transaction"| pg
    resetConfirmApi -->|"HTTPS (Pwned Passwords range query, k-anonymity prefix only)"| pwned
    operator -->|"CLI (pnpm tsx, break-glass recover:admin-mfa)"| breakGlass
    breakGlass -->|"PostgreSQL wire protocol over TLS (role tayzu_auth): auth.verification and auth.two_factor writes"| pg
    breakGlass -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): notice mail"| emailProvider
    breakGlass -->|"OTLP/HTTP over HTTPS (traces, metrics, logs) from Cloud Shell, admitted by the collector's IP restriction:<br/>the CLI refuses to start without OTEL_EXPORTER_OTLP_ENDPOINT or with telemetry disabled"| otelCollector
    api -->|"OTLP/HTTP over HTTPS (traces, metrics, logs) to the collector's environment-only ingress"| otelCollector
    ci -->|"HTTPS (docker pull of the Cerbos and ZAP images by digest)"| ghcr
    dev -->|"HTTPS (docker pull of the Cerbos image:<br/>compose, start-cerbos.sh, policy:compile)"| ghcr
    operator -->|"CLI (pnpm tsx, backfill job)"| backfillJob
    operator -->|"CLI (pnpm tsx, reconcile job)"| reconcileJob
    backfillJob -->|"PostgreSQL wire protocol over TLS (roles tayzu_auth and tayzu_app)"| pg
    reconcileJob -->|"PostgreSQL wire protocol over TLS (roles tayzu_auth and tayzu_app)"| pg
    backfillJob -->|"gRPC on a loopback link, no TLS"| cerbosBackfill
    reconcileJob -->|"gRPC on a loopback link, no TLS"| cerbosReconcile
    %% Current interactions (045): the purge, the reversal and the maintenance workflow
    purgeJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_purge): deletes only tenants with a due deletion marker"| pg
    reversalJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_deletion_admin): tombstones a pending deletion marker"| pg
    operator -->|"HTTPS (GitHub, workflow_dispatch): run approved by a required reviewer of the identity-maintenance environment"| maintenanceWorkflow
    maintenanceWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp job start tayzu-cancel-org-deletion"| reversalJob
    maintenanceWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp job start tayzu-backfill-user-blueprint"| backfillJob
    maintenanceWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp job start tayzu-reconcile-users"| reconcileJob
    purgeJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    reversalJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector

    %% Current interactions (003): the web app SPA, served by apps/api on the same origin
    browserSpa -->|"HTTPS GET (same origin): /, /assets/* and the app pages"| webRoutesApi
    browserSpa -->|"HTTPS (same origin, session cookie, CSRF header): /v1"| catalogApi
    browserSpa -->|"HTTPS (same origin, session cookie): /api/auth"| authApi
    browserSpa -->|"HTTPS (browser redirect to the Visma Connect sign-in)"| visma
    browserSpa -->|"HTTPS POST (form_post callback from Visma Connect): /api/auth/callback/visma-connect"| ssoApi
    browserSpa -->|"HTTPS (browser redirect to the Visma Connect step-up re-authorization)"| visma
    browserSpa -->|"HTTPS GET (step-up callback, query): 303 See Other to /step-up/complete"| reauthApi

    %% Current interactions (004): the integration with GitHub and its worker
    admin -->|"HTTPS (browser, session cookie, step-up): connects GitHub, changes the mapping, asks for a sync, disconnects"| integrationsApi
    admin -->|"HTTPS (browser redirect): installs the App and comes back with state, code and installation_id"| githubApp
    integrationsApi -->|"outbound HTTPS: exchanges the code, reads the installations and the membership of the person"| githubApp
    githubApp -->|"inbound HTTPS POST: events of the App, signed with HMAC-SHA256"| githubWebhookApi
    integrationsApi -->|"PostgreSQL wire protocol over TLS (role tayzu_app): integrations and runs of one tenant"| pg
    githubWebhookApi -->|"PostgreSQL wire protocol over TLS (role tayzu_app): inserts into integration_event, reads nothing"| pg
    integrationsWorker -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_integrations): takes runs and events across tenants, LISTEN"| pg
    integrationsWorker -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_app): reads the mapping and writes the entities of one tenant"| pg
    integrationsWorker -->|"gRPC on a loopback link, no TLS"| cerbosIntegrations
    integrationsWorker -->|"outbound HTTPS (api.github.com, token of the installation): reads repositories, pull requests and teams"| githubApp
    integrationsWorker -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    deployWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp update of the integrations worker by @sha256 digest"| integrationsWorker
    admin -->|"HTTPS (browser, session cookie, step-up): writes workflows and their secrets, reads every run"| workflowsApi
    user -->|"HTTPS (browser, session cookie): launches a workflow, answers the steps that ask them, and reads their runs"| workflowsApi
    agent -->|"HTTPS (Bearer machine access token): launches a workflow and reads its runs"| workflowsApi
    workflowsApi -->|"PostgreSQL wire protocol over TLS (role tayzu_app): workflows, runs and locked secrets of one tenant"| pg
    workflowCallbackApi -->|"PostgreSQL wire protocol over TLS (role tayzu_app): stores one report of one run"| pg
    workflowsWorker -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_workflows): takes runs across tenants, LISTEN"| pg
    workflowsWorker -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_app): reads the definition, the events and the secrets, and writes the outputs, the entities and the results of the rules of one tenant"| pg
    workflowsWorker -->|"outbound HTTPS (port 443, checked public address, HMAC-SHA256 signature): sends the webhook of a workflow, with data and secrets of its tenant"| webhookReceivers
    webhookReceivers -->|"inbound HTTPS POST (Bearer token of one node): reports how the job ended"| workflowCallbackApi
    deployWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp update of the workflows worker by @sha256 digest"| workflowsWorker
    workflowsWorker -->|"gRPC on a loopback link, no TLS"| cerbosWorkflows
    workflowsWorker -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector

    %% Planned interactions
    agent -.->|"MCP Streamable HTTP over HTTPS"| mcp
    integ -.->|"HTTPS (inbound webhooks)"| intg
    intg -.->|"HTTPS (reads of the tool APIs)"| toolApis
    mcp -.->|"in-process call (same oRPC procedures,<br/>Better Auth and Cerbos)"| api
    intg -.->|"in-process call (entity writes)"| catalog
    system -.->|"in-process call (actor type system)"| catalog
    acaEnv -.->|"HTTPS (secret references, managed identity,<br/>resolved into environment variables at container start)"| kv
    acaEnv -.->|"HTTPS (image pull, managed identity)"| acr
    dev -.->|"HTTPS (Azure portal / CLI, Entra ID)"| azure

    browserSpa -->|"HTTPS GET, same origin, session cookie: /v1/me"| meApi
    ci -->|"job pickup (e2e)"| e2e
    e2e -->|"HTTPS (Chromium download: playwright install --with-deps chromium)"| playwrightCdn
    e2e -->|"HTTPS (docker pull of the Cerbos image by digest)"| ghcr
    e2e -->|"PostgreSQL over verified TLS (per-run CA, sslmode=verify-full):<br/>owner migrates, apps/api and the seed run as tayzu_app and tayzu_auth"| pg

    purgeWarningJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_purge_warning): claims the markers due in 24 to 48 hours"| pg
    purgeWarningJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_auth): reads the administrators, holds the notice buckets"| pg
    purgeWarningJob -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): the pre-purge warning to the administrators"| emailProvider
    purgeWarningJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs): the job refuses to start without<br/>OTEL_EXPORTER_OTLP_ENDPOINT or with telemetry disabled"| otelCollector
    browserSpa -->|"HTTPS POST (same origin, browser CSP violation report): /v1/csp-reports"| cspReportsApi
    cerbos -->|"container stdout (audit backend file, path stdout): JSON decision-log records, no network protocol"| logSink
    logSink -->|"HTTPS (Container Apps log streaming of the console logs, the Cerbos decision log included)"| monitor

    %% Declared interactions (046): the code is in infra/, config/ and deploy.yml; deployed in 049
    user -->|"HTTPS (custom domain, TLS 1.2 or later; HTTP redirected to HTTPS)"| frontDoor
    agent -->|"HTTPS (custom domain, TLS 1.2 or later)"| frontDoor
    user -->|"DNS protocol (public resolution of the custom domain to the Front Door endpoint)"| azureDns
    frontDoor -->|"HTTPS over Private Link to the internal environment (fixed origin host header, origin certificate name check)"| api
    frontDoor -->|"HTTPS (diagnostic setting: access, health-probe and WAF logs to AzureDiagnostics)"| monitor
    api -->|"DNS protocol (VNET resolution of the private names of the database and the vault)"| privateDns
    otelCollector -->|"HTTPS (azure_monitor exporter, ingestion connection string from Key Vault, persistent sending queue)"| appInsights
    appInsights -->|"HTTPS (workspace-based: the App tables are stored in the workspace)"| monitor
    migrateJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    backfillJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    reconcileJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    rateLimitPruneJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    orphanCheckJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs): the job refuses to start without<br/>OTEL_EXPORTER_OTLP_ENDPOINT or with telemetry disabled"| otelCollector
    orphanCheckJob -->|"HTTP to the managed identity endpoint (IDENTITY_ENDPOINT), which requests an Entra ID token for the Log Analytics query API over HTTPS"| entraId
    orphanCheckJob -->|"HTTPS (Log Analytics query API: two fixed KQL queries over AppTraces, Entra ID token)"| monitor
    migrateJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_migrator): applies the migrations"| pg
    rateLimitPruneJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_rate_limit_prune): deletes expired auth.rate_limit rows"| pg
    operator -->|"HTTPS (Azure portal, personal Entra account of the PIM operator group)"| cloudShell
    cloudShell -->|"PostgreSQL wire protocol over TLS (operator path: creates the database, tayzu_migrator and the runtime roles, sets the role passwords)"| pg
    cloudShell -->|"HTTPS over the private endpoint (the operator sets the secret values under PIM)"| kv
    cloudShell -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): smtp-email-smoke.ts test message from the operator path"| emailProvider
    deployWorkflow -->|"HTTPS (OIDC: the GitHub token exchanged for a federated Entra ID token of the plan, apply or release identity)"| entraId
    deployWorkflow -->|"HTTPS (OpenTofu state read and write with an Entra ID token, blob lease)"| stateStorage
    deployWorkflow -->|"HTTPS (state encryption key read through the OIDC login)"| bootstrapVault
    deployWorkflow -->|"HTTPS (image push by the release identity, AcrPush)"| acr
    deployWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp job update and start tayzu-migrate, waits for its execution"| migrateJob
    deployWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp update of tayzu-api by @sha256 digest, the jobs likewise"| api
    secondHuman -->|"HTTPS (GitHub environment review: approves the plan, apply and release jobs)"| deployWorkflow
    monitor -->|"HTTPS (Azure Monitor alert rules: scheduled queries and metric alerts fire the action group)"| actionGroup
    actionGroup -->|"SMTP (alert email to the owner)"| owner
    actionGroup -->|"SMTP (alert email to the Visma GSOC channel)"| gsoc
    defender -->|"HTTPS (security alerts in the Activity Log Security category, exported to the workspace)"| monitor

    classDef current fill:#e8f1fb,stroke:#1f5f99,stroke-width:2px,color:#0b2540
    classDef planned fill:#f6f6f6,stroke:#777777,stroke-width:1.5px,stroke-dasharray:6 4,color:#333333
    classDef actor fill:#fff4e0,stroke:#b36b00,stroke-width:2px,color:#3d2400
    classDef externalSys fill:#ffffff,stroke:#555555,stroke-width:1px,color:#222222
    classDef declared fill:#edf7ee,stroke:#2e7d32,stroke-width:2px,color:#0b2e12

    class catalog,db,obs,pg,api,catalogApi,webRoutesApi,healthApi,authApi,tokenApi,ssoApi,bclApi,reauthApi,inviteApi,acceptApi,resetRequestApi,resetConfirmApi,orgDeleteApi,breakGlass,userApi,saApi,credApi,backfillJob,reconcileJob,cerbosBackfill,cerbosReconcile,purgeJob,reversalJob,authn,cerbos,lgCurrent,lgStore,meApi,migrateJob,rateLimitPruneJob,orphanCheckJob,purgeWarningJob,cerbosIntegrations,githubWebhookApi,integrationsApi,integrationsWorker,workflowsApi,workflowCallbackApi,workflowsWorker,cerbosWorkflows current
    class mcp,intg,lgPlanned planned
    class monitor,acr,frontDoor,otelCollector,appInsights,stateStorage,bootstrapVault,azureDns,privateDns,actionGroup,defender,cloudShell,lgDeclared declared
    class user,admin,agent,integ,invitee,mailClient,browserSpa,operator,maintenanceWorkflow,visma,kv,dev,ci,dast,system,lgActor,e2e,deployWorkflow,secondHuman,owner,gsoc actor
    class gh,npm,ghcr,llm,toolApis,emailProvider,pwned,lgExternal,playwrightCdn,githubApp,webhookReceivers externalSys

    style tayzu fill:#fbfdff,stroke:#1f5f99,stroke-width:3px
    style acaEnv fill:#f7fbf7,stroke:#2e7d32
    style azure fill:#f7fbf7,stroke:#2e7d32
    style apiApp fill:#f3f8fd,stroke:#1f5f99,stroke-width:2px
    style identityJobs fill:#f3f8fd,stroke:#1f5f99
    style core fill:#f3f8fd,stroke:#1f5f99
    style legend fill:#ffffff,stroke:#bbbbbb
```

## Diagrams per trust zone

The full diagram above is the source of truth. It is also rendered once per
trust zone, so that each PNG stays readable at normal zoom (SSA SEC01, VCDM
O-12, Resolved decision Q147 of `043-identity-lifecycle-and-org-admin`). Each block below draws the nodes of one
zone and only the arrows that cross its boundary, each with its protocol.
Nodes drawn outside the zone box belong to another zone. Arrows between two
nodes of the same zone appear only in the full diagram. Read the colours and
arrow styles in the [Legend](#legend). Each block is rendered to
`docs/architecture/system-diagram-<zone>.png`.

### Product actors

Who reaches Tayzu, and the surfaces they reach, including the two public password-reset routes and the end user's mail client (044), and the browser running the web app SPA (003), which loads the app from the web app routes, calls `/v1` (its own session state from `GET /v1/me` included) and `/api/auth` on the same origin, and follows the Visma Connect sign-in and step-up redirects. Since 046, the end user and the agent reach the Front Door Premium endpoint (WAF in prevention mode) over HTTPS, and the end user resolves the custom domain through Azure DNS; all declared, deployed in `049`. PNG: `system-diagram-product-actors.png`.

```mermaid
---
config:
  flowchart:
    wrappingWidth: 420
---
flowchart TB
    subgraph zone["Product actors"]
        direction TB
        user(["End user (human)"])
        admin(["Administrator (human)<br/>organization administrator role"])
        agent(["AI agent"])
        integ(["Integration<br/>Jira Cloud, Azure DevOps, Aikido,<br/>Orca Security, Escape, CodeRabbit"])
        invitee(["Invitee (human)<br/>with their mailbox"])
        mailClient(["Mail client (044)<br/>the end user's mailbox, receives reset and notice mail"])
        browserSpa(["Browser running the web app SPA (003)<br/>apps/web, loaded from the apps/api origin"])
        user ~~~ admin
        admin ~~~ agent
        agent ~~~ integ
        integ ~~~ invitee
        invitee ~~~ mailClient
        mailClient ~~~ browserSpa
    end

    catalogApi["/v1 catalog API<br/>55 oRPC routes: 33 under /v1/blueprints, GET /v1/search/entities (003), GET /v1/scorecards (012),<br/>5 under /v1/scorecard-groups (013), 5 under /v1/exceptions (057), 3 under /v1/views, 2 under /v1/appearance (047) and 5 under /v1/teams (053)"]
    authApi["Better Auth allowlisted routes<br/>/api/auth/* (deny by default)<br/>including public GET /api/auth/jwks"]
    healthApi["GET /healthz<br/>liveness only, unauthenticated"]
    visma(["Visma Connect (002)<br/>external OIDC identity provider<br/>connect.visma.com"])
    tokenApi["POST /v1/auth/token<br/>machine credential exchange"]
    reauthApi["SSO step-up callback<br/>GET /v1/auth/visma-connect/reauthorize/callback (response_mode=query)<br/>URL built on BETTER_AUTH_URL"]
    inviteApi["Invitation routes (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/users/invitations<br/>POST /v1/users/invitations/{invitation}/cancel<br/>POST /v1/users/invitations/{invitation}/resend"]
    userApi["User lifecycle routes (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>PUT /v1/users/{user}/status<br/>POST /v1/users<br/>POST /v1/users/{user}/sso-account<br/>DELETE /v1/users/{user}/sso-account"]
    saApi["Service account routes (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/service-accounts<br/>DELETE /v1/service-accounts/{user}"]
    credApi["Credential routes (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>GET /v1/credentials<br/>POST /v1/credentials<br/>POST /v1/credentials/{credential}/rotate<br/>POST /v1/credentials/{credential}/revoke"]
    emailProvider(["Email relay (SMTP submission, TLS)<br/>vendor relay with EU processing, chosen in 049 (050)<br/>send-only credential per environment, sender domain only"])
    acceptApi["Public accept route (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/auth/invitations/accept<br/>unauthenticated, invitation token"]
    mcp["MCP server (013)<br/>MCP endpoint"]
    intg["More integration adapters (021/022)<br/>Integration webhook endpoints<br/>in the framework of 004, jq mapping"]
    resetRequestApi["Public reset request route (044)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/auth/password-reset/request<br/>unauthenticated, uniform response"]
    resetConfirmApi["Public reset confirm route (044)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/auth/password-reset/confirm<br/>unauthenticated, reset token"]
    orgDeleteApi["Organization deletion route (045)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>DELETE /v1/organization<br/>admin with fresh step-up, high-risk"]
    webRoutesApi["Web app routes (003)<br/>mounted only when WEB_DIST_DIR is set<br/>GET /assets/* (hashed, immutable) · root build files<br/>SPA fallback: index.html for / and every app page"]
    ssoApi["Visma Connect sign-in and callback<br/>/api/auth/sign-in/social<br/>/api/auth/callback/visma-connect<br/>/api/auth/link-social · /api/auth/unlink-account"]

    user -->|"HTTPS (browser, session cookie)"| catalogApi
    user -->|"HTTPS (browser, sign-in, session, MFA; anonymous JWKS read)"| authApi
    user -->|"HTTPS (anonymous liveness probe)"| healthApi
    user -->|"HTTPS (browser redirect to sign in and back)"| visma
    agent -->|"HTTPS (Bearer machine access token)"| catalogApi
    agent -->|"HTTPS (client id and secret)"| tokenApi
    user -->|"HTTPS GET (browser redirect back from the step-up re-authorization, query)"| reauthApi
    admin -->|"HTTPS (browser, session cookie, step-up): invitations"| inviteApi
    admin -->|"HTTPS (browser, session cookie, step-up): user lifecycle"| userApi
    agent -->|"HTTPS (Bearer machine access token): service accounts"| saApi
    admin -->|"HTTPS (browser, session cookie, step-up): credential rotation, revoke, create"| credApi
    agent -->|"HTTPS (Bearer machine access token): credential rotation, revoke, create"| credApi
    emailProvider -->|"SMTP (invitation email delivered to the mailbox)"| invitee
    invitee -->|"HTTPS (browser, public link with the invitation token)"| acceptApi
    agent -.->|"MCP Streamable HTTP over HTTPS"| mcp
    integ -.->|"HTTPS (inbound webhooks)"| intg
    user -->|"HTTPS/JSON (browser, request a reset link)"| resetRequestApi
    user -->|"HTTPS/JSON (browser, confirm the reset with the token)"| resetConfirmApi
    emailProvider -->|"SMTP (reset and notice mail delivered to the mailbox)"| mailClient
    mailClient -->|"IMAP protocol (the user fetches the mail from the mailbox)"| emailProvider
    admin -->|"HTTPS (browser, session cookie, step-up): organization deletion request"| orgDeleteApi
    browserSpa -->|"HTTPS GET (same origin): /, /assets/* and the app pages"| webRoutesApi
    browserSpa -->|"HTTPS (same origin, session cookie, CSRF header): /v1"| catalogApi
    browserSpa -->|"HTTPS (same origin, session cookie): /api/auth"| authApi
    browserSpa -->|"HTTPS (browser redirect to the Visma Connect sign-in)"| visma
    browserSpa -->|"HTTPS POST (form_post callback from Visma Connect): /api/auth/callback/visma-connect"| ssoApi
    browserSpa -->|"HTTPS (browser redirect to the Visma Connect step-up re-authorization)"| visma
    browserSpa -->|"HTTPS GET (step-up callback, query): 303 See Other to /step-up/complete"| reauthApi

    meApi["Session state route (003)<br/>GET /v1/me<br/>session cookie only, uniform 401, per-principal rate limit"]
    browserSpa -->|"HTTPS GET, same origin, session cookie: /v1/me"| meApi

    frontDoor["Front Door Premium endpoint (declared in 046, deployed in 049)<br/>custom domain, managed certificate, TLS 1.2 minimum, default domain off<br/>WAF policy in prevention mode: default and bot manager rule sets, per-address rate limits"]
    azureDns["Azure DNS (declared in 046, deployed in 049)<br/>public zone of the custom domain, delegated by the human"]
    user -->|"HTTPS (custom domain, TLS 1.2 or later; HTTP redirected to HTTPS)"| frontDoor
    agent -->|"HTTPS (custom domain, TLS 1.2 or later)"| frontDoor
    user -->|"DNS protocol (public resolution of the custom domain to the Front Door endpoint)"| azureDns

    integrationsApi["Integration routes (004)<br/>8 oRPC routes under /v1/integrations<br/>administrators only, step-up to connect, change a mapping or disconnect"]
    workflowsApi["Workflow routes (006)<br/>14 oRPC routes under /v1/workflows, /v1/workflow-runs, /v1/workflow-inputs, /v1/workflow-secrets and /v1/workflow-signing-key<br/>step-up to write a workflow or a secret, it cannot read a secret back"]
    githubApp(["GitHub (004)<br/>api.github.com and github.com<br/>one read-only GitHub App of Tayzu per environment"])
    admin -->|"HTTPS (browser, session cookie, step-up): connects GitHub, changes the mapping, asks for a sync, disconnects"| integrationsApi
    admin -->|"HTTPS (browser redirect): installs the App and comes back with state, code and installation_id"| githubApp
    admin -->|"HTTPS (browser, session cookie, step-up): writes workflows and their secrets, reads every run"| workflowsApi
    user -->|"HTTPS (browser, session cookie): launches a workflow, answers the steps that ask them, and reads their runs"| workflowsApi
    agent -->|"HTTPS (Bearer machine access token): launches a workflow and reads its runs"| workflowsApi

    classDef current fill:#e8f1fb,stroke:#1f5f99,stroke-width:2px,color:#0b2540
    classDef planned fill:#f6f6f6,stroke:#777777,stroke-width:1.5px,stroke-dasharray:6 4,color:#333333
    classDef actor fill:#fff4e0,stroke:#b36b00,stroke-width:2px,color:#3d2400
    classDef externalSys fill:#ffffff,stroke:#555555,stroke-width:1px,color:#222222
    classDef declared fill:#edf7ee,stroke:#2e7d32,stroke-width:2px,color:#0b2e12
    class catalogApi,webRoutesApi,ssoApi,authApi,healthApi,tokenApi,reauthApi,inviteApi,userApi,saApi,credApi,acceptApi,resetRequestApi,resetConfirmApi,orgDeleteApi,meApi,integrationsApi,workflowsApi current
    class mcp,intg planned
    class user,admin,agent,integ,invitee,visma,mailClient,browserSpa actor
    class emailProvider,githubApp externalSys
    class frontDoor,azureDns declared
    style zone fill:#f3f8fd,stroke:#1f5f99,stroke-width:2px
    cspReportsApi["CSP violation reports (048)<br/>POST /v1/csp-reports<br/>no session, counted by directive only, per-address budget"]
    browserSpa -->|"HTTPS POST (same origin, browser CSP violation report): /v1/csp-reports"| cspReportsApi
```

### Development and delivery (outside the product boundary)

Developers, CI and the platform operator, outside the product boundary. Since 003, CI also runs the e2e job (`e2e`), which downloads Chromium from the Playwright CDN, pulls the Cerbos image and reaches its throwaway PostgreSQL over verified TLS, and the DAST arrow names the served web app. The operator also starts the break-glass CLI (044) and, since 045, dispatches the GitHub Actions maintenance workflow `identity-maintenance` (`workflow_dispatch`, required reviewers), which starts the reversal job and the 043 backfill and reconcile jobs through OIDC on Azure Resource Manager. Since 046, the deployment workflow `deploy.yml` (not CI) logs in through OIDC, keeps the OpenTofu state in the state storage account with its key in the bootstrap Key Vault, pushes the images, starts the migration job and updates the API, each job reviewed by the second human; the operator reaches the database and the vault only through Cloud Shell with VNET isolation, and the action group emails the owner. CI no longer reaches Azure. PNG: `system-diagram-delivery.png`.

```mermaid
---
config:
  flowchart:
    wrappingWidth: 420
---
flowchart TB
    subgraph zone["Development and delivery (outside the product boundary)"]
        direction TB
        e2e(["CI: E2E job e2e<br/>scripts/ci/e2e.sh, throwaway stack per run<br/>Playwright suite of apps/web on Chromium<br/>apps/api serving the web build, TLS proxy, OIDC stub"])
        dev(["Developer<br/>humans and their Claude Code sessions"])
        ci(["CI: GitHub Actions CI<br/>.github/workflows/ci.yml<br/>lint · typecheck · test (postgres:18 service)<br/>contract:check · otel-smoke-check · pnpm audit · gitleaks<br/>web build · bundle check · gitleaks dir scan of apps/web/dist"])
        dast(["CI: DAST job dast-zap<br/>scripts/ci/dast.sh, throwaway stack per run<br/>ZAP baseline (authenticated, seeded session)<br/>ZAP OpenAPI API scan (safe mode, passive)"])
        gh["GitHub repository<br/>nahuex/tayzu"]
        npm["npm registry"]
        operator(["Platform operator (human)<br/>starts the identity jobs, not an Administrator"])
        maintenanceWorkflow(["Maintenance workflow (045)<br/>GitHub Actions identity-maintenance<br/>.github/workflows/identity-maintenance.yml<br/>workflow_dispatch from master, environment with required reviewers"])
        deployWorkflow(["Deployment workflow (046)<br/>GitHub Actions deploy.yml, inert until TAYZU_DEPLOY_ENABLED is set in 049<br/>plan, apply and release jobs, each in its own environment with the second human as reviewer"])
        secondHuman(["Second human (reviewer, named before 049)<br/>approves the plan, deploy, release and identity-maintenance environments, prevent self-review"])
        owner(["Tayzu owner (human)<br/>receives the alert email"])
        dev ~~~ ci
        ci ~~~ dast
        dast ~~~ gh
        gh ~~~ npm
        npm ~~~ operator
        operator ~~~ maintenanceWorkflow
        maintenanceWorkflow ~~~ deployWorkflow
        deployWorkflow ~~~ secondHuman
        secondHuman ~~~ owner
    end

    catalog["@tayzu/catalog (library)<br/>domain · persistence · service pipeline<br/>oRPC router + OpenAPI contract (in-process only)"]
    db["@tayzu/db<br/>pg pool · tenant transaction (app.tenant_id)<br/>migration runner · migrations"]
    api["Fastify + oRPC API server<br/>onRequest allowlist · CORS · helmet · CSRF · body limit<br/>rate limits · resolveContext · error mapping<br/>Web UI (003)"]
    pg[("PostgreSQL 18<br/>catalog_blueprint · catalog_relation_definition<br/>catalog_entity · catalog_entity_relation<br/>catalog_change_event · audit_event (015), append-only · catalog_tenant_sequence<br/>catalog_blueprint_permissions (014) · catalog_blueprint_layout · catalog_timer · catalog_saved_view · catalog_organization_appearance (047)<br/>catalog_scorecard (012) · catalog_scorecard_group (013)<br/>catalog_rule_result, _walk and _cursor (013)<br/>catalog_rule_deadline, _walk and _cursor, catalog_rule_exception (057)<br/>catalog_entity_calculation and catalog_calculation_cursor (011)<br/>integration · integration_run · integration_entity · integration_event (004)<br/>001: ephemeral test databases only<br/>046: Azure Database for PostgreSQL Flexible Server, private access only (declared in 046, deployed in 049)")]
    ghcr(["ghcr.io container registry<br/>Cerbos and ZAP images, pinned by digest"])
    backfillJob["Backfill job<br/>Container Apps Job tayzu-backfill-user-blueprint<br/>scripts/backfill-user-blueprint.ts"]
    reconcileJob["Reconcile job<br/>Container Apps Job tayzu-reconcile-users<br/>scripts/reconcile-users.ts"]
    acr["Azure Container Registry (declared in 046, deployed in 049)<br/>Standard, Entra tokens only, admin user and anonymous pull off"]
    azure["Azure platform services (046)"]
    breakGlass["Break-glass CLI (044)<br/>recover:admin-mfa, named approver, telemetry required"]
    reversalJob["Reversal job (045)<br/>Container Apps Job tayzu-cancel-org-deletion<br/>scripts/cancel-org-deletion.ts, own identity and secret"]

    dev -->|"in-process call (local Vitest run)"| catalog
    ci -->|"in-process call (Vitest test run)"| catalog
    ci -->|"in-process call (pnpm db:migrate)"| db
    dast -->|"HTTP on localhost (ZAP, seeded session cookie):<br/>the served web app (/, the app pages, /assets/*), /healthz, /v1 and /api/auth/*; safe mode for the API scan"| api
    dast -->|"PostgreSQL over verified TLS (per-run CA, sslmode=verify-full):<br/>owner migrates, apps/api runs as tayzu_app and tayzu_auth"| pg
    ci -->|"HTTPS (docker pull of the Cerbos and ZAP images by digest)"| ghcr
    dev -->|"HTTPS (docker pull of the Cerbos image:<br/>compose, start-cerbos.sh, policy:compile)"| ghcr
    operator -->|"CLI (pnpm tsx, backfill job)"| backfillJob
    operator -->|"CLI (pnpm tsx, reconcile job)"| reconcileJob
    dev -.->|"HTTPS (Azure portal / CLI, Entra ID)"| azure
    operator -->|"CLI (pnpm tsx, break-glass recover:admin-mfa)"| breakGlass
    maintenanceWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp job start tayzu-cancel-org-deletion"| reversalJob
    maintenanceWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp job start tayzu-backfill-user-blueprint"| backfillJob
    maintenanceWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp job start tayzu-reconcile-users"| reconcileJob

    playwrightCdn(["Playwright CDN<br/>Chromium builds for the pinned @playwright/test"])
    e2e -->|"HTTPS (Chromium download: playwright install --with-deps chromium)"| playwrightCdn
    e2e -->|"HTTPS (docker pull of the Cerbos image by digest)"| ghcr
    e2e -->|"PostgreSQL over verified TLS (per-run CA, sslmode=verify-full):<br/>owner migrates, apps/api and the seed run as tayzu_app and tayzu_auth"| pg

    migrateJob["Migration job (046)<br/>Container Apps Job tayzu-migrate, db:migrate<br/>own identity and secret, started only by the deployment workflow"]
    entraId(["Microsoft Entra ID<br/>issues the workload tokens of the managed identities<br/>and the operator's az login tokens"])
    stateStorage[("State storage account (046 bootstrap, created by hand in 049)<br/>OpenTofu state, one container per environment, shared-key access off")]
    bootstrapVault["Bootstrap Key Vault (046 bootstrap, created by hand in 049)<br/>state encryption key, purge protection, CanNotDelete lock"]
    cloudShell["Cloud Shell with VNET isolation (declared in 046, deployed in 049)<br/>operator path: PIM operator group only, own subnet<br/>relay and storage behind private endpoints"]
    actionGroup["Action group (declared in 046, deployed in 049)<br/>fired by the alert rules and the budget notifications"]
    deployWorkflow -->|"HTTPS (OIDC: the GitHub token exchanged for a federated Entra ID token of the plan, apply or release identity)"| entraId
    deployWorkflow -->|"HTTPS (OpenTofu state read and write with an Entra ID token, blob lease)"| stateStorage
    deployWorkflow -->|"HTTPS (state encryption key read through the OIDC login)"| bootstrapVault
    deployWorkflow -->|"HTTPS (image push by the release identity, AcrPush)"| acr
    deployWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp job update and start tayzu-migrate, waits for its execution"| migrateJob
    deployWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp update of tayzu-api by @sha256 digest, the jobs likewise"| api
    operator -->|"HTTPS (Azure portal, personal Entra account of the PIM operator group)"| cloudShell
    actionGroup -->|"SMTP (alert email to the owner)"| owner

    integrationsWorker["Integrations worker (004)<br/>container app tayzu-integrations-worker, src/integrations-worker.ts<br/>same image as the API, own identity, one replica, no ingress<br/>only where github_app_enabled is on"]
    workflowsWorker["Workflows worker (006)<br/>container app tayzu-workflows-worker, src/workflows-worker.ts<br/>same image as the API, own identity, one replica, no ingress<br/>the only one that opens the secrets of the organizations<br/>hides them in what a job says (007)<br/>stores the results of the scorecards for a trigger (013)<br/>and until when each rule has to be passed (057)<br/>works out the calculations of the entities with jq (011)<br/>ends the timers of the entities (060)"]
    deployWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp update of the integrations worker by @sha256 digest"| integrationsWorker
    deployWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp update of the workflows worker by @sha256 digest"| workflowsWorker

    classDef current fill:#e8f1fb,stroke:#1f5f99,stroke-width:2px,color:#0b2540
    classDef planned fill:#f6f6f6,stroke:#777777,stroke-width:1.5px,stroke-dasharray:6 4,color:#333333
    classDef actor fill:#fff4e0,stroke:#b36b00,stroke-width:2px,color:#3d2400
    classDef externalSys fill:#ffffff,stroke:#555555,stroke-width:1px,color:#222222
    classDef declared fill:#edf7ee,stroke:#2e7d32,stroke-width:2px,color:#0b2e12
    class catalog,db,api,pg,backfillJob,reconcileJob,breakGlass,reversalJob,migrateJob,integrationsWorker,workflowsWorker current
    class acr,stateStorage,bootstrapVault,cloudShell,actionGroup declared
    class dev,ci,dast,operator,maintenanceWorkflow,e2e,deployWorkflow,secondHuman,owner,entraId actor
    class gh,npm,ghcr,playwrightCdn externalSys
    style zone fill:#f3f8fd,stroke:#1f5f99,stroke-width:2px
```

### Azure Container Apps environment (046): API, sidecars and the collector

`apps/api` with its routes (the two public password-reset routes of 044, the session state route `GET /v1/me` of 003 and the web app routes of 003 included, the web app routes mounted only when `WEB_DIST_DIR` is set), its in-process libraries and its Cerbos sidecar, the integration routes, the GitHub webhook and the integrations worker with its own Cerbos sidecar (004), plus the planned workflow workers, MCP server and other integration adapters. Arrows between nodes of this zone are only in the full diagram. Since 046, the zone also holds the OpenTelemetry collector app `tayzu-otel-collector`, which receives OTLP from every workload and exports to Application Insights, and Front Door reaches the API over Private Link. PNG: `system-diagram-api-app.png`.

```mermaid
---
config:
  flowchart:
    wrappingWidth: 420
---
flowchart TB
    subgraph zone["Azure Container Apps environment (046): API, sidecars and the collector"]
        cspReportsApi["CSP violation reports (048)<br/>POST /v1/csp-reports<br/>no session, counted by directive only, per-address budget"]
        logSink["Container Apps log sink (048, configured by 046)<br/>console logs of every container, sent to Azure Monitor"]
        otelCollector["OpenTelemetry collector app tayzu-otel-collector (declared in 046, deployed in 049)<br/>contrib image pinned by digest, one replica, own identity<br/>environment-only OTLP ingress, redaction processors, persistent sending queue"]
        direction TB
        meApi["Session state route (003)<br/>GET /v1/me<br/>session cookie only, uniform 401, per-principal rate limit"]
        api["Fastify + oRPC API server<br/>onRequest allowlist · CORS · helmet · CSRF · body limit<br/>rate limits · resolveContext · error mapping<br/>Web UI (003)"]
        catalogApi["/v1 catalog API<br/>55 oRPC routes: 33 under /v1/blueprints, GET /v1/search/entities (003), GET /v1/scorecards (012),<br/>5 under /v1/scorecard-groups (013), 5 under /v1/exceptions (057), 3 under /v1/views, 2 under /v1/appearance (047) and 5 under /v1/teams (053)"]
        healthApi["GET /healthz<br/>liveness only, unauthenticated"]
        authApi["Better Auth allowlisted routes<br/>/api/auth/* (deny by default)<br/>including public GET /api/auth/jwks"]
        tokenApi["POST /v1/auth/token<br/>machine credential exchange"]
        ssoApi["Visma Connect sign-in and callback<br/>/api/auth/sign-in/social<br/>/api/auth/callback/visma-connect<br/>/api/auth/link-social · /api/auth/unlink-account"]
        bclApi["Back-channel logout endpoint<br/>POST /v1/auth/visma-connect/backchannel-logout"]
        reauthApi["SSO step-up callback<br/>GET /v1/auth/visma-connect/reauthorize/callback (response_mode=query)<br/>URL built on BETTER_AUTH_URL"]
        inviteApi["Invitation routes (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/users/invitations<br/>POST /v1/users/invitations/{invitation}/cancel<br/>POST /v1/users/invitations/{invitation}/resend"]
        acceptApi["Public accept route (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/auth/invitations/accept<br/>unauthenticated, invitation token"]
        userApi["User lifecycle routes (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>PUT /v1/users/{user}/status<br/>POST /v1/users<br/>POST /v1/users/{user}/sso-account<br/>DELETE /v1/users/{user}/sso-account"]
        saApi["Service account routes (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/service-accounts<br/>DELETE /v1/service-accounts/{user}"]
        credApi["Credential routes (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>GET /v1/credentials<br/>POST /v1/credentials<br/>POST /v1/credentials/{credential}/rotate<br/>POST /v1/credentials/{credential}/revoke"]
        resetRequestApi["Public reset request route (044)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/auth/password-reset/request<br/>unauthenticated, uniform response"]
        resetConfirmApi["Public reset confirm route (044)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/auth/password-reset/confirm<br/>unauthenticated, reset token"]
        orgDeleteApi["Organization deletion route (045)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>DELETE /v1/organization<br/>admin with fresh step-up, high-risk"]
        authn["Better Auth (002)<br/>in-process library"]
        cerbos["Cerbos PDP sidecar (002)<br/>same ACA revision, loopback only<br/>no external arrow<br/>gRPC uses TLS on any other address"]
        mcp["MCP server (013)<br/>MCP endpoint"]
        intg["More integration adapters (021/022)<br/>Integration webhook endpoints<br/>in the framework of 004, jq mapping"]
        webRoutesApi["Web app routes (003)<br/>mounted only when WEB_DIST_DIR is set<br/>GET /assets/* (hashed, immutable) · root build files<br/>SPA fallback: index.html for / and every app page"]
        integrationsApi["Integration routes (004)<br/>8 oRPC routes under /v1/integrations<br/>administrators only, step-up to connect, change a mapping or disconnect"]
        githubWebhookApi["GitHub webhook (004)<br/>POST /v1/integrations/github/webhook<br/>public, HMAC signature over the raw body, per-address and per-installation budgets<br/>404 without the GitHub App"]
        workflowsApi["Workflow routes (006)<br/>14 oRPC routes under /v1/workflows, /v1/workflow-runs, /v1/workflow-inputs, /v1/workflow-secrets and /v1/workflow-signing-key<br/>step-up to write a workflow or a secret, it cannot read a secret back"]
        workflowCallbackApi["Workflow report routes (006, 007)<br/>POST /v1/workflow-callbacks and /logs<br/>public, signed token for one node, per-address budget<br/>404 without the keys of the workflows"]
        integrationsWorker["Integrations worker (004)<br/>container app tayzu-integrations-worker, src/integrations-worker.ts<br/>same image as the API, own identity, one replica, no ingress<br/>only where github_app_enabled is on"]
        cerbosIntegrations["Cerbos sidecar of the integrations worker<br/>own container, loopback only"]
        workflowsWorker["Workflows worker (006)<br/>container app tayzu-workflows-worker, src/workflows-worker.ts<br/>same image as the API, own identity, one replica, no ingress<br/>the only one that opens the secrets of the organizations<br/>hides them in what a job says (007)<br/>stores the results of the scorecards for a trigger (013)<br/>and until when each rule has to be passed (057)<br/>works out the calculations of the entities with jq (011)<br/>ends the timers of the entities (060)"]
        cerbosWorkflows["Cerbos sidecar of the workflows worker<br/>own container, loopback only"]
        api ~~~ catalogApi
        catalogApi ~~~ healthApi
        healthApi ~~~ authApi
        authApi ~~~ tokenApi
        tokenApi ~~~ ssoApi
        ssoApi ~~~ bclApi
        bclApi ~~~ reauthApi
        reauthApi ~~~ inviteApi
        inviteApi ~~~ acceptApi
        acceptApi ~~~ userApi
        userApi ~~~ saApi
        saApi ~~~ credApi
        credApi ~~~ resetRequestApi
        resetRequestApi ~~~ resetConfirmApi
        resetConfirmApi ~~~ orgDeleteApi
        orgDeleteApi ~~~ authn
        authn ~~~ cerbos
        cerbos ~~~ mcp
        mcp ~~~ intg
        intg ~~~ webRoutesApi
        webRoutesApi ~~~ otelCollector
        otelCollector ~~~ integrationsApi
        integrationsApi ~~~ githubWebhookApi
        githubWebhookApi ~~~ integrationsWorker
        integrationsWorker ~~~ cerbosIntegrations
        cerbosIntegrations ~~~ workflowsApi
        workflowsApi ~~~ workflowCallbackApi
        workflowCallbackApi ~~~ workflowsWorker
        workflowsWorker ~~~ cerbosWorkflows
    end

    user(["End user (human)"])
    agent(["AI agent"])
    visma(["Visma Connect (002)<br/>external OIDC identity provider<br/>connect.visma.com"])
    db["@tayzu/db<br/>pg pool · tenant transaction (app.tenant_id)<br/>migration runner · migrations"]
    catalog["@tayzu/catalog (library)<br/>domain · persistence · service pipeline<br/>oRPC router + OpenAPI contract (in-process only)"]
    dast(["CI: DAST job dast-zap<br/>scripts/ci/dast.sh, throwaway stack per run<br/>ZAP baseline (authenticated, seeded session)<br/>ZAP OpenAPI API scan (safe mode, passive)"])
    admin(["Administrator (human)<br/>organization administrator role"])
    emailProvider(["Email relay (SMTP submission, TLS)<br/>vendor relay with EU processing, chosen in 049 (050)<br/>send-only credential per environment, sender domain only"])
    invitee(["Invitee (human)<br/>with their mailbox"])
    pwned(["Pwned Passwords (043)<br/>api.pwnedpasswords.com range API"])
    monitor["Log Analytics workspace (declared in 046, deployed in 049)<br/>Azure Monitor, one per environment, local authentication off<br/>365 days interactive, 730 days for the security tables"]
    integ(["Integration<br/>Jira Cloud, Azure DevOps, Aikido,<br/>Orca Security, Escape, CodeRabbit"])
    toolApis["Integration tool APIs<br/>Jira Cloud, Azure DevOps, Aikido, Escape"]
    kv(["Azure Key Vault (002/046, declared in 046, deployed in 049)<br/>external secret store, private endpoint only, RBAC<br/>values set by the operator, read by the workloads' secret references"])
    acr["Azure Container Registry (declared in 046, deployed in 049)<br/>Standard, Entra tokens only, admin user and anonymous pull off"]
    pg[("PostgreSQL 18<br/>catalog_blueprint · catalog_relation_definition<br/>catalog_entity · catalog_entity_relation<br/>catalog_change_event · audit_event (015), append-only · catalog_tenant_sequence<br/>catalog_blueprint_permissions (014) · catalog_blueprint_layout · catalog_timer · catalog_saved_view · catalog_organization_appearance (047)<br/>catalog_scorecard (012) · catalog_scorecard_group (013)<br/>catalog_rule_result, _walk and _cursor (013)<br/>catalog_rule_deadline, _walk and _cursor, catalog_rule_exception (057)<br/>catalog_entity_calculation and catalog_calculation_cursor (011)<br/>integration · integration_run · integration_entity · integration_event (004)<br/>001: ephemeral test databases only<br/>046: Azure Database for PostgreSQL Flexible Server, private access only (declared in 046, deployed in 049)")]

    user -->|"HTTPS (browser, session cookie)"| catalogApi
    user -->|"HTTPS (browser, sign-in, session, MFA; anonymous JWKS read)"| authApi
    user -->|"HTTPS (anonymous liveness probe)"| healthApi
    agent -->|"HTTPS (Bearer machine access token)"| catalogApi
    agent -->|"HTTPS (client id and secret)"| tokenApi
    ssoApi -->|"outbound HTTPS: discovery, authorize redirect,<br/>token, userinfo, JWKS"| visma
    visma -->|"inbound HTTPS: callback with code and state<br/>(response_mode form_post via the browser)"| ssoApi
    user -->|"HTTPS GET (browser redirect back from the step-up re-authorization, query)"| reauthApi
    visma -->|"inbound HTTPS GET: step-up callback with code and state<br/>(response_mode=query via the browser)"| reauthApi
    reauthApi -->|"outbound HTTPS: one token exchange<br/>(5-second timeout)"| visma
    visma -->|"inbound-only HTTPS POST: logout_token<br/>(public, no cookie, unauthenticated by design)"| bclApi
    authn -->|"in-process call (Drizzle adapter, role tayzu_auth)"| db
    api -->|"in-process call (oRPC OpenAPIHandler)"| catalog
    dast -->|"HTTP on localhost (ZAP, seeded session cookie):<br/>the served web app (/, the app pages, /assets/*), /healthz, /v1 and /api/auth/*; safe mode for the API scan"| api
    admin -->|"HTTPS (browser, session cookie, step-up): invitations"| inviteApi
    admin -->|"HTTPS (browser, session cookie, step-up): user lifecycle"| userApi
    agent -->|"HTTPS (Bearer machine access token): service accounts"| saApi
    admin -->|"HTTPS (browser, session cookie, step-up): credential rotation, revoke, create"| credApi
    agent -->|"HTTPS (Bearer machine access token): credential rotation, revoke, create"| credApi
    inviteApi -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): invitation email"| emailProvider
    invitee -->|"HTTPS (browser, public link with the invitation token)"| acceptApi
    authn -->|"HTTPS (Pwned Passwords range query, k-anonymity prefix only):<br/>haveIBeenPwned plugin on the BREACH_CHECKED_PATHS"| pwned
    acceptApi -->|"HTTPS (Pwned Passwords range query, k-anonymity prefix only):<br/>createUser of the new-account path, through Better Auth"| pwned
    agent -.->|"MCP Streamable HTTP over HTTPS"| mcp
    integ -.->|"HTTPS (inbound webhooks)"| intg
    intg -.->|"HTTPS (reads of the tool APIs)"| toolApis
    intg -.->|"in-process call (entity writes)"| catalog
    zone -.->|"HTTPS (secret references, managed identity,<br/>resolved into environment variables at container start)"| kv
    zone -.->|"HTTPS (image pull, managed identity)"| acr
    user -->|"HTTPS/JSON (browser, request a reset link)"| resetRequestApi
    user -->|"HTTPS/JSON (browser, confirm the reset with the token)"| resetConfirmApi
    resetRequestApi -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): reset email"| emailProvider
    resetConfirmApi -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): password and MFA change notices"| emailProvider
    resetRequestApi -->|"PostgreSQL wire protocol over TLS (role tayzu_auth): auth.verification writes (token digest)"| pg
    resetConfirmApi -->|"PostgreSQL wire protocol over TLS (role tayzu_auth): auth.verification, auth.account, auth.session writes in one transaction"| pg
    resetConfirmApi -->|"HTTPS (Pwned Passwords range query, k-anonymity prefix only)"| pwned
    admin -->|"HTTPS (browser, session cookie, step-up): organization deletion request"| orgDeleteApi
    orgDeleteApi -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): org-deletion notice to the administrators"| emailProvider
    browserSpa(["Browser running the web app SPA (003)<br/>apps/web, loaded from the apps/api origin"])
    browserSpa -->|"HTTPS GET (same origin): /, /assets/* and the app pages"| webRoutesApi
    browserSpa -->|"HTTPS (same origin, session cookie, CSRF header): /v1"| catalogApi
    browserSpa -->|"HTTPS (same origin, session cookie): /api/auth"| authApi
    browserSpa -->|"HTTPS POST (form_post callback from Visma Connect): /api/auth/callback/visma-connect"| ssoApi
    browserSpa -->|"HTTPS GET (step-up callback, query): 303 See Other to /step-up/complete"| reauthApi

    browserSpa -->|"HTTPS GET, same origin, session cookie: /v1/me"| meApi

    frontDoor["Front Door Premium endpoint (declared in 046, deployed in 049)<br/>custom domain, managed certificate, TLS 1.2 minimum, default domain off<br/>WAF policy in prevention mode: default and bot manager rule sets, per-address rate limits"]
    appInsights["Application Insights (declared in 046, deployed in 049)<br/>workspace-based, ingestion connection string kept in Key Vault"]
    privateDns["Private DNS zones (declared in 046, deployed in 049)<br/>database, vault, relay and file share names, linked to the VNET"]
    deployWorkflow(["Deployment workflow (046)<br/>GitHub Actions deploy.yml, inert until TAYZU_DEPLOY_ENABLED is set in 049<br/>plan, apply and release jobs, each in its own environment with the second human as reviewer"])
    migrateJob["Migration job (046)<br/>Container Apps Job tayzu-migrate, db:migrate<br/>own identity and secret, started only by the deployment workflow"]
    backfillJob["Backfill job<br/>Container Apps Job tayzu-backfill-user-blueprint<br/>scripts/backfill-user-blueprint.ts"]
    reconcileJob["Reconcile job<br/>Container Apps Job tayzu-reconcile-users<br/>scripts/reconcile-users.ts"]
    reversalJob["Reversal job (045)<br/>Container Apps Job tayzu-cancel-org-deletion<br/>scripts/cancel-org-deletion.ts, own identity and secret"]
    purgeJob["Purge job (045)<br/>scheduled Container Apps Job tayzu-purge, scripts/purge-job.ts<br/>own identity and secret, purges tenants whose deletion is due<br/>schedule disabled until 049"]
    purgeWarningJob["Pre-purge warning job (048)<br/>daily Container Apps Job tayzu-purge-warning, scripts/purge-warning-job.ts<br/>own identity, warns the administrators 24 to 48 hours before the purge"]
    rateLimitPruneJob["Rate-limit prune job (046)<br/>daily Container Apps Job tayzu-rate-limit-prune<br/>scripts/prune-rate-limit-job.ts, own identity and secret"]
    orphanCheckJob["Orphan-marker check job (046)<br/>daily Container Apps Job tayzu-orphan-marker-check<br/>scripts/orphan-marker-check-job.ts, own identity, no database access"]
    breakGlass["Break-glass CLI (044)<br/>recover:admin-mfa, named approver, telemetry required"]
    frontDoor -->|"HTTPS over Private Link to the internal environment (fixed origin host header, origin certificate name check)"| api
    otelCollector -->|"HTTPS (azure_monitor exporter, ingestion connection string from Key Vault, persistent sending queue)"| appInsights
    api -->|"DNS protocol (VNET resolution of the private names of the database and the vault)"| privateDns
    deployWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp update of tayzu-api by @sha256 digest, the jobs likewise"| api
    migrateJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    backfillJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    reconcileJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    reversalJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    purgeJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    purgeWarningJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs): the job refuses to start without<br/>OTEL_EXPORTER_OTLP_ENDPOINT or with telemetry disabled"| otelCollector
    rateLimitPruneJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    orphanCheckJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs): the job refuses to start without<br/>OTEL_EXPORTER_OTLP_ENDPOINT or with telemetry disabled"| otelCollector
    breakGlass -->|"OTLP/HTTP over HTTPS (traces, metrics, logs) from Cloud Shell, admitted by the collector's IP restriction:<br/>the CLI refuses to start without OTEL_EXPORTER_OTLP_ENDPOINT or with telemetry disabled"| otelCollector

    githubApp(["GitHub (004)<br/>api.github.com and github.com<br/>one read-only GitHub App of Tayzu per environment"])
    webhookReceivers(["Systems of a customer (006)<br/>they receive the webhooks of a workflow<br/>public addresses only, the host is written by an administrator"])
    admin -->|"HTTPS (browser, session cookie, step-up): connects GitHub, changes the mapping, asks for a sync, disconnects"| integrationsApi
    integrationsApi -->|"outbound HTTPS: exchanges the code, reads the installations and the membership of the person"| githubApp
    githubApp -->|"inbound HTTPS POST: events of the App, signed with HMAC-SHA256"| githubWebhookApi
    integrationsApi -->|"PostgreSQL wire protocol over TLS (role tayzu_app): integrations and runs of one tenant"| pg
    githubWebhookApi -->|"PostgreSQL wire protocol over TLS (role tayzu_app): inserts into integration_event, reads nothing"| pg
    integrationsWorker -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_integrations): takes runs and events across tenants, LISTEN"| pg
    integrationsWorker -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_app): reads the mapping and writes the entities of one tenant"| pg
    integrationsWorker -->|"outbound HTTPS (api.github.com, token of the installation): reads repositories, pull requests and teams"| githubApp
    deployWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp update of the integrations worker by @sha256 digest"| integrationsWorker
    admin -->|"HTTPS (browser, session cookie, step-up): writes workflows and their secrets, reads every run"| workflowsApi
    user -->|"HTTPS (browser, session cookie): launches a workflow, answers the steps that ask them, and reads their runs"| workflowsApi
    agent -->|"HTTPS (Bearer machine access token): launches a workflow and reads its runs"| workflowsApi
    workflowsApi -->|"PostgreSQL wire protocol over TLS (role tayzu_app): workflows, runs and locked secrets of one tenant"| pg
    workflowCallbackApi -->|"PostgreSQL wire protocol over TLS (role tayzu_app): stores one report of one run"| pg
    workflowsWorker -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_workflows): takes runs across tenants, LISTEN"| pg
    workflowsWorker -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_app): reads the definition, the events and the secrets, and writes the outputs, the entities and the results of the rules of one tenant"| pg
    workflowsWorker -->|"outbound HTTPS (port 443, checked public address, HMAC-SHA256 signature): sends the webhook of a workflow, with data and secrets of its tenant"| webhookReceivers
    webhookReceivers -->|"inbound HTTPS POST (Bearer token of one node): reports how the job ended"| workflowCallbackApi
    deployWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp update of the workflows worker by @sha256 digest"| workflowsWorker

    classDef current fill:#e8f1fb,stroke:#1f5f99,stroke-width:2px,color:#0b2540
    classDef planned fill:#f6f6f6,stroke:#777777,stroke-width:1.5px,stroke-dasharray:6 4,color:#333333
    classDef actor fill:#fff4e0,stroke:#b36b00,stroke-width:2px,color:#3d2400
    classDef externalSys fill:#ffffff,stroke:#555555,stroke-width:1px,color:#222222
    classDef declared fill:#edf7ee,stroke:#2e7d32,stroke-width:2px,color:#0b2e12
    class api,catalogApi,webRoutesApi,healthApi,authApi,tokenApi,ssoApi,bclApi,reauthApi,inviteApi,acceptApi,userApi,saApi,credApi,authn,cerbos,db,catalog,resetRequestApi,resetConfirmApi,orgDeleteApi,pg,meApi,migrateJob,backfillJob,reconcileJob,reversalJob,purgeJob,purgeWarningJob,rateLimitPruneJob,orphanCheckJob,breakGlass,cerbosIntegrations,githubWebhookApi,integrationsApi,integrationsWorker,workflowsApi,workflowCallbackApi,workflowsWorker,cerbosWorkflows current
    class mcp,intg planned
    class monitor,acr,otelCollector,frontDoor,appInsights,privateDns declared
    class user,agent,visma,browserSpa,dast,admin,invitee,integ,kv,deployWorkflow actor
    class emailProvider,pwned,toolApis,githubApp,webhookReceivers externalSys
    style zone fill:#f3f8fd,stroke:#1f5f99,stroke-width:2px
    browserSpa -->|"HTTPS POST (same origin, browser CSP violation report): /v1/csp-reports"| cspReportsApi
    logSink -->|"HTTPS (Container Apps log streaming of the console logs, the Cerbos decision log included)"| monitor
```

### Catalog core (001): no network attack surface, in-process only

The catalog libraries and PostgreSQL, in-process only. The password-reset routes and the break-glass CLI (044) write the `auth` schema as `tayzu_auth`. The purge job (045) connects as `tayzu_purge` and the reversal job (045) as `tayzu_deletion_admin`, each with its one database connection. The CI e2e job (003) reaches its throwaway PostgreSQL over verified TLS. Since 046, PostgreSQL is a private Flexible Server: the migration job connects as `tayzu_migrator`, the rate-limit prune job as `tayzu_rate_limit_prune`, and the operator path through Cloud Shell. PNG: `system-diagram-core.png`.

```mermaid
---
config:
  flowchart:
    wrappingWidth: 420
---
flowchart TB
    subgraph zone["Catalog core (001): no network attack surface, in-process only"]
        direction TB
        system(["System<br/>internal actor: Tayzu's own automation"])
        catalog["@tayzu/catalog (library)<br/>domain · persistence · service pipeline<br/>oRPC router + OpenAPI contract (in-process only)"]
        db["@tayzu/db<br/>pg pool · tenant transaction (app.tenant_id)<br/>migration runner · migrations"]
        obs["@tayzu/observability<br/>OTel test harness (in-memory exporters)<br/>SDK bootstrap helper for host apps"]
        pg[("PostgreSQL 18<br/>catalog_blueprint · catalog_relation_definition<br/>catalog_entity · catalog_entity_relation<br/>catalog_change_event · audit_event (015), append-only · catalog_tenant_sequence<br/>catalog_blueprint_permissions (014) · catalog_blueprint_layout · catalog_timer · catalog_saved_view · catalog_organization_appearance (047)<br/>catalog_scorecard (012) · catalog_scorecard_group (013)<br/>catalog_rule_result, _walk and _cursor (013)<br/>catalog_rule_deadline, _walk and _cursor, catalog_rule_exception (057)<br/>catalog_entity_calculation and catalog_calculation_cursor (011)<br/>integration · integration_run · integration_entity · integration_event (004)<br/>001: ephemeral test databases only<br/>046: Azure Database for PostgreSQL Flexible Server, private access only (declared in 046, deployed in 049)")]
        system ~~~ catalog
        catalog ~~~ db
        db ~~~ obs
        obs ~~~ pg
    end

    dev(["Developer<br/>humans and their Claude Code sessions"])
    ci(["CI: GitHub Actions CI<br/>.github/workflows/ci.yml<br/>lint · typecheck · test (postgres:18 service)<br/>contract:check · otel-smoke-check · pnpm audit · gitleaks<br/>web build · bundle check · gitleaks dir scan of apps/web/dist"])
    authn["Better Auth (002)<br/>in-process library"]
    api["Fastify + oRPC API server<br/>onRequest allowlist · CORS · helmet · CSRF · body limit<br/>rate limits · resolveContext · error mapping<br/>Web UI (003)"]
    dast(["CI: DAST job dast-zap<br/>scripts/ci/dast.sh, throwaway stack per run<br/>ZAP baseline (authenticated, seeded session)<br/>ZAP OpenAPI API scan (safe mode, passive)"])
    backfillJob["Backfill job<br/>Container Apps Job tayzu-backfill-user-blueprint<br/>scripts/backfill-user-blueprint.ts"]
    reconcileJob["Reconcile job<br/>Container Apps Job tayzu-reconcile-users<br/>scripts/reconcile-users.ts"]
    intg["More integration adapters (021/022)<br/>Integration webhook endpoints<br/>in the framework of 004, jq mapping"]
    resetRequestApi["Public reset request route (044)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/auth/password-reset/request<br/>unauthenticated, uniform response"]
    resetConfirmApi["Public reset confirm route (044)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/auth/password-reset/confirm<br/>unauthenticated, reset token"]
    breakGlass["Break-glass CLI (044)<br/>recover:admin-mfa, named approver, telemetry required"]
    purgeJob["Purge job (045)<br/>scheduled Container Apps Job tayzu-purge, scripts/purge-job.ts<br/>own identity and secret, purges tenants whose deletion is due<br/>schedule disabled until 049"]
    reversalJob["Reversal job (045)<br/>Container Apps Job tayzu-cancel-org-deletion<br/>scripts/cancel-org-deletion.ts, own identity and secret"]

    dev -->|"in-process call (local Vitest run)"| catalog
    ci -->|"in-process call (Vitest test run)"| catalog
    ci -->|"in-process call (pnpm db:migrate)"| db
    authn -->|"in-process call (Drizzle adapter, role tayzu_auth)"| db
    api -->|"in-process call (oRPC OpenAPIHandler)"| catalog
    dast -->|"PostgreSQL over verified TLS (per-run CA, sslmode=verify-full):<br/>owner migrates, apps/api runs as tayzu_app and tayzu_auth"| pg
    backfillJob -->|"PostgreSQL wire protocol over TLS (roles tayzu_auth and tayzu_app)"| pg
    reconcileJob -->|"PostgreSQL wire protocol over TLS (roles tayzu_auth and tayzu_app)"| pg
    intg -.->|"in-process call (entity writes)"| catalog
    resetRequestApi -->|"PostgreSQL wire protocol over TLS (role tayzu_auth): auth.verification writes (token digest)"| pg
    resetConfirmApi -->|"PostgreSQL wire protocol over TLS (role tayzu_auth): auth.verification, auth.account, auth.session writes in one transaction"| pg
    breakGlass -->|"PostgreSQL wire protocol over TLS (role tayzu_auth): auth.verification and auth.two_factor writes"| pg
    purgeJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_purge): deletes only tenants with a due deletion marker"| pg
    reversalJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_deletion_admin): tombstones a pending deletion marker"| pg

    e2e(["CI: E2E job e2e<br/>scripts/ci/e2e.sh, throwaway stack per run<br/>Playwright suite of apps/web on Chromium<br/>apps/api serving the web build, TLS proxy, OIDC stub"])
    e2e -->|"PostgreSQL over verified TLS (per-run CA, sslmode=verify-full):<br/>owner migrates, apps/api and the seed run as tayzu_app and tayzu_auth"| pg

    migrateJob["Migration job (046)<br/>Container Apps Job tayzu-migrate, db:migrate<br/>own identity and secret, started only by the deployment workflow"]
    rateLimitPruneJob["Rate-limit prune job (046)<br/>daily Container Apps Job tayzu-rate-limit-prune<br/>scripts/prune-rate-limit-job.ts, own identity and secret"]
    cloudShell["Cloud Shell with VNET isolation (declared in 046, deployed in 049)<br/>operator path: PIM operator group only, own subnet<br/>relay and storage behind private endpoints"]
    migrateJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_migrator): applies the migrations"| pg
    rateLimitPruneJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_rate_limit_prune): deletes expired auth.rate_limit rows"| pg
    cloudShell -->|"PostgreSQL wire protocol over TLS (operator path: creates the database, tayzu_migrator and the runtime roles, sets the role passwords)"| pg

    integrationsWorker["Integrations worker (004)<br/>container app tayzu-integrations-worker, src/integrations-worker.ts<br/>same image as the API, own identity, one replica, no ingress<br/>only where github_app_enabled is on"]
    workflowsWorker["Workflows worker (006)<br/>container app tayzu-workflows-worker, src/workflows-worker.ts<br/>same image as the API, own identity, one replica, no ingress<br/>the only one that opens the secrets of the organizations<br/>hides them in what a job says (007)<br/>stores the results of the scorecards for a trigger (013)<br/>and until when each rule has to be passed (057)<br/>works out the calculations of the entities with jq (011)<br/>ends the timers of the entities (060)"]
    integrationsApi["Integration routes (004)<br/>8 oRPC routes under /v1/integrations<br/>administrators only, step-up to connect, change a mapping or disconnect"]
    githubWebhookApi["GitHub webhook (004)<br/>POST /v1/integrations/github/webhook<br/>public, HMAC signature over the raw body, per-address and per-installation budgets<br/>404 without the GitHub App"]
    workflowsApi["Workflow routes (006)<br/>14 oRPC routes under /v1/workflows, /v1/workflow-runs, /v1/workflow-inputs, /v1/workflow-secrets and /v1/workflow-signing-key<br/>step-up to write a workflow or a secret, it cannot read a secret back"]
    workflowCallbackApi["Workflow report routes (006, 007)<br/>POST /v1/workflow-callbacks and /logs<br/>public, signed token for one node, per-address budget<br/>404 without the keys of the workflows"]
    integrationsApi -->|"PostgreSQL wire protocol over TLS (role tayzu_app): integrations and runs of one tenant"| pg
    githubWebhookApi -->|"PostgreSQL wire protocol over TLS (role tayzu_app): inserts into integration_event, reads nothing"| pg
    integrationsWorker -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_integrations): takes runs and events across tenants, LISTEN"| pg
    integrationsWorker -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_app): reads the mapping and writes the entities of one tenant"| pg
    workflowsApi -->|"PostgreSQL wire protocol over TLS (role tayzu_app): workflows, runs and locked secrets of one tenant"| pg
    workflowCallbackApi -->|"PostgreSQL wire protocol over TLS (role tayzu_app): stores one report of one run"| pg
    workflowsWorker -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_workflows): takes runs across tenants, LISTEN"| pg
    workflowsWorker -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_app): reads the definition, the events and the secrets, and writes the outputs, the entities and the results of the rules of one tenant"| pg

    classDef current fill:#e8f1fb,stroke:#1f5f99,stroke-width:2px,color:#0b2540
    classDef planned fill:#f6f6f6,stroke:#777777,stroke-width:1.5px,stroke-dasharray:6 4,color:#333333
    classDef actor fill:#fff4e0,stroke:#b36b00,stroke-width:2px,color:#3d2400
    classDef externalSys fill:#ffffff,stroke:#555555,stroke-width:1px,color:#222222
    classDef declared fill:#edf7ee,stroke:#2e7d32,stroke-width:2px,color:#0b2e12
    class catalog,db,obs,pg,authn,api,backfillJob,reconcileJob,resetRequestApi,resetConfirmApi,breakGlass,purgeJob,reversalJob,migrateJob,rateLimitPruneJob,githubWebhookApi,integrationsApi,integrationsWorker,workflowsApi,workflowCallbackApi,workflowsWorker current
    class cloudShell declared
    class intg planned
    class system,dev,ci,dast,e2e actor
    style zone fill:#f3f8fd,stroke:#1f5f99,stroke-width:2px
    purgeWarningJob["Pre-purge warning job (048)<br/>daily Container Apps Job tayzu-purge-warning, scripts/purge-warning-job.ts<br/>own identity, warns the administrators 24 to 48 hours before the purge"]
    purgeWarningJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_purge_warning): claims the markers due in 24 to 48 hours"| pg
    purgeWarningJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_auth): reads the administrators, holds the notice buckets"| pg
```

### Azure platform services (046)

Azure services declared by 046 and deployed in `049`: Front Door Premium with its WAF, Log Analytics and Application Insights, the registry, Azure DNS and the private DNS zones, the action group, Defender for Cloud, Cloud Shell with VNET isolation, and the bootstrap state storage account and Key Vault. Every OTLP export goes through the collector app of the Container Apps environment; the Front Door logs, the container logs and the Defender alerts reach the workspace, whose alert rules fire the action group. Redis stays planned (004). PNG: `system-diagram-azure.png`.

```mermaid
---
config:
  flowchart:
    wrappingWidth: 420
---
flowchart TB
    subgraph zone["Azure platform services (046)"]
        direction TB
        monitor["Log Analytics workspace (declared in 046, deployed in 049)<br/>Azure Monitor, one per environment, local authentication off<br/>365 days interactive, 730 days for the security tables"]
        acr["Azure Container Registry (declared in 046, deployed in 049)<br/>Standard, Entra tokens only, admin user and anonymous pull off"]
        frontDoor["Front Door Premium endpoint (declared in 046, deployed in 049)<br/>custom domain, managed certificate, TLS 1.2 minimum, default domain off<br/>WAF policy in prevention mode: default and bot manager rule sets, per-address rate limits"]
        appInsights["Application Insights (declared in 046, deployed in 049)<br/>workspace-based, ingestion connection string kept in Key Vault"]
        stateStorage[("State storage account (046 bootstrap, created by hand in 049)<br/>OpenTofu state, one container per environment, shared-key access off")]
        bootstrapVault["Bootstrap Key Vault (046 bootstrap, created by hand in 049)<br/>state encryption key, purge protection, CanNotDelete lock"]
        azureDns["Azure DNS (declared in 046, deployed in 049)<br/>public zone of the custom domain, delegated by the human"]
        privateDns["Private DNS zones (declared in 046, deployed in 049)<br/>database, vault, relay and file share names, linked to the VNET"]
        actionGroup["Action group (declared in 046, deployed in 049)<br/>fired by the alert rules and the budget notifications"]
        defender["Defender for Cloud (declared in 046, deployed in 049)<br/>plans for Key Vault, PostgreSQL, Resource Manager and storage"]
        cloudShell["Cloud Shell with VNET isolation (declared in 046, deployed in 049)<br/>operator path: PIM operator group only, own subnet<br/>relay and storage behind private endpoints"]
        monitor ~~~ acr
        acr ~~~ frontDoor
        frontDoor ~~~ appInsights
        appInsights ~~~ stateStorage
        stateStorage ~~~ bootstrapVault
        bootstrapVault ~~~ azureDns
        azureDns ~~~ privateDns
        privateDns ~~~ actionGroup
        actionGroup ~~~ defender
        defender ~~~ cloudShell
    end

    api["Fastify + oRPC API server<br/>onRequest allowlist · CORS · helmet · CSRF · body limit<br/>rate limits · resolveContext · error mapping<br/>Web UI (003)"]
    acaEnv["Azure Container Apps environment (declared in 046, deployed in 049)<br/>internal, workload profiles, no public endpoint, mTLS between apps"]
    dev(["Developer<br/>humans and their Claude Code sessions"])

    acaEnv -.->|"HTTPS (image pull, managed identity)"| acr
    dev -.->|"HTTPS (Azure portal / CLI, Entra ID)"| zone

    user(["End user (human)"])
    agent(["AI agent"])
    otelCollector["OpenTelemetry collector app tayzu-otel-collector (declared in 046, deployed in 049)<br/>contrib image pinned by digest, one replica, own identity<br/>environment-only OTLP ingress, redaction processors, persistent sending queue"]
    deployWorkflow(["Deployment workflow (046)<br/>GitHub Actions deploy.yml, inert until TAYZU_DEPLOY_ENABLED is set in 049<br/>plan, apply and release jobs, each in its own environment with the second human as reviewer"])
    operator(["Platform operator (human)<br/>starts the identity jobs, not an Administrator"])
    pg[("PostgreSQL 18<br/>catalog_blueprint · catalog_relation_definition<br/>catalog_entity · catalog_entity_relation<br/>catalog_change_event · audit_event (015), append-only · catalog_tenant_sequence<br/>catalog_blueprint_permissions (014) · catalog_blueprint_layout · catalog_timer · catalog_saved_view · catalog_organization_appearance (047)<br/>catalog_scorecard (012) · catalog_scorecard_group (013)<br/>catalog_rule_result, _walk and _cursor (013)<br/>catalog_rule_deadline, _walk and _cursor, catalog_rule_exception (057)<br/>catalog_entity_calculation and catalog_calculation_cursor (011)<br/>integration · integration_run · integration_entity · integration_event (004)<br/>001: ephemeral test databases only<br/>046: Azure Database for PostgreSQL Flexible Server, private access only (declared in 046, deployed in 049)")]
    kv(["Azure Key Vault (002/046, declared in 046, deployed in 049)<br/>external secret store, private endpoint only, RBAC<br/>values set by the operator, read by the workloads' secret references"])
    owner(["Tayzu owner (human)<br/>receives the alert email"])
    gsoc(["Visma GSOC channel<br/>security operations mailbox, receives the alert email"])
    emailProvider(["Email relay (SMTP submission, TLS)<br/>vendor relay with EU processing, chosen in 049 (050)<br/>send-only credential per environment, sender domain only"])
    orphanCheckJob["Orphan-marker check job (046)<br/>daily Container Apps Job tayzu-orphan-marker-check<br/>scripts/orphan-marker-check-job.ts, own identity, no database access"]
    user -->|"HTTPS (custom domain, TLS 1.2 or later; HTTP redirected to HTTPS)"| frontDoor
    agent -->|"HTTPS (custom domain, TLS 1.2 or later)"| frontDoor
    user -->|"DNS protocol (public resolution of the custom domain to the Front Door endpoint)"| azureDns
    frontDoor -->|"HTTPS over Private Link to the internal environment (fixed origin host header, origin certificate name check)"| api
    api -->|"DNS protocol (VNET resolution of the private names of the database and the vault)"| privateDns
    otelCollector -->|"HTTPS (azure_monitor exporter, ingestion connection string from Key Vault, persistent sending queue)"| appInsights
    orphanCheckJob -->|"HTTPS (Log Analytics query API: two fixed KQL queries over AppTraces, Entra ID token)"| monitor
    deployWorkflow -->|"HTTPS (OpenTofu state read and write with an Entra ID token, blob lease)"| stateStorage
    deployWorkflow -->|"HTTPS (state encryption key read through the OIDC login)"| bootstrapVault
    deployWorkflow -->|"HTTPS (image push by the release identity, AcrPush)"| acr
    operator -->|"HTTPS (Azure portal, personal Entra account of the PIM operator group)"| cloudShell
    cloudShell -->|"PostgreSQL wire protocol over TLS (operator path: creates the database, tayzu_migrator and the runtime roles, sets the role passwords)"| pg
    cloudShell -->|"HTTPS over the private endpoint (the operator sets the secret values under PIM)"| kv
    cloudShell -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): smtp-email-smoke.ts test message from the operator path"| emailProvider
    actionGroup -->|"SMTP (alert email to the owner)"| owner
    actionGroup -->|"SMTP (alert email to the Visma GSOC channel)"| gsoc

    classDef current fill:#e8f1fb,stroke:#1f5f99,stroke-width:2px,color:#0b2540
    classDef planned fill:#f6f6f6,stroke:#777777,stroke-width:1.5px,stroke-dasharray:6 4,color:#333333
    classDef actor fill:#fff4e0,stroke:#b36b00,stroke-width:2px,color:#3d2400
    classDef externalSys fill:#ffffff,stroke:#555555,stroke-width:1px,color:#222222
    classDef declared fill:#edf7ee,stroke:#2e7d32,stroke-width:2px,color:#0b2e12
    class api,pg,orphanCheckJob current
    class monitor,acr,frontDoor,appInsights,stateStorage,bootstrapVault,azureDns,privateDns,actionGroup,defender,cloudShell,otelCollector declared
    class dev,user,agent,operator,kv,deployWorkflow,owner,gsoc actor
    class emailProvider externalSys
    style zone fill:#f3f8fd,stroke:#1f5f99,stroke-width:2px
    logSink["Container Apps log sink (048, configured by 046)<br/>console logs of every container, sent to Azure Monitor"]
    logSink -->|"HTTPS (Container Apps log streaming of the console logs, the Cerbos decision log included)"| monitor
```

### Supporting systems (external)

Systems outside Tayzu's responsibility. The email relay (SMTP submission over TLS since 050, replacing Azure Communication Services) also carries the reset and notice mail of 044 to the end user's mail client. Since 003, the browser running the web app SPA is redirected to Visma Connect for the sign-in and, as a separate round trip, for the step-up re-authorization. The CI e2e job (003) downloads Chromium from the Playwright CDN. Since 046, Entra ID also issues the deployment workflow's federated tokens and the orphan-marker check's token for the Log Analytics query API, the operator sets the Key Vault values through Cloud Shell, and the action group emails the Visma GSOC channel. PNG: `system-diagram-external.png`.

```mermaid
---
config:
  flowchart:
    wrappingWidth: 420
---
flowchart TB
    subgraph zone["Supporting systems (external)"]
        entraId(["Microsoft Entra ID<br/>issues the workload tokens of the managed identities<br/>and the operator's az login tokens"])
        direction TB
        playwrightCdn(["Playwright CDN<br/>Chromium builds for the pinned @playwright/test"])
        llm["LLM API: Anthropic Claude<br/>via DecisionProvider (014)<br/>planned, nothing calls it yet"]
        toolApis["Integration tool APIs<br/>Jira Cloud, Azure DevOps, Aikido, Escape"]
        visma(["Visma Connect (002)<br/>external OIDC identity provider<br/>connect.visma.com"])
        emailProvider(["Email relay (SMTP submission, TLS)<br/>vendor relay with EU processing, chosen in 049 (050)<br/>send-only credential per environment, sender domain only"])
        ghcr(["ghcr.io container registry<br/>Cerbos and ZAP images, pinned by digest"])
        pwned(["Pwned Passwords (043)<br/>api.pwnedpasswords.com range API"])
        kv(["Azure Key Vault (002/046, declared in 046, deployed in 049)<br/>external secret store, private endpoint only, RBAC<br/>values set by the operator, read by the workloads' secret references"])
        gsoc(["Visma GSOC channel<br/>security operations mailbox, receives the alert email"])
        githubApp(["GitHub (004)<br/>api.github.com and github.com<br/>one read-only GitHub App of Tayzu per environment"])
        webhookReceivers(["Systems of a customer (006)<br/>they receive the webhooks of a workflow<br/>public addresses only, the host is written by an administrator"])
        llm ~~~ toolApis
        toolApis ~~~ visma
        visma ~~~ emailProvider
        emailProvider ~~~ ghcr
        ghcr ~~~ pwned
        pwned ~~~ kv
        kv ~~~ gsoc
        gsoc ~~~ githubApp
        githubApp ~~~ webhookReceivers
    end

    user(["End user (human)"])
    ssoApi["Visma Connect sign-in and callback<br/>/api/auth/sign-in/social<br/>/api/auth/callback/visma-connect<br/>/api/auth/link-social · /api/auth/unlink-account"]
    reauthApi["SSO step-up callback<br/>GET /v1/auth/visma-connect/reauthorize/callback (response_mode=query)<br/>URL built on BETTER_AUTH_URL"]
    bclApi["Back-channel logout endpoint<br/>POST /v1/auth/visma-connect/backchannel-logout"]
    inviteApi["Invitation routes (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/users/invitations<br/>POST /v1/users/invitations/{invitation}/cancel<br/>POST /v1/users/invitations/{invitation}/resend"]
    invitee(["Invitee (human)<br/>with their mailbox"])
    authn["Better Auth (002)<br/>in-process library"]
    acceptApi["Public accept route (043)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/auth/invitations/accept<br/>unauthenticated, invitation token"]
    ci(["CI: GitHub Actions CI<br/>.github/workflows/ci.yml<br/>lint · typecheck · test (postgres:18 service)<br/>contract:check · otel-smoke-check · pnpm audit · gitleaks<br/>web build · bundle check · gitleaks dir scan of apps/web/dist"])
    dev(["Developer<br/>humans and their Claude Code sessions"])
    intg["More integration adapters (021/022)<br/>Integration webhook endpoints<br/>in the framework of 004, jq mapping"]
    acaEnv["Azure Container Apps environment (declared in 046, deployed in 049)<br/>internal, workload profiles, no public endpoint, mTLS between apps"]
    resetRequestApi["Public reset request route (044)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/auth/password-reset/request<br/>unauthenticated, uniform response"]
    resetConfirmApi["Public reset confirm route (044)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>POST /v1/auth/password-reset/confirm<br/>unauthenticated, reset token"]
    mailClient(["Mail client (044)<br/>the end user's mailbox, receives reset and notice mail"])
    breakGlass["Break-glass CLI (044)<br/>recover:admin-mfa, named approver, telemetry required"]
    orgDeleteApi["Organization deletion route (045)<br/>mounted only when MOUNT_IDENTITY_ROUTES=true (off by default)<br/>DELETE /v1/organization<br/>admin with fresh step-up, high-risk"]

    user -->|"HTTPS (browser redirect to sign in and back)"| visma
    ssoApi -->|"outbound HTTPS: discovery, authorize redirect,<br/>token, userinfo, JWKS"| visma
    visma -->|"inbound HTTPS: callback with code and state<br/>(response_mode form_post via the browser)"| ssoApi
    visma -->|"inbound HTTPS GET: step-up callback with code and state<br/>(response_mode=query via the browser)"| reauthApi
    reauthApi -->|"outbound HTTPS: one token exchange<br/>(5-second timeout)"| visma
    visma -->|"inbound-only HTTPS POST: logout_token<br/>(public, no cookie, unauthenticated by design)"| bclApi
    inviteApi -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): invitation email"| emailProvider
    emailProvider -->|"SMTP (invitation email delivered to the mailbox)"| invitee
    authn -->|"HTTPS (Pwned Passwords range query, k-anonymity prefix only):<br/>haveIBeenPwned plugin on the BREACH_CHECKED_PATHS"| pwned
    acceptApi -->|"HTTPS (Pwned Passwords range query, k-anonymity prefix only):<br/>createUser of the new-account path, through Better Auth"| pwned
    ci -->|"HTTPS (docker pull of the Cerbos and ZAP images by digest)"| ghcr
    dev -->|"HTTPS (docker pull of the Cerbos image:<br/>compose, start-cerbos.sh, policy:compile)"| ghcr
    intg -.->|"HTTPS (reads of the tool APIs)"| toolApis
    acaEnv -.->|"HTTPS (secret references, managed identity,<br/>resolved into environment variables at container start)"| kv
    resetRequestApi -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): reset email"| emailProvider
    resetConfirmApi -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): password and MFA change notices"| emailProvider
    emailProvider -->|"SMTP (reset and notice mail delivered to the mailbox)"| mailClient
    mailClient -->|"IMAP protocol (the user fetches the mail from the mailbox)"| emailProvider
    resetConfirmApi -->|"HTTPS (Pwned Passwords range query, k-anonymity prefix only)"| pwned
    breakGlass -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): notice mail"| emailProvider
    orgDeleteApi -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): org-deletion notice to the administrators"| emailProvider
    browserSpa(["Browser running the web app SPA (003)<br/>apps/web, loaded from the apps/api origin"])
    browserSpa -->|"HTTPS (browser redirect to the Visma Connect sign-in)"| visma
    browserSpa -->|"HTTPS (browser redirect to the Visma Connect step-up re-authorization)"| visma

    e2e(["CI: E2E job e2e<br/>scripts/ci/e2e.sh, throwaway stack per run<br/>Playwright suite of apps/web on Chromium<br/>apps/api serving the web build, TLS proxy, OIDC stub"])
    e2e -->|"HTTPS (Chromium download: playwright install --with-deps chromium)"| playwrightCdn
    e2e -->|"HTTPS (docker pull of the Cerbos image by digest)"| ghcr

    deployWorkflow(["Deployment workflow (046)<br/>GitHub Actions deploy.yml, inert until TAYZU_DEPLOY_ENABLED is set in 049<br/>plan, apply and release jobs, each in its own environment with the second human as reviewer"])
    orphanCheckJob["Orphan-marker check job (046)<br/>daily Container Apps Job tayzu-orphan-marker-check<br/>scripts/orphan-marker-check-job.ts, own identity, no database access"]
    cloudShell["Cloud Shell with VNET isolation (declared in 046, deployed in 049)<br/>operator path: PIM operator group only, own subnet<br/>relay and storage behind private endpoints"]
    actionGroup["Action group (declared in 046, deployed in 049)<br/>fired by the alert rules and the budget notifications"]
    deployWorkflow -->|"HTTPS (OIDC: the GitHub token exchanged for a federated Entra ID token of the plan, apply or release identity)"| entraId
    orphanCheckJob -->|"HTTP to the managed identity endpoint (IDENTITY_ENDPOINT), which requests an Entra ID token for the Log Analytics query API over HTTPS"| entraId
    cloudShell -->|"HTTPS over the private endpoint (the operator sets the secret values under PIM)"| kv
    cloudShell -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): smtp-email-smoke.ts test message from the operator path"| emailProvider
    actionGroup -->|"SMTP (alert email to the Visma GSOC channel)"| gsoc

    integrationsWorker["Integrations worker (004)<br/>container app tayzu-integrations-worker, src/integrations-worker.ts<br/>same image as the API, own identity, one replica, no ingress<br/>only where github_app_enabled is on"]
    workflowsWorker["Workflows worker (006)<br/>container app tayzu-workflows-worker, src/workflows-worker.ts<br/>same image as the API, own identity, one replica, no ingress<br/>the only one that opens the secrets of the organizations<br/>hides them in what a job says (007)<br/>stores the results of the scorecards for a trigger (013)<br/>and until when each rule has to be passed (057)<br/>works out the calculations of the entities with jq (011)<br/>ends the timers of the entities (060)"]
    integrationsApi["Integration routes (004)<br/>8 oRPC routes under /v1/integrations<br/>administrators only, step-up to connect, change a mapping or disconnect"]
    githubWebhookApi["GitHub webhook (004)<br/>POST /v1/integrations/github/webhook<br/>public, HMAC signature over the raw body, per-address and per-installation budgets<br/>404 without the GitHub App"]
    workflowCallbackApi["Workflow report routes (006, 007)<br/>POST /v1/workflow-callbacks and /logs<br/>public, signed token for one node, per-address budget<br/>404 without the keys of the workflows"]
    admin(["Administrator (human)<br/>organization administrator role"])
    admin -->|"HTTPS (browser redirect): installs the App and comes back with state, code and installation_id"| githubApp
    integrationsApi -->|"outbound HTTPS: exchanges the code, reads the installations and the membership of the person"| githubApp
    githubApp -->|"inbound HTTPS POST: events of the App, signed with HMAC-SHA256"| githubWebhookApi
    integrationsWorker -->|"outbound HTTPS (api.github.com, token of the installation): reads repositories, pull requests and teams"| githubApp
    workflowsWorker -->|"outbound HTTPS (port 443, checked public address, HMAC-SHA256 signature): sends the webhook of a workflow, with data and secrets of its tenant"| webhookReceivers
    webhookReceivers -->|"inbound HTTPS POST (Bearer token of one node): reports how the job ended"| workflowCallbackApi

    classDef current fill:#e8f1fb,stroke:#1f5f99,stroke-width:2px,color:#0b2540
    classDef planned fill:#f6f6f6,stroke:#777777,stroke-width:1.5px,stroke-dasharray:6 4,color:#333333
    classDef actor fill:#fff4e0,stroke:#b36b00,stroke-width:2px,color:#3d2400
    classDef externalSys fill:#ffffff,stroke:#555555,stroke-width:1px,color:#222222
    classDef declared fill:#edf7ee,stroke:#2e7d32,stroke-width:2px,color:#0b2e12
    class ssoApi,reauthApi,bclApi,inviteApi,authn,acceptApi,resetRequestApi,resetConfirmApi,orgDeleteApi,breakGlass,orphanCheckJob,githubWebhookApi,integrationsApi,integrationsWorker,workflowCallbackApi,workflowsWorker current
    class cloudShell,actionGroup declared
    class intg planned
    class visma,kv,user,browserSpa,invitee,ci,dev,mailClient,e2e,deployWorkflow,gsoc,admin actor
    class llm,toolApis,emailProvider,ghcr,pwned,playwrightCdn,githubApp,webhookReceivers externalSys
    style zone fill:#f3f8fd,stroke:#1f5f99,stroke-width:2px
    purgeWarningJob["Pre-purge warning job (048)<br/>daily Container Apps Job tayzu-purge-warning, scripts/purge-warning-job.ts<br/>own identity, warns the administrators 24 to 48 hours before the purge"]
    api["Fastify + oRPC API server<br/>onRequest allowlist · CORS · helmet · CSRF · body limit<br/>rate limits · resolveContext · error mapping<br/>Web UI (003)"]
    purgeWarningJob -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): the pre-purge warning to the administrators"| emailProvider
```

### Container Apps Jobs and the operator CLI (043 to 048), started by the platform operator, a workflow or a schedule

Every Container Apps Job of `infra/workloads.json`, each exporting over OTLP to the collector: the backfill and reconcile jobs of 043, each with its own loopback Cerbos sidecar, the break-glass CLI of 044 (`recover:admin-mfa`), which has no sidecar, and the two Container Apps Jobs of 045: the scheduled purge job (`tayzu_purge`) and the reversal job `tayzu-cancel-org-deletion` (`tayzu_deletion_admin`), which only the maintenance workflow starts. The workflow also starts the backfill and reconcile jobs. Since 046, also the migration job `tayzu-migrate` (`tayzu_migrator`), which only the deployment workflow starts, the daily rate-limit prune job (`tayzu_rate_limit_prune`) and the daily orphan-marker check, which has no database access and queries the workspace. PNG: `system-diagram-identity-jobs.png`.

```mermaid
---
config:
  flowchart:
    wrappingWidth: 420
---
flowchart TB
    subgraph zone["Container Apps Jobs and the operator CLI (043 to 048), started by the platform operator, a workflow or a schedule"]
        purgeWarningJob["Pre-purge warning job (048)<br/>daily Container Apps Job tayzu-purge-warning, scripts/purge-warning-job.ts<br/>own identity, warns the administrators 24 to 48 hours before the purge"]
        direction TB
        backfillJob["Backfill job<br/>Container Apps Job tayzu-backfill-user-blueprint<br/>scripts/backfill-user-blueprint.ts"]
        cerbosBackfill["Cerbos sidecar of the backfill job<br/>own container, loopback only"]
        reconcileJob["Reconcile job<br/>Container Apps Job tayzu-reconcile-users<br/>scripts/reconcile-users.ts"]
        cerbosReconcile["Cerbos sidecar of the reconcile job<br/>own container, loopback only"]
        breakGlass["Break-glass CLI (044)<br/>recover:admin-mfa, named approver, telemetry required"]
        purgeJob["Purge job (045)<br/>scheduled Container Apps Job tayzu-purge, scripts/purge-job.ts<br/>own identity and secret, purges tenants whose deletion is due<br/>schedule disabled until 049"]
        reversalJob["Reversal job (045)<br/>Container Apps Job tayzu-cancel-org-deletion<br/>scripts/cancel-org-deletion.ts, own identity and secret"]
        migrateJob["Migration job (046)<br/>Container Apps Job tayzu-migrate, db:migrate<br/>own identity and secret, started only by the deployment workflow"]
        rateLimitPruneJob["Rate-limit prune job (046)<br/>daily Container Apps Job tayzu-rate-limit-prune<br/>scripts/prune-rate-limit-job.ts, own identity and secret"]
        orphanCheckJob["Orphan-marker check job (046)<br/>daily Container Apps Job tayzu-orphan-marker-check<br/>scripts/orphan-marker-check-job.ts, own identity, no database access"]
        backfillJob ~~~ cerbosBackfill
        cerbosBackfill ~~~ reconcileJob
        reconcileJob ~~~ cerbosReconcile
        cerbosReconcile ~~~ breakGlass
        breakGlass ~~~ purgeJob
        purgeJob ~~~ reversalJob
        reversalJob ~~~ migrateJob
        migrateJob ~~~ rateLimitPruneJob
        rateLimitPruneJob ~~~ orphanCheckJob
    end

    operator(["Platform operator (human)<br/>starts the identity jobs, not an Administrator"])
    pg[("PostgreSQL 18<br/>catalog_blueprint · catalog_relation_definition<br/>catalog_entity · catalog_entity_relation<br/>catalog_change_event · audit_event (015), append-only · catalog_tenant_sequence<br/>catalog_blueprint_permissions (014) · catalog_blueprint_layout · catalog_timer · catalog_saved_view · catalog_organization_appearance (047)<br/>catalog_scorecard (012) · catalog_scorecard_group (013)<br/>catalog_rule_result, _walk and _cursor (013)<br/>catalog_rule_deadline, _walk and _cursor, catalog_rule_exception (057)<br/>catalog_entity_calculation and catalog_calculation_cursor (011)<br/>integration · integration_run · integration_entity · integration_event (004)<br/>001: ephemeral test databases only<br/>046: Azure Database for PostgreSQL Flexible Server, private access only (declared in 046, deployed in 049)")]
    emailProvider(["Email relay (SMTP submission, TLS)<br/>vendor relay with EU processing, chosen in 049 (050)<br/>send-only credential per environment, sender domain only"])
    otelCollector["OpenTelemetry collector app tayzu-otel-collector (declared in 046, deployed in 049)<br/>contrib image pinned by digest, one replica, own identity<br/>environment-only OTLP ingress, redaction processors, persistent sending queue"]
    maintenanceWorkflow(["Maintenance workflow (045)<br/>GitHub Actions identity-maintenance<br/>.github/workflows/identity-maintenance.yml<br/>workflow_dispatch from master, environment with required reviewers"])

    operator -->|"CLI (pnpm tsx, backfill job)"| backfillJob
    operator -->|"CLI (pnpm tsx, reconcile job)"| reconcileJob
    backfillJob -->|"PostgreSQL wire protocol over TLS (roles tayzu_auth and tayzu_app)"| pg
    reconcileJob -->|"PostgreSQL wire protocol over TLS (roles tayzu_auth and tayzu_app)"| pg
    operator -->|"CLI (pnpm tsx, break-glass recover:admin-mfa)"| breakGlass
    breakGlass -->|"PostgreSQL wire protocol over TLS (role tayzu_auth): auth.verification and auth.two_factor writes"| pg
    breakGlass -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): notice mail"| emailProvider
    breakGlass -->|"OTLP/HTTP over HTTPS (traces, metrics, logs) from Cloud Shell, admitted by the collector's IP restriction:<br/>the CLI refuses to start without OTEL_EXPORTER_OTLP_ENDPOINT or with telemetry disabled"| otelCollector
    purgeJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_purge): deletes only tenants with a due deletion marker"| pg
    reversalJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_deletion_admin): tombstones a pending deletion marker"| pg
    maintenanceWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp job start tayzu-cancel-org-deletion"| reversalJob
    maintenanceWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp job start tayzu-backfill-user-blueprint"| backfillJob
    maintenanceWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp job start tayzu-reconcile-users"| reconcileJob
    purgeJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    reversalJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector

    monitor["Log Analytics workspace (declared in 046, deployed in 049)<br/>Azure Monitor, one per environment, local authentication off<br/>365 days interactive, 730 days for the security tables"]
    deployWorkflow(["Deployment workflow (046)<br/>GitHub Actions deploy.yml, inert until TAYZU_DEPLOY_ENABLED is set in 049<br/>plan, apply and release jobs, each in its own environment with the second human as reviewer"])
    backfillJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    reconcileJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    migrateJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    rateLimitPruneJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs), OTEL_EXPORTER_OTLP_ENDPOINT set by 046"| otelCollector
    orphanCheckJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs): the job refuses to start without<br/>OTEL_EXPORTER_OTLP_ENDPOINT or with telemetry disabled"| otelCollector
    orphanCheckJob -->|"HTTP to the managed identity endpoint (IDENTITY_ENDPOINT), which requests an Entra ID token for the Log Analytics query API over HTTPS"| entraId
    orphanCheckJob -->|"HTTPS (Log Analytics query API: two fixed KQL queries over AppTraces, Entra ID token)"| monitor
    migrateJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_migrator): applies the migrations"| pg
    rateLimitPruneJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_rate_limit_prune): deletes expired auth.rate_limit rows"| pg
    deployWorkflow -->|"HTTPS (Azure Resource Manager, OIDC): az containerapp job update and start tayzu-migrate, waits for its execution"| migrateJob

    classDef current fill:#e8f1fb,stroke:#1f5f99,stroke-width:2px,color:#0b2540
    classDef planned fill:#f6f6f6,stroke:#777777,stroke-width:1.5px,stroke-dasharray:6 4,color:#333333
    classDef actor fill:#fff4e0,stroke:#b36b00,stroke-width:2px,color:#3d2400
    classDef externalSys fill:#ffffff,stroke:#555555,stroke-width:1px,color:#222222
    classDef declared fill:#edf7ee,stroke:#2e7d32,stroke-width:2px,color:#0b2e12
    class backfillJob,cerbosBackfill,reconcileJob,cerbosReconcile,pg,breakGlass,purgeJob,reversalJob,purgeWarningJob,migrateJob,rateLimitPruneJob,orphanCheckJob current
    class operator,maintenanceWorkflow,deployWorkflow,entraId actor
    class emailProvider externalSys
    class otelCollector,monitor declared
    style zone fill:#f3f8fd,stroke:#1f5f99,stroke-width:2px
    entraId(["Microsoft Entra ID<br/>issues the workload tokens of the managed identities<br/>and the operator's az login tokens"])
    purgeWarningJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_purge_warning): claims the markers due in 24 to 48 hours"| pg
    purgeWarningJob -->|"PostgreSQL wire protocol over TLS (sslmode=verify-full, role tayzu_auth): reads the administrators, holds the notice buckets"| pg
    purgeWarningJob -->|"SMTP submission over TLS (port 587 with STARTTLS required or 465, TLS 1.2 or newer, SMTP AUTH with the relay credential): the pre-purge warning to the administrators"| emailProvider
    purgeWarningJob -->|"OTLP/HTTP over HTTPS (traces, metrics, logs): the job refuses to start without<br/>OTEL_EXPORTER_OTLP_ENDPOINT or with telemetry disabled"| otelCollector
```

## Legend

| Element                    | Meaning                                                                                                                             |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Box with a solid border    | Current component: it exists in the repository.                                                                                     |
| Box with a dashed border   | Planned component. The number in parentheses is the OpenSpec change that introduces it.                                             |
| Box with a green border    | Declared Azure component (046): defined as code in `infra/` (or bootstrapped by hand, as its label says), not deployed until `049`. |
| Rounded (stadium) node     | Actor: a human or a system that initiates interactions with Tayzu.                                                                  |
| Cylinder                   | Data store.                                                                                                                         |
| Thin plain box             | External supporting system, outside Tayzu's responsibility.                                                                         |
| `Tayzu (product boundary)` | Trust boundary. Everything inside is under Tayzu's responsibility. Every arrow that enters it from an actor is an attack surface.   |
| Solid arrow                | Interaction whose code exists in the repository.                                                                                    |
| Dashed arrow               | Planned interaction. The protocol shown is the intended default; the introducing change confirms it and updates this diagram.       |
| Arrow direction            | From initiator to target. The response is implied.                                                                                  |

## Components

| Component                                                                                                                                                                                                                                                                                  | Status                          | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tayzu/catalog (library)`                                                                                                                                                                                                                                                                 | Current (001)                   | Domain, persistence, the operation pipeline and the oRPC router. Invoked in-process only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `@tayzu/db`                                                                                                                                                                                                                                                                                | Current (001)                   | Pool (TLS required outside the test harness), `withTenantTransaction`, migrations.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `@tayzu/observability`                                                                                                                                                                                                                                                                     | Current (001)                   | OTel test harness. The catalog depends on the OTel API only; host apps wire the SDK and exporter.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `PostgreSQL 18`                                                                                                                                                                                                                                                                            | Current (001)                   | The catalog tables: the six of 001, the three of 047 (page layouts, saved views and the appearance of the organization), the scorecards of 012, and the groups and results of 013, and the deadlines and exceptions of 057, and the permissions of the blueprints of 014. `catalog_change_event` and `audit_event` are protected by an append-only trigger. In 001 it runs only as ephemeral test databases (CI `postgres:18` service container, local sandbox cluster), both bound to localhost.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GitHub Actions CI`                                                                                                                                                                                                                                                                        | Current (001)                   | Pipeline-as-Code in `.github/workflows/ci.yml`, with `permissions: contents: read` and actions pinned by SHA. Since 003, the `lint-typecheck` job also builds the web app, runs its bundle check and scans `apps/web/dist` with gitleaks in `dir` mode. It is Tayzu's component, but GitHub-hosted runners execute it outside the product boundary, so it is drawn as the CI actor.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `Fastify + oRPC API server` (`apps/api`)                                                                                                                                                                                                                                                   | Current (002)                   | The first listener. `createApp` mounts Better Auth behind a deny-by-default route allowlist and the catalog `OpenAPIHandler`, and adds CORS, helmet, CSRF, a body limit, rate limits and the back-channel logout route. `main.ts` is the process entry point; nothing runs it outside tests and the DAST job until 049.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `Web app SPA` (`apps/web`) and `Web app routes`                                                                                                                                                                                                                                            | Current (003)                   | A React SPA built by Vite. `apps/api` serves it on its own origin only when `WEB_DIST_DIR` is set: the hashed files under `/assets/*` (`immutable`), the root build files (`no-cache`) and `index.html` for `/` and every app page (`no-store`, strict CSP with a per-response style nonce). The SPA calls `/v1` and `/api/auth` on the same origin with the session cookie and, on mutations, the CSRF header. It reads its own session state from the `Session state route` (`GET /v1/me`), which takes the session cookie only (never a bearer token), answers every rejection with the uniform `401` and uses the per-principal rate limit. ADR-0025 and ADR-0026. With `EMBED_HOSTS` (060), an entity can show in a frame a page of a site that the installation names, which the browser asks for with no `Referer`: ADR-0050.                                                                                               |
| `Better Auth` (`@tayzu/auth`)                                                                                                                                                                                                                                                              | Current (002)                   | In-process library on its own `auth` schema and pool (role `tayzu_auth`). Local email and password, MFA, sessions, machine credentials and Visma Connect through `genericOAuth`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Cerbos PDP` (`policies/`)                                                                                                                                                                                                                                                                 | Current (002)                   | The only authorization engine. Sidecar in the same Container Apps revision, reached over gRPC, with TLS unless the address is `localhost`, `127.0.0.1` or `[::1]` (the sidecar case), and with no external arrow. Policies are baked into the deploy artifact.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `Visma Connect`                                                                                                                                                                                                                                                                            | Current (002), external         | Tayzu's primary human identity provider. Outside the boundary. Two interaction kinds: the sign-in and callback round trip that `apps/api` initiates, and an inbound-only back-channel logout POST that Visma Connect initiates. Since 003, the web app SPA starts the sign-in and the step-up re-authorization as browser redirects, and the callbacks come back to `/api/auth/callback/visma-connect` (`form_post`) and to the step-up callback, which answers `303 See Other` to `/step-up/complete`.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `Identity lifecycle surfaces and jobs`                                                                                                                                                                                                                                                     | Current (043)                   | Invitation, accept, user, service-account and credential routes in `apps/api` (mounted only when `MOUNT_IDENTITY_ROUTES=true`, off by default); invitation email through the email relay over SMTP submission with TLS (050; Azure Communication Services until 050); Pwned Passwords range query made by Better Auth (the `haveIBeenPwned` plugin and the `createUser` of the accept path); backfill and reconcile jobs started by the platform operator, each with its own loopback Cerbos sidecar (gRPC, no TLS) and the roles `tayzu_auth` and `tayzu_app`.                                                                                                                                                                                                                                                                                                                                                                    |
| `Password reset and account recovery`                                                                                                                                                                                                                                                      | Current (044)                   | The two public reset routes in `apps/api` (mounted only when `MOUNT_IDENTITY_ROUTES=true`, off by default); reset and notice mail through the email relay over SMTP submission with TLS (050; Azure Communication Services until 050), delivered to the end user's mail client; Pwned Passwords range query from the confirm route; the break-glass CLI `recover:admin-mfa`, started by the platform operator, which connects as `tayzu_auth`, sends a notice mail and refuses to start without an OTLP endpoint (`OTEL_EXPORTER_OTLP_ENDPOINT`) or with telemetry disabled.                                                                                                                                                                                                                                                                                                                                                       |
| `Organization deletion and data retention`                                                                                                                                                                                                                                                 | Current (045)                   | The `DELETE /v1/organization` route in `apps/api` (mounted only when `MOUNT_IDENTITY_ROUTES=true`, off by default) and its notice mail; the purge job (`apps/api/scripts/purge-job.ts`), a scheduled Container Apps Job with its own identity and secret, whose one database connection is `tayzu_purge`; the reversal job (`apps/api/scripts/cancel-org-deletion.ts`, Container Apps Job `tayzu-cancel-org-deletion`), whose one database connection is `tayzu_deletion_admin`; and the GitHub Actions maintenance workflow `identity-maintenance` (`.github/workflows/identity-maintenance.yml`), the only way the reversal starts: a `workflow_dispatch` from `master`, approved by a required reviewer of its environment, that starts the named Container Apps Job through OIDC on Azure Resource Manager (it also starts the 043 backfill and reconcile jobs). Both jobs export telemetry over OTLP when an endpoint is set. |
| `GitHub Actions DAST job` (`dast-zap`)                                                                                                                                                                                                                                                     | Current (002)                   | `.github/workflows/ci.yml` and `scripts/ci/dast.sh`. Per run: a throwaway PostgreSQL 18 behind verified TLS (a per-run CA), migrations as the owner, `apps/api` as the runtime roles `tayzu_app` and `tayzu_auth`. Since 003, `apps/api` also serves the web build (`WEB_DIST_DIR`). Then an authenticated ZAP baseline scan with one seeded session, which also spiders the served web app (`/`, the app pages and `/assets/*`), and a ZAP API scan of the catalog OpenAPI document in safe mode (passive). Any alert fails the job.                                                                                                                                                                                                                                                                                                                                                                                              |
| `GitHub Actions E2E job` (`e2e`)                                                                                                                                                                                                                                                           | Current (003)                   | `.github/workflows/ci.yml` and `scripts/ci/e2e.sh`, a throwaway stack per run: the pinned Cerbos image pulled from ghcr.io by digest, Chromium downloaded from the `Playwright CDN` for the pinned `@playwright/test`, PostgreSQL 18 behind verified TLS (a per-run CA, `sslmode=verify-full`), migrations as the owner, `apps/api` serving the web build and the seed as `tayzu_app` and `tayzu_auth`, a test-only TLS proxy and the OIDC stub of `@tayzu/auth` in place of Visma Connect. Then the Playwright suite of `apps/web` on Chromium. Every secret is random per run and never printed.                                                                                                                                                                                                                                                                                                                                 |
| `Azure Key Vault`                                                                                                                                                                                                                                                                          | Declared (046), external        | Secret store outside the boundary, private endpoint only, RBAC. The operator sets the secret values through Cloud Shell under PIM in `049`; the running containers read them through versionless Container Apps secret references, each workload's identity scoped to its own secrets. The application reads environment variables only and uses no Key Vault SDK.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `Integrations worker`, `Integration routes`, `GitHub webhook`                                                                                                                                                                                                                              | Current (004), deployed in 049  | `@tayzu/integrations`. The routes and the webhook are in `apps/api`. The worker is `apps/api/src/integrations-worker.ts`, the container app `tayzu-integrations-worker` of `infra/workloads.json`: the same image, no ingress, one replica, its own identity and Cerbos sidecar. It takes work as `tayzu_integrations` and writes as `tayzu_app`. The queue is in PostgreSQL ([ADR-0038](../adr/0038-integration-queue-in-postgresql.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GitHub`                                                                                                                                                                                                                                                                                   | Current (004), external         | The source, through one read-only GitHub App of Tayzu for each environment ([ADR-0036](../adr/0036-one-github-app-and-proof-of-ownership.md)). The API proves in it who connects, the worker reads it, and it sends the live events. It is not the `GitHub repository` of the delivery zone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `Workflows worker`, `Workflow routes`, `Workflow report route`                                                                                                                                                                                                                             | Current (006), deployed in 049  | `@tayzu/workflows`. The routes are in `apps/api`. The worker is `apps/api/src/workflows-worker.ts`, the container app `tayzu-workflows-worker` of `infra/workloads.json`: the same image, no ingress, one replica, its own identity and Cerbos sidecar. It takes work as `tayzu_workflows` and does it as `tayzu_app`. The queue is in PostgreSQL ([ADR-0039](../adr/0039-workflow-engine-in-postgresql.md)), and only it opens the secrets ([ADR-0040](../adr/0040-secrets-that-only-the-worker-opens.md)).                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `Systems of a customer`                                                                                                                                                                                                                                                                    | Current (006), external         | Where a workflow sends its webhooks, chosen by an administrator of the customer: [ADR-0041](../adr/0041-requests-to-addresses-of-a-tenant.md). They can report how the job ended.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `More integration adapters`                                                                                                                                                                                                                                                                | Planned (021/022)               | Other sources, in the framework of 004: an adapter is a folder of `@tayzu/integrations` that runs in the integrations worker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `MCP server`                                                                                                                                                                                                                                                                               | Planned (013)                   | Exposes the same oRPC procedures as MCP tools, through the same authentication and Cerbos path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `Azure Container Apps environment`, `Azure Container Registry`, `Log Analytics workspace`, `Application Insights`, `Front Door Premium endpoint`, `OpenTelemetry collector app`, `Azure DNS`, `Private DNS zones`, `Action group`, `Defender for Cloud`, `Cloud Shell with VNET isolation` | Declared (046), deployed in 049 | Hosting (internal environment, reached only through Front Door over Private Link), image registry, the telemetry path (every workload exports OTLP to the collector app, which exports to Application Insights in the workspace), alerting to the owner and the Visma GSOC channel, and the operator path. Design D3 to D11, D16 and D17 of `046`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `Migration job`, `Rate-limit prune job`, `Orphan-marker check job`                                                                                                                                                                                                                         | Current (046), deployed in 049  | Container Apps Jobs of `infra/workloads.json`: `tayzu-migrate` (`tayzu_migrator`, started only by the deployment workflow), `tayzu-rate-limit-prune` (`tayzu_rate_limit_prune`, daily) and `tayzu-orphan-marker-check` (no database access; queries `AppTraces` through the Log Analytics query API with its managed identity, daily).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `Deployment workflow`, `State storage account`, `Bootstrap Key Vault`                                                                                                                                                                                                                      | Current (046), inert until 049  | `.github/workflows/deploy.yml`: plan, apply and release jobs, each with its own federated identity and GitHub environment reviewed by the second human. The state account and the bootstrap vault (the state encryption key) are created by hand in the `049` bootstrap, outside the OpenTofu root.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## Actors

| Actor                        | Catalog actor type | How it reaches Tayzu                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| End user                     | `user`             | Current (002): browser to the `/v1 catalog API` and the Better Auth allowlisted routes with a session cookie, signing in locally or through `Visma Connect`. Current (044, routes mounted only with `MOUNT_IDENTITY_ROUTES=true`): the two public password-reset routes, without a session; the reset and notice mail reaches the user's mail client through the email provider. Current (003): the web app SPA in the browser, loaded from the `Web app routes` and calling `/v1` and `/api/auth` on the same origin. |
| AI agent                     | `agent`            | Current (002): the `/v1 catalog API` with a machine access token, obtained at `POST /v1/auth/token`. Planned: the `MCP endpoint` (013). Tayzu's own agents (014) run inside the boundary and take the same path.                                                                                                                                                                                                                                                                                                       |
| Integration                  | `integration`      | Current (002): the same machine-token path as an agent. Current (004): an integration of the tenant, which the integrations worker runs inside the boundary. It has no credential for the API. Planned: other sources at the `Integration webhook endpoints` (021/022).                                                                                                                                                                                                                                                |
| GitHub                       | none               | Current (004): it sends events to the `GitHub webhook`, with a signature and no session.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| System of a customer         | none               | Current (006): it receives the webhooks of a workflow, and reports to the `Workflow report route` with a token for one node and no session.                                                                                                                                                                                                                                                                                                                                                                            |
| Visma Connect                | none               | External identity provider. Sign-in callback and userinfo round trip with `apps/api`, the step-up re-authorization callback, plus an unauthenticated inbound back-channel logout POST validated by signature, issuer, audience and replay (002).                                                                                                                                                                                                                                                                       |
| System                       | `system`           | Internal only: Tayzu's own automation (reserved `_` blueprints, schedules, the workflow engine). It is never mapped from an external credential (follow-up T3).                                                                                                                                                                                                                                                                                                                                                        |
| Administrator                | `user`             | Current (043, routes mounted only with `MOUNT_IDENTITY_ROUTES=true`, off by default): a human with the organization administrator role, through a browser session with step-up, on the invitation, user lifecycle and credential routes. Distinct from the Platform operator.                                                                                                                                                                                                                                          |
| Platform operator            | none               | Current (043): a human outside the product API who starts the backfill and reconcile jobs from a CLI and, since 044, the break-glass CLI `recover:admin-mfa`. Since 045, reverses a pending organization deletion only by dispatching the `identity-maintenance` GitHub Actions workflow (`workflow_dispatch`, approved by a second human as required reviewer), which starts the reversal job; the purge job runs on a schedule, not by hand. Not an Administrator and holds no session on `apps/api`.                |
| Developer                    | none               | Pushes code and reviews pull requests on GitHub, and runs the tests in-process locally. Nothing is applied from a laptop or an agent session (ADR-0027).                                                                                                                                                                                                                                                                                                                                                               |
| CI                           | none               | Runs tests and migrations against ephemeral databases on the runner, and, since 003, the e2e job (`e2e`) against a throwaway stack, which downloads Chromium from the Playwright CDN. It never reaches Azure: since 046, the deployment workflow `deploy.yml` pushes the images and deploys.                                                                                                                                                                                                                           |
| Second human                 | none               | Since 046: the required reviewer, with "prevent self-review", of the `plan-*`, `deploy-*`, `release-*` and `identity-maintenance` environments; named before `049`.                                                                                                                                                                                                                                                                                                                                                    |
| Owner and Visma GSOC channel | none               | Since 046: the two recipients of the action group's alert email.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## Attack surfaces

Names match the diagram exactly. The per-route SEC02 documentation for
everything 002 ships is in
[`docs/security/attack-surfaces.md`](../security/attack-surfaces.md); planned
surfaces are documented when the change that introduces them lands.

### Current (002)

Every surface below is served by `apps/api`. The per-route detail (actor
category, authentication, authorization) is in
[`docs/security/attack-surfaces.md`](../security/attack-surfaces.md).

| Attack surface                       | Actors                                 | Authentication and authorization                                                                                                                                                                                                                                                                                                             |
| ------------------------------------ | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/v1 catalog API`                    | End user, AI agent, Integration        | Session cookie or machine access token through `resolveContext`, then Cerbos deny-by-default and RLS. CORS allowlist, CSRF header on mutating routes, rate limit.                                                                                                                                                                            |
| `GET /healthz`                       | Anyone (unauthenticated)               | None, by design. Liveness only: `200 {"status":"ok"}`, no dependency check, no detail.                                                                                                                                                                                                                                                       |
| `Better Auth allowlisted routes`     | End user (mostly unauthenticated)      | Deny-by-default allowlist, everything else `404`. Better Auth's own checks, plus pre-authentication brute-force limits on sign-in and two-factor verification. `GET /api/auth/jwks` is public by design (public keys only).                                                                                                                  |
| `POST /v1/auth/token`                | AI agent, Integration                  | Client id and secret; an address bucket and an address-plus-client-id bucket in the shared `auth.rate_limit` store (048 D7); `AUTH_INVALID_CREDENTIALS` on any failure.                                                                                                                                                                      |
| `Visma Connect sign-in and callback` | End user, Visma Connect                | Authorization code with PKCE, `state` and `nonce`, verified ID token, `sub`-keyed account link. Every failure is one `401 AUTH_SSO_REJECTED`. Link needs step-up with MFA.                                                                                                                                                                   |
| `SSO step-up callback`               | Visma Connect, through the browser     | Single-use `state` (10 minutes) bound to the session that started the re-authorization, no cookie. Exchanges the `code` and stores the ID token for the step-up guard. Bare `200` or `400`.                                                                                                                                                  |
| `Back-channel logout endpoint`       | Visma Connect (unauthenticated)        | No caller identity by design. Validated by signature, `typ`, issuer, audience, `iat` and `exp`, `events`, no `nonce` and `jti` replay. Per-IP rate limit, uniform `200`.                                                                                                                                                                     |
| `CSP violation reports` (048)        | Browsers (unauthenticated)             | None, by design: reads no cookie or session and always answers `204`. Only the effective directive is read and counted (`tayzu.web.csp_violations`); the body is bounded (8 KiB, two media types) and screened, and a per-address budget drops a flood silently (048 D9).                                                                    |
| `Web app routes` (003)               | End user (unauthenticated)             | None, by design: static, public by nature, no data. Mounted only when `WEB_DIST_DIR` is set. `/assets/*` is one route per build file (no client path reaches the file system); the SPA fallback answers `index.html` and has its own per-IP rate limit. Strict CSP. Every data request the app then makes goes through `/v1` or `/api/auth`. |
| `Session state route` (003)          | End user (browser session)             | Session cookie only: a bearer token is no session, and every rejection is the `/v1/*` catch-all's uniform `401`. No Cerbos check: it returns the caller's own session state, read from the session, never from the path, query or body. Per-principal rate limit.                                                                            |
| `Integration routes` (004)           | Administrator (browser session)        | As the `/v1 catalog API`, then Cerbos on the kind `integration`, for administrators only. Connecting, changing a mapping and disconnecting need a fresh step-up.                                                                                                                                                                             |
| `GitHub webhook` (004)               | GitHub (no session)                    | The HMAC-SHA256 signature over the raw body, checked in constant time before the body is parsed. Budgets for each address and installation. `404` without the GitHub App. It stores ids, never the body.                                                                                                                                     |
| `Workflow routes` (006)              | End user, Administrator, AI agent      | As the `/v1 catalog API`, then Cerbos on the kinds `workflow`, `workflow_run`, `workflow_input` and `workflow_secret`. Only a person that a step names answers it, and never who caused the run (055). Only administrators write a workflow or a secret, with a fresh step-up. A member launches what its permissions allow.                 |
| `Workflow report route` (006)        | System of a customer (no session)      | A token for one node of one run, signed with HMAC-SHA256 and checked in constant time before the body is parsed. The tenant comes from the token. Budget for each address, 256 KiB, one report.                                                                                                                                              |
| `Public reset request route` (044)   | End user (unauthenticated)             | None, by design. Mounted only when `MOUNT_IDENTITY_ROUTES=true`. CSRF header and `Origin` allowlist, recipient, IP and global caps, one uniform `200` with a minimum response time.                                                                                                                                                          |
| `Public reset confirm route` (044)   | End user (unauthenticated)             | The reset token in the body is the credential, plus the second factor when the user has one. Mounted only when `MOUNT_IDENTITY_ROUTES=true`. CSRF header and `Origin` allowlist, one uniform `404` for every token or account refusal.                                                                                                       |
| `Azure Key Vault` (deploy time)      | Platform operator, through Cloud Shell | Private endpoint only. The operator sets the values under PIM; the workloads read them through secret references with their managed identities, declared in 046. Not reachable by any end user.                                                                                                                                              |

The `Cerbos PDP` sidecar is deliberately not an attack surface: nothing
outside the trust boundary talks to it, and it shares a network namespace with
`apps/api` and nothing else. The gRPC link uses TLS unless `CERBOS_ADDRESS` is
`localhost`, `127.0.0.1` or `[::1]`.

For catalog operations, `R.attr.tenantId` is the host-resolved `ctx.tenantId`,
so the `same_tenant` derived role and the cross-tenant deny add no second
tenant check there: Postgres RLS and the repository `tenant_id` filters are the
real barriers. Only `identity.*` passes the target's real tenant (ADR-0015).

The rest of the platform is still planned. The pipeline is
guarded as a supply-chain control (SEC07, SEC13): `permissions:
contents: read`, actions pinned by SHA, `pnpm audit` and gitleaks, plus,
since 003, the web build, its bundle check and a gitleaks `dir` scan of
`apps/web/dist`. The DAST job
(`dast-zap`, tasks 15.1 and 24.9, `scripts/ci/dast.sh`) runs `apps/api` as the
runtime roles against a throwaway PostgreSQL reached over verified TLS (a
per-run CA), with the web build served since 003. It runs an authenticated OWASP
ZAP baseline scan with one seeded session, which also covers the served web app
(`/`, the app pages and `/assets/*`), and a ZAP API scan of every catalog OpenAPI operation in safe mode
(passive). Both fail the job on any alert. The e2e job (`e2e`, 003,
`scripts/ci/e2e.sh`) runs the Playwright suite of `apps/web` on Chromium
against a throwaway stack of its own: PostgreSQL 18 over verified TLS,
`apps/api` serving the web build, a test-only TLS proxy and an OIDC stub.

### Planned

| Attack surface                  | Introduced by         | Actors                                 | Authentication and authorization                                                                                                                                                                   |
| ------------------------------- | --------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Integration webhook endpoints` | 021/022               | Integration                            | Of the sources after GitHub, specified in 021/022.                                                                                                                                                 |
| `MCP endpoint`                  | 013                   | AI agent                               | The same Better Auth and Cerbos path as the `/v1 catalog API`, specified in 013.                                                                                                                   |
| `Front Door Premium endpoint`   | 046 (deployed in 049) | End user, AI agent, Integration        | The only public application endpoint: HTTPS only, default domain off, WAF in prevention mode with per-address rate limits, fixed origin host header over Private Link to the internal environment. |
| `Azure platform services`       | 046 (deployed in 049) | Platform operator, deployment workflow | Entra ID and Azure RBAC (SEC13, SEC14): the operator through Cloud Shell under PIM, the workflow through OIDC federated identities.                                                                |

## Keeping this diagram current

- Every change that adds or removes a component, an actor or a network
  interaction updates this file in the same pull request. When a planned
  component ships, its node and arrows become solid.
- Check that the diagram still renders. For Markdown input, mermaid-cli writes
  one file per chart, here `/tmp/d-1.svg`:

  ```sh
  npx -y @mermaid-js/mermaid-cli -i docs/architecture/system-diagram.md -o /tmp/d.svg
  ```

- The SSA (SEC01) asks for a png. Render it with `-o docs/architecture/system-diagram.png`
  (the full diagram with `-s 4`, so that it keeps its 3136-pixel width)
  and commit the result. mermaid-cli writes one file per Mermaid block of a
  Markdown input, numbered in document order: `system-diagram-1.png` is the full
  diagram, so rename it to `system-diagram.png`. The next blocks are the trust
  zones, in the order of the "Diagrams per trust zone" section (product-actors,
  delivery, api-app, core, azure, external, identity-jobs): rename
  `system-diagram-2.png` to `system-diagram-product-actors.png`, and so on.
  Render the zones with `--size 2400` so that the text stays readable at normal
  zoom. Every block that is added or removed shifts the numbers, so check each name.
- The full diagram must stay the first Mermaid block of this file:
  `apps/api/src/system-diagram.test.ts` reads the first one.
- In the cloud sandbox, Puppeteer cannot download Chrome. Pass
  `-p puppeteer.json`, with a config file that sets `executablePath` to the
  preinstalled Chromium under `/opt/pw-browsers` and `args` to
  `["--no-sandbox"]`.
