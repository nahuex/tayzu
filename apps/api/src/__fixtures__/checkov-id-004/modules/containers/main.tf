# The containers module of the TAYZU_ID_004 self-test (046 task 7.4, design
# D5): the jobs, the maintenance role and its assignments behind the secrets
# gate, as infra/modules/containers declares them. Never applied, never part
# of infra/.

variable "workload_secrets_ready" {
  type = bool
}

variable "maintenance_identity_principal_id" {
  type = string
}

locals {
  job_names = {
    "tayzu-migrate"                 = "tayzu-migrate"
    "tayzu-backfill-user-blueprint" = "tayzu-backfill-user-blueprint"
    "tayzu-reconcile-users"         = "tayzu-reconcile-users"
    "tayzu-cancel-org-deletion"     = "tayzu-cancel-org-deletion"
    "tayzu-purge"                   = "tayzu-purge"
  }
  maintenance_jobs = {
    "tayzu-backfill-user-blueprint" = "tayzu-backfill-user-blueprint"
    "tayzu-reconcile-users"         = "tayzu-reconcile-users"
    "tayzu-cancel-org-deletion"     = "tayzu-cancel-org-deletion"
  }
}

resource "azurerm_container_app_job" "this" {
  for_each = var.workload_secrets_ready ? local.job_names : {}

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "environment"
  replica_timeout_in_seconds   = 1800
}

# Passes: the real shape, gated as the jobs are.
resource "azurerm_role_definition" "maintenance" {
  count = var.workload_secrets_ready ? 1 : 0

  name  = "Tayzu Maintenance Job Starter"
  scope = azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
  ]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }
}

resource "azurerm_role_assignment" "maintenance" {
  for_each = var.workload_secrets_ready ? local.maintenance_jobs : {}

  scope              = azurerm_container_app_job.this[each.key].id
  role_definition_id = azurerm_role_definition.maintenance[0].role_definition_resource_id
  principal_id       = var.maintenance_identity_principal_id
  principal_type     = "ServicePrincipal"
}

# Passes: the migration starter role (task 7.5, Q91), gated, at the migration
# job only.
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

# Fails: the same, gated, with the executions read the maintenance workflow
# does not need.
resource "azurerm_role_definition" "gated_executions_read" {
  count = var.workload_secrets_ready ? 1 : 0

  name  = "Tayzu Maintenance Job Starter"
  scope = azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
  ]

  permissions {
    actions = [
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/start/action",
      "Microsoft.App/jobs/executions/read",
    ]
  }
}
