# A pair-reading fixture of apps/api/src/infra-identities.test.ts (046 task
# 7.1, design D5, N10): the manifest's pairs, each scoped to its secret, but
# created whatever workload_secrets_ready says. The reading must find reads
# with the gate off. Never applied, never scanned by Checkov.

variable "workload_secrets_ready" {
  type = bool
}

variable "key_vault_id" {
  type = string
}

locals {
  manifest = jsondecode(file("${path.module}/../../checkov-id-002/workloads.json"))

  secret_reads = merge([
    for name, entry in merge(local.manifest.jobs, local.manifest.apps) : {
      for secret in entry.secrets : "${entry.identity}/${secret.keyVaultSecret}" => {
        workload = entry.identity
        secret   = secret.keyVaultSecret
      }
    }
  ]...)
}

resource "azurerm_user_assigned_identity" "workload" {
  for_each            = toset(["first", "second", "third"])
  name                = "tayzu-${each.key}-id"
  location            = "northeurope"
  resource_group_name = "rg"
}

resource "azurerm_role_assignment" "secret_read" {
  for_each = local.secret_reads

  scope                = "${var.key_vault_id}/secrets/${each.value.secret}"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.workload[each.value.workload].principal_id
  principal_type       = "ServicePrincipal"
}
