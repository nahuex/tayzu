# Design: 046-azure-deployment-and-first-release

## Context

- **Why and what**: see `proposal.md`. Roadmap decision D15 (`openspec/project.md:520-530`,
  commit `153aed1`) gives this change everything that can be built and verified without an Azure
  subscription; the first `apply`, the rehearsal, the mount switch and the first release belong to
  `049-sandbox-rehearsal-and-first-release` (`openspec/project.md:417`). Execution order
  `002 -> 043 -> 044 -> 045 -> 003 -> 048 -> 046 -> 049` (the paragraph at
  `openspec/project.md:418-425`). Row: `openspec/project.md:414`. D14 (`openspec/project.md:507-519`)
  fixed OpenTofu, GitHub Actions with OIDC and a human approval per `apply`, and the 12 + 24 month
  retention.
- **Fixed rules that shape the approach.** §7 (`openspec/project.md:110-118`): one Container Apps
  environment with VNET integration, the web+API app with `minReplicas: 1`, ACA Jobs for periodic
  work, Key Vault through native ACA references, OTel to Azure Monitor, "GitHub Actions → build →
  push a ACR → deploy a ACA" (also `:56`). §7's "ingress externo" for the app (`:113`) is amended by
  Q51 (D3). §9.5 (`:144`): infrastructure versioned, nothing configured by hand; the repository and
  GitHub environment settings stay human steps, because the agent "no puede cambiar settings del
  repo" (`:345`). ADR-0027 (`docs/adr/0027-opentofu-for-azure-infrastructure.md:26-41`): `azurerm`
  (`azapi` only for gaps), exact pins under the 14-day rule, a committed lock file, an Entra-only
  `azurerm` backend with state encryption whose key provider this design decides, OIDC only,
  "nothing is applied from a laptop or from an agent session", and format/validate/lint/policy scan
  in CI; `:44-46` asks this change to record the state controls in `docs/security/secrets.md`.
  ADR-0024 (`docs/adr/0024-postgresql-tracks-latest-azure-ga-major.md:28-41, 70-72`): major 18 and a
  major-upgrade runbook.
- **Repository state** (`origin/master` at `26e0308`, code identical at `153aed1`; the local
  `master` ref of the agent sandbox is stale, so drift-checks use `origin/master`):
  - No `infra/`, no `*.tf`, no application `Dockerfile` or `.dockerignore` (`git ls-files`);
    `scripts/ci/Dockerfile.images` is never built and only carries digests that Dependabot,
    `dast.sh` and `e2e.sh` read (`scripts/ci/e2e.sh:34-37`); task 1.2 added the Checkov and
    collector digests to it (`:8-9`). `tofu`, `az`, `tflint` and `checkov`
    are not installed in the agent sandbox; the Docker CLI is installed, and its daemon may need
    starting.
  - The runtime is TypeScript run by `tsx`: `apps/api/package.json:12` (`start`) and `:17-23` (the
    jobs), while `tsx` is only a root devDependency (`package.json:39`). `pnpm-workspace.yaml`
    keeps `esbuild`'s install script blocked (`allowBuilds: esbuild: false`). `package.json:7`
    pinned `pnpm@10.33.0` without an integrity hash; task 1.2 moved it to `pnpm@10.34.9+sha512.…`
    (commit `8d87f50`, Q54).
  - CI (`.github/workflows/ci.yml`) has jobs `lint-typecheck` (`:15`), `policy-compile` (`:37`),
    `test` (`:47`), `contract-check` (`:96`), `otel-smoke-check` (`:106`), `dependency-audit`
    (`:154`), `gitleaks` (`:170`), `semgrep` (`:182`), `sbom` (`:192`), `dast-zap` (`:210`) and `e2e`
    (`:270`), and no image build, Azure login or deployment; `pnpm ci:local` mirrors it
    (`scripts/ci/local.sh:63-80`). `scripts/ci/syft.sh` scans `dir:.` only (`:6, :61`).
    `.github/dependabot.yml:36-38` already reads the `docker` ecosystem at `/`.
  - The only Azure-facing workflow is `.github/workflows/identity-maintenance.yml` (OIDC,
    environment `identity-maintenance`, `az containerapp job start` of
    `tayzu-cancel-org-deletion`, `tayzu-backfill-user-blueprint`, `tayzu-reconcile-users`), guarded by
    the text test `apps/api/src/identity-maintenance-workflow.test.ts`, which parses the workflow
    with a minimal reader because no YAML parser is a dependency (`:15-19`);
    `apps/api/src/ci-e2e-workflow.test.ts:137` has a second reader, `parseYaml`.
    `.github/CODEOWNERS:1-5` covers workflows, actions, itself and `apps/api/scripts/**` with one
    owner.
  - Telemetry leaves the API over OTLP/HTTP (`apps/api/package.json:33-35`); the exporter wrapper
    strips `url.query` (`apps/api/src/telemetry.ts:111-149`: `stripQuery` `:111-134`,
    `queryFreeExporter` `:136-149`) but nothing strips `client.address`; an OTLP endpoint is required
    outside test (`telemetry.ts:26-36, 152-161`). Two third-party instrumentations put error text in
    spans: Better Auth's tracer (scope `better-auth`, version argument `1.7.7`,
    `@better-auth/core/dist/instrumentation/tracer.mjs:5-6, :35`) and
    `@opentelemetry/instrumentation-pg@0.74.0`, which sets `status.message = err.message`
    (`build/src/utils.js:197-207`) and is registered at `telemetry.ts:182`. Better Auth can also
    switch its spans off at the source (`experimental.instrumentation.enabled: false`,
    `tracer.mjs:56-58`), an alternative D8 does not take.
  - Telemetry contracts: the auth contract and its mirror already allow `ERROR` log events
    (`packages/auth/src/telemetry/contract.ts:119`, `packages/authz/src/telemetry/contract.ts:149`);
    both derive `SAMPLING_EXEMPT_SIGNALS` from their `LOG_EVENTS` (auth `:264`, authz `:258`), while
    `packages/catalog/src/telemetry/contract.ts:332-341` keeps a hand list; the mirror test
    `packages/auth/src/telemetry/contract.test.ts:48-50` compares only `auth.*` spans, `tayzu.auth.*`
    metrics and `auth.security.*` log events.
  - `auth.rate_limit` (`packages/db/migrations/0004_rate_limit_table.sql`: `id`, `key`, `count`,
    `last_request`, unique `key`) is written by `tayzu_auth`
    (`0005_rate_limit_table_grants.sql:10`, which also grants `DELETE`), and nothing prunes it
    (`044` design `:1126-1129`, ticket `:1476`; `048` Q41, `048:858-860, 957`). Rate-limit windows
    are positive integers with no upper bound (`apps/api/src/config.ts:187-197`); the longest
    default is 86 400 s (`config.ts:142, 150-152`); no script declares a window variable.
    `RUNTIME_DATABASE_ROLES` (`packages/db/src/index.ts:31-37`) holds five roles; its tests are
    `run-migrations.int.test.ts:271, :305` and the drift test `runtime-database-roles.test.ts:149`.
    `SCRIPT_VARIABLES` is keyed by script file stem (`apps/api/scripts/script-config.ts:53-87`), the
    package scripts map to the stems (`apps/api/package.json:17-23`), and `db:migrate` has no entry:
    it reads only `MIGRATION_DATABASE_URL` (`packages/db/src/run-migrations.ts:24`).
  - The Cerbos production configuration is tested equal to the local one except the audit backend
    (`packages/authz/src/config.test.ts:59-66`).
  - The DAST scan imports only `openapi/catalog.openapi.json` (`scripts/ci/dast.sh:48, 253, 322`)
    with one exclusion, `DELETE /v1/organization` (`scripts/ci/dast-exclusions.json`), which matches
    nothing today: the path exists only in `openapi/identity.openapi.json:43`, and
    `scripts/ci/dast-openapi.ts:109-111` skips absent paths silently. The scan runs with the mount
    switch on (`dast.sh:192`); the identity document has 13 paths and 15 operations
    (`openapi/identity.openapi.json:7-154`).
  - The TDD path guard counts `*.test.ts`, `*.test.tsx`, `*.int.test.ts`, `*/__fixtures__/*`,
    `*/test/fixtures/*`, the e2e specs and `apps/web/e2e/fixtures/*` as tests
    (`.claude/hooks/tdd-path-guard.sh:12-15`), so every IaC test of this change is a Vitest file or a
    fixture, and the guard is unchanged (Q22).
  - `docs/security/secrets.md` drifts from this design and from `048`: `:24` (`DATABASE_URL` as what
    `db:migrate` reads), `:96-108` and `:105-106` (`tayzu_migrator` "provisioned by `046`'s IaC",
    against D4), `:111-113` (four runtime roles, against five), step 2 of the change procedure
    (`:503-505`), and the class of `OTEL_EXPORTER_OTLP_*_HEADERS` (Secret in the Inventory `:31`,
    Sensitive in the job tables `:375, :424`; the Inventory is authoritative).
- **Gate inventory.** The 81 gates of the 2026-11-27 inventory, re-read on 2026-11-30 after `048`
  closed the code of 14 of them (`048:871-872`). Ids below (A1 to K4) are the inventory's. Two
  corrections: the Cerbos sidecar belongs only to the backfill and reconcile jobs (`043:3679-3683`,
  `docs/security/secrets.md:263-267`), not to purge, reversal or warning (`secrets.md:374, 426`);
  G4 is no longer a conflict (D14). Code still missing at the start of this change: I2 (DAST of the
  identity document) and the prune of `auth.rate_limit`.
- **Task 1.1** (2026-12-04): the VCDM Mode A pre-assessment and the drift-check. Its blocking and
  human questions were answered as Q41 to Q52; its non-blocking gaps (N3 to N26) and the drift items
  are folded into the decisions below as orchestrator fixes.
- **Task 1.2** (2026-12-04): the tool pins and the facts the design left to it. The pins (version or
  digest, publisher, license, date, advisory check, how CI runs each, and the release checksums) are
  in `docs/security/dependencies.md` "Infrastructure and CI tools (`046`)"; the Checkov and collector
  digests are in `scripts/ci/Dockerfile.images`. Its human questions were answered as Q53 to Q57.
  One fact per line, with its source:
  - **Node images for task 2.1** (root `Dockerfile`, not `scripts/ci/Dockerfile.images`): build
    `node:22.23.5-trixie-slim@sha256:68c76cfad89921b927eae28ba21407475e29d0ce450afcdbe70c1532db042b64`
    (2026-11-11; the tag now points at a 2026-11-24 rebuild, under 14 days old;
    <https://github.com/docker-library/repo-info/commits/master/repos/node/remote/22.23.5-trixie-slim.md>,
    <https://nodejs.org/dist/index.json>); runtime
    `gcr.io/distroless/nodejs22-debian13:nonroot@sha256:df9874dc88ade797f8d64afe03815591fc71eb3d8d4a86bf2bda04275b21dab1`
    (2026-12-05, moved on 2026-12-19 from `f991e86a…` of 2026-11-22 for the libssl3t64 3.5.10 fix once 14 days old, which task 2.7 had moved from `39c66687…` of 2026-11-12 for the libc6 fixes, Q64; Node v22.23.5, user 65532, entry point `/nodejs/bin/node`, no shell, npm or pnpm;
    `nodejs22-debian12` is deprecated; <https://gcr.io/v2/distroless/nodejs22-debian13/tags/list>).
  - **Scanner (Q48)**: Grype 0.122.1, not Trivy, because Trivy was compromised in March 2026
    (GHSA-69fq-xp46-6x23, CVE-2026-33634;
    <https://github.com/aquasecurity/trivy/security/advisories/GHSA-69fq-xp46-6x23>); Grype reads
    Syft SBOMs natively and fetches its database from `grype.anchore.io`, a host the `image` job
    needs (`grype/db/v6/distribution/client.go` at v0.122.1; <https://github.com/anchore/grype/releases>).
  - **State encryption (Q30)**: OpenTofu 1.13.9 has a native `azure_vault` key provider (with
    `pbkdf2`, `aws_kms`, `gcp_kms`, `openbao`, `external`), so D2 uses it; with an RSA key it calls
    Key Vault Encrypt and Decrypt, so the plan and apply identities need `keys/encrypt/action` and
    `keys/decrypt/action` on their environment's key (Key Vault Crypto User or a custom role)
    (<https://raw.githubusercontent.com/opentofu/opentofu/v1.13.9/website/docs/language/state/encryption.mdx>).
  - **Plan files (Q46)**: a `tofu plan -out` file is encrypted only if the `encryption` block has a
    `plan { ... enforced = true }` block next to `state { ... enforced = true }`
    (<https://opentofu.org/docs/language/state/encryption/>).
  - **Administrator password (Q41)**: `azurerm` 5.14.0 has `administrator_password_wo` and
    `administrator_password_wo_version`, and OpenTofu 1.11 and later stores write-only attributes as
    null, so D2's first branch applies; the value comes from an ephemeral source (`random_password`
    would need `hashicorp/random`, which the design does not name)
    (<https://raw.githubusercontent.com/hashicorp/terraform-provider-azurerm/v5.14.0/website/docs/r/postgresql_flexible_server.html.markdown>,
    <https://opentofu.org/docs/language/ephemerality/write-only-attributes/>).
  - **Key material in the state (Q41)**: `azurerm` 5.14.0 exports the ACS keys and connection
    strings, the Application Insights instrumentation key and connection string, and the Log
    Analytics shared keys (even with local authentication off), so ACS
    (`Microsoft.Communication/communicationServices@2026-03-18`, `location = "global"`,
    `dataLocation = "Europe"`, `disableLocalAuth = true`) and Application Insights
    (`Microsoft.Insights/components`, `DisableLocalAuth = true`) are declared through `azapi` with no
    key-bearing `response_export_values`, and the workspace shared keys stay a residual (Risks)
    (<https://learn.microsoft.com/en-us/azure/templates/microsoft.communication/communicationservices>,
    <https://learn.microsoft.com/en-us/azure/azure-monitor/app/azure-ad-authentication>,
    <https://raw.githubusercontent.com/Azure/terraform-provider-azapi/v2.14.0/docs/resources/resource.md>).
  - **Database SKU**: `GP_Standard_D2ds_v5`, which the `azurerm` 5.14.0 validator accepts with
    `version = "18"`
    (<https://raw.githubusercontent.com/hashicorp/terraform-provider-azurerm/v5.14.0/internal/services/postgres/validate/flexible_server_sku_name.go>).
  - **WAF rule sets**: `Microsoft_DefaultRuleSet` 2.2 (OWASP CRS 3.3.4, action `Block`) and
    `Microsoft_BotManagerRuleSet` 1.1; `azurerm` 5.14.0 documents DRS up to 2.1 but only rejects
    versions below 1.1, so 2.2 falls back to 2.1 if the API rejects it
    (<https://learn.microsoft.com/en-us/azure/web-application-firewall/afds/waf-front-door-drs>).
  - **Container Apps logs**: `logs_destination = "azure-monitor"` with a diagnostic setting sends
    the resource-specific `ContainerAppConsoleLogs` and `ContainerAppSystemLogs`; `log-analytics`
    would wire the workspace through its shared key, against Q41
    (<https://learn.microsoft.com/en-us/azure/container-apps/log-options>).
  - **Front Door logs**: Front Door Premium has no resource-specific table; its
    `FrontDoorAccessLog`, `FrontDoorHealthProbeLog` and `FrontDoorWebApplicationFirewallLog` go to
    `AzureDiagnostics` (Q56) (<https://learn.microsoft.com/en-us/azure/frontdoor/monitor-front-door-reference>).
  - **Key Vault logs**: `AZKVAuditLogs` (category `AuditEvent`) and
    `AZKVPolicyEvaluationDetailsLogs`, resource-specific with
    `log_analytics_destination_type = "Dedicated"`
    (<https://learn.microsoft.com/en-us/azure/key-vault/general/monitor-key-vault-reference>).
  - **Application Insights and Activity Log tables**: `AppTraces`, `AppExceptions`, `AppRequests`,
    `AppDependencies`, `AppMetrics` and `AzureActivity`; an Analytics-plan table allows 4 to 730
    days interactive and up to 4 383 days total, so 365/730 is valid on every table above
    (<https://learn.microsoft.com/en-us/azure/azure-monitor/logs/data-retention-configure>).
  - **Job actions**: `microsoft.app/jobs/read` and `microsoft.app/jobs/start/action`, plus
    `microsoft.app/jobs/executions/read` to wait for an execution's terminal state (D9)
    (<https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/compute>).
  - **ACS send with an Entra token**: `Microsoft.Communication` has no data actions; the only set
    Microsoft documents is `CommunicationServices/Read`, `CommunicationServices/Write` and
    `EmailServices/write`, and the built-in Communication and Email Service Owner grants every
    Communication and Email operation, so no built-in role is that narrow (Q55)
    (<https://learn.microsoft.com/en-us/azure/communication-services/quickstarts/email/send-email-smtp/smtp-authentication>,
    <https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/integration>).
  - **`pnpm deploy` (D7)**: pnpm 10 needs `--legacy` without `injectWorkspacePackages`, so the
    command is `pnpm deploy --legacy --filter @tayzu/api --prod /out`; with no `files` field, tests
    and fixtures are trimmed through `.dockerignore` (<https://pnpm.io/10.x/cli/deploy>).
  - **Checkov 3.4.6**: `--external-checks-dir` loads YAML custom policies (it also runs any `.py` in
    that directory, so `infra/__fixtures__/checkov/` holds YAML only), and `--var-file` works with
    `-d infra`, `*.tfvars.json` included
    (<https://raw.githubusercontent.com/bridgecrewio/checkov/3.4.6/checkov/common/util/ext_argument_parser.py>).
  - **State lease (N6)**: no lease-only data action exists (Lease Blob needs `blobs/write`), so the
    plan identity under Storage Blob Data Reader runs `tofu plan -lock=false`
    (<https://learn.microsoft.com/en-us/rest/api/storageservices/lease-blob>).
  - **Private Link origin (N8)**: confirmed: the API app `external_enabled = true`, the collector
    `false` (amended by Q67: `true`, restricted by IP to the Container Apps and Cloud Shell subnets), and `public_network_access = "Disabled"` on the environment, which private endpoints
    require; the private endpoint connection is approved by hand
    (<https://learn.microsoft.com/en-us/azure/container-apps/how-to-integrate-with-azure-front-door>,
    <https://learn.microsoft.com/en-us/azure/container-apps/networking>).
  - **Cloud Shell VNET isolation (Q47)**: a container subnet delegated to
    `Microsoft.ContainerInstance/containerGroups`, a relay namespace with a private endpoint and
    `privatelink.servicebus.windows.net`, a storage account with default-deny network rules, all in
    one resource group and the VNET's region; the tenant's Azure Container Instance Service principal
    needs Network Contributor on the VNET and Contributor on the relay, which the apply identity's
    RBAC condition must allow (<https://learn.microsoft.com/en-us/azure/cloud-shell/vnet/deployment>,
    <https://raw.githubusercontent.com/Azure/azure-quickstart-templates/master/demos/cloud-shell-vnet/azuredeploy.json>).
  - **Collector exporter (D8)**: in contrib 0.165.0 the exporter is `azure_monitor` (renamed from
    `azuremonitor`, beta), authenticates with a managed identity through the `azure_auth`
    extension, has no `retry_on_failure`, and has a `sending_queue` that is off by default (Q56)
    (<https://raw.githubusercontent.com/open-telemetry/opentelemetry-collector-contrib/v0.165.0/exporter/azuremonitorexporter/metadata.yaml>).
  - **Collector self-telemetry (Q44)**: `service::telemetry::metrics::readers` with a periodic OTLP
    exporter; documented names `otelcol_exporter_send_failed_{spans,log_records,metric_points}`,
    `otelcol_exporter_queue_size`, `otelcol_exporter_queue_capacity`, `otelcol_receiver_refused_*`,
    with no `_total` suffix since 0.152.0, and no `otelcol_processor_refused_*` (Q56)
    (<https://opentelemetry.io/docs/collector/internal-telemetry/>).
  - **Region (Q53)**: North Europe offers PostgreSQL 18 GA
    (<https://learn.microsoft.com/en-us/azure/postgresql/configure-maintain/concepts-supported-versions>),
    Intel with SSD v3 to v6 (so `D2ds_v5` and `_v6`), same-zone HA and geo-redundant backup, no
    Burstable tier, and zone-redundant HA marked `$`, "new zone-redundant HA deployments are
    temporarily blocked", like West Europe
    (<https://learn.microsoft.com/en-us/azure/postgresql/overview#azure-regions>).
  - **Same-zone fallback**: the portal and CLI (`--allow-same-zone`) can fall back to a same-zone
    standby and migrate to zone-redundant later, but the ARM schema offers only
    `highAvailability.mode` `Disabled`, `SameZone` or `ZoneRedundant`, so the IaC declares
    `SameZone`
    (<https://learn.microsoft.com/en-us/azure/postgresql/high-availability/concepts-high-availability>,
    <https://learn.microsoft.com/en-us/azure/templates/microsoft.dbforpostgresql/flexibleservers?pivots=deployment-language-bicep>).
  - **HA SLA and exceptions**: zone-redundant HA 99.99 %, same-zone HA 99.95 %, no HA 99.9 %
    (<https://learn.microsoft.com/en-us/azure/reliability/reliability-postgresql-flexible-server>);
    an exception is a "Service and subscription limits" support request
    (<https://learn.microsoft.com/en-us/azure/postgresql/troubleshoot/how-to-resolve-capacity-errors>).
  - **The rest of North Europe**: three availability zones, paired with West Europe
    (<https://learn.microsoft.com/en-us/azure/reliability/regions-list>); Cloud Shell VNET isolation
    (<https://learn.microsoft.com/en-us/azure/cloud-shell/vnet/overview>); Front Door Private Link
    origins (<https://learn.microsoft.com/en-us/azure/frontdoor/private-link#region-availability>);
    workload-profiles environments
    (<https://learn.microsoft.com/en-us/azure/container-apps/workload-profiles-overview>) and jobs
    (<https://learn.microsoft.com/en-us/azure/container-apps/jobs>); 365/730 retention with no
    regional exception (data-retention page above).
  - **ACS Email lifecycle (Q57)**: ACS is created in a geography (Europe), so the region does not
    matter to it, but Microsoft lists ACS Email as retired: migration before 2028-09-30, onboarding
    of retiring services limited since 2026-10-23, security and critical fixes only
    (<https://learn.microsoft.com/en-us/azure/communication-services/acs-retirement-and-breaking-changes-guide>,
    <https://learn.microsoft.com/en-us/azure/communication-services/concepts/privacy>).
  - **Not verified by task 1.2**, each to fill at pin time by the task named or a `049` gate:
    (1) the action list of Communication and Email Service Owner, to fill at pin time (task 7.3),
    and whether the Q55 role is enough for the REST/SDK send path, a `049` gate; (2) a
    resource-specific PostgreSQL log table, to fill at pin time (task 8.2), else `AzureDiagnostics`
    (<https://learn.microsoft.com/en-us/azure/postgresql/monitor/concepts-logging>); (3) whether
    `azapi` 2.14.0's schema accepts `communicationServices@2026-03-18`, and the
    `Microsoft.Insights/components` API version, to fill at pin time (tasks 1.4 and 5.4, by
    `tofu validate`); (4) whether the Front Door API accepts DRS 2.2, a `049` gate (first plan and
    apply; fallback 2.1); (5) Front Door Private Link in the chosen region: verified for North
    Europe (above); (6) whether a Storage Blob Data Reader identity can `tofu init` and
    `tofu plan -lock=false`, a `049` gate; (7) whether to pin Grype's database (offline import),
    to fill at pin time (task 2.6); (8) whether the Cloud Shell storage account needs shared-key
    access: yes, Cloud Shell mounts the share with the account key (filled by task 5.6, Q78;
    <https://learn.microsoft.com/en-us/azure/cloud-shell/vnet/deployment>); (9) the signatures of the OpenTofu
    sums file, TFLint's keyless signature and Grype's sigstore bundle, not verified, as for
    gitleaks, to fill at pin time if tasks 1.4 or 2.6 verify them; (10) the lock file's `h1:`
    hashes, to fill at pin time (task 1.4, `tofu providers lock`).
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
  code that CI checks on every change, so that `049` runs `apply` and rehearses, and changes the IaC
  only to fix a finding of the rehearsal.
- Every invariant that can be checked without Azure is a red-green test: workflow text tests,
  Vitest tests over the JSON manifests (against the telemetry contracts, the scripts' declared
  variables and the secrets inventory), Vitest tests that run Checkov with the platform's own
  policies over `infra/`, the image smoke test, the image vulnerability scan and the collector test.
- Every Azure-only verification is a step of the rehearsal runbook with the evidence to record
  ("Gates handed to `049`").

**Non-Goals:**

- Any `apply`, any Azure login from CI or from an agent session, the rehearsal, the mount switch and
  the release (`049`, D15).
- Redis and BullMQ workers (`004`); SLOs, error budgets and dashboards, including the deny-rate
  view of `tayzu.authz.decisions` (`016`, Q16); the FQDN egress allowlist and #47 (tickets);
  wrapping the break-glass CLIs in jobs (closed by `045` Q155).
- Image signing and provenance (ticket); the image vulnerability scan is in scope (Q48).
- Any Cerbos policy change.

## Decisions

### D1. One OpenTofu root, two environments, data in JSON (Q2, Q3; Q21, Q23)

- Layout: `infra/` holds the root (`versions.tf`, `backend.tf`, `encryption.tf`, `main.tf`,
  `variables.tf`, `outputs.tf`), modules under `infra/modules/` (`network`, `edge`, `containers`,
  `database`, `vault`, `identities`, `email`, `monitoring`, `alerts`, `budget`, `operator`), the
  platform's own Checkov policies under `infra/__fixtures__/checkov/` (D2), and the data the HCL
  reads with `jsondecode(file(...))`: `infra/environments/<env>.tfvars.json` (one per environment),
  `infra/workloads.json` (every app and job: command, plain variables, Key Vault secret names,
  schedule, sidecar, replica bounds), `infra/alerts/alerts.json` with one `.kql` file per alert, and
  `infra/retention.json` (the tables of D10 and their retention).
- Why JSON for the data (Q23): Vitest tests read it natively, with no HCL parser and no new
  dependency, and compare it with TypeScript sources of truth (the scripts' declared variables,
  the telemetry contracts, the secrets inventory). The HCL holds only resources.
- Environment differences are variables only: region, HA, replica ceilings, WAF thresholds, the
  Defender toggle (D16), the Activity Log export toggle (D10, Q45) and `workload_secrets_ready`
  (D5, N10). Values that must not be committed (the public host name, the notification addresses,
  the budget amounts, the Visma Connect client id) are required variables with no default, supplied
  in `049` as GitHub environment variables (`TF_VAR_*`); the address and budget variables are
  `sensitive = true` (N5).
- Region (Q3, Q53): one EU region for every resource, **North Europe** (`northeurope`), chosen by
  the human after task 1.2 found PostgreSQL 18 GA and every other service there (Context).
- _Alternatives_: one root per environment (duplication drift, rejected by Q2); HCL `.tfvars`
  (needs a parser in tests); OpenTofu workspaces (state per workspace, but hides the environment
  from file-level review).

### D2. State, encryption and static checks (ADR-0027 points 1, 2, 4; Q22, Q24, Q30, Q41)

- **Backend.** `azurerm` with `use_azuread_auth = true`, partial configuration supplied by the
  workflow, with **one state container and one state-encryption key per environment** (Q41). The
  storage account is part of the bootstrap the human creates once (Q1), so it is not in this root;
  `docs/security/secrets.md` records its required controls (N6): shared-key access disabled,
  Entra-only, blob versioning and soft delete, TLS 1.2, a `CanNotDelete` lock, no human data role on
  the state containers (break-glass only through PIM), the apply identity with write rights on its
  environment's container only, and the plan identity either under Storage Blob Data Reader with
  `tofu plan -lock=false` or, if the pinned release cannot plan without a lease, recorded as able to
  write the state (task 1.2 records which). The bootstrap key vault has purge protection, a
  `CanNotDelete` lock and a key backup.
- **State encryption** (Q30): an `encryption` block enforcing encryption for state and plan files
  with no fallback to plaintext. Key provider preference: a native Azure Key Vault key provider if
  the pinned OpenTofu release has one; otherwise the `external` key provider running a checked-in
  script that reads a key from the bootstrap key vault through the OIDC login; otherwise `pbkdf2`
  with a passphrase kept in the bootstrap key vault and read the same way, its parameters recorded
  in `docs/security/crypto-inventory.md`. Never a GitHub secret. Task 1.2 records which providers
  the pinned release offers.
- **What the state holds** (Q41): as little key material as the providers allow. The Log Analytics
  workspace has local (shared-key) authentication off; the ACS resource and the Application Insights
  component are declared through `azapi` with no key-bearing response exported (through `azurerm`
  only if task 1.2 shows the pinned provider stores no key); the PostgreSQL administrator password
  is a write-only argument, or, if the pinned provider and OpenTofu have none, a placeholder that the
  operator resets out of band after the first apply, under `ignore_changes`. Every key that still
  lands in the state is listed as a residual in `secrets.md`, and a `049` step inspects one
  decrypted state for key material.
- **CI checks** (`scripts/ci/infra-check.sh`, a new `infra` job in `ci.yml` and a step in
  `scripts/ci/local.sh`): `tofu fmt -check -recursive`, `tofu init -backend=false` and
  `tofu validate`, TFLint with the `azurerm` ruleset (Q24; the ruleset pinned and its checksum
  verified, N15), and Checkov over `infra/` with its built-in checks and the platform's own
  policies, run once per environment variables file, with committed skips, each with a reason.
  Tools are run from images pinned by digest or binaries verified by SHA-256, the way
  `scripts/ci/gitleaks.sh` does, never through third-party wrapper actions; their pins live in
  `scripts/ci/Dockerfile.images` where Dependabot can read them. `package.json`'s `packageManager`
  gains pnpm's `+sha512` hash (N15).
- **Static invariant tests** (Q22): two Vitest layers, both inside what the TDD guard already
  counts as tests (`.claude/hooks/tdd-path-guard.sh:12-15`):
  - **Manifest tests** over the JSON files of D1 (`apps/api/src/infra-environments.test.ts`,
    `infra-workloads.test.ts`, `infra-alerts.test.ts`, `infra-secrets.test.ts`), which compare them
    with the TypeScript sources of truth.
  - **Checkov policy tests**: one Vitest file per invariant family (for example
    `apps/api/src/infra-network.test.ts`) runs the pinned Checkov over `infra/` with
    `--external-checks-dir infra/__fixtures__/checkov` and each environment's `--var-file`, through
    a shared helper under `apps/api/src/__fixtures__/`, and asserts zero failed checks for its policy
    ids. The custom policies are YAML attribute or connection-graph checks with ids
    `TAYZU_<AREA>_<NNN>` (`NET`, `EDGE`, `DB`, `KV`, `ACR`, `APP`, `ID`, `ACS`, `MON`, `SUB`, `OPS`).
    The `test-writer` writes the policy and the test; the `implementer` writes the HCL. A test fails
    with an explicit message, never a skip, when the pinned Checkov cannot run.
  - So that Checkov can see them, invariant-bearing arguments are literals or plain variables in the
    HCL; values the HCL derives from the JSON manifests (job containers, schedules, sidecars) are
    asserted by the manifest tests instead. What only a plan computes is the residual of Risks.
- **Reference**: "all changes validated by policy-as-code" (`idp-reference-architecture-azure.md`
  L182, report statement).

### D3. Ingress: Front Door Premium with WAF over Private Link (Q5, Q6; Q25, Q34, Q51)

- Front Door Premium, one endpoint, a custom domain on the Visma-owned subdomain with a Front
  Door managed certificate and `minimum_tls_version = TLS12`; the DNS zone in Azure DNS, delegated
  by the human (`049`).
- Route and origin (N7): an HTTPS-only route with an HTTP-to-HTTPS redirect,
  `forwarding_protocol = HttpsOnly` with the origin certificate name check on,
  `link_to_default_domain = false` (the `*.azurefd.net` default domain serves nothing), and a fixed
  `origin_host_header` equal to the API app's host name, so a spoofed `Host` cannot reach another app.
- WAF policy in **prevention** mode with `request_body_check` on: the Microsoft default rule set and
  the bot manager rule set at the versions task 1.2 records, and custom rate-limit rules keyed on
  the socket address: a global rule (1 000 requests per minute per address) and a stricter rule for
  the hashed assets and root build files (300 per minute), closing D4 and ADR-0025's open item;
  values are per-environment variables, tuned in `049` under load (Q34).
- Origin (Q25): the Container Apps environment is **internal** (workload profiles environment,
  Consumption profile) and Front Door reaches it through **Private Link**, so the environment has
  no public endpoint at all. Inside it (N8), the API app's ingress has `external_enabled = true`,
  which in an internal environment accepts traffic from the environment's VNET (the Private Link
  path) and nothing public; the collector's also has `external_enabled = true`, restricted by IP to the Container Apps and
  Cloud Shell subnets (Q67); task
  1.2 confirms this reading against Microsoft's guidance. The alternative, a public environment
  restricted to the `AzureFrontDoor.Backend` service tag plus an `X-Azure-FDID` check, leaves a
  public endpoint and puts the check in configuration; rejected. If `azurerm` lacks a property,
  `azapi` fills it (ADR-0027). The Private Link connection is approved in `049`.
- **`openspec/project.md` §7** (Q51): `:113` says the app has "ingress externo"; with this design
  Front Door Premium is the external ingress and the app is internal behind it over Private Link.
  Task 4.6 edits that line and records the amendment in ADR-0029.
- Proxy trust (`048` D2): `TRUST_PROXY_HOPS=2` (Front Door, then the environment's ingress) and
  `TRUST_PROXY_CIDRS` = the environment's infrastructure subnet, derived in HCL from the subnet
  resource. Whether the Private Link source addresses fall inside that subnet is verified in `049`
  with a spoofed `X-Forwarded-For` (gate D3).
- `002:619-622` rejected Front Door for Phase 1 rate limiting of the API; that decision stands for
  the application limiters, which remain the primary per-principal and per-email limits. The WAF is
  an outer, coarse layer (D6 of the inventory, issue #48).

### D4. Network, database and Key Vault (Q7, Q8, Q41, Q45)

- One VNET per environment with subnets for the Container Apps infrastructure, the database
  (delegated to `Microsoft.DBforPostgreSQL/flexibleServers`), private endpoints and the operator
  path (D17); private DNS zones for the database and the vault linked to the VNET.
- **Network security groups** (N11): the database subnet accepts 5432 only from the Container Apps
  subnet and the operator path; the private-endpoint subnet accepts 443 only from the same two.
- **PostgreSQL Flexible Server** in North Europe (Q53): major 18 (ADR-0024), General Purpose (Q7;
  the SKU is a variable, `GP_Standard_D2ds_v5` from task 1.2), private access,
  `public_network_access_enabled = false`,
  `require_secure_transport = on`, `azure.extensions = PG_TRGM` (B4), `log_connections` and
  `log_disconnections` on (Q45), `backup_retention_days = 7` (B5),
  `geo_redundant_backup_enabled = false` (Q7, keeps `docs/security/data-retention.md:263-271`
  true), and high availability in production only, declared explicitly as **same-zone**
  (`high_availability.mode = "SameZone"`, Q53), because North Europe blocks new zone-redundant
  deployments; zone-redundant HA is left to `049`, which retries it or files a support exception and
  switches through a reviewed IaC change when it is available (Risks). Entra authentication on
  with a PIM group as Entra administrator; password authentication on, because the runtime roles
  connect with passwords. The administrator password follows D2 "What the state holds" (Q41).
- **Roles** (B1, B3): no database role is created by the IaC (data-plane work). `0003`, `0006`,
  `0013`, `0017` and `0018` create roles, and `0006` creates `tayzu_migrator` itself, so the
  rehearsal runbook has the server administrator pre-create `tayzu_migrator` with `CREATEROLE` and
  `CREATE` on the database through the operator path (D17) before the first migration (Risks:
  `CREATEROLE` on Flexible Server). Role passwords are at least 128-bit random values created in the
  operator path and never pasted into a chat, ticket or terminal history (N22).
- **Key Vault**: RBAC authorization, purge protection, 90-day soft delete, public network access
  disabled, a private endpoint. Secrets are named by the IaC (in `workloads.json`) but their values
  are set out of band under PIM through the operator path in `049`; no `azurerm_key_vault_secret`
  resource exists, so no application secret value is created by the IaC (the state's residuals are
  D2's list). Container apps use versionless secret references, so a rotation is picked up by a new
  revision.
- **Locks** (N24): the workspace, the vault and the database server get `CanNotDelete` locks, set
  in the bootstrap by the human (the apply identity cannot remove them).
- _Alternatives_ (Q8): public endpoints with firewall rules; a public vault with RBAC. Both rejected.

### D5. Workload and pipeline identities and roles (A13, C1, C4; `048` C1; Q39, Q42, Q46)

- One user-assigned managed identity per workload: `api`, `otel-collector`, `migrate`, `backfill`,
  `reconcile`, `reversal`, `purge`, `purge-warning`, `rate-limit-prune`. Each gets `AcrPull` on the
  registry and `Key Vault Secrets User` **scoped to each secret it declares**, never to the vault.
  The secret-scoped assignments and the apps and jobs that need them are created only when the
  per-environment variable `workload_secrets_ready` is true (default `false`, N10), so the first
  apply builds the network, the data stores and the vault, and `049` flips it after setting the
  secret values.
- **Registry** (Q39): Azure Container Registry Standard with a public endpoint, because
  GitHub-hosted runners push to it; admin user and anonymous pull off, so it accepts only Entra
  tokens. Push only through the pipeline's federated release identity (`AcrPush`, its one push
  assignment); pull only through the workloads' managed identities (`AcrPull`). The residual is in
  Risks.
- **Email** (C1, Q55): a custom role definition, `Tayzu ACS Email Sender`, holding only
  `Microsoft.Communication/CommunicationServices/Read`,
  `Microsoft.Communication/CommunicationServices/Write` and
  `Microsoft.Communication/EmailServices/write`, the only set Microsoft documents for sending with an
  Entra identity (no built-in role is that narrow: Communication and Email Service Owner grants every
  Communication and Email operation; Context), assignable only at the one sending ACS resource. The
  residual, that `CommunicationServices/Write` can change the ACS resource itself, is in Risks and
  `secrets.md`; `049` verifies that the role is enough for the REST/SDK send path. It is assigned to
  the identities of the API and the warning job (the only
  workloads that declare `ACS_ENDPOINT`, `apps/api/scripts/script-config.ts`; the purge job declares
  only `PURGE_DATABASE_URL`) and to the operator PIM group (a group object id variable; the
  `recover:admin-mfa` CLI uses the operator group).
- **Maintenance** (C4 item 4): a custom role allowing only to read and start jobs
  (`Microsoft.App/jobs/read`, `Microsoft.App/jobs/start/action`; task 1.2 confirms the names),
  assigned at the scope of the three jobs to the maintenance workflow's federated identity.
  Whether a start can override command, args or image (A8) is a `049` rehearsal step.
- **Pipeline** (Q46), three identities, each federated only to its own GitHub environment:
  - the **plan** identity (Reader on the environment's resource group and the state access of D2)
    to `repo:<owner>/<repo>:environment:plan-<env>`;
  - the **apply** identity (Contributor on the resource group and Role Based Access Control
    Administrator with a condition that limits it to the roles this root assigns, to principals of
    type `ServicePrincipal`, excludes the plan and apply identities' object ids, and allows the
    release and maintenance identities only their one role each, `AcrPush` on the registry and the
    maintenance job-start role (Q75), allows the tenant's Azure Container Instance service principal
    only the three roles of D17 (Q79), and allows type `Group` only for the operator group and only
    its roles of D5 and D17 (Q80)) to `environment:deploy-<env>`;
  - the **release** identity (`AcrPush` and write on the environment's container apps and jobs
    only) to `environment:release-<env>`.
  The identities, their federated credentials and the subscription role assignments that let the
  apply identity work are part of the bootstrap the human does by hand (Q1) and are recorded in
  `secrets.md`; the IaC declares everything below them, including the release identity's `AcrPush`
  and the maintenance identity's job-start role, whose principal ids it reads from the required,
  uncommitted root variables `release_identity_principal_id` and
  `maintenance_identity_principal_id`, set in `049` as `TF_VAR_*` of the `plan-<env>` and
  `deploy-<env>` environments (Q76). The residual (Contributor plus identity
  assignment can run an image under a workload identity) is in Risks and `secrets.md`.
- **Plan approval** (Q42): the plan identity can decrypt the state, and the agent acts with the
  owner's account, so `plan-sandbox` and `plan-production` require the Q12 second human (named
  before `049`, Q49) as
  reviewer with "prevent self-review" on, like the `deploy-*` and `release-*` environments.
- No workload identity holds Owner, Contributor, User Access Administrator or a role-assignment
  role; a Checkov policy test asserts it (D2).

### D6. Container Apps: the API, the collector and the jobs (A1, A6, H1, H2, G10; Q11; Q26, Q33, Q44)

- **Environment**: internal, workload profiles, peer-to-peer (mTLS) encryption between apps on
  (N12), logs to the workspace (D10).
- **API app**: its ingress serves only the environment's VNET (D3, N8), used by the Private Link
  origin; `minReplicas 1` (`openspec/project.md:113`), `maxReplicas` 3 in production and 2 in the
  sandbox (Q33: two replicas let `049` exercise the shared limiters); the replica ceiling is
  recorded in `docs/security/attack-surfaces.md` with the per-replica budgets of the `/v1` limiter
  and the SPA fallback (D10 of the inventory). Liveness and startup probes on `GET /healthz`.
  Containers: the application image (command default) and the Cerbos sidecar image (D7) bound to
  loopback only (Q50); `CERBOS_ADDRESS` points at loopback.
- **Collector app** (Q26, Q44): one internal app, `minReplicas 1`, `maxReplicas 1` (kept at one, the
  loss of which D11 alerts on), with its own identity, receiving OTLP/HTTP on the environment-only
  HTTPS ingress, reachable from the VNET only (`external_enabled = true` inside the internal
  environment, IP security restrictions admitting the Container Apps and Cloud Shell subnets, Q67);
  every app and job sets `OTEL_EXPORTER_OTLP_ENDPOINT`
  to it. A central collector rather than a sidecar per workload, because jobs scale to zero and a
  sidecar would face the same completion question as the Cerbos sidecar (A7).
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
  so `apply` changes infrastructure and the pipeline changes images, always by digest (D9, Q28).

### D7. Images (A9, J2; Q10; Q27, Q48, Q50)

- **Application image** (`Dockerfile`, multi-stage): a build stage on the pinned Node 22 image runs
  `pnpm install --frozen-lockfile`, builds `@tayzu/web`, and runs
  `pnpm deploy --legacy --filter @tayzu/api --prod /out` (task 1.2: pnpm 10 needs `--legacy`
  without `injectWorkspacePackages`); a runtime stage on a distroless Node 22 image (Q27; the
  alternative is `node:22-bookworm-slim`) copies `/out` and the web `dist`, sets `WEB_DIST_DIR`,
  runs as the non-root user, and starts `node --import tsx src/main.ts`; each job's command is
  `node --import tsx scripts/<job>.ts`, and `db:migrate` runs from the `@tayzu/db` package inside
  `/out`. `tsx` becomes an exact runtime dependency of `@tayzu/api` (Q10); its `esbuild` install
  script stays blocked (`pnpm-workspace.yaml`), which the smoke test proves harmless.
  `.dockerignore` excludes `.env*`, `.git`, tests' artifacts and `node_modules`.
- **Cerbos sidecar image** (`config/cerbos/Dockerfile`, Q27): `FROM` the Cerbos digest already
  pinned in CI, with `policies/` and `config/cerbos.production.yaml` copied in, running as a
  non-root user (N14), built in the same pipeline run as the application image, so the API revision
  and every job sidecar run the policy bundle of the same commit (J2) with no volume.
  `config/cerbos.production.yaml` binds `127.0.0.1:3592` (HTTP) and `127.0.0.1:3593` (gRPC) (Q50),
  and the equality rule of `packages/authz/src/config.test.ts:59-66` gains the listen addresses as
  the only other allowed difference. This is engine configuration, not a policy: no Checkpoint 3
  (`048` Q15).
- **CI**: an `image` job builds both, runs `scripts/ci/image-smoke.sh` against the local stack (the
  PostgreSQL service and the sidecar image), runs Syft over each image (`scripts/ci/syft.sh` gains a
  source argument, since it scans `dir:.` only), and fails, with no SKIP, when Syft cannot run
  (N14). The red step of tasks 2.2, 2.4 and 2.5 is the Vitest text test
  `apps/api/src/image-smoke-script.test.ts`; `image-smoke.sh` itself is reviewed in the PR (b6).
- **Vulnerability scan** (Q48): Grype 0.122.1, chosen in task 1.2 over Trivy (Context) and run
  from a checksum-verified binary, scans each image's SBOM in the `image` job and fails on a high or
  critical finding that has a fixed version, with waivers through the audited waiver path of
  `docs/security/dependencies.md:212`. The job reaches `grype.anchore.io` for the vulnerability
  database.
- **Dependabot**: `.github/dependabot.yml:36-39` already covers `/` and `/scripts/ci`, whose
  `Dockerfile.images` now carries the Checkov and collector digests (the comment at `:34-35` says
  so, task 1.2). The `terraform` ecosystem for `/infra` and the `docker` directories
  `/config/cerbos` and the collector's are added by the tasks that create those directories (1.4,
  2.2 and 3.1), because Dependabot reports an error for a directory that does not exist.
- **TLS**: the image trusts Node's bundled roots; whether they verify the Azure server certificate
  under `sslmode=verify-full` is a `049` step (A3).

### D8. Telemetry path: our own collector (G1, G2, G3, G5; Q9; `048` Q40; Q43, Q44)

- `config/otel-collector/config.yaml` for the contrib collector pinned by digest. Pipelines:
  - **traces**: `memory_limiter` → `transform` (Q43, deny by default: for every span whose
    instrumentation scope name does not start with `@tayzu/`, set the status message to empty and
    keep `error.type`) → `filter` (drop span events named `exception` of those spans) → `attributes`
    (delete `client.address`, `url.query`, and the older `http.client_ip` and `net.sock.peer.addr`
    if present) → `batch`. This covers `better-auth` (`1.7.7`) and
    `@opentelemetry/instrumentation-pg` (Context) and any instrumentation added later, and amends
    `048` Q40, which named only Better Auth.
  - **logs**: `memory_limiter` → `transform` (Q95: copy each record's OTLP event name, when not
    empty, into the attribute `event.name`, because the `azure_monitor` exporter writes only the
    record's attributes to `AppTraces.Properties` and drops the event name) → `batch`, with no
    filter and no sampler.
  - **metrics**: `memory_limiter` → `batch`, with no filter and no sampler. Counters and
    histograms arrive with delta temporality (Q100): the workloads' OTLP metric exporter prefers
    delta, and so does the collector's reader of its own metrics, because the `azure_monitor`
    exporter writes each point's value to `AppMetrics` as it comes and the alert queries sum
    the points of a window.
  - No sampler at all in `046`: G2 holds by construction, and the test of D15 fails if a future
    processor drops an exempt name.
- **Exporter**: the contrib `azure_monitor` exporter (renamed from `azuremonitor`, beta and
  maintained in contrib 0.165.0, task 1.2) to a workspace-based Application Insights resource. It
  has no `retry_on_failure`, only `sending_queue`, which is off by default, so the configuration
  enables `sending_queue` explicitly with persistent storage: the `file_storage` extension on a
  volume of the collector app (Q44 as amended by Q56). Its connection string, an ingestion key of
  the Application Insights resource, is a Key Vault secret like every other (Q26): the operator
  copies it into the vault out of band in `049`, and the collector app reads it as a Key Vault
  reference through its own identity, whose `Key Vault Secrets User` assignment is scoped to that
  one secret. There is no container-secret exception; the value is never in the IaC, and with the
  component declared as D2 "What the state holds" says, not in the state either.
- **Self-telemetry** (Q44, Q56): the collector's documented own metrics
  (`otelcol_exporter_send_failed_{spans,log_records,metric_points}` and the exporter queue size,
  `otelcol_exporter_queue_size` against `otelcol_exporter_queue_capacity`) are exported to the
  workspace through `service::telemetry::metrics::readers` with a periodic OTLP exporter (task 1.2)
  and alerted (D11). No `otelcol_processor_refused_*` metric is documented, so none is used.
- **Tests** use the same file plus an overlay fixture that replaces the exporter with the file
  exporter (the collector merges several `--config` files).
- Cerbos's decision log (G3) and every container's stdout reach the workspace through the Container
  Apps environment's log destination (`azure-monitor` with a diagnostic setting, D10); Front Door
  access and WAF logs (G5) through a diagnostic setting.
- _Alternative_: Better Auth's own switch (`experimental.instrumentation.enabled: false`) would
  remove its spans entirely and leaves `instrumentation-pg` unsolved; not taken.
- **Reference**: the collector as "the telemetry router and policy engine" that redacts sensitive
  fields and drops logs (`observability-for-platform-engineers.md` L164-L166, L214-L224, report
  statement); alerts as code (same, L214-L224). `building-the-sovereign-idp.md` L676-L692 prefers
  self-hosted Prometheus and Grafana; the project's choice of Azure Monitor (`openspec/project.md:52`)
  wins (§22).

### D9. The deployment workflow (A2, J1, J3; Q12; Q28, Q29, Q42, Q46, Q49)

- `.github/workflows/deploy.yml`, `permissions: contents: read` at the top, `id-token: write` only
  on jobs that log in, every action pinned by SHA (the `azure/login` pin of
  `identity-maintenance.yml:76-81` reused), `actions/checkout` with `persist-credentials: false`
  (N5), no `${{ inputs.* }}` or `github.event.*` inside `run:`, a concurrency group per environment.
  Jobs that hold an OIDC token run no checkout-and-setup step (`./.github/actions/setup`) and no
  repository script beyond the reviewed workflow text; the images are built only inside
  `docker build` (b7). The identity client ids come from environment-scoped `vars.*`, since they are
  identifiers, not secrets (b8).
- **Inert until enabled** (Q29): every job that reaches Azure has
  `if: vars.TAYZU_DEPLOY_ENABLED == 'true'`; `049` sets the variable.
- **Plan** (Q46): on `pull_request` touching `infra/**`, and as the first job of a dispatch, in
  environment `plan-<env>` (Q42: the second human as reviewer, "prevent self-review" on) with the
  plan identity: `tofu plan -out` with the environment's variables; the job summary is the masked
  `tofu plan` output only, never `tofu show -json` (N5). On a dispatch the encrypted plan file is
  uploaded as a short-lived artifact.
- **Apply** on `workflow_dispatch` with an environment choice, from the default branch only, in
  environment `deploy-<env>` (the second human as required reviewer, "prevent self-review" on, Q12):
  the apply identity downloads the artifact and applies **exactly that plan file**, so what the
  reviewer approved is what runs.
- **Release** in environment `release-<env>` with the release identity: build and push both images
  tagged by commit SHA; `az containerapp job update` of `tayzu-migrate` to the new image's
  `@sha256:` digest, `az containerapp job start`, and wait for the execution's terminal state,
  failing the release on anything but success (J1, B1); then update the jobs' images, then the API
  (`az containerapp update`, `openspec/project.md:56`), every update by `@sha256:` digest (N3), then
  a smoke request through Front Door. Migrations run as an ACA job because the GitHub runner cannot
  reach the private database (Q28).
- **GitHub settings** (N4), human steps recorded in the release checklist: the `plan-*`, `deploy-*`
  and `release-*` environments with the second human as reviewer and "prevent self-review"; the
  deployment branches of `deploy-*`, `release-*` and `plan-production` limited to `master` (Q118);
  administrator bypass off;
  each identity's federated subject bound to its own environment; the repository variables.
- `CODEOWNERS` gains `/infra/**`, `/config/**`, `/Dockerfile` and `/.dockerignore` with the current
  owner (task 1.4). No second human exists yet (Q49): adding that person to every `CODEOWNERS` entry
  and as reviewer of the `plan-*`, `deploy-*`, `release-*` and `identity-maintenance` environments is
  task 1.5, which stays open in `046`; `046` merges with it open, and naming that person is the first
  gate of `049`. Nothing in `046` needs that person: its CI and offline checks run without one, and
  the deployment workflow stays inert. Until that person exists, "prevent self-review" (Q12, Q42)
  means no plan or apply can be approved, so `vars.TAYZU_DEPLOY_ENABLED` stays unset.
- **Reference**: plan reviewed before the approved apply ("simulation before apply",
  `idp-reference-architecture-azure.md` L572-L594, report statement; the use of `tofu plan` for it
  is an inference).

### D10. Log Analytics, retention and diagnostics (G4, G5; `048` Q4; Q38, Q41, Q45)

- One workspace per environment, default retention 365 days, local (shared-key) authentication off
  (Q41). The tables that hold security and audit logs, the decision log, ingress and WAF logs,
  container logs and the Activity Log are declared with `azurerm_log_analytics_workspace_table`
  from `infra/retention.json`, 365 days interactive and 730 days total (Q38: "archive to 24 months"
  read as 24 months in total). Their names, recorded by task 1.2 (Context): `AppTraces`,
  `AppExceptions`, `AppRequests`, `AppDependencies` and `AppMetrics` (Application Insights);
  `ContainerAppConsoleLogs` and `ContainerAppSystemLogs` (the environment, resource-specific);
  `AZKVAuditLogs` (Key Vault); `AzureActivity`; `AzureDiagnostics` (Front Door, below); and the
  PostgreSQL log table (resource-specific if one exists, otherwise `AzureDiagnostics`; to fill at
  pin time). Every table named by a query in `infra/alerts/*.kql` or in
  `docs/security/incident-log-export.md` is in that list, which a manifest test checks.
- **`AzureDiagnostics`, the Front Door exception** (Q56, amends Q45): Front Door Premium has no
  resource-specific table, so its access, health-probe and WAF logs go to `AzureDiagnostics`, which
  gets 365/730 too. That table is shared by every resource that writes in Azure Diagnostics mode, so
  only Front Door (and the database server, if it has no resource-specific table) send there.
- **Diagnostic settings** (Q45) for Front Door, the Container Apps environment, the database server
  and the key vault, all to the workspace, each with its required categories (not only the
  setting's existence), in resource-specific tables wherever the resource offers them
  (`log_analytics_destination_type = "Dedicated"`): Front Door `FrontDoorAccessLog`,
  `FrontDoorHealthProbeLog` and `FrontDoorWebApplicationFirewallLog` (to `AzureDiagnostics`, above),
  Key Vault `AuditEvent`, PostgreSQL server logs (with the connection logging of D4), and the
  environment's `ContainerAppConsoleLogs` and `ContainerAppSystemLogs`. The environment uses
  `logs_destination = "azure-monitor"`, which sends its logs through that diagnostic setting;
  `log-analytics` would wire the workspace through its shared key, against Q41.
- **Activity Log** (Q45): a subscription diagnostic setting sends the categories Administrative,
  Security, Policy and Alert to the workspace, behind `activity_log_export_enabled` (default `true`,
  the Q35 pattern, so a Visma landing-zone export can replace it).
- **Reference**: retention enforced by policy (`building-the-sovereign-idp.md` L909-L930, report
  statement; setting it as IaC is the project's D14).

### D11. Alerts, action group and budget (G7 to G13; Q11, Q13, Q16; Q32, Q44)

- One action group per environment emailing the owner and the Visma GSOC channel, both addresses
  supplied as sensitive variables (never committed). Scheduled query rules (v2) read
  `infra/alerts/alerts.json` and the `.kql` files; metric alerts cover platform health and the
  collector. The mapping is the table under "Observability contract".
- **Collector loss** (Q44, amends Q32 and Q33): Sev 1 alerts on the collector app not running or
  restarting, and on no telemetry from the API's `service.name` for 15 minutes while its revision
  runs (an absence alert that does not depend on the collector's own telemetry); Sev 1 on the
  collector's send failures (`otelcol_exporter_send_failed_*`), Sev 2 on a growing queue
  (`otelcol_exporter_queue_size`); no `otelcol_processor_refused_*` metric is documented, so none is
  alerted (Q56).
- A Vitest test reads the manifest and the queries and fails on any telemetry name that the
  contract modules do not declare (`packages/catalog/src/telemetry/`,
  `packages/auth/src/telemetry/contract.ts`, `identity-contract.ts`,
  `packages/authz/src/telemetry/contract.ts`; the collector's own `otelcol_*` metrics and Azure
  platform metrics are a separate, listed allowlist), and on any alerting gate without an alert.
  Whether each query runs against the real tables is a `049` step: no Kusto parser runs offline.
- A monthly consumption budget per subscription with 50, 80 and 100 % actual and 100 % forecast
  notifications to the action group; the amount is a sensitive variable supplied in `049` (Q11).
- **Reference**: platform teams observe their own infrastructure (`observability-for-platform-engineers.md`
  L116-L120, report statement), hence the platform-health alerts.

### D12. Prune of `auth.rate_limit` (`048` Q41; Q15; Q31) — migration `0018` (⛔ Checkpoint 3)

- **Role** (Q31, the pattern of `0013` and `0017`): migration `0018_rate_limit_prune_role` creates
  `tayzu_rate_limit_prune` guarded with `createrole_self_grant` cleared,
  `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, no password;
  `GRANT USAGE ON SCHEMA auth`; `GRANT SELECT (id, last_request) ON auth.rate_limit`;
  `GRANT DELETE ON auth.rate_limit`; nothing else. No table, column or index changes. The down
  script revokes the grants and leaves the role, which is cluster-wide (the `0017` precedent, `048`
  Q38). `RUNTIME_DATABASE_ROLES` (`packages/db/src/index.ts:31`) gains the role, so `db:migrate`
  refuses it (`048` D1). _Alternative_: run the job as `tayzu_auth`, which already holds `DELETE`
  (`0005:10`), with no migration: rejected, because the job would then hold every auth table.
- **Job**: `apps/api/scripts/prune-rate-limit-job.ts`, package script `auth:prune-rate-limit`,
  daily ACA job. In `script-config.ts` it declares only `RATE_LIMIT_PRUNE_DATABASE_URL`; its entry
  point refuses to start without telemetry (`045` Q178), as the warning job's does (b5), and it
  refuses a `current_user` other than its role before any statement. It repeats
  `delete from auth.rate_limit where id in (select id from auth.rate_limit where last_request < now() - interval '7 days' limit 5000)`
  until a statement deletes fewer than 5 000 rows or 200 statements have run (one million rows per
  run), then flushes telemetry. A run that stops at the statement cap records the outcome `capped`
  (N16).
- **Prune age and the window bound**: seven days, fixed in code and exported by `@tayzu/auth`.
  `loadConfig` refuses any rate-limit or cap window above it, naming only the variable (b4: no
  script declares a window variable, so the rule lives in `config.ts` and `config.test.ts` only);
  every default is at most 86 400 s, so no current configuration changes.
- No index on `last_request`: every consume updates it, and an index would make each update
  non-HOT on the hottest table; a daily prune keeps the table bounded, so a sequential scan per
  batch is accepted (Risks).

### D13. DAST of the identity document (I2; Q19)

- `scripts/ci/dast-openapi.ts` already converts a document with the exclusions; `dast.sh` runs it
  for `openapi/identity.openapi.json` too and runs a second `zap-api-scan.py` pass over the result,
  and `scripts/ci/dast-coverage.ts` reads both message files. The seed (`scripts/ci/zap-seed.ts`)
  creates a target user, and the converted document sets every `{user}` path parameter's example to
  that user, so the scan targets it and never the scanning admin (N17). The exclusions list then
  holds only operations that cannot be targeted safely (task 11.1 lists them from the document, for
  example credential revocation of the seeding credential), each with its reason and the covering
  test; `PUT /v1/users/{user}/status` and `POST /v1/users/{user}/mfa/reset` are scanned against the
  target user. The existing `DELETE /v1/organization` exclusion becomes effective once the identity
  document is scanned (Context), and the converter fails, instead of skipping silently, on an
  exclusion that matches no operation. The scan runs against a throwaway tenant of the local CI stack
  with the non-sending sender (`dast.sh:192` area).

### D14. Docs and runbooks (B7, G6, E5, K1 to K4; Q14; Q36, Q51; N13, N19 to N22)

- New `docs/release/first-release-checklist.md` and `docs/release/rehearsal-runbook.md` (the
  gates of "Gates handed to `049`", each with the evidence to record, the person and the order,
  ending with the production mount switch, Q18); `apps/api/src/release-checklist.test.ts` reads the
  checklist and asserts every gate id once.
- New `docs/security/incident-log-export.md` (G6): the KQL export of a tenant's or an actor's
  security events, with the 48-hour estimate (Q14) and a field for the time `049` measures.
- `docs/operations/postgresql-major-upgrade.md` (B7, ADR-0024:70-72): backup first, rehearsal on a
  copy, rollback path.
- `docs/security/secrets.md`: the state-file controls (ADR-0027:44-46, N6), the bootstrap identities
  and the Q46 residual, the per-workload secret table, `RATE_LIMIT_PRUNE_DATABASE_URL`, the
  collector's ingestion connection string as a Key Vault secret read by the collector's identity,
  rows for the state key or passphrase, the PostgreSQL administrator password, and the ACS and Log
  Analytics keys even if unused (N22), the state residuals of Q41, and the drift of Context
  (`:24`, `:96-108`, `:105-106`, `:111-113`, step 2 at `:503-505`, the headers' class). The
  role-rotation runbook (`:505-508`) names `tayzu_migrator` as the role that sets the runtime roles'
  passwords (Risks).
- `docs/security/crypto-inventory.md` (N13): Front Door TLS and its managed certificate, the origin
  leg, the OTLP legs, state and plan encryption (with the `pbkdf2` parameters if used), and the
  platform-managed encryption at rest.
- `docs/security/attack-surfaces.md` (N21): rows for the registry's public endpoint, the state
  account's and bootstrap vault's public endpoints, the deploy workflow's `pull_request` and
  `workflow_dispatch` entry points, the Application Insights ingestion endpoint and the Front Door
  default domain (off).
- `docs/security/data-retention.md`: retention `:379-397` becomes 12 months interactive plus archive
  to 24 months; the 48-hour export estimate is kept with Q14's measurement note; the kill switch
  also drops the pre-purge warnings of its window, so the operator considers pausing the purge job
  (`048:851-853`, E5); the rate-limit prune as the retention of `auth.rate_limit`.
- Repoint every live first-deployment `010` reference to `046` or `049` (K1, issue #40; every hit
  of the grep in task 12.5, most in `docs/architecture/system-diagram.md`), leaving archived designs
  untouched.
- `docs/architecture/system-diagram.md`: the current state line (`:8`) and every Azure component of
  this change as declared-not-deployed (K3 completes in `049`), including the state storage account
  and the bootstrap vault, Azure DNS and the private DNS zones, the action group to the owner and the
  GSOC, Defender for Cloud, the second human, the operator path, the workloads' Entra token arrows,
  and its PNG export (N20); guarded by `apps/api/src/system-diagram.test.ts`.
- ADRs (Q36): **0005** Azure Container Apps hosting (the missing ADR of `openspec/project.md:55`,
  issue #44); **0029** Front Door Premium with WAF over Private Link, with the amendment of
  `openspec/project.md:113` (Q51); **0030** the telemetry path through a pinned collector; **0031**
  one image, `tsx` at runtime, images outside OpenTofu, migrations as a job and the three pipeline
  identities.

### D15. Testing strategy

- **Workflow text tests**: the reader of `identity-maintenance-workflow.test.ts` and the
  `parseYaml` of `ci-e2e-workflow.test.ts:137` are extracted now into one shared helper under
  `apps/api/src/__fixtures__/`, which `deploy-workflow.test.ts` and `ci-infra-workflow.test.ts`
  reuse; the maintenance test is extended.
- **Manifest tests** (Vitest, `apps/api/src/infra-*.test.ts`): environments, workloads versus
  `script-config.ts` and `docs/security/secrets.md`, alerts versus the contracts, table retention,
  no secret values.
- **Checkov policy tests** (Vitest, D2): `apps/api/src/infra-network.test.ts`, `infra-edge.test.ts`,
  `infra-database.test.ts`, `infra-vault.test.ts`, `infra-registry.test.ts`,
  `infra-containers.test.ts`, `infra-identities.test.ts`, `infra-email.test.ts`,
  `infra-monitoring.test.ts`, `infra-subscription.test.ts` and `infra-operator.test.ts`, each with
  its `TAYZU_*` policies, and `infra-state.test.ts`, text rules over `backend.tf` and
  `encryption.tf`, which Checkov does not inspect (`infra-containers.test.ts` likewise holds a text
  rule for `lifecycle.ignore_changes`).
- **Image tests**: `dockerfile.test.ts` (text rules), `image-smoke-script.test.ts` (the red step of
  `image-smoke.sh`, b6) and the image scan of Q48 in CI.
- **Collector test**: `apps/api/src/otel-collector.int.test.ts` starts the pinned collector image
  with the production configuration and the file-exporter overlay, sends spans, logs and metrics
  with the SDK exporters the API already depends on, and also drives the real API once (a forced
  adapter error through a broken auth pool, and a value-bearing PostgreSQL error carrying a marker,
  Q43) to check the rule end to end.
- **Prune group**: unit and integration tests as `048` group 12 did; `otel-smoke-check` drives the
  new names once.
- The `observability-auditor` runs after groups 3 and 10.

### D16. Defender for Cloud and subscription-level settings (A12; Q35, Q45)

Defender for Cloud plans for Key Vault, open-source relational databases, Resource Manager and
storage are declared at subscription scope behind `var.defender_plans_enabled` (default `true`).
Subscription-level resources (the plans, the Activity Log diagnostic setting and the budget) are
the only resources outside the environment's resource group; the apply identity's bootstrap rights
include them.

### D17. The operator path: Cloud Shell with VNET isolation (A11; Q47)

Azure Cloud Shell with VNET isolation is declared in the root: its container subnet (delegated to
container instances), its relay namespace reached through a private endpoint, and its storage
account with public access off. Only the PIM operator group may use it, with personal Entra
accounts. Resolved shapes (Q78 to Q81), all in the `operator` module: an `azurerm_network_profile`
on the Cloud Shell subnet; the relay namespace declared through `azapi` (`Microsoft.Relay/namespaces`,
Standard, no `response_export_values`, so its keys never reach the state, Q82) with a private
endpoint (subresource `namespace`) in the private-endpoint subnet and `privatelink.servicebus.windows.net` linked to the
VNET; the storage account declared through `azapi` (`Microsoft.Storage/storageAccounts`, no
`response_export_values`, so its keys never reach the state, Q81) with public network access
disabled, default-deny network rules with no bypass, HTTPS only, TLS 1.2, ZRS and shared key on
(Cloud Shell mounts the share with the account key, Q78), its file share and file-share soft delete,
and a private endpoint (subresource `file`) with `privatelink.file.core.windows.net` linked to the
VNET. The tenant's Azure Container Instance service principal, whose object id comes from the
required, uncommitted root variable `container_instance_principal_object_id` (Q79), holds Network
Contributor on the VNET and on the network profile and Contributor on the relay; the operator group
holds Reader on the network profile and on the relay and Storage Account Key Operator Service Role
on the storage account (Q80), and no other principal holds a role on them. `049` verifies that the
share mounts over the private endpoint (fallback: Microsoft's service-endpoint template) and that
the operator group's set is enough (the fallback is recorded). `049` uses it to set the Key Vault values, pre-create `tayzu_migrator`, set the role
passwords (N22), and run the bootstrap CLI and `recover:admin-mfa`. The database and
private-endpoint NSGs admit it (D4). Exact resource shapes are recorded by task 1.2.

### D18. Agent harness deny rules (Q52)

Defense in depth for ADR-0027's "nothing is applied from a laptop or from an agent session": a
_(setup)_ task adds deny rules to `.claude/settings.json` so that the Claude harness refuses
`tofu apply`, `tofu destroy`, `az login`, and `gh api` calls on `pending_deployments` or
environment approvals. The human approved this explicitly in chat on 2026-12-04.

### D19. The orphan-marker check (Q96)

Azure log search alerts scan at most two days of data, even when the query says `ago(15d)`, and
`window_duration` and `query_time_range_override` stop at `P2D`
(<https://learn.microsoft.com/en-us/azure/azure-monitor/alerts/alerts-create-log-alert-rule>,
"Override query time range"). The warning job emits `catalog.audit.org_deletion_marker_seen` 24 to
48 hours before the purge, up to 13 days after `catalog.audit.org_deletion_requested`, so an alert
rule cannot join the two, and a two-day join would page on every legitimate deletion. A daily job
does the join instead:

- **Job**: `apps/api/scripts/orphan-marker-check-job.ts`, package script
  `identity:orphan-marker-check`, daily ACA job `tayzu-orphan-marker-check` in `infra/workloads.json`.
  It has no database access. Its entry point refuses to start without telemetry, as the warning
  job's does. In `script-config.ts` it declares only `ORPHAN_CHECK_WORKSPACE_ID`, the workspace's
  customer id, which is configuration, not a secret.
- **Queries**: two fixed KQL texts, with no input interpolated, sent to the Log Analytics query API
  (`https://api.loganalytics.azure.com/v1/workspaces/<id>/query`, timespan `P16D`) with a token for
  `https://api.loganalytics.azure.com/.default` from `@azure/identity`'s managed identity credential
  (already a dependency; no new one). The first lists the distinct tenant ids of
  `catalog.audit.org_deletion_marker_seen` in `AppTraces` over the last 26 hours, the second those
  of `catalog.audit.org_deletion_requested` over the last 15 days, both by
  `Properties["event.name"]` (Q95). The job subtracts the second set from the first in code, so the
  rule is unit-tested offline; 15 days covers the longest legitimate gap (13 days) plus the 26-hour
  overlap of a daily run.
- **Output**: one `catalog.security.org_deletion_orphan_marker` (ERROR, `tayzu.tenant.id`) per orphan
  tenant, the run counter with its outcome, and one span. A failed query records `failed` and the
  job exits non-zero.
- **Untrusted response**: the body is parsed into null-prototype objects, `__proto__`,
  `constructor` and `prototype` are rejected at every depth, the row count is capped at 10 000 and
  every tenant id is checked against the tenant-id format before any event is emitted; no response
  text, workspace id or token reaches a signal or an error.
- **Identity and role**: a user-assigned identity for the job, holding the custom role
  `Tayzu Orphan Marker Reader` (`Microsoft.OperationalInsights/workspaces/read`,
  `Microsoft.OperationalInsights/workspaces/query/read` and
  `Microsoft.OperationalInsights/workspaces/query/AppTraces/read`, assignable only at the workspace,
  id `uuidv5("url", "https://tayzu.dev/<environment>/role/orphan-marker-reader")` as Q93 requires),
  so it reads `AppTraces` and no other table. The apply identity's condition lists the new role id
  (`secrets.md`, Q93). `049` checks that the role runs the query and is refused on another table.
- **Alerts** (D11): the event, any, Sev 1; the job's missed run (no succeeded execution in 26 hours)
  and any failed execution, Sev 1, from the platform job execution status.
- **Residual**: an `org_deletion_requested` event lost on its way to the workspace (a collector
  outage longer than its queue) makes a legitimate deletion look orphaned; the page is then a false
  positive that the operator resolves from the database (Risks).

## Observability contract

Names follow `001`'s rules. New Tayzu names exist only for the prune job (D12) and the orphan-marker check (D19, Q96; declared in
`packages/auth/src/telemetry/identity-contract.ts`); everything else uses
names already declared, the collector's own `otelcol_*` metrics, or Azure platform metrics.

### Spans

| Span name | When | Required attributes | Conditional attributes |
| --- | --- | --- | --- |
| `auth.rate_limit.prune` | one per job run, `INTERNAL`, tracer `@tayzu/auth` | none | `error.type` (`internal`) on failure |
| `identity.organization.orphan_marker_check` | one per check run, `INTERNAL`, the identity tracer (D19, Q96) | none | `error.type` (`query_failed`) on failure |

### Metrics

| Instrument | Type, unit | Attributes | Purpose |
| --- | --- | --- | --- |
| `tayzu.auth.rate_limit.pruned` | Counter, `{record}` | none | Records deleted by the prune job |
| `tayzu.auth.rate_limit.prune_runs` | Counter, `{run}` | `tayzu.auth.rate_limit.prune.outcome` (`completed`\|`capped`\|`failed`) | Prune runs, for the missed-run, capped-run and failed-run alerts |
| `tayzu.identity.orphan_marker_checks` | Counter, `{run}` | `tayzu.identity.orphan_marker_check.outcome` (`completed`\|`failed`) | Orphan-marker check runs (D19, Q96) |

### Log events

| Event name | Severity | Attributes | Purpose |
| --- | --- | --- | --- |
| `auth.rate_limit.prune_completed` | INFO | none | A run finished; its absence for 26 hours is an alert |
| `auth.rate_limit.prune_failed` | ERROR | `error.type` (`internal`) | A run failed; the alert |
| `catalog.security.org_deletion_orphan_marker` | ERROR | `tayzu.tenant.id` | A deletion marker the warning job saw has no `catalog.audit.org_deletion_requested` for the tenant in the last 15 days (D19, Q96); the alert |

Declared in `packages/auth/src/telemetry/contract.ts` and its mirror
`packages/authz/src/telemetry/contract.ts` (the mirror test's predicate,
`contract.test.ts:48-50`, is widened to `auth.rate_limit.*`, or the prune names are asserted
explicitly). **Forbidden**: any key, count per key, address, client id or SQL text. **Sampling
exemption**: both events are exempt through `SAMPLING_EXEMPT_SIGNALS`, which both modules derive
from their `LOG_EVENTS` (auth `:264`, authz `:258`); the two counters, like the T5b counters of the
catalog's hand list (`packages/catalog/src/telemetry/contract.ts:332-341`), are exempt because the
collector samples and drops no metric (D8), which the collector test asserts; with every
`auth.security.*`, `catalog.audit.*`, `catalog.security.*` event and `identity.internal_error`
(`001`, `048:739-743`).

### Collector processing rules (D8)

| Rule | Applies to | Effect |
| --- | --- | --- |
| Strip error text (Q43) | every span whose scope name does not start with `@tayzu/` | status message emptied, `error.type` kept; `exception` span events dropped (amends `048` Q40) |
| Delete addresses and queries | every span | `client.address`, `url.query`, `http.client_ip`, `net.sock.peer.addr` deleted (G1) |
| No sampling, no drop | logs, metrics, every span not matched above | exported unchanged (G2) |
| Delta temporality (Q100) | counters and histograms of every workload and of the collector's own metrics | exported as deltas at the source (`temporalityPreference: delta` in `apps/api/src/telemetry.ts`, `temporality_preference: delta` on the collector's self-metrics reader); the collector converts nothing; up-down counters and gauges stay as they are |
| Event name (Q95) | every log record with a non-empty event name | the event name copied into the attribute `event.name`, which the alert queries read as `Properties["event.name"]`; every other field and attribute unchanged |
| Resource attributes | every signal | `service.name` and `deployment.environment.name` from the workload (D6) |
| Delivery (Q44, Q56) | the exporter | `sending_queue` enabled explicitly with persistent `file_storage` (the `azure_monitor` exporter has no `retry_on_failure`); self-metrics exported |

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
| G10 (`045`, `048`) | `catalog.security.org_deletion_orphan_marker`, emitted by the daily check of D19 for a `catalog.audit.org_deletion_marker_seen` with no `catalog.audit.org_deletion_requested` for the tenant in the last 15 days (Q96) | any orphan marker | 1 |
| G10 (Q96) | orphan-marker check job: no succeeded execution in 26 h; any failed execution | platform job execution status | 1 |
| G10 | `catalog.security.org_deletion_warning_failed` / `tayzu.identity.org_deletion_warnings{outcome=failed}` | any | 1 |
| G10 | warning job: no succeeded execution in 26 h; any failed execution | platform job execution status | 1 |
| G10 (`045`, recommended) | `catalog.security.org_deletion_failed`, `org_deletion_notice_failed`, `org_deletion_cancel_refused`, `tayzu.identity.org_deletions{outcome=failed}` | any | 1 |
| H2 | purge job: any failed execution | platform job execution status | 1 |
| Q41 of `048` | prune job: no `auth.rate_limit.prune_completed` in 26 h; any `auth.rate_limit.prune_failed` | as stated | 2 |
| N16 | prune job: `tayzu.auth.rate_limit.prune_runs{outcome=capped}` | any run that reaches the statement cap | 2 |
| G11 (`044`) | `auth.security.login_failed`, `auth.security.rate_limited`, `catalog.security.authz_denied` and the other `auth.security.*` / `catalog.security.*` denials | volume per name | 2 |
| G12 | `identity.internal_error`, `tayzu.authz.errors` | any in 5 min | 1 |
| G13 | `auth.security.active_organization_rejected` | repeated for one actor in 15 min | 2 |
| D8 | `tayzu.web.csp_violations` by `tayzu.web.csp.directive` | trend only, spike over the 2-day baseline, the longest a log search alert scans (Q97; spoofable, ADR-0026) | 3 |
| Q44 | collector app not running or restarting | platform replica and restart metrics | 1 |
| Q44 | no telemetry from the API's `service.name` for 15 min while its revision runs | absence over the traces and metrics tables | 1 |
| Q44, Q56 | `otelcol_exporter_send_failed_*` | any in 15 min | 1 |
| Q44, Q56 | `otelcol_exporter_queue_size` (against `otelcol_exporter_queue_capacity`) | above threshold for 15 min | 2 |
| Platform | API revision restarts or failed provisioning; database CPU, storage and connections; Key Vault availability and denied requests; Front Door origin health | metric thresholds | 2 |

Not alerted: the deny-rate of `tayzu.authz.decisions` (dashboard, `016`, Q16); credential hygiene
(`043:3727`, no declared signal: ticket).

## Security considerations (SSA SEC01-SEC16 mapping)

| Section | Applies | Posture in `046` | Left to `049` |
| --- | --- | --- | --- |
| SEC01 Diagram | Yes | Every Azure component, trust zone and arrow of D3 to D9 and D17 in `system-diagram.md`, with the state storage, the bootstrap vault, DNS, the action group, Defender, the second human and the operator path, marked declared-not-deployed, with a PNG export (D14) | Marked current after apply |
| SEC02 Attack surfaces | Yes | One public application endpoint (Front Door, default domain off, HTTPS only, fixed origin host); environment internal; database and vault private behind NSGs; the WAF with body inspection; the public registry, state, bootstrap vault, ingestion and workflow entry points recorded (N21); per-replica budgets recorded | Header check (D5), TLS scan (D1), the negative tests from outside (N26) |
| SEC03 Access control | Yes | No policy change; secret-scoped vault roles gated by `workload_secrets_ready`; maintenance role scoped to three jobs; plan, apply and release identities split, the RBAC Administrator condition restricted (Q46); reviewed plan environments (Q42); the operator path only for the PIM group (Q47) | PIM groups and access review (C6) |
| SEC04 Password storage | N/A | Unchanged (`048` D5) | — |
| SEC05 Cryptography | Yes | TLS 1.2 minimum at the edge, HTTPS-only origin with a name check, peer-to-peer encryption inside the environment, TLS required by the database, state and plan encryption with one key per environment (D2), recorded in `crypto-inventory.md` (N13) | `verify-full` against the real server (A3) |
| SEC06 Misuse | Yes | WAF managed, body and rate-limit rules (D3); the prune bounds `auth.rate_limit` (D12) | Thresholds tuned under load; I5 |
| SEC07 Dependencies | Yes | `tsx` at runtime; OpenTofu, providers, TFLint and its ruleset, Checkov, the collector, the image scanner and base images pinned under the 14-day rule, recorded in `dependencies.md`; pnpm pinned with its hash; Dependabot extended; SBOM and a failing vulnerability scan per image (Q48) | — |
| SEC08 File upload | N/A | No upload | — |
| SEC09 Secrets in code | Yes | No secret value in IaC, variables or manifests (spec test); `.dockerignore` excludes `.env*`; gitleaks covers `infra/`; `persist-credentials: false`; masked plan summaries only | — |
| SEC10 Secret management | Yes | Key Vault references for every workload, the collector's ingestion string included (Q26); the state holds as little key material as possible and its residuals are listed (Q41); state controls and the Q46 residual in `secrets.md` | Values set out of band through the operator path; a decrypted state inspected; C2 rotation rehearsed |
| SEC11 Phishing | Partial | ACS with a dedicated domain, a single sender, tracking off, SPF, DKIM and a DMARC policy of `quarantine` or `reject` as code (N25) | Records verified (E1) |
| SEC12 Testing | Yes | Manifest, Checkov policy, workflow, image, scan and collector tests; DAST of the identity document against the seeded target user (D13) | DAST against the deployed sandbox (I1, I3) |
| SEC13 Secure deployment | Yes | One reviewed pipeline, OIDC, SHA pins, the approved plan file applied exactly, releases by digest, migrations before the release, inert until enabled, harness deny rules for agents (Q52); the second human still to be named (Q49, task 1.5 open) | The second human named first; first apply; environment settings (N4) |
| SEC14 Infra permissions | Yes | Least-privilege identities, no broad workload roles, the email custom role, delete locks, the Activity Log exported; migration `0018` (Checkpoint 3) | Role assignments recorded from the real tenant |
| SEC15 Network and host | Yes | Private networking, NSGs on the data and endpoint subnets (N11), non-root distroless images, the Cerbos sidecar bound to loopback (Q50), no new listener | Egress allowlist stays a ticket (D9 of the inventory) |
| SEC16 Logging | Yes | Collector rules (Q43); collector loss alerted (Q44); Activity Log, required diagnostic categories and connection logging (Q45); 12 + 24 month retention on every queried table; alerts on every declared gate; prune names | KQL queries run; SOC hand-off measured (Q14); the absence alert fired once |

Training attestation (Q20) and the review of the previous year's open improvement items (`048` Q35)
are confirmed with the human in this change's full SSA in Mode B (task 13.3); the first SSA of the
deployed state is `049`'s.

## Gates handed to `049`

Each is a step of `docs/release/rehearsal-runbook.md` or `first-release-checklist.md` with its
evidence:

- **The second human (Q49), first, before the workflow is enabled or any `plan-*` or `deploy-*`
  run**: a second named human exists and is added as code owner on every `CODEOWNERS` entry and as
  reviewer of the `plan-*`, `deploy-*`, `release-*` and `identity-maintenance` environments (task
  1.5 closes). Until then, "prevent self-review" (Q12, Q42) means no plan or apply can be approved,
  so `vars.TAYZU_DEPLOY_ENABLED` stays unset.

- **Bootstrap (Q1, Q69)**: subscription, one resource group per environment (`tayzu-<environment>`,
  read by the root as a data source), one state container and state key per environment, the
  bootstrap key vault, the plan, apply, release and maintenance identities with their federated
  credentials, and the delete locks of D2 and D4; the human does it once and records it, with the
  evidence of the state-storage controls (N6).
- **First apply** of the sandbox, then of production, each from an approved plan file in its GitHub
  environment, with `workload_secrets_ready` false, then true after the secrets are set (N10);
  `TAYZU_DEPLOY_ENABLED` (only after the second-human gate), the environments and their settings
  (N4), required reviewers and branch rules (C4, C5, C6, Q12, Q42); DNS delegation and the managed certificate (Q6); the
  Front Door Private Link connection approved; the API's and the collector's ingress reading of N8
  confirmed.
- **Database Entra administrator (Q72)**: the server's Entra administrator is created with the
  operator group's object id and `principal_name = "tayzu-operators"`; the apply confirms whether the
  name must equal the group's display name in Entra, and the IaC is corrected if so.
- **Peer-to-peer encryption (Q71)**: after the first apply, a second plan shows no change to the
  environment, so `azurerm` does not reset `peerTrafficConfiguration.encryption.enabled`.
- **Collector delivery (Q44, Q56, Q65)**: real ingestion from the collector's managed identity
  through `azure_auth` with `DisableLocalAuth` on (Q65), and a short ingestion outage held by the
  `azure_monitor` exporter's persistent `sending_queue`. That exporter has no `retry_on_failure`,
  and the offline test of task 3.5 proves the queue and its `file_storage` with an `otlp_http`
  stand-in that retries, so whether `azure_monitor` re-sends a failed batch is recorded here; if it
  drops it, the residual and its fix are decided in `049`.
- **State (Q41)**: one decrypted state inspected for key material, and the PostgreSQL administrator
  password reset out of band if the provider had no write-only argument.
- **Database (B1 to B3, B6)**: `tayzu_migrator` pre-created through the operator path (Q47); the role
  passwords generated there at 128 bits or more, put in Key Vault and rotated once with the runbook
  (N22); a release proves `db:migrate` refuses the runtime URL; runtime roles are not superuser,
  owner or `BYPASSRLS`; the `_user` backfill and reconcile run.
- **Zone-redundant HA (Q53)**: production is applied with same-zone HA; `049` re-checks the North
  Europe row of the PostgreSQL region table on the day, retries zone-redundant HA, or files a
  "Service and subscription limits" support request for an exception, and switches through a
  reviewed IaC change when it is available; until then the 99.95 % same-zone SLA is recorded in the
  release checklist.
- **Jobs (A7, A8)**: a backfill run completes while its Cerbos sidecar runs, else the fallback; a
  maintenance start cannot override command, args or image, else the accepted-risk record and the
  custom-role ticket; whether `--env-vars` needs `--container-name` (edit of
  `identity-maintenance.yml` and its test if so); whether `--env-vars` merges with the
  template's environment or replaces it (Q86: a replacing start would drop the job's `env` and
  `secrets`, so the workflow would then pass them too, or the start is redesigned).
- **Email (C1, E1 to E4, Q55, Q57)**: first among the email steps, confirm that the subscription can
  still onboard ACS Email (Microsoft limits onboarding of retiring services since 2026-10-23);
  verify that the `Tayzu ACS Email Sender` custom role is enough to send over the REST/SDK path with
  an Entra token; a real ACS token once (`apps/api/scripts/acs-email-smoke.ts`); SPF,
  DKIM, DMARC; tracking off; the data location and Azure's retention of content and delivery logs
  recorded in `data-retention.md:437-445`.
- **Edge (D1 to D5, D8, D10)**: SSL Labs or `testssl.sh` and HSTS recorded in `dependencies.md:261-266`;
  the DNS DDoS state, including the parent DNS zone's posture, recorded (`:267-275`); the spoofed
  `X-Forwarded-For` test; the header check including `Reporting-Endpoints`; the replica ceiling and
  the per-replica budgets confirmed.
- **Negative tests from outside (N26)**: the vault, PostgreSQL and an anonymous registry pull are
  refused; a spoofed `Host` through Front Door does not reach the collector; the default domain
  serves nothing; the WAF blocks a test payload.
- **Identity (F1 to F5, F9, I3)**: the Visma Connect production client; the test-environment run
  (`sid` on `prompt=login`, `response_mode=query`, `nonce` echo, the session cookie at the
  callback, `exp - iat <= 300 s`, JWKS against real tokens); `typ: logout+jwt`; the `sid`/`sub`
  decision; the SSO and back-channel scans; the mount switch on in the sandbox after the evidence
  and on in production as the last release step (Q18), with `044` gates 1 and 3 explicit.
- **Telemetry (G1 to G6, Q40 of `048`, Q43 to Q45)**: a forced adapter error and a value-bearing
  PostgreSQL error show no third-party error text in Azure Monitor; no `client.address` or
  `url.query`; the decision log, ingress, PostgreSQL connection and Activity Log records arrive with
  the retention; the collector absence alert fired once by stopping the collector; every alert query
  runs and one test alert reaches the owner and the GSOC channel; the KQL export runbook is run and
  the time to the SOC measured and recorded (Q14).
- **Load and DAST (I1, I5)**: the I5 load test in the sandbox sets `PASSWORD_RESET_MIN_RESPONSE_MS`
  above the measured p99 and gives the evidence for the scrypt concurrency and shared-store tickets
  (`048:883-884`); ZAP against the deployed sandbox through Front Door.
- **Platform (A11, A12, C7, C8)**: the operator path used only by the PIM group (Q47); Defender for
  Cloud plans (D16); the bootstrap CLI once per environment under JIT with a second approver;
  break-glass and staff off-boarding adopted.
- **Release (J1, H1 to H3)**: migrations `0016` to `0018` before the release; the warning job runs
  before the purge job is enabled; the purge window confirmed; the full SSA of the deployed state.
- **The release workflow (tasks 9.1 to 9.5, Q109)**: an `az containerapp [job] update --yaml` from
  the `show` output, with the secrets and read-only fields removed, keeps every Key Vault secret
  reference and the managed identity on `tayzu-api` and every job, and is refused for no other
  field; the runner's `yq` is mikefarah v4; `download-artifact` v8.0.2 reads the artifact
  `upload-artifact` v7.0.1 wrote; `tofu apply` decrypts the plan file with the apply job's
  variables; the execution status names of `az containerapp job execution show` match the
  workflow's wait loop; `docker inspect` `RepoDigests` after the push is the digest ACR holds; the
  release identity's three roles (Q91) cover every call the release job makes; and `/healthz`
  answers through Front Door.
- **Not verified by task 1.2** (Context, its numbered list): the Front Door API accepts DRS 2.2 at
  the first plan and apply, else 2.1 is committed (4); the plan identity under Storage Blob Data
  Reader runs `tofu init` and `tofu plan -lock=false` (6); and every item the tasks named there did
  not fill at pin time (the Cloud Shell storage account's shared-key need (8) among them), each with
  its evidence.

## Risks / Trade-offs

- [Log search alerts scan at most two days (Q96, Q97)] → The orphan-marker join runs in a daily job
  (D19) instead of an alert rule, and the CSP trend compares against two days, not seven. A
  deletion request whose event never reached the workspace makes a legitimate deletion look
  orphaned; the Sev 1 page is then resolved by the operator from the database.
- [`CREATEROLE` on Flexible Server] → On PostgreSQL 16 and later a `CREATEROLE` role administers
  only the roles it created, and the server administrator is not a superuser. If `tayzu_migrator`
  creates the runtime roles, only it can set their passwords, so the rotation runbook names it;
  `0006` creating `tayzu_migrator` itself means it must be pre-created. Both are rehearsed first in
  `049`, before any other database step.
- [Static checks cannot see values computed only at plan time (Q22)] → Checkov reads the HCL and the
  variables files, not a plan: values that only a plan computes (resource ids in role scopes, the
  subnet range behind `TRUST_PROXY_CIDRS`, attributes the HCL builds from the JSON manifests, and
  whatever Azure accepts or rejects) are not seen. The manifest tests cover the JSON side; every
  other such value is verified in `049`'s rehearsal from the first plan and apply, and only such a
  finding lets `049` amend the IaC.
- [Key material left in the state (Q41)] → Some providers return keys as computed attributes. The
  state is encrypted with a key per environment, its readers are the plan and apply identities, the
  residual list is in `secrets.md`, and a decrypted state is inspected in `049`.
- [The plan identity can decrypt the state (Q42)] → Its environment needs the second human's
  approval with "prevent self-review", so neither the owner's account nor the agent acting with it
  can obtain the token alone. With no second human yet (Q49), no plan runs at all until `049`'s
  first gate.
- [Contributor plus identity assignment can run an image under a workload identity (Q46)] → The
  apply identity can still do it; it runs only on an approved plan file, and its RBAC Administrator
  condition cannot grant roles to people or to the pipeline's own identities. Recorded in
  `secrets.md`.
- [Deny-by-default error text (Q43)] → Third-party spans lose their status messages, so diagnosis
  relies on `error.type`, Tayzu's own spans and logs. Accepted: database and library error text can
  carry tenant data.
- [One collector replica (Q44, Q56)] → It is a single point of telemetry loss; the exporter's
  persistent sending queue absorbs short outages (the exporter has no retry setting of its own), and
  the absence and restart alerts page within 15 minutes.
- [Untested KQL] → The manifest test checks names only; every query is run in `049` before the
  release.
- [`pnpm deploy` and JIT packages] → Workspace packages export `./src/*.ts`; a missing file fails the
  image smoke test in CI, not production.
- [Distroless has no shell] → Probes are HTTP, commands are exec-form; debugging uses
  `az containerapp exec` only with a debug image, never in production.
- [Private Link origin and proxy trust] → If Front Door's Private Link source addresses are outside
  the infrastructure subnet, every request keys on one address; `049` verifies before the first
  user, and `TRUST_PROXY_CIDRS` is a variable.
- [WAF false positives on `/v1` JSON] → Prevention mode with body inspection can block legitimate
  requests; `049` runs the e2e suite and DAST through Front Door, and exclusions are committed with
  reasons.
- [Plan identity token on a pull request] → A pull request can change the workflow it runs; the
  `plan-<env>` environment needs the second human's approval before the token is issued, and the
  identity is read-only on Azure resources.
- [The collector's ingestion string must be copied into the vault by hand] → It is one of the
  out-of-band secret values of `049`, set before `workload_secrets_ready` turns true; a missing value
  fails that revision's provisioning, not silently.
- [The registry has a public endpoint (Q39)] → Anyone can reach it, but with admin user and
  anonymous pull off only Entra tokens are accepted: the release identity can push, the workload
  identities can pull, nothing else can. A private endpoint would need self-hosted runners inside
  the VNET; that is a ticket if the residual is not accepted in `049`'s SSA.
- [The operator path is a shell inside the VNET (Q47)] → Only the PIM operator group can use it, with
  personal accounts, and its use is in the Activity Log.
- [A sequential scan per prune batch] → Accepted for a daily job; the table is bounded once pruned.
  A capped run alerts (N16); an index is a follow-up if `049`'s measurements show a slow prune.
- [Images outside OpenTofu] → `apply` cannot roll an image back; the pipeline's previous digest and
  ACA revisions are the rollback (Migration Plan).
- [Cost of HA, Front Door Premium and 24-month retention] → The budget alerts (Q11); jobs scale to
  zero.
- [Same-zone HA in production (Q53)] → North Europe blocks new zone-redundant HA deployments for
  PostgreSQL Flexible Server, with no published reason or end date, so production starts with a
  same-zone standby: an SLA of 99.95 % instead of 99.99 %, and a zone outage takes both the primary
  and the standby, leaving a point-in-time restore into another zone. The ARM schema has no
  same-zone fallback with a later automatic migration (that is portal and CLI only), so the IaC
  declares `SameZone` explicitly; `049` retries zone-redundant HA or files a support exception, and
  the switch is a reviewed IaC change.
- [ACS Email retirement (Q57)] → Microsoft lists ACS Email as retired (announced in September 2026):
  migration is required before 2028-09-30, onboarding of retiring services has been limited since
  2026-10-23, the service gets security and critical fixes only, and Microsoft advises against
  onboarding new solutions. `046` keeps ACS, which `043` to `048` implemented and tested; the first
  email gate of `049` confirms onboarding still works; `050-email-provider-migration` (roadmap
  decision D16) moves the email adapter to another provider before 2028-09.
- [The ACS send role can change the ACS resource (Q55)] → `CommunicationServices/Write` is in the
  only action set Microsoft documents for sending with an Entra identity, and it also lets a holder
  change the resource itself (for example `disableLocalAuth` or `linkedDomains`). The role is
  scoped to the one sending resource and held only by the API, the warning job and the PIM operator
  group; changes appear in the Activity Log (D10); recorded in `secrets.md`. `049` verifies the role
  is enough for the REST/SDK send path.
- [Log Analytics shared keys in the state (Q41)] → `azurerm` 5.14.0 exports
  `primary_shared_key` and `secondary_shared_key` even with local authentication off. With local
  authentication off the keys do not authenticate, the state is encrypted with a key per
  environment, the keys are listed as a residual in `secrets.md`, and the decrypted-state inspection
  of `049` covers them.

## Migration Plan

1. **One SQL migration, Checkpoint 3**: `0018_rate_limit_prune_role` (D12, task 10.2) with its
   down script, snapshot and journal entry; the journal ends at `0017`.
2. No Cerbos policy change. The sidecar image copies `policies/` unchanged; the production engine
   configuration gains the loopback binding (Q50), which is not a policy.
3. `046` merges with CI green and nothing applied. `049`, once the subscription exists:
   bootstrap (Q1) → `apply` the sandbox with `workload_secrets_ready` false (network, data, vault,
   operator path) → through the operator path pre-create `tayzu_migrator` and set the secrets →
   `apply` with `workload_secrets_ready` true → release (migrate job, jobs, API) → rehearsal with
   evidence → production in the same order → mount switch last.
4. Rollback: a release rolls back by re-running the update steps with the previous image digests
   (ACA keeps revisions); a migration rolls back with its down script through the migration job; an
   infrastructure change rolls back by reverting the commit and applying the reviewed plan. No
   deployed environment exists, so nothing migrates from a previous configuration.

## Tickets (not built in this change)

| Ticket | Item |
| --- | --- |
| Image signing and provenance | `vulnerability-management-for-platform-engineers-2026-01-30.md` L224-L228, L316 (report statement; garbled extraction, `README.md:49`); the SBOM and the scan are built (Q48) |
| Node 22 end of life (2027-04-30) | Move the images and CI to the next LTS before that date |
| A custom `ocb` collector build | Only the components D8 uses, to shrink the collector image |
| Entra-authenticated telemetry ingestion | Replace the ingestion connection string with a managed-identity token when the exporter supports it (N24) |
| FQDN egress allowlist | ACS, `api.pwnedpasswords.com`, the managed-identity endpoint, Entra ID (`048:886`); workload profiles make it possible |
| Suspicious-location sign-in detection | #47 (Q16) |
| Credential hygiene alert | Stale `lastRequest`, overdue rotation (`043:3727`); needs a declared signal |
| Index on `auth.rate_limit.last_request` | If the prune is slow under `049`'s measurements (D12) |
| The warning job's TLS error names `DATABASE_URL` | `048:880`, still open |
| A custom role that cannot override job commands | If `049`'s A8 check shows a start can override them |
| Email provider migration | `050-email-provider-migration` (roadmap decision D16, Q57): move the email adapter off ACS Email, which Microsoft lists as retired, before 2028-09-30 |
| OTLP receiver authentication | The collector's receiver admits any sender its IP restrictions allow (SSA Mode A N1, Q115): a bearer token from Key Vault for every workload, or an Entra token through an OIDC auth extension |
| Registry and ACS diagnostic logs | Image push and pull events and email send logs are not exported to Log Analytics (SSA Mode A N2); add their diagnostic settings with retention rows |
| Close issue #46 | CSP reporting was built by `048` D9 |
| Security-training completion date | The human confirmed the training on 2026-12-21 (Q20, Q120); its completion date is recorded in `049`'s SSA |

## Resolved decisions (asked and approved in chat, 2026-11-30 and 2026-12-04)

Per `openspec/project.md` §20. Q1 to Q20 were answered by the human in chat on 2026-11-30; each row
says whether the recommended option was taken. Q21 to Q40 are the orchestrator's choices, accepted
with the proposal at Checkpoint 1 on 2026-12-04, except Q22, Q26 and Q39, which the human answered
in chat on 2026-12-04. Q41 to Q52 are the blocking and human questions of task 1.1's pre-assessment,
answered by the human in chat on 2026-12-04, all with the recommended option except Q49. Q53 to
Q57 answer task 1.2's findings, answered by the human in chat on 2026-12-04, all with the
recommended option except Q53's region. A later answer becomes a row from Q58 on.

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
| Q12 | Approvals | A second named human added now as reviewer of the deploy and maintenance GitHub environments and as code owner; "prevent self-review" stays on (D9). Answered by the human in chat on 2026-11-30, recommended option. Note: no second human exists yet; the reviewer is named before `049` (Q49). |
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
| Q32 | Alert set and severities | The table of the Observability contract; the deny-rate view and credential hygiene not alerted (D11); amended by Q44. **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q33 | Replica ceilings | API 3 in production and 2 in the sandbox; collector 1 (D6); amended by Q44. **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q34 | WAF thresholds | 1 000 requests per minute per address globally and 300 for the hashed assets and root build files, per-environment variables tuned in `049` (D3). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q35 | Defender for Cloud (A12) | Declared at subscription scope behind a per-environment variable, on by default; `049` turns it off if Visma's landing zone already manages it (D16). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q36 | ADRs | 0005 (hosting, issue #44), 0029 (edge), 0030 (telemetry path), 0031 (image and release mechanics) (D14). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q37 | Region choice | Recorded by task 1.2 from PostgreSQL 18 GA availability; asked in chat if both candidates qualify (D1). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q38 | Reading of "12 months plus archive to 24" | 365 days interactive and 730 days total on the listed tables (D10). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q39 | Registry | Azure Container Registry Standard with a public endpoint (GitHub-hosted runners push to it), admin user and anonymous pull off; push only through the pipeline's federated identity (`AcrPush`, the release identity since Q46), pull only through the managed identities (`AcrPull`); the residual recorded in Risks (D5). Answered by the human in chat on 2026-12-04, recommended option. |
| Q40 | The previous year's open items (`048` Q35) | Reviewed with the human in `046`'s Mode B SSA, since it reads tickets and needs no deployed state; the first SSA of the deployed state is `049`'s (task 13.3). **Orchestrator choice, accepted at Checkpoint 1 on 2026-12-04.** |
| Q41 | Secrets in the state (task 1.1 B1) | Minimize what the state holds: Log Analytics local authentication off; ACS and the Application Insights component through `azapi` with no key-bearing exports (`azurerm` only if task 1.2 shows the pinned provider stores no key); the PostgreSQL administrator password write-only, else reset out of band after the first apply under `ignore_changes`; D4 and D8 corrected; every residual recorded in `secrets.md`; a `049` step inspects one decrypted state for key material; one state container and state-encryption key per environment (D2, D4, D8, D10). Answered by the human in chat on 2026-12-04, recommended option. |
| Q42 | Plan approval (task 1.1 B1, H2) | "Prevent self-review" on `plan-sandbox` and `plan-production`, with the Q12 second human as reviewer, because the plan identity can decrypt the state and the agent acts with the owner's account (D5, D9). Answered by the human in chat on 2026-12-04, recommended option. Note: the reviewer is named before `049` (Q49). |
| Q43 | Error text in third-party spans (task 1.1 B4) | Deny by default: every span whose instrumentation scope is not a `@tayzu/*` tracer gets its status message emptied and its `exception` events dropped, `error.type` kept; this covers `better-auth` and `@opentelemetry/instrumentation-pg@0.74.0` (`build/src/utils.js:197-207`, registered at `apps/api/src/telemetry.ts:182`); tasks 3.1 and 3.4 add a value-bearing PostgreSQL error carrying a marker; the spec requirement is widened; amends `048` Q40 (D8). Answered by the human in chat on 2026-12-04, recommended option. |
| Q44 | Loss of the collector (task 1.1 B2) | Sev 1 alerts on the collector app not running or restarting and on no telemetry from the API's `service.name` for 15 minutes while its revision runs; the collector's self-metrics exported and alerted; `retry_on_failure` and `sending_queue` set explicitly; one replica kept; the spec scenario "A collector outage is detected"; a `049` step fires the absence alert once; amends Q32 and Q33 (D6, D8, D11). Answered by the human in chat on 2026-12-04, recommended option. |
| Q45 | Control-plane and resource logs (task 1.1 B3) | A subscription diagnostic setting sends the Activity Log categories Administrative, Security, Policy and Alert to the workspace, behind a per-environment variable defaulting to on; `AzureActivity` at 365/730 days; the required diagnostic categories asserted per resource with resource-specific tables; PostgreSQL `log_connections` and `log_disconnections` on; a test that every table named in `infra/alerts/*.kql` or `docs/security/incident-log-export.md` has 365/730; a `049` step checks the export (D4, D10, D16). Answered by the human in chat on 2026-12-04, recommended option. |
| Q46 | What the approval covers (task 1.1 H6) | The plan job writes the encrypted plan file as a short-lived artifact with its masked summary; the approval-gated `deploy-<env>` job applies exactly that file; a separate release identity (`AcrPush` and write on the apps and jobs only) runs the image and `az containerapp update` steps; the apply identity's RBAC Administrator condition also restricts the principal type to `ServicePrincipal` and excludes the plan, apply, release and maintenance identities' object ids; the residual recorded in Risks and `secrets.md` (D5, D9). Answered by the human in chat on 2026-12-04, recommended option. |
| Q47 | Operator path (task 1.1 H7) | Azure Cloud Shell with VNET isolation (its container subnet, relay and storage account) declared in `046`, usable only by the PIM operator group with personal Entra accounts; `049` uses it for the Key Vault values, pre-creating `tayzu_migrator`, the bootstrap CLI and `recover:admin-mfa` (D17). Answered by the human in chat on 2026-12-04, recommended option. |
| Q48 | Image vulnerability scan (task 1.1 H8) | Grype or Trivy, chosen in task 1.2 under the 14-day rule, over each image's SBOM in the `image` job, from a checksum-verified binary, failing on high or critical findings that have a fixed version, with the existing waiver path (D7). Answered by the human in chat on 2026-12-04, recommended option. |
| Q49 | The second human (task 1.1 H9) | No second human exists yet ("no hay segundo usuario por ahora"). Task 1.5 (the `CODEOWNERS` entries and the environment reviewers) stays open in `046`, which merges with it open and says so in its PR description; naming that person and adding them as code owner and as reviewer of the `plan-*`, `deploy-*`, `release-*` and `identity-maintenance` environments is the first gate of `049`, before the workflow is enabled or any plan or apply runs; until then `vars.TAYZU_DEPLOY_ENABLED` stays unset (D9, "Gates handed to `049`"). Answered by the human in chat on 2026-12-04, **not the recommended option** (naming the person now, with task 1.5 closing in `046`, was recommended). |
| Q50 | Cerbos listen addresses | `config/cerbos.production.yaml` binds `127.0.0.1:3592` and `127.0.0.1:3593`; the equality rule of `packages/authz/src/config.test.ts:59-66` gains this as the only other allowed difference; the sidecar image test asserts the binding; a production configuration change, not a policy change, so no Checkpoint 3 (D7). Answered by the human in chat on 2026-12-04, recommended option. |
| Q51 | `openspec/project.md` §7 | Edit `openspec/project.md:113` ("ingress externo") to say Front Door Premium is the external ingress and the app is internal behind it over Private Link, and record the amendment in ADR-0029 (D3, task 4.6). Answered by the human in chat on 2026-12-04, recommended option. |
| Q52 | Harness deny rules (task 1.1 N23) | A _(setup)_ task adds deny rules to `.claude/settings.json` so the Claude harness refuses `tofu apply`, `tofu destroy`, `az login` and `gh api` calls on `pending_deployments` or environment approvals; defense in depth for ADR-0027's no-apply-from-agents rule; the change to `.claude/settings.json` itself approved explicitly by the human in chat on 2026-12-04 (D18, task 1.6). Answered by the human in chat on 2026-12-04, recommended option. |
| Q53 | Region (Q37 follow-up) and production HA (task 1.2) | **North Europe** (`northeurope`) for every resource. North Europe currently blocks new zone-redundant HA for PostgreSQL Flexible Server (the `$` flag, as West Europe; <https://learn.microsoft.com/en-us/azure/postgresql/overview#azure-regions>), so production starts with **same-zone HA** (`high_availability.mode = "SameZone"`, SLA 99.95 % against 99.99 %), declared explicitly in the IaC; `049` retries zone-redundant HA (or files a support exception) and switches when it is available; the residual is recorded in Risks. Everything else is supported in North Europe (PostgreSQL 18 GA, `GP_Standard_D2ds_v5`/`_v6`, three availability zones, Front Door Private Link to Container Apps, Cloud Shell VNET isolation, workload-profiles environments, jobs, Log Analytics 365/730); Burstable is not offered there and is not used. Amends Q7's zone-redundant HA (D1, D4). Answered by the human in chat on 2026-12-04: the region is **not the recommended option** (Sweden Central, the candidate with unrestricted zone-redundant HA, was recommended; North Europe was neither candidate); same-zone HA in production is the recommended option. |
| Q54 | pnpm (task 1.2, N15) | `packageManager` moved to `pnpm@10.34.9+sha512.<integrity>`, because 10.33.0 has four high advisories (GHSA-vq4v-j7r6-jq4m, GHSA-c59q-g84q-2gj5, GHSA-vx52-2968-3vc6, GHSA-5wx6-mg75-v57r); 10.34.9 was published on 2026-10-25. Done in commit `8d87f50` (closes N15's pnpm half); recorded in `docs/security/dependencies.md` (D2). Answered by the human in chat on 2026-12-04, recommended option. |
| Q55 | ACS send role (task 1.2) | A custom role with `Microsoft.Communication/CommunicationServices/Read`, `Microsoft.Communication/CommunicationServices/Write` and `Microsoft.Communication/EmailServices/write`, scoped to the sending ACS resource (no built-in role is that narrow; Communication and Email Service Owner is broader); the residual "Write can change the ACS resource itself" recorded in Risks and `secrets.md`; `049` verifies the role is enough for the REST/SDK send path (D5). Answered by the human in chat on 2026-12-04, recommended option. |
| Q56 | Two adjustments from task 1.2 | (a) Front Door Premium has no resource-specific table: its logs go to `AzureDiagnostics`, which gets 365/730 as a documented exception to Q45's "resource-specific" wording. (b) The contrib `azure_monitor` exporter (renamed from `azuremonitor`, beta in 0.165.0) has no `retry_on_failure`, only `sending_queue` (off by default): `sending_queue` is enabled with persistent storage (the `file_storage` extension on a volume), and the alerts use the documented self-metrics (`otelcol_exporter_send_failed_*`, the queue size); no `otelcol_processor_refused_*` is documented, so it is dropped from D8 and D11. Amends Q44 and Q45 (D8, D10, D11). Answered by the human in chat on 2026-12-04, recommended option. |
| Q57 | ACS Email retirement (task 1.2) | Microsoft lists ACS Email as retired (migration required before 2028-09-30; onboarding of retiring services limited since 2026-10-23; security and critical fixes only; <https://learn.microsoft.com/en-us/azure/communication-services/acs-retirement-and-breaking-changes-guide>). `046` keeps ACS (implemented and tested in `043` to `048`); the retirement is a dated Risk; a `049` gate, first among the email steps, confirms that the subscription can still onboard ACS Email; and the orchestrator adds a roadmap row for a change that migrates the email adapter to another provider before 2028-09 (roadmap decision D16 in `openspec/project.md` §23, `050-email-provider-migration`; Tickets). Answered by the human in chat on 2026-12-04, recommended option. |
| Q58 | Test tooling in the image (task 2.1) | `pnpm deploy --legacy --filter @tayzu/api --prod` keeps resolved optional peers: `better-auth@1.7.7` declares `vitest` as a peer, which pnpm resolves to the root's vitest (pulling vite, esbuild and `@vitest/*`), and `drizzle-orm` likewise pulls `@types/pg`, so the first image held test tooling (about 552 MB) against the spec's "no development dependency". Decision: a pnpm setting in `pnpm-workspace.yaml` (for example `resolve-peers-from-workspace-root: false` or an override of the optional peer) keeps those optional peers out of `@tayzu/api`'s production graph, with the lockfile diff reviewed and a test asserting the deployed tree holds no test tooling (task 2.1a). Answered by the human in chat on 2026-12-05, recommended option. |
| Q59 | Hard `@types/*` dependencies of runtime libraries (task 2.1a) | `@opentelemetry/instrumentation-pg@0.74.0` depends on `@types/pg` and `@types/pg-pool`, and `protobufjs@7.6.6` on `@types/node`, as hard `dependencies`, which no peer setting removes. They are type declarations only, with no executable code, so they stay in the image as a reviewed exception named edge by edge in `deploy-tree.test.ts` (with `@types/pg-pool > @types/pg` and the `@types/node` they pull in, an edge the orchestrator added under this decision when the lockfile showed it); a `@types/*` reached through any other edge, the optional peer `drizzle-orm > @types/pg` included, still fails. Answered by the human in chat on 2026-12-05, recommended option. |
| Q60 | `tsx > esbuild` (task 2.1a) | `tsx`, a runtime dependency of `@tayzu/api` (Q10), depends on `esbuild` as a hard dependency, so the deployed tree keeps exactly that one edge; `esbuild` through any other parent (for example `drizzle-kit > esbuild` or `vite > esbuild`) fails the test. esbuild's install script stays blocked (`pnpm-workspace.yaml`, D7). Answered by the human in chat on 2026-12-05, recommended option. |
| Q61 | How Q58 removes the optional peers (task 2.1a) | pnpm 10.34.9 has no setting that does it: an `overrides` entry of `"-"` is undone because pnpm re-adds every optional peer named in `peerDependenciesMeta`, `packageExtensions` cannot remove a field, and neither `resolvePeersFromWorkspaceRoot: false` nor `autoInstallPeers: false` changes the graph, since pnpm resolves a peer from the importer's own `devDependencies`. Decision: a root `.pnpmfile.cjs` `readPackage` hook deletes exactly `better-auth > vitest`, `better-auth > drizzle-kit` and `drizzle-orm > @types/pg` from `peerDependencies` and `peerDependenciesMeta`. The hook is keyed to the reviewed versions (`better-auth@1.7.7`, `drizzle-orm@0.45.x`), so a version bump forces a re-review, and `pnpm-workspace.yaml` carries a comment pointing to it. The lockfile's `pnpmfileChecksum` makes `--frozen-lockfile` fail if the hook drifts. The hook is repo-owned code that runs on every install, so it goes under CODEOWNERS. Answered by the human in chat on 2026-12-06, recommended option. |
| Q62 | Cerbos engine telemetry (found in task 2.2) | The Cerbos engine sends anonymous usage telemetry to `telemetry.cerbos.dev` unless it is disabled, and neither `config/cerbos.yaml` nor `config/cerbos.production.yaml` disabled it, so the production sidecar would open an egress that nothing needs and send usage data to a third party. Decision: `telemetry.disabled: true` in both files (keeping the parity that `packages/authz/src/config.test.ts` asserts), asserted by a test in task 2.3, and recorded in `docs/security/attack-surfaces.md` with the other egress. Answered by the human in chat on 2026-12-06, recommended option. |
| Q63 | Order of groups 6 and 10 (found at task 2.5) | Task 2.5 and group 6 read `infra/workloads.json` with the seven jobs of D6, but the `tayzu-rate-limit-prune` job's script `auth:prune-rate-limit` only exists from task 10.4. Decision: task 2.5 creates the manifest with the six jobs whose scripts exist; task 10.4 adds the prune job to the manifest with its script, and group 10 runs before group 6, so group 6's tests see all seven jobs unchanged. Migration `0018`'s Checkpoint 3 (task 10.2) therefore comes earlier. Answered by the human in chat on 2026-12-06, recommended option. |
| Q64 | Blocking findings in the base images (task 2.7) | The first scan of the two image SBOMs found 42 High or Critical findings with a fix, all in third-party bases: the distroless runtime (libc6, libssl3t64) and the Cerbos 0.55.0 binary (Go stdlib, `x/net`, `x/crypto`, `x/text`, grpc, go-jose, klauspost/compress). Decision: move each pin to the newest release that passes the 14-day rule (distroless `f991e86a…` of 2026-11-22, Cerbos 0.58.0 of 2026-11-23, eligible on 2026-12-07), and waive what is left only through the audited waiver table, expiring the day its fix becomes eligible: libssl3t64 3.5.9-1~deb13u1 (nine CVEs, fixed in 3.5.10-1~deb13u1, only in distroless `df9874dc…` of 2026-12-05, eligible on 2026-12-19), waived until 2026-12-26; on that date the runtime pin moves and the rows are removed. The 14-day rule is not bypassed. Answered by the human in chat on 2026-12-06 and 2026-12-07, recommended options. |
| Q65 | How the collector authenticates to Application Insights (found in task 3.1) | Application Insights has local authentication disabled (Q41), so ingestion needs Entra, and the `azure_monitor` exporter of contrib 0.165.0 has no managed identity of its own (its `AUTHENTICATION.md` documents only an authenticator extension or the AAD proxy sidecar). Decision: the exporter's `auth.authenticator` is the contrib `azure_auth` extension (`azureauthextension`) with the collector's user-assigned managed identity (`AZURE_CLIENT_ID`), scope `https://monitor.azure.com/.default`, and the identity holds `Monitoring Metrics Publisher` on the Application Insights resource only; `DisableLocalAuth` stays on, with no key or certificate. The connection string keeps only the instrumentation key and ingestion endpoint and stays a Key Vault reference (Q26). `049` verifies real ingestion as a rehearsal gate and decides a fallback there if it fails. Task 3.5 asserts the production file; task 7.2 asserts the role. Answered by the human in chat on 2026-12-07, recommended option. |
| Q66 | Span events reach Application Insights (found in task 3.1) | The exporter's `spaneventsenabled` defaults to `false`, so no span event, not even an `exception` event of a `@tayzu/*` span, would reach Application Insights, against D8's "exported unchanged". Decision: `spaneventsenabled: true`; third-party `exception` events are still dropped by the Q43 filter before the exporter. Task 3.5 asserts the key in the production file. Answered by the human in chat on 2026-12-07, recommended option. |
| Q67 | The operator path reaches the collector (found in task 3.6) | `recover:admin-mfa` refuses to start without an OTLP endpoint and fails if its final flush fails, and D17 runs it from Cloud Shell in the VNET, but an environment-only ingress (`external_enabled = false`) is not reachable from the VNET. Decision: the collector app's ingress is `external_enabled = true` inside the internal environment, so it is reachable from the VNET and never public, with IP security restrictions that admit only the Container Apps infrastructure subnet and the Cloud Shell container subnet (amends D6 and `TAYZU_NET_004`); `049` verifies that no other source reaches it. Answered by the human in chat on 2026-12-08, recommended option. |
| Q68 | `service.name` of the collector's own metrics (found by the task 3.6 audit) | The collector ignores `OTEL_SERVICE_NAME` for its own telemetry, so its `otelcol_*` metrics would carry `service.name = otelcol-contrib`, against the contract row "every signal carries the workload's `service.name` (D6)". Decision: `config/otel-collector/config.yaml` sets `service.telemetry.resource.service.name` to `${env:OTEL_SERVICE_NAME}`, proved by a test against the pinned image (task 3.5a); the contract row stays as written. Answered by the human in chat on 2026-12-08, recommended option. |
| Q69 | Who creates the environment's resource group (found in task 4.3) | D5 gives the plan identity Reader and the apply identity Contributor on the environment's resource group, which can be assigned only if the group exists before the first apply, but the Q1 bootstrap did not list it. Decision: the bootstrap creates one resource group per environment, named `tayzu-<environment>` in the environment's region, with its role assignments and a `CanNotDelete` lock; the root reads it with `data "azurerm_resource_group"` and never creates or deletes it, and every resource takes `location = var.region` (`TAYZU_NET_006`). The apply identity has no right to create resource groups. Tasks 4.3 and 4.4 are committed together, since 4.3's policy needs the first resources of 4.4. Answered by the human in chat on 2026-12-08, recommended option. |
| Q70 | Address plan (found in task 4.4) | The design fixed no ranges, and a Checkov YAML policy cannot compare one resource's attribute with another's, so "only the application subnet and the operator path" could not be proved. Decision: one fixed plan, the same in both environments: VNET `10.20.0.0/16`; Container Apps infrastructure subnet `10.20.0.0/23`; database subnet `10.20.2.0/24`; private-endpoint subnet `10.20.3.0/24`; Cloud Shell container subnet `10.20.4.0/24`. Subnets are inline blocks of the VNET and NSG rules inline blocks of the NSG; the policies require the literal prefixes. The database NSG also admits its own subnet, for the primary-standby traffic of same-zone HA; every NSG ends with an inbound deny-all rule so that `AllowVnetInBound` does not admit the rest of the VNET. The apps are named `tayzu-api` and `tayzu-otel-collector`. Answered by the human in chat on 2026-12-08, recommended option. |
| Q71 | Peer-to-peer encryption (found in task 4.4) | The pinned `azurerm` 5.14.0 exposes only `mutual_tls_enabled` (`peerAuthentication.mtls`); the peer-to-peer encryption of N12 is `peerTrafficConfiguration.encryption.enabled`, which has no `azurerm` attribute. Decision: the environment stays an `azurerm` resource and an `azapi_update_resource` in the same module sets `peerTrafficConfiguration.encryption.enabled = true` (D3's "`azapi` fills it"; `TAYZU_NET_008`). `049` gate: a second plan after the first apply shows no change, so `azurerm` does not reset the property. Answered by the human in chat on 2026-12-08, recommended option. |
| Q72 | The database's Entra administrator (found in task 5.1) | D4 names "a PIM group as Entra administrator" and D17 has the PIM operator group set role passwords and pre-create `tayzu_migrator` from Cloud Shell. Decision: one group, the PIM operator group, is both the PostgreSQL Entra administrator and the only group granted Cloud Shell (D5, D17); one required, uncommitted root variable `operator_group_object_id` supplied in `049` as `TF_VAR_*`. Database administration is held only while the PIM assignment is active. Answered by the human in chat on 2026-12-09, recommended option. |
| Q73 | New glibc findings in the API base image (CI on 2026-12-09) | Grype blocks on CVE-2026-84243 and CVE-2026-136270 (high) in `libc6` 2.41-12+deb13u5 of the distroless runtime base; the fix, 2.41-12+deb13u6, is in no distroless image yet. Decision: two audited waiver rows in `docs/security/dependencies.md`, the Q64 pattern, expiring 2027-01-08, with a reminder to move the digest once a fixed image is 14 days old. Answered by the human in chat on 2026-12-09, recommended option. |
| Q74 | Source of the database administrator password (found in task 5.1) | `administrator_password_wo` keeps the value out of the state and the plan, but the design did not say where it comes from. Decision: a root ephemeral, sensitive variable `database_administrator_password` with `default = null`; the plan runs without it, so the plan identity never sees it, and only the apply receives it as `TF_VAR_database_administrator_password` from a secret of the `deploy-<env>` GitHub environment (required reviewers). The operator generates it in Cloud Shell and sets the secret with `gh secret set` from `openssl rand`, never pasting it (N22); `administrator_password_wo_version` is bumped by a reviewed change to rotate it. Answered by the human in chat on 2026-12-09, recommended option. |
| Q75 | Roles of the pipeline identities (found in task 5.5) | D5 has the IaC give `AcrPush` to the release identity and the job-start role to the maintenance identity, but the apply identity's Role Based Access Control Administrator condition excluded the release and maintenance identities' object ids, so that apply would be refused. Decision: the condition is narrowed: it still forbids any assignment to the plan and apply identities, and allows the release identity only `AcrPush` on the registry and the maintenance identity only the job-start role. The assignments stay in the IaC, under drift detection, and the apply identity can never grant itself or the plan identity a role. Answered by the human in chat on 2026-12-09, recommended option. |
| Q76 | How the IaC knows the pipeline identities (found in task 5.5) | The release and maintenance identities are created in the bootstrap, outside the IaC. Decision: two required, uncommitted root variables, `release_identity_principal_id` and `maintenance_identity_principal_id`, set in `049` as `TF_VAR_*` of the `plan-<env>` and `deploy-<env>` environments, as `operator_group_object_id` is (Q72); no data-source lookup, so the plan identity needs no read on the bootstrap resource group. Answered by the human in chat on 2026-12-09, recommended option. |
| Q77 | Checkov's built-in registry checks (found in task 5.5) | With Azure Container Registry Standard and a public endpoint (Q39), the pinned Checkov 3.4.6 fails seven built-in checks: `CKV_AZURE_139` (public network access, decided by Q39) and six that only Premium satisfies, `CKV_AZURE_233` (zone redundancy), `CKV_AZURE_237` (dedicated data endpoints), `CKV_AZURE_167` (retention of untagged manifests), `CKV_AZURE_165` (geo-replication, against the one region of D1), `CKV_AZURE_164` (content trust) and `CKV_AZURE_166` (quarantine). Decision: the registry stays Standard and carries the seven inline skips, each with its reason; image integrity rests on digest pinning, the CI image scan and push only by the release identity. Answered by the human in chat on 2026-12-09, recommended option. |
| Q78 | The Cloud Shell storage account's network (found in task 5.6) | Microsoft's VNET template reaches the storage account through a `Microsoft.Storage` service endpoint and default-deny rules, and documents a private endpoint as the more secure option; Cloud Shell mounts the share with the account key, so shared key stays on (Context item 8). Decision: public network access disabled, a private endpoint (subresource `file`) in the private-endpoint subnet with `privatelink.file.core.windows.net` linked to the VNET, default-deny rules with no bypass, HTTPS only, TLS 1.2, ZRS, share soft delete and shared key on; `049` verifies the mount over the endpoint, with the service-endpoint template as the fallback. The three Checkov skips this needed on `azurerm_storage_account` are moot after Q81. Answered by the human in chat on 2026-12-09, recommended option. |
| Q79 | The Azure Container Instance service principal (found in task 5.6) | Cloud Shell VNET isolation needs the tenant's Azure Container Instance service principal to hold Network Contributor on the VNET and the network profile and Contributor on the relay, and its object id differs per tenant. Decision: a required, uncommitted root variable `container_instance_principal_object_id`, set in `049` as `TF_VAR_*` (read with `az ad sp list --display-name 'Azure Container Instance'`), as Q76; no `azuread` provider; the apply condition allows that principal only those three roles. Answered by the human in chat on 2026-12-09, recommended option. |
| Q80 | The operator group's Cloud Shell roles (found in task 5.6) | D17 says only the operator group may use Cloud Shell but named no roles. Decision: the IaC grants the operator group Reader on the network profile and on the relay and Storage Account Key Operator Service Role on the storage account (the mount needs the key), and no other principal but the Azure Container Instance service principal holds a role on those resources (policy `TAYZU_OPS_003`); the apply condition allows type `Group` only for the operator group and only its roles of D5 (the `Tayzu ACS Email Sender` role) and D17; `049` verifies the set is enough and records the fallback. Answered by the human in chat on 2026-12-09, recommended option. |
| Q81 | Storage account keys in the state (found in task 5.6) | With shared key on, `azurerm_storage_account` stores the account keys in the state, and they open the operators' Cloud Shell share. Decision: as Q41 did for ACS and Application Insights, the storage account, its file service and its share are declared through `azapi` with no `response_export_values`, so no key reaches the state; Checkov's built-in storage checks do not read `azapi`, so policy `TAYZU_OPS_002` checks the body (public access disabled, HTTPS only, TLS 1.2, default deny, ZRS), and the secrets check of task 5.4 also refuses `azurerm_storage_account`. Answered by the human in chat on 2026-12-09, recommended option. |
| Q82 | Relay keys in the state (found in task 5.6) | `azurerm_relay_namespace` 5.14.0 stores the relay's primary and secondary keys and connection strings in the state, as Q81 found for the storage account. Decision: the Cloud Shell relay namespace is declared through `azapi` (`Microsoft.Relay/namespaces`, Standard) with no `response_export_values`, so no key reaches the state; policy `TAYZU_OPS_002` checks its body and its private endpoint, and the secrets check of task 5.4 also refuses `azurerm_relay_namespace`. Answered by the human in chat on 2026-12-09, recommended option. |
| Q83 | Declaring the prune names before the job (found in task 10.1) | `otel-smoke-check` asserts that every declared signal is emitted, so the names of task 10.1 turn it red until a prune run emits them, while the job only exists from task 10.5 and the run that drives it was task 10.9. Decision: task 10.1 is implemented and its unit tests pass, but it is committed together with task 10.5, and the `otel-smoke-check` prune run moves forward from 10.9 to that commit, so every commit stays green and no assertion is loosened. Answered by the human in chat on 2026-12-09, recommended option. |
| Q84 | Red phase of tasks 10.6 and 10.7 after Q83 (found after task 10.5) | Bringing the `otel-smoke-check` prune run forward (Q83) made the task 10.5 commit implement the batches, the statement cap (`capped`) and the failure path (`auth.rate_limit.prune_failed`), so the tests of tasks 10.6 and 10.7 would pass on their first run. Decision: red by mutation. The test-writer writes each test as the task's Verify clause names it; for every scenario already implemented, the orchestrator proves the test can fail by temporarily breaking the line it covers (for example the cap or the role check), running it, and restoring the file from git, and records the failure seen; only the parts not yet implemented go through a normal red-green cycle. Answered by the human in chat on 2026-12-11, recommended option. |
| Q85 | The maintenance workflow passes `TAYZU_OPERATOR_ID` to the backfill job (found in task 6.1) | `identity-maintenance.yml:105-109` starts `tayzu-backfill-user-blueprint` with `--env-vars TAYZU_OPERATOR_ID=...` in its `else` branch, but `backfill-user-blueprint` neither declares nor reads it, against "each job receives exactly the variables its script declares". Decision: fix the workflow, one `case` per job (backfill with no `--env-vars`, reconcile with `TAYZU_OPERATOR_ID` only, cancel unchanged), with `identity-maintenance-workflow.test.ts` extended first through a red-green cycle inside task 6.1. Answered by the human in chat on 2026-12-11, recommended option. |
| Q86 | Where a job's per-execution variables are declared (found in task 6.1) | `TAYZU_OPERATOR_ID` and `TAYZU_TENANT_ID` belong to each run (`az containerapp job start --env-vars`), not to the job's template. Decision: each job of `infra/workloads.json` declares `env` (plain values), `secrets` (Key Vault references) and an optional `startEnv` (the variables a start supplies); `scripts/ci/workloads-check.ts` checks the union with "exactly", `startEnv` is `["TAYZU_OPERATOR_ID","TAYZU_TENANT_ID"]` for `tayzu-cancel-org-deletion` and `["TAYZU_OPERATOR_ID"]` for `tayzu-reconcile-users`, and no template carries an operator or a tenant. Whether `--env-vars` merges with or replaces the template's environment is added to the jobs gate of "Gates handed to `049`". Answered by the human in chat on 2026-12-11, recommended option. |
| Q87 | How the purge job is "disabled through a per-environment variable" (found in task 6.5) | Container Apps jobs in azurerm have no enabled or suspend switch. Decision: the purge job's manifest entry keeps its `schedule` with `cron` and `enabled: "${purge_job_enabled}"`; the root variable `purge_job_enabled` (bool, default `false`, set explicitly to `false` in both environment files) selects the trigger, so while it is `false` the job has a manual trigger that nothing starts (the job-start role of task 7.4 covers only the three maintenance jobs) and the cron becomes its schedule trigger once `049` sets it to `true`. Fail-closed: no value of the cron can enable it. Answered by the human in chat on 2026-12-11, recommended option. |
| Q88 | The volume type of the collector's `file_storage` queue (found in task 6.6) | Decision: an `EmptyDir` volume named `file-storage`, mounted at `/var/lib/otelcol/file_storage` (the configuration's `file_storage.directory`, not `/etc/otelcol-contrib`). It keeps the `sending_queue` across a collector restart and a short ingestion outage, and is lost when the replica is replaced, which is accepted for telemetry. An Azure Files share would also survive a replacement, but needs a storage account, environment storage and an access key the design does not name (Q41). The collector image is built from `config/otel-collector/Dockerfile` (the pinned contrib base plus the production configuration), which joins the Dependabot `docker` directories. Writability of the volume for uid 10001 is checked in `049`. Amends D6 and ADR-0030. Answered by the human in chat on 2026-12-11, recommended option. |
| Q89 | ACS's `global` location against the one-region policy (found in task 7.3) | The ACS resource, the email service, its domain and its sender username are global Azure resources (`location = "global"`, D1 key-material bullet), while `TAYZU_NET_006` (task 4.3) refused every top-level location but the environment's region. Decision: `TAYZU_NET_006` is narrowed to also accept `global` only on `azapi_resource` of the types `Microsoft.Communication/communicationServices`, `Microsoft.Communication/emailServices`, `Microsoft.Communication/emailServices/domains` and `Microsoft.Communication/emailServices/domains/senderUsernames`, with fixtures proving every other resource still needs the region; the data location stays `Europe` under `TAYZU_ACS_002` (Q3). No Checkov skip is added and no location is moved into `body`. Amends D1 and task 4.3's policy. Answered by the human in chat on 2026-12-14, recommended option. |
| Q90 | Linking the ACS email domain before it is verified (found in task 7.3) | Azure links (`linkedDomains`) only a verified email domain, and verification needs the delegated zone, the SPF and DKIM records and a started, passed verification, so a first apply that links at once fails. Decision: the ACS resource's `linkedDomains` is `[<domain id>]` only when `workload_secrets_ready` is true and `[]` otherwise; the first apply creates ACS, the email service, the domain, the sender and the records unlinked, and the `049` step that sets the secret values also starts and confirms the domain verification (Domain, SPF, DKIM, DKIM2) before flipping the gate, which already creates the apps, the jobs and the role assignments (D5, N10). No new variable and no `-target` apply. Amends D5 and task 7.3. Answered by the human in chat on 2026-12-14, recommended option. |
| Q91 | How the release identity starts the migration job (found in task 7.5) | D9 and task 9.5 have the release identity start `tayzu-migrate` and wait for its execution, which needs `Microsoft.App/jobs/start/action` and `Microsoft.App/jobs/executions/read`, while Q46 and task 7.5 give it only read and write on the apps and jobs and `TAYZU_ID_004` refused start to any other role. Decision: a second custom role, `Tayzu Migration Starter`, holds only `Microsoft.App/jobs/read`, `Microsoft.App/jobs/start/action` and `Microsoft.App/jobs/executions/read`, is assignable only at `tayzu-migrate`, and is assigned to the release identity behind `workload_secrets_ready`; `Tayzu Release` stays read and write on the apps and jobs only. `TAYZU_ID_004` allows start only in the maintenance role and this role, `TAYZU_ID_005` covers both release roles, and Q75's apply condition is amended to let the release identity hold `AcrPush` on the registry, `Tayzu Release` and `Tayzu Migration Starter`. Amends D5, D9, Q46 and Q75. Answered by the human in chat on 2026-12-14, recommended option. |
| Q92 | Who may create the custom role definitions (found in task 7.5) | The IaC creates `Tayzu ACS Email Sender`, `Tayzu Maintenance Job Starter`, `Tayzu Release` and `Tayzu Migration Starter`; Contributor's `NotActions` exclude `Microsoft.Authorization/*/Write` and Role Based Access Control Administrator writes only assignments, so the apply identity cannot create a role definition. Decision: the bootstrap (Q1) gives the apply identity a custom role on the environment's resource group holding only `Microsoft.Authorization/roleDefinitions/read`, `/write` and `/delete`; the definitions stay in the IaC under drift detection and their policies. The residual (apply could widen a custom role definition, while the Q75 condition still caps which roles it assigns and to whom) is recorded in Risks and `secrets.md` (task 7.6), and `049` checks the bootstrap role. Amends D5 and the bootstrap of ADR-0027. Answered by the human in chat on 2026-12-14, recommended option. |
| Q93 | How the apply condition names the custom roles (found in task 7.6) | The apply identity's Role Based Access Control Administrator condition is written by hand in the bootstrap and must name by id every role this root may assign, but the four custom role definitions (`Tayzu ACS Email Sender`, `Tayzu Maintenance Job Starter`, `Tayzu Release`, `Tayzu Migration Starter`) got random ids, three of them exist only with the gate on, and a recreated definition would change its id. Decision: every `azurerm_role_definition` sets a deterministic `role_definition_id`, `uuidv5("url", "https://tayzu.dev/<environment>/role/<role key>")` or an equivalent stable derivation from the environment and the role, so the bootstrap can write the condition before the first apply and a recreation keeps the id; a test pins the derivation and the ids' uniqueness across roles and environments, and `secrets.md` lists how to compute them. Amends D5 and Q75. Answered by the human in chat on 2026-12-15, recommended option. |
| Q94 | The resource-group delete lock against replacements (found in task 7.6) | Q69's `CanNotDelete` lock on each environment's resource group is inherited by every resource in it, so the apply identity could neither delete nor replace any resource, a job, an app or a role assignment included. Decision: the environment's resource group carries no lock; the `CanNotDelete` locks stay on the data-bearing resources of N24 (the Log Analytics workspace, the environment's Key Vault and the PostgreSQL server) and on the bootstrap's state storage account and key vault, which live outside the environment's resource group. The group itself stays undeletable by the pipeline because the apply identity has no right to delete resource groups. Amends Q69. Answered by the human in chat on 2026-12-15, recommended option. |
| Q95 | Where a log event's name lands in Application Insights (found in task 8.4) | The services emit each event with `logger.emit({ eventName })`, which sets the OTLP log record's top-level event name, not an attribute, and the `azure_monitor` exporter (0.165.0, `log_to_envelope.go`) writes a record to `AppTraces` with only its attributes in `Properties`, so no alert could find an event by name. Decision: the collector's logs pipeline gains a `transform` processor that copies the event name, when not empty, into the attribute `event.name` (OTTL `log.event_name`); the alert queries read `Properties["event.name"]`; no application code or contract changes. The "Security and audit signals pass unchanged" scenario now allows that one added attribute. _Alternatives_: each service also sets an `event.name` attribute (rejected: every package and the four contracts change, and the name is duplicated in code); the exporter's custom events with `microsoft.custom_event.name` (rejected: the application changes anyway and events split between `AppEvents` and `AppTraces`). Answered by the human in chat on 2026-12-15, recommended option. |
| Q96 | The orphan-marker alert cannot look back 15 days (found in task 8.5) | Azure log search alerts scan at most two days, so the G10 rule joining `catalog.audit.org_deletion_marker_seen` against `catalog.audit.org_deletion_requested` over 15 days cannot run as an alert, and a two-day join would page Sev 1 on every legitimate deletion. Decision: a daily job queries the workspace over 15 days, emits `catalog.security.org_deletion_orphan_marker` per orphan tenant and is alerted on that event, any, Sev 1, and on its own missed and failed runs (D19, group 10a). _Alternatives_: drop the row to a `049` manual step and a ticket (rejected: no automatic detection until later); keep a two-day query (rejected: false pages). Answered by the human in chat on 2026-12-15, recommended option. |
| Q97 | The CSP trend baseline (found in task 8.5) | The same two-day limit applies to the D8 trend rule. Decision: the baseline is the previous two days (`ago(2d)` with a `P2D` query time range override), and the rule stays Sev 3 and trend only. _Alternative_: a metric alert with dynamic thresholds on the custom metric (rejected: depends on the exporter publishing it as an Azure metric, not confirmed). Answered by the human in chat on 2026-12-15, recommended option. |
| Q98 | Readings of the alert table (task 8.5) | The G11 row is covered by alerts on its three named denials (`auth.security.login_failed`, `auth.security.rate_limited`, `catalog.security.authz_denied`); an "A / B" signal is read as alternatives; the G13 rule groups by actor in the query and returns only the number of actors over the threshold, so no actor id reaches the alert's dimensions or its email; the prune row's gate id is `048-Q41`; every manifest alert carries `"action_group": "environment"`, which task 8.8 maps to the environment's one action group. **Orchestrator choice, open to Checkpoint 2.** |
| Q99 | Declaring the orphan-check names before the job emits them (found in task 10a.1) | `otel-smoke-check` requires every declared identity name to be emitted, so 10a.1 alone would leave it red. Decision, the Q83 precedent: 10a.1 is implemented first and committed together with 10a.2 and 10a.3, with 10a.6's smoke drive (a completed run that finds an orphan and a failed run, through the fake query client) brought forward into that commit; a later test already green when written is proven red by mutation (Q84). The 10a.1 Verify clause is reworded: `check-identity-contract.ts` checks only the identity OpenAPI document, and the event is sampling-exempt by its `catalog.security.` prefix. **Orchestrator choice following Q83, open to Checkpoint 2.** |
| Q100 | Cumulative metrics in `AppMetrics` (found in task 8.5) | The OpenTelemetry SDK exports counters and histograms as cumulative totals by default, and the `azure_monitor` exporter (0.165.0, `metric_to_envelopes.go`) writes each point's value unchanged, so every alert that sums a counter over a window would fire on every evaluation after the first increment. Decision: delta temporality at the source: the workloads' OTLP metric exporter in `apps/api/src/telemetry.ts` prefers delta, and the collector's periodic reader of its own metrics sets `temporality_preference: delta`; stateless, so a collector restart loses no increment (G2) (D8). _Alternatives_: the collector's `cumulativetodelta` processor (rejected: stateful per replica, beta, and it drops the first point of each existing series after a restart); queries that compute increases (rejected: fragile KQL that cannot be tested offline). Answered by the human in chat on 2026-12-15, recommended option. |
| Q101 | The orphan-check job without its identity (found in task 10a.4) | Adding `tayzu-orphan-marker-check` to `infra/workloads.json` (10a.4) makes the identity, registry and release-role tests require its identity, its `AcrPull` and its release-role scope, which 10a.5 owns. Decision, the Q83 and Q99 precedent: 10a.4 and 10a.5 are committed together; 10a.5 also covers the workload identity, `AcrPull` and the release role's scope for the new job (D9, D19). The job's workspace customer id reaches its `ORPHAN_CHECK_WORKSPACE_ID` through a `module.monitoring` output, `workspace_customer_id` (the workspace's `workspace_id`): an `azurerm_log_analytics_workspace` data source would read the workspace's shared keys into the state, which D2 and Q41 forbid and `infra-secrets-check.ts` refuses, and the value is an environment variable, not an invariant Checkov must render (amended in task 10a.4). **Orchestrator choice following Q83 and Q99, open to Checkpoint 2.** |
| Q102 | Where the orphan-marker role lives (found in task 10a.5) | Checkov leaves out a role whose scope is an id the root builds (the `TAYZU_ACS_001` precedent), so `assignable_scopes = [azurerm_log_analytics_workspace.<name>.id]` is checkable only in the workspace's own module. Decision: the `Tayzu Orphan Marker Reader` role and its assignment live in `infra/modules/monitoring`, the assignment gated by `workload_secrets_ready` like the other workload assignments, its principal id a module variable the root sets from `module.identities`, as the email module's is. `TAYZU_ID_006` also refuses any other role that holds a `Microsoft.OperationalInsights/workspaces/query/...` action or a wildcard covering one, the "no other role" branch of `TAYZU_ACS_001`, `TAYZU_ID_004` and `TAYZU_ID_005`. No test reads `docs/security/secrets.md`; its two rows are checked at review. **Orchestrator choice following the `TAYZU_ACS_001` precedent, open to Checkpoint 2.** |
| Q103 | "While its revision runs" in the API absence rule (found in task 8.7) | The Q44 absence rule pages when the API's `service.name` sends nothing for 15 minutes "while its revision runs", and the design does not say how the condition is expressed. Decision: it is structural. D6 keeps `minReplicas 1` on `tayzu-api`, pinned by `TAYZU_APP_001`, so a revision always runs and `q44-api-telemetry-absent.kql` needs no revision filter. The rule reads `AppMetrics` and at least one of `AppRequests`, `AppDependencies` or `AppTraces`, by `AppRoleName` or `Properties["service.name"]`, never the collector's self-metrics. Carried to task 8.8: the rule's `summarize count()` returns one row with 0 on silence, so the HCL must evaluate that measure column, not the row count. _Alternatives_: gate on `ContainerAppConsoleLogs` (rejected: depends on stdout every 15 minutes); gate on `ContainerAppSystemLogs` revision events (rejected: too sparse to prove running); leave it to `049` (rejected: D6 already answers it). **Orchestrator choice following D6, open to Checkpoint 2.** |
| Q104 | Alerts while `workload_secrets_ready` is off (found in task 8.8) | With the gate off (the bootstrap window, N10) the apps and jobs do not exist, so the absence rule on the API's telemetry (Q44) and the jobs' missed-run rules would page Sev 1 on every first apply until the gate is flipped. Decision: every rule that reads a workload (an app or job metric alert, the API absence rule and the job execution rules, every "fires when below one" rule among them) exists only when `workload_secrets_ready` is true; the security, platform and collector-independent rules and the budget are active from the first apply. _Alternatives_: gate every rule (rejected: no alerting during bootstrap); leave them ungated (rejected: false pages). Answered by the human in chat on 2026-12-18, recommended option. |
| Q106 | The alerts and budget modules' shape (found in task 8.8) | Decisions: the action group and every rule live in `infra/modules/alerts`, one resource per kind with `for_each` over the active entries of `alerts.json` (the Q104 gate is a manifest key, `reads_workload`, while the tests derive the classification on their own); the budget lives in `infra/modules/budget`; the action group id is built in the root from its name, the vault precedent. With both rule kinds gated, Checkov 3.4.6 leaves the edge module's `local.api_host_name` unrendered and `TAYZU_EDGE_006` goes red, so the origin inlines `"tayzu-api.${var.environment_default_domain}"` instead (no policy loosened). The budget's start date is the first day of the plan's month (`plantimestamp()`) with `ignore_changes = [time_period]`, because Azure refuses a start date in a past month. The root gains `local.database_server_name`, the `vault_name` pattern. **Orchestrator choice following the D2 and Q41 precedents, open to Checkpoint 2.** |
| Q107 | Defender plans per environment and sub-plans (found in task 8.9) | The four plans are subscription-wide, so if sandbox and production share one subscription, two states manage the same plans and destroying one environment turns Defender off for both; D16 names no sub-plan (Defender for Storage V2, Key Vault per-vault). Decision: `defender_plans_enabled` is `true` in both environment files, as Q35 says, and `049` sets sandbox to `false` if the two environments share a subscription, as it does when Visma's landing zone already manages Defender; no sub-plan is pinned, and `049` records the sub-plan and malware-scanning cost Azure applies. **Orchestrator choice following Q35, open to Checkpoint 2.** |
| Q108 | Group 9 in one cycle (found at task 9.1) | Tasks 9.1 to 9.5 each verify one part of the same `.github/workflows/deploy.yml` in the same `apps/api/src/deploy-workflow.test.ts`, so a workflow that makes one task green is the file the others test. Decision, the Q83, Q99 and Q101 precedent: one red phase writes the five tasks' tests, one `describe` per task named by its task number, one green phase writes the workflow, and the five are committed together. **Orchestrator choice following Q83, Q99 and Q101, open to Checkpoint 2.** |
| Q105 | New High findings in both images (CI run on `d311dd4`, 2026-12-18) | Grype's database added four High findings in Node 22.23.5 of the API image (CVE-2026-143941, CVE-2026-143942, CVE-2026-143943, CVE-2026-143948, fixed in 22.24.0) and six in the Cerbos 0.58.0 sidecar (`golang.org/x/net` v0.63.0: GO-2026-7051, GO-2026-7052, fixed in 0.64.0; Go stdlib go1.27.4: GO-2026-7037, GO-2026-7038, GO-2026-7051, GO-2026-7052, fixed in 1.27.5), all fixed only in releases younger than the 14-day rule. Decision: waive the ten through the audited waiver path of `docs/security/dependencies.md` until 2027-01-08, with their reachability, and move the Node build and distroless pins and the Cerbos pin once fixed releases are 14 days old. The waiver parser (`scripts/ci/image-scan-findings.ts`) learns Go vulnerability ids (`GO-YYYY-NNNN`) and Go module paths (`golang.org/x/net`), which it refused. _Alternatives_: bump now and skip the 14-day rule (rejected: the rule exists for exactly this); leave CI red (rejected: blocks every merge for weeks). Answered by the human in chat on 2026-12-20, recommended option. |
| Q109 | One revision per release target (found in the group 9 red phase) | `az containerapp update --image` changes one container per call, so the API and its Cerbos sidecar would get two revisions in a row, with a window where the application and the policy bundle come from different commits, against J2. Decision: each app and job is updated once with `--yaml`, from a YAML the workflow generates with both images named by `@sha256:` digest, so one revision runs both; the tests read the digests from the generated YAML. Two orchestrator choices go with it: a pull request plans the sandbox only (one approval, and production's state is never decrypted for unmerged code), and the plan artifact is kept 1 to 7 days (the workflow uses 1). _Alternative_: two `--image` updates per target, the sidecar first (rejected: the J2 window). Answered by the human in chat on 2026-12-20, recommended option. |
| Q110 | One exclusions list for two documents (found in the group 11 red phase) | D13 has the converter fail on an exclusion that matches no operation, but one `scripts/ci/dast-exclusions.json` serves both the catalog and the identity document, and its existing `DELETE /v1/organization` entry matches only the identity one. Decision: each entry gains `document` (`catalog` or `identity`) and `coveredBy` (the existing test file that covers the operation); the converter applies only its document's entries and fails on one that matches nothing. The converter sets every `{user}` path parameter's example to the target user that `zap-seed.ts` creates; the `/v1/users/{user}/...` operations are never excluded, while operations on `{credential}` or `{invitation}`, `DELETE /v1/service-accounts/{user}` and `DELETE /v1/organization` may be, each with its reason and covering test. Group 11's tasks 11.1 to 11.3 run as one red-green cycle (the Q108 precedent). Amends D13. **Orchestrator choice, open to Checkpoint 2.** |
| Q111 | Request bodies for the identity scan (found in the group 11 green phase) | `openapi/identity.openapi.json` has no request schema by design (the router hand-parses its input), so ZAP sends no body and every operation that needs one answers 400, failing the coverage check of D13; ZAP also refuses a path parameter with no `schema`. Decision: a committed file of one example body per identity operation that needs one; the converter injects each as the operation's `requestBody` (JSON, with the example) and a `{type: string}` schema on schema-less path parameters, in the DAST copy only; a unit test parses every example with the router's own input parser, so a drift fails CI; the examples are idempotent (for example status `active`), so the scan order cannot disable the target user before another operation. The published contract and its "no schema" choice stay unchanged. _Alternatives_: request schemas in the published document (rejected: reverses that choice and changes the public contract); requiring only that body operations are sent (rejected: weakens the scan where it matters most). Amends D13 and Q110. Answered by the human in chat on 2026-12-20, recommended option. |
| Q112 | A target user every operation can act on (found in the Q111 green phase) | Q111's example `active` is not a status the router accepts (`Active` and `Disabled` only, spec `043`), and no status change is idempotent: `admin_enable` is allowed only from `Disabled` (`packages/auth/src/identity/user-status.ts`). `POST /v1/users/{user}/mfa/reset` also refuses a target with no enrolled factor (`apps/api/src/identity/mfa-reset.ts`). Decision: `zap-seed.ts` signs the target user in with its temporary password, sets a password and enrolls TOTP (the admin's path), then disables it as the admin; the status example is `{"status": "Active"}`, so the scan's first `PUT` re-enables the target and answers 2xx in any order, and the target's other operations do not depend on its status. The state machine of `043` is unchanged. _Alternative_: let `admin_enable` accept `Active` to `Active` (rejected: changes `043`'s state machine). The red test that required `active` is corrected to `Active`. Amends Q111. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q113 | Fake test values flagged by gitleaks (found after task 11.3) | Two fake values in `zap-seed.test.ts` (a temporary-password marker and a base32 TOTP secret) were pushed and failed the full-history secret scan; they were replaced by low-entropy fake values and the commit was replaced with a force-push with lease on the change's own branch, so no allowlist entry was added. Answered by the human in chat on 2026-12-20, recommended option. |
| Q114 | The collector image in CI and the release (SSA Mode A B1) | No workflow built, scanned or released `config/otel-collector/Dockerfile`, against D7 and Q48 (an SBOM and a failing scan per image). Decision: the CI `image` job builds the collector, makes its SBOM and scans it; the release builds and pushes `tayzu-otel-collector` by commit SHA and updates the collector app once with `--yaml`, by digest, before the API. Amends D7 and D9. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q115 | The unauthenticated OTLP receiver (SSA Mode A N1) | The receiver relies on IP restrictions only. Decision: record the residual in ADR-0030 and `attack-surfaces.md`, and add the ticket "OTLP receiver authentication"; the registry and ACS diagnostic logs (N2) become a ticket too. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q116 | The workloads' first images (SSA Mode A B2) | The apps and jobs exist only with `workload_secrets_ready`, their module preconditions require an image, but the root passed none and the images were built only by the release, after the apply. OpenTofu uses the image only at creation (`ignore_changes`). Decision: root variables `application_image`, `cerbos_image` and `otel_collector_image`, nullable and validated as `<registry>/<repository>@sha256:<64 hex>`, passed to the containers module (the application image to the API and every job). On a dispatch, a first `images` job in `release-<env>` with the release identity builds and pushes the three images by commit SHA (also tagged `master`) and hands their digests to the plan; the release job deploys those same digests and builds nothing. On a pull request, the plan job resolves each image to the digest running now (`az containerapp show`, the plan identity's Reader), or, for an app or job that does not exist yet, to the digest of the `master` tag in the registry, which needs `AcrPull` for the plan identity on the resource group, granted by the bootstrap; with neither, the variable stays unset and no app is created. The images are scanned by the CI `image` job of the same commit: the `images` job holds an OIDC token, so it runs no repository script (b7). Amends D5, D9 and Q46. _Alternatives_: only a dispatch may create the apps (rejected: the pull request that turns on `workload_secrets_ready` would show a failing plan); a `049` gate (rejected: `049` would change the IaC outside Q22). Answered by the human in chat on 2026-12-21, recommended option. |
| Q117 | Three findings of the SSA Mode A re-check after Q116 | F1: the registry row of `attack-surfaces.md` and the registry roles of `secrets.md` name only the workloads as pullers; they gain the plan identity's `AcrPull`, and `049`'s rehearsal confirms whether Reader alone lets `az acr manifest show-metadata` read the `master` tag, in which case the bootstrap drops `AcrPull`. F2: the `images` job builds the three images before `azure/login` and `az acr login`, so no Azure or registry credential is on the runner while the repository's Dockerfiles run. F3: before building, the `images` job fails unless CI's image job (the check run that builds, scans and records the SBOMs) concluded `success` for `$GITHUB_SHA`, read with an inline `gh api` call and `checks: read`, so a dispatch never pushes a commit whose images failed the scan; the pushed bytes are a rebuild of that commit, a residual recorded in ADR-0031. Amends Q116. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q118 | Security review (task 13.4): a dispatch from an unmerged branch with `environment=production` skips `images` and still runs `plan` under `plan-production`, so the plan identity decrypts production's state for unmerged code, against Q109 | The plan job's `if:` also requires `github.event_name == 'pull_request' \|\| github.ref == 'refs/heads/master'`, so a dispatch plans only from `master` and a pull request still plans the sandbox (Q109, Q116). The real control is GitHub's: `plan-production`'s deployment branches are limited to `master` (N4, settings checklist item 2), because a branch can rewrite the workflow file. `plan-sandbox` keeps accepting pull requests. **Orchestrator choice under the human's standing instruction to take the recommended option, open to Checkpoint 2.** |
| Q119 | How task 13.3 reviews the previous year's open improvement items (Q40), and the training attestation (Q20) | The orchestrator gathers the tickets of `002`, `043`, `044`, `045`, `003`, `048` and `046` into one table (`ssa-record.md`). The human approves it as is: open items stay as tickets, and items that need the deployed state go to `049`'s SSA. The human confirms the security training is completed; its date is recorded before the merge. Answered by the human in chat on 2026-12-21, recommended option. |
| Q120 | Archive `046` before the training completion date is known | Archive now: task 13.3 is closed with the training confirmed by the human on 2026-12-21 and its completion date pending, carried as a ticket to `049`'s SSA. Task 1.5 stays open, handed to `049` as its first gate (`G-SECOND-HUMAN`). Answered by the human in chat on 2026-12-21, recommended option. |

## Open Questions

None. Every scope question was asked in chat and answered on 2026-11-30 (Q1 to Q20); the human
answered Q22, Q26 and Q39 on 2026-12-04, the other orchestrator's choices of Q21 to Q40 were
accepted with the proposal at Checkpoint 1 on 2026-12-04 ("apruedo dale"), and task 1.1's questions
were answered on 2026-12-04 (Q41 to Q52), and so were task 1.2's (Q53 to Q57). No second human
exists yet (Q49): task 1.5 stays open, and naming that person is the first gate handed to `049`.
