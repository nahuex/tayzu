# The self-test root of policy TAYZU_ID_004 (046 task 7.4, design D5, C4 item
# 4): the maintenance identity starts only its three jobs. Read by
# apps/api/src/infra-identities.test.ts only, which scans it with
# fixture.tfvars.json (the gate off) and with a copy that turns the gate on.
# Never applied, never part of infra/.

variable "workload_secrets_ready" {
  type    = bool
  default = false
}

variable "maintenance_identity_principal_id" {
  type    = string
  default = "maintenance"
}

# The real shape: the containers module declares the jobs, the role and its
# assignments, all behind the gate.
module "containers" {
  source = "./modules/containers"

  workload_secrets_ready            = var.workload_secrets_ready
  maintenance_identity_principal_id = var.maintenance_identity_principal_id
}

locals {
  resource_group_id = "/subscriptions/sub/resourceGroups/rg"
  jobs = toset([
    "tayzu-migrate",
    "tayzu-backfill-user-blueprint",
    "tayzu-reconcile-users",
    "tayzu-cancel-org-deletion",
    "tayzu-purge",
  ])
  start_actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
}

resource "azurerm_container_app_job" "this" {
  for_each = local.jobs

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "environment"
  replica_timeout_in_seconds   = 1800
}

# ---------------------------------------------------------------------------
# Passing definitions.
# ---------------------------------------------------------------------------

# The maintenance role, ungated, in the root.
resource "azurerm_role_definition" "maintenance" {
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

# The same, its actions and scopes in another order, defined at the resource
# group, with a not_action (not_actions only take away).
resource "azurerm_role_definition" "maintenance_reordered" {
  name  = "Tayzu Maintenance Job Starter"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
  ]

  permissions {
    actions     = ["Microsoft.App/jobs/start/action", "Microsoft.App/jobs/read"]
    not_actions = ["Microsoft.App/jobs/write"]
  }
}

# Another role that reads and writes apps and jobs (the release role's shape,
# task 7.5) but never starts one.
resource "azurerm_role_definition" "release_like" {
  name              = "Tayzu Release"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = [
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/write",
      "Microsoft.App/containerApps/read",
      "Microsoft.App/containerApps/write",
      "Microsoft.App/containerApps/*/read",
    ]
  }
}

# Another role outside Microsoft.App.
resource "azurerm_role_definition" "email_like" {
  name              = "Tayzu ACS Email Sender"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.Communication/CommunicationServices/Read"]
  }
}

# The migration starter role (task 7.5, Q91): the release identity starts the
# migration job and waits for its execution; assignable only at that job.
resource "azurerm_role_definition" "migration_starter" {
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

# ---------------------------------------------------------------------------
# Failing definitions: the maintenance role.
# ---------------------------------------------------------------------------

resource "azurerm_role_definition" "executions_read" {
  name  = "Tayzu Maintenance Job Starter"
  scope = local.resource_group_id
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

resource "azurerm_role_definition" "job_write" {
  name  = "Tayzu Maintenance Job Starter"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
  ]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }

  permissions {
    actions = ["Microsoft.App/jobs/write"]
  }
}

resource "azurerm_role_definition" "jobs_wildcard" {
  name  = "Tayzu Maintenance Job Starter"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
  ]

  permissions {
    actions = ["Microsoft.App/jobs/*"]
  }
}

resource "azurerm_role_definition" "star" {
  name  = "Tayzu Maintenance Job Starter"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
  ]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action", "*"]
  }
}

resource "azurerm_role_definition" "read_only" {
  name  = "Tayzu Maintenance Job Starter"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
  ]

  permissions {
    actions = ["Microsoft.App/jobs/read"]
  }
}

resource "azurerm_role_definition" "start_only" {
  name  = "Tayzu Maintenance Job Starter"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
  ]

  permissions {
    actions = ["Microsoft.App/jobs/start/action"]
  }
}

resource "azurerm_role_definition" "data_action" {
  name  = "Tayzu Maintenance Job Starter"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
  ]

  permissions {
    actions      = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
    data_actions = ["Microsoft.App/containerApps/exec/action"]
  }
}

resource "azurerm_role_definition" "lowercase_actions" {
  name  = "Tayzu Maintenance Job Starter"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
  ]

  permissions {
    actions = ["microsoft.app/jobs/read", "microsoft.app/jobs/start/action"]
  }
}

resource "azurerm_role_definition" "fourth_job" {
  name  = "Tayzu Maintenance Job Starter"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
    azurerm_container_app_job.this["tayzu-purge"].id,
  ]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }
}

resource "azurerm_role_definition" "purge_for_reconcile" {
  name  = "Tayzu Maintenance Job Starter"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-purge"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
  ]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }
}

resource "azurerm_role_definition" "two_jobs" {
  name  = "Tayzu Maintenance Job Starter"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
  ]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }
}

resource "azurerm_role_definition" "resource_group_scope" {
  name              = "Tayzu Maintenance Job Starter"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }
}

resource "azurerm_role_definition" "built_job_ids" {
  name  = "Tayzu Maintenance Job Starter"
  scope = local.resource_group_id
  assignable_scopes = [
    "${local.resource_group_id}/providers/Microsoft.App/jobs/tayzu-backfill-user-blueprint",
    "${local.resource_group_id}/providers/Microsoft.App/jobs/tayzu-reconcile-users",
    "${local.resource_group_id}/providers/Microsoft.App/jobs/tayzu-cancel-org-deletion",
  ]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }
}

resource "azurerm_role_definition" "for_expression_scopes" {
  name  = "Tayzu Maintenance Job Starter"
  scope = local.resource_group_id
  assignable_scopes = [
    for job in ["tayzu-backfill-user-blueprint", "tayzu-reconcile-users", "tayzu-cancel-org-deletion"] :
    azurerm_container_app_job.this[job].id
  ]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }
}

# ---------------------------------------------------------------------------
# Failing definitions: another role that starts a job.
# ---------------------------------------------------------------------------

resource "azurerm_role_definition" "other_starter" {
  name              = "Tayzu Job Operator"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.App/jobs/start/action"]
  }
}

resource "azurerm_role_definition" "other_starter_lowercase" {
  name              = "Tayzu Job Operator"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["microsoft.app/jobs/start/action"]
  }
}

resource "azurerm_role_definition" "other_app_wildcard" {
  name              = "Tayzu Job Operator"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.App/*"]
  }
}

resource "azurerm_role_definition" "other_jobs_wildcard" {
  name              = "Tayzu Job Operator"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.App/jobs/*"]
  }
}

resource "azurerm_role_definition" "other_action_wildcard" {
  name              = "Tayzu Job Operator"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.App/*/action"]
  }
}

resource "azurerm_role_definition" "other_star" {
  name              = "Tayzu Job Operator"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["*"]
  }
}

# ---------------------------------------------------------------------------
# Failing definitions: the migration starter role (task 7.5, Q91) anywhere but
# the migration job, and a third role that starts a job.
# ---------------------------------------------------------------------------

resource "azurerm_role_definition" "migration_starter_other_job" {
  name              = "Tayzu Migration Starter"
  scope             = local.resource_group_id
  assignable_scopes = [azurerm_container_app_job.this["tayzu-purge"].id]

  permissions {
    actions = [
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/start/action",
      "Microsoft.App/jobs/executions/read",
    ]
  }
}

resource "azurerm_role_definition" "migration_starter_two_jobs" {
  name  = "Tayzu Migration Starter"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-migrate"].id,
    azurerm_container_app_job.this["tayzu-purge"].id,
  ]

  permissions {
    actions = [
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/start/action",
      "Microsoft.App/jobs/executions/read",
    ]
  }
}

resource "azurerm_role_definition" "migration_starter_resource_group" {
  name              = "Tayzu Migration Starter"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = [
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/start/action",
      "Microsoft.App/jobs/executions/read",
    ]
  }
}

resource "azurerm_role_definition" "migration_starter_built_id" {
  name              = "Tayzu Migration Starter"
  scope             = local.resource_group_id
  assignable_scopes = ["${local.resource_group_id}/providers/Microsoft.App/jobs/tayzu-migrate"]

  permissions {
    actions = [
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/start/action",
      "Microsoft.App/jobs/executions/read",
    ]
  }
}

resource "azurerm_role_definition" "migration_starter_wildcard" {
  name              = "Tayzu Migration Starter"
  scope             = local.resource_group_id
  assignable_scopes = [azurerm_container_app_job.this["tayzu-migrate"].id]

  permissions {
    actions = ["Microsoft.App/jobs/*"]
  }
}

resource "azurerm_role_definition" "release_starter" {
  name              = "Tayzu Release"
  scope             = local.resource_group_id
  assignable_scopes = [azurerm_container_app_job.this["tayzu-migrate"].id]

  permissions {
    actions = [
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/write",
      "Microsoft.App/jobs/start/action",
    ]
  }
}
