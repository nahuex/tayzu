# The identities module of the TAYZU_ID_003 self-test root (046 task 7.2):
# workload identities from a set and their assignments, as
# infra/modules/identities declares them. Never applied, never part of infra/.

variable "workload_secrets_ready" {
  type = bool
}

locals {
  workloads = toset(["api", "otel-collector"])
}

resource "azurerm_user_assigned_identity" "workload" {
  for_each            = local.workloads
  name                = "tayzu-${each.key}-id"
  location            = "northeurope"
  resource_group_name = "rg"
}

# Pass: a narrow role to each workload identity.
resource "azurerm_role_assignment" "acr_pull" {
  for_each             = local.workloads
  scope                = "registry"
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.workload[each.key].principal_id
  principal_type       = "ServicePrincipal"
}

# Fail: Contributor to every workload identity, gated.
resource "azurerm_role_assignment" "workload_contributor" {
  for_each             = var.workload_secrets_ready ? local.workloads : toset([])
  scope                = "/subscriptions/sub/resourceGroups/rg"
  role_definition_name = "Contributor"
  principal_id         = azurerm_user_assigned_identity.workload[each.key].principal_id
  principal_type       = "ServicePrincipal"
}
