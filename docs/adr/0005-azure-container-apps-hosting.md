# ADR-0005: Azure Container Apps hosts Tayzu's API and jobs

- **Status**: Accepted (backfill)
- **Date**: 2026-12-14 (written); decided 2026-09-27, in `openspec/project.md` §2 and §7
- **Change**: [`046-azure-deployment-and-first-release`](../../openspec/changes/archive/2026-12-21-046-azure-deployment-and-first-release/design.md) (design D5, D6, D7, D9 and D17; Resolved decisions Q25, Q26, Q28, Q33, Q36, Q39, Q44, Q46, Q47, Q87 and Q91; issue #44)

This is a **backfill**. The decision has been part of the fixed stack in
`openspec/project.md` since the project started (the "Hosting" row of §2,
line 55, and §7, lines 110-118), but its ADR file was never written
(`001-catalog-core` ticket T7, issue #44). `046-azure-deployment-and-first-release`,
the first change that declares Azure infrastructure, writes it with the
original decision and what `046` builds on it (Q36). ADR-0001, ADR-0003 and
ADR-0006 are still recorded only in `project.md`.

## Context

`project.md` §2 fixes the hosting as "**Azure Container Apps** (no AKS por
ahora)", that is, not AKS for now, and the CI/CD path as "GitHub Actions →
Azure Container Registry → `az containerapp update`" (line 56). §7 adds the
shape:

- one Container Apps environment with VNET integration;
- the web and API app with `minReplicas: 1`;
- periodic work as Container Apps Jobs, not always-running workers;
- Azure Database for PostgreSQL Flexible Server, Azure Container Registry and
  Azure Key Vault, with secrets through Container Apps' native Key Vault
  references;
- OpenTelemetry to Azure Monitor and Application Insights;
- "GitHub Actions → build → push a ACR → deploy a ACA", all of it versioned
  as code.

`project.md` gives no further reasoning and lists no alternatives.

The workloads `046` has to host are small and few: one application,
`apps/api`, which serves the API and the web app on one origin
([ADR-0025](0025-same-origin-web-hosting.md)) with a Cerbos sidecar; the
OpenTelemetry Collector ([ADR-0030](0030-telemetry-path-through-a-collector.md));
and eight short-lived scripts that run as jobs: the migrations, two operator
maintenance jobs, the org-deletion reversal, the purge, the pre-purge warning,
the rate-limit prune and the orphan-marker check (D19, Q96). Tayzu is developed mostly by Claude Code under human
review, without a team that operates clusters.

## Decision

Tayzu runs on **Azure Container Apps**, one environment per Azure environment
(`sandbox` and `production`), declared in OpenTofu
([ADR-0027](0027-opentofu-for-azure-infrastructure.md)) in
`infra/modules/containers`, `infra/modules/identities` and the root
`infra/main.tf`. `046` builds it as follows.

1. **One internal environment** (D6, Q25): `tayzu-environment`, a workload
   profiles environment on the `Consumption` profile, in the Container Apps
   infrastructure subnet of the environment's VNET, with an internal load
   balancer, public network access disabled and peer-to-peer encryption
   between apps. Its only public entry is Front Door Premium over Private Link
   ([ADR-0029](0029-front-door-waf-over-private-link.md), which amended §7's
   "ingress externo" at line 113).
2. **Two apps** (D6), each in single revision mode:
   - `tayzu-api`: the application container and the Cerbos sidecar, bound to
     loopback (D7, Q50); one replica at least (§7) and at most 2 in the
     sandbox and 3 in production (Q33); liveness and startup probes on
     `GET /healthz`; an ingress reachable only from the VNET;
   - `tayzu-otel-collector`: exactly one replica (Q44), with an ingress
     reachable only from the Container Apps and Cloud Shell subnets (Q67).

   _Amended 2026-12-23 by `004` (D7, D11):_ a third app,
   `tayzu-integrations-worker`, exists only where `github_app_enabled` is on. It
   runs the API's image with another command and its own Cerbos sidecar, one
   replica exactly, no ingress, and probes on its own `/healthz`. It has its own
   identity, `integrations-worker`, and the release identity can update it like
   the others. It is an app and not a job because it waits for events all the
   time ([ADR-0038](0038-integration-queue-in-postgresql.md)).

   _Amended 2026-12-26 by `006` (D1):_ a fourth app, `tayzu-workflows-worker`, is in
   every environment. It is as the integrations worker, with its own identity,
   `workflows-worker`. It sends requests to addresses that customers write, so it is
   not the same process ([ADR-0039](0039-workflow-engine-in-postgresql.md)).

3. **Eight jobs** (D6, Q87, Q96), from `infra/workloads.json`, each with its own
   identity and only the variables its script declares:

   | Job                             | Trigger                                                                                        | Cerbos sidecar |
   | ------------------------------- | ---------------------------------------------------------------------------------------------- | -------------- |
   | `tayzu-migrate`                 | Manual, started by the release (Q28, Q91)                                                      | No             |
   | `tayzu-backfill-user-blueprint` | Manual, maintenance workflow                                                                   | Yes            |
   | `tayzu-reconcile-users`         | Manual, maintenance workflow                                                                   | Yes            |
   | `tayzu-cancel-org-deletion`     | Manual, maintenance workflow                                                                   | No             |
   | `tayzu-purge`                   | Manual, started by nothing, until `purge_job_enabled` is true; then a daily schedule (H2, Q87) | No             |
   | `tayzu-purge-warning`           | Daily schedule                                                                                 | No             |
   | `tayzu-rate-limit-prune`        | Daily schedule                                                                                 | No             |
   | `tayzu-orphan-marker-check`     | Daily schedule (D19, Q96)                                                                      | No             |

4. **One user-assigned managed identity per workload** (D5): `api`,
   `otel-collector`, `migrate`, `backfill`, `reconcile`, `reversal`, `purge`,
   `purge-warning`, `rate-limit-prune` and `orphan-marker-check`, named
   `tayzu-<workload>-id`. Each pulls images with `AcrPull` and reads only the Key Vault secrets it
   declares, through versionless Key Vault references and an assignment
   scoped to each secret. No workload identity holds a broad role.
5. **Azure Container Registry Standard** (D5, Q39), `tayzu<environment>acr`,
   with a public endpoint because GitHub-hosted runners push to it, and with
   the admin user and anonymous pull off, so it accepts only Entra tokens.
   Only the pipeline's release identity pushes (`AcrPush`).
6. **Images outside OpenTofu** (D6, D9; Q28): every container's `image` is in
   `lifecycle.ignore_changes`. `apply` changes the infrastructure; the release
   job of the deployment workflow updates `tayzu-migrate`, starts it and waits
   for its execution, then updates the other jobs and the API with
   `az containerapp job update` and `az containerapp update`, always by
   `@sha256:` digest. Migrations run as a job because a GitHub-hosted runner
   cannot reach the private database.
7. **Separate pipeline identities** (D5, D9; Q46, Q91): the release identity
   holds only `AcrPush`, the custom `Tayzu Release` role (read and write on
   the two apps and eight jobs) and `Tayzu Migration Starter` (start
   `tayzu-migrate` and read its executions); the maintenance identity holds
   only `Tayzu Maintenance Job Starter` on the three maintenance jobs. The
   bootstrap and every role assignment are recorded in
   [Secrets](../security/secrets.md#azure-bootstrap).

Not built by `046`: §7 also names BullMQ workers on Azure Cache for Redis,
with KEDA autoscaling on queue length, and event-triggered jobs for
integration resyncs. No change has needed them yet; the change that does
adds them to the same environment. `004` needed a queue for the integrations and
put it in PostgreSQL, with no Redis (ADR-0038).

## Alternatives considered

`project.md` records no alternatives beyond "no AKS for now". The ones below
are assessed now, against what `046` needs.

- **Azure Kubernetes Service.** It offers every hosting shape Tayzu could
  need, but Tayzu would operate the cluster: node pools, upgrades, an ingress
  controller and the cluster's own access control, for one application, one
  collector and eight jobs, with no team that runs clusters. Rejected for
  now, as `project.md` says; a revisit starts from the same container
  images.
- **Azure App Service (Web App for Containers).** It hosts the API, but its
  background jobs run inside an app and share its identity, so the eight jobs
  could not each hold only their own identity and secrets without a second
  service. Rejected.
- **Azure Container Instances.** A container group per workload, with no
  revisions, scaling rules or managed ingress, so the API's replica bounds,
  rollback by revision and the internal ingress would be Tayzu's to build.
  Rejected.

## Consequences

- **Jobs scale to zero.** The eight jobs cost nothing between runs, and each
  holds only its own identity and secrets. A sidecar in a job raises the
  question whether the execution completes while the sidecar keeps running
  (A7), so the collector is a central app rather than a sidecar per workload
  (Q26), and `049` verifies the backfill job with its Cerbos sidecar.
- **Rollback is a previous digest.** Because `apply` does not own images, a
  release rolls back by re-running the update steps with the previous digests
  (Container Apps keeps revisions); an infrastructure change rolls back by
  reverting the commit and applying the reviewed plan.
- **Per-replica state stays per replica.** The API runs one to three
  replicas, so the in-memory limiters (the per-principal bucket and the SPA
  fallback's) are per replica; the replica ceiling and the per-replica
  budgets are recorded in [Attack surfaces](../security/attack-surfaces.md).
- **The `azurerm` provider can lag the Container Apps API.** `azapi` fills
  the gaps (ADR-0027), as it does for peer-to-peer encryption (Q71).
- **The registry has a public endpoint** (Q39). Only Entra tokens are
  accepted: the release identity pushes, the workload identities pull. A
  private endpoint would need self-hosted runners inside the VNET.
- **Gates handed to `049`.** Whether a backfill execution completes while its
  sidecar runs (A7); whether a job start can override the command, arguments
  or image (A8); whether `--env-vars` needs `--container-name` and whether it
  merges with or replaces the template's environment (Q86).
