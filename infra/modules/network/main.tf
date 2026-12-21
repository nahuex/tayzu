# The `network` module of design D1 (046): the environment's VNET, its four
# subnets and the NSGs of the database and private-endpoint subnets (design
# D4, D17; N11).
#
# The address plan is Q70's, the same in both environments, written as
# literals so that the static checks see them (design D2; policies
# TAYZU_NET_002 and TAYZU_NET_007):
#   VNET                              10.20.0.0/16
#   Container Apps infrastructure     10.20.0.0/23
#   database                          10.20.2.0/24
#   private endpoints                 10.20.3.0/24
#   Cloud Shell container (operator)  10.20.4.0/24
# The subnets are inline blocks of the VNET and the NSG rules inline blocks of
# each NSG (Q70).

resource "azurerm_virtual_network" "this" {
  name                = "tayzu-vnet"
  location            = var.location
  resource_group_name = var.resource_group_name
  address_space       = ["10.20.0.0/16"]

  # The infrastructure subnet of the workload-profiles environment (design D3).
  subnet {
    name             = "container-apps"
    address_prefixes = ["10.20.0.0/23"]
    delegation {
      name = "container-apps"
      service_delegation {
        name    = "Microsoft.App/environments"
        actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
      }
    }
  }

  # The PostgreSQL Flexible Server's private access (design D4, task 5.1).
  subnet {
    name             = "database"
    address_prefixes = ["10.20.2.0/24"]
    security_group   = azurerm_network_security_group.database.id
    delegation {
      name = "database"
      service_delegation {
        name    = "Microsoft.DBforPostgreSQL/flexibleServers"
        actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
      }
    }
  }

  # The private endpoints of the vault and of Cloud Shell's relay (tasks 5.3
  # and 5.6). Without network policies its NSG would not apply to
  # private-endpoint traffic.
  subnet {
    name                              = "private-endpoints"
    address_prefixes                  = ["10.20.3.0/24"]
    private_endpoint_network_policies = "Enabled"
    security_group                    = azurerm_network_security_group.private_endpoints.id
  }

  # Cloud Shell's container subnet, the operator path (design D17, task 5.6).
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

# The database subnet admits 5432 only from the Container Apps subnet, the
# operator path and its own subnet, for the primary-standby traffic of
# same-zone HA (design D4, D17; Q70). The final deny overrides Azure's default
# AllowVnetInBound and AllowAzureLoadBalancerInBound rules. Its name contains
# "database", which is how TAYZU_NET_007 recognizes it.
resource "azurerm_network_security_group" "database" {
  name                = "tayzu-database-nsg"
  location            = var.location
  resource_group_name = var.resource_group_name

  security_rule {
    name                       = "allow-postgres-from-container-apps"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "5432"
    source_address_prefix      = "10.20.0.0/23"
    destination_address_prefix = "10.20.2.0/24"
  }

  security_rule {
    name                       = "allow-postgres-from-cloud-shell"
    priority                   = 110
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "5432"
    source_address_prefix      = "10.20.4.0/24"
    destination_address_prefix = "10.20.2.0/24"
  }

  security_rule {
    name                       = "allow-postgres-within-database-subnet"
    priority                   = 120
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "5432"
    source_address_prefix      = "10.20.2.0/24"
    destination_address_prefix = "10.20.2.0/24"
  }

  security_rule {
    name                       = "deny-all-inbound"
    priority                   = 4096
    direction                  = "Inbound"
    access                     = "Deny"
    protocol                   = "*"
    source_port_range          = "*"
    destination_port_range     = "*"
    source_address_prefix      = "*"
    destination_address_prefix = "*"
  }
}

# The private-endpoint subnet admits 443 only from the Container Apps subnet
# and the operator path (design D4, D17), then denies the rest.
resource "azurerm_network_security_group" "private_endpoints" {
  name                = "tayzu-private-endpoints-nsg"
  location            = var.location
  resource_group_name = var.resource_group_name

  security_rule {
    name                       = "allow-https-from-container-apps"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefix      = "10.20.0.0/23"
    destination_address_prefix = "10.20.3.0/24"
  }

  security_rule {
    name                       = "allow-https-from-cloud-shell"
    priority                   = 110
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefix      = "10.20.4.0/24"
    destination_address_prefix = "10.20.3.0/24"
  }

  security_rule {
    name                       = "deny-all-inbound"
    priority                   = 4096
    direction                  = "Inbound"
    access                     = "Deny"
    protocol                   = "*"
    source_port_range          = "*"
    destination_port_range     = "*"
    source_address_prefix      = "*"
    destination_address_prefix = "*"
  }
}
