# The self-test root of policy TAYZU_SUB_001 (046 task 8.9, design D16; Q35):
# the Defender for Cloud plans for Key Vault, open-source relational
# databases, Resource Manager and storage are on (tier Standard). Read by
# apps/api/src/infra-subscription.test.ts only; never applied, never part of
# infra/.
#
# The module "subscription" holds the shape the real root takes: the four
# plans counted on the gate variable. The plans below grade one property
# each. Two resources for the same plan would contend in one subscription; the
# fixture is never applied, and each resource is graded on its own.

variable "defender_plans_enabled" {
  type = bool
}

module "subscription" {
  source                 = "./modules/subscription"
  defender_plans_enabled = var.defender_plans_enabled
}

# ---- Passing ----

# A sub-plan is left open (design D16 names none).
resource "azurerm_security_center_subscription_pricing" "key_vaults_with_subplan" {
  tier          = "Standard"
  resource_type = "KeyVaults"
  subplan       = "PerKeyVault"
}

resource "azurerm_security_center_subscription_pricing" "storage_with_subplan" {
  tier          = "Standard"
  resource_type = "StorageAccounts"
  subplan       = "DefenderForStorageV2"
}

# A plan D16 does not name, on the free tier: out of scope.
resource "azurerm_security_center_subscription_pricing" "virtual_machines_free" {
  tier          = "Free"
  resource_type = "VirtualMachines"
}

# ---- Failing: one of the four plans, off ----

resource "azurerm_security_center_subscription_pricing" "key_vaults_free" {
  tier          = "Free"
  resource_type = "KeyVaults"
}

resource "azurerm_security_center_subscription_pricing" "open_source_databases_free" {
  tier          = "Free"
  resource_type = "OpenSourceRelationalDatabases"
}

resource "azurerm_security_center_subscription_pricing" "resource_manager_free" {
  tier          = "Free"
  resource_type = "Arm"
}

resource "azurerm_security_center_subscription_pricing" "storage_free" {
  tier          = "Free"
  resource_type = "StorageAccounts"
}
