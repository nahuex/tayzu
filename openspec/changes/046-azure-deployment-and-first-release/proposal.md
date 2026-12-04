# Proposal: 046-azure-deployment-and-first-release

**Status:** approved by the human at Checkpoint 1 on 2026-12-04 ("apruedo dale", in chat), with
the scope questions answered as Resolved decisions Q1 to Q20 (2026-11-30) and Q22, Q26 and Q39
(2026-12-04), and the orchestrator's choices Q21, Q23 to Q25, Q27 to Q38 and Q40 accepted with the
proposal. Task 1.1's pre-assessment and drift-check ran on 2026-12-04; the human answered its
questions in chat the same day (Q41 to Q52, all the recommended option except Q49: no second human
exists yet), and its non-blocking findings are folded into the design as orchestrator fixes.

## Why

`048-production-hardening` closed every first-deployment gate that needed application code, so
what is left of the first deployment is the platform itself: the Azure infrastructure, the image,
the pipeline, the telemetry path, the alerts and the log retention, none of which exists as code
today. No Azure subscription exists yet (Q1), so on 2026-11-30 the human split the work (roadmap
decision D15, `openspec/project.md` §23, commit `153aed1`): `046` builds the deployable platform
as code and verifies everything that can be verified without a subscription, merged with CI
green; `049-sandbox-rehearsal-and-first-release` does the first `apply`, the sandbox rehearsal
with recorded evidence, the identity mount switch and the first release. The change keeps its id
and name because the archived designs cite it; its first release is `049`'s.

## What Changes

- **OpenTofu root under `infra/`** (ADR-0027) with one set of modules and a variables file per
  environment, `sandbox` and `production` (Q2), every resource in one EU region (Q3), pinned
  OpenTofu and providers with a committed lock file, an Entra-only remote state with state
  encryption, and static checks in CI (format, validate, TFLint, Checkov's built-in checks, and
  Vitest tests over the JSON manifests and over the platform's own Checkov policies; Q22).
- **Ingress**: Azure Front Door Premium with a WAF policy in prevention mode (managed rules and
  rate-limit rules, including the hashed assets and root build files), reaching an internal
  Container Apps environment only through Private Link; a managed certificate on a Visma-owned
  subdomain in Azure DNS (Q5, Q6); `TRUST_PROXY_HOPS=2` and the environment's infrastructure
  subnet as `TRUST_PROXY_CIDRS`.
- **Container Apps**: one environment with VNET integration; the API app (`minReplicas: 1`, a
  recorded replica ceiling, a Cerbos sidecar on loopback built from the production engine
  configuration and the policy bundle of the same commit); an internal OTel Collector app; one
  job per script, each with its own identity and Key Vault references: backfill and reconcile
  (manual, with the Cerbos sidecar), reversal (manual, no Cerbos), purge (scheduled, provisioned
  disabled), pre-purge warning (daily), the new rate-limit prune (daily) and a migration job.
- **PostgreSQL Flexible Server 18** in North Europe, General Purpose, private access in a delegated
  subnet, public access off, TLS required, `pg_trgm` allowed, 7-day backups without geo-redundancy,
  no HA in the sandbox and same-zone HA in production, declared explicitly because the region blocks
  new zone-redundant deployments, with zone-redundant HA retried in `049` (Q7, Q8, Q53).
- **Key Vault** behind a private endpoint with public access off, RBAC authorization and secret-
  scoped role assignments; ACA reads it through native secret references. Secret values are never
  in the IaC or its variables; they are set out of band in `049`.
- **Identities**: a user-assigned managed identity per workload; the narrowest ACS send role,
  a custom role if no built-in role is that narrow, assigned only to the API, the email-sending
  jobs and the operator group (`048` C1); a role that only starts the three maintenance jobs;
  separate plan, apply and release identities for the pipeline through OIDC federated
  credentials, the apply applying exactly the reviewed plan file (Q46).
- **Operator path**: Azure Cloud Shell with VNET isolation, usable only by the PIM operator group,
  for the out-of-band secret values, the database roles and the operator CLIs (Q47).
- **Azure Communication Services** with Europe as the data location, a dedicated email domain
  and engagement tracking off; its DNS records in the IaC.
- **Azure Monitor**: a Log Analytics workspace with workspace-based Application Insights,
  diagnostic settings for Front Door, Container Apps, PostgreSQL and Key Vault with their required
  categories, the subscription's Activity Log (Q45), and **12 months interactive plus archive to 24
  months** for the security and audit tables (`048` Q4).
- **The OTel Collector** (contrib, pinned digest) as versioned configuration: it drops span
  status messages and exception events of every third-party instrumentation scope (Q43, amending
  `048` Q40), queues exports in persistent storage, and is alerted on when it is lost (Q44, Q56); it
  removes `client.address` and `url.query`, never samples or drops the security and audit events
  or the T5b counters (G2), and exports to Azure Monitor (Q9). Tested in CI with the pinned
  collector and real API telemetry.
- **The container image**: one image for the API and every job, built with
  `pnpm deploy --prod`, `tsx` moved to a runtime dependency of `@tayzu/api`, the `@tayzu/web`
  build inside with `WEB_DIST_DIR`, a non-root user and a base pinned by digest (Q10); a second
  small image for the Cerbos sidecar, bound to loopback (Q50); both built, smoke-tested against the
  local stack, given an SBOM and scanned for vulnerabilities in CI (Q48).
- **The deployment workflow** (GitHub Actions with OIDC, SHA-pinned actions): plan on a pull
  request, apply only after a human's approval in the environment's GitHub environment, then the
  release order images, migration job as `tayzu_migrator` through `MIGRATION_DATABASE_URL`, jobs,
  API revision. It stays inert until `049` enables it. "Prevent self-review" stays on for every
  environment (Q12, Q42); no second human exists yet (Q49), so the reviewer and code-owner task stays
  open in `046`, and naming that person is the first gate of `049`. `046`'s own CI and offline checks
  need no second human.
- **Alerts as code** on the signals the telemetry contracts already declare (G7 to G13, the
  warning, purge and prune jobs, platform health), to one action group that emails the owner and
  the Visma GSOC channel (Q13), and a monthly budget per subscription with alerts (Q11).
- **Prune of `auth.rate_limit`** (`048` Q41, Q15): a scoped TDD group with a daily job under its
  own narrow role (migration `0018`, ⛔ Checkpoint 3), and a startup rule that keeps every
  rate-limit window shorter than the prune age.
- **DAST of the identity OpenAPI document** (gap I2, Q19): the ZAP API scan covers
  `openapi/identity.openapi.json` as well as the catalog document.
- **Runbooks and docs**: the release checklist and the rehearsal runbook written for `049`, the
  KQL log-export runbook, the PostgreSQL major-upgrade runbook, the state-file controls in
  `docs/security/secrets.md`, the retention and kill-switch fixes in
  `docs/security/data-retention.md`, the repointing of the live `010` first-deployment references
  (issue #40), ADRs for the ingress, the telemetry path and the image, ADR-0005 (issue #44), the
  amendment of `openspec/project.md:113` (Q51), and the system diagram.
- **Harness deny rules**: `.claude/settings.json` refuses `tofu apply`, `tofu destroy`, `az login`
  and environment approvals from agent sessions (Q52).

Out of scope (Q16, Q17): the `apply`, the rehearsal, the mount switch and the first release
(`049`); Redis (`004`); SLOs, error budgets and dashboards (`016`); the FQDN egress allowlist and
suspicious-location detection (#47), which stay tickets.

## Capabilities

### New Capabilities

- `platform-deployment`: the deployable platform as code: environments and their invariants,
  network exposure, data stores, workload identities, jobs and runtime configuration, the image,
  the deployment pipeline, the telemetry collection rules, log retention, alerts, budget and the
  release checklist that `049` runs.

### Modified Capabilities

- `auth-and-rbac`: a new requirement, expired rate-limit records are pruned by a job under its own
  role, and no window may outlive the prune age.
- `identity-lifecycle-and-org-admin`: a new requirement, the identity API is scanned through its
  published OpenAPI document.

## Impact

- **Infrastructure as code (new)**: `infra/` (root, modules, environment variable files, JSON
  manifests for the workloads and the alerts, KQL files, the custom Checkov policies under
  `infra/__fixtures__/checkov/`), and the collector
  configuration under `config/otel-collector/`.
- **Images and CI**: a `Dockerfile`, a Cerbos sidecar Dockerfile and `.dockerignore`;
  `scripts/ci/` gains the IaC checks, the image build, smoke test and vulnerability scan and the
  collector test;
  `.github/workflows/ci.yml` gains those jobs; a new `.github/workflows/deploy.yml`; `CODEOWNERS`
  and `.github/dependabot.yml` cover the new files.
- **Code**: `apps/api` (the prune job and its configuration, the window bound at startup, the
  DAST scripts), `packages/db` (the harness role and the runtime-role list), the auth telemetry
  contract and its mirror.
- **Database**: one migration, `0018`, the prune role and its grant: ⛔ **Checkpoint 3**. No
  Cerbos policy change; `config/cerbos.production.yaml` gains its loopback listen addresses (engine
  configuration, Q50).
- **Repository configuration**: `.claude/settings.json` deny rules (Q52) and the
  `openspec/project.md:113` amendment (Q51), both approved by the human in chat on 2026-12-04.
- **Dependencies**: `tsx` moves from a root devDependency to an exact runtime dependency of
  `@tayzu/api`. New tools, all pinned and outside the npm graph: OpenTofu, the `azurerm` provider
  and `azapi` (for gaps and the key-free resources of Q41), TFLint with its Azure ruleset, Checkov,
  the image vulnerability scanner (Grype or Trivy, Q48), the OTel Collector contrib image and the
  base images. `design.md` names them; task 1.2 records each exact version and
  digest under the 14-day rule and in `docs/security/dependencies.md`.
- **Configuration**: per-environment values in the IaC (`TRUST_PROXY_*`, the public origin in
  all four variables, `MOUNT_IDENTITY_ROUTES=false`, `EMAIL_PROVIDER=acs`, OTLP endpoints) and the
  new `RATE_LIMIT_PRUNE_DATABASE_URL`; the retired variables are never set.
- **Telemetry**: the prune job's span, counters and events (with the `capped` outcome), declared in
  `design.md` before code; alerts use only declared names, the collector's `otelcol_*` metrics and
  Azure platform metrics.
- **Human steps**: naming the second human before `049` (Q49; task 1.5 stays open in `046`); the
  repository and environment settings; everything that needs the subscription (`design.md` "Gates
  handed to `049`").
- **Docs**: as listed in What Changes; ADRs 0005, 0029, 0030 and 0031.
- **Roadmap**: decision D15 (`openspec/project.md` §23, commit `153aed1`), execution order
  `... -> 048 -> 046 -> 049`.
