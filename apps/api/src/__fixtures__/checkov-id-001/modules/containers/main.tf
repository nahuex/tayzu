# The compliant module of the TAYZU_ID_001 self-test (046 task 7.1, design
# D5, D6): an app and the manifest's jobs, each under the one identity its
# entry names, read from a map passed in by the root, as
# infra/modules/containers does. Read by apps/api/src/infra-identities.test.ts
# only; never applied.

variable "workload_secrets_ready" {
  type = bool
}

variable "workload_identities" {
  type = map(object({ id = string, client_id = string }))
}

locals {
  jobs      = { "tayzu-first-job" = { identity = "first" } }
  job_names = { for name, job in local.jobs : name => name }
}

resource "azurerm_container_app" "api" {
  count = var.workload_secrets_ready ? 1 : 0

  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.workload_identities["api"].id]
  }
}

resource "azurerm_container_app_job" "this" {
  for_each = var.workload_secrets_ready ? local.job_names : {}

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800

  identity {
    type         = "UserAssigned"
    identity_ids = [var.workload_identities[local.jobs[each.key].identity].id]
  }
}
