# A pair-reading fixture of apps/api/src/infra-identities.test.ts (046 task
# 7.1, design D5): the reads cover the manifest's jobs and leave out its apps,
# so an app cannot read the secrets it declares. The reading must find fewer
# pairs than the manifest declares. Never applied, never scanned by Checkov.

variable "workload_secrets_ready" {
  type = bool
}

variable "key_vault_id" {
  type = string
}

locals {
  manifest = jsondecode(file("${path.module}/../../checkov-id-002/workloads.json"))

  secret_reads = {
    for pair in flatten([
      for name, job in local.manifest.jobs : [
        for secret in job.secrets : { workload = job.identity, secret = secret.keyVaultSecret }
      ]
    ]) : "${pair.workload}/${pair.secret}" => pair
  }
}

resource "azurerm_user_assigned_identity" "workload" {
  for_each            = toset(["first", "second", "third"])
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
