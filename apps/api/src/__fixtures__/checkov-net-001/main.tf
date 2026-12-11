# The self-test root of policy TAYZU_NET_001 (046 task 5.3, design D4; Q8):
# the PostgreSQL server and the key vault have public network access
# disabled, declared explicitly. Read by apps/api/src/infra-network.test.ts
# only; never applied, never part of infra/.

variable "region" {
  type = string
}

# A plain variable that the fixture's variables file sets to false (D2:
# "invariant-bearing arguments are literals or plain variables").
variable "public_access_enabled" {
  type = bool
}

module "vault" {
  source                = "./modules/vault"
  location              = var.region
  public_access_enabled = var.public_access_enabled
}

# Public network access off: passes.
resource "azurerm_postgresql_flexible_server" "private" {
  name                          = "private"
  location                      = var.region
  resource_group_name           = "rg"
  version                       = "18"
  sku_name                      = "GP_Standard_D2ds_v5"
  public_network_access_enabled = false
}

# Public network access on: fails.
resource "azurerm_postgresql_flexible_server" "public" {
  name                          = "public"
  location                      = var.region
  resource_group_name           = "rg"
  version                       = "18"
  sku_name                      = "GP_Standard_D2ds_v5"
  public_network_access_enabled = true
}

# Public network access left to the provider's default: fails.
resource "azurerm_postgresql_flexible_server" "public_unset" {
  name                = "public-unset"
  location            = var.region
  resource_group_name = "rg"
  version             = "18"
  sku_name            = "GP_Standard_D2ds_v5"
}

# Public network access off: passes.
resource "azurerm_key_vault" "private" {
  name                          = "tayzu-private-kv"
  location                      = var.region
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  public_network_access_enabled = false
}

# Public network access on: fails.
resource "azurerm_key_vault" "public" {
  name                          = "tayzu-public-kv"
  location                      = var.region
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  public_network_access_enabled = true
}

# Public network access left to Azure's default (on): fails.
resource "azurerm_key_vault" "public_unset" {
  name                       = "tayzu-unset-kv"
  location                   = var.region
  resource_group_name        = "rg"
  tenant_id                  = "tenant"
  sku_name                   = "standard"
  rbac_authorization_enabled = true
}

# Public network access left on behind network ACLs that deny by default: the
# endpoint is still public (D4, Q8: "a public vault [...] rejected"): fails.
resource "azurerm_key_vault" "public_with_acls" {
  name                          = "tayzu-acls-kv"
  location                      = var.region
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  public_network_access_enabled = true

  network_acls {
    default_action = "Deny"
    bypass         = "None"
  }
}
