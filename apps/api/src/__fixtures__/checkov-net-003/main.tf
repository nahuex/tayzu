# The self-test root of policy TAYZU_NET_003 (046 task 4.4, design D3, D6;
# Q25, N8): the Container Apps environment is internal, in the VNET, with no
# public network access and a Consumption workload profile. Read by
# apps/api/src/infra-network.test.ts only; never applied, never part of infra/.

# Internal, in the VNET, no public access, a Consumption profile: passes.
resource "azurerm_container_app_environment" "internal" {
  name                           = "cae-internal"
  location                       = "northeurope"
  resource_group_name            = "rg"
  infrastructure_subnet_id       = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/vnet/subnets/snet-container-apps"
  internal_load_balancer_enabled = true
  public_network_access          = "Disabled"

  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }
}

# The same with a dedicated profile beside the Consumption one: passes.
resource "azurerm_container_app_environment" "internal_two_profiles" {
  name                           = "cae-internal-two-profiles"
  location                       = "northeurope"
  resource_group_name            = "rg"
  infrastructure_subnet_id       = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/vnet/subnets/snet-container-apps"
  internal_load_balancer_enabled = true
  public_network_access          = "Disabled"

  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }

  workload_profile {
    name                  = "dedicated"
    workload_profile_type = "D4"
    minimum_count         = 0
    maximum_count         = 1
  }
}

# A public (external) environment: fails.
resource "azurerm_container_app_environment" "public" {
  name                           = "cae-public"
  location                       = "northeurope"
  resource_group_name            = "rg"
  infrastructure_subnet_id       = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/vnet/subnets/snet-container-apps"
  internal_load_balancer_enabled = false
  public_network_access          = "Disabled"

  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }
}

# Internal but with public network access enabled: fails.
resource "azurerm_container_app_environment" "public_access" {
  name                           = "cae-public-access"
  location                       = "northeurope"
  resource_group_name            = "rg"
  infrastructure_subnet_id       = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/vnet/subnets/snet-container-apps"
  internal_load_balancer_enabled = true
  public_network_access          = "Enabled"

  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }
}

# Public network access left to Azure's default: fails.
resource "azurerm_container_app_environment" "public_access_default" {
  name                           = "cae-public-access-default"
  location                       = "northeurope"
  resource_group_name            = "rg"
  infrastructure_subnet_id       = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/vnet/subnets/snet-container-apps"
  internal_load_balancer_enabled = true

  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }
}

# No workload profile (a Consumption-only environment): fails.
resource "azurerm_container_app_environment" "no_workload_profile" {
  name                           = "cae-no-workload-profile"
  location                       = "northeurope"
  resource_group_name            = "rg"
  infrastructure_subnet_id       = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/vnet/subnets/snet-container-apps"
  internal_load_balancer_enabled = true
  public_network_access          = "Disabled"
}

# Only a dedicated profile, no Consumption one: fails.
resource "azurerm_container_app_environment" "no_consumption_profile" {
  name                           = "cae-no-consumption-profile"
  location                       = "northeurope"
  resource_group_name            = "rg"
  infrastructure_subnet_id       = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/vnet/subnets/snet-container-apps"
  internal_load_balancer_enabled = true
  public_network_access          = "Disabled"

  workload_profile {
    name                  = "dedicated"
    workload_profile_type = "D4"
    minimum_count         = 0
    maximum_count         = 1
  }
}

# Not in the VNET (no infrastructure subnet): fails.
resource "azurerm_container_app_environment" "no_subnet" {
  name                           = "cae-no-subnet"
  location                       = "northeurope"
  resource_group_name            = "rg"
  internal_load_balancer_enabled = true
  public_network_access          = "Disabled"

  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }
}
