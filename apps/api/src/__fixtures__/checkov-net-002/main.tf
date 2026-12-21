# The self-test root of policy TAYZU_NET_002 (046 task 4.4, design D4, D17;
# Q70): the VNET 10.20.0.0/16 has the Container Apps infrastructure subnet
# (10.20.0.0/23), the delegated database subnet (10.20.2.0/24), the
# private-endpoint subnet (10.20.3.0/24) and Cloud Shell's container subnet
# (10.20.4.0/24). Read by apps/api/src/infra-network.test.ts only; never
# applied, never part of infra/.

# The four subnets, in block syntax: passes.
resource "azurerm_virtual_network" "complete" {
  name                = "vnet-complete"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "snet-container-apps"
    address_prefixes = ["10.20.0.0/23"]
    delegation {
      name = "container-apps"
      service_delegation {
        name = "Microsoft.App/environments"
      }
    }
  }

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
  }

  subnet {
    name             = "snet-cloud-shell"
    address_prefixes = ["10.20.4.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name = "Microsoft.ContainerInstance/containerGroups"
      }
    }
  }
}

# The four subnets in attribute syntax, the private-endpoint subnet with
# NetworkSecurityGroupEnabled: passes.
resource "azurerm_virtual_network" "complete_attribute_syntax" {
  name                = "vnet-complete-attributes"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet = [
    {
      name             = "snet-container-apps"
      address_prefixes = ["10.20.0.0/23"]
      delegation = [{
        name = "container-apps"
        service_delegation = [{
          name    = "Microsoft.App/environments"
          actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
        }]
      }]
    },
    {
      name             = "snet-database"
      address_prefixes = ["10.20.2.0/24"]
      delegation = [{
        name = "database"
        service_delegation = [{
          name    = "Microsoft.DBforPostgreSQL/flexibleServers"
          actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
        }]
      }]
    },
    {
      name                              = "snet-private-endpoints"
      address_prefixes                  = ["10.20.3.0/24"]
      private_endpoint_network_policies = "NetworkSecurityGroupEnabled"
    },
    {
      name             = "snet-cloud-shell"
      address_prefixes = ["10.20.4.0/24"]
      delegation = [{
        name = "cloud-shell"
        service_delegation = [{
          name    = "Microsoft.ContainerInstance/containerGroups"
          actions = ["Microsoft.Network/virtualNetworks/subnets/action"]
        }]
      }]
    },
  ]
}

# No subnet delegated to PostgreSQL Flexible Server: fails.
resource "azurerm_virtual_network" "no_database" {
  name                = "vnet-no-database"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "snet-container-apps"
    address_prefixes = ["10.20.0.0/23"]
    delegation {
      name = "container-apps"
      service_delegation {
        name = "Microsoft.App/environments"
      }
    }
  }

  subnet {
    name             = "snet-database"
    address_prefixes = ["10.20.2.0/24"]
  }

  subnet {
    name                              = "snet-private-endpoints"
    address_prefixes                  = ["10.20.3.0/24"]
    private_endpoint_network_policies = "Enabled"
  }

  subnet {
    name             = "snet-cloud-shell"
    address_prefixes = ["10.20.4.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name = "Microsoft.ContainerInstance/containerGroups"
      }
    }
  }
}

# No Container Apps infrastructure subnet (none delegated to
# Microsoft.App/environments): fails.
resource "azurerm_virtual_network" "no_infrastructure" {
  name                = "vnet-no-infrastructure"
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
  }

  subnet {
    name             = "snet-cloud-shell"
    address_prefixes = ["10.20.4.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name = "Microsoft.ContainerInstance/containerGroups"
      }
    }
  }
}

# The infrastructure subnet is not the 10.20.0.0/23 that the collector and the
# NSGs admit: fails.
resource "azurerm_virtual_network" "infrastructure_other_prefix" {
  name                = "vnet-infrastructure-other-prefix"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "snet-container-apps"
    address_prefixes = ["10.20.8.0/23"]
    delegation {
      name = "container-apps"
      service_delegation {
        name = "Microsoft.App/environments"
      }
    }
  }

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
  }

  subnet {
    name             = "snet-cloud-shell"
    address_prefixes = ["10.20.4.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name = "Microsoft.ContainerInstance/containerGroups"
      }
    }
  }
}

# The infrastructure subnet has a second prefix, outside what the collector and
# the NSGs admit: fails.
resource "azurerm_virtual_network" "infrastructure_extra_prefix" {
  name                = "vnet-infrastructure-extra-prefix"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "snet-container-apps"
    address_prefixes = ["10.20.0.0/23", "10.20.8.0/23"]
    delegation {
      name = "container-apps"
      service_delegation {
        name = "Microsoft.App/environments"
      }
    }
  }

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
  }

  subnet {
    name             = "snet-cloud-shell"
    address_prefixes = ["10.20.4.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name = "Microsoft.ContainerInstance/containerGroups"
      }
    }
  }
}

# The private-endpoint subnet keeps network policies off, so its NSG would not
# apply to private-endpoint traffic: fails.
resource "azurerm_virtual_network" "private_endpoint_policies_off" {
  name                = "vnet-private-endpoint-policies-off"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "snet-container-apps"
    address_prefixes = ["10.20.0.0/23"]
    delegation {
      name = "container-apps"
      service_delegation {
        name = "Microsoft.App/environments"
      }
    }
  }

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
    private_endpoint_network_policies = "Disabled"
  }

  subnet {
    name             = "snet-cloud-shell"
    address_prefixes = ["10.20.4.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name = "Microsoft.ContainerInstance/containerGroups"
      }
    }
  }
}

# No Cloud Shell container subnet (the operator path, D17): fails.
resource "azurerm_virtual_network" "no_operator" {
  name                = "vnet-no-operator"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "snet-container-apps"
    address_prefixes = ["10.20.0.0/23"]
    delegation {
      name = "container-apps"
      service_delegation {
        name = "Microsoft.App/environments"
      }
    }
  }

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
  }
}

# The Cloud Shell container subnet is not the 10.20.4.0/24 that the collector
# and the NSGs admit: fails.
resource "azurerm_virtual_network" "operator_other_prefix" {
  name                = "vnet-operator-other-prefix"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "snet-container-apps"
    address_prefixes = ["10.20.0.0/23"]
    delegation {
      name = "container-apps"
      service_delegation {
        name = "Microsoft.App/environments"
      }
    }
  }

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
  }

  subnet {
    name             = "snet-cloud-shell"
    address_prefixes = ["10.20.5.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name = "Microsoft.ContainerInstance/containerGroups"
      }
    }
  }
}

# The database subnet is not 10.20.2.0/24 (Q70): fails.
resource "azurerm_virtual_network" "database_other_prefix" {
  name                = "vnet-database-other-prefix"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "snet-container-apps"
    address_prefixes = ["10.20.0.0/23"]
    delegation {
      name = "container-apps"
      service_delegation {
        name = "Microsoft.App/environments"
      }
    }
  }

  subnet {
    name             = "snet-database"
    address_prefixes = ["10.20.6.0/24"]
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

  subnet {
    name             = "snet-cloud-shell"
    address_prefixes = ["10.20.4.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name = "Microsoft.ContainerInstance/containerGroups"
      }
    }
  }
}

# The database subnet has a second prefix: fails.
resource "azurerm_virtual_network" "database_extra_prefix" {
  name                = "vnet-database-extra-prefix"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "snet-container-apps"
    address_prefixes = ["10.20.0.0/23"]
    delegation {
      name = "container-apps"
      service_delegation {
        name = "Microsoft.App/environments"
      }
    }
  }

  subnet {
    name             = "snet-database"
    address_prefixes = ["10.20.2.0/24", "10.20.6.0/24"]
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

  subnet {
    name             = "snet-cloud-shell"
    address_prefixes = ["10.20.4.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name = "Microsoft.ContainerInstance/containerGroups"
      }
    }
  }
}

# The private-endpoint subnet is not 10.20.3.0/24 (Q70): fails.
resource "azurerm_virtual_network" "private_endpoints_other_prefix" {
  name                = "vnet-private-endpoints-other-prefix"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "snet-container-apps"
    address_prefixes = ["10.20.0.0/23"]
    delegation {
      name = "container-apps"
      service_delegation {
        name = "Microsoft.App/environments"
      }
    }
  }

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
    address_prefixes                  = ["10.20.7.0/24"]
    private_endpoint_network_policies = "Enabled"
  }

  subnet {
    name             = "snet-cloud-shell"
    address_prefixes = ["10.20.4.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name = "Microsoft.ContainerInstance/containerGroups"
      }
    }
  }
}

# The private-endpoint subnet has a second prefix: fails.
resource "azurerm_virtual_network" "private_endpoints_extra_prefix" {
  name                = "vnet-private-endpoints-extra-prefix"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name             = "snet-container-apps"
    address_prefixes = ["10.20.0.0/23"]
    delegation {
      name = "container-apps"
      service_delegation {
        name = "Microsoft.App/environments"
      }
    }
  }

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
    address_prefixes                  = ["10.20.3.0/24", "10.20.7.0/24"]
    private_endpoint_network_policies = "Enabled"
  }

  subnet {
    name             = "snet-cloud-shell"
    address_prefixes = ["10.20.4.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name = "Microsoft.ContainerInstance/containerGroups"
      }
    }
  }
}

# The VNET address space is not 10.20.0.0/16 (Q70): fails.
resource "azurerm_virtual_network" "other_address_space" {
  name                = "vnet-other-address-space"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.30.0.0/16"]

  subnet {
    name             = "snet-container-apps"
    address_prefixes = ["10.20.0.0/23"]
    delegation {
      name = "container-apps"
      service_delegation {
        name = "Microsoft.App/environments"
      }
    }
  }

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
  }

  subnet {
    name             = "snet-cloud-shell"
    address_prefixes = ["10.20.4.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name = "Microsoft.ContainerInstance/containerGroups"
      }
    }
  }
}

# The VNET has a second address space besides 10.20.0.0/16: fails.
resource "azurerm_virtual_network" "extra_address_space" {
  name                = "vnet-extra-address-space"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16", "10.30.0.0/16"]

  subnet {
    name             = "snet-container-apps"
    address_prefixes = ["10.20.0.0/23"]
    delegation {
      name = "container-apps"
      service_delegation {
        name = "Microsoft.App/environments"
      }
    }
  }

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
  }

  subnet {
    name             = "snet-cloud-shell"
    address_prefixes = ["10.20.4.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name = "Microsoft.ContainerInstance/containerGroups"
      }
    }
  }
}
