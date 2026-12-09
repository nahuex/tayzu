# A `vault` module for the TAYZU_NET_001 self-test: the vault's public network
# access comes from an input the root feeds with a plain variable that the
# fixture's variables file sets to false. Never applied, never part of infra/.

variable "location" {
  type = string
}

variable "public_access_enabled" {
  type = bool
}

# Public network access off through the module input: passes.
resource "azurerm_key_vault" "this" {
  name                          = "tayzu-module-kv"
  location                      = var.location
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  public_network_access_enabled = var.public_access_enabled
}
