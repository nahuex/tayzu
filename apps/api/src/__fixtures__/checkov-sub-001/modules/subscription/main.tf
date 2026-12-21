# The shape of infra/modules/subscription for the TAYZU_SUB_001 self-test
# (046 task 8.9, design D16; Q35): the four Defender for Cloud plans at
# subscription scope, each counted on the gate variable.

variable "defender_plans_enabled" {
  type = bool
}

resource "azurerm_security_center_subscription_pricing" "key_vaults" {
  count = var.defender_plans_enabled ? 1 : 0

  tier          = "Standard"
  resource_type = "KeyVaults"
}

resource "azurerm_security_center_subscription_pricing" "open_source_databases" {
  count = var.defender_plans_enabled ? 1 : 0

  tier          = "Standard"
  resource_type = "OpenSourceRelationalDatabases"
}

resource "azurerm_security_center_subscription_pricing" "resource_manager" {
  count = var.defender_plans_enabled ? 1 : 0

  tier          = "Standard"
  resource_type = "Arm"
}

resource "azurerm_security_center_subscription_pricing" "storage" {
  count = var.defender_plans_enabled ? 1 : 0

  tier          = "Standard"
  resource_type = "StorageAccounts"
}
