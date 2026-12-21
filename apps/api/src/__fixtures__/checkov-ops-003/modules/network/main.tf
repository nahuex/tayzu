# A cut-down `network` module for the TAYZU_OPS_00* self-tests: the VNET with
# the inline private-endpoint and Cloud Shell subnets of Q70, their ids read
# by name into `local.subnet_ids` and exported with the VNET's id, as
# infra/modules/network does. Never applied, never part of infra/.

resource "azurerm_virtual_network" "this" {
  name                = "tayzu-vnet"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name                              = "private-endpoints"
    address_prefixes                  = ["10.20.3.0/24"]
    private_endpoint_network_policies = "Enabled"
  }

  subnet {
    name             = "cloud-shell"
    address_prefixes = ["10.20.4.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name    = "Microsoft.ContainerInstance/containerGroups"
        actions = ["Microsoft.Network/virtualNetworks/subnets/action"]
      }
    }
  }
}

locals {
  subnet_ids = { for subnet in azurerm_virtual_network.this.subnet : subnet.name => subnet.id }
}

output "virtual_network_id" {
  value = azurerm_virtual_network.this.id
}

output "private_endpoints_subnet_id" {
  value = local.subnet_ids["private-endpoints"]
}

output "cloud_shell_subnet_id" {
  value = local.subnet_ids["cloud-shell"]
}
