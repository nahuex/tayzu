# Tasks: 046-azure-deployment-and-first-release

**How to execute these tasks (Agentic TDD).** Every task below, except the tasks marked
_(setup)_, is **one self-contained red-green-refactor cycle**:

1. **Red.** The `test-writer` writes only the test named in the task's _Verify_ clause, with its
   fixtures, runs it and shows it **fails for the expected reason**: a missing behaviour or a
   missing resource argument, not a typo or a missing import.
2. **Green.** The `implementer` writes the minimum production code, IaC, configuration or workflow
   text that makes the test pass, without changing the test.
3. **Refactor.** Clean up with every test green, then run `pnpm --filter <pkg> test`, `pnpm lint`,
   `pnpm typecheck` and, for any task that touches `infra/`, `bash scripts/ci/infra-check.sh`.
4. The orchestrator ticks the box and commits with the task number (for example
   `feat(infra): 5.1 database server invariants`).

Every test is a Vitest file (design D2, D15, Q22): manifest tests over the JSON files the HCL reads,
and Checkov policy tests that run the pinned Checkov over `infra/` with the platform's own policies,
kept as fixtures under `infra/__fixtures__/checkov/` (ids `TAYZU_<AREA>_<NNN>`) and asserting zero
failed checks for the ids the task names. The `test-writer` writes the policies and the test, the
`implementer` writes the HCL, and `.claude/hooks/tdd-path-guard.sh` is unchanged. Values computed
only at plan time are not visible to these checks and are verified in `049` (design Risks). No task
runs `tofu apply`, logs in to Azure or needs a subscription: every Azure-only check is a step handed to
`049` (design "Gates handed to `049`").

A task marked **(Checkpoint 3)** adds a database migration: stop before applying it and present the
SQL in chat for the human's separate, explicit approval (root `CLAUDE.md`). This change has one
migration (task 10.2) and no Cerbos policy change; a policy change found necessary during
implementation is asked in chat first and stops at Checkpoint 3 before any file under `policies/`
is written.

Tasks follow the Resolved decisions Q1 to Q40 of `design.md`. A later answer of the human becomes
a row from Q41 on, and a task it changes is amended before it is started. After every group that
adds telemetry, the `observability-auditor` subagent checks that the declared names really exist.
Scenario names in quotes refer to `specs/<capability>/spec.md` of this change.

## 1. Pre-assessment and setup

- [ ] 1.1 _(setup)_ First, at the start of implementation, run the `vcdm-ssa-validator`
      pre-assessment (Mode A) of this change's proposal, specs, design and tasks against SEC01-SEC16,
      and a drift-check of the files the design names against `master`:
      `.github/workflows/ci.yml`, `.github/workflows/identity-maintenance.yml` and its test,
      `.github/CODEOWNERS`, `.github/dependabot.yml`, `scripts/ci/` (`local.sh`, `dast.sh`,
      `dast-openapi.ts`, `dast-coverage.ts`, `dast-exclusions.json`, `zap-seed.ts`, `syft.sh`,
      `gitleaks.sh`, `Dockerfile.images`), `apps/api/package.json`, `apps/api/scripts/script-config.ts`
      (`SCRIPT_VARIABLES`), `apps/api/src/config.ts` (the rate-limit loaders), `apps/api/src/telemetry.ts`,
      `packages/db/src/` (`run-migrations.ts`, `harness.ts`, the runtime-role list), the migrations
      journal, the three telemetry contract modules, `docs/security/secrets.md`,
      `docs/security/data-retention.md`, `docs/architecture/system-diagram.md` and
      `.claude/hooks/tdd-path-guard.sh`. Name the instrumentation scope that the installed
      `better-auth` adapter uses for its spans (design D8). Fix mechanical drift in place in the
      Context of `design.md`; ask every scope or design conflict and every new question in chat with 2
      to 4 options and a recommendation, and record each answer as a Resolved decision from Q41 on.
      At implementation time it is repeated as a last drift-check against `master`, adjusting
      import paths, line references and names only, with no scope change. Verify: the report is
      attached to the PR with zero open blocking gaps or an explicit deferral recorded, every
      question has a Resolved decision row, and a short note in the PR description states what was
      adjusted.
- [ ] 1.2 _(setup)_ Pin the tools and record the facts the design leaves to this task (design D1,
      D2, D4, D5, D7, D8, D10): the OpenTofu release, the `azurerm` provider (and `azapi` only if a
      later task needs it), TFLint and its `azurerm` ruleset, Checkov, the OTel Collector contrib
      image, the Node 22 build and distroless runtime images, each the latest release at least 14
      days old on the day of the pin and checked against its published security advisories, run from
      a digest-pinned image or a SHA-256-verified binary (the `gitleaks.sh` pattern) and listed in
      `scripts/ci/Dockerfile.images` where it is an image; and record the region with PostgreSQL 18
      GA (asked in chat if both candidates qualify, Q37), the database SKU, the WAF rule-set versions,
      the state-encryption key providers of the pinned OpenTofu (Q30), whether the provider offers a
      write-only administrator password, the documented actions for sending ACS email with an Entra
      token and whether a built-in role is that narrow, the job start action names, the Log
      Analytics table names of design D10, the `pnpm deploy` flags for workspace packages, and the
      `azuremonitor` exporter's status in the pinned contrib release, and that the pinned Checkov
      accepts YAML custom policies through `--external-checks-dir` and variables through
      `--var-file` for Terraform. Verify: each tool has a row in
      `docs/security/dependencies.md` (version or digest, publisher, licence, date, advisory check),
      each fact has a line in the Context of `design.md`, `.github/dependabot.yml` gains the
      `terraform` ecosystem for `/infra` and the new Dockerfile directories, and `pnpm lint` passes.
- [ ] 1.3 _(setup)_ Move `tsx` to an exact runtime dependency of `@tayzu/api` (design D7, Q10),
      re-checking the 14-day rule, and keep the root devDependency only if a root script still needs
      it. Verify: `pnpm install` succeeds with `esbuild` still blocked in `pnpm-workspace.yaml`,
      `pnpm why tsx` shows one copy, `pnpm audit --prod --audit-level=high` reports nothing, and
      `pnpm --filter @tayzu/api test` stays green.
- [ ] 1.4 _(setup)_ Scaffold the IaC: `infra/` with `versions.tf` (the pins of 1.2), `backend.tf`
      (partial `azurerm` configuration with Entra authentication), `encryption.tf`, an empty
      `main.tf`, `infra/environments/sandbox.tfvars.json` and `production.tfvars.json`, the empty
      modules of design D1, the committed `.terraform.lock.hcl` with the hashes of every CI platform,
      an empty `infra/__fixtures__/checkov/` for the custom policies, and `scripts/ci/infra-check.sh`
      (`tofu fmt -check`, init without backend, `tofu validate`, TFLint, and Checkov's built-in
      checks plus the custom directory once per environment variables file), called from a new
      `infra` job in `.github/workflows/ci.yml` and a step of `scripts/ci/local.sh`. Verify:
      `bash scripts/ci/infra-check.sh` passes on the scaffold and fails on an unformatted scratch file, and `apps/api/src/ci-infra-workflow.test.ts` covers the
      `infra` job (pinned tools, `permissions: contents: read`, no Azure login, runs on every change
      to `infra/`).
- [ ] 1.5 _(setup)_ The second human (Q12): once the human names that person in chat,
      `.github/CODEOWNERS` adds them to every entry and gains `/infra/**`, `/config/**`,
      `/Dockerfile` and `/.dockerignore`. Verify: `identity-maintenance-workflow.test.ts`'s
      `CODEOWNERS` rule (extended) asserts two owners on each workflow, script and IaC path; the task
      stays open, and the PR says so, until the name is given.

## 2. Container images

- [ ] 2.1 The application image's build rules (design D7). Verify:
      `apps/api/src/dockerfile.test.ts` covers "The image does not run as root": every `FROM` pinned
      by digest, a non-root `USER` in the final stage, `pnpm deploy --filter @tayzu/api --prod`, the
      web `dist` copied with `WEB_DIST_DIR` set, an exec-form default command
      `node --import tsx src/main.ts`, no `ENV` or `ARG` named after a Secret-class variable of
      `docs/security/secrets.md`, and `.dockerignore` excluding `.env*`, `.git` and `node_modules`.
- [ ] 2.2 The Cerbos sidecar image (design D7, J2). Verify: `apps/api/src/dockerfile.test.ts`
      covers `config/cerbos/Dockerfile`: `FROM` the Cerbos digest of `ci.yml`, `policies/` and
      `config/cerbos.production.yaml` copied in, and the production file named by the entry point;
      and `scripts/ci/image-smoke.sh` (task 2.3) shows the built sidecar compiles the policies and
      answers a check.
- [ ] 2.3 The image serves the API and the web app (design D7). Verify: `scripts/ci/image-smoke.sh`
      builds both images and runs them against the local PostgreSQL with `NODE_ENV=production` and
      the e2e script's local values, covering "The image serves the API and the web app"
      (`/healthz` 200, an app page with the CSP and HSTS headers, an API route answering as from
      source), and `apps/api/src/image-smoke-script.test.ts` asserts the script's steps and that it
      prints no connection string.
- [ ] 2.4 Every job command starts from the image (design D6, D7). Verify:
      `scripts/ci/image-smoke.sh` covers "Every job command starts from the image": each command of
      `infra/workloads.json` run in the image without configuration exits with that script's fixed
      configuration error, and `apps/api/src/image-smoke-script.test.ts` asserts the list equals the
      manifest's job commands.
- [ ] 2.5 _(setup)_ CI: a new `image` job in `ci.yml` runs `image-smoke.sh` and `scripts/ci/syft.sh`
      over both images, uploading each SBOM; `scripts/ci/local.sh` gains the step. Verify:
      `apps/api/src/ci-infra-workflow.test.ts` (extended) covers the job, and `pnpm ci:local` runs it
      green.

## 3. The telemetry collector

- [ ] 3.1 Better Auth error text is removed (design D8, `048` Q40). Verify:
      `apps/api/src/otel-collector.int.test.ts` starts the pinned collector image with
      `config/otel-collector/config.yaml` and the file-exporter overlay
      `apps/api/src/__fixtures__/otel-collector-overlay.yaml`, and covers "Authentication library error
      text never leaves the platform" (a span of the scope named by task 1.1 with an error status
      message and an `exception` event carrying a marker exports with neither, and the marker is in
      no exported record), while a span of another scope keeps its status message.
- [ ] 3.2 Addresses and queries are removed (design D8, G1). Verify:
      `apps/api/src/otel-collector.int.test.ts` covers "Client addresses and queries are removed" for
      `client.address`, `url.query`, `http.client_ip` and `net.sock.peer.addr` on server and client
      spans.
- [ ] 3.3 Security and audit signals pass unchanged (design D8, G2). Verify:
      `apps/api/src/otel-collector.int.test.ts` covers "Security and audit signals pass unchanged": one
      log record for every `auth.security.*`, `catalog.audit.*` and `catalog.security.*` event and
      `identity.internal_error` declared in the contract modules (read from them, not listed by hand),
      and the T5b counters, each exported exactly once with its attributes unchanged.
- [ ] 3.4 Real API telemetry through the collector (design D8, D15). Verify:
      `apps/api/src/otel-collector.int.test.ts` covers an API started from source with its OTLP
      endpoint at the collector, where a forced Better Auth adapter error (a broken auth pool) leaves
      no database error text in any exported record, and resource attributes carry `service.name` and
      `deployment.environment.name`.
- [ ] 3.5 _(setup)_ Run the `observability-auditor` over group 3; `docs/adr/0030-telemetry-path-through-a-collector.md`
      (Context, Decision with the processing rules, Alternatives: the ACA managed agent, the Azure
      Monitor distro in-process; Consequences: the ingestion string as a Key Vault secret read by the
      collector's identity, no sampler), and the
      collector rows of `docs/security/dependencies.md`. Verify: the auditor reports no undeclared or
      missing name, and `pnpm lint` passes.

## 4. IaC root, environments and the edge

- [ ] 4.1 The environment files hold only the declared differences (design D1). Verify:
      `apps/api/src/infra-environments.test.ts` covers "Both environments validate from the same
      root" at the data level: both files have the same keys, differ only in the keys design D1
      lists, name one region from the allowed list, and hold no required-but-uncommitted input
      (public host name, addresses, budget amounts, client id).
- [ ] 4.2 The backend and state encryption (design D2). Verify:
      `apps/api/src/infra-state.test.ts` (text rules over `infra/backend.tf` and
      `infra/encryption.tf`, which Checkov does not inspect) covers "The state is encrypted and
      reached through Entra ID": the backend uses Entra authentication and no access key or SAS
      token, and the `encryption` block enforces state and plan encryption with no unencrypted
      fallback.
- [ ] 4.3 One region per environment (design D1). Verify: `apps/api/src/infra-network.test.ts`
      covers "Both environments validate from the same root" with policy `TAYZU_NET_006` (every
      resource that has a `location` takes it from the root's region variable) and zero failed
      checks with each environment's variables file; the `test-writer` also writes the shared Checkov
      runner under `apps/api/src/__fixtures__/`.
- [ ] 4.4 The network and the internal application environment (design D3, D4). Verify:
      `apps/api/src/infra-network.test.ts` covers "The application environment has no public
      endpoint" with policies `TAYZU_NET_002` (a VNET with the infrastructure, delegated database and
      private-endpoint subnets), `TAYZU_NET_003` (the Container Apps environment internal, with a
      workload profile) and `TAYZU_NET_004` (no container app with external ingress).
- [ ] 4.5 Front Door, WAF and the custom domain (design D3, Q34). Verify:
      `apps/api/src/infra-edge.test.ts` covers "The edge filters and limits traffic" with policies
      `TAYZU_EDGE_001` (Front Door Premium), `TAYZU_EDGE_002` (a Private Link origin to the
      environment), `TAYZU_EDGE_003` (a WAF policy in prevention mode with the managed and bot rule
      sets of task 1.2), `TAYZU_EDGE_004` (the global and the assets rate-limit rules, thresholds from
      variables) and `TAYZU_EDGE_005` (a managed certificate and minimum TLS 1.2 on the custom domain,
      its DNS records in the zone); `infra-environments.test.ts` covers the thresholds' values.
- [ ] 4.6 _(setup)_ Docs: `docs/adr/0029-front-door-waf-over-private-link.md` (Context, Decision,
      Alternatives: ACA ingress alone, Application Gateway, a public environment with the service tag;
      Consequences: two hops, thresholds tuned in `049`, `002:619-622` unchanged) and the ingress rows
      of `docs/security/attack-surfaces.md`. Verify: `pnpm lint` passes.

## 5. Data stores, vault and registry

- [ ] 5.1 The database server's data rules (design D4). Verify: `apps/api/src/infra-database.test.ts`
      covers "Backups and TLS are set in both environments" with policies `TAYZU_DB_001` (major 18,
      private access in the delegated subnet), `TAYZU_DB_002` (`require_secure_transport` on and
      `azure.extensions` allowing `pg_trgm`), `TAYZU_DB_003` (7-day backups, geo-redundant backup off)
      and `TAYZU_DB_004` (Entra and password authentication, a PIM group as Entra administrator).
- [ ] 5.2 High availability by environment (design D4, Q7). Verify:
      `apps/api/src/infra-database.test.ts` covers "High availability differs by environment" with
      policy `TAYZU_DB_005` (zone-redundant HA when the HA variable is on, none when off), zero failed
      checks with each variables file, and `infra-environments.test.ts` asserting the variable is on
      in production only.
- [ ] 5.3 The database and the key vault are private (design D4). Verify:
      `apps/api/src/infra-network.test.ts` covers "The database and the key vault are private" with
      policies `TAYZU_NET_001` (public network access off on the PostgreSQL server and the key vault)
      and `TAYZU_NET_005` (a private endpoint for the vault, private DNS zones for both linked to the
      VNET), and `apps/api/src/infra-vault.test.ts` covers policy `TAYZU_KV_001` (RBAC authorization,
      purge protection, 90-day soft delete).
- [ ] 5.4 No secret value in the IaC (design D4). Verify: `apps/api/src/infra-secrets.test.ts` covers
      "A literal secret in the IaC is refused" (a scratch manifest with a literal for a Secret-class
      name of `docs/security/secrets.md` is rejected, naming the variable only) and, on the real files,
      no `azurerm_key_vault_secret` or `random_password` resource, no Secret-class name with a value in
      any `infra/**/*.json`, and gitleaks over `infra/` clean.
- [ ] 5.5 The registry (design D5, Q39). Verify: `apps/api/src/infra-registry.test.ts` covers
      policies `TAYZU_ACR_001` (admin user and anonymous pull off on a registry with a public endpoint),
      `TAYZU_ACR_002` (exactly one `AcrPush` assignment, to the pipeline's federated apply identity) and
      `TAYZU_ACR_003` (`AcrPull` only to the workloads' managed identities, and no other role on the
      registry).

## 6. Workloads and their configuration

- [ ] 6.1 Each job's variables match its script (design D6). Verify:
      `apps/api/src/infra-workloads.test.ts` covers "A job's variables match its script's
      declaration": every job of `infra/workloads.json` names a package script of `apps/api` or
      `@tayzu/db`, and receives exactly the variables `SCRIPT_VARIABLES`
      (`apps/api/scripts/script-config.ts`) declares for it plus the telemetry and identity variables,
      and a scratch script with an extra variable fails the check.
- [ ] 6.2 Secret-class variables are references (design D4, D6). Verify:
      `apps/api/src/infra-workloads.test.ts` covers "Secret-class variables reach workloads only as
      references": every variable that `docs/security/secrets.md` classifies as Secret is a Key Vault
      secret name in the manifest, never a plain value, with no exception: the collector's ingestion
      connection string is a Key Vault secret of the collector too.
- [ ] 6.3 The API's configuration (design D6). Verify: `apps/api/src/infra-workloads.test.ts`
      covers "One public origin in every variable", "The proxy trust matches
      the ingress" and "Retired variables and the test environment are never configured" (the four
      origin variables from one host name, hops 2 and the infrastructure subnet's range,
      `NODE_ENV=production`, `EMAIL_PROVIDER=acs`, `MOUNT_IDENTITY_ROUTES` from a variable defaulting to
      `false`, no `BETTER_AUTH_SECRET` or `ACS_CONNECTION_STRING`, every variable `loadConfig`
      requires outside test present).
- [ ] 6.4 The API app's shape (design D6, Q33). Verify: `apps/api/src/infra-containers.test.ts`
      covers policies `TAYZU_APP_001` (`minReplicas 1` and `maxReplicas` from the ceiling variable),
      `TAYZU_APP_002` (liveness and startup probes on `/healthz`) and `TAYZU_APP_003` (two containers,
      the sidecar's address on loopback) and a text rule of the same file asserting every container
      image in `lifecycle.ignore_changes`, with `infra-environments.test.ts` asserting the ceilings 3
      and 2.
- [ ] 6.5 The jobs' sidecars, triggers and schedules (design D6). Verify:
      `apps/api/src/infra-workloads.test.ts` covers "Sidecars and schedules follow each job's design"
      in `infra/workloads.json`, and `infra-containers.test.ts` covers policy `TAYZU_APP_004` (every
      job's trigger type from the manifest field the design names), for the
      seven jobs of the design's table (the purge job disabled through its variable, the warning and
      prune jobs daily, the four manual jobs, the sidecar only on backfill and reconcile, and the
      migration role's secret referenced by the migration job only).
- [ ] 6.6 The collector app (design D6, D8, Q26). Verify: `apps/api/src/infra-containers.test.ts`
      covers policy `TAYZU_APP_005` (one internal replica with HTTPS internal ingress and its own
      identity), and `infra-workloads.test.ts` covers the configuration of group 3 carried in the
      image, the ingestion connection string as a Key Vault reference read by the collector's identity,
      and every other workload's OTLP endpoint pointing at the collector.
- [ ] 6.7 _(setup)_ Docs: `docs/security/secrets.md` gains the per-workload secret table (each job
      and app, its identity, its Key Vault secret names), with the collector's ingestion connection
      string as a Secret-class Key Vault secret read only by the collector's identity and set out of
      band in `049`; `docs/security/attack-surfaces.md` records the replica ceiling and the per-replica
      budgets (D10 of the inventory). Verify: `pnpm lint` passes and `config.test.ts`'s secrets-table
      assertion holds.

## 7. Identities and roles

- [ ] 7.1 One identity per workload and secret-scoped reads (design D5). Verify:
      `apps/api/src/infra-identities.test.ts` covers, with policies `TAYZU_ID_001` (every container
      app and job has a user-assigned identity) and `TAYZU_ID_002` (every `Key Vault Secrets User`
      assignment is scoped to a secret, never to the vault), "A workload cannot read another workload's secret"
      (one user-assigned identity per workload, each `Key Vault Secrets User` assignment scoped to one
      secret declared by its workload in the manifest).
- [ ] 7.2 No broad role for a workload (design D5). Verify: `apps/api/src/infra-identities.test.ts`
      covers "No workload holds a broad role" with policy `TAYZU_ID_003` (no assignment to a workload
      identity names Owner, Contributor, User Access Administrator or a role-assignment role).
- [ ] 7.3 The email resource and its narrow role (design D5, Q3). Verify:
      `apps/api/src/infra-email.test.ts` covers "The email role is narrow" with policies
      `TAYZU_ACS_001` (the custom role holds only the actions recorded by task 1.2 and is assignable
      only at the ACS resource), `TAYZU_ACS_002` (Europe as the data location, a dedicated domain,
      engagement and click tracking off) and `TAYZU_ACS_003` (SPF, DKIM and DMARC records in the DNS
      zone), and `infra-workloads.test.ts` covers the assignees (the API, the warning job and the
      operator group).
- [ ] 7.4 The maintenance identity (design D5, C4). Verify: `apps/api/src/infra-identities.test.ts`
      with policy `TAYZU_ID_004` (the custom role's actions are only job read and start) and
      `apps/api/src/identity-maintenance-workflow.test.ts` (extended) cover "The maintenance
      identity starts only its three jobs": the custom role's actions and its three job scopes, and the
      job names equal to the ones the workflow starts.
- [ ] 7.5 _(setup)_ Docs: `docs/security/secrets.md` records the bootstrap (state storage controls,
      the plan, apply and maintenance identities and their federated credential subjects) required by
      ADR-0027:44-46, and the role-assignment table; `docs/adr/0005-azure-container-apps-hosting.md`
      (issue #44). Verify: `pnpm lint` passes.

## 8. Monitoring, retention, alerts and budget

- [ ] 8.1 Retention of the security tables (design D10, Q38). Verify:
      `apps/api/src/infra-monitoring.test.ts` covers "Retention is set on every security table" with
      policies `TAYZU_MON_001` (each table of task 1.2 at 365 days interactive and 730 total) and
      `TAYZU_MON_002` (workspace default 365, a workspace-based Application Insights resource).
- [ ] 8.2 Diagnostic settings (design D10). Verify: `apps/api/src/infra-monitoring.test.ts` covers
      "Platform resources send their logs" with policy `TAYZU_MON_003` (a connection-graph check that
      each resource has a diagnostic setting to the workspace) for Front Door, the Container Apps environment's log
      destination, the database server and the key vault.
- [ ] 8.3 Alerts reference declared names only (design D11). Verify:
      `apps/api/src/infra-alerts.test.ts` covers "An alert on an undeclared name is refused": every
      telemetry name in `infra/alerts/alerts.json` and the `.kql` files is declared by a contract
      module (imported, not copied), and a scratch query with an undeclared name fails, naming the
      alert and the name.
- [ ] 8.4 Every alerting gate has an alert (design D11, Q32). Verify:
      `apps/api/src/infra-alerts.test.ts` covers "Every alerting gate has an alert" against the gate
      list of the design's alert table (G7 to G13, H2, the prune, the purge failures, D8 and platform
      health), each with a severity, a frequency, a window and the action group, the CSP rule a
      baseline trend, and the orphan-marker rule joining the two audit events over 15 days.
- [ ] 8.5 Job-run alerts (design D11, G10). Verify: `apps/api/src/infra-alerts.test.ts` covers the
      warning job's missed-run (26 hours) and failed-execution rules, the purge job's failed-execution
      rule and the prune job's two rules, each reading the job by its manifest name.
- [ ] 8.6 The action group and the budget (design D11, Q11, Q13). Verify:
      `apps/api/src/infra-monitoring.test.ts` covers policies `TAYZU_MON_004` (every scheduled query
      and metric alert rule names the one action group), `TAYZU_MON_005` (the owner and GSOC email
      receivers from variables, no literal address) and `TAYZU_MON_006` (the monthly budget with 50, 80
      and 100 % actual and 100 % forecast notifications to the action group); and
      `apps/api/src/infra-environments.test.ts` covers "Addresses are not committed".
- [ ] 8.7 Defender for Cloud (design D16, Q35). Verify: `apps/api/src/infra-subscription.test.ts`
      covers policy `TAYZU_SUB_001` (the four plans, each counted on `defender_plans_enabled`) and
      `infra-environments.test.ts` asserting the variable's value per environment.

## 9. The deployment workflow

- [ ] 9.1 Triggers, permissions and pins (design D9). Verify: `apps/api/src/deploy-workflow.test.ts`
      (on the workflow reader of `identity-maintenance-workflow.test.ts`, moved to a shared fixture if
      needed) covers `pull_request` on `infra/**` and `workflow_dispatch` with an environment choice,
      top-level `permissions: contents: read`, `id-token: write` only on jobs that log in, every
      `uses:` pinned by a 40-character SHA, a concurrency group per environment, and no
      `${{ inputs.* }}`, `github.event.*` or `github.head_ref` inside `run:`.
- [ ] 9.2 The workflow is inert until enabled (design D9, Q29). Verify:
      `apps/api/src/deploy-workflow.test.ts` covers "The workflow is inert until enabled": every job
      that logs in to Azure has `if:` requiring `vars.TAYZU_DEPLOY_ENABLED == 'true'`.
- [ ] 9.3 Plans in a reviewed environment (design D9, Q29). Verify:
      `apps/api/src/deploy-workflow.test.ts` covers the plan job: environment `plan-<env>`, the plan
      identity's client id from that environment, `tofu plan` with the environment's file, no plan
      file uploaded, no `apply`.
- [ ] 9.4 An apply waits for a human (design D9, Q12). Verify:
      `apps/api/src/deploy-workflow.test.ts` covers "An apply waits for a human": the apply and release
      jobs run only on the default branch, in environment `deploy-<env>`, apply the plan they produced,
      and hold no stored cloud secret.
- [ ] 9.5 Migrations first, then the release (design D9, J1, J2). Verify:
      `apps/api/src/deploy-workflow.test.ts` covers "Migrations run before the release and stop it on
      failure": both images built and pushed with the commit SHA, the migration job updated, started and
      awaited to a terminal state with a non-success failing the job, then the jobs' images, then the API
      revision, then a smoke request; the same sidecar image digest given to the API and to both
      sidecar jobs.
- [ ] 9.6 _(setup)_ Docs: `docs/adr/0031-one-image-and-release-mechanics.md` (one image, `tsx` at
      runtime, images outside OpenTofu, migrations as a job; Alternatives: esbuild bundles, per-job
      images, OpenTofu-owned images) and the deployment section of `docs/security/secrets.md` (the
      environments, their reviewers, the enabling variable). Verify: `pnpm lint` passes.

## 10. Prune of `auth.rate_limit` (`048` Q41)

- [ ] 10.1 Declare the prune names before the code: the span `auth.rate_limit.prune`, the counters
      `tayzu.auth.rate_limit.pruned` and `tayzu.auth.rate_limit.prune_runs` with
      `tayzu.auth.rate_limit.prune.outcome`, and the events `auth.rate_limit.prune_completed` and
      `auth.rate_limit.prune_failed` in `packages/auth/src/telemetry/contract.ts` and its mirror
      `packages/authz/src/telemetry/contract.ts` (design D12, Observability contract). Verify:
      `packages/auth/src/telemetry/contract.test.ts` asserts every name in both modules, the `auth.*`
      subsets stay equal, and `pnpm otel-smoke-check` stays green.
- [ ] 10.2 (Checkpoint 3) Migration `0018_rate_limit_prune_role` (design D12, Q31): the guarded
      `tayzu_rate_limit_prune` role, `USAGE` on `auth`, `SELECT (id, last_request)` and `DELETE` on
      `auth.rate_limit`, with `packages/db/migrations/down/0018_rate_limit_prune_role.down.sql`,
      `meta/0018_snapshot.json` and its `_journal.json` entry (the journal ends at `0017`). Verify:
      `packages/db/src/rate-limit-prune-grants.int.test.ts` covers "The prune role can do nothing else"
      (reading `key` or `count` refused, `INSERT` and `UPDATE` refused, every other table refused, no
      role able to `SET ROLE tayzu_rate_limit_prune`) and the down script; `schema.int.test.ts` stays
      green with its lists updated. ⛔ **Checkpoint 3: present the SQL in chat and wait for the
      human's explicit approval before applying.**
- [ ] 10.3 `RUNTIME_DATABASE_ROLES` gains the prune role (design D12, `048` D1). Verify:
      `packages/db/src/runtime-database-roles.test.ts` fails for `tayzu_rate_limit_prune` until the
      constant gains it, and `packages/db/src/run-migrations.int.test.ts` adds it to "The migration
      command refuses a runtime role".
- [ ] 10.4 _(setup)_ The harness and the configuration of the new role: `packages/db/src/harness.ts`
      creates the login role and its pool; `script-config.ts` declares `RATE_LIMIT_PRUNE_DATABASE_URL`
      and the telemetry variables for `prune-rate-limit-job`; the package script
      `auth:prune-rate-limit` and an empty `main` in `apps/api/scripts/prune-rate-limit-job.ts`;
      `scripts-smoke.test.ts` loads it. Verify: `pnpm --filter @tayzu/db test` and
      `pnpm --filter @tayzu/api test` stay green, and `script-config.test.ts` covers the script reading
      only its own variables.
- [ ] 10.5 The job deletes only records older than seven days (design D12). Verify:
      `apps/api/src/prune-rate-limit-job.int.test.ts` covers "Only records older than the prune age are
      deleted" (six days, seven days and one second, thirty days) with the counter recording two and
      `auth.rate_limit.prune_completed` emitted.
- [ ] 10.6 Batches (design D12). Verify: `apps/api/src/prune-rate-limit-job.int.test.ts` covers "A
      large backlog is pruned in batches" (more than one batch of expired records deleted over several
      statements, fresh records kept, the per-run statement cap respected with a test-sized batch).
- [ ] 10.7 The job needs telemetry and its own role (design D12). Verify:
      `apps/api/src/prune-rate-limit-job.int.test.ts` covers "The prune job needs telemetry" and "The
      prune job refuses another role" (the fixed message, nothing deleted), a failure emitting
      `auth.rate_limit.prune_failed` and the `failed` outcome with no SQL text in any signal, and
      telemetry flushed before exit.
- [ ] 10.8 No window outlives the prune age (design D12). Verify: `apps/api/src/config.test.ts` and
      `apps/api/src/script-config.test.ts` cover "A window longer than the prune age is refused at
      startup" for every rate-limit and cap window variable (seven days accepted, seven days plus one
      second refused, the message naming only the variable), with every default accepted.
- [ ] 10.9 _(setup)_ Run the `observability-auditor` over group 10; `otel-smoke-check` drives one
      prune run; `docs/security/data-retention.md` states the prune as the retention of
      `auth.rate_limit` (seven days, daily); `docs/security/secrets.md` adds
      `RATE_LIMIT_PRUNE_DATABASE_URL` (owner, rotation, its own job identity);
      `docs/catalog/auth-and-rbac.md` lists the new names. Verify: the auditor reports no undeclared or
      missing name, `pnpm otel-smoke-check` is green, and `pnpm lint` passes.

## 11. DAST of the identity document (I2)

- [ ] 11.1 The exclusions cover only destructive identity operations (design D13). Verify:
      `apps/api/src/dast-exclusions.test.ts` (new) covers "Destructive operations are excluded with a reason":
      every identity exclusion matches an operation of `openapi/identity.openapi.json`, has a reason and
      names an existing covering test file, and no non-destructive operation is excluded.
- [ ] 11.2 The script scans both documents (design D13). Verify: `apps/api/src/dast-script.test.ts`
      (extended) covers "Both documents are scanned" (the identity document converted with the
      exclusions and a second API scan over it, the non-sending sender and the mount switch on) and
      "The identity scan sends no mail".
- [ ] 11.3 The coverage check covers identity operations (design D13). Verify:
      `apps/api/src/dast-coverage.test.ts` (extended) covers "An unlisted new operation fails the scan" (a scratch
      document with an extra operation fails, naming it) and a non-excluded identity operation with no
      2xx failing; `scripts/ci/zap-seed.ts` seeds a target user, covered by `zap-seed.test.ts`; and
      `bash scripts/ci/dast.sh` passes locally.
- [ ] 11.4 _(setup)_ Docs: the I2 rows of `docs/security/attack-surfaces.md` and the DAST section of
      `docs/security/dependencies.md`. Verify: `pnpm lint` passes.

## 12. Runbooks, the release checklist and docs

- [ ] 12.1 The release checklist and the rehearsal runbook (design D14, "Gates handed to `049`").
      Verify: `apps/api/src/release-checklist.test.ts` covers "Every Azure-only gate is in the
      checklist": `docs/release/first-release-checklist.md` and `docs/release/rehearsal-runbook.md`
      name each gate id of the design's list once, each with an evidence field, an owner and an order,
      the `CREATEROLE` rehearsal first among the database steps, and the production mount switch last.
- [ ] 12.2 _(setup)_ `docs/security/incident-log-export.md` (G6): the KQL export of a tenant's and of
      an actor's security events from the tables of task 1.2, the 48-hour estimate and a field for the
      measured time (Q14). Verify: `pnpm lint` passes.
- [ ] 12.3 _(setup)_ `docs/operations/postgresql-major-upgrade.md` (B7, ADR-0024:70-72): backup first,
      a rehearsal on a restored copy, the rollback path. Verify: `pnpm lint` passes.
- [ ] 12.4 _(setup)_ `docs/security/data-retention.md`: retention `:379-397` as 12 months interactive
      plus archive to 24 months; the 48-hour estimate with Q14's note; the kill-switch note that it also
      drops the pre-purge warnings of its window (`048:851-853`, E5); `docs/security/secrets.md:24`
      drift fixed and the role-rotation runbook (`:505-508`) naming `tayzu_migrator`. Verify:
      `pnpm lint` passes and `config.test.ts`'s secrets-table assertion holds.
- [ ] 12.5 _(setup)_ Repoint every live first-deployment `010` reference to `046` or `049` outside the
      archived changes (K1, issue #40), including `packages/observability/CLAUDE.md`, ADR-0019 and
      ADR-0024. Verify: a grep over `docs/`, `packages/` and `apps/` finds no first-deployment `010`
      reference left, the list of changed lines is in the PR description, and `pnpm lint` passes.
- [ ] 12.6 The system diagram (design D14, SEC01). Verify: `apps/api/src/system-diagram.test.ts`
      (extended) asserts the Front Door endpoint and WAF, the Private Link to the internal environment,
      the API with its sidecar, the collector, each job with its database role, the migration job, the
      private database and vault, ACS, Log Analytics and Application Insights, and the deployment
      workflow's OIDC path, each arrow with its protocol, the state line naming `046` with the
      deployment in `049`; every Mermaid block renders with `npx -y @mermaid-js/mermaid-cli`; and
      `pnpm lint` passes.
- [ ] 12.7 _(setup)_ `docs/security/attack-surfaces.md` Pending table (K4) and
      `docs/security/dependencies.md` TLS and DDoS tables (K2): each row points at the `049` step that
      fills it. Verify: `pnpm lint` passes.

## 13. Integration checks (Checkpoint 2 readiness)

- [ ] 13.1 `pnpm ci:local` is fully green (lint, typecheck, unit and integration tests, contract-check,
      otel-smoke-check, cerbos compile, audit, gitleaks, semgrep, the IaC checks, the image build and
      smoke test, the collector test, DAST with both documents, e2e, SBOM). Verify: attach the command
      output to the PR description.
- [ ] 13.2 Re-run the `vcdm-ssa-validator` pre-assessment in Mode A against the implemented change,
      and resolve or explicitly defer every blocking gap. Verify: the report is attached to the PR with
      zero open blocking gaps.
- [ ] 13.3 Run the full SSA in Mode B with the human: the training attestation confirmed with its date
      (Q20) and the review of the previous year's open improvement items over the tickets of `002`,
      `043`, `044`, `045`, `003`, `048` and this design (Q40), with every item that needs the deployed
      state recorded for `049`'s assessment. Verify: the SSA record is attached to the PR, with each
      answer dated and every gap either closed or a ticket.
- [ ] 13.4 Run `/security-review` on the branch and fix or justify every finding. Verify: the review
      output is attached to the PR.
- [ ] 13.5 `npx -y @fission-ai/openspec@1.13.2 validate 046-azure-deployment-and-first-release --strict`
      passes, and design, specs and code agree (the design is updated only where an implementation
      finding forced a change, noted in the PR); then the PR moves from draft to ready for review for
      Checkpoint 2, with the change summary, the evidence of 13.1 to 13.4, the Checkpoint 3 approval of
      `0018`, the `tasks.md` checklist and the gates handed to `049`.
      Verify: the validate output is attached, and the PR is ready for review with each item in its
      description.
