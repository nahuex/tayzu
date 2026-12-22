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
only at plan time are not visible to these checks and are verified in `049` (design Risks). Shell
scripts under `scripts/ci/` are driven by their Vitest text tests (the red step) and reviewed in the
PR (b6). No task runs `tofu apply`, logs in to Azure or needs a subscription: every Azure-only check
is a step handed to `049` (design "Gates handed to `049`").

A task marked **(Checkpoint 3)** adds a database migration: stop before applying it and present the
SQL in chat for the human's separate, explicit approval (root `CLAUDE.md`). This change has one
migration (task 10.2) and no Cerbos policy change; the production engine configuration's loopback
binding (task 2.3, Q50) is engine configuration, not a policy. A policy change found necessary
during implementation is asked in chat first and stops at Checkpoint 3 before any file under
`policies/` is written.

Tasks follow the Resolved decisions Q1 to Q57 of `design.md` (Q41 to Q52 answer task 1.1's
pre-assessment, Q53 to Q57 task 1.2's findings). A later answer of the human becomes a row from Q58
on, and a task it changes is amended before it is started. After every group that adds telemetry,
the `observability-auditor` subagent checks that the declared names really exist. Scenario names in
quotes refer to `specs/<capability>/spec.md` of this change.

## 1. Pre-assessment and setup

- [x] 1.1 _(setup)_ First, at the start of implementation, run the `vcdm-ssa-validator`
      pre-assessment (Mode A) of this change's proposal, specs, design and tasks against SEC01-SEC16,
      and a drift-check of the files the design names against `origin/master`:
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
      At implementation time it is repeated as a last drift-check against `origin/master`, adjusting
      import paths, line references and names only, with no scope change. Verify: the report is
      attached to the PR with zero open blocking gaps or an explicit deferral recorded, every
      question has a Resolved decision row, and a short note in the PR description states what was
      adjusted.
- [x] 1.2 _(setup)_ Pin the tools and record the facts the design leaves to this task (design D1 to
      D10, D17): the OpenTofu release, the `azurerm` provider and `azapi` (needed for the key-free ACS
      and Application Insights resources unless `azurerm` stores no key, Q41), TFLint and its `azurerm`
      ruleset (pinned with its checksum verified, N15), Checkov, the image vulnerability scanner
      (Grype or Trivy, Q48), the OTel Collector contrib image, the Node 22 build and distroless runtime
      images, each the latest release at least 14 days old on the day of the pin and checked against
      its published security advisories, run from a digest-pinned image or a SHA-256-verified binary
      (the `gitleaks.sh` pattern) and listed in `scripts/ci/Dockerfile.images` where it is an image
      that CI runs (the Node build and runtime digests are recorded in the Context of `design.md`
      for the root `Dockerfile` of task 2.1);
      `package.json:7` gains pnpm's `+sha512` hash (N15). Record: the region with PostgreSQL 18 GA
      (asked in chat if both candidates qualify, Q37), the database SKU, the WAF rule-set versions, the
      state-encryption key providers of the pinned OpenTofu (Q30), whether the provider offers a
      write-only administrator password (Q41), which `azurerm` resources store key material in the
      state (Q41), whether a plan runs with `-lock=false` under Storage Blob Data Reader (N6), the
      documented actions for sending ACS email with an Entra token and whether a built-in role is that
      narrow, the job start action names, the Log Analytics table names of design D10, the reading of
      `external_enabled` in an internal environment against Microsoft's guidance (N8), the Cloud Shell
      VNET-isolation resource shapes (Q47), the collector's self-telemetry export mechanism (Q44), the
      `pnpm deploy` flags for workspace packages, the `azuremonitor` exporter's status in the pinned
      contrib release, and that the pinned Checkov accepts YAML custom policies through
      `--external-checks-dir` and variables through `--var-file`. Verify: each tool has a row in
      `docs/security/dependencies.md` (version or digest, publisher, licence, date, advisory check),
      each fact has a line in the Context of `design.md`, the comment of `.github/dependabot.yml`'s
      `docker` entry (`:34-35`) names the Checkov and collector pins its `/scripts/ci` directory now
      reads (`/` is already covered, `:36-39`), and `pnpm lint` passes. The `terraform` ecosystem for
      `/infra` and the `docker` directories `/config/cerbos` and the collector's are added by tasks
      1.4, 2.2 and 3.1, which create those directories, because Dependabot reports an error for a
      directory that does not exist (amended on 2026-12-04).
- [x] 1.3 _(setup)_ Move `tsx` to an exact runtime dependency of `@tayzu/api` (design D7, Q10),
      re-checking the 14-day rule, and keep the root devDependency only if a root script still needs
      it. Verify: `pnpm install` succeeds with `esbuild` still blocked in `pnpm-workspace.yaml`,
      `pnpm why tsx` shows one copy, `pnpm audit --prod --audit-level=high` reports nothing, and
      `pnpm --filter @tayzu/api test` stays green.
- [x] 1.4 _(setup)_ Scaffold the IaC: `infra/` with `versions.tf` (the pins of 1.2), `backend.tf`
      (partial `azurerm` configuration with Entra authentication, one state container and key per
      environment), `encryption.tf`, an empty `main.tf`, `infra/environments/sandbox.tfvars.json` and
      `production.tfvars.json`, the empty modules of design D1, the committed `.terraform.lock.hcl`
      with the hashes of every CI platform, an empty `infra/__fixtures__/checkov/` for the custom
      policies, and `scripts/ci/infra-check.sh` (`tofu fmt -check`, init without backend,
      `tofu validate`, TFLint, and Checkov's built-in checks plus the custom directory once per
      environment variables file), called from a new `infra` job in `.github/workflows/ci.yml` and a
      step of `scripts/ci/local.sh`; the workflow readers of `identity-maintenance-workflow.test.ts`
      and `ci-e2e-workflow.test.ts:137` are extracted into one helper under `apps/api/src/__fixtures__/`
      (design D15); `.github/CODEOWNERS` gains `/infra/**`, `/config/**`, `/Dockerfile` and
      `/.dockerignore` with the current owner; `.github/dependabot.yml` gains the `terraform`
      ecosystem for `/infra`, weekly with the 14-day cooldown (moved from task 1.2). Verify:
      `bash scripts/ci/infra-check.sh` passes on the scaffold and fails on an
      unformatted scratch file, and `apps/api/src/ci-infra-workflow.test.ts` covers the `infra` job
      (pinned tools, `permissions: contents: read`, no Azure login, runs on every change to `infra/`),
      with both existing workflow tests green on the shared helper, and
      `apps/api/src/dependabot-config.test.ts` stays green with the new entry.
- [ ] 1.5 _(setup)_ The second human (Q12, Q42, Q49). **Intentionally open in `046`**: no second human
      exists yet, so `046` merges with this task open, and naming that person is the first gate of
      `049`. Nothing else in `046` depends on it. When the person exists: `.github/CODEOWNERS` adds
      `@<second-reviewer>` (the GitHub username, a placeholder until then) to every entry, and the
      human adds them as reviewer of the `plan-*`, `deploy-*`, `release-*` and `identity-maintenance`
      environments. Verify: `identity-maintenance-workflow.test.ts`'s `CODEOWNERS` rule (extended)
      asserts two owners on each workflow, script and IaC path, and the environment settings are
      recorded in the release checklist.
- [x] 1.6 _(setup)_ Harness deny rules (design D18, Q52): `.claude/settings.json` gains
      `permissions.deny` entries so that the Claude harness refuses `tofu apply`, `tofu destroy`,
      `az login`, and `gh api` calls on `pending_deployments` or environment approvals; the existing
      `allow` list and hooks are unchanged. Verify: the file parses, each of the four command shapes is
      refused when tried in the agent sandbox, `pnpm lint` passes, and the human's explicit approval of
      2026-12-04 is quoted in the PR description.

## 2. Container images

- [x] 2.1 The application image's build rules (design D7), on the Node build and distroless runtime
      digests that task 1.2 recorded in the Context of `design.md`. Verify:
      `apps/api/src/dockerfile.test.ts` covers "The image does not run as root": every `FROM` pinned
      by digest, a non-root `USER` in the final stage,
      `pnpm deploy --legacy --filter @tayzu/api --prod` (task 1.2), the web `dist` copied with
      `WEB_DIST_DIR` set, an exec-form default command `node --import tsx src/main.ts`, no `ENV` or
      `ARG` named after a Secret-class variable of `docs/security/secrets.md`, and `.dockerignore`
      excluding `.env*`, `.git` and `node_modules`.
- [x] 2.1a No test tooling in the deployed tree (design D7, Q58; the mechanism is the `.pnpmfile.cjs` hook of Q61). Verify:
      `apps/api/src/dockerfile.test.ts` (extended) or a new `apps/api/src/deploy-tree.test.ts` covers
      "No development dependency in the image": the production dependency graph of `@tayzu/api`
      (`pnpm --filter @tayzu/api list --prod --depth Infinity --json`, or the lockfile's importer
      graph) contains no `vitest`, `@vitest/*`, `vite`, `esbuild` or `@types/*` package, after the
      `pnpm-workspace.yaml` setting of Q58; `pnpm install --frozen-lockfile` succeeds with the
      updated lockfile, every unit and integration suite stays green, and the built image's
      `/app/node_modules/.pnpm` holds none of them.
- [x] 2.2 The Cerbos sidecar image (design D7, J2, N14); `.github/dependabot.yml`'s `docker` entry
      gains `/config/cerbos` (moved from task 1.2). Verify: `apps/api/src/dockerfile.test.ts`
      covers `config/cerbos/Dockerfile`: `FROM` the Cerbos digest of `ci.yml`, `policies/` and
      `config/cerbos.production.yaml` copied in, the production file named by the entry point, and a
      non-root `USER`; and `apps/api/src/image-smoke-script.test.ts` asserts that
      `scripts/ci/image-smoke.sh` checks the built sidecar compiles the policies, answers a check,
      runs as non-root and listens on loopback only; `dependabot-config.test.ts` stays green.
- [x] 2.3 The production engine binds loopback only (design D7, Q50). Verify:
      `packages/authz/src/config.test.ts` (extended at `:59-66`) covers "The production engine
      configuration exports the decision log" with the listen addresses `127.0.0.1:3592` and
      `127.0.0.1:3593` in the production file as the only difference besides the audit backend, and
      `telemetry.disabled: true` in both files (Q62), and
      `packages/authz/src/cerbos-production-config.int.test.ts` stays green.
- [x] 2.4 The image serves the API and the web app (design D7). Verify:
      `apps/api/src/image-smoke-script.test.ts` covers "The image serves the API and the web app" in
      the steps of `scripts/ci/image-smoke.sh` (both images built and run against the local
      PostgreSQL with `NODE_ENV=production` and the e2e script's local values; `/healthz` 200, an app
      page with the CSP and HSTS headers, an API route answering as from source) and that the script
      prints no connection string; the script runs green in CI.
- [x] 2.5 Every job command starts from the image (design D6, D7). Verify:
      `apps/api/src/image-smoke-script.test.ts` covers "Every job command starts from the image": the
      script runs each command of `infra/workloads.json` in the image without configuration and expects
      that script's fixed configuration error, and its command list equals the manifest's.
      This task creates `infra/workloads.json` with the six jobs whose scripts exist; task 10.4 adds
      `tayzu-rate-limit-prune` (Q63).
- [x] 2.6 A fixable vulnerability fails the image job (design D7, Q48). Verify:
      `apps/api/src/image-scan-script.test.ts` covers "A fixable high vulnerability fails the image job"
      for `scripts/ci/image-scan.sh`: Grype 0.122.1 (task 1.2) from its checksum-verified binary over
      each image's SBOM, its database from `grype.anchore.io` (the host the `image` job needs) or a
      pinned import, failing on a high or critical finding with a fixed version, reading waivers only
      from the audited waiver table of `docs/security/dependencies.md:212`, and a scratch SBOM fixture
      with a fixable high finding failing with the package and advisory named.
- [x] 2.7 _(setup)_ CI: a new `image` job in `ci.yml` runs `image-smoke.sh`, `scripts/ci/syft.sh`
      (which gains a source argument, since it scans `dir:.` only, `:6, :61`) over both images,
      uploading each SBOM, and `image-scan.sh`; the job fails, with no SKIP, when Syft cannot run
      (N14); `scripts/ci/local.sh` gains the step. Verify: `apps/api/src/ci-infra-workflow.test.ts`
      (extended) covers the job, and `pnpm ci:local` runs it green.

## 3. The telemetry collector

- [x] 3.1 Third-party error text is removed (design D8, Q43, amends `048` Q40); if the collector's
      image is built from a Dockerfile under `config/otel-collector/`, `.github/dependabot.yml`'s
      `docker` entry gains that directory in the same task (moved from task 1.2;
      `dependabot-config.test.ts` requires it once a pinned `FROM` is there), and until then
      `scripts/ci/Dockerfile.images` carries the collector digest. Verify:
      `apps/api/src/otel-collector.int.test.ts` starts the pinned collector image with
      `config/otel-collector/config.yaml` and the file-exporter overlay
      `apps/api/src/__fixtures__/otel-collector-overlay.yaml`, and covers "Third-party error text never
      leaves the platform": spans of the `better-auth` and `@opentelemetry/instrumentation-pg` scopes,
      each with an error status message and an `exception` event carrying a marker, export with
      `error.type` kept and neither the message nor the event, the marker in no exported record, and a
      span of a `@tayzu/*` scope keeping its status message.
- [x] 3.2 Addresses and queries are removed (design D8, G1). Verify:
      `apps/api/src/otel-collector.int.test.ts` covers "Client addresses and queries are removed" for
      `client.address`, `url.query`, `http.client_ip` and `net.sock.peer.addr` on server and client
      spans.
- [x] 3.3 Security and audit signals pass unchanged (design D8, G2). Verify:
      `apps/api/src/otel-collector.int.test.ts` covers "Security and audit signals pass unchanged": one
      log record for every `auth.security.*`, `catalog.audit.*` and `catalog.security.*` event,
      `identity.internal_error` and the prune events declared in the contract modules (read from them,
      not listed by hand), and the T5b and prune counters, each exported exactly once with its
      attributes unchanged.
- [x] 3.4 Real API telemetry through the collector (design D8, D15, Q43). Verify:
      `apps/api/src/otel-collector.int.test.ts` covers an API started from source with its OTLP
      endpoint at the collector, where a forced Better Auth adapter error (a broken auth pool) and "A
      value-bearing database error leaves no text" (an invalid-uuid-syntax error whose message
      carries a marker from the request) leave no error text and no marker in any exported record, and
      resource attributes carry `service.name` and `deployment.environment.name`.
- [x] 3.5 Delivery settings and self-metrics (design D8, Q44, Q56). Verify:
      `apps/api/src/otel-collector.int.test.ts` covers the `azure_monitor` exporter's explicitly
      enabled `sending_queue` with persistent `file_storage` (read from the production file; the
      exporter has no `retry_on_failure`), one replica's queue holding data across a short exporter
      outage, and the collector's `otelcol_exporter_send_failed_*` self-metrics and
      `otelcol_exporter_queue_size` reaching the self-telemetry output when the overlay's exporter
      fails; and, read from the production file, `spaneventsenabled: true` (Q66) and the exporter's
      `auth.authenticator` naming an `azure_auth` extension that uses the managed identity with scope
      `https://monitor.azure.com/.default` (Q65).
- [x] 3.5a The collector's own metrics carry the workload's `service.name` (design D8, Q68). Verify:
      `apps/api/src/otel-collector.int.test.ts` covers the collector's self-metrics, read from the
      production file with the overlay and the pinned image, carrying `service.name` equal to the
      `OTEL_SERVICE_NAME` the test sets (not `otelcol-contrib`) and `deployment.environment.name` from
      `OTEL_RESOURCE_ATTRIBUTES`.
- [x] 3.5b The event name reaches Application Insights (design D8, Q95). Verify:
      `apps/api/src/otel-collector.int.test.ts` covers, with the production file, the overlay and the
      pinned image, every log record of task 3.3 exported with the attribute `event.name` equal to its
      event name and every other attribute unchanged, a record without an event name exported with no
      `event.name` attribute, and spans and metrics without one; the task 3.3 assertions expect exactly
      that one added attribute. `docs/adr/0030-telemetry-path-through-a-collector.md` lists the rule.
- [x] 3.5c Counters and histograms arrive as deltas (design D8, Q100). Verify:
      `apps/api/src/telemetry.test.ts` (or the file that already tests `startTelemetry`) covers the
      OTLP metric exporter selecting delta temporality for counters and histograms and cumulative for
      up-down counters; `apps/api/src/otel-collector-config.test.ts` covers the self-metrics reader's
      `temporality_preference: delta` read from the production file; and
      `apps/api/src/otel-collector.int.test.ts` covers the collector's `otelcol_exporter_send_failed_*`
      sums reaching the overlay's output with delta temporality. `docs/adr/0030-telemetry-path-through-a-collector.md`
      lists the rule.
- [x] 3.6 _(setup)_ Run the `observability-auditor` over group 3;
      `docs/adr/0030-telemetry-path-through-a-collector.md` (Context, Decision with the processing
      rules, the deny-by-default error-text rule of Q43 and the delivery settings of Q44; Alternatives:
      the ACA managed agent, the Azure Monitor distro in-process, Better Auth's
      `experimental.instrumentation.enabled: false`; Consequences: the ingestion string as a Key Vault
      secret read by the collector's identity, no sampler, one replica alerted), and the collector rows
      of `docs/security/dependencies.md`. Verify: the auditor reports no undeclared or missing name,
      and `pnpm lint` passes.

## 4. IaC root, environments and the edge

- [x] 4.1 The environment files hold only the declared differences (design D1, N10). Verify:
      `apps/api/src/infra-environments.test.ts` covers "Both environments validate from the same
      root" at the data level: both files have the same keys, differ only in the keys design D1
      lists, name one region from the allowed list, set `workload_secrets_ready` to `false` and
      `activity_log_export_enabled` to `true`, and hold no required-but-uncommitted input (public host
      name, addresses, budget amounts, client id).
- [x] 4.2 The backend and state encryption (design D2, Q41). Verify:
      `apps/api/src/infra-state.test.ts` (text rules over `infra/backend.tf` and
      `infra/encryption.tf`, which Checkov does not inspect) covers "The state is encrypted and
      reached through Entra ID": the backend uses Entra authentication and no access key or SAS
      token, the state container and the encryption key are per environment, and the `encryption`
      block enforces state and plan encryption with no unencrypted fallback.
- [x] 4.3 One region per environment (design D1). Verify: `apps/api/src/infra-network.test.ts`
      covers "Both environments validate from the same root" with policy `TAYZU_NET_006` (every
      resource that has a `location` takes it from the root's region variable) and zero failed
      checks with each environment's variables file; the `test-writer` also writes the shared Checkov
      runner under `apps/api/src/__fixtures__/`. Q69: the bootstrap creates the resource group and
      the root reads it as a data source, so 4.3 goes green with the first resources of 4.4 and both
      are committed together.
- [x] 4.4 The network and the internal application environment (design D3, D4, D6; N8, N11, N12).
      Verify: `apps/api/src/infra-network.test.ts` covers "The application environment has no public
      endpoint" with policies `TAYZU_NET_002` (a VNET with the infrastructure, delegated database,
      private-endpoint and operator subnets), `TAYZU_NET_003` (the Container Apps environment
      internal, with a workload profile), `TAYZU_NET_004` (only the API's and the collector's
      ingresses have `external_enabled = true`, and the collector's has IP security restrictions that
      admit only the Container Apps and Cloud Shell subnets, Q67), `TAYZU_NET_007` (the database subnet's
      NSG admits 5432 and the private-endpoint subnet's NSG admits 443 only from the Container Apps
      subnet and the operator path) and `TAYZU_NET_008` (peer-to-peer encryption on).
- [x] 4.5 Front Door, WAF and the custom domain (design D3, Q34, N7). Verify:
      `apps/api/src/infra-edge.test.ts` covers "The edge filters and limits traffic" with policies
      `TAYZU_EDGE_001` (Front Door Premium), `TAYZU_EDGE_002` (a Private Link origin to the
      environment), `TAYZU_EDGE_003` (a WAF policy in prevention mode with `request_body_check` on and
      the managed and bot rule sets of task 1.2), `TAYZU_EDGE_004` (the global and the assets
      rate-limit rules, thresholds from variables), `TAYZU_EDGE_005` (a managed certificate and minimum
      TLS 1.2 on the custom domain, its DNS records in the zone) and `TAYZU_EDGE_006` (an HTTPS-only
      route with redirect, `forwarding_protocol = HttpsOnly` with the origin certificate name check,
      `link_to_default_domain = false`, and `origin_host_header` equal to the API app's host name);
      `infra-environments.test.ts` covers the thresholds' values.
- [x] 4.6 _(setup)_ Docs: `docs/adr/0029-front-door-waf-over-private-link.md` (Context, Decision,
      Alternatives: ACA ingress alone, Application Gateway, a public environment with the service tag;
      Consequences: two hops, thresholds tuned in `049`, `002:619-622` unchanged, and the amendment of
      `openspec/project.md:113`); edit `openspec/project.md:113` ("ingress externo") to say Front Door
      Premium is the external ingress and the app is internal behind it over Private Link (Q51); the
      ingress rows of `docs/security/attack-surfaces.md`. Verify: `pnpm lint` passes, and the PR
      description quotes the old and new `project.md:113` lines.

## 5. Data stores, vault, registry and the operator path

- [x] 5.1 The database server's data rules (design D4, Q41, Q45). Verify:
      `apps/api/src/infra-database.test.ts` covers "Backups and TLS are set in both environments" with
      policies `TAYZU_DB_001` (major 18, private access in the delegated subnet), `TAYZU_DB_002`
      (`require_secure_transport` on and `azure.extensions` allowing `pg_trgm`), `TAYZU_DB_003` (7-day
      backups, geo-redundant backup off), `TAYZU_DB_004` (Entra and password authentication, a PIM
      group as Entra administrator), `TAYZU_DB_006` (`log_connections` and `log_disconnections` on)
      and `TAYZU_DB_007` (the administrator password a write-only argument, or a placeholder under
      `ignore_changes`, per task 1.2).
- [x] 5.2 High availability by environment (design D4, Q7). Verify:
      `apps/api/src/infra-database.test.ts` covers "High availability differs by environment" with
      policy `TAYZU_DB_005` (`high_availability.mode = "SameZone"` declared explicitly when the HA
      variable is on, Q53; none when off), zero failed
      checks with each variables file, and `infra-environments.test.ts` asserting the variable is on
      in production only.
- [x] 5.3 The database and the key vault are private (design D4). Verify:
      `apps/api/src/infra-network.test.ts` covers "The database and the key vault are private" with
      policies `TAYZU_NET_001` (public network access off on the PostgreSQL server and the key vault)
      and `TAYZU_NET_005` (a private endpoint for the vault, private DNS zones for both linked to the
      VNET), and `apps/api/src/infra-vault.test.ts` covers policy `TAYZU_KV_001` (RBAC authorization,
      purge protection, 90-day soft delete).
- [x] 5.4 No secret value in the IaC, and as little key material in the state (design D2, D4, Q41).
      Verify: `apps/api/src/infra-secrets.test.ts` covers "A literal secret in the IaC is refused" (a
      scratch manifest with a literal for a Secret-class name of `docs/security/secrets.md` is
      rejected, naming the variable only) and, on the real files, no `azurerm_key_vault_secret` or
      `random_password` resource, no Secret-class name with a value in any `infra/**/*.json`, no
      `output` exposing a key-bearing attribute, the ACS and Application Insights resources declared
      as task 1.2 decided with no key-bearing `response_export_values`, and gitleaks over `infra/`
      clean.
- [x] 5.5 The registry (design D5, Q39, Q46). Verify: `apps/api/src/infra-registry.test.ts` covers
      policies `TAYZU_ACR_001` (admin user and anonymous pull off on a registry with a public
      endpoint), `TAYZU_ACR_002` (exactly one `AcrPush` assignment, to the pipeline's federated
      release identity) and `TAYZU_ACR_003` (`AcrPull` only to the workloads' managed identities, and
      no other role on the registry).
- [x] 5.6 The operator path (design D17, Q47). Verify: `apps/api/src/infra-operator.test.ts` covers
      "The operator path is isolated and restricted" with policies `TAYZU_OPS_001` (a Cloud Shell
      container subnet delegated to container instances), `TAYZU_OPS_002` (its relay reached through a
      private endpoint and its storage account with public access off) and `TAYZU_OPS_003` (only the
      operator group variable is granted its use).

## 6. Workloads and their configuration

Group 10 runs before this group (Q63), so `infra/workloads.json` holds all seven jobs here.

- [x] 6.1 Each job's variables match its script (design D6). Verify:
      `apps/api/src/infra-workloads.test.ts` covers "A job's variables match its script's
      declaration": every job of `infra/workloads.json` names a package script of `apps/api` or
      `@tayzu/db`, mapped to its `SCRIPT_VARIABLES` key (the script file stem,
      `apps/api/scripts/script-config.ts:53-87`) through `apps/api/package.json:17-23`, and receives
      exactly the variables declared for it plus the telemetry and identity variables; the migration
      job, which has no entry, receives only `MIGRATION_DATABASE_URL` (`run-migrations.ts:24`) plus
      those; and a scratch script with an extra variable fails the check.
- [x] 6.2 Secret-class variables are references (design D4, D6). Verify:
      `apps/api/src/infra-workloads.test.ts` covers "Secret-class variables reach workloads only as
      references": every variable that `docs/security/secrets.md` classifies as Secret is a Key Vault
      secret name in the manifest, never a plain value, with no exception: the collector's ingestion
      connection string is a Key Vault secret of the collector too.
- [x] 6.3 The API's configuration (design D6). Verify: `apps/api/src/infra-workloads.test.ts`
      covers "One public origin in every variable", "The proxy trust matches
      the ingress" and "Retired variables and the test environment are never configured" (the four
      origin variables from one host name, hops 2 and the infrastructure subnet's range,
      `NODE_ENV=production`, `EMAIL_PROVIDER=acs`, `MOUNT_IDENTITY_ROUTES` from a variable defaulting to
      `false`, no `BETTER_AUTH_SECRET` or `ACS_CONNECTION_STRING`, every variable `loadConfig`
      requires outside test present).
- [x] 6.4 The API app's shape (design D6, Q33). Verify: `apps/api/src/infra-containers.test.ts`
      covers policies `TAYZU_APP_001` (`minReplicas 1` and `maxReplicas` from the ceiling variable),
      `TAYZU_APP_002` (liveness and startup probes on `/healthz`) and `TAYZU_APP_003` (two containers,
      the sidecar's address on loopback) and a text rule of the same file asserting every container
      image in `lifecycle.ignore_changes`, with `infra-environments.test.ts` asserting the ceilings 3
      and 2.
- [x] 6.5 The jobs' sidecars, triggers and schedules, and the secrets gate (design D5, D6, N10).
      Verify: `apps/api/src/infra-workloads.test.ts` covers "Sidecars and schedules follow each job's
      design" in `infra/workloads.json`, and `infra-containers.test.ts` covers policies
      `TAYZU_APP_004` (every job's trigger type from the manifest field the design names) and
      `TAYZU_APP_006` (every container app, job and secret-scoped role assignment counted on
      `workload_secrets_ready`), for the seven jobs of the design's table (the purge job disabled
      through its variable, the warning and prune jobs daily, the four manual jobs, the sidecar only on
      backfill and reconcile, and the migration role's secret referenced by the migration job only).
- [x] 6.6 The collector app (design D6, D8, Q26, Q44). Verify: `apps/api/src/infra-containers.test.ts`
      covers policy `TAYZU_APP_005` (one replica, a VNET-only HTTPS ingress with
      `external_enabled = true` and IP restrictions for the Container Apps and Cloud Shell subnets,
      Q67, its own identity), and `infra-workloads.test.ts` covers the
      configuration of group 3 carried in the image, the ingestion connection string as a Key Vault
      reference read by the collector's identity, and every other workload's OTLP endpoint pointing at
      the collector.
- [x] 6.7 _(setup)_ Docs: `docs/security/secrets.md` gains the per-workload secret table (each job
      and app, its identity, its Key Vault secret names), with the collector's ingestion connection
      string as a Secret-class Key Vault secret read only by the collector's identity and set out of
      band in `049`, and the job tables' class of `OTEL_EXPORTER_OTLP_*_HEADERS` (`:375, :424`)
      corrected to the Inventory's Secret (`:31`); `docs/security/attack-surfaces.md` records the
      replica ceiling and the per-replica budgets (D10 of the inventory). Verify: `pnpm lint` passes
      and `config.test.ts`'s secrets-table assertion holds.

## 7. Identities and roles

- [x] 7.1 One identity per workload and secret-scoped reads (design D5). Verify:
      `apps/api/src/infra-identities.test.ts` covers, with policies `TAYZU_ID_001` (every container
      app and job has a user-assigned identity) and `TAYZU_ID_002` (every `Key Vault Secrets User`
      assignment is scoped to a secret, never to the vault), "A workload cannot read another workload's secret"
      (one user-assigned identity per workload, each `Key Vault Secrets User` assignment scoped to one
      secret declared by its workload in the manifest).
- [x] 7.2 No broad role for a workload (design D5). Verify: `apps/api/src/infra-identities.test.ts`
      covers "No workload holds a broad role" with policy `TAYZU_ID_003` (no assignment to a workload
      identity names Owner, Contributor, User Access Administrator or a role-assignment role)), and the collector's
      identity holds `Monitoring Metrics Publisher` scoped to the Application Insights resource only (Q65).
- [x] 7.3 The email resource and its narrow role (design D5, Q3, N25). Verify:
      `apps/api/src/infra-email.test.ts` covers "The email role is narrow" with policies
      `TAYZU_ACS_001` (the custom role holds only `Microsoft.Communication/CommunicationServices/Read`,
      `Microsoft.Communication/CommunicationServices/Write` and
      `Microsoft.Communication/EmailServices/write`, Q55, and is assignable only at the ACS
      resource), `TAYZU_ACS_002` (Europe as the data location, a dedicated domain, engagement and
      click tracking off, a single sender username) and `TAYZU_ACS_003` (SPF, DKIM and
      DMARC records in the DNS zone, the DMARC policy `p=quarantine` or `p=reject`), and
      `infra-workloads.test.ts` covers the assignees (the API, the warning job and the operator
      group).
- [x] 7.4 The maintenance identity (design D5, C4). Verify: `apps/api/src/infra-identities.test.ts`
      with policy `TAYZU_ID_004` (the custom role's actions are only job read and start) and
      `apps/api/src/identity-maintenance-workflow.test.ts` (extended) cover "The maintenance
      identity starts only its three jobs": the custom role's actions and its three job scopes, and the
      job names equal to the ones the workflow starts.
- [x] 7.5 The release identity (design D5, Q46). Verify: `apps/api/src/infra-identities.test.ts`
      covers policy `TAYZU_ID_005` (the release identity's principal variable holds only `AcrPush` on
      the registry and a custom release role, assignable only at the container apps and jobs, whose
      actions are reading and writing apps and jobs) and that no assignment in the root targets the
      plan, apply or maintenance identities' principal variables.
- [x] 7.6 _(setup)_ Docs: `docs/security/secrets.md` records the bootstrap required by
      ADR-0027:44-46 (the state storage controls of N6, one state container and key per environment,
      the bootstrap vault's purge protection, lock and key backup, the delete locks of N24, the plan,
      apply, release and maintenance identities, their federated credential subjects, and the apply
      identity's RBAC Administrator condition with its principal-type restriction and excluded object
      ids), the residuals of Q41 and Q46, the rows of N22 (the state key or passphrase, the PostgreSQL
      administrator password, the ACS and Log Analytics keys even if unused, the ingestion string) and
      the role-assignment table; `docs/adr/0005-azure-container-apps-hosting.md` (issue #44). Verify:
      `pnpm lint` passes and `config.test.ts`'s secrets-table assertion holds.

## 8. Monitoring, retention, alerts and budget

- [x] 8.1 Retention of the security tables (design D10, Q38, Q41, Q45). Verify:
      `apps/api/src/infra-monitoring.test.ts` covers "Retention is set on every security table" with
      policies `TAYZU_MON_001` (each table of task 1.2, `AzureActivity`, `AzureDiagnostics` for Front
      Door's logs (Q56) and the PostgreSQL log table included, at 365 days interactive and 730
      total) and `TAYZU_MON_002` (workspace default 365, local authentication off, a workspace-based
      Application Insights resource); and
      `apps/api/src/infra-alerts.test.ts` covers that every table named in `infra/alerts/*.kql` or in
      `docs/security/incident-log-export.md` is in the retention list the HCL reads.
- [x] 8.2 Diagnostic categories (design D10, Q45). Verify: `apps/api/src/infra-monitoring.test.ts`
      covers "Platform resources send their logs" with policy `TAYZU_MON_003` (a connection-graph
      check that Front Door, the Container Apps environment's log destination, the database server and
      the key vault each send their required categories, named by task 1.2, to the workspace in
      resource-specific tables wherever the resource offers them, Front Door to `AzureDiagnostics`
      (Q56), and the environment with `logs_destination = "azure-monitor"`).
- [x] 8.3 The Activity Log export (design D10, D16, Q45). Verify:
      `apps/api/src/infra-subscription.test.ts` covers "The control plane is logged" with policy
      `TAYZU_SUB_002` (a subscription diagnostic setting with the Administrative, Security, Policy and
      Alert categories to the workspace, counted on `activity_log_export_enabled`).
- [x] 8.4 Alerts reference declared names only (design D11). Verify:
      `apps/api/src/infra-alerts.test.ts` covers "An alert on an undeclared name is refused": every
      telemetry name in `infra/alerts/alerts.json` and the `.kql` files is declared by a contract
      module (imported, not copied) or is in the listed allowlist of `otelcol_*` and Azure platform
      metrics, and a scratch query with an undeclared name fails, naming the alert and the name.
- [x] 8.5 Every alerting gate has an alert (design D11, Q32). Verify:
      `apps/api/src/infra-alerts.test.ts` covers "Every alerting gate has an alert" against the gate
      list of the design's alert table (G7 to G13, H2, the prune, N16, the purge failures, D8, Q44 and
      platform health), each with a severity, a frequency, a window and the action group, the CSP rule
      a baseline trend, and the orphan-marker rule joining the two audit events over 15 days.
- [x] 8.6 Job-run alerts (design D11, G10, N16). Verify: `apps/api/src/infra-alerts.test.ts` covers
      the warning job's missed-run (26 hours) and failed-execution rules, the purge job's
      failed-execution rule, the orphan-marker check job's missed-run (26 hours) and failed-execution
      rules (D19, Q96), and the prune job's missed-run, failed-run and `capped` rules, each reading
      the job by its manifest name.
- [x] 8.7 Collector loss alerts (design D11, Q44). Verify: `apps/api/src/infra-alerts.test.ts` covers
      "A collector outage is detected": severity 1 rules on the collector app not running or
      restarting and on its send failures (`otelcol_exporter_send_failed_*`), a severity 2 rule on
      `otelcol_exporter_queue_size`, no rule on an `otelcol_processor_refused_*` name (Q56), and a
      severity 1 absence rule on the API's `service.name` over 15 minutes while its revision runs, which
      reads the Application Insights tables, not the collector's self-metrics.
- [x] 8.8 The action group and the budget (design D11, Q11, Q13, N5). Verify:
      `apps/api/src/infra-monitoring.test.ts` covers policies `TAYZU_MON_004` (every scheduled query
      and metric alert rule names the one action group), `TAYZU_MON_005` (the owner and GSOC email
      receivers from variables, no literal address) and `TAYZU_MON_006` (the monthly budget with 50, 80
      and 100 % actual and 100 % forecast notifications to the action group); and
      `apps/api/src/infra-environments.test.ts` covers "Addresses are not committed", with a text rule
      that the address and budget variables are `sensitive = true`.
- [x] 8.9 Defender for Cloud (design D16, Q35). Verify: `apps/api/src/infra-subscription.test.ts`
      covers policy `TAYZU_SUB_001` (the four plans, each counted on `defender_plans_enabled`) and
      `infra-environments.test.ts` asserting the variable's value per environment.

## 9. The deployment workflow

- [x] 9.1 Triggers, permissions and pins (design D9; N5, b7, b8). Verify:
      `apps/api/src/deploy-workflow.test.ts` (on the shared workflow reader of task 1.4) covers
      `pull_request` on `infra/**` and `workflow_dispatch` with an environment choice, top-level
      `permissions: contents: read`, `id-token: write` only on jobs that log in, every `uses:` pinned by
      a 40-character SHA, `persist-credentials: false` on every checkout, no `./.github/actions/setup`
      and no repository script on a job that holds an OIDC token, image builds only inside
      `docker build`, the identity client ids read from environment-scoped `vars.*` and never from
      secrets, a concurrency group per environment, and no `${{ inputs.* }}`, `github.event.*` or
      `github.head_ref` inside `run:`.
- [x] 9.2 The workflow is inert until enabled (design D9, Q29). Verify:
      `apps/api/src/deploy-workflow.test.ts` covers "The workflow is inert until enabled": every job
      that logs in to Azure has `if:` requiring `vars.TAYZU_DEPLOY_ENABLED == 'true'`.
- [x] 9.3 Plans in a reviewed environment (design D9, Q29, Q42, Q46, N5). Verify:
      `apps/api/src/deploy-workflow.test.ts` covers the plan job: environment `plan-<env>`, the plan
      identity's client id from that environment, `tofu plan -out` with the environment's file, the job
      summary taken only from the masked `tofu plan` output (never `tofu show -json`), the encrypted
      plan file uploaded as a short-lived artifact on a dispatch and not on a pull request, and no
      `apply`.
- [x] 9.4 An apply waits for a human and applies the approved file (design D9, Q12, Q46). Verify:
      `apps/api/src/deploy-workflow.test.ts` covers "An apply waits for a human" and "The approved plan
      is what is applied": the apply job runs only on the default branch, in environment
      `deploy-<env>`, needs the plan job, downloads its artifact and runs `tofu apply` on that file
      with no `tofu plan` of its own, and holds no stored cloud secret.
- [x] 9.5 Migrations first, then the release, by digest (design D9, J1, J2, Q46, N3). Verify:
      `apps/api/src/deploy-workflow.test.ts` covers "Migrations run before the release and stop it on
      failure": the release job in environment `release-<env>` with the release identity, both images
      built and pushed with the commit SHA, the migration job updated, started and awaited to a
      terminal state with a non-success failing the job, then the jobs' images, then the API revision,
      every `az containerapp` update naming an image by `@sha256:` digest, then a smoke request; the
      same sidecar image digest given to the API and to both sidecar jobs.
- [x] 9.6 _(setup)_ Docs: `docs/adr/0031-one-image-and-release-mechanics.md` (one image, `tsx` at
      runtime, images outside OpenTofu, migrations as a job, the plan file applied exactly and the
      three pipeline identities; Alternatives: esbuild bundles, per-job images, OpenTofu-owned images)
      and the deployment section of `docs/security/secrets.md` with the GitHub settings checklist of
      N4 (the `plan-*`, `deploy-*` and `release-*` environments with the second human as reviewer and
      "prevent self-review", deployment branches of `deploy-*` and `release-*` limited to `master`,
      administrator bypass off, each identity's federated subject bound to its own environment, the
      enabling variable). Verify: `pnpm lint` passes.

## 10. Prune of `auth.rate_limit` (`048` Q41)

- [x] 10.1 Declare the prune names before the code: the span `auth.rate_limit.prune`, the counters
      `tayzu.auth.rate_limit.pruned` and `tayzu.auth.rate_limit.prune_runs` with
      `tayzu.auth.rate_limit.prune.outcome` (`completed`, `capped`, `failed`, N16), and the events
      `auth.rate_limit.prune_completed` and `auth.rate_limit.prune_failed` (ERROR, already allowed by
      `contract.ts:119` and the mirror's `:149`) in `packages/auth/src/telemetry/contract.ts` and its
      mirror `packages/authz/src/telemetry/contract.ts` (design D12, Observability contract). Verify:
      `packages/auth/src/telemetry/contract.test.ts` asserts every name in both modules, with the
      mirror predicate at `:48-50` widened to `auth.rate_limit.*` or the prune names asserted
      explicitly, the subsets stay equal, both events appear in `SAMPLING_EXEMPT_SIGNALS`, and
      `pnpm otel-smoke-check` stays green. (Q83, amended on 2026-12-09: committed together with task 10.5, which also
      brings forward the `otel-smoke-check` prune run of task 10.9, so the smoke check stays green.)
- [x] 10.2 (Checkpoint 3) Migration `0018_rate_limit_prune_role` (design D12, Q31): the guarded
      `tayzu_rate_limit_prune` role, `USAGE` on `auth`, `SELECT (id, last_request)` and `DELETE` on
      `auth.rate_limit`, with `packages/db/migrations/down/0018_rate_limit_prune_role.down.sql`,
      `meta/0018_snapshot.json` and its `_journal.json` entry (the journal ends at `0017`). Verify:
      `packages/db/src/rate-limit-prune-grants.int.test.ts` covers "The prune role can do nothing else"
      (reading `key` or `count` refused, `INSERT` and `UPDATE` refused, every other table refused, no
      role able to `SET ROLE tayzu_rate_limit_prune`) and the down script; `schema.int.test.ts` stays
      green with its lists updated. ⛔ **Checkpoint 3: present the SQL in chat and wait for the
      human's explicit approval before applying.**
- [x] 10.3 `RUNTIME_DATABASE_ROLES` (`packages/db/src/index.ts:31`) gains the prune role (design D12,
      `048` D1). Verify: `packages/db/src/runtime-database-roles.test.ts` (the drift test at `:149`)
      fails for `tayzu_rate_limit_prune` until the constant gains it, and
      `packages/db/src/run-migrations.int.test.ts` adds it to "The migration command refuses a runtime
      role" (`:271`, `:305`).
- [x] 10.4 _(setup)_ The harness and the configuration of the new role (b5):
      `packages/db/src/harness.ts` creates the login role and its pool; `script-config.ts` declares
      only `RATE_LIMIT_PRUNE_DATABASE_URL` for `prune-rate-limit-job`; the package script
      `auth:prune-rate-limit` and a `main` in `apps/api/scripts/prune-rate-limit-job.ts` whose entry
      point refuses to start without telemetry, as the warning job's does; `scripts-smoke.test.ts`
      loads it. Verify: `pnpm --filter @tayzu/db test` and `pnpm --filter @tayzu/api test` stay green,
      and `script-config.test.ts` covers the script reading only its own variable; the job
      `tayzu-rate-limit-prune` joins `infra/workloads.json`, and `image-smoke-script.test.ts` (task 2.5)
      stays green with it (Q63).
- [x] 10.5 The job deletes only records older than seven days (design D12). Verify:
      `apps/api/src/prune-rate-limit-job.int.test.ts` covers "Only records older than the prune age are
      deleted" (six days, seven days and one second, thirty days) with the counter recording two and
      `auth.rate_limit.prune_completed` emitted.
- [x] 10.6 Batches and the statement cap (design D12, N16). Verify:
      `apps/api/src/prune-rate-limit-job.int.test.ts` covers "A large backlog is pruned in batches"
      (more than one batch of expired records deleted over several statements, fresh records kept, and
      a run that reaches the per-run statement cap with a test-sized batch recording the `capped`
      outcome).
- [x] 10.7 The job needs telemetry and its own role (design D12). Verify:
      `apps/api/src/prune-rate-limit-job.int.test.ts` covers "The prune job needs telemetry" and "The
      prune job refuses another role" (the fixed message, nothing deleted), a failure emitting
      `auth.rate_limit.prune_failed` and the `failed` outcome with no SQL text in any signal, and
      telemetry flushed before exit.
- [x] 10.8 No window outlives the prune age (design D12, b4). Verify: `apps/api/src/config.test.ts`
      covers "A window longer than the prune age is refused at startup" for every rate-limit and cap
      window variable that `loadConfig` reads (seven days accepted, seven days plus one second refused,
      the message naming only the variable), with every default accepted.
- [x] 10.9 _(setup)_ Run the `observability-auditor` over group 10; `otel-smoke-check` drives one
      prune run; `docs/security/data-retention.md` states the prune as the retention of
      `auth.rate_limit` (seven days, daily); `docs/security/secrets.md` adds
      `RATE_LIMIT_PRUNE_DATABASE_URL` (owner, rotation, its own job identity);
      `docs/catalog/auth-and-rbac.md` lists the new names. Verify: the auditor reports no undeclared or
      missing name, `pnpm otel-smoke-check` is green, and `pnpm lint` passes.

## 10a. The orphan-marker check (Q96)

- [x] 10a.1 Declare the check's names before the code (design D19, Observability contract): the span
      `identity.organization.orphan_marker_check` (conditional `error.type`, value `query_failed`), the
      counter `tayzu.identity.orphan_marker_checks` with `tayzu.identity.orphan_marker_check.outcome`
      (`completed`, `failed`) and the event `catalog.security.org_deletion_orphan_marker` (ERROR,
      `tayzu.tenant.id`) in `packages/auth/src/telemetry/identity-contract.ts`. Verify:
      `packages/auth/src/telemetry/identity-contract.test.ts` covers the three names against its
      expected fixture, the event is sampling-exempt by its `catalog.security.` prefix (the identity
      contract has no `SAMPLING_EXEMPT_SIGNALS` list, and `contract.ts` holds no `catalog.*` name),
      and `pnpm otel-smoke-check` stays green. (Q99: committed together with tasks 10a.2 and 10a.3,
      with the `otel-smoke-check` drive of task 10a.6 brought forward, as Q83 did for 10.1.) Task
      8.5's G10 row reads the event once it exists.
- [x] 10a.2 Orphans are reported (design D19). Verify: `apps/api/src/orphan-marker-check-job.test.ts`
      covers "An orphan deletion marker is detected" with an in-process fake query client: one event
      per tenant whose marker has no request, deduplicated, none for a tenant with a request, the
      `completed` outcome, and the two fixed query texts (the two event names read by
      `Properties["event.name"]` from `AppTraces`, `ago(26h)` and `ago(15d)`, timespan `P16D`, no
      interpolated value).
- [x] 10a.3 The response is untrusted and failures are contained (design D19). Verify: the same file
      covers null-prototype parsing with `__proto__`, `constructor` and `prototype` refused at every
      depth, the 10 000-row cap and the tenant-id format checked before any event, a non-2xx answer,
      a timeout and an invalid body each recording `failed` with `error.type` `query_failed` and a
      non-zero exit, and no response text, workspace id or token in any signal or error.
- [x] 10a.4 _(setup)_ Configuration and entry point (design D19): `script-config.ts` declares only
      `ORPHAN_CHECK_WORKSPACE_ID` for `orphan-marker-check-job`; the package script
      `identity:orphan-marker-check` and a `main` whose entry point refuses to start without
      telemetry; the token from `@azure/identity`'s managed identity credential for
      `https://api.loganalytics.azure.com/.default`; `scripts-smoke.test.ts` loads it; the daily job
      `tayzu-orphan-marker-check` joins `infra/workloads.json`. Verify: `script-config.test.ts` covers
      the script reading only its own variable, and `image-smoke-script.test.ts` stays green.
- [x] 10a.5 The check's identity and role (design D19, Q93). Verify: `apps/api/src/infra-identities.test.ts`
      covers policy `TAYZU_ID_006`: the custom role `Tayzu Orphan Marker Reader` with exactly the three
      actions of D19 and no data action, assignable only at the workspace, its id from `uuidv5` with
      the key `orphan-marker-reader`, assigned only to the check job's identity and gated like the
      other workload assignments; `TAYZU_ID_003` stays green; the identities module declares the
      `orphan-marker-check` workload identity, which holds `AcrPull` on the registry like every
      workload, and the release role's assignable scopes and assignments cover the new job
      (`TAYZU_ID_005`, D9); `docs/security/secrets.md` lists the role in the apply identity's
      condition and in the role-assignment table. (Q101: committed together with task 10a.4.)
- [x] 10a.6 _(setup)_ Run the `observability-auditor` over group 10a; `otel-smoke-check` drives one
      check run against the fake query client; `docs/security/attack-surfaces.md` records the job's
      outbound call to `api.loganalytics.azure.com`. Verify: the auditor reports no undeclared or
      missing name, and `pnpm lint` passes.

## 11. DAST of the identity document (I2)

- [x] 11.1 Targeted operations hit the seeded user, and exclusions are only for the untargetable
      (design D13, N17). Verify: `apps/api/src/dast-openapi.test.ts` (new) covers "Targeted
      operations hit the seeded user" (every `{user}` path parameter of the converted identity
      document carries the seeded target user as its example) and an exclusion that matches no
      operation failing the conversion instead of being skipped (`dast-openapi.ts:109-111`); and
      `apps/api/src/dast-exclusions.test.ts` (new) covers "Destructive operations are excluded with a
      reason": every identity exclusion matches an operation of `openapi/identity.openapi.json`, has a
      reason and names an existing covering test file, and no operation that can be sent to the target
      user is excluded.
- [x] 11.2 The script scans both documents (design D13). Verify: `apps/api/src/dast-script.test.ts`
      (extended) covers "Both documents are scanned" (the identity document converted with the
      exclusions and a second API scan over it, against a throwaway tenant of the local CI stack, the
      non-sending sender and the mount switch on) and "The identity scan sends no mail".
- [x] 11.3 The coverage check covers identity operations (design D13). Verify:
      `apps/api/src/dast-coverage.test.ts` (extended) covers "An unlisted new operation fails the scan"
      (a scratch document with an extra operation fails, naming it) and a non-excluded identity
      operation with no 2xx failing; `scripts/ci/zap-seed.ts` seeds the target user, covered by
      `zap-seed.test.ts`; and `bash scripts/ci/dast.sh` passes locally with the scanning admin still
      active and enrolled at the end.
- [x] 11.4 _(setup)_ Docs: the I2 rows of `docs/security/attack-surfaces.md` and the DAST section of
      `docs/security/dependencies.md`. Verify: `pnpm lint` passes.

## 12. Runbooks, the release checklist and docs

- [x] 12.1 The release checklist and the rehearsal runbook (design D14, "Gates handed to `049`").
      Verify: `apps/api/src/release-checklist.test.ts` covers "Every Azure-only gate is in the
      checklist": `docs/release/first-release-checklist.md` and `docs/release/rehearsal-runbook.md`
      name each gate of the design's list once, each with an evidence field, an owner and an order;
      the `CREATEROLE` rehearsal first among the database steps; the ACS Email onboarding check
      first among the email steps (Q57); the zone-redundant HA retry (Q53); the role passwords
      generated in the operator path at 128 bits or more and never pasted (N22); the decrypted-state
      inspection (Q41), the collector absence alert fired once (Q44), the Activity Log export check
      (Q45), the Private Link approval, the state-storage control evidence (N6), the negative tests of
      N26 and the parent DNS zone's DDoS posture; and the production mount switch last.
- [x] 12.2 _(setup)_ `docs/security/incident-log-export.md` (G6): the KQL export of a tenant's and of
      an actor's security events from the tables of task 1.2, the 48-hour estimate and a field for the
      measured time (Q14). Verify: `pnpm lint` passes and task 8.1's retention check covers its tables.
- [x] 12.3 _(setup)_ `docs/operations/postgresql-major-upgrade.md` (B7, ADR-0024:70-72): backup first,
      a rehearsal on a restored copy, the rollback path. Verify: `pnpm lint` passes.
- [x] 12.4 _(setup)_ `docs/security/data-retention.md`: retention `:379-397` as 12 months interactive
      plus archive to 24 months; the 48-hour estimate with Q14's note; the kill-switch note that it also
      drops the pre-purge warnings of its window (`048:851-853`, E5). `docs/security/secrets.md`: the
      drift of the design's Context fixed (`:24`; `:96-108` and `:105-106`, where `tayzu_migrator` is
      pre-created through the operator path, not by the IaC; `:111-113`, the five runtime roles of
      `packages/db/src/index.ts:31-37`; step 2 of the change procedure at `:503-505`, N19) and the
      role-rotation runbook (`:505-508`) naming `tayzu_migrator`. Verify: `pnpm lint` passes and
      `config.test.ts`'s secrets-table assertion holds.
- [x] 12.5 _(setup)_ Repoint every live first-deployment `010` reference to `046` or `049` outside the
      archived changes (K1, issue #40), including `packages/observability/CLAUDE.md`, ADR-0019 and
      ADR-0024. Verify: a grep over `docs/`, `packages/` and `apps/` finds no first-deployment `010`
      reference left, every hit and its changed line is listed in the PR description, and `pnpm lint`
      passes.
- [x] 12.6 The system diagram (design D14, SEC01, N20). Verify: `apps/api/src/system-diagram.test.ts`
      (extended) asserts the Front Door endpoint and WAF, the Private Link to the internal environment,
      the API with its sidecar, the collector, each job with its database role, the migration job, the
      private database and vault, ACS, Log Analytics and Application Insights, the deployment
      workflow's OIDC path, the state storage account and the bootstrap vault, Azure DNS and the
      private DNS zones, the action group to the owner and the GSOC, Defender for Cloud, the second
      human, the operator path and the workloads' Entra token arrows, each arrow with its protocol, the
      state line naming `046` with the deployment in `049`; every Mermaid block renders with
      `npx -y @mermaid-js/mermaid-cli`, which also writes the PNG export; and `pnpm lint` passes.
- [x] 12.7 _(setup)_ `docs/security/attack-surfaces.md`: the Pending table (K4), each row pointing at
      the `049` step that fills it, and the rows of N21 (the registry's public endpoint, the state
      account's and bootstrap vault's public endpoints, the deploy workflow's `pull_request` and
      `workflow_dispatch` entry points, the Application Insights ingestion endpoint, the Front Door
      default domain off); `docs/security/dependencies.md` TLS and DDoS tables (K2), each row pointing
      at its `049` step. Verify: `pnpm lint` passes.
- [x] 12.8 _(setup)_ `docs/security/crypto-inventory.md` (N13): Front Door TLS and its managed
      certificate, the origin leg, the OTLP legs, state and plan encryption (with the `pbkdf2`
      parameters if task 1.2 chose it), peer-to-peer encryption, and the platform-managed encryption at
      rest. Verify: `pnpm lint` passes.

## 13. Integration checks (Checkpoint 2 readiness)

- [x] 13.1 `pnpm ci:local` is fully green (lint, typecheck, unit and integration tests, contract-check,
      otel-smoke-check, cerbos compile, audit, gitleaks, semgrep, the IaC checks, the image build,
      smoke test and vulnerability scan, the collector test, DAST with both documents, e2e, SBOM).
      Verify: attach the command output to the PR description.
- [x] 13.2 Re-run the `vcdm-ssa-validator` pre-assessment in Mode A against the implemented change,
      and resolve or explicitly defer every blocking gap. Verify: the report is attached to the PR with
      zero open blocking gaps.
- [x] 13.3 Run the full SSA in Mode B with the human: the training attestation confirmed with its date
      (Q20) and the review of the previous year's open improvement items over the tickets of `002`,
      `043`, `044`, `045`, `003`, `048` and this design (Q40), with every item that needs the deployed
      state recorded for `049`'s assessment. Verify: the SSA record is attached to the PR, with each
      answer dated and every gap either closed or a ticket. Closed on 2026-12-21 with the training
      confirmed and its completion date a ticket for `049` (Q120).
- [x] 13.4 Run `/security-review` on the branch and fix or justify every finding. Verify: the review
      output is attached to the PR.
- [x] 13.5 `npx -y @fission-ai/openspec@1.13.2 validate 046-azure-deployment-and-first-release --strict`
      passes, and design, specs and code agree (the design is updated only where an implementation
      finding forced a change, noted in the PR); then the PR moves from draft to ready for review for
      Checkpoint 2, with the change summary, the evidence of 13.1 to 13.4, the Checkpoint 3 approval of
      `0018`, the human approvals of Q51 (`project.md:113`) and Q52 (`.claude/settings.json`), the
      `tasks.md` checklist with task 1.5 listed as intentionally open (no second human exists yet,
      Q49; naming that person is `049`'s first gate, and `046`'s checks do not need one), and the gates
      handed to `049`. Verify: the validate output is attached, and the PR is ready for review with
      each item in its description.
