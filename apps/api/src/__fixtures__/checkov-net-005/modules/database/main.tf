# A `database` module for the TAYZU_NET_005 self-test, in the layout infra/
# must follow: the server's private DNS zone and the zone's link to the VNET
# in the server's module, the VNET from an input the root feeds with the
# network module's output, and the server depending on the link (Azure
# refuses a server whose zone is not linked yet). Never applied, never part
# of infra/.

variable "location" {
  type = string
}

variable "server_name" {
  type = string
}

variable "delegated_subnet_id" {
  type = string
}

variable "virtual_network_id" {
  type = string
}

# The server's zone, its name interpolated as infra/modules/database does:
# passes.
resource "azurerm_private_dns_zone" "database" {
  name                = "${var.server_name}.private.postgres.database.azure.com"
  resource_group_name = "rg"
}

# Linked to the network module's VNET: passes.
resource "azurerm_private_dns_zone_virtual_network_link" "database" {
  name                = "database"
  resource_group_name = "rg"
  private_dns_zone_id = azurerm_private_dns_zone.database.id
  virtual_network_id  = var.virtual_network_id
}

resource "azurerm_postgresql_flexible_server" "this" {
  name                          = var.server_name
  location                      = var.location
  resource_group_name           = "rg"
  version                       = "18"
  sku_name                      = "GP_Standard_D2ds_v5"
  delegated_subnet_id           = var.delegated_subnet_id
  private_dns_zone_id           = azurerm_private_dns_zone.database.id
  public_network_access_enabled = false

  depends_on = [azurerm_private_dns_zone_virtual_network_link.database]
}
