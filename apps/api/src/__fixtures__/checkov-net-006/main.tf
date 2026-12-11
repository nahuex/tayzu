# The self-test root of policy TAYZU_NET_006 (046 task 4.3, design D1): every
# resource that has a location takes it from the root's region variable. Read
# by apps/api/src/infra-network.test.ts only; never applied, never part of infra/.

variable "region" {
  type = string
}

# Takes its location from the root's region variable: passes.
resource "azurerm_resource_group" "from_region" {
  name     = "rg-from-region"
  location = var.region
}

# A literal region that is not the environment's: fails.
resource "azurerm_resource_group" "literal_other" {
  name     = "rg-literal-other"
  location = "westeurope"
}

# A literal that happens to equal the allowed region: it does not take its
# location from the variable, so the follow-the-variable run flags it.
resource "azurerm_resource_group" "literal_allowed" {
  name     = "rg-literal-allowed"
  location = "northeurope"
}

# A location in a nested private_link block (azurerm_cdn_frontdoor_origin has
# no top-level location) taken from the root's region variable: passes.
resource "azurerm_cdn_frontdoor_origin" "private_link_from_region" {
  name                           = "origin-private-link-from-region"
  cdn_frontdoor_origin_group_id  = "origin-group"
  host_name                      = "api.example.test"
  certificate_name_check_enabled = true

  private_link {
    target_type            = "managedEnvironments"
    private_link_target_id = "environment"
    location               = var.region
  }
}

# A literal region in a nested private_link block that is not the
# environment's: fails.
resource "azurerm_cdn_frontdoor_origin" "private_link_literal_other" {
  name                           = "origin-private-link-literal-other"
  cdn_frontdoor_origin_group_id  = "origin-group"
  host_name                      = "api.example.test"
  certificate_name_check_enabled = true

  private_link {
    target_type            = "managedEnvironments"
    private_link_target_id = "environment"
    location               = "westeurope"
  }
}

# No location at all: outside the policy's scope, never a failure.
resource "azurerm_subnet" "no_location" {
  name                 = "snet-no-location"
  resource_group_name  = "rg-from-region"
  virtual_network_name = "vnet"
  address_prefixes     = ["10.0.0.0/24"]
}

# The root passes its region down; the module uses var.location.
module "regional" {
  source   = "./modules/regional"
  location = var.region
}
