# Design: 046-azure-deployment-and-first-release

## Context

- **Why and what**: see `proposal.md`. Roadmap decision D15 (`openspec/project.md:520-530`,
  commit `153aed1`) gives this change everything that can be built and verified without an Azure
  subscription; the first `apply`, the rehearsal, the mount switch and the first release belong to
  `049-sandbox-rehearsal-and-first-release` (`openspec/project.md:417`). Execution order
  `002 -> 043 -> 044 -> 045 -> 003 -> 048 -> 046 -> 049` (`openspec/project.md:422-425`). Row:
  `openspec/project.md:414`. D14 (`openspec/project.md:505-519`) fixed OpenTofu, GitHub Actions
  with OIDC and a human approval per `apply`, and the 12 + 24 month retention.
- **Fixed rules that shape the approach.** §7 (`openspec/project.md:110-118`): one Container Apps
  environment with VNET integration, the web+API app with `minReplicas: 1`, ACA Jobs for periodic
  work, Key Vault through native ACA references, OTel to Azure Monitor, "GitHub Actions → build →
  push a ACR → deploy a ACA" (also `:56`). §9.5 (`:144`): infrastructure versioned, nothing
  configured by hand; the repository and GitHub environment settings stay human steps, because the
  agent "no puede cambiar settings del repo" (`:345`). ADR-0027
  (`docs/adr/0027-opentofu-for-azure-infrastructure.md:26-41`): `azurerm` (`azapi` only for gaps),
  exact pins under the 14-day rule, a committed lock file, an Entra-only `azurerm` backend with
  state encryption whose key provider this design decides, OIDC only, "nothing is applied from a
  laptop or from an agent session", and format/validate/lint/policy scan in CI; `:44-46` asks this
  change to record the state controls in `docs/security/secrets.md`. ADR-0024
  (`docs/adr/0024-postgresql-tracks-latest-azure-ga-major.md:28-41, 70-72`): major 18 and a
  major-upgrade runbook.
- **Repository state** (`master` at `153aed1`):
  - No `infra/`, no `*.tf`, no application `Dockerfile` or `.dockerignore` (`git ls-files`);
    `scripts/ci/Dockerfile.images:1-5` is never built and only carries digests for Dependabot and
    `dast.sh`. `tofu`, `az`, `tflint` and `checkov` are not installed in the agent sandbox; Docker is.
  - The runtime is TypeScript run by `tsx`: `apps/api/package.json:12` (`start`) and `:17-23` (the
    jobs), while `tsx` is only a root devDependency (`package.json:39`). `pnpm-workspace.yaml`
    keeps `esbuild`'s install script blocked (`allowBuilds: esbuild: false`).
  - CI (`.github/workflows/ci.yml`) has jobs `lint-typecheck` (`:15`), `policy-compile` (`:37`),
    `test` (`:47`), `contract-check` (`:96`), `otel-smoke-check` (`:106`), `dependency-audit`
    (`:154`), `gitleaks` (`:170`), `semgrep` (`:182`), `sbom` (`:192`) and `dast-zap` (`:210`), and no
    image build, Azure login or deployment; `pnpm ci:local` mirrors it (`scripts/ci/local.sh:63-80`).
  - The only Azure-facing workflow is `.github/workflows/identity-maintenance.yml` (OIDC,
    environment `identity-maintenance`, `az containerapp job start` of
    `tayzu-cancel-org-deletion`, `tayzu-backfill-user-blueprint`, `tayzu-reconcile-users`), guarded by
    the text test `apps/api/src/identity-maintenance-workflow.test.ts`, which parses the workflow
    with a minimal reader because no YAML parser is a dependency (`:14-21`). `.github/CODEOWNERS:1-5`
    covers workflows, actions, itself and `apps/api/scripts/**` with one owner.
  - Telemetry leaves the API over OTLP/HTTP (`apps/api/package.json:33-35`); the exporter wrapper
    strips `url.query` (`apps/api/src/telemetry.ts:105-117`) but nothing strips `client.address`;
    an OTLP endpoint is required outside test (`telemetry.ts:24-29, 157-162`).
  - `auth.rate_limit` (`packages/db/migrations/0004_rate_limit_table.sql`: `id`, `key`, `count`,
    `last_request`, unique `key`) is written by `tayzu_auth`
    (`0005_rate_limit_table_grants.sql:10`, which also grants `DELETE`), and nothing prunes it
    (`044` design `:1126-1129`, ticket `:1476`; `048` Q41, `048:858-860, 957`). Rate-limit windows
    are positive integers with no upper bound (`apps/api/src/config.ts:187-197`); the longest
    default is 86 400 s (`config.ts:142, 150-152`).
  - The DAST scan imports only `openapi/catalog.openapi.json` (`scripts/ci/dast.sh:48, 253, 322`)
    with one exclusion, `DELETE /v1/organization` (`scripts/ci/dast-exclusions.json`), and runs with
    the mount switch on (`dast.sh:192`); the identity document has 13 paths
    (`openapi/identity.openapi.json:8-141`).
  - The TDD path guard counts only `*.test.ts`, `*.int.test.ts`, `__fixtures__/` and the e2e specs
    as tests (`.claude/hooks/tdd-path-guard.sh:12-15`), so every IaC test of this change is a Vitest
    file or a fixture, and the guard is unchanged (Q22).
- **Gate inventory.** The 81 gates of the 2026-11-27 inventory, re-read on 2026-11-30 after `048`
  closed the code of 14 of them (`048:871-872`). Ids below (A1 to K4) are the inventory's. Two
  corrections: the Cerbos sidecar belongs only to the backfill and reconcile jobs (`043:3679-3683`,
  `docs/security/secrets.md:263-267`), not to purge, reversal or warning (`secrets.md:374, 426`);
  G4 is no longer a conflict (D14). Code still missing at the start of this change: I2 (DAST of the
  identity document) and the prune of `auth.rate_limit`.
- **Terminology.** "Sandbox" here always means the **Azure sandbox environment**. The Claude Code
  cloud sandbox where agents run is called the "agent sandbox".
- **References** (`openspec/project.md` §22). No row of the relevance matrix names `046` or `049`
  (`docs/references/platform-engineering/README.md:53-72`), as `048` also noted (`048:94-95`).
  The rows read instead are `010-observability-dogfood` (`README.md:66`) and `project-wide`
  (`README.md:71`). Decisions that rely on a report say so and say whether it is the report's
  statement or an inference.

## Goals / Non-Goals

**Goals:**

- Every resource, setting, identity, role, job, alert and retention value of both environments is
  code that CI checks on every change, so that `049` runs `apply` and rehearses, and writes no IaC.
- Every invariant that can be checked without Azure is a red-green test: workflow text tests,
  Vitest tests over the JSON manifests (against the telemetry contracts, the scripts' declared
  variables and the secrets inventory), Vitest tests that run Checkov with the platform's own
  policies over `infra/`, the image smoke test and the collector test.
- Every Azure-only verification is a step of the rehearsal runbook with the evidence to record
  ("Gates handed to `049`").

**Non-Goals:**

- Any `apply`, any Azure login from CI or from an agent session, the rehearsal, the mount switch and
  the release (`049`, D15).
- Redis and BullMQ workers (`004`); SLOs, error budgets and dashboards, including the deny-rate
  view of `tayzu.authz.decisions` (`016`, Q16); the FQDN egress allowlist and #47 (tickets);
  wrapping the break-glass CLIs in jobs (closed by `045` Q155).
- Image signing and an OS-level image CVE scan (tickets; Q10 asked for an SBOM and the existing
  audit).
- Any Cerbos policy change.

## Decisions

### D1. One OpenTofu root, two environments, data in JSON (Q2, Q3; Q21, Q23)

- Layout: `infra/` holds the root (`versions.tf`, `backend.tf`, `encryption.tf`, `main.tf`,
  `variables.tf`, `outputs.tf`), modules under `infra/modules/` (`network`, `edge`, `containers`,
  `database`, `vault`, `identities`, `email`, `monitoring`, `alerts`, `budget`), the platform's own
  Checkov policies under `infra/__fixtures__/checkov/` (D2), and three kinds of data the HCL reads with
  `jsondecode(file(...))`: `infra/environments/<env>.tfvars.json` (one per environment),
  `infra/workloads.json` (every app and job: command, plain variables, Key Vault secret names,
  schedule, sidecar, replica bounds) and `infra/alerts/alerts.json` with one `.kql` file per alert.
- Why JSON for the data (Q23): Vitest tests read it natively, with no HCL parser and no new
  dependency, and compare it with TypeScript sources of truth (the scripts' declared variables,
  the telemetry contracts, the secrets inventory). The HCL holds only resources.
- Environment differences are variables only: region, HA, replica ceilings, WAF thresholds, the
  Defender toggle (D16). Values that must not be committed (the public host name, the notification
  addresses, the budget amounts, the Visma Connect client id) are required variables with no
  default, supplied in `049` as GitHub environment variables (`TF_VAR_*`).
- Region (Q3): one EU region for every resource; task 1.2 records which of West Europe and Sweden
  Central offers PostgreSQL 18 GA and the other services, and asks in chat if both do.
- _Alternatives_: one root per environment (duplication drift, rejected by Q2); HCL `.tfvars`
  (needs a parser in tests); OpenTofu workspaces (state per workspace, but hides the environment
  from file-level review).

### D2. State, encryption and static checks (ADR-0027 points 1, 2, 4; Q22, Q24, Q30)

- **Backend.** `azurerm` with `use_azuread_auth = true`, partial configuration supplied by the
  workflow (storage account, container, key per environment). The storage account is part of the
  bootstrap the human creates once (Q1), so it is not in this root; `docs/security/secrets.md`
  records its required controls: shared-key access disabled, Entra-only, blob versioning and soft
  delete, TLS 1.2, the plan identity with read and lease (lock) rights and the apply identity with
  write rights on the state container only.
- **State encryption** (Q30, orchestrator choice): an `encryption` block enforcing encryption for
  state and plan files with no fallback to plaintext. Key provider preference: a native Azure Key
  Vault key provider if the pinned OpenTofu release has one; otherwise the `external` key provider
  running a checked-in script that reads a key from the bootstrap key vault through the OIDC login;
  otherwise `pbkdf2` with a passphrase kept in the bootstrap key vault and read the same way. Never
  a GitHub secret. Task 1.2 records which providers the pinned release offers.
- **CI checks** (`scripts/ci/infra-check.sh`, a new `infra` job in `ci.yml` and a step in
  `scripts/ci/local.sh`): `tofu fmt -check -recursive`, `tofu init -backend=false` and
  `tofu validate`, TFLint with the `azurerm` ruleset (Q24), and Checkov over `infra/` with its
  built-in checks and the platform's own policies, run once per environment variables file, with
  committed skips, each with a reason. Tools are run from images pinned by digest or binaries
  verified by SHA-256, the way `scripts/ci/gitleaks.sh` does, never through third-party wrapper
  actions; their pins live in `scripts/ci/Dockerfile.images` where Dependabot can read them.
- **Static invariant tests** (Q22): two Vitest layers,
  both inside what the TDD guard already counts as tests (`.claude/hooks/tdd-path-guard.sh:12-15`):
  - **Manifest tests** over the JSON files of D1 (`apps/api/src/infra-environments.test.ts`,
    `infra-workloads.test.ts`, `infra-alerts.test.ts`, `infra-secrets.test.ts`), which compare them
    with the TypeScript sources of truth.
  - **Checkov policy tests**: one Vitest file per invariant family (for example
    `apps/api/src/infra-network.test.ts`) runs the pinned Checkov over `infra/` with
    `--external-checks-dir infra/__fixtures__/checkov` and each environment's `--var-file`, through
    a shared helper under `apps/api/src/__fixtures__/`, and asserts zero failed checks for its policy
    ids. The custom policies are YAML attribute or connection-graph checks with ids `TAYZU_<AREA>_<NNN>`
    (`NET`, `EDGE`, `DB`, `KV`, `ACR`, `APP`, `ID`, `ACS`, `MON`, `SUB`). The `test-writer` writes the
    policy and the test; the `implementer` writes the HCL. A test fails with an explicit message, never
    a skip, when the pinned Checkov cannot run.
  - So that Checkov can see them, invariant-bearing arguments are literals or plain variables in the
    HCL; values the HCL derives from the JSON manifests (job containers, schedules, sidecars) are
    asserted by the manifest tests instead. What only a plan computes is the residual of Risks.
- **Reference**: "all changes validated by policy-as-code" (`idp-reference-architecture-azure.md`
  L182, report statement).

### D3. Ingress: Front Door Premium with WAF over Private Link (Q5, Q6; Q25, Q34)

- Front Door Premium, one endpoint, a custom domain on the Visma-owned subdomain with a Front
  Door managed certificate and `minimum_tls_version = TLS12`; the DNS zone in Azure DNS, delegated
  by the human (`049`).
- WAF policy in **prevention** mode: the Microsoft default rule set and the bot manager rule set at
  the versions task 1.2 records, and custom rate-limit rules keyed on the socket address: a global
  rule (orchestrator default 1 000 requests per minute per address) and a stricter rule for the
  hashed assets and root build files (default 300 per minute), closing D4 and ADR-0025's
  open item; values are per-environment variables, tuned in `049` under load (Q34, orchestrator
  choice).
- Origin (Q25, orchestrator choice): the Container Apps environment is **internal** (workload
  profiles environment, Consumption profile) and Front Door reaches it through **Private Link**, so
  the environment has no public endpoint at all. The alternative, a public environment restricted
  to the `AzureFrontDoor.Backend` service tag plus an `X-Azure-FDID` check, leaves a public
  endpoint and puts the check in configuration; rejected. If `azurerm` lacks a property, `azapi`
  fills it (ADR-0027).
- Proxy trust (`048` D2): `TRUST_PROXY_HOPS=2` (Front Door, then the environment's ingress) and
  `TRUST_PROXY_CIDRS` = the environment's infrastructure subnet, derived in HCL from the subnet
  resource. Whether the Private Link source addresses fall inside that subnet is verified in `049`
  with a spoofed `X-Forwarded-For` (gate D3).
- `002:619-622` rejected Front Door for Phase 1 rate limiting of the API; that decision stands for
  the application limiters, which remain the primary per-principal and per-email limits. The WAF is
  an outer, coarse layer (D6 of the inventory, issue #48).

### D4. Network, database and Key Vault (Q7, Q8)

- One VNET per environment with subnets for the Container Apps infrastructure, the database
  (delegated to `Microsoft.DBforPostgreSQL/flexibleServers`) and private endpoints; private DNS
  zones for the database and the vault linked to the VNET.
- **PostgreSQL Flexible Server**: major 18 (ADR-0024), General Purpose (Q7; the SKU, for example
  D2ds, is a variable task 1.2 confirms), private access, `public_network_access_enabled = false`,
  `require_secure_transport = on`, `azure.extensions = PG_TRGM` (B4), `backup_retention_days = 7`
  (B5), `geo_redundant_backup_enabled = false` (Q7, keeps `docs/security/data-retention.md:263-271`
  true), zone-redundant HA in production only. Entra authentication on with a PIM group as Entra
  administrator; password authentication on, because the runtime roles connect with passwords. The
  server's own administrator password is passed through a write-only or ephemeral argument if the
  pinned provider and OpenTofu support one (task 1.2 records it); otherwise it lands in the
  encrypted state, the residual ADR-0027 accepted.
- **Roles** (B1, B3): no database role is created by the IaC (data-plane work). The rehearsal
  runbook has the server administrator pre-create `tayzu_migrator` with `CREATEROLE` and `CREATE`
  on the database before the first migration, because `0006` creates it guarded and the migrations
  `0013`, `0017` and `0018` create roles (Risks: `CREATEROLE` on Flexible Server).
- **Key Vault**: RBAC authorization, purge protection, 90-day soft delete, public network access
  disabled, a private endpoint. Secrets are named by the IaC (in `workloads.json`) but their values
  are set out of band under PIM in `049`; no `azurerm_key_vault_secret` resource exists, so no
  application secret is in the state. Container apps use versionless secret references, so a
  rotation is picked up by a new revision.
- _Alternatives_ (Q8): public endpoints with firewall rules; a public vault with RBAC. Both rejected.

### D5. Workload identities and roles (A13, C1, C4; `048` C1)

- One user-assigned managed identity per workload: `api`, `otel-collector`, `migrate`, `backfill`,
  `reconcile`, `reversal`, `purge`, `purge-warning`, `rate-limit-prune`. Each gets `AcrPull` on the
  registry and `Key Vault Secrets User` **scoped to each secret it declares**, never to the vault.
- **Registry** (Q39): Azure Container Registry Standard with a public endpoint, because
  GitHub-hosted runners push to it; admin user and anonymous pull off, so it accepts only Entra
  tokens. Push only through the pipeline's federated apply identity (`AcrPush`, its one push
  assignment); pull only through the workloads' managed identities (`AcrPull`). The residual is in
  Risks.
- **Email** (C1): a custom role definition, `Tayzu ACS Email Sender`, holding only the actions that
  Microsoft documents as required to send email with an Entra token (task 1.2 records them and
  checks whether a built-in role is that narrow, in which case it is used instead), assignable only
  at the one ACS resource, assigned to the identities of the API and the warning job (the only
  workloads that declare `ACS_ENDPOINT`, `apps/api/scripts/script-config.ts`; the purge job declares
  only `PURGE_DATABASE_URL`) and to the operator PIM group (a group object id variable) for
  `recover:admin-mfa`.
- **Maintenance** (C4 item 4): a custom role allowing only to read and start jobs
  (`Microsoft.App/jobs/read`, `Microsoft.App/jobs/start/action`; task 1.2 confirms the names),
  assigned at the scope of the three jobs to the maintenance workflow's federated identity.
  Whether a start can override command, args or image (A8) is a `049` rehearsal step.
- **Pipeline**: a plan identity (Reader on the environment's resource group and state read and
  lock) federated to `repo:<owner>/<repo>:environment:plan-<env>`, and an apply identity
  (Contributor on the resource group, `AcrPush` on the registry, and Role Based Access Control Administrator with a
  condition that limits it to the roles this root assigns) federated to
  `environment:deploy-<env>`. The identities, their federated credentials and the subscription
  role assignments that let the apply identity work are part of the bootstrap the human does by hand
  (Q1) and are recorded in `secrets.md`; the IaC declares everything below them.
- No workload identity holds Owner, Contributor, User Access Administrator or a role-assignment
  role; a Checkov policy test asserts it (D2).

### D6. Container Apps: the API, the collector and the jobs (A1, A6, H1, H2, G10; Q11; Q26, Q33)

- **API app**: no ingress of its own beyond the environment's internal ingress used by the Private
  Link origin; `minReplicas 1` (`openspec/project.md:113`), `maxReplicas` 3 in production and 2 in
  the sandbox (Q33, orchestrator choice: two replicas let `049` exercise the shared limiters); the
  replica ceiling is recorded in `docs/security/attack-surfaces.md` with the per-replica budgets of
  the `/v1` limiter and the SPA fallback (D10 of the inventory). Liveness and startup probes on
  `GET /healthz`. Containers: the application image (command default) and the Cerbos sidecar image
  (D7) listening on loopback only; `CERBOS_ADDRESS` points at loopback.
- **Collector app** (Q26): one internal app, `minReplicas 1`, `maxReplicas 1`,
  receiving OTLP/HTTP on the environment's internal HTTPS ingress; every app and job sets
  `OTEL_EXPORTER_OTLP_ENDPOINT` to it. A central collector rather than a sidecar per workload,
  because jobs scale to zero and a sidecar would face the same completion question as the Cerbos
  sidecar (A7).
- **Jobs**, from `workloads.json`, each with its identity and only its declared variables:

  | Job | Command | Trigger | Cerbos sidecar |
  | --- | --- | --- | --- |
  | `tayzu-migrate` | `db:migrate` (`MIGRATION_DATABASE_URL`) | manual (pipeline) | no |
  | `tayzu-backfill-user-blueprint` | `identity:backfill-user-blueprint` | manual (maintenance) | yes |
  | `tayzu-reconcile-users` | `identity:reconcile-users` | manual (maintenance) | yes |
  | `tayzu-cancel-org-deletion` | `identity:cancel-org-deletion` | manual (maintenance) | no |
  | `tayzu-purge` | `identity:purge` | schedule, **disabled** (H2) | no |
  | `tayzu-purge-warning` | `identity:purge-warning` | daily schedule | no |
  | `tayzu-rate-limit-prune` | `auth:prune-rate-limit` (D12) | daily schedule | no |

  The job names of the maintenance workflow (`identity-maintenance.yml:83-108`) are kept, and a test
  cross-checks them. The purge job is provisioned with its schedule present but the job disabled
  through a per-environment variable that `049` flips only after C5 and the first warning run
  (`045` Q68, `048:848-853`). The purge window `ORG_DELETION_WINDOW_DAYS` stays at its default 14
  (`config.ts` loader, `045` Q21) unless the human sets it in `049` (H1).
- **Runtime configuration**: `NODE_ENV=production`; `BETTER_AUTH_URL`, `ALLOWED_ORIGINS` and both
  link bases derived from `var.public_host_name` (D7 of the inventory); `EMAIL_PROVIDER=acs` and
  `ACS_ENDPOINT` from the ACS resource; `AZURE_CLIENT_ID` per workload (`048` D13);
  `MOUNT_IDENTITY_ROUTES` from a per-environment variable defaulting to `false` (Q18);
  `OTEL_SERVICE_NAME` per workload and `OTEL_RESOURCE_ATTRIBUTES` with
  `deployment.environment.name`, for cross-signal correlation (`observability-for-platform-engineers.md`
  L100-L106, report statement); `AZURE_LOG_LEVEL` never set (`048:857`).
- **Images are not owned by OpenTofu**: every container's `image` is in `lifecycle.ignore_changes`,
  so `apply` changes infrastructure and the pipeline changes images (D9, Q28).

### D7. Images (A9, J2; Q10; Q27)

- **Application image** (`Dockerfile`, multi-stage): a build stage on the pinned Node 22 image runs
  `pnpm install --frozen-lockfile`, builds `@tayzu/web`, and runs
  `pnpm deploy --filter @tayzu/api --prod /out` (task 1.2 records the flags pnpm 10 needs for
  workspace packages); a runtime stage on a distroless Node 22 image (Q27, orchestrator choice; the
  alternative is `node:22-bookworm-slim`) copies `/out` and the web `dist`, sets
  `WEB_DIST_DIR`, runs as the non-root user, and starts `node --import tsx src/main.ts`; each job's
  command is `node --import tsx scripts/<job>.ts`, and `db:migrate` runs from the `@tayzu/db`
  package inside `/out`. `tsx` becomes an exact runtime dependency of `@tayzu/api` (Q10); its
  `esbuild` install script stays blocked (`pnpm-workspace.yaml`), which the smoke test proves
  harmless. `.dockerignore` excludes `.env*`, `.git`, tests' artifacts and `node_modules`.
- **Cerbos sidecar image** (`config/cerbos/Dockerfile`, Q27, orchestrator choice): `FROM` the
  Cerbos digest already pinned in CI, with `policies/` and `config/cerbos.production.yaml` copied
  in, built in the same pipeline run as the application image, so the API revision and every job
  sidecar run the policy bundle of the same commit (J2) with no volume.
- **CI**: an `image` job builds both, runs `scripts/ci/image-smoke.sh` against the local stack (the
  PostgreSQL service and the sidecar image), and runs Syft over each image (`scripts/ci/syft.sh`
  exists). Dependabot's `docker` ecosystem gains the `Dockerfile`s.
- **TLS**: the image trusts Node's bundled roots; whether they verify the Azure server certificate
  under `sslmode=verify-full` is a `049` step (A3).

### D8. Telemetry path: our own collector (G1, G2, G3, G5; Q9; `048` Q40)

- `config/otel-collector/config.yaml` for the contrib collector pinned by digest. Pipelines:
  - **traces**: `memory_limiter` → `transform` (for spans whose instrumentation scope is the one
    Better Auth's adapter uses, named by task 1.1 from the installed package: set the status
    message to empty) → `filter` (drop span events named `exception` of that scope) → `attributes`
    (delete `client.address`, `url.query`, and the older `http.client_ip` and `net.sock.peer.addr`
    if present) → `batch`;
  - **logs** and **metrics**: `memory_limiter` → `batch`, with no filter and no sampler.
  - No sampler at all in `046`: G2 holds by construction, and the test of D15 fails if a future
    processor drops an exempt name.
- **Exporter**: the contrib `azuremonitor` exporter to a workspace-based Application Insights
  resource; task 1.2 confirms it is maintained in the pinned contrib release (fallback: Azure
  Monitor's OTLP ingestion if it is generally available by then). Its connection string, an
  ingestion key of the Application Insights resource, is a Key Vault secret like every other
  (Q26): the operator copies it into the vault out of band in `049` with the other secret values,
  and the collector app reads it as a Key Vault reference through its own identity, whose
  `Key Vault Secrets User` assignment is scoped to that one secret. There is no container-secret
  exception, and the value is never in the IaC or its state.
- **Tests** use the same file plus an overlay fixture that replaces the exporter with the file
  exporter (the collector merges several `--config` files).
- Cerbos's decision log (G3) and every container's stdout reach the workspace through the Container
  Apps environment's log destination (Log Analytics); Front Door access and WAF logs (G5) through a
  diagnostic setting.
- **Reference**: the collector as "the telemetry router and policy engine" that redacts sensitive
  fields and drops logs (`observability-for-platform-engineers.md` L164-L166, L214-L224, report
  statement); alerts as code (same, L214-L224). `building-the-sovereign-idp.md` L676-L692 prefers
  self-hosted Prometheus and Grafana; the project's choice of Azure Monitor (`openspec/project.md:52`)
  wins (§22).

### D9. The deployment workflow (A2, J1, J3; Q12; Q28, Q29)

- `.github/workflows/deploy.yml`, `permissions: contents: read` at the top, `id-token: write` only
  on jobs that log in, every action pinned by SHA (the `azure/login` pin of
  `identity-maintenance.yml:76-81` reused), no `${{ inputs.* }}` or `github.event.*` inside `run:`,
  a concurrency group per environment.
- **Inert until enabled** (Q29): every job that reaches Azure has
  `if: vars.TAYZU_DEPLOY_ENABLED == 'true'`; `049` sets the variable.
- **Plan** on `pull_request` touching `infra/**`: environment `plan-<env>` (a required reviewer,
  so a pull request cannot use the plan identity's token before a human has read it; Q29,
  orchestrator choice), the plan identity, `tofu plan` with the environment's variables, the plan
  summary posted as a job summary (no plan file is published).
- **Apply and release** on `workflow_dispatch` with an environment choice, from the default branch
  only, environment `deploy-<env>` with the second human as required reviewer and "prevent
  self-review" on (Q12): `tofu plan -out` and `tofu apply` of that plan; build and push both images
  tagged by commit SHA; `az containerapp job update` of `tayzu-migrate` to the new image digest,
  `az containerapp job start`, and wait for the execution's terminal state, failing the release on
  anything but success (J1, B1); then update the jobs' images, then the API (`az containerapp
  update`, `openspec/project.md:56`), then a smoke request through Front Door. Migrations run as an
  ACA job because the GitHub runner cannot reach the private database (Q28, orchestrator choice).
- `CODEOWNERS` gains `/infra/**`, `/config/**`, `/Dockerfile`, `/.dockerignore` and the second
  human on every entry (Q12); the human names that person, and the GitHub environment settings,
  branch rules and variables are human steps recorded in the release checklist.
- **Reference**: plan reviewed before the approved apply ("simulation before apply",
  `idp-reference-architecture-azure.md` L572-L594, report statement; the use of `tofu plan` for it
  is an inference).

### D10. Log Analytics, retention and diagnostics (G4, G5; `048` Q4; Q38)

- One workspace per environment, default retention 365 days. The tables that hold security and
  audit logs, the decision log, ingress and WAF logs and container logs (task 1.2 records their exact
  names: the Application Insights traces table, the Container Apps console and system log tables,
  the Front Door access and WAF tables, the Key Vault audit table) are declared with
  `azurerm_log_analytics_workspace_table`, 365 days interactive and 730 days total (Q38,
  orchestrator choice: "archive to 24 months" read as 24 months in total).
- Diagnostic settings for Front Door, the Container Apps environment, the database server and the
  key vault, all to the workspace.
- **Reference**: retention enforced by policy (`building-the-sovereign-idp.md` L909-L930, report
  statement; setting it as IaC is the project's D14).

### D11. Alerts, action group and budget (G7 to G13; Q11, Q13, Q16; Q32)

- One action group per environment emailing the owner and the Visma GSOC channel, both addresses
  supplied as variables (never committed). Scheduled query rules (v2) read `infra/alerts/alerts.json`
  and the `.kql` files; metric alerts cover platform health. The mapping is the table under
  "Observability contract".
- A Vitest test reads the manifest and the queries and fails on any telemetry name that the
  contract modules do not declare (`packages/catalog/src/telemetry/`,
  `packages/auth/src/telemetry/contract.ts`, `identity-contract.ts`,
  `packages/authz/src/telemetry/contract.ts`), and on any alerting gate without an alert. Whether each
  query runs against the real tables is a `049` step: no Kusto parser runs offline.
- A monthly consumption budget per subscription with 50, 80 and 100 % actual and 100 % forecast
  notifications to the action group; the amount is a variable supplied in `049` (Q11).
- **Reference**: platform teams observe their own infrastructure (`observability-for-platform-engineers.md`
  L116-L120, report statement), hence the platform-health alerts.

### D12. Prune of `auth.rate_limit` (`048` Q41; Q15; Q31) — migration `0018` (⛔ Checkpoint 3)

- **Role** (Q31, orchestrator choice, the pattern of `0013` and `0017`): migration
  `0018_rate_limit_prune_role` creates `tayzu_rate_limit_prune` guarded with `createrole_self_grant`
  cleared, `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, no password;
  `GRANT USAGE ON SCHEMA auth`; `GRANT SELECT (id, last_request) ON auth.rate_limit`;
  `GRANT DELETE ON auth.rate_limit`; nothing else. No table, column or index changes. The down
  script revokes the grants and leaves the role, which is cluster-wide (the `0017` precedent, `048`
  Q38). `RUNTIME_DATABASE_ROLES` gains the role, so `db:migrate` refuses it (`048` D1).
  _Alternative_: run the job as `tayzu_auth`, which already holds `DELETE` (`0005:10`), with no
  migration: rejected, because the job would then hold every auth table.
- **Job**: `apps/api/scripts/prune-rate-limit-job.ts`, package script `auth:prune-rate-limit`,
  daily ACA job. It declares only `RATE_LIMIT_PRUNE_DATABASE_URL` and the telemetry variables,
  refuses to start without telemetry (`045` Q178), and refuses a `current_user` other than its role
  before any statement. It repeats
  `delete from auth.rate_limit where id in (select id from auth.rate_limit where last_request < now() - interval '7 days' limit 5000)`
  until a statement deletes fewer than 5 000 rows or 200 statements have run (one million rows per
  run), then flushes telemetry.
- **Prune age and the window bound**: seven days, fixed in code and exported by `@tayzu/auth`.
  `loadConfig` and `script-config.ts` refuse any rate-limit or cap window above it, naming only the
  variable; every default is at most 86 400 s, so no current configuration changes.
- No index on `last_request`: every consume updates it, and an index would make each update
  non-HOT on the hottest table; a daily prune keeps the table bounded, so a sequential scan per
  batch is accepted (Risks).

### D13. DAST of the identity document (I2; Q19)

- `scripts/ci/dast-openapi.ts` already converts a document with the exclusions; `dast.sh` runs it
  for `openapi/identity.openapi.json` too and runs a second `zap-api-scan.py` pass over the result,
  and `scripts/ci/dast-coverage.ts` reads both message files. The exclusions list gains each identity
  operation that would end the scan's own principal or tenant (`POST /v1/users/{user}/status` to
  `disabled` for the scanning admin, `POST /v1/users/{user}/mfa/reset` of the scanning admin,
  credential revocation of the seeding credential; task 11.1 lists them from the document), each
  with its reason and the covering test; the seed (`scripts/ci/zap-seed.ts`) creates a target user so
  that the rest have a target. The non-sending sender stays (`dast.sh:192` area).

### D14. Docs and runbooks (B7, G6, E5, K1 to K4; Q14; Q36)

- New `docs/release/first-release-checklist.md` and `docs/release/rehearsal-runbook.md` (the
  gates of "Gates handed to `049`", each with the evidence to record, the person and the order,
  ending with the production mount switch, Q18); `apps/api/src/release-checklist.test.ts` reads the
  checklist and asserts every gate id once.
- New `docs/security/incident-log-export.md` (G6): the KQL export of a tenant's or an actor's
  security events, with the 48-hour estimate (Q14) and a field for the time `049` measures.
- `docs/operations/postgresql-major-upgrade.md` (B7, ADR-0024:70-72): backup first, rehearsal on a
  copy, rollback path.
- `docs/security/secrets.md`: the state-file controls (ADR-0027:44-46), the bootstrap identities,
  the per-workload secret table, `RATE_LIMIT_PRUNE_DATABASE_URL`, the collector's ingestion
  connection string as a Key Vault secret read by the collector's identity, and the drift at `:24` (`DATABASE_URL` no longer what `db:migrate` reads).
  The role-rotation runbook (`:505-508`) names `tayzu_migrator` as the role that sets the runtime
  roles' passwords (Risks).
- `docs/security/data-retention.md`: retention `:379-397` becomes 12 months interactive plus archive
  to 24 months; the 48-hour export estimate is kept with Q14's measurement note; the kill switch
  also drops the pre-purge warnings of its window, so the operator considers pausing the purge job
  (`048:851-853`, E5); the rate-limit prune as the retention of `auth.rate_limit`.
- Repoint every live first-deployment `010` reference to `046` or `049` (K1, issue #40; about 79 hits,
  most in `docs/architecture/system-diagram.md`), leaving archived designs untouched.
- `docs/architecture/system-diagram.md`: the current state line (`:8`) and every Azure component of
  this change as declared-not-deployed (K3 completes in `049`), guarded by
  `apps/api/src/system-diagram.test.ts`.
- ADRs (Q36, orchestrator choice): **0005** Azure Container Apps hosting (the missing ADR of
  `openspec/project.md:55`, issue #44); **0029** Front Door Premium with WAF over Private Link; **0030**
  the telemetry path through a pinned collector; **0031** one image, `tsx` at runtime, images
  outside OpenTofu and migrations as a job.

### D15. Testing strategy

- **Workflow text tests** on the reader of `identity-maintenance-workflow.test.ts` (moved to a
  shared test helper under `apps/api/src/__fixtures__/` if a second file needs it):
  `deploy-workflow.test.ts`, `ci-infra-workflow.test.ts`, and the maintenance test extended.
- **Manifest tests** (Vitest, `apps/api/src/infra-*.test.ts`): environments, workloads versus
  `script-config.ts` and `docs/security/secrets.md`, alerts versus the contracts, no secret values.
- **Checkov policy tests** (Vitest, D2): `apps/api/src/infra-network.test.ts`, `infra-edge.test.ts`,
  `infra-database.test.ts`, `infra-vault.test.ts`, `infra-registry.test.ts`,
  `infra-containers.test.ts`, `infra-identities.test.ts`, `infra-email.test.ts`,
  `infra-monitoring.test.ts` and `infra-subscription.test.ts`, each with its `TAYZU_*` policies, and
  `infra-state.test.ts`, text rules over `backend.tf` and `encryption.tf`, which Checkov does not
  inspect (`infra-containers.test.ts` likewise holds a text rule for `lifecycle.ignore_changes`).
- **Image tests**: `dockerfile.test.ts` (text rules) and `image-smoke.sh` in CI with its text test.
- **Collector test**: `apps/api/src/otel-collector.int.test.ts` starts the pinned collector image
  with the production configuration and the file-exporter overlay, sends spans, logs and metrics
  with the SDK exporters the API already depends on, and also drives the real API once (a forced
  adapter error through a broken auth pool) to check Q40 end to end.
- **Prune group**: unit and integration tests as `048` group 12 did; `otel-smoke-check` drives the
  new names once.
- The `observability-auditor` runs after groups 3 and 10.

### D16. Defender for Cloud and subscription-level settings (A12; Q35)

Defender for Cloud plans for Key Vault, open-source relational databases, Resource Manager and
storage are declared at subscription scope behind `var.defender_plans_enabled` (default `true`).
Subscription-level resources (the plans and the budget) are the only resources outside the
environment's resource group; the apply identity's bootstrap rights include them.

## Observability contract

Names follow `001`'s rules. New names exist only for the prune job (D12); everything else uses
names already declared.

### Spans

| Span name | When | Required attributes | Conditional attributes |
| --- | --- | --- | --- |
| `auth.rate_limit.prune` | one per job run, `INTERNAL`, tracer `@tayzu/auth` | none | `error.type` (`internal`) on failure |

### Metrics

| Instrument | Type, unit | Attributes | Purpose |
| --- | --- | --- | --- |
| `tayzu.auth.rate_limit.pruned` | Counter, `{record}` | none | Records deleted by the prune job |
| `tayzu.auth.rate_limit.prune_runs` | Counter, `{run}` | `tayzu.auth.rate_limit.prune.outcome` (`completed`\|`failed`) | Prune runs, for the missed-run and failed-run alerts |

### Log events

| Event name | Severity | Attributes | Purpose |
| --- | --- | --- | --- |
| `auth.rate_limit.prune_completed` | INFO | none | A run finished; its absence for 26 hours is an alert |
| `auth.rate_limit.prune_failed` | ERROR | `error.type` (`internal`) | A run failed; the alert |

Declared in `packages/auth/src/telemetry/contract.ts` and its mirror
`packages/authz/src/telemetry/contract.ts` (the `auth.*` subsets stay equal); the auth contract's
severity type gains `ERROR` if it lacks it. **Forbidden**: any key, count per key, address, client
id or SQL text. **Sampling exemption**: both events and both counters, with every `auth.security.*`,
`catalog.audit.*`, `catalog.security.*` event, `identity.internal_error` and the T5b counters
(`001`, `048:739-743`).

### Collector processing rules (D8)

| Rule | Applies to | Effect |
| --- | --- | --- |
| Strip error text | spans of Better Auth's instrumentation scope | status message emptied; `exception` span events dropped (`048` Q40) |
| Delete addresses and queries | every span | `client.address`, `url.query`, `http.client_ip`, `net.sock.peer.addr` deleted (G1) |
| No sampling, no drop | logs, metrics, every span not matched above | exported unchanged (G2) |
| Resource attributes | every signal | `service.name` and `deployment.environment.name` from the workload (D6) |

### Alert rules (D11)

Severities: 1 = page-worthy, 2 = same-day review, 3 = trend. Every rule notifies the environment's
action group. "Volume" thresholds are per-environment variables with orchestrator defaults, tuned in
`049` (Q32).

| Gate | Declared signal | Condition | Sev |
| --- | --- | --- | --- |
| G7 (`001` T5b) | `tayzu.catalog.context.rejections` | rate above threshold in 15 min | 2 |
| G7 | `catalog.security.reserved_identifier_denied` | any in 15 min | 2 |
| G7 | `tayzu.catalog.validation.failures` | spike over the 24 h baseline | 3 |
| G7 | `tayzu.catalog.operation.duration` with `tayzu.catalog.outcome=server_error` | rate above threshold in 15 min | 2 |
| G8 (`043`) | `catalog.security.sso_link_shed`, `credential_rotation_incomplete`, `sso_link_marker_failed`, `invitation_accept_compensation_failed`, `accepting_session_revocation_failed` | any | 1 |
| G8 | `catalog.security.principal_rejected` / `tayzu.identity.principal_rejections` | volume | 2 |
| G8 | `catalog.security.invitation_acceptance_denied` with reason `consume_conflict` | any | 2 |
| G9 (`044`) | `catalog.security.recovery_email_suppressed` by reason (`recipient_cap`, `ip_cap`, `global_cap`, `provider_failure`, `dependency_failure`) | per reason volume; `provider_failure` and `dependency_failure` any | 2 |
| G9 | `catalog.security.password_reset_denied` by reason (`attempts_exhausted`, `consume_conflict`, `factor_state_inconsistent`) | per reason volume; `factor_state_inconsistent` any | 2 |
| G9 | `catalog.audit.mfa_reset` | any (break-glass review) | 2 |
| G10 (`045`, `048`) | `catalog.audit.org_deletion_marker_seen` with no `catalog.audit.org_deletion_requested` for the tenant in the last 15 days | any orphan marker | 1 |
| G10 | `catalog.security.org_deletion_warning_failed` / `tayzu.identity.org_deletion_warnings{outcome=failed}` | any | 1 |
| G10 | warning job: no succeeded execution in 26 h; any failed execution | platform job execution status | 1 |
| G10 (`045`, recommended) | `catalog.security.org_deletion_failed`, `org_deletion_notice_failed`, `org_deletion_cancel_refused`, `tayzu.identity.org_deletions{outcome=failed}` | any | 1 |
| H2 | purge job: any failed execution | platform job execution status | 1 |
| Q41 | prune job: no `auth.rate_limit.prune_completed` in 26 h; any `auth.rate_limit.prune_failed` | as stated | 2 |
| G11 (`044`) | `auth.security.login_failed`, `auth.security.rate_limited`, `catalog.security.authz_denied` and the other `auth.security.*` / `catalog.security.*` denials | volume per name | 2 |
| G12 | `identity.internal_error`, `tayzu.authz.errors` | any in 5 min | 1 |
| G13 | `auth.security.active_organization_rejected` | repeated for one actor in 15 min | 2 |
| D8 | `tayzu.web.csp_violations` by `tayzu.web.csp.directive` | trend only, spike over the 7-day baseline (spoofable, ADR-0026) | 3 |
| Platform | API revision restarts or failed provisioning; database CPU, storage and connections; Key Vault availability and denied requests; Front Door origin health | metric thresholds | 2 |

Not alerted: the deny-rate of `tayzu.authz.decisions` (dashboard, `016`, Q16); credential hygiene
(`043:3727`, no declared signal: ticket).

## Security considerations (SSA SEC01-SEC16 mapping)

| Section | Applies | Posture in `046` | Left to `049` |
| --- | --- | --- | --- |
| SEC01 Diagram | Yes | Every Azure component, trust zone and arrow of D3 to D9 in `system-diagram.md`, marked declared-not-deployed (D14) | Marked current after apply |
| SEC02 Attack surfaces | Yes | One public endpoint (Front Door); environment internal; database and vault private; the WAF; per-replica budgets recorded | Header check (D5), TLS scan (D1) |
| SEC03 Access control | Yes | No policy change; secret-scoped vault roles; maintenance role scoped to three jobs; plan and apply identities split | PIM groups and access review (C6) |
| SEC04 Password storage | N/A | Unchanged (`048` D5) | — |
| SEC05 Cryptography | Yes | TLS 1.2 minimum at the edge, TLS required by the database, state and plan encryption (D2) | `verify-full` against the real server (A3) |
| SEC06 Misuse | Yes | WAF managed and rate-limit rules (D3); the prune bounds `auth.rate_limit` (D12) | Thresholds tuned under load; I5 |
| SEC07 Dependencies | Yes | `tsx` at runtime; OpenTofu, providers, TFLint, Checkov, the collector and base images pinned under the 14-day rule, recorded in `dependencies.md`; Dependabot extended; SBOM per image | — |
| SEC08 File upload | N/A | No upload | — |
| SEC09 Secrets in code | Yes | No secret value in IaC, variables or manifests (spec test); `.dockerignore` excludes `.env*`; gitleaks covers `infra/` | — |
| SEC10 Secret management | Yes | Key Vault references for every workload, the collector's ingestion string included (Q26); state controls in `secrets.md` | Values set out of band; C2 rotation rehearsed |
| SEC11 Phishing | Partial | ACS with a dedicated domain, tracking off, DNS records as code | SPF, DKIM, DMARC verified (E1) |
| SEC12 Testing | Yes | Manifest, Checkov policy, workflow, image and collector tests; DAST of the identity document (D13) | DAST against the deployed sandbox (I1, I3) |
| SEC13 Secure deployment | Yes | One reviewed pipeline, OIDC, SHA pins, human approval per apply, migrations before the release, inert until enabled | First apply; second human in place (C5) |
| SEC14 Infra permissions | Yes | Least-privilege identities, no broad workload roles, the email custom role; migration `0018` (Checkpoint 3) | Role assignments recorded from the real tenant |
| SEC15 Network and host | Yes | Private networking, non-root distroless image, no new listener | Egress allowlist stays a ticket (D9 of the inventory) |
| SEC16 Logging | Yes | Collector rules; 12 + 24 month retention; alerts on every declared gate; prune names | KQL queries run; SOC hand-off measured (Q14) |

Training attestation (Q20) and the review of the previous year's open improvement items (`048` Q35)
are confirmed with the human in this change's full SSA in Mode B (task 13.3); the first SSA of the
deployed state is `049`'s.

## Gates handed to `049`

Each is a step of `docs/release/rehearsal-runbook.md` or `first-release-checklist.md` with its
evidence:

- **Bootstrap (Q1)**: subscription, state storage, the bootstrap key vault and the state key, the
  plan, apply and maintenance identities with their federated credentials; the human does it once
  and records it.
- **First apply** of the sandbox, then of production, each approved in its GitHub environment;
  `TAYZU_DEPLOY_ENABLED`, the environments, required reviewers, branch rules and the second human
  (C4, C5, C6, Q12); DNS delegation and the managed certificate (Q6).
- **Database (B1 to B3, B6)**: `tayzu_migrator` pre-created; the role passwords set, put in Key
  Vault and rotated once with the runbook; a release proves `db:migrate` refuses the runtime URL;
  runtime roles are not superuser, owner or `BYPASSRLS`; the `_user` backfill and reconcile run.
- **Jobs (A7, A8)**: a backfill run completes while its Cerbos sidecar runs, else the fallback; a
  maintenance start cannot override command, args or image, else the accepted-risk record and the
  custom-role ticket; whether `--env-vars` needs `--container-name` (edit of
  `identity-maintenance.yml` and its test if so).
- **Email (C1, E1 to E4)**: a real ACS token once (`apps/api/scripts/acs-email-smoke.ts`); SPF,
  DKIM, DMARC; tracking off; the data location and Azure's retention of content and delivery logs
  recorded in `data-retention.md:437-445`.
- **Edge (D1 to D5, D8, D10)**: SSL Labs or `testssl.sh` and HSTS recorded in `dependencies.md:258-263`;
  DNS DDoS state recorded (`:264-272`); the spoofed `X-Forwarded-For` test; the header check
  including `Reporting-Endpoints`; the replica ceiling and the per-replica budgets confirmed.
- **Identity (F1 to F5, F9, I3)**: the Visma Connect production client; the test-environment run
  (`sid` on `prompt=login`, `response_mode=query`, `nonce` echo, the session cookie at the
  callback, `exp - iat <= 300 s`, JWKS against real tokens); `typ: logout+jwt`; the `sid`/`sub`
  decision; the SSO and back-channel scans; the mount switch on in the sandbox after the evidence
  and on in production as the last release step (Q18), with `044` gates 1 and 3 explicit.
- **Telemetry (G1 to G6, Q40)**: a forced adapter error shows no Better Auth error text in Azure
  Monitor; no `client.address` or `url.query`; the decision log and ingress logs arrive with the
  retention; every alert query runs and one test alert reaches the owner and the GSOC channel; the
  KQL export runbook is run and the time to the SOC measured and recorded (Q14).
- **Load and DAST (I1, I5)**: the I5 load test in the sandbox sets `PASSWORD_RESET_MIN_RESPONSE_MS`
  above the measured p99 and gives the evidence for the scrypt concurrency and shared-store tickets
  (`048:883-884`); ZAP against the deployed sandbox through Front Door.
- **Platform (A11, A12, C7, C8)**: the operator environment under PIM; Defender for Cloud plans
  (D16); the bootstrap CLI once per environment under JIT with a second approver; break-glass and
  staff off-boarding adopted.
- **Release (J1, H1 to H3)**: migrations `0016` to `0018` before the release; the warning job runs
  before the purge job is enabled; the purge window confirmed; the full SSA of the deployed state.

## Risks / Trade-offs

- [`CREATEROLE` on Flexible Server] → On PostgreSQL 16 and later a `CREATEROLE` role administers
  only the roles it created, and the server administrator is not a superuser. If `tayzu_migrator`
  creates the runtime roles, only it can set their passwords, so the rotation runbook names it;
  `0006` creating `tayzu_migrator` itself means it must be pre-created. Both are rehearsed first in
  `049`, before any other database step.
- [Static checks cannot see values computed only at plan time (Q22)] → Checkov reads the HCL and the
  variables files, not a plan: values that only a plan computes (resource ids in role scopes, the
  subnet range behind `TRUST_PROXY_CIDRS`, attributes the HCL builds from the JSON manifests, and
  whatever Azure accepts or rejects) are not seen. The manifest tests cover the JSON side; every
  other such value is verified in `049`'s rehearsal from the first plan and apply, and a finding there
  amends the IaC through `049`.
- [Untested KQL] → The manifest test checks names only; every query is run in `049` before the
  release.
- [`pnpm deploy` and JIT packages] → Workspace packages export `./src/*.ts`; a missing file fails the
  image smoke test in CI, not production.
- [Distroless has no shell] → Probes are HTTP, commands are exec-form; debugging uses
  `az containerapp exec` only with a debug image, never in production.
- [Private Link origin and proxy trust] → If Front Door's Private Link source addresses are outside
  the infrastructure subnet, every request keys on one address; `049` verifies before the first
  user, and `TRUST_PROXY_CIDRS` is a variable.
- [WAF false positives on `/v1` JSON] → Prevention mode can block legitimate requests; `049` runs the
  e2e suite and DAST through Front Door, and exclusions are committed with reasons.
- [Plan identity token on a pull request] → A pull request can change the workflow it runs; the
  `plan-<env>` environment needs a reviewer before the token is issued, and the identity is
  read-only.
- [The collector's ingestion string must be copied into the vault by hand] → It is one of the
  out-of-band secret values of `049`, set before the collector's first revision; a missing value
  fails that revision's provisioning, not silently.
- [The registry has a public endpoint (Q39)] → Anyone can reach it, but with admin user and
  anonymous pull off only Entra tokens are accepted: the apply identity can push, the workload
  identities can pull, nothing else can. A private endpoint would need self-hosted runners inside
  the VNET; that is a ticket if the residual is not accepted in `049`'s SSA.
- [A sequential scan per prune batch] → Accepted for a daily job; the table is bounded once pruned.
  An index is a follow-up if `049`'s measurements show a slow prune.
- [Images outside OpenTofu] → `apply` cannot roll an image back; the pipeline's previous digest and
  ACA revisions are the rollback (Migration Plan).
- [Cost of HA, Front Door Premium and 24-month retention] → The budget alerts (Q11); jobs scale to
  zero.

## Migration Plan

1. **One SQL migration, Checkpoint 3**: `0018_rate_limit_prune_role` (D12, task 10.2) with its
   down script, snapshot and journal entry; the journal ends at `0017`.
2. No Cerbos policy change. The sidecar image copies `policies/` unchanged.
3. `046` merges with CI green and nothing applied. `049`, once the subscription exists:
   bootstrap (Q1) → `apply` the sandbox network, data and vault → pre-create `tayzu_migrator`, set
   the secrets → `apply` the rest → release (migrate job, jobs, API) → rehearsal with evidence →
   production in the same order → mount switch last.
4. Rollback: a release rolls back by re-running the update steps with the previous image digests
   (ACA keeps revisions); a migration rolls back with its down script through the migration job; an
   infrastructure change rolls back by reverting the commit and applying the reviewed plan. No
   deployed environment exists, so nothing migrates from a previous configuration.

## Tickets (not built in this change)

| Ticket | Item |
| --- | --- |
| Image signing and an OS-level image CVE scan | `vulnerability-management-for-platform-engineers-2026-01-30.md` L224-L228, L316 (report statement; garbled extraction, `README.md:49`); Q10 kept the SBOM and the existing audit |
| FQDN egress allowlist | ACS, `api.pwnedpasswords.com`, the managed-identity endpoint, Entra ID (`048:886`); workload profiles make it possible |
| Suspicious-location sign-in detection | #47 (Q16) |
| Credential hygiene alert | Stale `lastRequest`, overdue rotation (`043:3727`); needs a declared signal |
| Index on `auth.rate_limit.last_request` | If the prune is slow under `049`'s measurements (D12) |
| The warning job's TLS error names `DATABASE_URL` | `048:880`, still open |
| A custom role that cannot override job commands | If `049`'s A8 check shows a start can override them |
| Close issue #46 | CSP reporting was built by `048` D9 |

## Resolved decisions (asked and approved in chat, 2026-11-30 and 2026-12-04)

Per `openspec/project.md` §20. Q1 to Q20 were answered by the human in chat on 2026-11-30; each row
says whether the recommended option was taken. Q21 to Q40 are the orchestrator's choices, open to
Checkpoint 1, except Q22, Q26 and Q39, which the human answered in chat on 2026-12-04. A later
answer becomes a row from Q41 on.

| # | Question | Decision |
| - | -------- | -------- |
| Q1 | Does an Azure subscription exist for this work | No. `046` is written and statically verified only; apply and rehearsal wait for the subscription; the bootstrap (state storage, the GitHub OIDC app registration) is created by hand once by the human when it exists. Answered by the human in chat on 2026-11-30, **not the recommended option** (an existing sandbox subscription was recommended). |
| Q2 | Environments | Sandbox and production, one OpenTofu root with per-environment variables (sandbox for the rehearsal and the I5 load test; production a second apply gated by the release checklist) (D1). Answered by the human in chat on 2026-11-30, recommended option. |
| Q3 | Region and data location | One EU region for every resource, the one with PostgreSQL 18 GA (ADR-0024); ACS data location Europe (D1, D5). Answered by the human in chat on 2026-11-30, recommended option. |
| Q4 | How to verify without Azure | TDD for what is testable offline (workflow text tests, `tofu fmt -check`, validate, lint and policy scan in CI, the image build and container smoke test against the local stack); every Azure-only gate a human-run rehearsal step with recorded evidence, in `049` (D15). Answered by the human in chat on 2026-11-30, recommended option. |
| Q5 | Ingress | Front Door Premium with WAF (managed rules and rate limit) in front of an environment reachable only from Front Door; `TRUST_PROXY_HOPS=2` (D3). Answered by the human in chat on 2026-11-30, recommended option. |
| Q6 | Domain and TLS | A Visma-owned subdomain on Azure DNS with managed certificates; the human provides the domain and the delegation (D3). Answered by the human in chat on 2026-11-30, recommended option. |
| Q7 | PostgreSQL | General Purpose; no HA in the sandbox, zone-redundant HA in production; 7-day backups; no geo-redundant backup (D4). Answered by the human in chat on 2026-11-30, recommended option. |
| Q8 | Network isolation | PostgreSQL private access in a delegated subnet; Key Vault behind a private endpoint; public access off on both (D4). Answered by the human in chat on 2026-11-30, recommended option. |
| Q9 | Telemetry path | Our own OTel Collector (contrib, pinned digest) exporting to Azure Monitor, with `048` Q40, G2 and the redaction rules as versioned code (D8). Answered by the human in chat on 2026-11-30, recommended option. |
| Q10 | Image | One image for the API and all jobs, `pnpm deploy --prod`, `tsx` a runtime dependency of `@tayzu/api`; SBOM and scan in CI with the existing Syft and audit (D7). Answered by the human in chat on 2026-11-30, recommended option. |
| Q11 | Cost | A monthly budget per subscription with alerts; jobs scale to zero; API `minReplicas 1` (D6, D11). Answered by the human in chat on 2026-11-30, recommended option. |
| Q12 | Approvals | A second named human added now as reviewer of the deploy and maintenance GitHub environments and as code owner; "prevent self-review" stays on (D9). Answered by the human in chat on 2026-11-30, recommended option. |
| Q13 | Alert target | One action group emailing the owner and the Visma GSOC channel (D11). Answered by the human in chat on 2026-11-30, recommended option. |
| Q14 | Log-to-SOC target | Keep the 48-hour estimate and record the measured value in the rehearsal (`003` Q35) (D14). Answered by the human in chat on 2026-11-30, recommended option. |
| Q15 | Prune of `auth.rate_limit` (`048` Q41) | A scoped TDD group inside `046`, with its own Checkpoint 3 if it needs a role or a migration, on the pattern of the `045` and `048` jobs (D12). Answered by the human in chat on 2026-11-30, recommended option. |
| Q16 | Scope edges | Out of `046` except the alerts and retention: Redis with `004`, SLOs and dashboards with `016`, the egress allowlist and #47 stay tickets, break-glass as a job closed by `045` Q155 (Non-Goals). Answered by the human in chat on 2026-11-30, recommended option. |
| Q17 | Split | `046` builds everything verifiable offline and merges with CI green; `049-sandbox-rehearsal-and-first-release` applies, rehearses with evidence and releases; roadmap decision D15 (`openspec/project.md:520-530`, commit `153aed1`). The change keeps its name `046-azure-deployment-and-first-release`, cited across archived designs, and states that the first release moved to `049` (orchestrator choice inside this answer, recorded in D15). Answered by the human in chat on 2026-11-30, recommended option. |
| Q18 | Mount switch timing | On in the sandbox during the `049` rehearsal after the evidence; on in production as the last step of the release checklist; `046` only wires a per-environment variable defaulting to `false` (D6, D14). Answered by the human in chat on 2026-11-30, recommended option. |
| Q19 | DAST of the identity document | Extend the ZAP scan to `openapi/identity.openapi.json` in `046` (D13). Answered by the human in chat on 2026-11-30, recommended option. |
| Q20 | Training attestation conflict (`003` Q32 vs `044:1285`) | The human confirms it in `046`'s full SSA in Mode B, recorded with its date (task 13.3). Answered by the human in chat on 2026-11-30, recommended option. |
| Q21 | Where the spec deltas go | A new capability `platform-deployment`; ADDED requirements in `auth-and-rbac` (the prune) and `identity-lifecycle-and-org-admin` (the identity DAST). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q22 | Offline IaC invariant tests | Checkov plus JSON tests: Vitest tests over the JSON manifests, and Vitest tests that run the pinned Checkov over `infra/` with the platform's own policies (`infra/__fixtures__/checkov/`, ids `TAYZU_*`) and assert zero failed checks for them; `tofu validate`, `tofu fmt -check`, TFLint and Checkov's built-in checks stay in `infra-check.sh`; the TDD guard stays unchanged; values computed only at plan time are verified in `049` (D2, Risks). Answered by the human in chat on 2026-12-04, recommended option. |
| Q23 | Data files | Environments, workloads and alerts as JSON read by the HCL and tested by Vitest (D1). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q24 | Lint and policy scan | TFLint with the `azurerm` ruleset and Checkov, from pinned images or checksummed binaries, never wrapper actions (D2). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q25 | Front Door origin | An internal workload-profiles environment reached through Private Link; `TRUST_PROXY_CIDRS` = its infrastructure subnet (D3). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q26 | Collector placement and exporter | One internal collector app over HTTPS internal ingress; the contrib `azuremonitor` exporter, whose ingestion connection string is a Key Vault secret read as a Key Vault reference through the collector's own identity, like every other app, with no container-secret exception (D6, D8). Answered by the human in chat on 2026-12-04, recommended option. |
| Q27 | Image bases and the sidecar | A distroless Node 22 runtime base; a second image of the pinned Cerbos with the policies and the production file copied in (D7). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q28 | Release mechanics | OpenTofu ignores container images; the pipeline runs the migration job inside the network, then updates the jobs and the API with `az containerapp` (D6, D9). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q29 | Pipeline gating | The workflow is inert until `vars.TAYZU_DEPLOY_ENABLED`; plans run in a `plan-<env>` environment with a reviewer; applies in `deploy-<env>` (D9). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q30 | State encryption key provider | Native Azure Key Vault provider if the pinned release has one, else `external`, else `pbkdf2`, the key always in the bootstrap key vault (D2). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q31 | Prune shape | Own role `tayzu_rate_limit_prune` (migration `0018`, Checkpoint 3), seven-day age fixed in code, startup refusal of longer windows, daily job, batches of 5 000 up to 200 per run, the names of the Observability contract (D12). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q32 | Alert set and severities | The table of the Observability contract; the deny-rate view and credential hygiene not alerted (D11). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q33 | Replica ceilings | API 3 in production and 2 in the sandbox; collector 1 (D6). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q34 | WAF thresholds | 1 000 requests per minute per address globally and 300 for the hashed assets and root build files, per-environment variables tuned in `049` (D3). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q35 | Defender for Cloud (A12) | Declared at subscription scope behind a per-environment variable, on by default; `049` turns it off if Visma's landing zone already manages it (D16). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q36 | ADRs | 0005 (hosting, issue #44), 0029 (edge), 0030 (telemetry path), 0031 (image and release mechanics) (D14). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q37 | Region choice | Recorded by task 1.2 from PostgreSQL 18 GA availability; asked in chat if both candidates qualify (D1). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q38 | Reading of "12 months plus archive to 24" | 365 days interactive and 730 days total on the listed tables (D10). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q39 | Registry | Azure Container Registry Standard with a public endpoint (GitHub-hosted runners push to it), admin user and anonymous pull off; push only through the pipeline's federated identity (`AcrPush`), pull only through the managed identities (`AcrPull`); the residual recorded in Risks (D5). Answered by the human in chat on 2026-12-04, recommended option. |
| Q40 | The previous year's open items (`048` Q35) | Reviewed with the human in `046`'s Mode B SSA, since it reads tickets and needs no deployed state; the first SSA of the deployed state is `049`'s (task 13.3). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |

## Open Questions

None. Every scope question was asked in chat and answered on 2026-11-30 (Q1 to Q20); the human
answered Q22, Q26 and Q39 on 2026-12-04; the other orchestrator's choices of Q21 to Q40 were
accepted with the proposal at Checkpoint 1 on 2026-12-04 ("apruedo dale").
