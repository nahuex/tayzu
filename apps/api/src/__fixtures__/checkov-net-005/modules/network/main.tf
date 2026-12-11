# A cut-down `network` module for the TAYZU_NET_005 self-test: the VNET with
# the inline database and private-endpoint subnets of Q70, their ids read by
# name into `local.subnet_ids` and exported with the VNET's id, as
# infra/modules/network does. Never applied, never part of infra/.

variable "location" {
  type = string
}

resource "azurerm_virtual_network" "this" {
  name                = "tayzu-vnet"
  location            = var.location
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "database"
    address_prefixes = ["10.20.2.0/24"]
    delegation {
      name = "database"
      service_delegation {
        name    = "Microsoft.DBforPostgreSQL/flexibleServers"
        actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
      }
    }
  }

  subnet {
    name                              = "private-endpoints"
    address_prefixes                  = ["10.20.3.0/24"]
    private_endpoint_network_policies = "Enabled"
  }
}

locals {
  subnet_ids = { for subnet in azurerm_virtual_network.this.subnet : subnet.name => subnet.id }
}

output "virtual_network_id" {
  value = azurerm_virtual_network.this.id
}

output "database_subnet_id" {
  value = local.subnet_ids["database"]
}

output "private_endpoints_subnet_id" {
  value = local.subnet_ids["private-endpoints"]
}
