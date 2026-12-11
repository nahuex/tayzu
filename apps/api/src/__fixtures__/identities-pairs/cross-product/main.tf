# A pair-reading fixture of apps/api/src/infra-identities.test.ts (046 task
# 7.1, design D5): every workload reads every secret any workload declares, so
# a workload can read another workload's secret. The reading must find more
# pairs than the manifest declares. Never applied, never scanned by Checkov.

variable "workload_secrets_ready" {
  type = bool
}

variable "key_vault_id" {
  type = string
}

locals {
  manifest  = jsondecode(file("${path.module}/../../checkov-id-002/workloads.json"))
  entries   = merge(local.manifest.jobs, local.manifest.apps)
  workloads = toset([for name, entry in local.entries : entry.identity])
  secrets   = toset(flatten([for name, entry in local.entries : [for secret in entry.secrets : secret.keyVaultSecret]]))

  secret_reads = merge([
    for workload in local.workloads : {
      for secret in local.secrets : "${workload}/${secret}" => {
        workload = workload
        secret   = secret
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
