# The self-test root of policy TAYZU_KV_001 (046 task 5.3, design D4): the
# key vault has RBAC authorization, purge protection and 90-day soft delete,
# each declared. Read by apps/api/src/infra-vault.test.ts only; never
# applied, never part of infra/.

variable "region" {
  type = string
}

module "vault" {
  source   = "./modules/vault"
  location = var.region
}

# RBAC, purge protection, 90 days: passes.
resource "azurerm_key_vault" "compliant" {
  name                          = "tayzu-compliant-kv"
  location                      = var.region
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  purge_protection_enabled      = true
  soft_delete_retention_days    = 90
  public_network_access_enabled = false
}

# Access policies instead of RBAC: fails.
resource "azurerm_key_vault" "rbac_off" {
  name                          = "tayzu-rbac-off-kv"
  location                      = var.region
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = false
  purge_protection_enabled      = true
  soft_delete_retention_days    = 90
  public_network_access_enabled = false
}

# Only azurerm 4.x's enable_rbac_authorization, which 5.14.0 no longer has:
# fails.
resource "azurerm_key_vault" "legacy_rbac_argument" {
  name                          = "tayzu-legacy-kv"
  location                      = var.region
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  enable_rbac_authorization     = true
  purge_protection_enabled      = true
  soft_delete_retention_days    = 90
  public_network_access_enabled = false
}

# Purge protection off: fails.
resource "azurerm_key_vault" "purge_protection_off" {
  name                          = "tayzu-purgeable-kv"
  location                      = var.region
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  purge_protection_enabled      = false
  soft_delete_retention_days    = 90
  public_network_access_enabled = false
}

# Purge protection left to the provider's default (off): fails.
resource "azurerm_key_vault" "purge_protection_unset" {
  name                          = "tayzu-purge-unset-kv"
  location                      = var.region
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  soft_delete_retention_days    = 90
  public_network_access_enabled = false
}

# Seven days of soft delete: fails.
resource "azurerm_key_vault" "soft_delete_7_days" {
  name                          = "tayzu-7-days-kv"
  location                      = var.region
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  purge_protection_enabled      = true
  soft_delete_retention_days    = 7
  public_network_access_enabled = false
}

# Soft delete left to Azure's default: fails (D4 declares 90 days).
resource "azurerm_key_vault" "soft_delete_unset" {
  name                          = "tayzu-sd-unset-kv"
  location                      = var.region
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  purge_protection_enabled      = true
  public_network_access_enabled = false
}
