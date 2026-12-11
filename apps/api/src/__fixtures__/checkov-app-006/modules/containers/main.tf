# A `containers` module for the TAYZU_APP_006 self-test, as
# infra/modules/containers declares the apps and the jobs: each counted on
# the gate the root passes in. Never applied, never part of infra/.

variable "workload_secrets_ready" {
  type = bool
}

locals {
  jobs = jsondecode(file("${path.module}/../../workloads.json")).jobs
}

resource "azurerm_container_app" "api" {
  count = var.workload_secrets_ready ? 1 : 0

  name                         = "tayzu-api"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"
}

resource "azurerm_container_app_job" "this" {
  for_each = var.workload_secrets_ready ? local.jobs : {}

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800
}
