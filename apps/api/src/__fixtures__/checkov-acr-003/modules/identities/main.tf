# The identities module of the TAYZU_ACR_003 self-test root (046 design D5;
# Q39, Q46): the registry, one identity per D5 workload with its AcrPull, and
# the one AcrPush to the release identity, as the real root declares them.
# Read by apps/api/src/infra-registry.test.ts only; never applied, never part
# of infra/.

variable "release_identity_principal_id" {
  type = string
}

locals {
  workloads = toset([
    "api",
    "otel-collector",
    "migrate",
    "backfill",
    "reconcile",
    "reversal",
    "purge",
    "purge-warning",
    "rate-limit-prune",
    "orphan-marker-check",
    "integrations-worker",
    "workflows-worker",
  ])
}

resource "azurerm_container_registry" "this" {
  name                          = "tayzufixtureacr"
  resource_group_name           = "rg"
  location                      = "northeurope"
  sku                           = "Standard"
  admin_enabled                 = false
  anonymous_pull_enabled        = false
  public_network_access_enabled = true
}

resource "azurerm_user_assigned_identity" "workload" {
  for_each            = local.workloads
  name                = "tayzu-${each.key}-id"
  resource_group_name = "rg"
  location            = "northeurope"
}

resource "azurerm_role_assignment" "acr_pull" {
  for_each             = local.workloads
  scope                = azurerm_container_registry.this.id
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.workload[each.key].principal_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "acr_push" {
  scope                = azurerm_container_registry.this.id
  role_definition_name = "AcrPush"
  principal_id         = var.release_identity_principal_id
  principal_type       = "ServicePrincipal"
}
