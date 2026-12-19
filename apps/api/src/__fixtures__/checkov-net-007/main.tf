# The self-test root of policy TAYZU_NET_007 (046 task 4.4, design D4, D17;
# N11, Q70): the database and private-endpoint subnets have NSGs; every NSG
# admits inbound traffic only from 10.20.0.0/23 (the Container Apps
# infrastructure subnet) and 10.20.4.0/24 (Cloud Shell's container subnet),
# the database NSG (its name contains "database") also from its own subnet
# 10.20.2.0/24, and each denies the rest explicitly. Read by
# apps/api/src/infra-network.test.ts only; never applied, never part of infra/.

# Both subnets have an NSG: passes.
resource "azurerm_virtual_network" "with_nsgs" {
  name                = "vnet-with-nsgs"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "snet-database"
    address_prefixes = ["10.20.2.0/24"]
    security_group   = azurerm_network_security_group.database.id
    delegation {
      name = "database"
      service_delegation {
        name = "Microsoft.DBforPostgreSQL/flexibleServers"
      }
    }
  }

  subnet {
    name                              = "snet-private-endpoints"
    address_prefixes                  = ["10.20.3.0/24"]
    private_endpoint_network_policies = "Enabled"
    security_group                    = azurerm_network_security_group.private_endpoints.id
  }
}

# The database subnet has no NSG (Azure's AllowVnetInBound admits the whole
# VNET): fails.
resource "azurerm_virtual_network" "database_without_nsg" {
  name                = "vnet-database-without-nsg"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "snet-database"
    address_prefixes = ["10.20.2.0/24"]
    delegation {
      name = "database"
      service_delegation {
        name = "Microsoft.DBforPostgreSQL/flexibleServers"
      }
    }
  }

  subnet {
    name                              = "snet-private-endpoints"
    address_prefixes                  = ["10.20.3.0/24"]
    private_endpoint_network_policies = "Enabled"
    security_group                    = azurerm_network_security_group.private_endpoints.id
  }
}

# The private-endpoint subnet has no NSG: fails.
resource "azurerm_virtual_network" "private_endpoints_without_nsg" {
  name                = "vnet-private-endpoints-without-nsg"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "snet-database"
    address_prefixes = ["10.20.2.0/24"]
    security_group   = azurerm_network_security_group.database.id
    delegation {
      name = "database"
      service_delegation {
        name = "Microsoft.DBforPostgreSQL/flexibleServers"
      }
    }
  }

  subnet {
    name                              = "snet-private-endpoints"
    address_prefixes                  = ["10.20.3.0/24"]
    private_endpoint_network_policies = "Enabled"
  }
}

# 5432 from the two subnets, one rule each, then deny the rest: passes.
resource "azurerm_network_security_group" "database" {
  name                = "nsg-database"
  location            = "northeurope"
  resource_group_name = "rg"

  security_rule {
    name                       = "allow-postgres-container-apps"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "5432"
    source_address_prefix      = "10.20.0.0/23"
    destination_address_prefix = "*"
  }

  security_rule {
    name                       = "allow-postgres-cloud-shell"
    priority                   = 110
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "5432"
    source_address_prefix      = "10.20.4.0/24"
    destination_address_prefix = "*"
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

  # Outbound rules are outside the policy.
  security_rule {
    name                       = "allow-outbound"
    priority                   = 100
    direction                  = "Outbound"
    access                     = "Allow"
    protocol                   = "*"
    source_port_range          = "*"
    destination_port_range     = "*"
    source_address_prefix      = "*"
    destination_address_prefix = "*"
  }
}

# 443 from the two subnets in one rule with a prefix list, then deny the
# rest: passes.
resource "azurerm_network_security_group" "private_endpoints" {
  name                = "nsg-private-endpoints"
  location            = "northeurope"
  resource_group_name = "rg"

  security_rule {
    name                       = "allow-https"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefixes    = ["10.20.0.0/23", "10.20.4.0/24"]
    destination_address_prefix = "*"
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

# 5432 from any source: fails.
resource "azurerm_network_security_group" "postgres_from_any" {
  name                = "nsg-database-postgres-from-any"
  location            = "northeurope"
  resource_group_name = "rg"

  security_rule {
    name                       = "allow-postgres"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "5432"
    source_address_prefix      = "*"
    destination_address_prefix = "*"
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

# 5432 from the internet: fails.
resource "azurerm_network_security_group" "postgres_from_internet" {
  name                = "nsg-database-postgres-from-internet"
  location            = "northeurope"
  resource_group_name = "rg"

  security_rule {
    name                       = "allow-postgres"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "5432"
    source_address_prefix      = "Internet"
    destination_address_prefix = "*"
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

# 5432 from the whole VNET (the VirtualNetwork service tag): fails.
resource "azurerm_network_security_group" "postgres_from_virtual_network" {
  name                = "nsg-database-postgres-from-virtual-network"
  location            = "northeurope"
  resource_group_name = "rg"

  security_rule {
    name                       = "allow-postgres"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "5432"
    source_address_prefix      = "VirtualNetwork"
    destination_address_prefix = "*"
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

# 443 from a prefix list that holds a third range: fails.
resource "azurerm_network_security_group" "https_from_extra_range" {
  name                = "nsg-https-from-extra-range"
  location            = "northeurope"
  resource_group_name = "rg"

  security_rule {
    name                       = "allow-https"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefixes    = ["10.20.0.0/23", "10.20.4.0/24", "0.0.0.0/0"]
    destination_address_prefix = "*"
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

# 443 from an application security group: fails.
resource "azurerm_network_security_group" "https_from_application_security_group" {
  name                = "nsg-https-from-asg"
  location            = "northeurope"
  resource_group_name = "rg"

  security_rule {
    name                                  = "allow-https"
    priority                              = 100
    direction                             = "Inbound"
    access                                = "Allow"
    protocol                              = "Tcp"
    source_port_range                     = "*"
    destination_port_range                = "443"
    source_application_security_group_ids = ["/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/applicationSecurityGroups/asg"]
    destination_address_prefix            = "*"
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

# The two subnets only, but no explicit deny (Azure's AllowVnetInBound still
# admits the whole VNET): fails.
resource "azurerm_network_security_group" "no_deny_all" {
  name                = "nsg-database-no-deny-all"
  location            = "northeurope"
  resource_group_name = "rg"

  security_rule {
    name                       = "allow-postgres-container-apps"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "5432"
    source_address_prefix      = "10.20.0.0/23"
    destination_address_prefix = "*"
  }

  security_rule {
    name                       = "allow-postgres-cloud-shell"
    priority                   = 110
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "5432"
    source_address_prefix      = "10.20.4.0/24"
    destination_address_prefix = "*"
  }
}

# The database NSG also admitting its own subnet, 10.20.2.0/24, for the
# primary-standby traffic of same-zone HA (Q70), as a prefix list: passes.
resource "azurerm_network_security_group" "database_high_availability" {
  name                = "nsg-database-high-availability"
  location            = "northeurope"
  resource_group_name = "rg"

  security_rule {
    name                       = "allow-postgres"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "5432"
    source_address_prefixes    = ["10.20.0.0/23", "10.20.4.0/24"]
    destination_address_prefix = "*"
  }

  security_rule {
    name                       = "allow-high-availability"
    priority                   = 110
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "*"
    source_port_range          = "*"
    destination_port_range     = "*"
    source_address_prefix      = "10.20.2.0/24"
    destination_address_prefix = "*"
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

# The database NSG admitting the private-endpoint subnet, 10.20.3.0/24, in its
# prefix list: fails.
resource "azurerm_network_security_group" "database_from_private_endpoints" {
  name                = "nsg-database-from-private-endpoints"
  location            = "northeurope"
  resource_group_name = "rg"

  security_rule {
    name                       = "allow-postgres"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "5432"
    source_address_prefixes    = ["10.20.0.0/23", "10.20.4.0/24", "10.20.2.0/24", "10.20.3.0/24"]
    destination_address_prefix = "*"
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

# The private-endpoint NSG admitting the database subnet, 10.20.2.0/24, which
# only the database NSG may admit (Q70): fails.
resource "azurerm_network_security_group" "private_endpoints_from_database_subnet" {
  name                = "nsg-private-endpoints-from-ha-subnet"
  location            = "northeurope"
  resource_group_name = "rg"

  security_rule {
    name                       = "allow-https"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefix      = "10.20.2.0/24"
    destination_address_prefix = "*"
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

# The same in a prefix list beside the two subnets: fails.
resource "azurerm_network_security_group" "private_endpoints_from_database_subnet_list" {
  name                = "nsg-private-endpoints-from-ha-subnet-list"
  location            = "northeurope"
  resource_group_name = "rg"

  security_rule {
    name                       = "allow-https"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefixes    = ["10.20.0.0/23", "10.20.4.0/24", "10.20.2.0/24"]
    destination_address_prefix = "*"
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
