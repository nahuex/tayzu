# The self-test root of policy TAYZU_APP_006 (046 task 6.5, design D5, N10):
# every container app, every job and every Key Vault Secrets User assignment
# exists only once `workload_secrets_ready` is true. Read by
# apps/api/src/infra-containers.test.ts only, which scans it twice: with
# fixture.tfvars.json (the gate off, as every environment file has it) and
# with a copy that turns the gate on. Never applied, never part of infra/.

variable "workload_secrets_ready" {
  type    = bool
  default = false
}

variable "other_ready" {
  type    = bool
  default = false
}

module "containers" {
  source = "./modules/containers"

  workload_secrets_ready = var.workload_secrets_ready
}

locals {
  jobs = jsondecode(file("${path.module}/workloads.json")).jobs

  # One read per workload and secret it declares (design D5).
  secret_reads = merge([
    for name, job in local.jobs : {
      for secret in job.secrets : "${job.identity}/${secret.keyVaultSecret}" => {
        identity = job.identity
        secret   = secret.keyVaultSecret
      }
    }
  ]...)

  static_jobs = {
    "tayzu-static" = { identity = "static" }
  }
}

# ---------------------------------------------------------------------------
# Counted on the gate: pass with the gate off, and are created with it on.
# ---------------------------------------------------------------------------

resource "azurerm_container_app" "counted" {
  count = var.workload_secrets_ready ? 1 : 0

  name                         = "tayzu-counted"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"
}

resource "azurerm_container_app_job" "from_manifest" {
  for_each = var.workload_secrets_ready ? local.jobs : {}

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800
}

resource "azurerm_role_assignment" "secret_reads" {
  for_each = var.workload_secrets_ready ? local.secret_reads : {}

  scope                = "https://vault.example.test/secrets/${each.value.secret}"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = each.value.identity
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "secret_read_counted" {
  count = var.workload_secrets_ready ? 1 : 0

  scope                = "https://vault.example.test/secrets/first-database-url"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = "first"
  principal_type       = "ServicePrincipal"
}

# The built-in role by its id (Key Vault Secrets User).
resource "azurerm_role_assignment" "secret_read_by_id" {
  count = var.workload_secrets_ready ? 1 : 0

  scope              = "https://vault.example.test/secrets/second-database-url"
  role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/4633458b-17de-408a-b874-0445c86b69e6"
  principal_id       = "second"
  principal_type     = "ServicePrincipal"
}

# Not a secret-scoped read: the gate does not apply, passes.
resource "azurerm_role_assignment" "acr_pull" {
  scope                = "registry"
  role_definition_name = "AcrPull"
  principal_id         = "first"
  principal_type       = "ServicePrincipal"
}

# ---------------------------------------------------------------------------
# Not gated: fail.
# ---------------------------------------------------------------------------

resource "azurerm_container_app" "ungated" {
  name                         = "tayzu-ungated"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"
}

resource "azurerm_container_app" "always" {
  count = 1

  name                         = "tayzu-always"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"
}

resource "azurerm_container_app_job" "single" {
  name                         = "tayzu-single"
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800
}

resource "azurerm_container_app_job" "static_map" {
  for_each = local.static_jobs

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800
}

resource "azurerm_role_assignment" "secret_read_ungated" {
  scope                = "https://vault.example.test/secrets/first-database-url"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = "first"
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "secret_read_by_id_ungated" {
  scope              = "https://vault.example.test/secrets/second-database-url"
  role_definition_id = "/providers/Microsoft.Authorization/roleDefinitions/4633458b-17de-408a-b874-0445c86b69e6"
  principal_id       = "second"
  principal_type     = "ServicePrincipal"
}

# ---------------------------------------------------------------------------
# The gate in a form Checkov cannot render: never passes, so the test's
# "every resource is reported" rule catches it in infra/.
# ---------------------------------------------------------------------------

resource "azurerm_container_app_job" "filtered" {
  for_each = { for name, job in local.jobs : name => job if var.workload_secrets_ready }

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800
}

# ---------------------------------------------------------------------------
# Look-alikes: off with the gate off, but not counted on the gate. They pass
# the run with the gate off and are caught by the run with the gate on,
# where they still pass.
# ---------------------------------------------------------------------------

resource "azurerm_container_app" "literal_zero" {
  count = 0

  name                         = "tayzu-literal-zero"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"
}

resource "azurerm_container_app" "other_flag" {
  count = var.other_ready ? 1 : 0

  name                         = "tayzu-other-flag"
  container_app_environment_id = "env"
  resource_group_name          = "rg"
  revision_mode                = "Single"
}

resource "azurerm_container_app_job" "empty_literal" {
  for_each = {}

  name                         = each.key
  location                     = "northeurope"
  resource_group_name          = "rg"
  container_app_environment_id = "env"
  replica_timeout_in_seconds   = 1800
}

resource "azurerm_role_assignment" "secret_read_other_flag" {
  count = var.other_ready ? 1 : 0

  scope                = "https://vault.example.test/secrets/first-database-url"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = "first"
  principal_type       = "ServicePrincipal"
}
