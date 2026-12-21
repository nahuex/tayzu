# A `vault` module for the TAYZU_KV_001 self-test, as infra/modules/vault
# declares the environment's vault. Never applied, never part of infra/.

variable "location" {
  type = string
}

# RBAC, purge protection, 90 days, in a module: passes.
resource "azurerm_key_vault" "this" {
  name                          = "tayzu-module-kv"
  location                      = var.location
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  purge_protection_enabled      = true
  soft_delete_retention_days    = 90
  public_network_access_enabled = false
}
