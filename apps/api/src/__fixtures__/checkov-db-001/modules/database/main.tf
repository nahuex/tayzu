# A `database` module for the TAYZU_DB_001 self-test: the server takes its
# SKU from an input the root feeds with its variable (D4), and its subnet and
# its private DNS zone from inputs the root feeds with the network module's
# outputs, as infra/ does. Never applied, never part of infra/.

variable "location" {
  type = string
}

variable "sku_name" {
  type = string
}

variable "delegated_subnet_id" {
  type = string
}

variable "private_dns_zone_id" {
  type = string
}

# Major 18, a General Purpose SKU from the root variable, the delegated
# database subnet, a zone of another module, no public access: passes.
resource "azurerm_postgresql_flexible_server" "this" {
  name                          = "tayzu-db-module"
  location                      = var.location
  resource_group_name           = "rg"
  version                       = "18"
  sku_name                      = var.sku_name
  delegated_subnet_id           = var.delegated_subnet_id
  private_dns_zone_id           = var.private_dns_zone_id
  public_network_access_enabled = false
}
