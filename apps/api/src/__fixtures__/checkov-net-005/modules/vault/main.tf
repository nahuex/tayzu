# A `vault` module for the TAYZU_NET_005 self-test, in the layout infra/ must
# follow because Checkov makes no connection across modules: the vault, its
# private endpoint, the `privatelink.vaultcore.azure.net` zone and the zone's
# link to the VNET in one module, the subnet and the VNET from inputs the root
# feeds with the network module's outputs. Never applied, never part of
# infra/.

variable "location" {
  type = string
}

variable "private_endpoint_subnet_id" {
  type = string
}

variable "virtual_network_id" {
  type = string
}

resource "azurerm_key_vault" "this" {
  name                          = "tayzu-module-kv"
  location                      = var.location
  resource_group_name           = "rg"
  tenant_id                     = "tenant"
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  public_network_access_enabled = false
}

# The vault's zone, linked to the VNET through the module input: passes.
resource "azurerm_private_dns_zone" "vault" {
  name                = "privatelink.vaultcore.azure.net"
  resource_group_name = "rg"
}

# Linked to the network module's VNET: passes.
resource "azurerm_private_dns_zone_virtual_network_link" "vault" {
  name                 = "vault"
  resource_group_name  = "rg"
  private_dns_zone_id  = azurerm_private_dns_zone.vault.id
  virtual_network_id   = var.virtual_network_id
  registration_enabled = false
}

# The vault's private endpoint in the private-endpoint subnet, the `vault`
# subresource, its A record in the module's zone: passes.
resource "azurerm_private_endpoint" "this" {
  name                = "tayzu-kv-pe"
  location            = var.location
  resource_group_name = "rg"
  subnet_id           = var.private_endpoint_subnet_id

  private_service_connection {
    name                           = "vault"
    private_connection_resource_id = azurerm_key_vault.this.id
    subresource_names              = ["vault"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "vault"
    private_dns_zone_ids = [azurerm_private_dns_zone.vault.id]
  }
}
