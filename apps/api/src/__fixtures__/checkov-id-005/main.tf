# The self-test root of policy TAYZU_ID_005 (046 task 7.5, design D5, D9;
# Q46, Q91): the release role only reads and writes the container apps and
# jobs and is assignable only at them, and the migration starter role only
# reads, starts and follows the migration job. Read by
# apps/api/src/infra-identities.test.ts only, which scans it with
# fixture.tfvars.json (the gate off) and with a copy that turns the gate on. Never applied, never part of infra/.

variable "workload_secrets_ready" {
  type    = bool
  default = false
}

variable "release_identity_principal_id" {
  type    = string
  default = "release"
}

# The real shape: the containers module declares the apps, the jobs, the role
# and its assignments, all behind the gate.
module "containers" {
  source = "./modules/containers"

  workload_secrets_ready        = var.workload_secrets_ready
  release_identity_principal_id = var.release_identity_principal_id
}

locals {
  resource_group_id = "/subscriptions/sub/resourceGroups/rg"
  jobs = toset([
    "tayzu-migrate",
    "tayzu-backfill-user-blueprint",
    "tayzu-reconcile-users",
    "tayzu-cancel-org-deletion",
    "tayzu-purge",
    "tayzu-purge-warning",
    "tayzu-rate-limit-prune",
    "tayzu-orphan-marker-check",
  ])
}

resource "azurerm_container_app" "api" {
  count = 1

  name                         = "tayzu-api"
  container_app_environment_id = "environment"
  resource_group_name          = "rg"
  revision_mode                = "Single"
}

resource "azurerm_container_app" "otel_collector" {
  count = 1

  name                         = "tayzu-otel-collector"
  container_app_environment_id = "environment"
  resource_group_name          = "rg"
  revision_mode                = "Single"
}

resource "azurerm_container_app" "workflows_worker" {
  count = 1

  name                         = "tayzu-workflows-worker"
  container_app_environment_id = "environment"
  resource_group_name          = "rg"
  revision_mode                = "Single"
}

resource "azurerm_container_app" "other" {
  count = 1

  name                         = "tayzu-other"
  container_app_environment_id = "environment"
  resource_group_name          = "rg"
  revision_mode                = "Single"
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

# The release role, ungated, in the root.
resource "azurerm_role_definition" "release" {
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

# The same, its actions and scopes in another order, defined at the resource
# group, with a not_action (not_actions only take away).
resource "azurerm_role_definition" "release_reordered" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app_job.this["tayzu-rate-limit-prune"].id,
    azurerm_container_app_job.this["tayzu-orphan-marker-check"].id,
    azurerm_container_app_job.this["tayzu-purge-warning"].id,
    azurerm_container_app_job.this["tayzu-purge"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-migrate"].id,
    azurerm_container_app.otel_collector[0].id,
    azurerm_container_app.api[0].id,
    azurerm_container_app.workflows_worker[0].id,
  ]

  permissions {
    actions = [
      "Microsoft.App/jobs/write",
      "Microsoft.App/jobs/read",
      "Microsoft.App/containerApps/write",
      "Microsoft.App/containerApps/read",
    ]
    not_actions = ["Microsoft.App/containerApps/delete"]
  }
}

# Another role that reads and starts jobs (the maintenance role's shape, task
# 7.4) but never writes an app or a job.
resource "azurerm_role_definition" "maintenance_like" {
  name              = "Tayzu Maintenance Job Starter"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }
}

# Another role outside Microsoft.App.
resource "azurerm_role_definition" "email_like" {
  name              = "Tayzu ACS Email Sender"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = [
      "Microsoft.Communication/CommunicationServices/Read",
      "Microsoft.Communication/CommunicationServices/Write",
      "Microsoft.Communication/EmailServices/write",
    ]
  }
}

# The migration starter role (Q91), ungated, in the root: it reads, starts and
# follows the migration job only.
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
# Failing definitions: the release role's actions.
# ---------------------------------------------------------------------------

resource "azurerm_role_definition" "job_start" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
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

resource "azurerm_role_definition" "app_delete" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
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
      "Microsoft.App/containerApps/delete",
    ]
  }
}

resource "azurerm_role_definition" "role_assignment_write" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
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

  permissions {
    actions = ["Microsoft.Authorization/roleAssignments/write"]
  }
}

resource "azurerm_role_definition" "apps_wildcard" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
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
    actions = ["Microsoft.App/containerApps/*", "Microsoft.App/jobs/read", "Microsoft.App/jobs/write"]
  }
}

resource "azurerm_role_definition" "star" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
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
      "*",
    ]
  }
}

resource "azurerm_role_definition" "data_action" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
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
    data_actions = ["Microsoft.App/containerApps/exec/action"]
  }
}

resource "azurerm_role_definition" "read_only" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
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
    actions = ["Microsoft.App/containerApps/read", "Microsoft.App/jobs/read"]
  }
}

resource "azurerm_role_definition" "no_job_write" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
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
    ]
  }
}

resource "azurerm_role_definition" "lowercase_actions" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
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
      "microsoft.app/containerapps/read",
      "microsoft.app/containerapps/write",
      "microsoft.app/jobs/read",
      "microsoft.app/jobs/write",
    ]
  }
}

# ---------------------------------------------------------------------------
# Failing definitions: the release role's assignable scopes.
# ---------------------------------------------------------------------------

resource "azurerm_role_definition" "no_collector" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app.api[0].id,
    azurerm_container_app.workflows_worker[0].id,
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

resource "azurerm_role_definition" "other_app_for_collector" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app.api[0].id,
    azurerm_container_app.workflows_worker[0].id,
    azurerm_container_app.other[0].id,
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

resource "azurerm_role_definition" "no_migrate" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app.api[0].id,
    azurerm_container_app.workflows_worker[0].id,
    azurerm_container_app.otel_collector[0].id,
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

# The scopes without the orphan-marker check's job, which
# the release updates too (design D9, D19; Q101).
resource "azurerm_role_definition" "no_orphan_marker_check" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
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

resource "azurerm_role_definition" "purge_twice" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
  assignable_scopes = [
    azurerm_container_app.api[0].id,
    azurerm_container_app.workflows_worker[0].id,
    azurerm_container_app.otel_collector[0].id,
    azurerm_container_app_job.this["tayzu-migrate"].id,
    azurerm_container_app_job.this["tayzu-backfill-user-blueprint"].id,
    azurerm_container_app_job.this["tayzu-reconcile-users"].id,
    azurerm_container_app_job.this["tayzu-cancel-org-deletion"].id,
    azurerm_container_app_job.this["tayzu-purge"].id,
    azurerm_container_app_job.this["tayzu-purge"].id,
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

resource "azurerm_role_definition" "resource_group_too" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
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
    local.resource_group_id,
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

resource "azurerm_role_definition" "resource_group_scope" {
  name              = "Tayzu Release"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = [
      "Microsoft.App/containerApps/read",
      "Microsoft.App/containerApps/write",
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/write",
    ]
  }
}

resource "azurerm_role_definition" "built_ids" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
  assignable_scopes = [
    "${local.resource_group_id}/providers/Microsoft.App/containerApps/tayzu-api",
    "${local.resource_group_id}/providers/Microsoft.App/containerApps/tayzu-otel-collector",
    "${local.resource_group_id}/providers/Microsoft.App/containerApps/tayzu-workflows-worker",
    "${local.resource_group_id}/providers/Microsoft.App/jobs/tayzu-migrate",
    "${local.resource_group_id}/providers/Microsoft.App/jobs/tayzu-backfill-user-blueprint",
    "${local.resource_group_id}/providers/Microsoft.App/jobs/tayzu-reconcile-users",
    "${local.resource_group_id}/providers/Microsoft.App/jobs/tayzu-cancel-org-deletion",
    "${local.resource_group_id}/providers/Microsoft.App/jobs/tayzu-purge",
    "${local.resource_group_id}/providers/Microsoft.App/jobs/tayzu-purge-warning",
    "${local.resource_group_id}/providers/Microsoft.App/jobs/tayzu-rate-limit-prune",
    "${local.resource_group_id}/providers/Microsoft.App/jobs/tayzu-orphan-marker-check",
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

resource "azurerm_role_definition" "for_expression_scopes" {
  name  = "Tayzu Release"
  scope = local.resource_group_id
  assignable_scopes = concat(
    [azurerm_container_app.api[0].id, azurerm_container_app.otel_collector[0].id, azurerm_container_app.workflows_worker[0].id],
    [for job in local.jobs : azurerm_container_app_job.this[job].id],
  )

  permissions {
    actions = [
      "Microsoft.App/containerApps/read",
      "Microsoft.App/containerApps/write",
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/write",
    ]
  }
}

# ---------------------------------------------------------------------------
# Failing definitions: another role that writes an app or a job.
# ---------------------------------------------------------------------------

resource "azurerm_role_definition" "other_app_writer" {
  name              = "Tayzu App Operator"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.App/containerApps/write"]
  }
}

resource "azurerm_role_definition" "other_job_writer" {
  name              = "Tayzu App Operator"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.App/jobs/write"]
  }
}

resource "azurerm_role_definition" "other_writer_lowercase" {
  name              = "Tayzu App Operator"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["microsoft.app/containerapps/write"]
  }
}

resource "azurerm_role_definition" "other_app_wildcard" {
  name              = "Tayzu App Operator"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.App/*"]
  }
}

resource "azurerm_role_definition" "other_apps_wildcard" {
  name              = "Tayzu App Operator"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.App/containerApps/*"]
  }
}

resource "azurerm_role_definition" "other_jobs_wildcard" {
  name              = "Tayzu App Operator"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.App/jobs/*"]
  }
}

resource "azurerm_role_definition" "other_write_wildcard" {
  name              = "Tayzu App Operator"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["Microsoft.App/*/write"]
  }
}

resource "azurerm_role_definition" "other_star" {
  name              = "Tayzu App Operator"
  scope             = local.resource_group_id
  assignable_scopes = [local.resource_group_id]

  permissions {
    actions = ["*"]
  }
}

# ---------------------------------------------------------------------------
# Failing definitions: the migration starter role (Q91).
# ---------------------------------------------------------------------------

resource "azurerm_role_definition" "migration_no_executions_read" {
  name              = "Tayzu Migration Starter"
  scope             = local.resource_group_id
  assignable_scopes = [azurerm_container_app_job.this["tayzu-migrate"].id]

  permissions {
    actions = ["Microsoft.App/jobs/read", "Microsoft.App/jobs/start/action"]
  }
}

resource "azurerm_role_definition" "migration_job_write" {
  name              = "Tayzu Migration Starter"
  scope             = local.resource_group_id
  assignable_scopes = [azurerm_container_app_job.this["tayzu-migrate"].id]

  permissions {
    actions = [
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/start/action",
      "Microsoft.App/jobs/executions/read",
      "Microsoft.App/jobs/write",
    ]
  }
}

resource "azurerm_role_definition" "migration_wildcard" {
  name              = "Tayzu Migration Starter"
  scope             = local.resource_group_id
  assignable_scopes = [azurerm_container_app_job.this["tayzu-migrate"].id]

  permissions {
    actions = ["Microsoft.App/jobs/*"]
  }
}

resource "azurerm_role_definition" "migration_data_action" {
  name              = "Tayzu Migration Starter"
  scope             = local.resource_group_id
  assignable_scopes = [azurerm_container_app_job.this["tayzu-migrate"].id]

  permissions {
    actions = [
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/start/action",
      "Microsoft.App/jobs/executions/read",
    ]
    data_actions = ["Microsoft.App/containerApps/exec/action"]
  }
}

resource "azurerm_role_definition" "migration_lowercase" {
  name              = "Tayzu Migration Starter"
  scope             = local.resource_group_id
  assignable_scopes = [azurerm_container_app_job.this["tayzu-migrate"].id]

  permissions {
    actions = [
      "microsoft.app/jobs/read",
      "microsoft.app/jobs/start/action",
      "microsoft.app/jobs/executions/read",
    ]
  }
}

resource "azurerm_role_definition" "migration_other_job" {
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

resource "azurerm_role_definition" "migration_two_jobs" {
  name              = "Tayzu Migration Starter"
  scope             = local.resource_group_id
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

resource "azurerm_role_definition" "migration_api_app" {
  name              = "Tayzu Migration Starter"
  scope             = local.resource_group_id
  assignable_scopes = [azurerm_container_app.api[0].id]

  permissions {
    actions = [
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/start/action",
      "Microsoft.App/jobs/executions/read",
    ]
  }
}

resource "azurerm_role_definition" "migration_resource_group" {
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

resource "azurerm_role_definition" "migration_built_id" {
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

# ---- The integrations worker (004 task 9.3) ----

variable "github_app_on" {
  type    = bool
  default = true
}

variable "github_app_off" {
  type    = bool
  default = false
}

resource "azurerm_container_app" "integrations_worker" {
  count = 1

  name                         = "tayzu-integrations-worker"
  container_app_environment_id = "environment"
  resource_group_name          = "rg"
  revision_mode                = "Single"
}

# Passes: the eleven scopes and the integrations worker, the switch on.
resource "azurerm_role_definition" "release_with_worker" {
  name              = "Tayzu Release"
  scope             = azurerm_container_app.api[0].id
  assignable_scopes = var.github_app_on ? [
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
    azurerm_container_app.integrations_worker[0].id,
  ] : [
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

# Passes: the same list with the switch off, without the integrations worker.
resource "azurerm_role_definition" "release_without_worker" {
  name              = "Tayzu Release"
  scope             = azurerm_container_app.api[0].id
  assignable_scopes = var.github_app_off ? [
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
    azurerm_container_app.integrations_worker[0].id,
  ] : [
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

# Fails: a twelfth app that is not the integrations worker.
resource "azurerm_role_definition" "release_other_twelfth" {
  name              = "Tayzu Release"
  scope             = azurerm_container_app.api[0].id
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
    azurerm_container_app.other[0].id,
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

# Fails: the worker instead of the collector.
resource "azurerm_role_definition" "release_worker_for_collector" {
  name              = "Tayzu Release"
  scope             = azurerm_container_app.api[0].id
  assignable_scopes = [
    azurerm_container_app.api[0].id,
    azurerm_container_app.workflows_worker[0].id,
    azurerm_container_app.integrations_worker[0].id,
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

# ---- The workflows worker (006 task 10.4), in every release role above ----

# Fails: the scopes without the workflows worker.
resource "azurerm_role_definition" "no_workflows_worker" {
  name  = "Tayzu Release"
  scope = azurerm_container_app.api[0].id
  assignable_scopes = [
    azurerm_container_app.api[0].id,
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

# Fails: the integrations worker instead of the workflows worker.
resource "azurerm_role_definition" "release_worker_for_workflows_worker" {
  name  = "Tayzu Release"
  scope = azurerm_container_app.api[0].id
  assignable_scopes = [
    azurerm_container_app.api[0].id,
    azurerm_container_app.otel_collector[0].id,
    azurerm_container_app.integrations_worker[0].id,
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
