# The compliant module of the TAYZU_ID_002 self-test (046 task 7.1, design
# D5): one user-assigned identity per workload and, only once
# workload_secrets_ready is on, one Key Vault Secrets User assignment per
# (workload, secret it declares) pair of the fixture manifest, each scoped to
# that one secret's versionless id. The shape infra/modules/identities takes.
# Read by apps/api/src/infra-identities.test.ts only; never applied.

variable "workload_secrets_ready" {
  type = bool
}

variable "key_vault_id" {
  type = string
}

locals {
  manifest  = jsondecode(file("${path.module}/../../workloads.json"))
  workloads = toset(["first", "second", "third"])

  secret_reads = merge([
    for name, workload in merge(local.manifest.jobs, local.manifest.apps) : {
      for secret in workload.secrets : "${workload.identity}/${secret.keyVaultSecret}" => {
        workload = workload.identity
        secret   = secret.keyVaultSecret
      }
    }
  ]...)
}

resource "azurerm_user_assigned_identity" "workload" {
  for_each            = local.workloads
  name                = "tayzu-${each.key}-id"
  location            = "northeurope"
  resource_group_name = "rg"
}

resource "azurerm_role_assignment" "secret_read" {
  for_each = var.workload_secrets_ready ? local.secret_reads : {}

  scope                = "${var.key_vault_id}/secrets/${each.value.secret}"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.workload[each.value.workload].principal_id
  principal_type       = "ServicePrincipal"
}
