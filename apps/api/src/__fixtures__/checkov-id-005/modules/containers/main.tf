# The containers module of the TAYZU_ID_005 self-test (046 task 7.5, design
# D5, D9; Q46, Q91): the apps, the jobs, the two release roles and their
# assignments behind the secrets gate, in the shape infra/modules/containers
# is expected to declare them. Never applied, never part of infra/.

variable "workload_secrets_ready" {
  type = bool
}

variable "release_identity_principal_id" {
  type = string
}

locals {
  job_names = {
    "tayzu-migrate"                 = "tayzu-migrate"
    "tayzu-backfill-user-blueprint" = "tayzu-backfill-user-blueprint"
    "tayzu-reconcile-users"         = "tayzu-reconcile-users"
    "tayzu-cancel-org-deletion"     = "tayzu-cancel-org-deletion"
    "tayzu-purge"                   = "tayzu-purge"
    "tayzu-purge-warning"           = "tayzu-purge-warning"
    "tayzu-rate-limit-prune"        = "tayzu-rate-limit-prune"
    "tayzu-orphan-marker-check"     = "tayzu-orphan-marker-check"
  }
}

resource "azurerm_container_app" "api" {
  count = var.workload_secrets_ready ? 1 : 0

  name                         = "tayzu-api"
  container_app_environment_id = "environment"
  resource_group_name          = "rg"
  revision_mode                = "Single"
}

resource "azurerm_container_app" "otel_collector" {
  count = var.workload_secrets_ready ? 1 : 0

  name                         = "tayzu-otel-collector"
  container_app_environment_id = "environment"
  resource_group_name          = "rg"
  revision_mode                = "Single"
}

resource "azurerm_container_app" "workflows_worker" {
  count = var.workload_secrets_ready ? 1 : 0

  name                         = "tayzu-workflows-worker"
  container_app_environment_id = "environment"
  resource_group_name          = "rg"
  revision_mode                = "Single"
}

resource "azurerm_container_app_job" "this" {
  for_each = var.workload_secrets_ready ? local.job_names : {}

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "environment"
  replica_timeout_in_seconds   = 1800
}

# Passes: the expected shape, gated as the apps and jobs are.
resource "azurerm_role_definition" "release" {
  count = var.workload_secrets_ready ? 1 : 0

  name  = "Tayzu Release"
  scope = azurerm_container_app.api[0].id
  assignable_scopes = [
    azurerm_container_app.api[0].id,
    azurerm_container_app.workflows_worker[0].id,
    azurerm_container_app.otel_collector[0].id,
    azurerm_container_app_job.this["tayzu-migrate"].id,
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
    azurerm_container_app_job.this["tayzu-purge"].id,
    azurerm_container_app_job.this["tayzu-purge-warning"].id,
    azurerm_container_app_job.this["tayzu-rate-limit-prune"].id,
    azurerm_container_app_job.this["tayzu-orphan-marker-check"].id,
  ]

  permissions {
    actions = [
      "Microsoft.App/containerApps/read",
      "Microsoft.App/containerApps/write",
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/write",
    ]
  }
}

resource "azurerm_role_assignment" "release_api" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azurerm_container_app.api[0].id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "release_otel_collector" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azurerm_container_app.otel_collector[0].id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "release_workflows_worker" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azurerm_container_app.workflows_worker[0].id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_role_assignment" "release_jobs" {
  for_each = var.workload_secrets_ready ? local.job_names : {}

  scope              = azurerm_container_app_job.this[each.key].id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}

# Passes: the migration starter role (Q91) and its one assignment, gated, at
# the migration job only.
resource "azurerm_role_definition" "migration_starter" {
  count = var.workload_secrets_ready ? 1 : 0

  name              = "Tayzu Migration Starter"
  scope             = azurerm_container_app_job.this["tayzu-migrate"].id
  assignable_scopes = [azurerm_container_app_job.this["tayzu-migrate"].id]

  permissions {
    actions = [
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/start/action",
      "Microsoft.App/jobs/executions/read",
    ]
  }
}

resource "azurerm_role_assignment" "migration_starter" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = azurerm_container_app_job.this["tayzu-migrate"].id
  role_definition_id = azurerm_role_definition.migration_starter[0].role_definition_resource_id
  principal_id       = var.release_identity_principal_id
  principal_type     = "ServicePrincipal"
}

# Fails: the same, gated, with the job start the release role must not hold.
resource "azurerm_role_definition" "gated_job_start" {
  count = var.workload_secrets_ready ? 1 : 0

  name  = "Tayzu Release"
  scope = azurerm_container_app.api[0].id
  assignable_scopes = [
    azurerm_container_app.api[0].id,
    azurerm_container_app.workflows_worker[0].id,
    azurerm_container_app.otel_collector[0].id,
    azurerm_container_app_job.this["tayzu-migrate"].id,
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
    azurerm_container_app_job.this["tayzu-purge"].id,
    azurerm_container_app_job.this["tayzu-purge-warning"].id,
    azurerm_container_app_job.this["tayzu-rate-limit-prune"].id,
    azurerm_container_app_job.this["tayzu-orphan-marker-check"].id,
  ]

  permissions {
    actions = [
      "Microsoft.App/containerApps/read",
      "Microsoft.App/containerApps/write",
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/write",
      "Microsoft.App/jobs/start/action",
    ]
  }
}
