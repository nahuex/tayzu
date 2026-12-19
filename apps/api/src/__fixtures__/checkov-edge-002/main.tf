# The self-test root of policy TAYZU_EDGE_002 (046 task 4.5, design D3; Q25,
# N8): every Front Door origin is a Private Link origin to the Container Apps
# environment. The environment is declared in a module, as in infra/, so the
# reference crosses a module output. Read by apps/api/src/infra-edge.test.ts
# only; never applied, never part of infra/.

module "containers" {
  source = "./modules/containers"
}

resource "azurerm_storage_account" "other" {
  name                     = "tayzuother"
  resource_group_name      = "rg"
  location                 = "northeurope"
  account_tier             = "Standard"
  account_replication_type = "LRS"
}

# A Private Link origin to the environment, through a module output: passes.
resource "azurerm_cdn_frontdoor_origin" "private_link" {
  name                           = "api"
  cdn_frontdoor_origin_group_id  = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Cdn/profiles/afd/originGroups/api"
  host_name                      = module.containers.api_host_name
  origin_host_header             = module.containers.api_host_name
  certificate_name_check_enabled = true

  private_link {
    location               = "northeurope"
    private_link_target_id = module.containers.environment_id
    target_type            = "managedEnvironments"
    request_message        = "Tayzu Front Door"
  }
}

# A public origin, with no Private Link: fails.
resource "azurerm_cdn_frontdoor_origin" "public" {
  name                           = "public"
  cdn_frontdoor_origin_group_id  = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Cdn/profiles/afd/originGroups/api"
  host_name                      = module.containers.api_host_name
  origin_host_header             = module.containers.api_host_name
  certificate_name_check_enabled = true
}

# A Private Link origin of another target type: fails.
resource "azurerm_cdn_frontdoor_origin" "other_target_type" {
  name                           = "other-target-type"
  cdn_frontdoor_origin_group_id  = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Cdn/profiles/afd/originGroups/api"
  host_name                      = module.containers.api_host_name
  origin_host_header             = module.containers.api_host_name
  certificate_name_check_enabled = true

  private_link {
    location               = "northeurope"
    private_link_target_id = module.containers.environment_id
    target_type            = "sites"
  }
}

# A Private Link origin to another resource: fails.
resource "azurerm_cdn_frontdoor_origin" "other_target" {
  name                           = "other-target"
  cdn_frontdoor_origin_group_id  = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Cdn/profiles/afd/originGroups/api"
  host_name                      = module.containers.api_host_name
  origin_host_header             = module.containers.api_host_name
  certificate_name_check_enabled = true

  private_link {
    location               = "northeurope"
    private_link_target_id = azurerm_storage_account.other.id
    target_type            = "managedEnvironments"
  }
}

# A Private Link origin to a literal resource id: fails (the target is the
# environment the IaC declares).
resource "azurerm_cdn_frontdoor_origin" "literal_target" {
  name                           = "literal-target"
  cdn_frontdoor_origin_group_id  = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Cdn/profiles/afd/originGroups/api"
  host_name                      = module.containers.api_host_name
  origin_host_header             = module.containers.api_host_name
  certificate_name_check_enabled = true

  private_link {
    location               = "northeurope"
    private_link_target_id = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.App/managedEnvironments/other"
    target_type            = "managedEnvironments"
  }
}

# A Private Link origin in another region: fails.
resource "azurerm_cdn_frontdoor_origin" "other_region" {
  name                           = "other-region"
  cdn_frontdoor_origin_group_id  = "/subscriptions/0/resourceGroups/rg/providers/Microsoft.Cdn/profiles/afd/originGroups/api"
  host_name                      = module.containers.api_host_name
  origin_host_header             = module.containers.api_host_name
  certificate_name_check_enabled = true

  private_link {
    location               = "westeurope"
    private_link_target_id = module.containers.environment_id
    target_type            = "managedEnvironments"
  }
}
