# The self-test root of policy TAYZU_OPS_001 (046 task 5.6, design D17; Q47,
# Q70): the operator path's own subnet, `cloud-shell` (10.20.4.0/24),
# delegated to Microsoft.ContainerInstance/containerGroups, the only subnet
# so delegated, and a container network profile on that subnet only. Read by
# apps/api/src/infra-operator.test.ts only; never applied, never part of
# infra/.

variable "operator_group_object_id" {
  type = string
}

variable "container_instance_principal_object_id" {
  type = string
}

module "network" {
  source = "./modules/network"
}

# The layout of the real root: the network profile in the operator module,
# its subnet from the network module's output.
module "operator" {
  source                                 = "./modules/operator"
  location                               = "northeurope"
  resource_group_name                    = "rg"
  resource_group_id                      = "/subscriptions/0/resourceGroups/rg"
  cloud_shell_subnet_id                  = module.network.cloud_shell_subnet_id
  private_endpoint_subnet_id             = module.network.private_endpoints_subnet_id
  virtual_network_id                     = module.network.virtual_network_id
  operator_group_object_id               = var.operator_group_object_id
  container_instance_principal_object_id = var.container_instance_principal_object_id
}

# ---- VNETs ----

# The Cloud Shell subnet delegated to container instances: passes.
resource "azurerm_virtual_network" "compliant" {
  name                = "vnet-compliant"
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

# The Cloud Shell subnet with no delegation: fails.
resource "azurerm_virtual_network" "not_delegated" {
  name                = "vnet-not-delegated"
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
  }
}

# The Cloud Shell subnet delegated to another service: fails.
resource "azurerm_virtual_network" "other_delegation" {
  name                = "vnet-other-delegation"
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
        name    = "Microsoft.App/environments"
        actions = ["Microsoft.Network/virtualNetworks/subnets/action"]
      }
    }
  }
}

# No subnet named cloud-shell (the delegated one is named otherwise): fails.
resource "azurerm_virtual_network" "no_cloud_shell" {
  name                = "vnet-no-cloud-shell"
  location            = "northeurope"
  resource_group_name = "rg"
  address_space       = ["10.20.0.0/16"]

  subnet {
    name                              = "private-endpoints"
    address_prefixes                  = ["10.20.3.0/24"]
    private_endpoint_network_policies = "Enabled"
  }

  subnet {
    name             = "operator"
    address_prefixes = ["10.20.4.0/24"]
    delegation {
      name = "operator"
      service_delegation {
        name    = "Microsoft.ContainerInstance/containerGroups"
        actions = ["Microsoft.Network/virtualNetworks/subnets/action"]
      }
    }
  }
}

# The Cloud Shell subnet is not 10.20.4.0/24: fails.
resource "azurerm_virtual_network" "other_prefix" {
  name                = "vnet-other-prefix"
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
    address_prefixes = ["10.20.5.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name    = "Microsoft.ContainerInstance/containerGroups"
        actions = ["Microsoft.Network/virtualNetworks/subnets/action"]
      }
    }
  }
}

# The Cloud Shell subnet has a second prefix: fails.
resource "azurerm_virtual_network" "extra_prefix" {
  name                = "vnet-extra-prefix"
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
    address_prefixes = ["10.20.4.0/24", "10.20.5.0/24"]
    delegation {
      name = "cloud-shell"
      service_delegation {
        name    = "Microsoft.ContainerInstance/containerGroups"
        actions = ["Microsoft.Network/virtualNetworks/subnets/action"]
      }
    }
  }
}

# A second subnet delegated to container instances, so the Cloud Shell
# subnet is not the operator path's own: fails.
resource "azurerm_virtual_network" "second_delegated" {
  name                = "vnet-second-delegated"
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

  subnet {
    name             = "other-containers"
    address_prefixes = ["10.20.5.0/24"]
    delegation {
      name = "other-containers"
      service_delegation {
        name    = "Microsoft.ContainerInstance/containerGroups"
        actions = ["Microsoft.Network/virtualNetworks/subnets/action"]
      }
    }
  }
}

# ---- Network profiles ----

# On the Cloud Shell subnet through the network module's output: passes.
resource "azurerm_network_profile" "root" {
  name                = "np-root"
  location            = "northeurope"
  resource_group_name = "rg"

  container_network_interface {
    name = "cloud-shell"

    ip_configuration {
      name      = "cloud-shell"
      subnet_id = module.network.cloud_shell_subnet_id
    }
  }
}

# On the private-endpoint subnet: fails.
resource "azurerm_network_profile" "private_endpoint_subnet" {
  name                = "np-private-endpoint-subnet"
  location            = "northeurope"
  resource_group_name = "rg"

  container_network_interface {
    name = "cloud-shell"

    ip_configuration {
      name      = "cloud-shell"
      subnet_id = module.network.private_endpoints_subnet_id
    }
  }
}

# On a literal subnet id: fails.
resource "azurerm_network_profile" "literal_subnet" {
  name                = "np-literal-subnet"
  location            = "northeurope"
  resource_group_name = "rg"

  container_network_interface {
    name = "cloud-shell"

    ip_configuration {
      name      = "cloud-shell"
      subnet_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/tayzu-vnet/subnets/cloud-shell"
    }
  }
}

# A second ip_configuration on another subnet: fails.
resource "azurerm_network_profile" "second_configuration" {
  name                = "np-second-configuration"
  location            = "northeurope"
  resource_group_name = "rg"

  container_network_interface {
    name = "cloud-shell"

    ip_configuration {
      name      = "cloud-shell"
      subnet_id = module.network.cloud_shell_subnet_id
    }

    ip_configuration {
      name      = "other"
      subnet_id = module.network.private_endpoints_subnet_id
    }
  }
}

# A second interface on another subnet: fails.
resource "azurerm_network_profile" "second_interface" {
  name                = "np-second-interface"
  location            = "northeurope"
  resource_group_name = "rg"

  container_network_interface {
    name = "cloud-shell"

    ip_configuration {
      name      = "cloud-shell"
      subnet_id = module.network.cloud_shell_subnet_id
    }
  }

  container_network_interface {
    name = "other"

    ip_configuration {
      name      = "other"
      subnet_id = module.network.private_endpoints_subnet_id
    }
  }
}
